const {test}=require('node:test')
const assert=require('node:assert/strict')
const {memory}=require('./memory')
const {createApi}=require('../../cloudfunctions/api/core')
const {createMaintenance}=require('../../cloudfunctions/api/maintenance')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const ENV={CLEANUP_ENABLED:'true',TRIGGER_SRC:'timer'}
function setup(){
  const db=memory(),objects=new Map(),logs=[];let stamp=1794844800000,seq=0
  const storage={remove:async id=>{assert.ok(objects.has(id),'confirmed files must not be removed again');objects.delete(id)}}
  const now=()=>stamp,run=createMaintenance({db,storage,now,log:(...args)=>logs.push(args)}),api=createApi({db,storage,now,appId:'app'}),epochs={}
  const call=async(action,data={},actor='alice',requestId)=>{
    const r=await api({action,data,requestId:requestId||'maintenance-'+(++seq),epoch:epochs[actor]||0},{APPID:'app',OPENID:actor})
    if(r.ok&&r.data.epoch!==undefined)epochs[actor]=r.data.epoch
    return r
  }
  const event=()=>({Type:'Timer',TriggerName:'cleanupExpired',Time:new Date(now()).toISOString()})
  const tick=()=>run(event(),{},ENV)
  const trip=async(actor='alice')=>(await call('trip.create',{name:'维护测试',city:'江门',startDate:'2026-11-18',days:[{items:[]}]},actor)).data
  const upload=async tripId=>{
    const p=(await call('photo.prepare',{tripId,size:1,mime:'image/png'})).data
    assert.ok(p)
    assert.equal((await call('photo.chunk',{id:p.id,index:0,base64:'AQ=='})).ok,true)
    return p
  }
  return {db,objects,storage,run,call,event,tick,trip,upload,now,logs,advance:ms=>{stamp+=ms}}
}
test('maintenance is disabled by default and event forgery cannot reach storage or global cleanup',async()=>{
  const s=setup(),event=s.event()
  assert.equal((await s.run(event,{},{})).error.code,'MAINTENANCE_DISABLED')
  for(const [e,c,env] of [[event,{}, {CLEANUP_ENABLED:'true'}],[event,{OPENID:'alice'},ENV],[event,{SOURCE:'wx_devtools'},ENV],
    [{...event,TriggerName:'other'},{},ENV],[{...event,action:'user.clear'},{},ENV],[{...event,Time:'bad'},{},ENV],
    [{...event,TRIGGER_SRC:'timer'},{},ENV]])assert.equal((await s.run(e,c,env)).error.code,'UNAUTHENTICATED')
  assert.equal(await s.db.get('maintenance_state','cleanup-v1'),null)
  for(const action of ['resumeClear','expirePending','maintenance.run'])assert.equal((await s.call(action)).error.code,'UNKNOWN_ACTION')
})
test('deployed entry keeps normal identity dispatch and routes only guarded timer events to maintenance',async()=>{
  const s=setup(),filename=path.resolve(__dirname,'../../cloudfunctions/api/index.js'),entry={}
  let context={APPID:'YOUR_WECHAT_APPID',OPENID:'alice'}
  const env={...ENV},sdk={init(){},database(){},getWXContext:()=>context}
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{exports:entry,process:{env},console:{error(){}},require:name=>{
    if(name==='wx-server-sdk')return sdk
    if(name==='./database')return {createDatabase:()=>s.db}
    if(name==='./shared/photo-storage')return {configuredStorage:()=>s.storage}
    if(name==='./shared/ai-model')return {configuredModel:()=>null}
    return require(path.resolve(path.dirname(filename),name))
  }})
  assert.equal((await entry.main({action:'user.me',data:{},requestId:'entry-user-001'})).ok,true)
  assert.equal((await entry.main(s.event())).error.code,'UNAUTHENTICATED')
  context={};delete env.CLEANUP_ENABLED
  assert.equal((await entry.main(s.event())).error.code,'MAINTENANCE_DISABLED')
  env.CLEANUP_ENABLED='true'
  const trigger=JSON.parse(fs.readFileSync(path.resolve(path.dirname(filename),'config.json'),'utf8')).triggers[0]
  assert.equal((await entry.main({...s.event(),TriggerName:trigger.name})).ok,true)
  assert.ok(await s.db.get('maintenance_state','cleanup-v1'))
})
test('timer deletes at most 20 expired memos, rechecks expiry, and ignores event time for deletion decisions',async()=>{
  const s=setup()
  for(let i=0;i<23;i++)s.db.put('reminders','expired-'+String(i).padStart(2,'0'),{note:'private note',expiresAt:new Date(s.now())})
  s.db.put('reminders','future',{note:'keep',expiresAt:new Date(s.now()+1)})
  const result=await s.run({...s.event(),Time:'2099-01-01T00:00:00Z'},{},ENV)
  assert.equal(result.remindersRemoved,20)
  assert.equal((await s.db.get('reminders','future')).note,'keep')
  const list=s.db.list;let changed=false
  s.db.list=async(c,q)=>{const rows=await list(c,q);if(c==='reminders'&&!changed){changed=true;s.db.put('reminders',rows[0]._id,{expiresAt:new Date(s.now()+1000),note:'renewed'})}return rows}
  assert.equal((await s.tick()).remindersRemoved,2)
  assert.equal((await s.db.get('reminders','expired-20')).note,'renewed')
  assert.equal((await s.db.get('maintenance_state','cleanup-v1')).leaseUntil,0)
})
test('unvisited expired uploads are queued, wait for active writes, and clean parts and objects without deleting ready photos',async()=>{
  const s=setup(),trip=await s.trip(),pending=await s.upload(trip.id)
  const row=await s.db.get('photos',pending.id),fileID='cloud://private/unfinished'
  s.objects.set(fileID,Buffer.from('unfinished'))
  s.advance(30*60000)
  s.db.put('photos',pending.id,{...row,fileID,busyUntil:s.now()+120000})
  const ready=await s.upload(trip.id);s.db.put('photos',ready.id,{...await s.db.get('photos',ready.id),status:'ready',fileID:'cloud://private/ready'})
  const fresh=await s.upload(trip.id)
  const first=await s.tick()
  assert.equal(first.uploadsQueued,1);assert.deepEqual(first.failures,['trips'])
  assert.equal((await s.db.get('photos',pending.id)).status,'deleting');assert.equal(s.objects.size,1)
  s.advance(121000);assert.deepEqual((await s.tick()).failures,[])
  assert.equal(s.objects.size,0);assert.equal((await s.db.get('photos',pending.id)).fileRemoved,true)
  assert.equal((await s.db.get('photos',ready.id)).status,'ready')
  assert.equal((await s.db.get('photos',fresh.id)).status,'pending')
  assert.equal((await s.db.list('photo_parts',{where:{photoId:pending.id},orderBy:[['_id','asc']],limit:20})).length,0)
})
test('new expiry rewinds a progressed photo job and confirmed removals stay idempotent',async()=>{
  const s=setup(),trip=await s.trip(),a=await s.upload(trip.id),b=await s.upload(trip.id)
  const user=(await s.call('user.me')).data
  s.db.put('photo_cleanup_jobs',trip.id,{tripId:trip.id,userId:user.id,cursor:'f'.repeat(64),version:3,updatedAt:s.now()})
  s.advance(30*60000)
  assert.equal((await s.tick()).uploadsQueued,2)
  assert.equal((await s.db.get('photos',a.id)).status,'deleted');assert.equal((await s.db.get('photos',b.id)).status,'deleted')
  assert.equal(await s.db.get('photo_cleanup_jobs',trip.id),null)
})
test('a stale empty cleanup page cannot retire an upload queued concurrently at the same cursor',async()=>{
  const s=setup(),trip=await s.trip(),user=(await s.call('user.me')).data,list=s.db.list
  s.db.put('photo_cleanup_jobs',trip.id,{tripId:trip.id,userId:user.id,cursor:'',version:1,updatedAt:0})
  let enter,release,held=false
  const started=new Promise(r=>{enter=r})
  s.db.list=async(c,q)=>{
    const rows=await list(c,q)
    if(c==='photos'&&!q.atMost&&!held){held=true;enter();await new Promise(r=>{release=r})}
    return rows
  }
  const old=s.call('photo.sweep');await started
  const upload=await s.upload(trip.id);s.advance(30*60000)
  await require('../../cloudfunctions/api/modules/photos').expirePending({db:s.db,now:s.now},{_id:upload.id})
  release();assert.equal((await old).data.pending,true)
  assert.equal((await s.db.get('photo_cleanup_jobs',trip.id)).version,2)
  await s.tick();assert.equal((await s.db.get('photos',upload.id)).status,'deleted')
})
test('photo cancellation marks deletion and queues retry atomically against an intervening timer run',async()=>{
  const s=setup(),trip=await s.trip(),photo=await s.upload(trip.id),fileID='cloud://private/cancelled'
  s.db.put('photos',photo.id,{...await s.db.get('photos',photo.id),fileID})
  s.objects.set(fileID,Buffer.from('private'))
  const original=s.db.transaction,remove=s.storage.remove;let crossed=false
  s.storage.remove=async()=>{throw new Error('storage temporarily unavailable')}
  s.db.transaction=async fn=>{
    const result=await original(fn)
    if(!crossed&&result?._id===photo.id&&result.status==='pending'){crossed=true;await s.tick()}
    return result
  }
  assert.equal((await s.call('photo.delete',{id:photo.id})).data.cleanupPending,true)
  assert.equal(crossed,true);assert.ok(await s.db.get('photo_cleanup_jobs',trip.id))
  s.storage.remove=remove;s.db.transaction=original
  await s.tick();assert.equal(s.objects.size,0);assert.equal(await s.db.get('photo_cleanup_jobs',trip.id),null)
})
test('an upload completed after the expiry scan is not cancelled by a stale snapshot',async()=>{
  const s=setup(),trip=await s.trip(),photo=await s.upload(trip.id),list=s.db.list
  s.advance(30*60000)
  let changed=false
  s.db.list=async(c,q)=>{
    const rows=await list(c,q)
    if(c==='photos'&&q.atMost&&!changed){changed=true;s.db.put('photos',photo.id,{...await s.db.get('photos',photo.id),status:'ready'})}
    return rows
  }
  assert.equal((await s.tick()).uploadsQueued,0)
  assert.equal((await s.db.get('photos',photo.id)).status,'ready')
  assert.equal(await s.db.get('photo_cleanup_jobs',trip.id),null)
})
test('timer resumes an existing account clear without creating new requests or touching later data',async()=>{
  const s=setup(),trip=await s.trip(),other=await s.trip('bob')
  await s.call('bill.create',{tripId:trip.id,entry:{category:'其他',amountCents:100,date:'2026-11-18',note:'erase'}})
  await s.call('user.clear',{},'alice','original-clear-request')
  let done=false
  for(let i=0;i<30;i++){
    const result=await s.tick();assert.deepEqual(result.failures,[])
    if(!(await s.call('user.me')).data.clearing){done=true;break}
  }
  assert.equal(done,true);assert.equal((await s.db.get('trips',trip.id)).clearTombstone,true)
  assert.equal((await s.call('trip.get',{id:other.id},'bob')).ok,true)
  const fresh=await s.trip()
  await s.tick();assert.equal((await s.call('trip.get',{id:fresh.id})).ok,true)
  assert.equal((await s.db.list('cleanup_jobs',{where:{},orderBy:[['_id','asc']],limit:100})).length,1)
})
test('concurrent timer calls share a durable lease, and an interrupted lease is recoverable after timeout',async()=>{
  const s=setup(),list=s.db.list;let enter,release,held=false
  const started=new Promise(r=>{enter=r})
  s.db.list=async(c,q)=>{if(c==='reminders'&&!held){held=true;enter();await new Promise(r=>{release=r})}return list(c,q)}
  const first=s.tick();await started
  assert.equal((await s.tick()).busy,true)
  release();assert.equal((await first).ok,true)
  s.db.put('maintenance_state','cleanup-v1',{leaseUntil:s.now()+120000,token:'interrupted'})
  assert.equal((await s.tick()).busy,true)
  s.advance(120001);assert.equal((await s.tick()).ok,true)
  assert.equal((await s.db.get('maintenance_state','cleanup-v1')).leaseUntil,0)
})
test('a failing private object does not starve another trip job and failures log no private content',async()=>{
  const s=setup(),a=await s.trip(),b=await s.trip(),user=(await s.call('user.me')).data
  const ordered=[a,b].sort((x,y)=>x.id.localeCompare(y.id)),file='cloud://private/secret-file'
  s.db.put('photos','a'.repeat(64),{tripId:ordered[0].id,userId:user.id,status:'deleting',fileID:file,inputSize:0,parts:{},busyUntil:0})
  s.db.put('photos','b'.repeat(64),{tripId:ordered[1].id,userId:user.id,status:'deleting',fileID:'',inputSize:0,parts:{},busyUntil:0})
  for(const t of ordered)s.db.put('photo_cleanup_jobs',t.id,{tripId:t.id,userId:user.id,cursor:'',updatedAt:0})
  s.storage.remove=async()=>{throw new Error('secret private URL and account details')}
  assert.deepEqual((await s.tick()).failures,['trips'])
  assert.deepEqual((await s.tick()).failures,[])
  assert.equal(await s.db.get('photo_cleanup_jobs',ordered[1].id),null)
  assert.ok(await s.db.get('photo_cleanup_jobs',ordered[0].id))
  assert.equal(JSON.stringify(s.logs).includes('secret'),false)
})
