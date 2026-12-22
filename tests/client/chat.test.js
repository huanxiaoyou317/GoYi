const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const values=new Map(),requests=[],modelCalls=[]
const db=memory()
const model=async (messages,options)=>{
  if(options?.phase==='intent')return JSON.stringify({intent:'plan',explicit:true,quote:'江门半日游',totalDays:.5,durationQuote:'半日'})
  modelCalls.push(messages)
  return JSON.stringify({kind:'answer',text:'在长堤慢慢参观骑楼。',refs:['changdi'],draft:{title:'江门半日',span:.5,days:[{day:1,items:[{id:'changdi',period:'下午',durationMinutes:60,note:'参观骑楼外观'}]}]}})
}
const api=createApi({db,appId:'app',model})
let transport=async args=>{requests.push(structuredClone(args.data));return{result:await api(args.data,{APPID:'app',OPENID:'alice'})}}
global.wx={getStorageSync:k=>values.get(k)||'',setStorageSync:(k,v)=>values.set(k,v),removeStorageSync:k=>values.delete(k),getStorageInfoSync:()=>({keys:[...values.keys()]}),cloud:{callFunction:args=>transport(args)}}
const chat=require('../../miniprogram/services/chat')
const trips=require('../../miniprogram/services/trips')
const user=require('../../miniprogram/services/user')

test('quiz mapping sends only supported preference labels without pre-classifying the question on the phone',()=>{
  const answers={who:'一家人',expect:{'酒店躺平':45,'当地美食':100,'历史文化':75,'自然风光':0},
    surprise:['发现隐藏景点','认识新朋友','赶上特色活动'],annoy:['行程太满','起得太早','路上太久','景点拥挤','过度省钱'],care:['需要无障碍设施','会带宠物','容易高反'],private:'do not send'}
  values.set('quiz_answers',answers)
  const payload=chat.question('江门半天怎么玩',0,'',false)
  assert.deepEqual(payload.preferences,{party:'family',interests:['food','history'],interestWeights:{food:100,history:75},family:true,restWeight:100,lateStart:true,preferShortTransfers:true,avoidCrowds:true,lowWalking:true,includeNearby:true})
  assert.equal(JSON.stringify(payload).includes('会带宠物'),false);assert.equal(JSON.stringify(payload).includes('do not send'),false)
  assert.equal('preferences' in chat.question('介绍长堤',0,'',false),true)
  assert.equal('preferences' in chat.question('长堤拍了什么',0,'',true),true)
  assert.equal('preferences' in chat.question('第二天换一个景点',0,'',true),true)
  assert.equal('preferences' in chat.question('换个点',0,'trip',false),true)
  const selected=chat.question('轻松些',0,'',false,'a'.repeat(64))
  assert.equal(selected.draftMessageId,'a'.repeat(64));assert.equal(selected.preferences.restWeight,100)
  assert.equal('draftMessageId' in chat.question('介绍长堤',0,'',false),false)
  values.delete('quiz_answers')
  assert.deepEqual(chat.preferences(null),{interests:[],family:false,lateStart:false,avoidCrowds:false,lowWalking:false,includeNearby:false})
  assert.equal(chat.preferences({care:['容易晕车晕船','会带小朋友','避免剧烈运动']}).preferShortTransfers,true)
  assert.equal(chat.preferences({care:['容易晕车晕船','会带小朋友','避免剧烈运动']}).family,true)
  assert.equal(chat.preferences({care:['容易晕车晕船','会带小朋友','避免剧烈运动']}).lowWalking,true)
})
test('real chat client and dispatcher recover lost send/save/reset responses; reset keeps trips and full clear erases content',async()=>{
  assert.equal((await chat.call('history')).messages.length,0)
  const direct=transport,lost=new Set()
  transport=async args=>{
    const result=await direct(args),action=args.data.action
    if(['chat.send','chat.save','chat.reset'].includes(action)&&!lost.has(action)){lost.add(action);throw new Error('network response lost')}
    return result
  }
  const question=chat.question('江门半日游',0,'',false)
  await assert.rejects(chat.call('send',question,'question-request-001'),{code:'NETWORK_ERROR'})
  const history=await chat.call('send',question,'question-request-001')
  assert.equal(history.messages.length,2);assert.equal(modelCalls.length,1)
  assert.equal((await trips.list('owned')).items.length,0)
  const data={messageId:history.messages[1].id,startDate:'2026-11-18'}
  await assert.rejects(chat.call('save',data,'save-request-001'),{code:'NETWORK_ERROR'})
  const saved=await chat.call('save',data,'save-request-001')
  assert.equal(saved.history.messages[1].savedTripId,saved.trip.id)
  assert.equal((await trips.list('owned')).items.length,1)
  assert.equal(saved.trip.days[0].items[0].period,'下午')
  assert.ok([...values.keys()].some(k=>k.startsWith('gx_cloud_v1_')))
  assert.equal([...values.keys()].some(k=>k.includes('chat')),false)
  await assert.rejects(chat.call('reset',{},'reset-request-001'),{code:'NETWORK_ERROR'})
  assert.equal((await chat.call('reset',{},'reset-request-001')).messages.length,0)
  assert.equal((await trips.list('owned')).items.length,1)
  const again=await chat.call('send',chat.question('江门半日游',2,'',false),'question-request-002')
  assert.equal(again.messages.length,2)
  assert.equal((await chat.call('reset',{},'reset-request-001')).messages.length,2)
  transport=async()=>{throw new Error('offline')}
  await assert.rejects(chat.call('history'),{code:'NETWORK_ERROR'})
  transport=direct
  await user.clear()
  assert.equal((await chat.call('history')).messages.length,0)
  assert.equal((await trips.list('owned')).items.length,0)
  assert.equal(requests.filter(r=>r.action==='chat.send').length,3)
})

