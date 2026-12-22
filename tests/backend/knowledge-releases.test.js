const {test}=require('node:test')
const assert=require('node:assert/strict')
const {memory}=require('./memory')
const snapshot=require('../../cloudfunctions/api/knowledge.json')
const rules=require('../../cloudfunctions/api/shared/plan-rules').list()
const payload=()=>({spots:structuredClone(snapshot.spots),pois:structuredClone(snapshot.pois),rules:structuredClone(rules)})
const store=()=>require('../../cloudfunctions/api/shared/knowledge-store')
const {createApi}=require('../../cloudfunctions/api/core')
const hash=require('../../cloudfunctions/api/shared/hash')
test('knowledge releases publish atomically, rollback with concurrency checks and retain five versions',async()=>{
 const db=memory(),s=store(),versions=[];let expectedVersion=null
 for(let i=0;i<6;i++){
  const facts=payload();facts.spots[0].summary='release '+i
  const result=await s.publish(db,facts,expectedVersion,'admin',i)
  expectedVersion=result.version;versions.push(result.version)
  assert.equal((await s.load(db)).spots[0].summary,'release '+i)
 }
 const current=await db.get('knowledge_releases','current')
 assert.equal(current.history.length,5)
 assert.equal(await db.get('knowledge_releases',versions[0]),null)
 await assert.rejects(s.activate(db,versions[1],'stale','admin',10),e=>e.safeCode==='CONFLICT')
 await s.activate(db,versions[1],expectedVersion,'admin',10)
 assert.equal((await s.load(db)).spots[0].summary,'release 1')
})
test('failed staging and corrupted releases cannot replace current or silently return bundled knowledge',async()=>{
 const s=store(),db=memory(),first=await s.publish(db,payload(),null,'admin',1)
 const transaction=db.transaction
 db.transaction=()=>Promise.reject(new Error('db unavailable'))
 const changed=payload();changed.spots[0].summary='failed'
 await assert.rejects(s.publish(db,changed,first.version,'admin',2))
 db.transaction=transaction
 assert.equal((await s.load(db)).version,first.version)
 const manifest=await db.get('knowledge_releases',first.version)
 db.put('knowledge_items',manifest.itemIds[0],{version:first.version,point:{id:'corrupt'},kind:'spot'})
 await assert.rejects(s.load(db),e=>e.safeCode==='KNOWLEDGE_UNAVAILABLE')
 await assert.rejects(s.load(memory()),e=>e.safeCode==='KNOWLEDGE_UNAVAILABLE')
})
test('publish rejects duplicate IDs, executable/unknown rules and unverified coordinates',async()=>{
 const s=store(),db=memory()
 for(const modify of [p=>p.pois.push(p.spots[0]),p=>p.rules[0].type='execute',p=>p.spots[0].location={lat:22,lng:113}]){
  const data=payload();modify(data)
  await assert.rejects(s.publish(db,data,null,'admin',1),e=>e.safeCode==='INVALID_INPUT')
 }
})
test('database mode isolates in-flight model knowledge across releases and reads latest on the next call',async()=>{
 const db=memory(),s=store(),first=await s.publish(db,payload(),null,'admin',1)
 let entered,release
 const started=new Promise(resolve=>{entered=resolve}),wait=new Promise(resolve=>{release=resolve})
 const api=createApi({db,appId:'app',knowledgeSource:'database',model:async()=>{
  entered();await wait
  return JSON.stringify({kind:'answer',text:'资料回答',refs:['changdi'],draft:null})
 }})
 const call=(action,data,requestId='knowledge-query')=>api({action,data,requestId},{APPID:'app',OPENID:'reader'})
 const pending=call('chat.send',{message:'介绍长堤',version:0,intent:'ask'},'inflight-query')
 await started
 const changed=payload();changed.spots[0].summary='new release'
 const next=await s.publish(db,changed,first.version,'admin',2)
 release()
 const reply=await pending
 assert.equal(reply.ok,true,JSON.stringify(reply))
 assert.equal(reply.data.messages.at(-1).knowledgeVersion,first.version)
 const query=await call('knowledge.get',{ids:['changdi']})
 assert.equal(query.data.knowledgeVersion,next.version)
 assert.equal(query.data.items[0].summary,'new release')
})
test('admin publication rejects spoofed privilege, retries idempotently and conflicts on changed content',async()=>{
 const db=memory(),api=createApi({db,appId:'app',knowledgeSource:'database',adminUserIds:[hash('app\0admin')]})
 const call=(data,who='admin')=>api({action:'knowledge.publish',requestId:'publish-operation',data},{APPID:'app',OPENID:who})
 const data={knowledge:payload(),expectedVersion:null}
 assert.equal((await call(data,'reader')).error.code,'FORBIDDEN')
 const first=await call(data)
 assert.equal(first.ok,true)
 assert.deepEqual(await call(data),first)
 const changed=structuredClone(data);changed.knowledge.spots[0].summary='changed'
 assert.equal((await call(changed)).error.code,'IDEMPOTENCY_CONFLICT')
})
test('database mode errors without a release while account and saved-trip reads remain available',async()=>{
 const api=createApi({db:memory(),appId:'app',knowledgeSource:'database'})
 const call=(action,data={})=>api({action,data,requestId:'uninitialized-db'},{APPID:'app',OPENID:'reader'})
 assert.equal((await call('knowledge.search')).error.code,'KNOWLEDGE_UNAVAILABLE')
 assert.equal((await call('user.me')).ok,true)
 assert.equal((await call('trip.get',{id:'a'.repeat(64)})).error.code,'NOT_FOUND')
})
test('a failed batch leaves current unchanged and staged rows cannot be read as a release',async()=>{
 const db=memory(),s=store(),first=await s.publish(db,payload(),null,'admin',1),transaction=db.transaction
 db.transaction=fn=>transaction(tx=>fn({...tx,set:async(c,id,value)=>{
  if(c==='knowledge_rules')throw new Error('interrupted staging')
  return tx.set(c,id,value)
 }}))
 const next=payload();next.spots[0].summary='never visible'
 await assert.rejects(s.publish(db,next,first.version,'admin',2))
 db.transaction=transaction
 assert.equal((await s.load(db)).version,first.version)
 const staged=require('../../cloudfunctions/api/shared/knowledge-format').digest(next)
 await assert.rejects(s.readRelease(db,staged),e=>e.safeCode==='KNOWLEDGE_UNAVAILABLE')
})
test('published numeric rule parameters drive the request-scoped planner and unsupported values are rejected',async()=>{
 const db=memory(),s=store(),data=payload()
 data.rules.find(r=>r.id==='theme-score').params.weight=3
 const first=await s.publish(db,data,null,'admin',1)
 await require('../../cloudfunctions/api/shared/knowledge-context').run(await s.load(db),async()=>{
  assert.equal(require('../../cloudfunctions/api/shared/plan-rules').preferenceScore({planning:{interests:['nature']}},{interests:['nature']}),3)
 })
 const invalid=payload();invalid.rules.find(r=>r.id==='theme-score').params.weight=100
 await assert.rejects(s.publish(db,invalid,first.version,'admin',2),e=>e.safeCode==='INVALID_INPUT')
 assert.equal((await s.load(db)).version,first.version)
})
test('saved trips remain readable after a referenced point is removed; route edits use the new knowledge',async()=>{
 const db=memory(),s=store(),first=await s.publish(db,payload(),null,'admin',1)
 const api=createApi({db,appId:'app',knowledgeSource:'database'})
 const call=(action,data,requestId)=>api({action,data,requestId},{APPID:'app',OPENID:'reader'})
 const route={name:'合成行程',city:'江门',startDate:'2026-12-01',days:[{items:[{name:'长堤历史文化街区',spotId:'changdi'}]}]}
 const created=await call('trip.create',route,'create-old-point')
 assert.equal(created.ok,true)
 const changed=payload();changed.spots=changed.spots.filter(p=>p.id!=='changdi')
 await s.publish(db,changed,first.version,'admin',2)
 assert.equal((await call('trip.get',{id:created.data.id},'get-old-point')).ok,true)
 assert.equal((await call('trip.update',{id:created.data.id,expectedVersion:1,route},'edit-old-point')).error.code,'INVALID_INPUT')
})
test('publication and cleanup use bounded transactions and resume interrupted staging',async()=>{
 const db=memory(),transaction=db.transaction,s=store();let interrupted=false,maximum=0
 db.transaction=fn=>transaction(async tx=>{
  let count=0
  const wrapped=Object.fromEntries(['get','set','remove'].map(method=>[method,async(...args)=>{
   count++;maximum=Math.max(maximum,count)
   assert.ok(count<=14,'transaction must remain bounded')
   if(!interrupted&&method==='set'&&args[0]==='knowledge_rules'){interrupted=true;throw new Error('interrupted batch')}
   return tx[method](...args)
  }]))
  return fn(wrapped)
 })
 await assert.rejects(s.publish(db,payload(),null,'admin',1))
 assert.equal(await db.get('knowledge_releases','current'),null)
 const first=await s.publish(db,payload(),null,'admin',2)
 assert.equal((await s.load(db)).version,first.version)
 let previous=first.version
 for(let i=0;i<6;i++){
  const p=payload();p.spots[0].summary='bounded '+i
  previous=(await s.publish(db,p,previous,'admin',3+i)).version
 }
 assert.ok(maximum<=14)
})
test('content hashes match bundled knowledge and do not change for rule-only releases',async()=>{
 const db=memory(),s=store(),first=await s.publish(db,payload(),null,'admin',1)
 const before=await s.load(db)
 assert.equal(before.contentHash,JSON.parse(require('../../scripts/prepare-knowledge').build()).contentHash)
 assert.match(before.contentHash,/^[a-f0-9]{64}$/)
 const changed=payload();changed.rules.find(r=>r.id==='theme-score').params.weight=2
 const second=await s.publish(db,changed,first.version,'admin',2)
 assert.notEqual(first.version,second.version)
 assert.equal((await s.load(db)).contentHash,before.contentHash)
 changed.spots[0].summary='different knowledge'
 await s.publish(db,changed,second.version,'admin',3)
 assert.notEqual((await s.load(db)).contentHash,before.contentHash)
})
test('structured facts require valid field evidence and unknown facts stay absent',async()=>{
 const s=store(),db=memory()
 for(const change of [p=>p.spots[0].walking='low',p=>p.spots[0].openingWindows=[{weekday:1,windows:[]}],p=>p.spots[0].parking={price:0}]){
  const p=payload();change(p)
  await assert.rejects(s.publish(db,p,null,'admin',1),e=>e.safeCode==='INVALID_INPUT')
 }
 const p=payload();p.spots[0].walking='low';p.spots[0].fieldSources={...p.spots[0].fieldSources,walking:{label:'合成测试来源',url:'https://example.test/facts',verifiedOn:'2026-11-29'}}
 assert.ok((await s.publish(db,p,null,'admin',1)).version)
})
test('interrupted admin publication reserves its request identity before staging',async()=>{
 const db=memory(),transaction=db.transaction
 const api=createApi({db,appId:'app',adminUserIds:[hash('app\0admin')]})
 db.transaction=fn=>transaction(tx=>fn({...tx,set:async(c,id,row)=>{
  if(c==='knowledge_items')throw new Error('interrupted')
  return tx.set(c,id,row)
 }}))
 const data={knowledge:payload(),expectedVersion:null}
 const call=body=>api({action:'knowledge.publish',requestId:'interrupted-publish',data:body},{APPID:'app',OPENID:'admin'})
 assert.equal((await call(data)).ok,false)
 db.transaction=transaction
 const changed=structuredClone(data);changed.knowledge.spots[0].summary='changed after timeout'
 assert.equal((await call(changed)).error.code,'IDEMPOTENCY_CONFLICT')
 assert.equal((await call(data)).ok,true)
})
test('cleanup resumes failures and protects retained versions',async()=>{
 const db=memory(),s=store();let previous=null,old
 for(let i=0;i<6;i++){
  const p=payload();p.spots[0].summary='release '+i
  const transaction=db.transaction
  if(i===5)db.transaction=fn=>transaction(tx=>fn({...tx,remove:async()=>{throw new Error('cleanup interrupted')}}))
  const result=await s.publish(db,p,previous,'admin',i)
  if(i===0)old=result.version
  previous=result.version;db.transaction=transaction
 }
 assert.ok((await db.get('knowledge_releases','current')).pendingCleanup.includes(old))
 while((await s.cleanup(db)).pending){}
 assert.equal(await db.get('knowledge_releases',old),null)
 await assert.rejects(s.cleanup(db,undefined,previous),e=>e.safeCode==='CONFLICT')
})
test('abandoned stages can be discarded without reviving a partially deleted release',async()=>{
 const db=memory(),s=store(),transaction=db.transaction,p=payload()
 db.transaction=fn=>transaction(tx=>fn({...tx,set:async(c,id,row)=>{
  if(c==='knowledge_rules')throw new Error('staging interrupted')
  return tx.set(c,id,row)
 }}))
 await assert.rejects(s.publish(db,p,null,'admin',1))
 db.transaction=transaction
 const version=require('../../cloudfunctions/api/shared/knowledge-format').digest(p)
 await s.cleanup(db,undefined,version)
 await assert.rejects(s.publish(db,p,null,'admin',2),e=>e.safeCode==='KNOWLEDGE_BUSY')
 while((await s.cleanup(db)).pending){}
 assert.equal(await db.get('knowledge_releases',version),null)
 assert.equal((await s.publish(db,p,null,'admin',3)).version,version)
})
