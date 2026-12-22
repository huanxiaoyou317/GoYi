const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {membershipId}=require('../../cloudfunctions/api/shared/permissions')
const {memory}=require('./memory')
async function setup(){
  const db=memory(),api=createApi({db,appId:'app',now:()=>1794844800000})
  let seq=0
  const call=(action,data={},actor='alice',requestId)=>api({action,data,requestId:requestId||'request-'+(++seq)}, {APPID:'app',OPENID:actor})
  const result=await call('trip.create',{name:'旅程',city:'江门',startDate:'2026-11-17',days:[{items:[]}]})
  assert.equal(result.ok,true)
  return {db,call,trip:result.data}
}
const bill=amountCents=>({category:'美食',amountCents,date:'2026-11-17',note:''})
test('bill exact totals update/delete and route edits preserve independent records',async()=>{
  const {call,trip}=await setup()
  const a=await call('bill.create',{tripId:trip.id,entry:bill(10)},'alice','bill-create-1')
  const b=await call('bill.create',{tripId:trip.id,entry:bill(20)})
  assert.equal(a.ok,true);assert.equal(b.ok,true)
  assert.equal((await call('bill.create',{tripId:trip.id,entry:bill(10)},'alice','bill-create-1')).data.id,a.data.id)
  let list=(await call('bill.list',{tripId:trip.id})).data
  assert.equal(list.summary.totalCents,30);assert.equal(list.summary.count,2)
  const update={id:a.data.id,expectedVersion:1,entry:{...bill(100),category:'交通'}}
  assert.equal((await call('bill.update',update,'alice','bill-update-1')).data.version,2)
  assert.equal((await call('bill.update',update,'alice','bill-update-1')).data.version,2)
  assert.equal((await call('bill.update',update)).error.code,'CONFLICT')
  await call('trip.update',{id:trip.id,expectedVersion:1,route:{name:'改路线',city:'江门',startDate:'2026-11-18',days:[{items:[{name:'骑楼'}]}]}})
  list=(await call('bill.list',{tripId:trip.id})).data
  assert.equal(list.summary.totalCents,120);assert.equal(list.summary.categories['交通'],100)
  const del={id:a.data.id,expectedVersion:2}
  assert.equal((await call('bill.delete',del,'alice','bill-delete-1')).ok,true)
  assert.equal((await call('bill.delete',del,'alice','bill-delete-1')).ok,true)
  assert.equal((await call('bill.list',{tripId:trip.id})).data.summary.totalCents,20)
  assert.equal((await call('bill.create',{tripId:trip.id,entry:bill(10)},'alice','bill-create-1')).error.code,'NOT_FOUND')
})
test('module sharing is independent; children bind to stored parent and revoked/deleted trips reject reads',async()=>{
  const {db,call,trip}=await setup()
  const row=(await call('bill.create',{tripId:trip.id,entry:bill(30)})).data
  assert.equal((await call('bill.list',{tripId:trip.id},'bob')).error.code,'NOT_FOUND')
  const bob=(await call('user.me',{},'bob')).data.id
  db.put('memberships',membershipId(trip.id,bob),{tripId:trip.id,userId:bob,active:true})
  assert.equal((await call('bill.list',{tripId:trip.id},'bob')).error.code,'FORBIDDEN')
  await call('trip.updateSharing',{id:trip.id,expectedVersion:1,sharing:{bills:true,packing:false,photos:false}})
  assert.equal((await call('bill.list',{tripId:trip.id},'bob')).data.items.length,1)
  assert.equal((await call('packing.list',{tripId:trip.id},'bob')).error.code,'FORBIDDEN')
  assert.equal((await call('bill.update',{id:row.id,expectedVersion:1,entry:bill(50)},'bob')).error.code,'FORBIDDEN')
  assert.equal((await call('bill.delete',{id:row.id,expectedVersion:1,tripId:trip.id},'bob')).error.code,'INVALID_INPUT')
  await call('trip.delete',{id:trip.id,expectedVersion:2})
  assert.equal((await call('bill.list',{tripId:trip.id})).error.code,'NOT_FOUND')
  assert.equal((await call('bill.update',{id:row.id,expectedVersion:1,entry:bill(1)})).error.code,'NOT_FOUND')
})
test('invalid amounts/dates and racing writes cannot corrupt totals or exceed quota',async()=>{
  const {db,call,trip}=await setup()
  for(const entry of [bill(0),bill(-1),bill(1.5),bill(100000001),{...bill(1),date:'2026-02-30'},{...bill(1),category:'bad'},{...bill(1),note:'字'.repeat(101)}])
    assert.equal((await call('bill.create',{tripId:trip.id,entry})).error.code,'INVALID_INPUT')
  const row=(await call('bill.create',{tripId:trip.id,entry:bill(1)})).data
  const results=await Promise.all([2,3].map(n=>call('bill.update',{id:row.id,expectedVersion:1,entry:bill(n)})))
  assert.equal(results.filter(r=>r.ok).length,1)
  assert.equal((await call('bill.list',{tripId:trip.id})).data.summary.totalCents,results.find(r=>r.ok).data.amountCents)
  const parent=await db.get('trips',trip.id)
  db.put('trips',trip.id,{...parent,packingSummary:{count:199,checked:0}})
  const last=await Promise.all(['a','b'].map(name=>call('packing.create',{tripId:trip.id,entry:{group:'数码',name,checked:false}})))
  assert.equal(last.filter(r=>r.ok).length,1);assert.equal(last.find(r=>!r.ok).error.code,'QUOTA_EXCEEDED')
})
test('packing persists checked state, counts and paginates every record',async()=>{
  const {call,trip}=await setup()
  const ids=[]
  for(let i=0;i<30;i++)ids.push((await call('packing.create',{tripId:trip.id,entry:{group:'常用',name:'物品'+i,checked:false}})).data.id)
  for(let i=0;i<5;i++)await call('packing.update',{id:ids[i],expectedVersion:1,entry:{group:'常用',name:'物品'+i,checked:true}})
  const first=(await call('packing.list',{tripId:trip.id,limit:20})).data
  const second=(await call('packing.list',{tripId:trip.id,limit:20,cursor:first.nextCursor})).data
  assert.equal(first.summary.checked,5);assert.equal(first.summary.count,30)
  assert.equal(new Set(first.items.concat(second.items).map(x=>x.id)).size,30)
  assert.equal(second.nextCursor,null)
  assert.equal(first.items.concat(second.items).filter(x=>x.checked).length,5)
})

