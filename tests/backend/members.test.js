const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
async function setup(){
  const db=memory();let time=1794844800000,seq=0
  const api=createApi({db,appId:'app',now:()=>time})
  const call=(action,data={},actor='alice',requestId)=>api({action,data,requestId:requestId||'request-'+(++seq)},{APPID:'app',OPENID:actor})
  const trip=(await call('trip.create',{name:'江门',city:'江门',startDate:'2026-11-18',days:[{items:[{name:'私有路线'}]}]})).data
  await call('user.me')
  return {db,call,trip,advance:n=>{time+=n}}
}
test('server invitations recover after response loss, store no token and preview no route',async()=>{
  const {db,call,trip}=await setup()
  const one=(await call('invite.create',{tripId:trip.id},'alice','invite-create-1')).data
  const two=(await call('invite.create',{tripId:trip.id},'alice','invite-create-1')).data
  assert.deepEqual(one,two);assert.match(one.token,/^[a-f0-9]{64}$/)
  const stored=await db.get('trip_invites',one.id)
  assert.equal(JSON.stringify(stored).includes(one.token),false)
  const preview=(await call('invite.preview',{token:one.token},'bob')).data
  assert.equal(preview.name,'江门');assert.equal('days' in preview,false);assert.equal(preview.joined,false)
  assert.equal('inviteKey' in (await call('user.me')).data,false)
  assert.equal((await call('invite.create',{tripId:trip.id},'bob')).error.code,'NOT_FOUND')
})
test('one invitation permits one concurrent consumer; repeat accept and own preview work',async()=>{
  const {call,trip}=await setup()
  const invitation=(await call('invite.create',{tripId:trip.id})).data
  const replies=await Promise.all(['bob','eve'].map(actor=>call('invite.accept',{token:invitation.token},actor)))
  assert.equal(replies.filter(r=>r.ok).length,1)
  const actor=replies[0].ok?'bob':'eve',other=actor==='bob'?'eve':'bob'
  assert.equal((await call('invite.accept',{token:invitation.token},actor)).data.tripId,trip.id)
  assert.equal((await call('invite.preview',{token:invitation.token},actor)).data.joined,true)
  assert.equal((await call('invite.accept',{token:invitation.token},other)).error.code,'INVITE_INVALID')
  assert.equal((await call('trip.get',{id:trip.id},actor)).data.role,'viewer')
  assert.equal((await call('trip.list',{scope:'shared'},actor)).data.items.length,1)
})
test('names refresh, remove/leave deny access and old retries cannot remove a new membership',async()=>{
  const {call,trip}=await setup()
  const bob=(await call('user.update',{displayName:'同伴'},'bob')).data
  const first=(await call('invite.create',{tripId:trip.id})).data
  await call('invite.accept',{token:first.token},'bob')
  let list=(await call('member.list',{tripId:trip.id},'bob')).data.members
  assert.equal(list[0].role,'owner');assert.equal(list[1].displayName,'同伴')
  await call('user.update',{displayName:'新显示名'},'bob')
  assert.equal((await call('user.me',{},'bob')).data.displayName,'新显示名')
  assert.equal((await call('member.list',{tripId:trip.id},'alice')).data.members[1].displayName,'新显示名')
  const remove={tripId:trip.id,userId:bob.id,expectedVersion:list[1].version}
  assert.equal((await call('member.remove',remove,'alice','remove-bob-1')).ok,true)
  assert.equal((await call('member.remove',remove,'alice','remove-bob-1')).ok,true)
  assert.equal((await call('invite.accept',{token:first.token},'bob')).error.code,'INVITE_INVALID')
  assert.equal((await call('trip.get',{id:trip.id},'bob')).error.code,'NOT_FOUND')
  const second=(await call('invite.create',{tripId:trip.id})).data
  await call('invite.accept',{token:second.token},'bob')
  assert.equal((await call('member.remove',remove,'alice','remove-bob-1')).error.code,'CONFLICT')
  list=(await call('member.list',{tripId:trip.id},'bob')).data.members
  assert.equal((await call('member.leave',{tripId:trip.id,expectedVersion:list[1].version},'bob')).ok,true)
  assert.equal((await call('trip.list',{scope:'shared'},'bob')).data.items.length,0)
  assert.equal((await call('member.leave',{tripId:trip.id,expectedVersion:1})).error.code,'FORBIDDEN')
})
test('expired/revoked invitations fail and capacity is enforced under concurrent accept',async()=>{
  const {call,trip,advance,db}=await setup()
  const expired=(await call('invite.create',{tripId:trip.id})).data
  advance(86400001)
  assert.equal((await call('invite.preview',{token:expired.token},'bob')).error.code,'INVITE_INVALID')
  const revoked=(await call('invite.create',{tripId:trip.id})).data
  await call('invite.revoke',{id:revoked.id})
  assert.equal((await call('invite.accept',{token:revoked.token},'bob')).error.code,'INVITE_INVALID')
  const a=(await call('invite.create',{tripId:trip.id})).data,b=(await call('invite.create',{tripId:trip.id})).data
  db.put('trips',trip.id,{...await db.get('trips',trip.id),memberCount:9})
  const results=await Promise.all([call('invite.accept',{token:a.token},'bob'),call('invite.accept',{token:b.token},'eve')])
  assert.equal(results.filter(r=>r.ok).length,1)
  assert.equal(results.find(r=>!r.ok).error.code,'QUOTA_EXCEEDED')
  assert.equal((await call('invite.create',{tripId:trip.id})).error.code,'QUOTA_EXCEEDED')
})
test('member sharing does not grant writes, photo or private note access',async()=>{
  const {call,trip}=await setup()
  const invite=(await call('invite.create',{tripId:trip.id})).data
  await call('invite.accept',{token:invite.token},'bob')
  assert.equal((await call('trip.updateSharing',{id:trip.id,expectedVersion:1,sharing:{bills:true,packing:true,photos:true}},'bob')).error.code,'FORBIDDEN')
  await call('trip.updateSharing',{id:trip.id,expectedVersion:1,sharing:{bills:true,packing:false,photos:false}})
  const view=(await call('trip.get',{id:trip.id},'bob')).data
  assert.equal('note' in view,false);assert.equal('budgetCents' in view,true);assert.equal(view.sharing.photos,false)
  assert.equal((await call('bill.list',{tripId:trip.id},'bob')).ok,true)
  assert.equal((await call('packing.list',{tripId:trip.id},'bob')).error.code,'FORBIDDEN')
  await call('trip.updateSharing',{id:trip.id,expectedVersion:2,sharing:{bills:false,packing:false,photos:false}})
  assert.equal((await call('bill.list',{tripId:trip.id},'bob')).error.code,'FORBIDDEN')
})

test('ten real viewers fill capacity while an earlier unused invitation cannot admit an eleventh',async()=>{
  const {call,trip}=await setup(),extra=(await call('invite.create',{tripId:trip.id})).data
  for(let i=0;i<10;i++){
    const invite=(await call('invite.create',{tripId:trip.id})).data
    assert.equal((await call('invite.accept',{token:invite.token},'viewer-'+i)).ok,true)
  }
  const list=(await call('member.list',{tripId:trip.id})).data.members
  assert.equal(list[0].role,'owner');assert.equal(list.filter(m=>m.role==='viewer').length,10)
  assert.equal((await call('invite.create',{tripId:trip.id})).error.code,'QUOTA_EXCEEDED')
  assert.equal((await call('invite.accept',{token:extra.token},'eleventh')).error.code,'QUOTA_EXCEEDED')
  assert.equal((await call('trip.list',{scope:'shared'},'eleventh')).data.items.length,0)
  assert.equal((await call('member.remove',{tripId:trip.id,userId:list[0].userId,expectedVersion:1})).error.code,'FORBIDDEN')
})