test('actual assistant page saves once, restores after restart, adjusts an old card and preserves trips when history is cleared',async()=>{
  const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
  const root=path.resolve(__dirname,'../../miniprogram'),database=memory(),sent=[],generated=[]
  let now=1794844800000,sequence=0,lost='',modal,operation
  const point=(id,period='下午')=>({id,period,durationMinutes:60,note:'按现场安排游览'})
  const server=createApi({db:database,appId:'app',now:()=>now,model:async (messages,options)=>{
    if(options?.phase==='intent'){
      const {message}=JSON.parse(messages[1].content)
      return JSON.stringify({intent:message.startsWith('介绍长堤')?'research':'plan',explicit:true,quote:message,...(message==='江门2日游'?{totalDays:2,durationQuote:'2日'}:message==='日期待定'?{fields:{startDate:null}}:{})})
    }
    generated.push(messages)
    if(options?.tools){
      if(messages[1].content.includes('<user_input trust="untrusted">介绍长堤')&&messages.at(-1).role==='tool'){
        return {toolCalls:[{id:'show-changdi',type:'function',function:{
          name:'submit_view',arguments:JSON.stringify({layout:'places',slots:{ids:['changdi']}})
        }}]}
      }
      return require('./agent-plan-model')([[point('changdi')],[point('yamen')]])(messages)
    }
    const question=messages.at(-1).content
    const draft=question.includes('第二天改去开平')?{title:'修改第二天',span:1,days:[{day:2,items:[point('zilicun')]}]}:
      question.includes('2日游')||question.includes('按已确认的出游条件生成行程')?{title:'江门两日',span:2,days:[{day:1,items:[point('changdi')]},{day:2,items:[point('yamen')]}]}:null
    return JSON.stringify({kind:'answer',text:'请按现场安排游览。',refs:['changdi'],draft})
  }})
  const direct=async(action,data={},actor='alice')=>{
    const result=await server({action,data,requestId:'page-flow-'+(++sequence)},{APPID:'app',OPENID:actor})
    assert.equal(result.ok,true,JSON.stringify(result));return result.data
  }
  transport=async args=>{
    sent.push(structuredClone(args.data))
    const result=await server(args.data,{APPID:'app',OPENID:'alice'})
    if(args.data.action===lost){lost='';throw new Error('network response lost')}
    return{result}
  }
  values.clear()
  Object.assign(global.wx,{showModal:o=>{modal=o},navigateTo(){throw new Error('saving must stay in the conversation')}})
  const open=async()=>{
    for(const file of Object.keys(require.cache))if(file.startsWith(path.join(root,'services')+path.sep))delete require.cache[file]
    const filename=path.join(root,'pages/ai/ai.js');let definition
    vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx:global.wx,require:name=>require(path.resolve(path.dirname(filename),name))})
    const p=Object.assign({},definition,{data:structuredClone(definition.data),setData(v){Object.assign(this.data,v)}})
    const run=p.run.bind(p);p.run=()=>{operation=run();return operation}
    p.onLoad();await p.onShow();return p
  }
  let p=await open()
  p.onInput({detail:{value:'江门2日游'}});await p.send();assert.equal(generated.length,0,'first-use disclosure gates send')
  p.closeNotice();lost='agent.run';await p.send()
  assert.equal(p.pending.action,'send');assert.equal(p.data.input,'江门2日游')
  await p.retry();assert.equal(generated.length,0,'collecting conditions must not call the model');assert.equal(p.data.plan.status,'clarify')
  assert.deepEqual([...p.data.plan.missing].sort(),['startDate','transport'].sort())
  p.pickTransport({currentTarget:{dataset:{v:'drive'}}});await p.submitClarify()
  assert.equal(p.data.plan,null);assert.match(p.data.msgs.at(-1).text,/哪天出发/)
  p.onInput({detail:{value:'日期待定'}});await p.send()
  assert.equal(p.data.plan.status,'ready');assert.equal(generated.length,0)
  await p.confirmPlan();assert.equal(generated.length,2)
  const at=p.data.msgs.length-1
  const card=p.data.msgs[at],event={currentTarget:{dataset:{id:card.id}}}
  assert.ok(card.draft);assert.equal((await direct('trip.list')).items.length,0)
  p.dateChange({...event,detail:{value:'2026-11-18'}});p.saveDraft(event)
  modal.success({confirm:false});assert.equal((await direct('trip.list')).items.length,0)
  lost='chat.save';p.saveDraft(event);modal.success({confirm:true});await operation
  assert.equal(p.pending.action,'save');assert.equal((await direct('trip.list')).items.length,1)
  await p.retry();const tripId=p.data.msgs[at].savedTripId
  assert.ok(tripId);assert.equal((await direct('trip.list')).items.length,1)
  p.onUnload();p=await open()
  assert.equal(p.data.msgs[at].savedTripId,tripId);assert.equal(p.data.dates[card.id],'2026-11-18')
  assert.equal(p.data.showNotice,false);assert.equal((await direct('chat.history',{},'bob')).messages.length,0)
  for(let i=0;i<6;i++){
    now+=61000;p.onInput({detail:{value:'介绍长堤 '+i}});await p.send();assert.equal(p.data.operationError,'')
  }
  await p.adjustDraft(event);p.onInput({detail:{value:'第二天改去开平'}})
  const sentBeforeChoice=sent.length
  await p.send()
  assert.equal(sent.length,sentBeforeChoice)
  assert.match(p.data.target.dayLabels[0],/选择/)
  assert.match(p.data.target.dayLabels[1],/第 1 天/)
  p.chooseEditDay({detail:{value:'2'}})
  now+=61000;await p.send()
  assert.equal(sent.filter(r=>r.action==='chat.send').at(-1).data.draftMessageId,card.id)
  const serverDraft=(await direct('chat.history')).messages.find(m=>m.id===card.id).draft
  assert.ok(generated.at(-1)[0].content.includes(JSON.stringify(serverDraft)))
  const preview=p.data.msgs.at(-1),before=await direct('trip.get',{id:tripId})
  assert.equal(before.days[1].items[0].spotId,'yamen','preview must not mutate the trip')
  assert.equal(preview.draft.before[0].spotId,'yamen')
  assert.deepEqual(sent.filter(r=>r.action==='chat.send').at(-1).data.editScope,{baseVersion:before.version,day:2})
  p.saveDraft({currentTarget:{dataset:{id:preview.id}}});modal.success({confirm:false})
  assert.deepEqual(await direct('trip.get',{id:tripId}),before)
  p.saveDraft({currentTarget:{dataset:{id:preview.id}}});modal.success({confirm:true});await operation
  const after=await direct('trip.get',{id:tripId})
  assert.equal(after.days[1].items[0].spotId,'zilicun');assert.deepEqual(after.days[0],before.days[0])
  assert.equal((await direct('trip.list')).items.length,1)
  now+=61000;p.chooseEditDay({detail:{value:'2'}});p.onInput({detail:{value:'第二天改去开平'}});await p.send()
  const stale=p.data.msgs.at(-1)
  await direct('trip.update',{id:tripId,expectedVersion:after.version,route:{name:'其他页面的新名称',city:after.city,startDate:after.startDate,days:after.days.map(day=>({items:day.items}))}})
  p.saveDraft({currentTarget:{dataset:{id:stale.id}}});modal.success({confirm:true});await operation
  assert.equal(p.data.stale[stale.id],true);assert.equal((await direct('trip.get',{id:tripId})).name,'其他页面的新名称')
  const count=p.data.msgs.length
  p.clearHistory();modal.success({confirm:false});assert.equal(p.data.msgs.length,count)
  p.clearHistory();modal.success({confirm:true});await operation
  assert.equal(p.data.msgs.length,0);assert.equal((await direct('trip.list')).items.length,1)
  p.onUnload();p=await open();assert.equal(p.data.msgs.length,0)
  assert.equal([...values.keys()].some(k=>k.includes('chat')),false,'chat content must not be cached locally')
})

