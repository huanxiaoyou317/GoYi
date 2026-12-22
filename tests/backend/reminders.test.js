const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
async function setup(){
  const db=memory();let stamp=1794844800000,seq=0
  const api=createApi({db,appId:'app',now:()=>stamp}),epochs={}
  const call=async(action,data={},actor='alice',requestId)=>{
    const result=await api({action,data,epoch:epochs[actor]||0,requestId:requestId||'request-'+(++seq)},{APPID:'app',OPENID:actor})
    if(result.ok&&result.data.epoch!==undefined)epochs[actor]=result.data.epoch
    return result
  }
  const trip=(await call('trip.create',{name:'旅程',city:'江门',startDate:'2026-11-17',days:[{items:[]}]})).data
  return {db,call,trip,now:()=>stamp,advance:ms=>{stamp+=ms}}
}
test('cloud memos are private, idempotent, versioned, and never represented as delivered notifications',async()=>{
  const {call,trip,now}=await setup(),data={tripId:trip.id,note:'收拾行李',scheduledAt:now()+3600000}
  const first=await call('reminder.create',data,'alice','memo-create-001')
  assert.equal(first.ok,true);const r=first.data
  assert.equal(r.notificationAvailable,false);assert.equal(r.status,'memo');assert.equal(r.note,'收拾行李')
  assert.equal((await call('reminder.create',data,'alice','memo-create-001')).data.id,r.id)
  assert.equal((await call('reminder.create',{...data,note:'变更'},'alice','memo-create-001')).error.code,'IDEMPOTENCY_CONFLICT')
  assert.equal((await call('reminder.list',{},'bob')).data.items.length,0)
  assert.equal((await call('reminder.update',{id:r.id,expectedVersion:1,enabled:false},'bob')).error.code,'NOT_FOUND')
  assert.equal((await call('reminder.create',data,'bob')).error.code,'NOT_FOUND')
  assert.equal((await call('reminder.create',{...data,userId:'alice'})).error.code,'INVALID_INPUT')
  const change={id:r.id,expectedVersion:1,enabled:false}
  assert.equal((await call('reminder.update',change,'alice','memo-update-001')).data.status,'disabled')
  assert.equal((await call('reminder.update',change,'alice','memo-update-001')).data.version,2)
  assert.equal((await call('reminder.update',change)).error.code,'CONFLICT')
  assert.equal((await call('reminder.update',{id:r.id,expectedVersion:2,enabled:true})).data.status,'memo')
  const remove={id:r.id,expectedVersion:3}
  assert.equal((await call('reminder.delete',remove,'alice','memo-delete-001')).data.deleted,true)
  assert.equal((await call('reminder.delete',remove,'alice','memo-delete-001')).data.deleted,true)
  assert.equal((await call('reminder.list')).data.items.length,0)
  assert.equal((await call('reminder.create',data,'alice','memo-create-001')).error.code,'NOT_FOUND')
})
test('twenty future memos include disabled rows, racing creates cannot exceed quota, expiry releases capacity',async()=>{
  const {call,db,now,advance}=await setup(),data={note:'备忘',scheduledAt:now()+60000}
  for(let i=0;i<19;i++)assert.equal((await call('reminder.create',data)).ok,true)
  const racing=await Promise.all([call('reminder.create',data),call('reminder.create',data)])
  assert.equal(racing.filter(r=>r.ok).length,1);assert.equal(racing.find(r=>!r.ok).error.code,'QUOTA_EXCEEDED')
  const first=(await call('reminder.list',{limit:7})).data
  assert.equal(first.items.length,7);assert.ok(first.nextCursor)
  let cursor=first.nextCursor,all=first.items
  while(cursor){const page=(await call('reminder.list',{limit:7,cursor})).data;all=all.concat(page.items);cursor=page.nextCursor}
  assert.equal(new Set(all.map(r=>r.id)).size,20)
  const item=first.items[0]
  await call('reminder.update',{id:item.id,expectedVersion:1,enabled:false})
  assert.equal((await call('reminder.create',data)).error.code,'QUOTA_EXCEEDED')
  await call('reminder.delete',{id:item.id,expectedVersion:2})
  assert.equal((await call('reminder.create',data)).ok,true)
  advance(60000)
  const expired=(await call('reminder.list')).data.items[0]
  assert.equal(expired.status,'expired')
  assert.equal((await call('reminder.update',{id:expired.id,expectedVersion:expired.version,enabled:true})).error.code,'REMINDER_EXPIRED')
  assert.equal((await call('reminder.create',{...data,scheduledAt:now()+60000})).ok,true)
  advance(7*86400000)
  cursor='';all=[]
  do{const page=(await call('reminder.list',{cursor})).data;all=all.concat(page.items);cursor=page.nextCursor}while(cursor)
  assert.equal(all.length,1)
  assert.equal(await db.get('reminders',expired.id),null)
})
test('invalid times, text and forged subscription states cannot create reminders',async()=>{
  const {call,now}=await setup(),valid={scheduledAt:now()+60000,note:'备忘'}
  for(const data of [{...valid,scheduledAt:now()},{...valid,scheduledAt:1.2},{...valid,scheduledAt:NaN},{...valid,note:''},{...valid,note:'字'.repeat(31)},{...valid,tripId:0},{...valid,notificationStatus:'sent'},{...valid,enabled:'yes'}])
    assert.equal((await call('reminder.create',data)).error.code,'INVALID_INPUT')
  assert.equal((await call('reminder.list')).data.items.length,0)
})
test('trip removal releases linked slots and denies pending writes, without deleting unlinked memos',async()=>{
  const {call,db,trip,now}=await setup()
  const linked=(await call('reminder.create',{tripId:trip.id,note:'关联',scheduledAt:now()+60000})).data
  const other=(await call('reminder.create',{note:'独立',scheduledAt:now()+60000})).data
  await call('trip.delete',{id:trip.id,expectedVersion:trip.version})
  assert.equal((await call('reminder.list')).data.items[0].id,other.id)
  assert.equal((await db.get('reminders',linked.id)).note,'')
  assert.equal((await call('reminder.update',{id:linked.id,expectedVersion:1,enabled:false})).error.code,'NOT_FOUND')
  for(let i=0;i<19;i++)assert.equal((await call('reminder.create',{note:'独立',scheduledAt:now()+60000})).ok,true)
})
test('full user clear removes all memo content, paginates tombstones and prevents late create resurrection',async()=>{
  const {call,db,now,advance}=await setup(),original={note:'个人备忘',scheduledAt:now()+30*86400000}
  const row=(await call('reminder.create',original,'alice','old-memo-create')).data
  const bob=(await call('reminder.create',original,'bob')).data
  // More than one cleanup page, including expired and deleted records.
  for(let batch=0;batch<2;batch++){
    for(let i=0;i<19;i++)await call('reminder.create',{note:'短期备忘',scheduledAt:now()+1000})
    advance(1001)
  }
  const first=await call('user.clear',{},'alice','clear-memos-001')
  assert.equal(first.ok,true)
  assert.equal((await call('reminder.list')).error.code,'DATA_CLEARING')
  let finished=false
  for(let i=0;i<100;i++){const result=await call('user.clear',{},'alice','clear-memos-001');assert.equal(result.ok,true);if(!result.data.pending){finished=true;break}}
  assert.ok(finished)
  const cleared=await db.get('reminders',row.id)
  assert.equal(cleared.clearTombstone,true);assert.equal('note' in cleared,false)
  assert.equal((await call('reminder.list')).data.items.length,0)
  assert.equal((await call('reminder.create',original,'alice','old-memo-create')).error.code,'NOT_FOUND')
  assert.equal((await call('reminder.list',{},'bob')).data.items[0].id,bob.id)
  assert.equal((await call('reminder.create',original)).ok,true)
})

test('an expired memo outside the quota slots cannot replay a private response after trip deletion',async()=>{
  const {call,trip,now,advance}=await setup()
  const row=(await call('reminder.create',{tripId:trip.id,note:'已过期关联备忘',scheduledAt:now()+1000})).data
  const change={id:row.id,expectedVersion:1,enabled:false}
  assert.equal((await call('reminder.update',change,'alice','old-disable-request')).ok,true)
  advance(1001)
  await call('reminder.create',{note:'新备忘',scheduledAt:now()+60000}) // prunes the expired quota slot
  await call('trip.delete',{id:trip.id,expectedVersion:1})
  assert.equal((await call('reminder.update',change,'alice','old-disable-request')).error.code,'NOT_FOUND')
  assert.equal((await call('reminder.list')).data.items.length,1)
})
