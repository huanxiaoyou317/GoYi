const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {membershipId}=require('../../cloudfunctions/api/shared/permissions')
const {memory}=require('./memory')
async function setup(){
  const db=memory(),api=createApi({db,appId:'app',now:()=>1794844800000});let seq=0
  const epochs={}
  const call=async(action,data={},actor='alice',id)=>{
    const result=await api({action,data,epoch:epochs[actor]||0,requestId:id||'request-'+(++seq)},{APPID:'app',OPENID:actor})
    if(result.ok && result.data.epoch!==undefined)epochs[actor]=result.data.epoch
    return result
  }
  const route={name:'私人内容',city:'江门',startDate:'2026-11-18',days:[{items:[{name:'私人地点'}]}],note:'private note'}
  const trip=(await call('trip.create',route,'alice','trip-before-clear')).data
  const alice=(await call('user.me')).data,bob=(await call('user.me',{},'bob')).data
  const token=(await call('invite.create',{tripId:trip.id})).data.token
  await call('invite.accept',{token},'bob')
  const bill=(await call('bill.create',{tripId:trip.id,entry:{category:'美食',amountCents:20,date:'2026-11-18',note:'private bill'}})).data
  const packing=(await call('packing.create',{tripId:trip.id,entry:{group:'证件',name:'证件',checked:true}})).data
  async function finish(actor='alice',id='clear-request-001'){
    for(let i=0;i<150;i++){const r=await call('user.clear',{},actor,id);assert.equal(r.ok,true,JSON.stringify(r));if(!r.data.pending)return}
    assert.fail('cleanup did not finish')
  }
  return {db,api,call,route,trip,alice,bob,token,bill,packing,finish}
}
test('clear immediately revokes all trip/child/invitation access and blocks writes until resumed cleanup finishes',async()=>{
  const {call,db,trip,route,token,bill,packing,finish}=await setup()
  assert.equal((await call('trip.update',{id:trip.id,expectedVersion:1,route:{...route,name:'更新后的行程'}})).ok,true)
  const historyRows=()=>db.list('trip_versions',{where:{tripId:trip.id},orderBy:[['_id','asc']],limit:10})
  assert.equal((await historyRows()).length,1)
  const started=await call('user.clear',{},'alice','clear-request-001')
  assert.deepEqual(started.data,{cleared:true,pending:true,epoch:1})
  assert.equal((await call('user.me')).data.clearing,true)
  assert.equal((await call('trip.create',route)).error.code,'DATA_CLEARING')
  assert.equal((await call('trip.get',{id:trip.id},'bob')).error.code,'NOT_FOUND')
  assert.equal((await call('bill.list',{tripId:trip.id},'bob')).error.code,'NOT_FOUND')
  assert.equal((await call('packing.list',{tripId:trip.id},'bob')).error.code,'NOT_FOUND')
  assert.equal((await call('invite.preview',{token},'eve')).error.code,'INVITE_INVALID')
  assert.equal((await call('trip.list',{scope:'shared'},'bob')).data.items.length,0)
  await finish()
  assert.deepEqual(await historyRows(),[])
  assert.equal((await call('user.me')).data.clearing,false)
  assert.equal((await call('trip.list')).data.items.length,0)
  assert.equal(await db.get('bills',bill.id),null);assert.equal(await db.get('packing_items',packing.id),null)
  const tombstone=await db.get('trips',trip.id)
  assert.equal(tombstone.clearTombstone,true);assert.equal('days' in tombstone,false);assert.equal('name' in tombstone,false)
  assert.equal((await call('trip.create',route,'alice','trip-before-clear')).error.code,'NOT_FOUND')
  const fresh=(await call('trip.create',route,'alice','trip-after-clear')).data
  await finish() // retry of the old clear must not clear new data
  assert.equal((await call('trip.get',{id:fresh.id})).ok,true)
})
test('clearing a viewer hides it immediately, leaves unrelated owners intact, and preserves rejoin version boundaries',async()=>{
  const {call,db,trip,alice,bob,finish}=await setup()
  const first=(await call('member.list',{tripId:trip.id})).data.members.find(m=>m.userId===bob.id)
  await call('user.clear',{},'bob','bob-clear-request')
  assert.equal((await call('member.list',{tripId:trip.id})).data.members.length,1)
  assert.equal((await call('trip.get',{id:trip.id})).ok,true)
  await finish('bob','bob-clear-request')
  assert.equal((await db.get('trips',trip.id)).memberCount,0)
  assert.equal((await call('trip.list',{scope:'shared'},'bob')).data.items.length,0)
  assert.equal((await db.get('memberships',membershipId(trip.id,bob.id))).active,false)
  const invite=(await call('invite.create',{tripId:trip.id})).data
  assert.equal((await call('invite.accept',{token:invite.token},'bob')).ok,true)
  assert.equal((await call('member.remove',{tripId:trip.id,userId:bob.id,expectedVersion:first.version},'alice','old-removal-request')).error.code,'CONFLICT')
  assert.equal((await db.get('trips',trip.id)).ownerId,alice.id)
  assert.equal((await db.get('trips',trip.id)).memberCount,1)
})
test('bounded cleanup handles multiple pages, two simultaneous resumes and an interrupted removal',async()=>{
  const {db,call,trip,route,finish,api}=await setup()
  for(let i=0;i<42;i++)db.put('bills','extra-'+i,{tripId:trip.id,deletedAt:null,note:'remove this'})
  await call('user.clear',{},'alice','clear-request-001')
  // A second device uses a different request, but resumes the existing lock/job.
  await Promise.all([call('user.clear',{},'alice','clear-request-001'),call('user.clear',{},'alice','second-device-clear')])
  const original=db.transaction;let failed=false
  db.transaction=fn=>original(tx=>fn({...tx,remove:async(...args)=>{if(!failed){failed=true;throw new Error('temporary failure')}return tx.remove(...args)}}))
  let sawFailure=false
  for(let i=0;i<10 && !sawFailure;i++)sawFailure=!(await call('user.clear',{},'alice','clear-request-001')).ok
  assert.equal(sawFailure,true)
  db.transaction=original
  await finish()
  assert.equal((await db.list('bills',{where:{tripId:trip.id},orderBy:[['_id','asc']],after:null,limit:100})).length,0)
  assert.equal((await call('user.clear',{userId:'someone-else'})).error.code,'INVALID_INPUT')
  const fresh=(await call('trip.create',route,'alice','fresh-after-cleanup')).data
  await call('user.clear',{},'alice','second-device-clear')
  assert.equal((await call('trip.get',{id:fresh.id})).ok,true)
  const stale=await api({action:'trip.create',data:route,requestId:'delayed-before-clear',epoch:0},{APPID:'app',OPENID:'alice'})
  assert.equal(stale.error.code,'DATA_CLEARED')
})

test('a shared-list snapshot captured before clear cannot leak after cleanup unlocks the owner',async()=>{
  const {db,call,finish}=await setup()
  const getMany=db.getMany
  let crossed=false
  db.getMany=async(collection,ids)=>{
    const rows=await getMany(collection,ids)
    if(collection==='trips' && !crossed){crossed=true;await finish()}
    return rows
  }
  const result=await call('trip.list',{scope:'shared'},'bob')
  assert.equal(result.ok,true);assert.equal(result.data.items.length,0)
})
