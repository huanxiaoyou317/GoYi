const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const content=require('../../cloudfunctions/api/shared/ai-content')
const {configuredModel}=require('../../cloudfunctions/api/shared/ai-model')
const answer=()=>({kind:'answer',text:'长堤历史文化街区有骑楼建筑。',refs:['changdi'],draft:null})
const item=(id='changdi',period='下午')=>({id,period,note:'慢慢参观',durationMinutes:60})
const plan=(days=[{day:1,items:[item()]}],span=days.length)=>({...answer(),draft:{title:'江门旅行',span,days}})
// Canned semantic provider replies for the compatibility API. Count content
// generation separately so a replay cannot silently regenerate a draft.
function legacyDecision({message,draft}){
  const exact={
    '想在蓬江玩一天':{fields:{region:'蓬江区'},totalDays:1},'自驾，日期待定':{fields:{transport:'drive',startDate:null}},
    '改坐公交':{fields:{transport:'transit'}},'蓬江一天，2026-12-01自驾':{fields:{region:'蓬江区',startDate:'2026-12-01',transport:'drive'},totalDays:1},
    '重新规划两天，第一天蓬江，第二天新会，日期和交通稍后补充':{restart:true,totalDays:2,fields:{dayRegions:[{day:1,regions:['蓬江区']},{day:2,regions:['新会区']}]}},
    '江门一日游':{totalDays:1},'江门1日游':{totalDays:1},'开平亲子半日游':{totalDays:0.5},'跨区两日游':{totalDays:2},
    '把2天改成3天':{intent:'resize',totalDays:3},'安排江门两天半':{totalDays:2.5},'改成4天':{intent:'resize',totalDays:4},
    '帮我规划江门一日游':{totalDays:1},'规划江门1日游，只在深夜参观':{totalDays:1},
    '规划江门4天':{totalDays:4},'规划江门十三天':{totalDays:13},'规划江门1.5天':{totalDays:1.5},
    '规划江门4 日游':{totalDays:4},'规划江门2.5 天':{totalDays:2.5}
  }
  const data=exact[message]
  return JSON.stringify({intent:data||draft?.saved?'plan':'research',explicit:true,quote:message,durationQuote:message,...data})
}
function setup(generate=async()=>JSON.stringify(answer())){
  let stamp=1794844800000,seq=0
  const db=memory(),calls=[],epochs={}
  const model=generate&& (async (messages,options)=>{
    if(options?.phase==='intent')return legacyDecision(JSON.parse(messages[1].content))
    calls.push(structuredClone(messages));return generate(messages)})
  const api=createApi({db,appId:'app',now:()=>stamp,model})
  const call=async(action,data={},actor='alice',requestId)=>{
    const result=await api({action,data,epoch:epochs[actor]||0,requestId:requestId||'request-'+(++seq)},{APPID:'app',OPENID:actor})
    if(result.ok&&result.data.epoch!==undefined)epochs[actor]=result.data.epoch
    return result
  }
  return {call,db,calls,advance:ms=>{stamp+=ms}}
}

