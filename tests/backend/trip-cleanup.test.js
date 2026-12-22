const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const collections=['bills','packing_items','trip_invites','memberships','reminders']
async function setup(){
  const db=memory(),api=createApi({db,appId:'app',now:()=>1794844800000});let seq=0
  const call=(action,data={},actor='alice',requestId)=>api({action,data,requestId:requestId||'cleanup-test-'+(++seq)},{APPID:'app',OPENID:actor})
  const route={name:'待删除的私人行程',city:'江门',startDate:'2026-11-18',days:[{items:[{name:'私人地点'}]}],note:'private route note'}
  const trip=(await call('trip.create',route,'alice','original-trip-request')).data
  const other=(await call('trip.create',{...route,name:'保留行程'})).data
  const alice=(await call('user.me')).data
  const token=(await call('invite.create',{tripId:trip.id})).data.token
  await call('invite.accept',{token},'bob')
  const bill=(await call('bill.create',{tripId:trip.id,entry:{category:'美食',amountCents:30,date:'2026-11-18',note:'private bill'}})).data
  await call('packing.create',{tripId:trip.id,entry:{group:'个人证件',name:'身份证',checked:true}})
  const reminder=(await call('reminder.create',{tripId:trip.id,note:'private reminder',scheduledAt:1794848400000})).data
  for(const c of collections)db.put(c,'keep-'+c,{tripId:other.id,userId:alice.id,note:'keep this'})
  const rows=c=>db.list(c,{where:{tripId:trip.id},orderBy:[['_id','asc']],after:null,limit:1000})
  async function finish(){
    for(let i=0;i<50;i++){const r=await call('photo.sweep');assert.equal(r.ok,true,JSON.stringify(r));if(!r.data.pending)return}
    assert.fail('cleanup did not finish')
  }
  return {db,call,trip,other,route,alice,token,bill,reminder,rows,finish}
}
test('trip deletion erases related content in bounded pages, preserves other trips and safely replays a lost response',async()=>{
  const s=await setup()
  const changed=await s.call('trip.update',{id:s.trip.id,expectedVersion:1,route:{...s.route,name:'更新过的行程'}})
  assert.equal(changed.ok,true)
  assert.equal((await s.rows('trip_versions')).length,1)
  for(let i=0;i<45;i++)s.db.put('bills','extra-'+i,{tripId:s.trip.id,note:'erase me'})
  // Expired reminders no longer held in the quota slots must also be removed.
  s.db.put('reminders','old-reminder',{tripId:s.trip.id,userId:s.alice.id,note:'expired private note'})
  const payload={id:s.trip.id,expectedVersion:changed.data.version}
  const result=await s.call('trip.delete',payload,'alice','delete-trip-request')
  assert.equal(result.ok,true);assert.equal(result.data.cleanupPending,true)
  assert.equal((await s.rows('bills')).length,26)
  assert.equal((await s.call('trip.get',{id:s.trip.id},'bob')).error.code,'NOT_FOUND')
  assert.equal((await s.call('trip.history',{id:s.trip.id})).error.code,'NOT_FOUND')
  assert.equal((await s.call('bill.list',{tripId:s.trip.id})).error.code,'NOT_FOUND')
  assert.equal((await s.call('invite.preview',{token:s.token},'eve')).error.code,'INVITE_INVALID')
  assert.equal((await s.call('photo.sweep',{},'bob')).data.pending,false)
  assert.equal((await s.rows('bills')).length,26)
  await s.finish()
  assert.deepEqual(await s.rows('trip_versions'),[])
  for(const c of collections){assert.equal((await s.rows(c)).length,0,c);assert.equal((await s.db.get(c,'keep-'+c)).note,'keep this')}
  const tombstone=await s.db.get('trips',s.trip.id)
  for(const field of ['name','city','days','note','budgetCents','sharing','photoSlots'])assert.equal(field in tombstone,false,field)
  assert.equal(tombstone.clearTombstone,true)
  assert.equal(await s.db.get('photo_cleanup_jobs',s.trip.id),null)
  const retry=await s.call('trip.delete',payload,'alice','delete-trip-request')
  assert.equal(retry.ok,true);assert.equal(retry.data.cleanupPending,false)
  assert.equal((await s.call('trip.create',s.route,'alice','original-trip-request')).error.code,'NOT_FOUND')
  assert.equal((await s.call('trip.get',{id:s.other.id})).ok,true)
})
test('failed deletion batches retain a durable job; concurrent resumes converge without deleting unrelated content',async()=>{
  const s=await setup(),original=s.db.transaction
  let fail=true
  s.db.transaction=fn=>original(tx=>fn({...tx,remove:async(c,id)=>{if(fail&&c==='bills'){fail=false;throw new Error('interrupted deletion')}return tx.remove(c,id)}}))
  const result=await s.call('trip.delete',{id:s.trip.id,expectedVersion:1})
  assert.equal(result.ok,true);assert.equal(result.data.cleanupPending,true)
  assert.ok(await s.db.get('photo_cleanup_jobs',s.trip.id));assert.ok(await s.db.get('bills',s.bill.id))
  s.db.transaction=original
  const outcomes=await Promise.all([s.call('photo.sweep'),s.call('photo.sweep')])
  outcomes.forEach(r=>assert.equal(r.ok,true,JSON.stringify(r)))
  await s.finish()
  for(const c of collections)assert.equal((await s.rows(c)).length,0,c)
  assert.equal((await s.db.get('trips',s.trip.id)).clearTombstone,true)
  assert.equal((await s.call('trip.get',{id:s.other.id})).ok,true)
})
test('a single-photo cleanup started before trip deletion cannot discard the whole-trip cleanup job',async()=>{
  const s=await setup(),list=s.db.list
  s.db.put('photo_cleanup_jobs',s.trip.id,{userId:s.alice.id,tripId:s.trip.id,cursor:'',updatedAt:0})
  let entered,release,held=false
  const started=new Promise(r=>{entered=r})
  s.db.list=async(c,q)=>{
    const rows=await list(c,q)
    if(c==='photos'&&!held){held=true;entered();await new Promise(r=>{release=r})}
    return rows
  }
  const oldSweep=s.call('photo.sweep');await started
  for(let i=0;i<45;i++)s.db.put('bills','racing-'+i,{tripId:s.trip.id,note:'remove me'})
  assert.equal((await s.call('trip.delete',{id:s.trip.id,expectedVersion:1})).data.cleanupPending,true)
  release();assert.equal((await oldSweep).data.pending,true)
  assert.ok(await s.db.get('photo_cleanup_jobs',s.trip.id))
  await s.finish();assert.equal((await s.rows('bills')).length,0)
})