test('both modules enforce 200 real entries and packing validates its group and item name',async()=>{
  const {call,trip}=await setup()
  for(const entry of [{group:'',name:'证件',checked:false},{group:'字'.repeat(31),name:'证件',checked:false},{group:'证件',name:'字'.repeat(31),checked:false},{group:'证件',name:'',checked:false},{group:'证件',name:'证件',checked:'yes'}])
    assert.equal((await call('packing.create',{tripId:trip.id,entry})).error.code,'INVALID_INPUT')
  for(const kind of ['bill','packing']){
    const data={tripId:trip.id,entry:kind==='bill'?bill(1):{group:'常用',name:'物品',checked:false}}
    for(let i=0;i<200;i++)assert.equal((await call(kind+'.create',data)).ok,true)
    assert.equal((await call(kind+'.create',data)).error.code,'QUOTA_EXCEEDED')
    let cursor='',count=0
    do{const list=(await call(kind+'.list',{tripId:trip.id,cursor,limit:50})).data;count+=list.items.length;cursor=list.nextCursor;assert.equal(list.summary.count,200)}while(cursor)
    assert.equal(count,200)
  }
})

test('revised creations use one record even when the original request arrives last',async()=>{
  for(const kind of ['bill','packing'])for(const newestFirst of [false,true]){
    const {call,trip}=await setup(),draftId='stable-draft-01'
    const entry=n=>kind==='bill'?bill(n):{group:'常用',name:'物品'+n,checked:false}
    const old={tripId:trip.id,draftId,entry:entry(10)},edited={...old,entry:entry(20)}
    const first=await call(kind+'.create',newestFirst?edited:old,'alice',newestFirst?'edited-request-1':'original-request-1')
    assert.equal(first.ok,true)
    const second=await call(kind+'.create',newestFirst?old:edited,'alice',newestFirst?'original-request-1':'edited-request-1')
    assert.equal(second.error.code,'CONFLICT')
    const found=await call(kind+'.created',{tripId:trip.id,draftId})
    assert.equal(found.data.id,first.data.id);assert.equal(found.data.version,1)
    assert.equal(JSON.stringify(found).includes(draftId),false)
    if(!newestFirst){
      const update=await call(kind+'.update',{id:found.data.id,expectedVersion:found.data.version,entry:entry(20)},'alice','reviewed-request-1')
      assert.equal(update.ok,true)
    }
    const list=(await call(kind+'.list',{tripId:trip.id})).data
    assert.equal(list.items.length,1);assert.equal(list.summary.count,1)
    assert.equal(kind==='bill'?list.summary.totalCents:list.items[0].name,kind==='bill'?20:'物品20')
    assert.equal((await call(kind+'.create',{...edited,entry:entry(30)},'alice',newestFirst?'edited-request-1':'reviewed-request-1')).error.code,'IDEMPOTENCY_CONFLICT')
  }
})

test('creation resolution is private, parent-bound and cannot restore deleted records',async()=>{
  for(const kind of ['bill','packing']){
    const {call,db,trip}=await setup(),draftId='private-draft-01'
    const data={tripId:trip.id,draftId,entry:kind==='bill'?bill(10):{group:'常用',name:'证件',checked:false}}
    const row=(await call(kind+'.create',data,'alice','create-request-1')).data
    const bob=(await call('user.me',{},'bob')).data.id
    db.put('memberships',membershipId(trip.id,bob),{tripId:trip.id,userId:bob,active:true})
    await call('trip.updateSharing',{id:trip.id,expectedVersion:1,sharing:{bills:true,packing:true,photos:false}})
    assert.equal((await call(kind+'.created',{tripId:trip.id,draftId},'bob')).error.code,'FORBIDDEN')
    assert.equal((await call(kind+'.created',{tripId:trip.id,draftId},'mallory')).error.code,'NOT_FOUND')
    for(const invalid of ['short','x'.repeat(81),'bad/token/01'])assert.equal((await call(kind+'.created',{tripId:trip.id,draftId:invalid})).error.code,'INVALID_INPUT')
    const other=(await call('trip.create',{name:'另一行程',city:'江门',startDate:'2026-11-18',days:[{items:[]}]})).data
    assert.equal((await call(kind+'.created',{tripId:other.id,draftId})).error.code,'NOT_FOUND')
    await call(kind+'.delete',{id:row.id,expectedVersion:1})
    assert.equal((await call(kind+'.created',{tripId:trip.id,draftId})).error.code,'NOT_FOUND')
    assert.equal((await call(kind+'.create',data,'alice','new-request-1')).error.code,'NOT_FOUND')
    assert.equal((await call(kind+'.list',{tripId:trip.id})).data.summary.count,0)
  }
})