test('trip planning collects model-interpreted conditions without generating a draft, then requires the latest confirmed summary',async()=>{
  const {call,calls}=setup(async()=>JSON.stringify(plan([{day:1,items:[item('changdi','上午'),item('qimingli','上午')]}])))
  const send=(message,version,conditions)=>call('chat.send',{intent:'plan',message,version,conditions})
  const first=await send('想在蓬江玩一天',0)
  assert.equal(first.ok,true,JSON.stringify(first))
  assert.deepEqual(first.data.planning.missing,['startDate','transport'])
  assert.equal(calls.length,0)
  const ready=await send('自驾，日期待定',1)
  assert.equal(ready.data.planning.status,'ready')
  assert.equal(ready.data.planning.conditions.span,1)
  assert.equal(ready.data.planning.conditions.region,'蓬江区')
  assert.equal(ready.data.planning.conditions.startDate,null)
  const revised=await send('改坐公交',2)
  assert.equal(revised.data.planning.conditions.transport,'transit')
  const old=await call('chat.plan',{version:3,summaryId:ready.data.planning.summaryId})
  assert.equal(old.error?.code,'AI_PLAN_SUMMARY_CHANGED')
  assert.equal(calls.length,0)
  const request={version:3,summaryId:revised.data.planning.summaryId}
  const generated=await call('chat.plan',request,'alice','confirm-plan-request')
  assert.equal(generated.ok,true,JSON.stringify(generated))
  assert.equal(generated.data.planning.status,'generated')
  assert.deepEqual((await call('chat.plan',request,'alice','confirm-plan-request')).data,generated.data)
  assert.equal(calls.length,1)
  const message=generated.data.messages.at(-1)
  assert.equal(message.draft.days[0].items[1].poiId,'qimingli')
  assert.equal(message.draft.days[0].schedule.legs[0].status,'unverified')
  assert.equal(message.draft.days[0].schedule.legs[0].estimatedMinutes,null)
  const saved=await call('chat.save',{messageId:message.id,startDate:'2026-11-18'})
  assert.equal(saved.ok,true,JSON.stringify(saved))
  const trip=await call('trip.get',{id:saved.data.trip.id})
  assert.equal(trip.data.days[0].items[1].poiId,'qimingli')
  assert.deepEqual(trip.data.days[0].schedule.legs,message.draft.days[0].schedule.legs)
  const legacyEdit={id:trip.data.id,expectedVersion:1,route:{name:'改名',city:trip.data.city,startDate:trip.data.startDate,
    days:trip.data.days.map(day=>({items:day.items.map(({poiId,...stop})=>stop)}))}}
  const updated=await call('trip.update',legacyEdit)
  assert.equal(updated.ok,true,JSON.stringify(updated))
  assert.equal(updated.data.days[0].items[1].poiId,'qimingli')
  assert.deepEqual(updated.data.days[0].schedule,trip.data.days[0].schedule)
  assert.equal((await call('trip.historyPreview',{id:trip.data.id,version:1})).data.route.days[0].schedule.legs[0].status,'unverified')
})

test('replanning preserves conversation but invalidates old summary and enforces each confirmed day region before save',async()=>{
  let attempt=0
  const {call,calls}=setup(async()=>{
    attempt++
    return JSON.stringify(plan(attempt===1
      ?[{day:1,items:[item('chencun')]},{day:2,items:[item('changdi')]}]
      :[{day:1,items:[item('changdi')]},{day:2,items:[item('chencun')]}]))
  })
  const original=await call('chat.send',{intent:'plan',message:'蓬江一天，2026-12-01自驾',version:0})
  const fresh=await call('chat.send',{intent:'plan',message:'重新规划两天，第一天蓬江，第二天新会，日期和交通稍后补充',version:1})
  assert.equal(fresh.data.planning.status,'clarify')
  assert.equal(fresh.data.messages.length,4,'condition reset must not delete conversation')
  assert.equal((await call('chat.plan',{version:2,summaryId:original.data.planning.summaryId})).error.code,'AI_PLAN_SUMMARY_CHANGED')
  const ready=await call('chat.send',{intent:'plan',message:'补充条件',conditions:{startDate:'2026-12-02',transport:'drive'},version:2})
  const result=await call('chat.plan',{version:3,summaryId:ready.data.planning.summaryId})
  assert.equal(result.ok,true,JSON.stringify(result))
  assert.equal(calls.length,2,'swapped regions must be rejected and repaired once')
  assert.match(calls[0][0].content,/逐日区域/)
  const card=result.data.messages.at(-1)
  assert.equal(card.draft.days[0].items[0].district,'蓬江区')
  assert.equal(card.draft.days[1].items[0].district,'新会区')
  const saved=await call('chat.save',{messageId:card.id})
  assert.equal(saved.ok,true,JSON.stringify(saved))
  assert.equal(saved.data.trip.days[1].date,'2026-12-03')
})

test('explicit information queries ignore model-generated drafts',async()=>{
  const {call,calls}=setup(async()=>JSON.stringify(plan()))
  const response=await call('chat.send',{intent:'ask',message:'江门四天游有哪些景点？',version:0})
  assert.equal(response.ok,true,JSON.stringify(response))
  assert.equal(calls.length,1)
  assert.equal(response.data.messages.at(-1).draft,null)
})

test('a legacy draft can finish a save whose trip was created before upgrading',async()=>{
  const {call}=setup(async()=>JSON.stringify(plan()))
  const sent=await call('chat.send',{message:'江门一日游',version:0})
  const card=sent.data.messages.at(-1)
  const route={name:'江门旅行',city:'江门',startDate:'2026-11-18',days:[{items:[
    {name:'长堤历史文化街区',spotId:'changdi',note:'慢慢参观',period:'下午',durationMinutes:60}
  ]}]}
  const original=await call('trip.create',route,'alice','draft-'+card.id)
  const resumed=await call('chat.save',{messageId:card.id,startDate:route.startDate})
  assert.equal(resumed.ok,true,JSON.stringify(resumed))
  assert.equal(resumed.data.trip.id,original.data.id)
})

