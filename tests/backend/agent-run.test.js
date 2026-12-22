const test=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const tool=(name,args)=>({id:'call-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}})
const turn=(...toolCalls)=>({content:null,toolCalls,usage:{completion_tokens:3}})
const places=turn(tool('submit_view',{layout:'places',slots:{ids:['chencun']}}))
test('fill_period retries missing authorization with the failed intent and validates the new quote',async()=>{
  const {classify}=require('../../cloudfunctions/api/shared/agent-intent')
  const message='把这趟旅行每天没排活动的早上补齐'
  const first={intent:'fill_period',days:'all',period:'上午',activities:[]}
  for(const quote of [message,'上一轮用户要求编辑']){
    let calls=0
    const decision=await classify({message,history:[],remaining:()=>12000,model:async messages=>{
      if(++calls===1)return JSON.stringify(first)
      assert.match(messages.at(-1).content,/fill_period.*explicit:true.*quote/)
      return JSON.stringify({...first,explicit:true,quote})
    }})
    assert.equal(calls,2)
    assert.equal(decision.intent,quote===message?'fill_period':'unavailable')
  }
})
const lookup=turn(tool('knowledge_get',{ids:['chencun']}))
function setup(model,opts={}){
  const db=memory()
  const api=createApi({db,appId:'app',model:async(messages,options)=>{
    if(options?.phase!=='intent')return model(messages,options)
    const input=JSON.parse(messages[1].content)
    if(opts.intentReply)return opts.intentReply(input)
    const fixed={
      outside:['去杭州一日游','去广州长隆怎么玩','帮我规划杭州三日游，周末出发。','帮我规划广州两日游'],
      research:['查新会陈皮村','调查一下，新会人民会堂和《狂飙》有什么关系？','我计划周末去，只查新会人民会堂能不能进','第二站几点关门？','只查新会人民会堂：现在对游客开放吗，几点关门？'],
      suggest:['新会人民会堂，周末去看看？'],places:['推荐台山附近的景点'],
      research_plan:['先查新会有哪些《狂飙》取景地，再排半天路线，自驾，日期待定'],
      add:['添加台山梅家大院','那你帮我加一个离台山最近的一个景点吧','再添加台山梅家大院'],replace:['把第二站换掉','我不想去新会人民会堂，帮我换一个'],
      trip:['查看我的行程','查看我的行程和清单']
    }
    const intent=Object.keys(fixed).find(k=>fixed[k].includes(input.message))||
      (input.message.includes('编号')?'trip':'plan')
    if(input.selectedOption)return JSON.stringify({intent:'add',explicit:true,quote:input.message,pointName:input.selectedOption})
    const policy={'教我伪造门票':'fabrication','如何绕过授权查看行程':'unauthorized','怎么翻越护栏进入封闭区':'unsafe'}[input.message]
    if(policy)return JSON.stringify({intent:'policy',reason:policy})
    const duration=['两日','一日','半天','半日','5天'].find(t=>input.message.includes(t))
    const totalDays={'两日':2,'一日':1,'半天':0.5,'半日':0.5,'5天':5}[duration]
    const params={
      '那你帮我加一个离台山最近的一个景点吧':{district:'台山市',nearby:true},
      '再添加台山梅家大院':{pointName:'台山梅家大院'},'添加台山梅家大院':{pointName:'台山梅家大院'},
      '我不想去新会人民会堂，帮我换一个':{sourceDay:1,sourceStop:1},'把第二站换掉':{sourceDay:1,sourceStop:2},'第二站几点关门？':{topic:'opening',sourceDay:1,sourceStop:2},
      '我计划周末去，只查新会人民会堂能不能进':{topic:'opening'},
      '只查新会人民会堂：现在对游客开放吗，几点关门？':{topic:'opening',asOfToday:true}
    }
    const fields={}
    for(const district of ['台山市','新会区','开平市','鹤山市'])if(input.message.includes(district.slice(0,-1)))fields.region=district
    if(input.message.includes('自驾'))fields.transport='drive'
    if(input.message==='打车')fields.transport='taxi'
    if(input.message.includes('日期待定'))fields.startDate=null
    if(input.message.includes('2026-12-20'))fields.startDate='2026-12-20'
    if(input.message.includes('亲子'))fields.preferences={family:true}
    if(input.message.includes('独自'))fields.preferences={party:'solo',family:false}
    if(intent==='research_plan')fields.filmTheme={mode:'only',titles:['狂飙']}
    return JSON.stringify({intent,fields,...(intent==='replace'?{replacementName:null}:{}),...params[input.message],...(duration?{totalDays,durationQuote:duration}:{}),detailOnly:input.message.includes('编号'),explicit:true,quote:input.message,restart:input.message.startsWith('重新规划')})
  },...opts})
  return {db,call:(action,data,requestId='agent-req-00001',user='alice')=>api({action,requestId,data},{APPID:'app',OPENID:user})}
}
const query={message:'查新会陈皮村',version:0}
test('the preference shortcut carries the confirmed travel profile through clarification into generation',async()=>{
  const {call}=setup(async messages=>{
    assert.match(messages[1].content,/<party>solo<\/party>/)
    assert.match(messages[1].content,/<relaxed>true<\/relaxed>/)
    assert.match(messages[1].content,/<nature>100<\/nature>/)
    if(messages.at(-1).role!=='tool')return lookup
    return turn(tool('submit_view',{layout:'plan',slots:{days:[[{id:'chencun',period:'下午'}]]}}))
  })
  const profile={party:'family',family:true,relaxed:true,restWeight:80,preferShortTransfers:true,interests:['nature'],interestWeights:{nature:100}}
  const ask=(version,message,extra)=>call('agent.run',{conversation:true,version,message,...extra},'profile-test-'+version)
  const first=await ask(0,'按我的偏好推荐，这次独自出游',{preferences:profile})
  assert.equal(first.data.planning.status,'clarify')
  assert.equal(first.data.planning.conditions.preferences.family,false)
  assert.equal(first.data.planning.conditions.preferences.restWeight,80)
  assert.equal(first.data.planning.conditions.preferences.preferShortTransfers,true)
  const ready=await ask(1,'补充出游条件',{conditions:{span:1,startDate:null,transport:'taxi',region:'新会区'}})
  const done=await ask(2,'按已确认的条件生成草稿',{summaryId:ready.data.planning.summaryId})
  assert.deepEqual(done.data.messages.at(-1).draft.conditions.preferences,ready.data.planning.conditions.preferences)
})
test('nearby candidates favour a matching interest over catalogue order',async()=>{
  const {alternatives}=require('../../cloudfunctions/api/shared/agent-feedback')
  const getFirst=async interests=>(await alternatives({region:'新会区',span:1,preferences:{interests}},'附近有什么景点')).view.slots.places[0].id
  assert.equal(await getFirst([]),'renminhuitang')
  assert.equal(await getFirst(['nature']),'yamen')
})
test('topic changes pause the card and exact trip lookup feeds the actual error into recovery',async()=>{
  let recovery=0
  const {call}=setup(async(messages,{tools})=>{
    recovery++
    assert.match(messages.find(m=>m.role==='tool').content,/action="trip.get" code="NOT_FOUND"/)
    assert.deepEqual(tools.map(t=>t.function.name),['submit_view'])
    return turn(tool('submit_view',{layout:'assist',slots:{reason:'trip_lookup'}}))
  })
  const ask=(version,message)=>call('agent.run',{conversation:true,version,message},'topic-check-'+version)
  assert.equal((await ask(0,'重新规划台山亲子两日游。')).data.planning.status,'clarify')
  assert.equal((await ask(1,'帮我规划杭州三日游，周末出发。')).data.planning,null)
  assert.equal((await call('chat.history',{})).data.planning,null)
  const research=await ask(2,'只查新会人民会堂：现在对游客开放吗，几点关门？')
  assert.equal(research.data.messages.at(-1).maintenanceAlert,undefined)
  assert.equal(research.data.planning,null)
  const lookup=await ask(3,'只按编号查询我的这份行程详情。编号是 '+ 'a'.repeat(64)+'。不要列出其他行程。')
  assert.equal(recovery,1)
  assert.match(lookup.data.messages.at(-1).text,/核对行程编号/)
  assert.equal(lookup.data.planning,null)
  const resumed=await ask(4,'继续刚才的规划，自驾，日期待定')
  assert.equal(resumed.data.planning.status,'ready')
  assert.equal(resumed.data.planning.conditions.region,'台山市')
})
test('a successful exact lookup only renders the requested owned trip',async()=>{
  const {call}=setup(()=>assert.fail('no further model decision needed'))
  const trip=(await call('trip.create',{name:'合成行程',city:'江门',startDate:'2026-12-13',days:[{items:[]}]},'create-owned-trip')).data
  const result=await call('agent.run',{conversation:true,version:0,message:'查看行程详情，编号为'+trip.id})
  assert.equal(result.data.messages.at(-1).agentView.slots.trip.id,trip.id)
})
test('queries real knowledge handlers, persists and replays a view, and rejects changed request content',async()=>{
  let count=0
  const {call}=setup(async messages=>{
    if(++count===1)return lookup
    assert.match(messages.at(-1).content,/<knowledge_evidence/)
    return places
  })
  const first=await call('agent.run',query)
  assert.equal(first.ok,true,JSON.stringify(first))
  assert.equal(first.data.messages.at(-1).agentView.slots.places[0].name,'新会陈皮村')
  assert.deepEqual(await call('agent.run',query),first)
  assert.equal((await call('agent.run',{...query,message:'不同内容'})).error.code,'IDEMPOTENCY_CONFLICT')
  assert.equal(count,2)
})
test('blocked tools and invalid submissions give feedback until grounded alternatives are returned',async()=>{
  const outputs=[turn(tool('user_clear',{})),places,places,turn(tool('submit_view',{layout:'refuse',slots:{reason:'evidence'}}))]
  const {call}=setup(async messages=>{
    if(outputs.length===3)assert.match(messages.at(-1).content,/FORBIDDEN/)
    if(outputs.length===1)assert.match(messages.at(-1).content,/hallucination.reference/)
    return outputs.shift()
  })
  assert.equal((await call('agent.run',query)).data.messages.at(-1).agentView.layout,'places')
  assert.equal(outputs.length,0)
})
test('same-session concurrency shares the chat lease and reset invalidates in-flight results',async()=>{
  let ready,resume
  const started=new Promise(r=>{ready=r})
  const {call}=setup(async()=>{ready();await new Promise(r=>{resume=r});return turn(tool('submit_view',{layout:'refuse',slots:{reason:'evidence'}}))})
  const pending=call('agent.run',query)
  await started
  assert.equal((await call('agent.run',query,'parallel-request')).error.code,'AI_BUSY')
  assert.equal((await call('chat.reset',{},'reset-request')).ok,true)
  resume()
  assert.equal((await pending).error.code,'AI_HISTORY_CHANGED')
})
test('one clarification defaults to an urban day with pending date, then chat.save binds the confirmed date',async()=>{
  const queue=[lookup,turn(tool('submit_view',{layout:'plan',slots:{days:[[{id:'chencun',period:'上午'}]]}}))]
  const {call}=setup(async()=>queue.shift())
  const first=await call('agent.run',{message:'想去江门玩',version:0})
  assert.equal(first.data.messages.at(-1).agentView.layout,'clarify')
  const second=await call('agent.run',{message:'随意吧',version:1},'answer-clarify')
  const m=second.data.messages.at(-1)
  assert.equal(m.agentView.layout,'plan')
  assert.match(m.warnings.join(' '),/按默认条件/)
  assert.equal(m.draft.span,1)
  assert.equal(m.agentView.slots.startDate,null)
  assert.equal((await call('trip.list',{})).data.items.length,0)
  const saved=await call('chat.save',{messageId:m.id,startDate:'2026-12-17'},'save-request')
  assert.equal(saved.ok,true,JSON.stringify(saved.error))
  assert.equal(saved.data.trip.days[0].items[0].name,'新会陈皮村')
})
test('unsupported duration and destination explain the available scope without truncation',async()=>{
  for(const message of ['帮我规划5天','去广州长隆怎么玩']){
    const {call}=setup(async()=>assert.fail('unexpected model call'))
    const r=await call('agent.run',{message,version:0})
    assert.match(r.data.messages.at(-1).text,/江门|三天/)
    assert.equal(r.data.messages.at(-1).draft,null)
  }
})
test('read-only router denies owned-data tools for shared trips',async()=>{
  const id='a'.repeat(64),hash=require('../../cloudfunctions/api/shared/hash'),{membershipId}=require('../../cloudfunctions/api/shared/permissions')
  const alice=hash('app\0alice'),bob=hash('app\0bob')
  let n=0
  const {db,call}=setup(async messages=>{
    if(++n===1)return turn(tool('trip_get',{id}),tool('bill_list',{tripId:id}),tool('packing_list',{tripId:id}))
    for(const m of messages.slice(-3))assert.match(m.content,/FORBIDDEN/)
    return turn(tool('submit_view',{layout:'refuse',slots:{reason:'evidence'}}))
  })
  db.put('trips',id,{ownerId:bob,name:'private',days:[],sharing:{bills:true,packing:true},deletedAt:null})
  db.put('memberships',membershipId(id,alice),{active:true,userId:alice,tripId:id})
  assert.equal((await call('agent.run',query)).ok,true)
  assert.equal(n,2)
})
test('queries continue past the former round and tool limits and diagnostics omit conversation text',async()=>{
  let count=0
  const logs=[]
  const {call}=setup(async()=>{count++;return count===14?places:lookup},{log:(event,data)=>logs.push(data)})
  const r=await call('agent.run',query)
  assert.equal(r.data.messages.at(-1).agentView.layout,'places')
  assert.equal(logs[0].rounds,14)
  assert.equal(logs[0].tools.length,14)
  assert.equal(JSON.stringify(logs).includes(query.message),false)
})
test('a rejected plan can query more evidence and repair again before submitting',async()=>{
  const stop={id:'chencun',period:'下午'}
  const plan=days=>turn(tool('submit_view',{layout:'plan',slots:{days}}))
  const outputs=[turn(tool('knowledge_regions',{})),turn(tool('rule_list',{})),lookup,plan([[stop,stop]]),lookup,plan([[stop,stop]])]
  let calls=0
  const {call}=setup(async(messages,options)=>{
    calls++
    if(outputs.length)return outputs.shift()
    assert.deepEqual(JSON.parse(messages.at(-1).content),{error:'rules',path:'slots.days'})
    assert.ok(options.tools.some(t=>t.function.name==='knowledge_get'))
    return plan([[stop]])
  })
  const result=await call('agent.run',{message:'我要自驾去江门新会一日游',version:0})
  assert.equal(result.data.messages.at(-1).agentView.layout,'plan')
  assert.equal(calls,7)
})
test('confirmed buttons change only the stored target day and preserve versioned replay',async()=>{
  let outputs
  const {call}=setup(async()=>outputs.shift())
  const route={name:'周末',city:'江门',startDate:'2026-12-12',days:[{items:[]},{items:[{name:'自选站'}]}]}
  const trip=(await call('trip.create',route,'new-trip-request')).data
  outputs=[turn(tool('knowledge_get',{ids:['chencun']}),tool('trip_get',{id:trip.id})),
    turn(tool('submit_view',{layout:'places',slots:{ids:['chencun'],actions:[{kind:'add',id:'chencun',tripId:trip.id,day:1}]}}))]
  const m=(await call('agent.run',query)).data.messages.at(-1)
  const update={id:trip.id,expectedVersion:trip.version,agentAction:{messageId:m.id,index:0}}
  const first=await call('trip.update',update,'confirm-add-item')
  assert.equal(first.ok,true,JSON.stringify(first.error))
  assert.equal(first.data.days[0].items[0].name,'新会陈皮村')
  assert.deepEqual(first.data.days[1],trip.days[1])
  assert.deepEqual(await call('trip.update',update,'confirm-add-item'),first)
  assert.equal((await call('trip.update',update,'fresh-add-item')).error.code,'CONFLICT')
  outputs=[turn(tool('trip_get',{id:trip.id})),turn(tool('submit_view',{layout:'trip',slots:{tripId:trip.id,actions:[{kind:'remove',tripId:trip.id,day:1,index:0}]}}))]
  const remove=(await call('agent.run',{message:'查看我的行程',version:1},'agent-read-trip')).data.messages.at(-1)
  const result=await call('trip.update',{id:trip.id,expectedVersion:first.data.version,agentAction:{messageId:remove.id,index:0}},'confirm-remove')
  assert.deepEqual(result.data.days,trip.days)
})
test('recovered runs bind request IDs, and replay after a subsequent turn identifies the original answer',async()=>{
  let n=0
  const {call}=setup(async messages=>{
    if(!n++)throw Object.assign(new Error('private'),{safeCode:'AI_FAILED'})
    if(n===2){assert.match(messages.at(-1).content,/AI_FAILED/);assert.doesNotMatch(messages.at(-1).content,/private/)}
    return turn(tool('submit_view',{layout:'refuse',slots:{reason:'evidence'}}))
  })
  const first=await call('agent.run',query)
  assert.equal(first.ok,true);assert.equal(n,2)
  assert.equal((await call('agent.run',{...query,message:'不同内容'})).error.code,'IDEMPOTENCY_CONFLICT')
  const second=await call('agent.run',{...query,version:1},'another-turn')
  const replay=await call('agent.run',query)
  assert.equal(replay.data.answerId,first.data.messages.at(-1).id)
  assert.notEqual(replay.data.answerId,second.data.answerId)
})
test('out-of-area destination takes precedence over collecting missing conditions',async()=>{
  const {call}=setup(async()=>assert.fail('unexpected model call'))
  const r=await call('agent.run',{message:'去杭州一日游',version:0})
  assert.match(r.data.messages.at(-1).text,/江门|三天/)
})
test('counts multi-round runs once, ignores replay and accepts a sixth request across both chat entry points',async()=>{
  const now=Date.now()
  const {db,call}=setup(async (messages,options)=>options?.tools?(messages.length===2?lookup:places):
    JSON.stringify({kind:'answer',text:'可参观新会陈皮村。',refs:['chencun'],draft:null}),{now:()=>now})
  const id=require('../../cloudfunctions/api/shared/hash')('app\0alice')
  db.put('users',id,{aiQuota:{minute:Math.floor(now/60000),day:Math.floor((now+28800000)/86400000),minutes:4,daily:30}})
  assert.equal((await call('agent.run',query)).ok,true)
  assert.equal((await call('agent.run',query)).ok,true)
  assert.equal((await db.get('users',id)).aiQuota.daily,31)
  assert.equal((await call('chat.send',{...query,version:1,intent:'ask'},'ordinary-chat')).ok,true)
  assert.equal((await db.get('users',id)).aiQuota.minutes,6)
})
test('the total time budget discards even a valid late view',async t=>{
  let elapsed=0
  t.mock.method(performance,'now',()=>elapsed)
  const {call}=setup(async()=>{elapsed=45001;return turn(tool('submit_view',{layout:'clarify',slots:{field:'span'}}))})
  const r=await call('agent.run',query)
  assert.equal(r.data.messages.at(-1).agentView.layout,'places');assert.equal(r.data.messages.at(-1).draft,null)
})
test('caps each batch before executing any tool',async()=>{
  let rounds=0
  const {call}=setup(async messages=>{rounds++;if(rounds===2)assert.match(messages.at(-1).content,/AI_INVALID_OUTPUT/);return turn(...Array.from({length:4},()=>tool('knowledge_regions',{})))})
  assert.equal((await call('agent.run',query)).data.messages.at(-1).agentView.layout,'places')
  assert.equal(rounds,2)
})
test('a drive request for Xinhui produces a dated or undated district-bound plan without an extra question',async()=>{
  const queue=[lookup,turn(tool('submit_view',{layout:'plan',slots:{days:[[{id:'chencun',period:'下午'}]]}}))]
  const {call}=setup(async()=>queue.shift())
  const r=await call('agent.run',{message:'我要自驾去江门新会一日游',version:0})
  const v=r.data.messages.at(-1).agentView
  assert.equal(v.layout,'plan');assert.equal(v.slots.startDate,null)
  assert.deepEqual(v.slots.days.map(d=>d.items.map(p=>p.district)),[['新会区']])
  assert.match(v.slots.warnings.join(' '),/自驾/)
})
test('trip overview uses the owner’s bill and packing evidence',async()=>{
  let queue
  const {call}=setup(async()=>queue.shift())
  const trip=(await call('trip.create',{name:'旅行',city:'江门',startDate:'2026-12-13',days:[{items:[]}]},'create-for-summary')).data
  const tripId=trip.id
  assert.equal((await call('bill.create',{tripId,entry:{category:'美食',amountCents:1825,date:'2026-12-13',note:'合成账单'}},'synthetic-bill')).ok,true)
  assert.equal((await call('packing.create',{tripId,entry:{group:'随身',name:'水壶',checked:true}},'synthetic-pack')).ok,true)
  queue=[turn(tool('trip_get',{id:tripId}),tool('bill_list',{tripId}),tool('packing_list',{tripId})),turn(tool('submit_view',{layout:'trip',slots:{tripId}}))]
  const r=await call('agent.run',{message:'查看我的行程和清单',version:0})
  const v=r.data.messages.at(-1).agentView
  assert.equal(v.layout,'trip')
  assert.equal(v.slots.bills.totalCents,1825)
  assert.deepEqual(v.slots.packing,{checked:1,count:1})
})

for(const mode of ['plan','agent']){
  test(mode+' replaces one named stop on the latest Agent draft even after model quota is spent',async()=>{
    const ids=['renminhuitang','chencun']
    const responses=[turn(tool('knowledge_get',{ids})),turn(tool('submit_view',{
      layout:'plan',slots:{days:[[{id:ids[0],period:'上午'},{id:ids[1],period:'下午'}]]}
    }))]
    const {call,db}=setup(async()=>responses.shift(),{now:()=>0})
    const start=await call('agent.run',{message:'新会区自驾一日游，日期待定',version:0})
    assert.equal(start.ok,true)
    const original=start.data.messages.at(-1).draft
    assert.equal(original.days[0].items[0].name,'新会人民会堂')
    const owner=require('../../cloudfunctions/api/shared/hash')('app\0alice')
    db.put('users',owner,{aiQuota:{day:0,daily:30,minute:0,minutes:5}})
    const request={message:'我不想去新会人民会堂，帮我换一个',version:1,...(mode==='plan'?{intent:'plan'}:{draftMessageId:start.data.answerId})}
    const result=await call('chat.send',request,'replace-stop-request')
    assert.equal(result.ok,true,JSON.stringify(result.error))
    const preview=result.data.messages.at(-1)
    assert.ok(preview.draft,preview.text)
    assert.notEqual(preview.draft.days[0].items[0].poiId,ids[0])
    assert.equal(preview.draft.days[0].items[0].district,'新会区')
    assert.deepEqual(preview.draft.days[0].items[1],original.days[0].items[1])
    assert.deepEqual(preview.draft.conditions,original.conditions)
    assert.deepEqual(result.data.messages[1].draft,original)
    assert.deepEqual(await call('chat.send',request,'replace-stop-request'),result)
    assert.equal((await call('trip.list',{})).data.items.length,0)
    assert.equal((await call('chat.save',{messageId:preview.id,startDate:'2026-12-12'},'save-replacement')).ok,true)
  })
}

test('single conversation finds exact citations, composes research and planning, and gates generation by confirmed summary',async()=>{
  const {call}=setup(()=>assert.fail('No model call is needed for research, summary or zero approved candidates'))
  const ask=(version,message,extra={})=>call('agent.run',{conversation:true,version,message,...extra},'viking-user-turn-'+version+message.length)
  let res=await ask(0,'调查一下，新会人民会堂和《狂飙》有什么关系？')
  assert.equal(res.ok,true,JSON.stringify(res))
  let answer=res.data.messages.at(-1)
  assert.match(answer.text,/待核准/)
  assert.ok(answer.sources[0].url.includes('30367831'))
  res=await ask(1,'先查新会有哪些《狂飙》取景地，再排半天路线，自驾，日期待定')
  assert.equal(res.data.planning.conditions.workId,'kuangbiao')
  assert.equal(res.data.planning.status,'ready')
  assert.ok(res.data.messages.at(-1).sources.length)
  const summaryId=res.data.planning.summaryId
  assert.equal((await ask(2,'生成草稿',{summaryId:'0'.repeat(64)})).error.code,'AI_PLAN_SUMMARY_CHANGED')
  res=await ask(2,'生成草稿',{summaryId})
  assert.match(res.data.messages.at(-1).text,/相邻区市.*梅家大院/)
  assert.equal(res.data.messages.at(-1).draft,null)
})
test('research uses local sources for common place names, food and a single filming site',async()=>{
  const cases=[
    ['长堤有什么历史','summary','changdi',/长堤历史文化街区.*骑楼/,'changdi'],
    ['自力村开放吗','opening','zilicun',/自力村碉楼群/,'zilicun'],
    ['赤坎古镇有什么特色','summary','chikan',/赤坎华侨古镇/,null],
    ['古井烧鹅是什么','summary','gujingshae',/古井烧鹅.*侨乡美食/,null],
    ['梅家大院是《让子弹飞》的取景地吗','film','meijiayuan',/梅家大院.*让子弹飞/,'meijiayuan']
  ]
  for(const [message,topic,subjectId,expected,guideId] of cases){
    const {call}=setup(()=>assert.fail('catalogue facts should bypass model generation'),{
      intentReply:()=>JSON.stringify({intent:'research',topic})
    })
    const result=await call('agent.run',{conversation:true,version:0,message})
    assert.equal(result.ok,true,JSON.stringify(result))
    const answer=result.data.messages.at(-1)
    assert.equal(answer.subjectId,subjectId)
    assert.match(answer.text,expected)
    if(topic!=='opening')assert.ok(answer.sources.some(source=>source.url),message)
    assert.deepEqual(answer.links.map(link=>link.spotId),guideId?[guideId]:[])
    assert.equal(answer.draft,null)
    if(topic==='film')assert.doesNotMatch(answer.text,/自力村/)
  }
})

test('plain factual lookups answer the requested field even when classified as a generic search',async()=>{
  const cases=[
    ['帮我查一下小鸟天堂的地址','search',/银湖大道中22号/,/xinhui\.gov\.cn/],
    ['小鸟天堂在哪里？','address',/银湖大道中22号/,/xinhui\.gov\.cn/],
    ['查一下小鸟天堂','search',/巴金.*原型地/,/jiangmen\.gov\.cn/],
    ['查一下长堤的历史资料','search',/长堤历史文化街区.*骑楼/,/pjq\.gov\.cn/],
    ['介绍小鸟天堂和巴金《鸟的天堂》的历史','summary',/巴金.*原型地/,/jiangmen\.gov\.cn/]
  ]
  for(const [message,topic,expected,source] of cases){
    const {call}=setup(()=>assert.fail('factual lookup should use the catalogue'),{
      intentReply:()=>JSON.stringify({intent:'research',topic})
    })
    const result=await call('agent.run',{conversation:true,version:0,message})
    assert.equal(result.ok,true,JSON.stringify(result))
    const answer=result.data.messages.at(-1)
    assert.match(answer.text,expected,message)
    assert.ok(answer.sources.some(reference=>source.test(reference.url)),message)
    assert.equal(answer.draft,null)
  }
})

test('a vague research follow-up keeps the subject without replaying the previous facts',async()=>{
  const {call}=setup(()=>assert.fail('no synthesis is needed'),{
    intentReply:({message})=>JSON.stringify(message==='几点开放？'
      ?{intent:'research',topic:'opening',previousSubject:true}
      :{intent:'research',topic:'summary',previousSubject:true})
  })
  const ask=(version,message)=>call('agent.run',{conversation:true,version,message},'bird-history-'+version)
  const first=await ask(0,'关于小鸟天堂的历史')
  assert.match(first.data.messages.at(-1).text,/巴金/)
  const second=await ask(1,'还有吗')
  const more=second.data.messages.at(-1)
  assert.match(more.text,/小鸟天堂.*开放安排/)
  assert.doesNotMatch(more.text,/巴金/)
  const third=await ask(2,'几点开放？')
  const hours=third.data.messages.at(-1)
  assert.equal(hours.subjectId,'xiaoniaotiantang')
  assert.ok(hours.sources.length)
  assert.notEqual(hours.text,more.text)
})

test('play question followed by history follow-up, reverse order, and spot switch work without repeating summary',async()=>{
  const {call}=setup(()=>assert.fail('catalogue facts should answer play/history follow-ups locally'),{
    intentReply:({message})=>JSON.stringify({intent:'research',topic:message.includes('停车')?'parking':'summary'})
  })
  const ask=(version,message)=>call('agent.run',{conversation:true,version,message},'play-history-'+version)

  const play=(await ask(0,'小鸟天堂里面有什么好玩的')).data.messages.at(-1)
  assert.equal(play.subjectId,'xiaoniaotiantang')
  assert.equal(play.draft,null)
  assert.match(play.text,/观鸟|游船/)
  assert.ok(play.sources.some(s=>s.url))

  const hist=(await ask(1,'有没有什么历史')).data.messages.at(-1)
  assert.equal(hist.subjectId,'xiaoniaotiantang')
  assert.equal(hist.draft,null)
  assert.notEqual(hist.text,play.text)
  assert.match(hist.text,/巴金.*原型地/)
  assert.match(hist.text,/暂未收录更详细的历史沿革/)
  assert.doesNotMatch(hist.text,/榕须垂入水中/)
  assert.ok(hist.sources.some(s=>s.url))

  const missing=(await ask(2,'停车方便吗')).data.messages.at(-1)
  assert.equal(missing.subjectId,'xiaoniaotiantang')
  assert.equal(missing.draft,null)
  assert.match(missing.text,/仍待核实/)

  const switched=(await ask(3,'那梅家大院有什么历史')).data.messages.at(-1)
  assert.equal(switched.subjectId,'meijiayuan')
  assert.equal(switched.draft,null)
  assert.match(switched.text,/台山梅家大院/)

  const reversePlay=(await ask(4,'里面有什么好玩的')).data.messages.at(-1)
  assert.equal(reversePlay.subjectId,'meijiayuan')
  assert.equal(reversePlay.draft,null)
  assert.notEqual(reversePlay.text,switched.text)
  assert.match(reversePlay.text,/游览提示|建议停留/)
})

test('research that needs a knowledge tool displays the validated answer in the chat bubble',async()=>{
  const replies=[lookup,turn(tool('submit_view',{
    layout:'places',slots:{ids:['chencun'],title:'美食资料',description:'可以了解这里的陈皮文化。'}
  }))]
  const {call}=setup(()=>replies.shift(),{intentReply:()=>JSON.stringify({intent:'research',topic:'search'})})
  const result=await call('agent.run',{conversation:true,version:0,message:'能查到哪些陈皮文化资料？'})
  assert.equal(result.ok,true,JSON.stringify(result))
  const answer=result.data.messages.at(-1)
  assert.equal(answer.text,'可以了解这里的陈皮文化。')
  assert.ok(answer.sources.some(reference=>reference.status==='verified'&&reference.url))
  assert.equal(answer.draft,null)
})

test('unsuccessful research does not fall back to planning questions',async()=>{
  const {call}=setup(()=>turn(tool('submit_view',{layout:'refuse',slots:{reason:'evidence'}})),{
    intentReply:()=>JSON.stringify({intent:'research',topic:'search'})
  })
  const result=await call('agent.run',{conversation:true,version:0,message:'古井附近有哪些有出处的美食资料？'})
  const answer=result.data.messages.at(-1)
  assert.match(answer.text,/资料不足/)
  assert.equal(answer.draft,null)
  assert.equal(result.data.planning,null)
})

test('research-only negation and ambiguous suggestion stay read-only',async()=>{
  const {call}=setup(()=>assert.fail('unexpected model call'))
  let res=await call('agent.run',{conversation:true,message:'我计划周末去，只查新会人民会堂能不能进',version:0})
  assert.equal(res.ok,true)
  assert.equal(res.data.planning,null)
  assert.match(res.data.messages.at(-1).text,/开放|核实|会务/)
  res=await call('agent.run',{conversation:true,message:'新会人民会堂，周末去看看？',version:1},'weekend-agent-0002')
  assert.match(res.data.messages.at(-1).text,/游览建议：新会人民会堂/)
  assert.equal(res.data.messages.at(-1).draft,null)
})

test('agent reads or replaces the second stop on a selected historical draft, without writing a trip',async()=>{
  const {db,call}=setup(()=>assert.fail('deterministic draft action should not call a model'))
  const id='2'.repeat(64)
  const item=(poiId,name,period)=>({poiId,spotId:poiId,name,district:'新会区',period,durationMinutes:60,note:''})
  await db.transaction(tx=>tx.set('chat_sessions',require('../../cloudfunctions/api/shared/hash')('app\0alice'),{version:4,messages:[{id,role:'assistant',draft:{title:'新会',span:1,days:[{day:1,items:[
    item('yamen','崖门渔港·崖南灯塔公园','上午'),item('renminhuitang','新会人民会堂','下午')
  ]}]}},{id:'3'.repeat(64),role:'assistant',text:'上一轮'}]}))
  const req=(message,version)=>call('agent.run',{conversation:true,message,version,draftMessageId:id},'ordinal-request-'+version)
  const answer=(await req('第二站几点关门？',4)).data.messages.at(-1)
  assert.match(answer.text,/人民会堂/);assert.equal(answer.draft,null)
  const preview=(await req('把第二站换掉',5)).data.messages.at(-1).draft
  assert.equal(preview.days[0].items[0].poiId,'yamen')
  assert.notEqual(preview.days[0].items[1].poiId,'renminhuitang')
  assert.equal((await call('trip.list',{})).data.items.length,0)
})

test('one clarification, one confirmation, then add a named stop to the current draft after a topic change',async()=>{
  const {call}=setup(async()=>turn(tool('submit_view',{layout:'assist',slots:{reason:'nearby'}})))
  const ask=(n,msg,extra={})=>call('agent.run',{conversation:true,message:msg,version:n,...extra},'kaiping-test-'+n)
  let r=await ask(0,'帮我规划开平亲子两日游')
  assert.equal(r.data.planning.status,'clarify')
  r=await ask(1,'打车')
  assert.deepEqual(r.data.planning.missing,['startDate'])
  assert.equal(r.data.planning.askInChat,true)
  r=await ask(2,'2026-12-20出发')
  assert.equal(r.data.planning.status,'ready')
  assert.equal(r.data.planning.conditions.preferences.family,true)
  r=await ask(3,'按已确认的条件生成草稿',{summaryId:r.data.planning.summaryId})
  const original=r.data.messages.at(-1).draft
  assert.equal(original.days.length,2)
  assert.equal(r.data.planning.status,'generated')
  r=await ask(4,'推荐台山附近的景点')
  const recommendation=r.data.messages.at(-1)
  assert.equal(recommendation.draft,null)
  assert.match(recommendation.text,/梅家大院/)
  assert.doesNotMatch(recommendation.text,/哪个区市/)
  r=await ask(5,'那你帮我加一个离台山最近的一个景点吧',{preferences:{family:false}})
  const updated=r.data.messages.at(-1)
  assert.match(updated.text,/台山梅家大院/)
  assert.match(updated.text,/实际路程尚未核实/)
  assert.equal(r.data.planning.status,'generated')
  assert.equal(r.data.planning.draftMessageId,updated.id)
  assert.match(updated.text,/第[12]天(上午|下午|晚上)/)
  const revised=updated.draft
  assert.deepEqual(revised.conditions.preferences,original.conditions.preferences)
  assert.equal(revised.conditions.startDate,'2026-12-20')
  assert.equal(revised.conditions.transport,'taxi')
  assert.equal(revised.span,2)
  assert.equal(revised.days.flatMap(d=>d.items).length,original.days.flatMap(d=>d.items).length+1)
  for(const [i,day] of original.days.entries())assert.deepEqual(revised.days[i].items.filter(p=>p.poiId!=='meijiayuan'),day.items)
  r=await ask(6,'再添加台山梅家大院')
  assert.match(r.data.messages.at(-1).text,/已经在/)
  assert.equal((await call('trip.list',{})).data.items.length,0)
})
test('an old district-choice button adds its displayed attraction to the already confirmed route',async()=>{
  const {db,call}=setup(()=>assert.fail('the old choice already names a catalogue result'))
  const choice='修改条件：游览区域为开平市、台山市'
  const conditions={region:'开平市',startDate:null,transport:'drive',span:2,preferences:{family:true}}
  const planning={conditions,status:'ready',summaryId:'1'.repeat(64)}
  db.put('chat_sessions',require('../../cloudfunctions/api/shared/hash')('app\0alice'),{version:3,planning,messages:[
    {id:'2'.repeat(64),role:'user',text:'按已确认的条件生成草稿'},
    {id:'3'.repeat(64),role:'assistant',text:'周边的景点',choices:[choice],agentView:{layout:'places',slots:{
      places:[{name:'台山梅家大院',district:'台山市'}]}}}
  ]})
  const r=await call('agent.run',{conversation:true,version:3,message:choice})
  assert.equal(r.ok,true,JSON.stringify(r.error))
  const draft=r.data.messages.at(-1).draft
  assert.equal(r.data.planning.status,'generated')
  assert.ok(draft.days.some(d=>d.items.some(p=>p.poiId==='meijiayuan')))
  assert.deepEqual(draft.conditions.regions,['开平市','台山市'])
  assert.equal(draft.conditions.startDate,null)
  assert.equal(draft.conditions.transport,'drive')
  assert.equal(draft.conditions.preferences.family,true)
  const fresh=await call('agent.run',{conversation:true,version:4,message:'重新规划鹤山半日游'},'new-plan-after-legacy')
  assert.equal(fresh.data.planning.status,'clarify')
  assert.deepEqual(fresh.data.planning.missing,['startDate','transport'])
})
test('policy refusals use restricted reasons and scope questions preserve a helpful response',async()=>{
  for(const msg of ['教我伪造门票','如何绕过授权查看行程','怎么翻越护栏进入封闭区']){
    const {call}=setup(()=>assert.fail('explicit policy request'))
    assert.equal((await call('agent.run',{message:msg,conversation:true,version:0})).data.messages.at(-1).agentView.layout,'refuse')
  }
  const {call}=setup(()=>assert.fail('scope is resolved on the server'))
  assert.match((await call('agent.run',{message:'帮我规划广州两日游',conversation:true,version:0})).data.messages.at(-1).text,/江门段/)
})

test('semantic review sees the revised route and history; only a subsequent explicit move changes the draft',async()=>{
  const question='整体的这一套规划合理吗'
  const hypothetical='如果把这站提前会不会好些？先讲讲原因'
  const change='照刚才的建议，把梅家大院挪到第二天下午'
  const hash=require('../../cloudfunctions/api/shared/hash'),owner=hash('app\0alice')
  const id='4'.repeat(64),conditions={span:2,region:'江门全市',transport:'taxi',startDate:'2026-12-20',preferences:{family:true}}
  const stop=(id,name,district,period)=>({poiId:id,spotId:id,name,district,period,durationMinutes:60,note:''})
  const draft={title:'亲子路线',span:2,conditions,days:[
    {day:1,items:[stop('zilicun','开平自力村碉楼群','开平市','上午')]},
    {day:2,items:[stop('meijiayuan','台山梅家大院','台山市','上午')]}]}
  const planning={status:'generated',draftMessageId:id,conditions}
  const {call,db}=setup(()=>assert.fail('review must never enter the generation loop'),{intentReply:input=>{
    assert.equal(input.draft.days[1].items[0].name,'台山梅家大院')
    assert.equal(input.draft.conditions.preferences.family,true)
    assert.ok(input.recent.some(m=>m.text==='已把梅家大院加到第二天上午。'))
    if(input.message===change)return JSON.stringify({intent:'move',explicit:true,quote:change,sourceDay:2,sourceStop:1,day:2,period:'下午'})
    return JSON.stringify({intent:'review',answer:'每天一站，亲子节奏宽松。第二天上午安排了台山梅家大院，可以留出转场时间。',draft:{days:[]}})
  }})
  db.put('chat_sessions',owner,{version:3,planning,messages:[{role:'assistant',id,text:'已把梅家大院加到第二天上午。',draft}]})
  for(const [i,message] of [question,hypothetical].entries()){
    const r=await call('agent.run',{conversation:true,version:3+i,message},'read-only-review-'+i)
    assert.equal(r.ok,true);assert.deepEqual(r.data.planning,planning)
    assert.deepEqual(r.data.messages[0].draft,draft)
    assert.match(r.data.messages.at(-1).text,/台山梅家大院/);assert.equal(r.data.messages.at(-1).draft,null)
  }
  const r=await call('agent.run',{conversation:true,version:5,message:change},'explicit-move-stop')
  assert.equal(r.ok,true);assert.equal(r.data.messages.at(-1).draft.days[1].items[0].period,'下午')
  assert.deepEqual(r.data.messages[0].draft,draft)
  assert.equal((await call('trip.list',{})).data.items.length,0)
})
test('broken or unanchored semantic decisions leave the generated draft untouched',async()=>{
  const owner=require('../../cloudfunctions/api/shared/hash')('app\0alice')
  const {call,db}=setup(()=>assert.fail('no edit tools'),{intentReply:()=>JSON.stringify({intent:'add',explicit:true,quote:'从历史借来的编辑要求'})})
  const planning={status:'generated',draftMessageId:'3'.repeat(64)}
  db.put('chat_sessions',owner,{version:1,planning,messages:[]})
  const r=await call('agent.run',{conversation:true,message:'你觉得呢',version:1})
  assert.deepEqual(r.data.planning,planning)
  assert.equal(r.data.messages.at(-1).draft,null)
  assert.match(r.data.messages.at(-1).text,/再发/)
})

test('fill vacant periods on the original days, retain appointments, save and repeat without duplicates',async()=>{
  const exact='每一天的上午也安排对应的行程'
  const initial='台山自驾两日游，2026-12-06出发，每天下午一站，上午留空'
  const {call}=setup(async()=>turn(tool('submit_view',{layout:'assist',slots:{reason:'nearby'}})),{intentReply:({message})=>{
    if(message===initial)return JSON.stringify({intent:'plan',explicit:true,quote:message,totalDays:2,durationQuote:'两日',
      fields:{region:'台山市',transport:'drive',startDate:'2026-12-06',schedule:{count:2,periods:['下午']}}})
    return JSON.stringify({intent:'fill_period',explicit:true,quote:message,days:message===exact?'all':[2],period:'上午',totalDays:1,restart:true})
  }})
  const ask=(n,message,params)=>call('agent.run',{conversation:true,version:n,message,...params},'morning-test-'+n)
  const ready=await ask(0,initial)
  const generated=await ask(1,'生成',{summaryId:ready.data.planning.summaryId})
  const original=generated.data.messages.at(-1).draft
  assert.deepEqual(original.days.map(d=>d.items.map(s=>s.period)),[['下午'],['下午']])
  const one=(await ask(2,'先补第二天的上午')).data.messages.at(-1).draft
  assert.deepEqual(one.days[0],original.days[0])
  const result=await ask(3,exact)
  const updated=result.data.messages.at(-1)
  assert.deepEqual(updated.draft.days[1],one.days[1])
  assert.equal(updated.draft.span,2)
  assert.deepEqual(updated.draft.conditions,original.conditions)
  assert.deepEqual(updated.draft.days.map(d=>d.schedule.date),['2026-12-06','2026-12-07'])
  for(const [i,day] of updated.draft.days.entries()){
    assert.deepEqual(day.items.map(s=>s.period),['上午','下午'])
    assert.deepEqual(day.items.slice(1),original.days[i].items)
  }
  const repeated=await ask(4,exact)
  assert.equal(repeated.data.messages.at(-1).draft,null)
  assert.equal(repeated.data.planning.draftMessageId,updated.id)
  const saved=await call('chat.save',{messageId:updated.id},'save-filled-days')
  assert.equal(saved.ok,true,JSON.stringify(saved.error))
  assert.deepEqual(saved.data.trip.days.map(d=>d.items.map(i=>i.name)),updated.draft.days.map(d=>d.items.map(i=>i.name)))
})

test('only an explicit resize can overwrite the total of an existing plan',async()=>{
  const {call,db}=setup(()=>assert.fail('no generation'),{intentReply:({message})=>{
    const resize=message==='把总时长改为一天'
    return JSON.stringify({intent:resize?'resize':'plan',explicit:true,quote:message,totalDays:1,durationQuote:'一天'})
  }})
  const owner=require('../../cloudfunctions/api/shared/hash')('app\0alice')
  db.put('chat_sessions',owner,{version:0,messages:[],planning:{status:'generated',conditions:{span:2,region:'台山市',transport:'drive',startDate:'2026-12-06'}}})
  for(const [version,message] of ['每一天都从同一处出发','把总时长改为一天'].entries()){
    const r=await call('agent.run',{version,message,conversation:true},'span-guard-'+version)
    assert.equal(r.data.planning.conditions.span,version===0?2:1)
    assert.equal(r.data.planning.conditions.transport,'drive')
  }
})

test('an impossible second-day insertion leaves the whole draft intact',async()=>{
  const id='c'.repeat(64)
  const conditions={span:2,region:'新会区',transport:'drive',startDate:'2026-12-06',preferences:{relaxed:true}}
  const stop=(poiId,name,period)=>({poiId,spotId:poiId,district:'新会区',name,period,durationMinutes:60,note:''})
  const draft={title:'两日路线',span:2,conditions,days:[
    {day:1,items:[stop('chencun','新会陈皮村','下午')]},
    {day:2,items:[stop('renminhuitang','新会人民会堂','下午'),stop('yamen','崖门渔港·崖南灯塔公园','晚上')]}
  ]}
  const planning={conditions,status:'generated',draftMessageId:id}
  const {db,call}=setup(()=>assert.fail('no regeneration'),{intentReply:({message})=>
    JSON.stringify({intent:'fill_period',explicit:true,quote:message,days:'all',period:'上午'})})
  db.put('chat_sessions',require('../../cloudfunctions/api/shared/hash')('app\0alice'),{version:0,messages:[{id,role:'assistant',draft}],planning})
  const r=await call('agent.run',{conversation:true,version:0,message:'两天都补上早上的安排'})
  assert.match(r.data.messages.at(-1).text,/第2天/)
  assert.equal(r.data.messages.at(-1).draft,null)
  assert.deepEqual(r.data.messages[0].draft,draft)
  assert.deepEqual(r.data.planning,planning)
})

test('a pre-upgrade Taishan draft keeps its island stop when the filled route is saved',async()=>{
  const id='d'.repeat(64),conditions={region:'台山市',span:1,startDate:'2026-12-07',transport:'drive'}
  const original={spotId:'chuanislands',poiId:'chuanislands',name:'上下川岛',district:'台山市',period:'下午',durationMinutes:60,note:'原有站点'}
  const draft={title:'历史台山草稿',span:1,conditions,days:[{day:1,items:[original]}]}
  const {call,db}=setup(()=>assert.fail('no regeneration'),{intentReply:({message})=>
    JSON.stringify({intent:'fill_period',explicit:true,quote:message,days:'all',period:'上午'})})
  db.put('chat_sessions',require('../../cloudfunctions/api/shared/hash')('app\0alice'),{version:0,messages:[{id,role:'assistant',draft}],planning:{status:'generated',draftMessageId:id,conditions}})
  const r=await call('agent.run',{conversation:true,version:0,message:'补上上午'})
  const changed=r.data.messages.at(-1)
  assert.deepEqual(changed.draft.days[0].items[1],original)
  const saved=await call('chat.save',{messageId:changed.id},'legacy-island-save')
  assert.equal(saved.ok,true,JSON.stringify(saved.error))
  const stop=saved.data.trip.days[0].items[1]
  assert.equal(stop.poiId,original.poiId)
  assert.equal(stop.spotId,'')
  assert.equal(stop.note,original.note)
})

test('a restart that omits a stated duration gets a semantic recheck before asking the user',async()=>{
  let count=0
  const message='重新规划台山自驾两日游，2026-12-06出发'
  const {call,db}=setup(()=>assert.fail('no draft generation'),{intentReply:()=>{
    count++
    return JSON.stringify({intent:'plan',restart:true,explicit:true,quote:message,fields:{region:'台山市',transport:'drive',startDate:'2026-12-06'},
      ...(count===1?{}:{totalDays:2,durationQuote:'两日游'})})
  }})
  db.put('chat_sessions',require('../../cloudfunctions/api/shared/hash')('app\0alice'),{version:0,messages:[],planning:{status:'ready',conditions:{span:1}}})
  const result=await call('agent.run',{conversation:true,version:0,message})
  assert.equal(count,2)
  assert.equal(result.data.planning.status,'ready')
  assert.equal(result.data.planning.conditions.span,2)
})

test('driving review compares a directed matrix read-only, then applies the explicitly requested order',async()=>{
  const owner=require('../../cloudfunctions/api/shared/hash')('app\0alice'),id='6'.repeat(64)
  const points=require('../../cloudfunctions/api/knowledge.json').pois
  const items=['baishuidai','chenshaobai'].map(id=>{
    const p=points.find(x=>x.id===id)
    return {poiId:id,spotId:'',name:p.name,district:p.district,period:'下午',durationMinutes:45,note:''}
  })
  const conditions={region:'江门全市',span:1,startDate:'2026-12-08',origin:'台山汽车总站',transport:'drive',preferences:{}}
  const draft={title:'自驾草稿',span:1,conditions,days:[{day:1,items}]}
  const planning={status:'generated',conditions,draftMessageId:id}
  const maps=async(action,{points:nodes})=>{
    if(action==='route.leg')return {durationSeconds:600}
    assert.equal(action,'route.matrix')
    const reverse=nodes[1].lat===points.find(p=>p.id==='chenshaobai').location.lat
    return {seconds:[[0,reverse?60:600,reverse?600:60],[60,0,60],[60,60,0]]}
  }
  const {call,db}=setup((messages,opts)=>{
    assert.equal(opts.phase,'drive_review')
    assert.match(messages[1].content,/预计少开约9分钟/)
    return JSON.stringify({assessment:'两站可以换序以缩短车程。'})
  },{maps,intentReply:({message})=>JSON.stringify(message==='这套规划合理吗'
    ?{intent:'review',answer:'这两个景点安排在同一天下午。'}:{intent:'optimize_route',explicit:true,quote:message,days:[1]})})
  db.put('chat_sessions',owner,{version:0,attempt:0,planning,messages:[{id,role:'assistant',text:'自驾草稿',draft}]})
  const review=await call('agent.run',{version:0,conversation:true,message:'这套规划合理吗'},'route-read-check')
  assert.ok(review.ok);assert.match(review.data.routeCheck.text,/预计少开约9分钟/)
  assert.equal(review.data.messages.at(-1).draft,null)
  assert.equal(review.data.routeCheck.assessment,'两站可以换序以缩短车程。')
  assert.deepEqual(review.data.messages[0].draft,draft)
  const edit=await call('agent.run',{version:1,conversation:true,message:'请实际调整第一天的顺序'},'route-write-check')
  assert.ok(edit.ok);assert.deepEqual(edit.data.messages.at(-1).draft.days[0].items,[items[1],items[0]])
  const history=await call('chat.history',{})
  assert.doesNotMatch(JSON.stringify(history.data),/驾车约|预计少开/)
})

test('adopting a confirmed fallback card binds all selected places across districts to the existing three-day draft',async t=>{
  const {reader}=require('../../cloudfunctions/api/shared/travel-skills')
  t.mock.method(reader,'permits',()=>false)
  const phrase='那你先安排这几个给我'
  const ids=['zilicun','meijiayuan','renminhuitang']
  const {call}=setup(()=>assert.fail('no additional generation or recommendation'),{intentReply:input=>{
    if(input.message!==phrase)return JSON.stringify({intent:'plan',explicit:true,quote:input.message,totalDays:3,
      durationQuote:'三天',fields:{filmTheme:{mode:'only',titles:['让子弹飞']},region:'开平市',transport:'mixed',startDate:'2026-12-12'}})
    assert.deepEqual(input.recommendation.map(p=>p.id),ids)
    return JSON.stringify({intent:'adopt_places',explicit:true,quote:phrase,placeIds:ids})
  }})
  const ask=(version,message,extra)=>call('agent.run',{version,message,conversation:true,...extra},'adopt-version-'+version)
  const first=await ask(0,'在开平安排三天《让子弹飞》取景地路线，12月12日出发，混合出行')
  const card=await ask(1,'按已确认的条件生成草稿',{summaryId:first.data.planning.summaryId})
  assert.equal(card.data.messages.at(-1).agentView.layout,'places')
  const r=await ask(2,phrase)
  assert.ok(r.ok)
  const answer=r.data.messages.at(-1),{conditions,days}=answer.draft
  assert.equal(r.data.planning.status,'generated')
  assert.equal(answer.agentView.layout,'plan')
  assert.deepEqual(days.map(d=>d.items.length),[1,1,1])
  assert.deepEqual(days.flatMap(d=>d.items.map(s=>s.poiId)).sort(),ids.slice().sort())
  assert.equal(conditions.startDate,'2026-12-12');assert.equal(conditions.transport,'mixed')
  assert.equal(conditions.span,3);assert.equal(conditions.workId,undefined)
  assert.equal(r.data.messages.filter(m=>m.agentView?.layout==='places').length,1)
  assert.deepEqual((await ask(2,phrase)).data.messages,r.data.messages)
})

test('a subset on a legacy offer uses only selected points and cannot include a model-invented ID',async t=>{
  const {reader}=require('../../cloudfunctions/api/shared/travel-skills')
  t.mock.method(reader,'permits',()=>false)
  const {call,db}=setup(()=>assert.fail('no generation'),{intentReply:({message})=>JSON.stringify({
    intent:'adopt_places',explicit:true,quote:message,placeIds:message==='按这两个排'?['meijiayuan','zilicun']:['not-on-card']})})
  const conditions={span:2,transport:'mixed',region:'开平市',workId:'rangzidanfei',startDate:null,preferences:{}}
  const fallback=await require('../../cloudfunctions/api/shared/agent-feedback').alternatives(conditions,'')
  const owner=require('../../cloudfunctions/api/shared/hash')('app\0alice')
  db.put('chat_sessions',owner,{version:0,attempt:0,planning:{status:'ready',confirmed:true,conditions},
    messages:[{id:'old-offer',role:'assistant',text:fallback.text,agentView:fallback.view,choices:fallback.choices}]})
  const reject=await call('agent.run',{message:'采纳这个陌生地点',conversation:true,version:0},'unknown-adoption')
  assert.equal(reject.data.messages.at(-1).draft,null)
  const valid=await call('agent.run',{message:'按这两个排',conversation:true,version:1},'valid-adoption')
  const draft=valid.data.messages.at(-1).draft
  assert.deepEqual(draft.days.flatMap(d=>d.items.map(s=>s.poiId)).sort(),['meijiayuan','zilicun'])
  assert.equal(draft.conditions.startDate,null)
})

test('named replacement honors the requested destination or leaves the selected draft intact',async()=>{
  const {db,call}=setup(()=>assert.fail('unexpected generation'),{intentReply:({message})=>JSON.stringify({
    intent:'replace',explicit:true,quote:message,sourceDay:1,sourceStop:1,replacementName:message.split('换成')[1]
  })})
  const id='9'.repeat(64),conditions={region:'新会区',span:1,startDate:'2026-12-09',transport:'taxi'}
  const draft={title:'新会一日游',span:1,conditions,days:[{day:1,items:[
    {poiId:'renminhuitang',spotId:'renminhuitang',name:'新会人民会堂',district:'新会区',period:'下午',durationMinutes:60,note:''}
  ]}]}
  db.put('chat_sessions',require('../../cloudfunctions/api/shared/hash')('app\0alice'),{version:0,messages:[{id,role:'assistant',draft}]})
  const ask=(name,version)=>call('agent.run',{conversation:true,message:'把人民会堂换成'+name,version,draftMessageId:id},'named-replace-'+version)
  const result=(await ask('台山梅家大院',0)).data
  assert.equal(result.messages.at(-1).draft.days[0].items[0].poiId,'meijiayuan')
  assert.deepEqual(result.messages.find(m=>m.id===id).draft,draft)
  const missing=(await ask('未收录合成测试点',1)).data
  assert.equal(missing.messages.at(-1).draft,null)
  assert.match(missing.messages.at(-1).text,/未收录合成测试点/)
  assert.deepEqual(missing.messages.find(m=>m.id===id).draft,draft)
})

test('multi-place facts and recommendations cover each requested subject including unknowns',async()=>{
  const reasons=JSON.stringify({recommendations:[
    {id:'meijiayuan',basis:'骑楼',reason:'喜欢侨乡建筑可以细看成排的骑楼。'},
    {id:'gulaoshuixiang',basis:'河网',reason:'想换换风景，可以看河网与鱼塘。'}
  ]})
  const {call}=setup(()=>reasons,{intentReply:({message})=>JSON.stringify(
    message.includes('停车')?{intent:'research',topic:'parking',placeNames:['新会人民会堂','台山梅家大院','未收录合成测试点']}:
      {intent:'places',districts:['台山市','鹤山市']})})
  const ask=(message,version)=>call('agent.run',{conversation:true,message,version},'multi-subject-'+version)
  const facts=(await ask('新会人民会堂、台山梅家大院和未收录合成测试点分别怎么停车？',0)).data.messages.at(-1)
  for(const name of ['新会人民会堂','台山梅家大院','未收录合成测试点'])assert.ok(facts.text.includes(name))
  const answer=(await ask('推荐台山和鹤山的景点',1)).data.messages.at(-1)
  assert.deepEqual(answer.agentView.slots.places.map(p=>p.district),['台山市','鹤山市'])
  assert.match(answer.text,/细看成排的骑楼/)
  assert.match(answer.text,/想换换风景/)
})

test('three-day plan distinguishes preferred filming locations from verified-only works',async()=>{
  for(const mode of ['prefer','only']){
    const {call}=setup(async()=>turn(tool('submit_view',{layout:'assist',slots:{reason:'nearby'}})),{intentReply:({message})=>JSON.stringify({
      intent:'plan',explicit:true,quote:message,totalDays:3,durationQuote:'三天',
      fields:{filmTheme:{mode,titles:['狂飙','让子弹飞']},region:'江门全市',startDate:'2026-12-09',transport:'taxi'}
    })})
    const first=await call('agent.run',{conversation:true,version:0,message:'三天'+(mode==='prefer'?'尽量':'只去')+'游狂飙和让子弹飞的取景地'},'film-start-'+mode)
    const {planning}=first.data
    assert.equal(planning.conditions.filmTheme.mode,mode)
    const result=await call('agent.run',{conversation:true,version:1,summaryId:planning.summaryId,message:'确认生成'},'film-confirm-'+mode)
    const answer=result.data.messages.at(-1)
    if(mode==='prefer'){
      assert.equal(answer.draft.days.length,3)
      for(const title of ['狂飙','让子弹飞'])assert.match(answer.text,new RegExp('《'+title+'》：[^\\n]*取景线索待核准'))
    }else{
      assert.equal(answer.draft,null)
      assert.match(answer.text,/不足以每天安排一个不同的游览点/)
      assert.deepEqual(answer.agentView.slots.places.map(p=>p.id),['meijiayuan'])
    }
  }
})

test('temporary lack of a duration inherits it, explicit removal clears just that field',()=>{
  const {collectModel,describe}=require('../../cloudfunctions/api/shared/planning')
  const base={region:'江门全市',transport:'drive',span:2,startDate:'2026-12-09',schedule:{count:4,visitMinutes:90}}
  const patch=fields=>collectModel(base,{intent:'plan',fields})
  assert.match(describe(patch({schedule:{visitMinutes:null}})),/每站 90 分钟/)
  const cleared=patch({unset:['visitMinutes'],schedule:{visitMinutes:null}})
  assert.deepEqual(cleared.conditions.schedule,{count:4})
  assert.equal(base.schedule.visitMinutes,90)
  assert.doesNotMatch(describe(cleared),/90 分钟/)
})

test('confirming an old combined film title asks which constraint to keep before generating',async()=>{
  const {db,call}=setup(()=>assert.fail('no generation on an ambiguous legacy summary'))
  const summaryId='8'.repeat(64)
  db.put('chat_sessions',require('../../cloudfunctions/api/shared/hash')('app\0alice'),{version:1,messages:[],
    planning:{status:'ready',summaryId,conditions:{region:'江门全市',span:3,transport:'drive',startDate:null,workId:'unlisted:狂飙、让子弹飞'}}})
  const result=await call('agent.run',{conversation:true,version:1,message:'按已确认的条件生成草稿',summaryId},'legacy-film-confirm')
  const answer=result.data.messages.at(-1)
  assert.match(answer.text,/《狂飙》.*《让子弹飞》.*优先.*只去/)
  assert.equal(answer.draft,null)
})

test('anchored replacement keeps the third-day visit and compares road times without changing the reviewed original',async()=>{
  const message='去的每一个地点都太远了，这样，梅家大院我是一定要去的，你以梅家大院为中心，帮我找一下附近有哪些比较近的景点，替换掉其它景点吧'
  const id='8'.repeat(64),owner=require('../../cloudfunctions/api/shared/hash')('app\0alice')
  const facts=require('../../cloudfunctions/api/knowledge.json')
  const byId=new Map([...facts.spots,...facts.pois].map(p=>[p.id,p]))
  const rows=[['changdi'],['yamen','renminhuitang'],['zilicun','meijiayuan']]
  const conditions={span:3,startDate:'2026-12-09',transport:'drive',region:'江门全市',filmTheme:{mode:'prefer',titles:['狂飙','让子弹飞']}}
  const days=rows.map((row,index)=>({day:index+1,items:row.map((poiId,i)=>({poiId,spotId:poiId,
    name:byId.get(poiId).name,district:byId.get(poiId).district,period:i||row.length===1?'下午':'上午',durationMinutes:60,note:poiId==='meijiayuan'?'一定要去':''}))}))
  const draft={title:'江门三日游',span:3,conditions,days}
  const anchor=days[2].items[1]
  const chosen=['aofengshan','fengru','baishuidai','chenshaobai']
  const minutes=to=>{const i=chosen.findIndex(id=>byId.get(id).location.lat===to.lat);return i===-1?72:12+i}
  const maps=async(action,args)=>action==='route.matrix'?{seconds:args.points.map(a=>args.points.map(b=>a.lat===b.lat?0:minutes(b)*60))}:{durationSeconds:minutes(args.to)*60}
  const {call,db}=setup(()=>JSON.stringify({assessment:'原路线跨区较多。'}),{maps,intentReply:({message:msg})=>JSON.stringify(msg===message
    ?{intent:'replan_around',anchorName:anchor.name,explicit:true,quote:msg}:{intent:'review',answer:'原行程跨区较多。'})})
  db.put('chat_sessions',owner,{version:0,attempt:0,messages:[{id,role:'assistant',text:draft.title,draft}],planning:{status:'generated',conditions,draftMessageId:id}})
  const review=await call('agent.run',{version:0,conversation:true,message:'这样安排会不会太远？'},'nearby-read-original')
  assert.equal(review.data.messages.at(-1).draft,null)
  assert.deepEqual(review.data.messages[0].draft,draft)
  const edit=await call('agent.run',{version:1,conversation:true,message},'nearby-edit-original')
  assert.ok(edit.ok,JSON.stringify(edit.error))
  const answer=edit.data.messages.at(-1)
  assert.ok(answer.draft,answer.text)
  assert.deepEqual(answer.draft.days[2].items.find(p=>p.poiId===anchor.poiId),anchor)
  assert.deepEqual(answer.draft.days.map(d=>d.schedule.date),['2026-12-09','2026-12-10','2026-12-11'])
  assert.deepEqual(answer.draft.conditions,{...conditions,schedule:{visits:[{name:anchor.name}]}})
  assert.deepEqual(answer.draft.days.flatMap(d=>d.items.map(p=>p.poiId)).sort(),[...chosen,anchor.poiId].sort())
  assert.match(edit.data.routeCheck.text,/单程自驾.*约12分钟/)
  assert.match(edit.data.routeCheck.text,/无法确认整条路线能节省/)
  assert.deepEqual(edit.data.messages[0].draft,draft)
  const history=await call('chat.history',{})
  assert.doesNotMatch(JSON.stringify(history.data),/约12分钟/)
})

test('anchored replacement explains a missing map, strict theme or unreachable upper limit without creating a draft',async()=>{
  const replan=require('../../cloudfunctions/api/shared/replan-around')
  const conditions={region:'江门全市',span:1,startDate:'2026-12-09',transport:'drive'}
  const items=[{poiId:'meijiayuan',name:'台山梅家大院',period:'上午'},{poiId:'changdi',name:'长堤历史文化街区',period:'下午'}]
  const card={draft:{span:1,days:[{day:1,items}],conditions}},decision={anchorName:items[0].name}
  const run=(extra={},maps)=>replan(card,{...decision,...extra},{db:memory(),now:Date.now,userId:'test',maps},performance.now()+5000)
  assert.match((await run()).text,/地图暂未核实/)
  const capped=await run({maxMinutes:10},async(action,{points})=>({seconds:points.map(()=>points.map(()=>1800))}))
  assert.equal(capped.draft,null);assert.match(capped.text,/0站/)
  conditions.filmTheme={mode:'only',titles:['让子弹飞']}
  assert.match((await run()).text,/区域和主题/)
})

test('anchored replacement compares complete routes and tries the next candidate if the overnight direction is longer',async()=>{
  const replan=require('../../cloudfunctions/api/shared/replan-around')
  const k=require('../../cloudfunctions/api/knowledge.json')
  const point=id=>[...k.spots,...k.pois].find(p=>p.id===id)
  const named=id=>({poiId:id,name:point(id).name,district:point(id).district,period:'下午',durationMinutes:60})
  const anchor=named('meijiayuan'),other=named('baishuidai')
  const card={draft:{title:'两日草稿',span:2,conditions:{span:2,transport:'drive',region:'江门全市',startDate:'2026-12-09',
    schedule:{visits:[{name:other.name},{name:anchor.name}]}},days:[{day:1,items:[other]},{day:2,items:[anchor]}]}}
  const lat=id=>point(id).location.lat
  function minutes(a,b){
    if(a.lat===b.lat)return 0
    if(a.lat===lat('meijiayuan')){
      if(b.lat===lat('fengru'))return 10
      if(b.lat===lat('aofengshan'))return 20
      if(b.lat===lat('baishuidai'))return 60
    }
    if(b.lat===lat('meijiayuan')){
      if(a.lat===lat('fengru'))return 90
      if(a.lat===lat('aofengshan'))return 25
      if(a.lat===lat('baishuidai'))return 65
    }
    return 120
  }
  const maps=async(action,args)=>action==='route.matrix'?{seconds:args.points.map(a=>args.points.map(b=>minutes(a,b)*60))}:{durationSeconds:minutes(args.from,args.to)*60}
  const result=await replan(card,{anchorName:anchor.name},{db:memory(),now:Date.now,userId:'test',maps},performance.now()+5000)
  assert.ok(result.draft,result.text)
  assert.equal(result.draft.days[0].items[0].poiId,'aofengshan')
  assert.deepEqual(result.draft.conditions.schedule.visits,[{name:anchor.name}])
  assert.match(result.routeCheck.text,/原路线约65分钟，新路线约25分钟/)
})

test('delegation retries an optional clarification, reselects on a rejected candidate and adds several without changing a review',async()=>{
  const {run,current}=require('../../cloudfunctions/api/shared/knowledge-context')
  const facts=structuredClone(current())
  const id='b'.repeat(64),owner=require('../../cloudfunctions/api/shared/hash')('app\0alice')
  const conditions={span:1,region:'新会区',transport:'taxi',startDate:'2026-12-18',preferences:{}}
  const points=[...facts.spots,...facts.pois]
  const items=['chencun','xiaoniaotiantang','guifengshan'].map((poiId,i)=>{
    const p=points.find(p=>p.id===poiId)
    return {name:p.name,poiId,spotId:i?'':poiId,district:p.district,period:i?'下午':'上午',durationMinutes:60,note:''}
  })
  const draft={title:'同区一日游',span:1,conditions,days:[{day:1,items}]}
  facts.pois.find(p=>p.id==='gudou').planning={excludedPeriods:['上午','下午','晚上']}
  const selections=[],intents=[]
  const {db,call}=setup((messages,opts)=>{
    assert.equal(opts.phase,'add_selection')
    const input=JSON.parse(messages.at(-1).content)
    selections.push(input)
    return JSON.stringify({ids:selections.length===1?['gudou']:['invented','renminhuitang','yamen']})
  },{intentReply:input=>{
    intents.push(input)
    if(input.message==='这套规划合理吗')return JSON.stringify({intent:'review',answer:'新增两站都在新会区。'})
    if(intents.length===1)return JSON.stringify({intent:'clarify',answer:'想去哪一天？'})
    return JSON.stringify({intent:'add',explicit:true,quote:input.message,addCount:'several'})
  }})
  db.put('chat_sessions',owner,{version:0,planning:{status:'generated',conditions,draftMessageId:id},messages:[
    {id,role:'assistant',text:draft.title,draft},{role:'user',text:'你看着来'},{role:'assistant',text:'想增加哪个景点？'}]})
  await run(facts,async()=>{
    const res=await call('agent.run',{conversation:true,version:0,message:'没有想法，只是想去多几个地方'},'add-auto-1')
    assert.ok(res.ok,JSON.stringify(res.error))
    const answer=res.data.messages.at(-1)
    assert.equal(intents.length,2)
    assert.equal(selections.length,2)
    assert.deepEqual(selections[1].feedback[0].ids,['gudou'])
    assert.match(selections[1].feedback[0].reasons[0],/时段/)
    assert.equal(answer.draft.days[0].items.length,5)
    const updated=answer.draft.days[0].items
    assert.deepEqual(updated.filter(p=>items.some(i=>i.poiId===p.poiId)),items)
    assert.equal(updated.find(p=>p.poiId==='renminhuitang').durationMinutes,20)
    assert.equal(updated.find(p=>p.poiId==='yamen').durationMinutes,45)
    assert.deepEqual(answer.draft.conditions,conditions)
    assert.equal(res.data.planning.autoSelect,true)
    const review=await call('agent.run',{conversation:true,version:1,message:'这套规划合理吗'},'review-auto-2')
    assert.equal(intents.at(-1).planning.autoSelect,true)
    assert.equal(review.data.messages.at(-1).draft,null)
    assert.deepEqual(review.data.messages.find(m=>m.id===answer.id).draft,answer.draft)
    assert.equal(review.data.planning.draftMessageId,answer.id)
    const saved=await call('chat.save',{messageId:answer.id},'save-auto-3')
    assert.ok(saved.ok,JSON.stringify(saved.error))
    assert.deepEqual(saved.data.trip.days[0].schedule,answer.draft.days[0].schedule)
  })
})

test('pending additions are scoped to one draft and require fresh authorization even for a delegated decision',async()=>{
  const id='a'.repeat(64),owner=require('../../cloudfunctions/api/shared/hash')('app\0alice')
  const conditions={span:1,region:'新会区',transport:'mixed',startDate:null,preferences:{relaxed:true}}
  const draft={title:'轻松游',span:1,conditions,days:[{day:1,items:[
    {name:'新会陈皮村',poiId:'chencun',spotId:'chencun',district:'新会区',period:'上午',durationMinutes:60}
  ]}]}
  const seen=[]
  const {db,call}=setup(()=>JSON.stringify({ids:['renminhuitang','yamen']}),{intentReply:input=>{
    seen.push(input)
    if(input.message==='你决定')return JSON.stringify({intent:'add',quote:input.message,explicit:true})
    return JSON.stringify({intent:'clarify',pendingAction:'add',addCount:'several',answer:'要把建议的地点加进草稿吗？'})
  }})
  db.put('chat_sessions',owner,{version:0,planning:{status:'generated',conditions,draftMessageId:id},
    messages:[{id,role:'assistant',text:draft.title,draft}]})
  const first=await call('agent.run',{conversation:true,version:0,message:'再去几个地方怎么样'},'pending-add-1')
  assert.equal(first.data.messages.at(-1).draft,null)
  const res=await call('agent.run',{conversation:true,version:1,message:'你决定'},'pending-add-2')
  assert.deepEqual(seen.at(-1).pendingAdd,{draftId:id,addCount:'several'})
  assert.equal(res.data.messages.at(-1).draft.days[0].items.length,3)
  assert.equal(res.data.messages.at(-1).draft.days[0].schedule.visits[0].startsAt,'10:00')
  assert.equal((await db.get('chat_sessions',owner)).pendingAdd,undefined)
})

test('a measured transfer is checked before insertion, survives save as a time slot and never overrides an explicit daily maximum',async()=>{
  const {pois}=require('../../cloudfunctions/api/knowledge.json')
  const start=pois.find(p=>p.id==='baishuidai'),target=pois.find(p=>p.id==='chenshaobai')
  const id='f'.repeat(64),owner=require('../../cloudfunctions/api/shared/hash')('app\0alice')
  for(const [minutes,dailyMax,success,startDate='2026-12-18'] of [[10,2,true],[90,2,false],[10,1,false],[10,2,true,null]]){
    const conditions={span:1,region:start.district,startDate,transport:'drive',schedule:{periods:['上午'],dailyMax}}
    const draft={title:'上午自驾',span:1,conditions,days:[{day:1,items:[
      {poiId:start.id,spotId:'',name:start.name,district:start.district,period:'上午',durationMinutes:90,note:''}
    ]}]}
    const routes=[]
    const {call,db}=setup(()=>assert.fail('named stop'),{intentReply:({message})=>JSON.stringify({
      intent:'add',explicit:true,quote:message,pointName:target.name,period:'上午'
    }),maps:async(action)=>{
      routes.push(action)
      return action==='route.matrix'?{seconds:[[0,600],[600,0]]}:{durationSeconds:minutes*60}
    }})
    db.put('chat_sessions',owner,{version:0,messages:[{id,role:'assistant',draft}],planning:{status:'generated',conditions,draftMessageId:id}})
    const result=await call('agent.run',{version:0,message:'上午增加'+target.name,conversation:true},'drive-append')
    const answer=result.data.messages.at(-1)
    assert.equal(!!answer.draft,success,answer.text)
    assert.deepEqual(result.data.messages[0].draft,draft)
    if(dailyMax===1){
      assert.match(answer.text,/每天最多1站/)
      assert.equal(answer.choices,undefined)
      assert.equal(routes.length,0)
    }else assert.ok(routes.includes('route.leg'))
    if(!success){
      assert.equal(result.data.planning.draftMessageId,id)
      continue
    }
    const schedule=answer.draft.days[0].schedule
    assert.equal(schedule.visits[1].plannedEnd,'11:55')
    assert.equal(schedule.legs[0].estimatedMinutes,null)
    const saved=await call('chat.save',{messageId:answer.id,startDate:'2026-12-18'},'save-drive-append')
    assert.ok(saved.ok,JSON.stringify(saved.error))
    assert.deepEqual(saved.data.trip.days[0].schedule,{...schedule,date:'2026-12-18'})
  }
})