test('short-transfer and low-strength rest preferences allow an explicitly chosen cross-district three-stop day',()=>{
  const profile=chat.preferences({annoy:['路上太久'],expect:{'酒店躺平':1}})
  const prefs=require('../../cloudfunctions/api/shared/ai-content').preferences(profile)
  assert.equal(prefs.restWeight,1)
  assert.equal(prefs.preferShortTransfers,true)
  const items=['台山市','开平市','开平市'].map(district=>({district,period:'下午'}))
  const {allowsDay}=require('../../cloudfunctions/api/shared/plan-rules')
  assert.equal(allowsDay(items,prefs),true)
  assert.equal(allowsDay(items,{...prefs,sameDistrict:true}),false)
  assert.equal(allowsDay(items,{...prefs,relaxed:true}),true)
})

test('provisional visit times are visibly estimated and never describe an unknown route as verified',()=>{
  const {formatSpot}=require('../../miniprogram/utils/schedule')
  const spot=formatSpot({name:'测试站'},2,{visits:[{itemIndex:2,plannedStart:'13:15',plannedEnd:'14:15'}],
    legs:[{from:{itemIndex:1},to:{itemIndex:2},transport:'drive',status:'unverified',estimatedMinutes:null}]})
  assert.equal(spot.timeText,'预计 13:15-14:15')
  assert.match(spot.legText,/耗时待核实/)
})