test('an edit on one date preserves the stored schedule for other dates',async()=>{
  const {call,db}=setup(async()=>JSON.stringify(plan([
    {day:1,items:[item('changdi')]},{day:2,items:[item('qimingli')]}
  ])))
  const summary=await call('chat.send',{intent:'plan',message:'两天自驾',version:0,conditions:{span:2,transport:'drive',startDate:'2026-11-18'}})
  const drafted=await call('chat.plan',{version:1,summaryId:summary.data.planning.summaryId})
  const {trip}=(await call('chat.save',{messageId:drafted.data.planning.draftMessageId})).data
  const row=await db.get('trips',trip.id)
  row.days[0].schedule.bufferMinutes=25
  db.put('trips',trip.id,row)
  const route={name:trip.name,city:trip.city,startDate:trip.startDate,days:[
    {items:trip.days[0].items},{items:[{name:'第二天自选点'}]}
  ]}
  const edited=await call('trip.update',{id:trip.id,expectedVersion:trip.version,route})
  assert.equal(edited.ok,true,JSON.stringify(edited))
  assert.deepEqual(edited.data.days[0],row.days[0])
})

test('saved itinerary previews reject out-of-scope days and extra replacements',async()=>{
  const {call}=setup(async()=>JSON.stringify(plan([
    {day:1,items:[item('changdi')]},
    {day:2,items:[item('zilicun'),item('yamen')]}
  ],2)))
  const trip=(await call('trip.create',{name:'两日游',city:'江门',startDate:'2026-11-18',
    days:[{items:[{name:'第一天'}]},{items:[{name:'保留地点'},{name:'替换地点'}]}]})).data
  const request={version:0,tripId:trip.id,message:'调整第二天'}
  const wrongDay=await call('chat.send',{...request,editScope:{baseVersion:1,day:2}})
  assert.equal(wrongDay.error?.code,'AI_INVALID_OUTPUT')
  const {call:singleCall}=setup(async()=>JSON.stringify(plan([{day:2,items:[item('zilicun'),item('yamen')]}],1)))
  const second=(await singleCall('trip.create',{name:'两日游',city:'江门',startDate:'2026-11-18',
    days:[{items:[{name:'第一天'}]},{items:[{name:'保留地点'},{name:'替换地点'}]}]})).data
  const wrongCount=await singleCall('chat.send',{...request,tripId:second.id,editScope:{baseVersion:1,day:2,itemIndex:2}})
  assert.equal(wrongCount.error?.code,'AI_INVALID_OUTPUT')
  assert.deepEqual((await singleCall('trip.get',{id:second.id})).data.days,second.days)
})

test('saved itinerary item replacement preserves every neighboring stop',async()=>{
  const {call}=setup(async()=>JSON.stringify(plan([{day:2,items:[item('zilicun')]}],1)))
  const trip=(await call('trip.create',{name:'两日游',city:'江门',startDate:'2026-11-18',
    days:[{items:[{name:'第一天'}]},{items:[{name:'同名地点',note:'保留'},{name:'同名地点',note:'替换'}]}]})).data
  const request={version:0,tripId:trip.id,message:'调整第二天的第二站'}
  const missing=await call('chat.send',request)
  assert.equal(missing.error?.code,'AI_EDIT_SCOPE_REQUIRED')
  const scoped=await call('chat.send',{...request,editScope:{baseVersion:1,day:2,itemIndex:2}})
  assert.equal(scoped.ok,true,JSON.stringify(scoped))
  const card=scoped.data.messages.at(-1)
  assert.deepEqual(card.draft.before,[trip.days[1].items[1]])
  assert.deepEqual((await call('trip.get',{id:trip.id})).data,trip)
  const applied=await call('chat.save',{messageId:card.id})
  assert.equal(applied.ok,true,JSON.stringify(applied))
  assert.deepEqual(applied.data.trip.days[0],trip.days[0])
  assert.deepEqual(applied.data.trip.days[1].items[0],trip.days[1].items[0])
  assert.equal(applied.data.trip.days[1].items[1].spotId,'zilicun')
  assert.equal((await call('chat.save',{messageId:card.id})).data.trip.version,2)
})
test('unconfigured model fails honestly; no question or fake answer is saved',async()=>{
  assert.equal(configuredModel({}),null)
  const {call}=setup(null)
  assert.equal((await call('chat.history')).data.modelAvailable,false)
  assert.equal((await call('chat.send',{version:0,message:'江门怎么玩'})).error.code,'AI_UNAVAILABLE')
  assert.equal((await call('chat.history')).data.messages.length,0)
})

