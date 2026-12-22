const {test}=require('node:test')
const assert=require('node:assert/strict')
const {draw}=require('../../cloudfunctions/api/shared/blindbox')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const conditions={span:1,region:'新会区',startDate:null,transport:'drive',preferences:{includeNearby:true,relaxed:true}}
test('blindbox draws known same-district stops, excludes previous combination and rejects insufficient pool',()=>{
 const first=draw(conditions,null,()=>0)
 assert.equal(first.draft.days.length,1)
 assert.equal(first.draft.days[0].items.length,2)
 assert.ok(first.draft.days[0].items.every(i=>i.district==='新会区'))
 const second=draw(conditions,first.draft,()=>0)
 assert.notDeepEqual(second.draft.days[0].items.map(i=>i.poiId).sort(),first.draft.days[0].items.map(i=>i.poiId).sort())
 assert.equal(draw({...conditions,region:'鹤山市',preferences:{includeNearby:false}},null,()=>0).draft,null)
 assert.equal(draw({...conditions,span:2},null,()=>0).draft,null)
})
test('blindbox confirmation is scoped, idempotent, distinct from normal plan and saves through existing route history',async()=>{
 const api=createApi({db:memory(),appId:'app',now:()=>1794844800000})
 const call=(action,data,id,actor='alice')=>api({action,data,requestId:id},{APPID:'app',OPENID:actor})
 const ready=await call('chat.send',{intent:'plan',message:'重新规划新会一天，自驾，日期待定',conditions:{restart:true,span:1,region:'新会区',startDate:null,transport:'drive'},version:0,preferences:{includeNearby:true}},'blind-ready')
 const data={version:ready.data.version,summaryId:ready.data.planning.summaryId}
 assert.equal((await call('chat.blindbox',data,'blind-confirm','bob')).error.code,'AI_HISTORY_CHANGED')
 const result=await call('chat.blindbox',data,'blind-confirm')
 assert.equal(result.ok,true,JSON.stringify(result))
 assert.equal(result.data.messages.at(-1).draft.source,'blindbox')
 assert.deepEqual((await call('chat.blindbox',data,'blind-confirm')).data,result.data)
 assert.equal((await call('chat.plan',data,'blind-confirm')).error.code,'IDEMPOTENCY_CONFLICT')
 assert.equal((await call('chat.blindbox',data,'blind-stale')).error.code,'AI_HISTORY_CHANGED')
 const saved=await call('chat.save',{messageId:result.data.messages.at(-1).id,startDate:'2026-12-08'},'blind-save')
 assert.equal(saved.ok,true,JSON.stringify(saved))
 assert.equal(saved.data.trip.days.length,1)
})

test('blindbox accepts six consecutive confirmed redraws within one minute',async()=>{
 const api=createApi({db:memory(),appId:'app',now:()=>1794844800000})
 let seq=0
 const call=(action,data)=>api({action,data,requestId:'blind-round-'+(++seq)},{APPID:'app',OPENID:'alice'})
 let version=0,prior
 for(let round=0;round<6;round++){
  const ready=await call('chat.send',{intent:'plan',version,message:'重新规划新会一天，自驾，日期待定',conditions:{restart:true,span:1,region:'新会区',startDate:null,transport:'drive'},preferences:{includeNearby:true}})
  assert.equal(ready.ok,true);version=ready.data.version
  const result=await call('chat.blindbox',{version,summaryId:ready.data.planning.summaryId})
  assert.equal(result.ok,true,JSON.stringify(result));version=result.data.version
  const draft=result.data.messages.at(-1).draft
  const sig=draft.days[0].items.map(i=>i.poiId).sort().join('|')
  if(prior)assert.notEqual(sig,prior)
  prior=sig
 }
 const reset=await call('chat.reset',{})
 const ready=await call('chat.send',{intent:'plan',version:reset.data.version,message:'新会一天，自驾，日期待定',conditions:{restart:true,span:1,region:'新会区',startDate:null,transport:'drive'}})
 assert.equal((await call('chat.blindbox',{version:ready.data.version,summaryId:ready.data.planning.summaryId})).ok,true)
})

test('blindbox distinguishes an exhausted pool and requires explicit reuse to return its sole valid pair',()=>{
 const knowledgeContext=require('../../cloudfunctions/api/shared/knowledge-context')
 const snapshot=require('../../cloudfunctions/api/knowledge.json')
 const compact={...snapshot,pois:snapshot.pois.filter(p=>['qimingli','gulaoshuixiang','dayanshan'].includes(p.id))}
 knowledgeContext.run(compact,()=>{
  const c={...conditions,region:'蓬江区'}
  const first=draw(c,null,()=>0)
  const exhausted=draw(c,first.draft,()=>0)
  assert.equal(exhausted.blindboxStatus,'exhausted')
  assert.equal(exhausted.draft,null)
  const reused=draw(c,first.draft,()=>0,true)
  assert.ok(reused.draft)
  assert.deepEqual(reused.draft.days[0].items.map(i=>i.poiId).sort(),first.draft.days[0].items.map(i=>i.poiId).sort())
  assert.equal(draw({...c,region:'鹤山市',preferences:{includeNearby:false}},first.draft,()=>0,true).draft,null)
 })
})

test('explicit blindbox reuse is revalidated by the API and binds the choice into request idempotency',async()=>{
 const snapshot=require('../../cloudfunctions/api/knowledge.json')
 const {publish}=require('../../cloudfunctions/api/shared/knowledge-store')
 const rules=require('../../cloudfunctions/api/shared/plan-rules').list()
 const db=memory()
 await publish(db,{spots:snapshot.spots,pois:snapshot.pois.filter(p=>['qimingli'].includes(p.id)),rules},null,'admin',1)
 const api=createApi({db,appId:'app',now:()=>1794844800000,knowledgeSource:'database'})
 let sequence=0
 const call=(action,data,id='reuse-api-'+(++sequence))=>api({action,data,requestId:id},{APPID:'app',OPENID:'alice'})
 const prepare=version=>call('chat.send',{version,intent:'plan',message:'重新规划蓬江一天，自驾，日期待定',conditions:{restart:true,span:1,region:'蓬江区',startDate:null,transport:'drive'},preferences:{includeNearby:true}})
 const first=await prepare(0)
 const draw=await call('chat.blindbox',{version:first.data.version,summaryId:first.data.planning.summaryId})
 const next=await prepare(draw.data.version)
 const exhausted=await call('chat.blindbox',{version:next.data.version,summaryId:next.data.planning.summaryId})
 assert.equal(exhausted.data.messages.at(-1).blindboxStatus,'exhausted')
 const data={version:exhausted.data.version,summaryId:exhausted.data.planning.summaryId,reuse:true}
 assert.equal((await call('chat.blindbox',{...data,reuse:'yes'})).error.code,'INVALID_INPUT')
 const reused=await call('chat.blindbox',data,'explicit-reuse-1')
 assert.equal(reused.ok,true,JSON.stringify(reused))
 assert.deepEqual(reused.data.messages.at(-1).draft.days[0].items.map(i=>i.poiId).sort(),['changdi','qimingli'])
 assert.deepEqual((await call('chat.blindbox',data,'explicit-reuse-1')).data,reused.data)
 assert.equal((await call('chat.blindbox',{...data,reuse:false},'explicit-reuse-1')).error.code,'IDEMPOTENCY_CONFLICT')
})
