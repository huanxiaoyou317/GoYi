const test=require('node:test')
const assert=require('node:assert/strict')
let definition
global.Page=page=>{definition=page}
require('../../miniprogram/pages/agent-view/agent-view')
const chat=require('../../miniprogram/services/chat')
const request=require('../../miniprogram/services/request')
const user=require('../../miniprogram/services/user')
function page(){
  return {...definition,data:structuredClone(definition.data),setData(next){Object.assign(this.data,next)}}
}
function history(view){
  return {version:1,messages:[{id:'a'.repeat(64),role:'assistant',agentView:{knowledgeVersion:'v1',...view}}]}
}
test('opens all five stored layouts, keeps knowledge version metadata out of the UI, and fails closed on unknown slots',async t=>{
  t.mock.method(user,'me',async()=>({id:'owner',epoch:0}))
  t.mock.method(request,'call',async()=>({knowledgeVersion:'v2'}))
  let view
  t.mock.method(chat,'call',async()=>history(view))
  for(const [layout,slots] of Object.entries({plan:{days:[],actions:[]},places:{places:[]},trip:{trip:{}},clarify:{question:'多久？',options:['半天']},refuse:{reason:'资料不足'}})){
    view={layout,slots}
    const p=page();p.onLoad({id:'a'.repeat(64)});await p.onShow()
    assert.equal(p.data.view.layout,layout);assert.equal(p.data.view.knowledgeVersion,'v1')
  }
  for(const bad of [{layout:'html',slots:{}},{layout:'places',slots:{html:'x'}}]){
    view=bad
    const p=page();p.onLoad({id:'a'.repeat(64)});await p.onShow()
    assert.equal(p.data.view,null);assert.match(p.data.error,/当前版本无法显示/)
  }
})
test('save requires date and explicit confirmation, reuses the same ID after uncertain transport',async t=>{
  let accept=false,ids=[]
  global.wx={showModal:opts=>opts.success({confirm:accept})}
  t.mock.method(chat,'call',async(action,data,id)=>{
    assert.equal(action,'save');ids.push(id)
    if(ids.length===1)throw Object.assign(new Error('网络中断'),{uncertain:true})
    return {trip:{id:'b'.repeat(64)}}
  })
  const p=page();p.onLoad({id:'a'.repeat(64)})
  p.setData({view:{layout:'plan',slots:{actions:[{kind:'save'}]}}})
  const event={currentTarget:{dataset:{index:0}}}
  await p.act(event);assert.equal(ids.length,0)
  p.setData({date:'2026-12-17'})
  await p.act(event);assert.equal(ids.length,0)
  accept=true
  await p.act(event);await p.act(event)
  assert.equal(ids.length,2);assert.equal(ids[0],ids[1])
})
test('route buttons bind confirmation to the stored action and reject retries with a different action',async t=>{
  const trips=require('../../miniprogram/services/trips')
  let accepted=false
  global.wx={showModal:opts=>opts.success({confirm:accepted})}
  const writes=[]
  t.mock.method(trips,'applyAgentAction',async(...args)=>{
    writes.push(args)
    if(writes.length===1)throw Object.assign(new Error('网络超时'),{uncertain:true})
    if(writes.length===3)throw Object.assign(new Error('版本更新'),{code:'CONFLICT'})
  })
  const p=page();p.onLoad({id:'a'.repeat(64)})
  p.setData({view:{layout:'places',slots:{actions:[
    {kind:'add',tripId:'trip',version:3,day:2,item:{name:'陈皮村'}},
    {kind:'remove',tripId:'trip',version:3,day:2,index:1,name:'车站'}
  ]}}})
  const click=index=>p.act({currentTarget:{dataset:{index}}})
  await click(0);assert.equal(writes.length,0)
  accepted=true
  await click(0);await click(1);assert.equal(writes.length,1)
  await click(0);assert.deepEqual(writes[0],writes[1])
  assert.deepEqual(writes[0].slice(0,4),['trip',3,'a'.repeat(64),0])
  await click(1);assert.match(p.data.error,/版本已更新/)
})
test('a historical clarification cannot change the current conversation',async t=>{
  t.mock.method(chat,'agent',async()=>assert.fail('stale followup'))
  const p=page();p.onLoad({id:'a'.repeat(64)})
  p.setData({view:{layout:'clarify',slots:{options:['半天']}}});p.latest=false
  await p.clarify({currentTarget:{dataset:{choice:'半天'}}})
  assert.match(p.data.error,/历史追问/)
})
test('real mini-program services open the generated message and save the server draft after confirmation',async()=>{
  const {createApi}=require('../../cloudfunctions/api/core')
  const {memory}=require('../backend/memory')
  const {deepseekModel}=require('../../cloudfunctions/api/shared/ai-model')
  const traces=[]
  const model=deepseekModel({DEEPSEEK_API_KEY:'fixture'},async(_,opts)=>{
    const body=JSON.parse(opts.body)
    if(!body.tools){
      const {message}=JSON.parse(body.messages[1].content)
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({intent:'plan',explicit:true,quote:message,...({totalDays:1,durationQuote:'一日',fields:{region:'新会区',transport:'drive'}})})}}]})}
    }
    const grounded=body.messages.some(m=>m.role==='tool'&&m.content.includes('<knowledge_evidence'))
    const name=grounded?'submit_view':'knowledge_get'
    const args=grounded?{layout:'plan',slots:{days:[[{id:'chencun',period:'下午'}]]}}:{ids:['chencun']}
    return {ok:true,json:async()=>({choices:[{message:{content:null,tool_calls:[{type:'function',id:'id-'+name,function:{name,arguments:JSON.stringify(args)}}]}}]})}
  })
  const api=createApi({db:memory(),appId:'fixture-app',model})
  const storage=new Map()
  global.wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),removeStorageSync:k=>storage.delete(k),
    getStorageInfoSync:()=>({keys:[...storage.keys()]}),showModal:o=>o.success({confirm:true}),
    cloud:{callFunction:async({data})=>{traces.push(data.action);return {result:await api(data,{APPID:'fixture-app',OPENID:'synthetic-traveler'})}}}}
  const result=await chat.agent({message:'我要自驾去江门新会一日游',version:0},'entry-to-agent-view')
  const p=page();p.onLoad({id:result.answerId});await p.onShow()
  assert.equal(p.data.view.layout,'plan')
  assert.equal(p.data.view.slots.days[0].items[0].name,'新会陈皮村')
  assert.equal(p.data.view.layout,'plan')
  assert.equal(traces.includes('chat.save'),false)
  p.pickDate({detail:{value:'2026-12-12'}})
  await p.act({currentTarget:{dataset:{index:0}}})
  assert.equal(p.data.saved,true)
  const list=await require('../../miniprogram/services/trips').list('owned')
  assert.equal(list.items[0].days[0].items[0].name,'新会陈皮村')
  assert.equal(traces.filter(action=>action==='chat.save').length,1)
})