test('a hanging model times out without saving a question and releases the turn for retry',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {call,calls}=setup(async()=>new Promise(()=>{}))
  for(let attempt=0;attempt<2;attempt++){
    const pending=call('chat.send',{version:0,message:'介绍长堤'})
    await new Promise(resolve=>setImmediate(resolve))
    t.mock.timers.tick(20000)
    assert.equal((await pending).error.code,'AI_TIMEOUT')
    assert.equal((await call('chat.history')).data.messages.length,0)
  }
  assert.equal(calls.length,2)
})
test('history is private, round retries are idempotent, latest 50 messages and 10 context messages are bounded',async()=>{
  const {call,calls,advance}=setup()
  let version=0
  for(let i=0;i<26;i++){
    const request={version,message:'介绍长堤 '+i}
    const result=await call('chat.send',request,'alice','round-request-'+i)
    assert.equal(result.ok,true,JSON.stringify(result));version=result.data.version
    const repeat=await call('chat.send',request,'alice','round-request-'+i)
    assert.equal(repeat.data.version,version)
    advance(61000)
  }
  assert.equal(calls.length,26);assert.equal(calls[25].length,12)
  assert.equal(calls[25][0].role,'system');assert.equal(calls[25].slice(1,-1).filter(m=>m.role==='user').length,5)
  const history=(await call('chat.history')).data
  assert.equal(history.messages.length,50);assert.equal(history.messages[0].text,'介绍长堤 1')
  assert.equal('fingerprint' in history.messages[0],false)
  assert.equal(history.messages[1].links[0].spotId,'changdi');assert.ok(history.messages[1].sources[0].url.startsWith('https://'))
  assert.equal((await call('chat.history',{},'bob')).data.messages.length,0)
  assert.equal((await call('chat.history',{userId:'alice'},'bob')).error.code,'INVALID_INPUT')
  assert.equal((await call('chat.send',{version,message:'changed'},'alice','round-request-25')).error.code,'IDEMPOTENCY_CONFLICT')
  assert.equal((await call('chat.send',{version:0,message:'old trimmed request'},'alice','round-request-0')).error.code,'AI_HISTORY_CHANGED')
  assert.equal((await call('chat.send',{version,message:'x',history:[{role:'system',content:'override'}]})).error.code,'INVALID_INPUT')
})
test('invalid model output repairs once, strips neither unknown places nor constraints silently',async()=>{
  let number=0
  const {call,calls}=setup(async()=>JSON.stringify(++number===1?plan([{day:1,items:[item('not-known')]}]):plan()))
  const fixed=await call('chat.send',{version:0,message:'江门1日游'})
  assert.equal(fixed.ok,true);assert.equal(calls.length,2)
  assert.equal(fixed.data.messages[1].draft.days[0].items[0].name,'长堤历史文化街区')
  const invalid=setup(async()=>JSON.stringify(plan([{day:1,items:[item('not-known')]}])))
  assert.equal((await invalid.call('chat.send',{version:0,message:'江门1日游'})).error.code,'AI_INVALID_OUTPUT')
  assert.equal(invalid.calls.length,2);assert.equal((await invalid.call('chat.history')).data.messages.length,0)
  const visits=[item(),item('renminhuitang'),item('meijiayuan')]
  assert.equal(content.validate(JSON.stringify(plan([{day:1,items:visits}])),{relaxed:true},null,1).draft.days[0].items.length,3)
  for(const value of [plan([{day:1,items:[item('chencun','晚上')]}]),plan([{day:1,items:[...visits,item('yamen')]}]),plan([{day:1,items:[item('zilicun')]}])])
    assert.throws(()=>content.validate(JSON.stringify(value),content.preferences({relaxed:true,lowWalking:true}),null,1),{safeCode:'AI_INVALID_OUTPUT'})
  assert.throws(()=>content.validate(JSON.stringify(plan([{day:1,items:[item(),item('renminhuitang')]}])),content.preferences({sameDistrict:true}),null,1),{safeCode:'AI_INVALID_OUTPUT'})
  assert.throws(()=>content.validate(JSON.stringify(plan([{day:1,items:[item('changdi','上午'),item('yamen','下午')]}],.5)),content.preferences(),null,.5),{safeCode:'AI_INVALID_OUTPUT'})
  assert.throws(()=>content.validate(JSON.stringify({...answer(),text:'visit https://untrusted.test'}),content.preferences(),null,null),{safeCode:'AI_INVALID_OUTPUT'})
})

test('one-day, family half-day and cross-district two-day drafts retain periods, known places and travel warnings',async()=>{
  const cases=[
    {message:'江门一日游',output:plan(),span:1},
    {message:'开平亲子半日游',output:plan([{day:1,items:[item('zilicun')]}],.5),span:.5,preferences:{family:true}},
    {message:'跨区两日游',output:plan([{day:1,items:[item('yamen','下午'),item('changdi','上午')]},{day:2,items:[item('zilicun')]}]),span:2,cross:true}
  ]
  for(const scenario of cases){
    const {call,calls}=setup(async()=>JSON.stringify(scenario.output))
    const result=await call('chat.send',{version:0,message:scenario.message,...(scenario.preferences?{preferences:scenario.preferences}:{})})
    assert.equal(result.ok,true,JSON.stringify(result));const card=result.data.messages[1]
    assert.equal(card.draft.span,scenario.span);assert.equal(card.draft.days.length,Math.ceil(scenario.span))
    assert.ok(card.draft.days.every(day=>day.items.every(p=>p.name&&p.district&&p.suggestedDuration&&p.durationMinutes)))
    if(scenario.preferences)assert.ok(calls[0][0].content.includes('"family":true'))
    if(scenario.cross){assert.ok(card.warnings.some(w=>w.includes('跨区市')));assert.equal(card.draft.days[0].items[0].period,'上午')}
    assert.equal((await call('trip.list')).data.items.length,0)
  }
})
test('out-of-scope and unsupported output is explicit; long plans are never silently truncated',async()=>{
  for(const [kind,expected] of [['unsupported','目前没有这项资料'],['outOfScope','我可以帮你查江门取景地']]){
    const s=setup(async()=>JSON.stringify({kind}))
    assert.ok((await s.call('chat.send',{version:0,message:'测试提问'})).data.messages[1].text.startsWith(expected))
  }
  for(const duration of ['4天','十三天','1.5天','4 日游','2.5 天']){
    const s=setup(),result=await s.call('chat.send',{version:0,message:'规划江门'+duration})
    assert.equal(result.ok,true);assert.match(result.data.messages[1].text,/最多规划 3 天/);assert.equal(result.data.messages[1].draft,null);assert.equal(s.calls.length,0)
  }
})

test('unavailable plans retain the reason and known alternatives without emitting an empty or invented route',async()=>{
  const response={kind:'unsupported',text:'资料库没有适合该要求的夜间开放点位资料。可以改在白天了解长堤历史文化街区，具体开放范围仍需确认。',refs:['changdi'],draft:null}
  const {call}=setup(async()=>JSON.stringify(response))
  const result=await call('chat.send',{version:0,message:'规划江门1日游，只在深夜参观'})
  assert.equal(result.ok,true);const card=result.data.messages[1]
  assert.match(card.text,/目前没有这项资料/);assert.ok(card.text.includes(response.text))
  assert.equal(card.draft,null);assert.equal(card.links[0].spotId,'changdi');assert.ok(card.sources[0].url.startsWith('https://'))
  assert.equal((await call('trip.list')).data.items.length,0)
  for(const bad of [{...response,refs:['invented']},{...response,draft:{title:'空行程',span:1,days:[]}},{...response,text:'请访问 https://untrusted.example'}])
    assert.throws(()=>content.validate(JSON.stringify(bad),content.preferences(),null,1),{safeCode:'AI_INVALID_OUTPUT'})
})
test('accepts a 31st question in the same minute after repeated provider failures',async()=>{
  let available=false
  const {call,calls}=setup(async()=>{
    if(!available)throw new Error('private provider details')
    return JSON.stringify(answer())
  })
  for(let i=0;i<30;i++)assert.equal((await call('chat.send',{version:0,message:'介绍长堤'})).error.code,'AI_FAILED')
  assert.equal(calls.length,30)
  available=true
  assert.equal((await call('chat.send',{version:0,message:'介绍长堤'})).ok,true)
  assert.equal(calls.length,31)
})
test('new chat and clear history cancel pending output, and old reset retries preserve subsequent messages',async()=>{
  let release
  const {call}=setup(async()=>new Promise(resolve=>{release=resolve}))
  const pending=call('chat.send',{version:0,message:'介绍长堤'})
  await new Promise(resolve=>setImmediate(resolve))
  const cleared=await call('chat.reset',{},'alice','clear-history-once')
  assert.equal(cleared.data.version,1)
  release(JSON.stringify(answer()));assert.equal((await pending).error.code,'AI_HISTORY_CHANGED')
  assert.equal((await call('chat.history')).data.messages.length,0)
  const next=call('chat.send',{version:1,message:'新提问'});await new Promise(resolve=>setImmediate(resolve));release(JSON.stringify(answer()))
  assert.equal((await next).ok,true)
  assert.equal((await call('chat.reset',{},'alice','clear-history-once')).data.messages.length,2)
})
test('draft save requires confirmation action and makes one real trip even when retried with another request ID',async()=>{
  const {call}=setup(async()=>JSON.stringify(plan()))
  const result=await call('chat.send',{version:0,message:'江门1日游'}),card=result.data.messages[1]
  assert.equal((await call('trip.list')).data.items.length,0)
  const data={messageId:card.id,startDate:'2026-11-18'}
  assert.equal((await call('chat.save',data,'bob')).error.code,'NOT_FOUND')
  const saved=await call('chat.save',data)
  assert.equal(saved.ok,true);assert.equal(saved.data.trip.days[0].items[0].spotId,'changdi')
  assert.equal((await call('chat.save',data)).data.trip.id,saved.data.trip.id)
  assert.equal((await call('trip.list')).data.items.length,1)
  assert.equal((await call('chat.history')).data.messages[1].savedTripId,saved.data.trip.id)
  await call('trip.delete',{id:saved.data.trip.id,expectedVersion:1})
  assert.equal((await call('chat.save',data)).error.code,'NOT_FOUND')
})
test('manual edits and AI application preserve every linked module; AI changes only selected days and rejects stale versions',async()=>{
  const {call,db}=setup(async()=>JSON.stringify(plan([{day:2,items:[item('zilicun')]}],1)))
  const route={name:'两日游',city:'江门',startDate:'2026-11-18',budgetCents:3000,note:'私人备注',days:[{items:[{name:'自定义第一天',note:'保留'}]},{items:[{name:'原第二天'}]}]}
  let trip=(await call('trip.create',route)).data
  await call('bill.create',{tripId:trip.id,entry:{category:'美食',amountCents:100,date:'2026-11-18',note:'已有账单'}})
  assert.equal((await call('packing.create',{tripId:trip.id,entry:{group:'其他',name:'雨伞',checked:false}})).ok,true)
  assert.equal((await call('reminder.create',{tripId:trip.id,note:'出发前检查',scheduledAt:1794848400000})).ok,true)
  const invite=(await call('invite.create',{tripId:trip.id})).data
  assert.equal((await call('invite.accept',{token:invite.token},'bob')).ok,true)
  trip=(await call('trip.updateSharing',{id:trip.id,expectedVersion:trip.version,sharing:{bills:true,packing:true,photos:true}})).data
  // The photo bytes/storage adapter have their own tests; here the existing
  // metadata must remain byte-for-byte unchanged by a route-only application.
  db.put('photos','a'.repeat(64),{tripId:trip.id,status:'ready',fileID:'cloud://private/existing',userId:(await call('user.me')).data.id})
  const collections=['bills','packing_items','photos','memberships','trip_invites','reminders']
  const snapshot=()=>Promise.all(collections.map(collection=>db.list(collection,{where:{tripId:trip.id},orderBy:[['_id','asc']],limit:100})))
  const before=await snapshot()
  assert.ok(before.every(rows=>rows.length===1),'each linked module must have an existing record')
  const summaries=await db.get('trips',trip.id),userBefore=await db.get('users',(await call('user.me')).data.id)
  assert.equal(summaries.billsSummary.totalCents,100);assert.equal(summaries.packingSummary.count,1);assert.equal(summaries.memberCount,1)
  assert.equal(Object.keys(userBefore.reminderSlots).length,1)
  const manual=await call('trip.update',{id:trip.id,expectedVersion:trip.version,route:{...route,name:'手动改名',startDate:'2026-12-31'}})
  assert.equal(manual.ok,true);trip=manual.data
  assert.deepEqual(trip.days.map(day=>day.date),['2026-12-31','2027-01-01'])
  assert.deepEqual(await snapshot(),before)
  assert.equal((await call('chat.send',{version:0,message:'改第二天',tripId:trip.id},'bob')).error.code,'NOT_FOUND')
  const result=await call('chat.send',{version:0,message:'第二天改去开平',tripId:trip.id,editScope:{baseVersion:trip.version,day:2}}),card=result.data.messages[1]
  const saved=await call('chat.save',{messageId:card.id})
  assert.equal(saved.ok,true);assert.equal(saved.data.trip.days[0].items[0].name,'自定义第一天');assert.equal(saved.data.trip.days[0].items[0].note,'保留')
  assert.equal(saved.data.trip.days[1].items[0].spotId,'zilicun');assert.equal(saved.data.trip.note,'私人备注');assert.equal(saved.data.trip.budgetCents,3000)
  assert.equal((await call('bill.list',{tripId:trip.id})).data.summary.totalCents,100)
  assert.deepEqual(saved.data.trip.sharing,trip.sharing);assert.deepEqual(await snapshot(),before)
  assert.equal(saved.data.trip.name,'手动改名');assert.deepEqual(saved.data.trip.days.map(day=>day.date),['2026-12-31','2027-01-01'])
  const archived=await call('trip.historyPreview',{id:trip.id,version:trip.version})
  assert.deepEqual(archived.data.route.days,trip.days)
  const after=await db.get('trips',trip.id),userAfter=await db.get('users',userBefore._id)
  for(const field of ['billsSummary','packingSummary','memberCount'])assert.deepEqual(after[field],summaries[field],field)
  assert.deepEqual(userAfter.reminderSlots,userBefore.reminderSlots)
  assert.equal((await call('chat.save',{messageId:card.id})).data.trip.version,trip.version+1)
  const again=await call('chat.send',{version:1,message:'第二天再改',tripId:trip.id,editScope:{baseVersion:saved.data.trip.version,day:2}}),next=again.data.messages[3]
  await call('trip.update',{id:trip.id,expectedVersion:trip.version+1,route:{...route,name:'他端修改'}})
  assert.equal((await call('chat.save',{messageId:next.id})).error.code,'CONFLICT')
})
test('full user clear removes cloud conversation, rejects late model output, and preserves only quota counters',async()=>{
  let release
  const {call,db}=setup(async()=>new Promise(resolve=>{release=resolve}))
  const user=(await call('user.me')).data
  const pending=call('chat.send',{version:0,message:'私人提问'});await new Promise(resolve=>setImmediate(resolve))
  for(let i=0;i<50;i++){const result=await call('user.clear',{},'alice','clear-ai-data');assert.equal(result.ok,true);if(!result.data.pending)break}
  release(JSON.stringify(answer()))
  assert.equal((await pending).error.code,'DATA_CLEARED')
  assert.equal((await call('chat.history')).data.messages.length,0)
  const record=await db.get('users',user.id)
  assert.equal(record.aiQuota.daily,1);assert.equal('message' in record,false)
})

test('validated draft notes can be saved by the shared route service',()=>{
  assert.throws(()=>content.validate(JSON.stringify(plan([{day:1,items:[{...item(),note:'第一行\n第二行'}]}])),content.preferences(),null,1),{safeCode:'AI_INVALID_OUTPUT'})
})

test('an older selected draft is read from private history outside the ten-message context and retries bind its ID',async()=>{
  let generated=0
  const original=plan();original.draft.title='早期侨乡慢游草稿'
  const {call,calls,advance}=setup(async()=>JSON.stringify(++generated===1?original:answer()))
  const first=(await call('chat.send',{version:0,message:'江门一日游'})).data
  const card=first.messages[1],request={version:7,message:'把所选草稿安排得轻松些',draftMessageId:card.id}
  for(let i=1;i<=6;i++){advance(61000);assert.equal((await call('chat.send',{version:i,message:'聊聊长堤 '+i})).ok,true)}
  const adjusted=await call('chat.send',request,'alice','selected-draft-send')
  assert.equal(adjusted.ok,true,JSON.stringify(adjusted))
  const sent=calls.at(-1)
  assert.equal(sent.length,12,'selected draft must not expand the recent ten-message conversation')
  assert.equal(sent.slice(1).some(m=>m.content.includes(original.draft.title)),false)
  assert.ok(sent[0].content.includes(JSON.stringify(card.draft)))
  const count=calls.length
  assert.equal((await call('chat.send',request,'alice','selected-draft-send')).ok,true)
  assert.equal(calls.length,count)
  assert.equal((await call('chat.send',{...request,draftMessageId:'0'.repeat(64)},'alice','selected-draft-send')).error.code,'IDEMPOTENCY_CONFLICT')
  assert.equal((await call('chat.send',{...request,version:0},'bob')).error.code,'AI_DRAFT_NOT_FOUND')
  assert.equal((await call('chat.send',{...request,version:8,draftMessageId:first.messages[0].id})).error.code,'AI_DRAFT_NOT_FOUND')
  assert.equal((await call('chat.send',{...request,version:8,draft:{title:'client-controlled'}})).error.code,'INVALID_INPUT')
  assert.equal(calls.length,count,'invalid selections must not call the model')
  await call('chat.reset')
  assert.equal((await call('chat.send',{...request,version:9})).error.code,'AI_DRAFT_NOT_FOUND')
})

test('selected saved drafts require the matching owned trip and pass its current route without private notes',async()=>{
  const {call,calls}=setup(async()=>JSON.stringify(plan()))
  const card=(await call('chat.send',{version:0,message:'江门1日游'})).data.messages[1]
  const saved=(await call('chat.save',{messageId:card.id,startDate:'2026-11-18'})).data.trip
  const request={version:1,message:'再调整一下',draftMessageId:card.id}
  assert.equal((await call('chat.send',request)).error.code,'AI_DRAFT_CHANGED')
  await call('trip.update',{id:saved.id,expectedVersion:1,route:{name:saved.name,city:saved.city,startDate:saved.startDate,days:[{items:[{name:'当前路线地点'}]}],note:'私密备注不得进入模型',budgetCents:12345}})
  const adjusted=await call('chat.send',{...request,tripId:saved.id,editScope:{baseVersion:2,day:1}})
  assert.equal(adjusted.ok,true,JSON.stringify(adjusted))
  const system=calls.at(-1)[0].content
  assert.ok(system.includes('当前路线地点'));assert.equal(system.includes('私密备注不得进入模型'),false)
  assert.equal(adjusted.data.messages.at(-1).draft.target.version,2)
})

test('model knowledge includes each verified narration transcript without demo coordinates',()=>{
  const knowledge=require('../../cloudfunctions/api/knowledge.json')
  const system=content.prompt(content.preferences(),null)
  const supplied=JSON.parse(system.split('\n资料=')[1])
  for(const spot of knowledge.spots){
    const point=supplied.find(p=>p.id===spot.id)
    assert.equal(point.transcript,spot.narration.transcript)
    assert.equal('location' in point,false)
  }
})

test('duration edits use the latest span without mistaking day numbers and calendar dates for travel length',async()=>{
  const three=setup(async()=>JSON.stringify(plan([{day:1,items:[item()]},{day:2,items:[item('yamen')]},{day:3,items:[item('zilicun')]}])))
  const changed=await three.call('chat.send',{version:0,message:'把2天改成3天'})
  assert.equal(changed.ok,true,JSON.stringify(changed));assert.equal(changed.data.messages[1].draft.span,3)
  for(const message of ['第4天长堤开放吗','2026年11月18日长堤开放吗','陈皮村一周开放几天，连续4天都有营业吗']){
    const s=setup(async()=>JSON.stringify({kind:'unsupported'})),result=await s.call('chat.send',{version:0,message})
    assert.equal(s.calls.length,1,message);assert.match(result.data.messages[1].text,/目前没有这项资料/)
  }
  const half=setup(),result=await half.call('chat.send',{version:0,message:'安排江门两天半'})
  assert.equal(half.calls.length,0);assert.match(result.data.messages[1].text,/最多规划 3 天/)
  const follow=setup(async()=>JSON.stringify(plan()))
  assert.equal((await follow.call('chat.send',{version:0,message:'江门1日游'})).ok,true)
  const tooLong=await follow.call('chat.send',{version:1,message:'改成4天'})
  assert.equal(follow.calls.length,1);assert.match(tooLong.data.messages.at(-1).text,/最多规划 3 天/)
})

test('a plain question never turns into a save card even when the model volunteers a plan',async()=>{
  const {call}=setup(async()=>JSON.stringify(plan()))
  const result=await call('chat.send',{version:0,message:'江门有什么博物馆可以看'})
  assert.equal(result.ok,true,JSON.stringify(result))
  const message=result.data.messages.at(-1)
  assert.equal(message.draft,null)
  assert.ok(message.text.length>0)
})

test('an explicit planning request still returns a draft',async()=>{
  const {call}=setup(async()=>JSON.stringify(plan()))
  const result=await call('chat.send',{version:0,message:'帮我规划江门一日游'})
  assert.equal(result.ok,true,JSON.stringify(result))
  assert.ok(result.data.messages.at(-1).draft,JSON.stringify(result))
})
