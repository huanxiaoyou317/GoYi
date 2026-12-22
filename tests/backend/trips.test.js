const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createApi } = require('../../cloudfunctions/api/core')
const { membershipId } = require('../../cloudfunctions/api/shared/permissions')

const {memory} = require('./memory')
const alice = { APPID: 'test-app', OPENID: 'alice' }
const bob = { APPID: 'test-app', OPENID: 'bob' }
const route = () => ({ name: '江门两日游', city: '江门', startDate: '2026-11-17', days: [
  { items: [{ name: '长堤', spotId: 'changdi', note: '' }] }, { items: [] }
] })
function setup() {
  const db = memory()
  return { db, api: createApi({ db, appId: 'test-app', now: () => 1794844800000 }) }
}
const call = (api, actor, action, data = {}, requestId = 'request-0001') => api({ action, data, requestId }, actor)
async function create(api) {
  const result = await call(api, alice, 'trip.create', route())
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}


test('route history previews and restores three distinct versions while retaining five snapshots',async()=>{
  const {api}=setup()
  const first=await create(api)
  let current=first
  for(let version=2;version<=4;version++){
    const updated=await call(api,alice,'trip.update',{
      id:first.id,expectedVersion:current.version,route:{...route(),name:'路线 '+version}
    },'history-update-'+version)
    assert.equal(updated.ok,true,JSON.stringify(updated))
    current=updated.data
  }
  const history=await call(api,alice,'trip.history',{id:first.id})
  assert.equal(history.ok,true,JSON.stringify(history))
  assert.deepEqual(history.data.items.map(row=>row.version),[3,2,1])
  assert.equal((await call(api,bob,'trip.historyPreview',{id:first.id,version:1})).error.code,'NOT_FOUND')
  for(const [sourceVersion,name] of [[1,first.name],[2,'路线 2'],[3,'路线 3']]){
    const preview=await call(api,alice,'trip.historyPreview',{id:first.id,version:sourceVersion})
    assert.equal(preview.data.route.name,name)
    const request={id:first.id,version:sourceVersion,expectedVersion:preview.data.currentVersion}
    const applied=await call(api,alice,'trip.restore',request,'history-restore-'+sourceVersion)
    assert.equal(applied.ok,true,JSON.stringify(applied))
    assert.equal(applied.data.name,name)
    assert.equal(applied.data.version,current.version+1)
    assert.deepEqual((await call(api,alice,'trip.restore',request,'history-restore-'+sourceVersion)).data,applied.data)
    current=applied.data
  }
  assert.deepEqual((await call(api,alice,'trip.history',{id:first.id})).data.items.map(row=>row.version),[6,5,4,3,2])
  assert.equal((await call(api,alice,'trip.historyPreview',{id:first.id,version:1})).error.code,'TRIP_VERSION_NOT_FOUND')
  assert.equal((await call(api,alice,'trip.restore',{id:first.id,version:2,expectedVersion:4},'stale-restore-001')).error.code,'CONFLICT')
  const budget=await call(api,alice,'trip.update',{id:first.id,expectedVersion:current.version,
    route:{...route(),name:'路线 3',budgetCents:1234,note:'私人备注'}},'history-budget-001')
  assert.ok(budget.ok)
  assert.deepEqual((await call(api,alice,'trip.history',{id:first.id})).data.items.map(row=>row.version),[6,5,4,3,2])
  const restored=await call(api,alice,'trip.restore',{id:first.id,version:2,expectedVersion:budget.data.version},'history-restore-final')
  assert.equal(restored.data.budgetCents,1234)
  assert.equal(restored.data.note,'私人备注')
})
test('only trusted small-program identity is accepted; user DTO has no openid', async () => {
  const { api } = setup()
  for (const ctx of [{}, { ...alice, APPID: 'other' }]) {
    assert.equal((await call(api, ctx, 'user.me', { OPENID: 'alice' })).error.code, 'UNAUTHENTICATED')
  }
  const me = await call(api, alice, 'user.me')
  assert.equal(me.ok, true)
  assert.ok(me.data.id)
  assert.equal(JSON.stringify(me).includes('alice'), false)
})

test('a manually named stop cannot claim another point of interest ID',async()=>{
  const {api}=setup()
  const result=await call(api,alice,'trip.create',{...route(),days:[{items:[{name:'任意地点',poiId:'qimingli'}]}]})
  assert.equal(result.error?.code,'INVALID_INPUT')
})

test('archive and route roll back together when a write fails',async()=>{
  const {api,db}=setup()
  const trip=await create(api)
  const transact=db.transaction
  db.transaction=fn=>transact(tx=>fn({...tx,set(collection,id,value){
    if(collection==='trips'&&value.version===2)throw new Error('interrupted route save')
    return tx.set(collection,id,value)
  }}))
  const result=await call(api,alice,'trip.update',{id:trip.id,expectedVersion:1,route:{...route(),name:'未保存'}},'archive-error')
  assert.equal(result.error.code,'INTERNAL_ERROR')
  assert.equal((await call(api,alice,'trip.get',{id:trip.id})).data.name,trip.name)
  assert.deepEqual((await call(api,alice,'trip.history',{id:trip.id})).data.items,[])
  assert.deepEqual(await db.list('trip_versions',{where:{tripId:trip.id},orderBy:[['_id','asc']],limit:10}),[])
})
test('create retries are idempotent, binding the payload; client cannot set owner', async () => {
  const { api } = setup()
  const one = await create(api)
  const two = await call(api, alice, 'trip.create', route())
  assert.equal(two.data.id, one.id)
  assert.equal((await call(api, alice, 'trip.create', { ...route(), name:'changed' })).error.code, 'IDEMPOTENCY_CONFLICT')
  assert.equal((await call(api, alice, 'trip.create', { ...route(), ownerId:'bob' }, 'request-0002')).error.code, 'INVALID_INPUT')
  assert.deepEqual(one.sharing, { bills:false, packing:false, photos:false })
})
test('stable creation drafts resolve only for their owner and cannot bypass payload or deletion checks',async()=>{
  const {api}=setup(),draftId='trip-draft-001',data={...route(),draftId}
  const first=await call(api,alice,'trip.create',data,'original-create-001')
  assert.equal(first.ok,true)
  assert.equal((await call(api,alice,'trip.create',{...data,name:'changed'},'original-create-001')).error.code,'IDEMPOTENCY_CONFLICT')
  assert.equal((await call(api,alice,'trip.create',{...data,name:'changed'},'edited-create-001')).error.code,'CONFLICT')
  const resolved=await call(api,alice,'trip.created',{draftId})
  assert.equal(resolved.data.id,first.data.id);assert.equal(resolved.data.createRequestId,undefined)
  assert.equal((await call(api,bob,'trip.created',{draftId})).error.code,'NOT_FOUND')
  for(const invalid of ['short','bad/token/01','a'.repeat(81)]){
    assert.equal((await call(api,alice,'trip.created',{draftId:invalid})).error.code,'INVALID_INPUT')
    assert.equal((await call(api,alice,'trip.create',{...data,draftId:invalid})).error.code,'INVALID_INPUT')
  }
  await call(api,alice,'trip.delete',{id:first.data.id,expectedVersion:1},'delete-created-001')
  assert.equal((await call(api,alice,'trip.created',{draftId})).error.code,'NOT_FOUND')
  assert.equal((await call(api,alice,'trip.create',data,'new-create-001')).error.code,'NOT_FOUND')
})
test('platform-added userInfo is ignored; identity only comes from trusted context',async()=>{
  const {api} = setup()
  const plain = await call(api,alice,'user.me')
  const enriched = await api({action:'user.me',data:{},requestId:'metadata-001',userInfo:{openId:'bob',appId:'other'},tcbContext:{OPENID:'bob',APPID:'other'}},alice)
  assert.equal(enriched.ok,true)
  assert.equal(enriched.data.id,plain.data.id)
  assert.equal((await api({action:'user.me',data:{},requestId:'metadata-002',userInfo:{openId:'alice'}},{})).error.code,'UNAUTHENTICATED')
})
test('guessing a trip ID and spoofing role cannot read, update or delete it', async () => {
  const { api } = setup(), trip = await create(api)
  for (const action of ['trip.get','trip.update','trip.delete','trip.updateSharing']) {
    const r = await call(api,bob,action,{ id:trip.id, expectedVersion:1, route:route(), role:'owner' })
    assert.equal(r.ok,false)
    assert.ok(['NOT_FOUND','INVALID_INPUT'].includes(r.error.code))
  }
  assert.equal((await call(api,bob,'trip.list')).data.items.length,0)
})
test('route update checks version, preserves private fields and retries only once', async () => {
  const { api } = setup(), trip = await create(api)
  const input = { id:trip.id, expectedVersion:1, route:{ ...route(), name:'新名称' } }
  const changed = await call(api,alice,'trip.update',input,'update-00001')
  assert.equal(changed.data.version,2)
  assert.equal(changed.data.name,'新名称')
  assert.deepEqual(changed.data.sharing,trip.sharing)
  assert.equal((await call(api,alice,'trip.update',input,'update-00001')).data.version,2)
  assert.equal((await call(api,alice,'trip.update',input,'update-00002')).error.code,'CONFLICT')
})
test('parallel writes with one version have exactly one winner', async () => {
  const { api,db } = setup(), trip = await create(api)
  const results = await Promise.all(['a','b'].map(s => call(api,alice,'trip.update',
    { id:trip.id,expectedVersion:1,route:{ ...route(),name:s } },'update-0000'+s)))
  assert.equal(results.filter(r=>r.ok).length,1)
  assert.equal(results.find(r=>!r.ok).error.code,'CONFLICT')
  const archived=await db.list('trip_versions',{where:{tripId:trip.id},orderBy:[['_id','asc']],limit:10})
  assert.deepEqual(archived.map(row=>[row.version,row.route.name]),[[1,trip.name]])
})

test('a sharing update does not change the first route snapshot timestamp',async()=>{
  const db=memory()
  let now=1794844800000
  const api=createApi({db,appId:'test-app',now:()=>now})
  const first=await create(api)
  now+=60000
  const shared=await call(api,alice,'trip.updateSharing',{id:first.id,expectedVersion:1,
    sharing:{bills:true,photos:false,packing:false}},'share-before-update')
  now+=60000
  await call(api,alice,'trip.update',{id:first.id,expectedVersion:shared.data.version,route:{...route(),name:'新路线'}},'first-route-change')
  const {items}= (await call(api,alice,'trip.history',{id:first.id})).data
  assert.equal(items[0].savedAt,first.createdAt)
  assert.equal(items[0].version,shared.data.version)
})
test('viewer gets route only, cannot write, revocation immediately denies new reads', async () => {
  const { api, db } = setup(), trip = await create(api)
  const bobId = (await call(api,bob,'user.me')).data.id
  db.put('memberships', membershipId(trip.id,bobId), { tripId:trip.id,userId:bobId,active:true })
  const viewer = await call(api,bob,'trip.get',{ id:trip.id })
  assert.equal(viewer.data.role,'viewer')
  assert.equal('note' in viewer.data,false)
  assert.equal('budgetCents' in viewer.data,false)
  assert.equal((await call(api,bob,'trip.update',{id:trip.id,expectedVersion:1,route:route()})).error.code,'FORBIDDEN')
  db.put('memberships',membershipId(trip.id,bobId),{tripId:trip.id,userId:bobId,active:false})
  assert.equal((await call(api,bob,'trip.get',{id:trip.id})).error.code,'NOT_FOUND')
})
test('deleted trip stays inaccessible and create retry cannot resurrect it', async () => {
  const { api } = setup(), trip = await create(api)
  assert.equal((await call(api,alice,'trip.delete',{id:trip.id,expectedVersion:1},'delete-0001')).ok,true)
  assert.equal((await call(api,alice,'trip.get',{id:trip.id})).error.code,'NOT_FOUND')
  assert.equal((await call(api,alice,'trip.create',route())).error.code,'NOT_FOUND')
  assert.equal((await call(api,alice,'trip.list')).data.items.length,0)
})
test('invalid dates, excessive stops, unsafe nested fields rejected before saving', async () => {
  const { api } = setup()
  for (const invalid of [
    { ...route(),startDate:'2026-02-30' }, { ...route(),startDate:'2026-1-01' },
    { ...route(),days:[] }, { ...route(),days:[{ items:Array.from({length:101},()=>({name:'x'})) }] },
    { ...route(),days:[{items:[{name:'x',ownerId:'bob'}]}] },
    { ...route(),days:[{items:[{name:'x',spotId:'not-a-spot'}]}] }
  ]) assert.equal((await call(api,alice,'trip.create',invalid)).error.code,'INVALID_INPUT')
})
test('route limits allow 30 days and 100 total stops, reject overflow across days without changing saved content',async()=>{
  const {api}=setup()
  const input={...route(),startDate:'2026-12-20',days:Array.from({length:30},(_,i)=>({items:Array.from({length:i<10?4:3},(_,j)=>({name:'地点'+i+'-'+j}))}))}
  const created=await call(api,alice,'trip.create',input,'boundary-create')
  assert.equal(created.ok,true)
  const trip=created.data
  assert.equal(trip.days.length,30);assert.equal(trip.days.reduce((n,day)=>n+day.items.length,0),100)
  assert.equal(trip.days[0].date,'2026-12-20');assert.equal(trip.days[29].date,'2027-01-18')
  const overflow=structuredClone(input);overflow.days[29].items.push({name:'第101个地点'})
  for(const invalid of [overflow,{...input,days:[...input.days,{items:[]}]}]){
    assert.equal((await call(api,alice,'trip.create',invalid,'boundary-invalid')).error.code,'INVALID_INPUT')
    assert.equal((await call(api,alice,'trip.update',{id:trip.id,expectedVersion:1,route:invalid},'boundary-update')).error.code,'INVALID_INPUT')
    assert.deepEqual((await call(api,alice,'trip.get',{id:trip.id})).data,trip)
  }
  assert.equal((await call(api,alice,'trip.list')).data.items.length,1)
})
test('list pagination stays scoped to caller, unknown actions return safe errors', async () => {
  const { api } = setup()
  for (let i=0;i<4;i++) await call(api,alice,'trip.create',{...route(),name:String(i)},'create-0000'+i)
  await call(api,bob,'trip.create',route())
  const first = (await call(api,alice,'trip.list',{limit:2})).data
  const second = (await call(api,alice,'trip.list',{limit:2,cursor:first.nextCursor})).data
  assert.equal(new Set([...first.items,...second.items].map(t=>t.id)).size,4)
  for (const action of ['not-an-action','constructor','toString']) {
    assert.equal((await call(api,alice,action)).error.code,'UNKNOWN_ACTION')
  }
})
test('owned list is newest-changed first and cursor pages through equal timestamps', async () => {
  const db = memory()
  let clock = 1794844800000
  const api = createApi({ db, appId: 'test-app', now: () => clock })
  const ids = []
  for (let i = 0; i < 3; i++) {
    clock += 1000
    ids.push((await call(api,alice,'trip.create',{...route(),name:String(i)},'create-order'+i)).data.id)
  }
  clock += 1000
  assert.equal((await call(api,alice,'trip.update',{id:ids[0],expectedVersion:1,route:route()},'update-order')).ok,true)
  const first = (await call(api,alice,'trip.list',{limit:2})).data
  const second = (await call(api,alice,'trip.list',{limit:2,cursor:first.nextCursor})).data
  assert.deepEqual([...first.items,...second.items].map(t=>t.id),[ids[0],ids[2],ids[1]])
  assert.equal(second.nextCursor,null)
  for (const cursor of ['abc', 'a'.repeat(64)]) {
    assert.equal((await call(api,alice,'trip.list',{cursor})).error.code,'INVALID_INPUT')
  }
})
test('shared list loads trips in one batch and skips deleted trips or revoked memberships', async () => {
  const { api, db } = setup()
  const trips = []
  for (let i = 0; i < 3; i++) trips.push((await call(api,alice,'trip.create',{...route(),name:'t'+i},'create-share'+i)).data)
  const bobId = (await call(api,bob,'user.me')).data.id
  trips.forEach((trip,i) => db.put('memberships',membershipId(trip.id,bobId),{tripId:trip.id,userId:bobId,active:i !== 2}))
  assert.equal((await call(api,alice,'trip.delete',{id:trips[1].id,expectedVersion:1},'delete-share')).ok,true)
  db.getManyCalls = 0
  const shared = (await call(api,bob,'trip.list',{scope:'shared'})).data
  assert.deepEqual(shared.items.map(t=>[t.id,t.role]),[[trips[0].id,'viewer']])
  assert.equal(db.getManyCalls,1)
  assert.equal((await call(api,bob,'trip.list',{scope:'shared',cursor:'bad'})).error.code,'INVALID_INPUT')
})

test('display names persist per trusted user and invalid names cannot overwrite them',async()=>{
  const {api}=setup()
  assert.equal((await call(api,alice,'user.update',{displayName:'  小邑  '})).data.displayName,'小邑')
  assert.equal((await call(api,alice,'user.me')).data.displayName,'小邑')
  assert.equal((await call(api,bob,'user.me')).data.displayName,'旅行者')
  for(const displayName of ['', '   ', '字'.repeat(21), '名字\n'])
    assert.equal((await call(api,alice,'user.update',{displayName})).error.code,'INVALID_INPUT')
  assert.equal((await call(api,alice,'user.update',{displayName:'x',userId:'bob'})).error.code,'INVALID_INPUT')
  assert.equal((await call(api,alice,'user.me')).data.displayName,'小邑')
})
test('route details round-trip, respect private sharing, reject invalid fields and survive route-only updates',async()=>{
  const {api,db}=setup()
  const input={...route(),budgetCents:12345,note:'私人备注'}
  input.days[0].items[0]={...input.days[0].items[0],period:'下午',durationMinutes:90,note:'慢逛'}
  const trip=(await call(api,alice,'trip.create',input)).data
  assert.equal(trip.budgetCents,12345);assert.equal(trip.note,'私人备注')
  assert.equal(trip.days[0].items[0].durationMinutes,90)
  const bobId=(await call(api,bob,'user.me')).data.id
  db.put('memberships',membershipId(trip.id,bobId),{tripId:trip.id,userId:bobId,active:true})
  const viewer=(await call(api,bob,'trip.get',{id:trip.id})).data
  assert.equal(viewer.days[0].items[0].period,'下午');assert.equal('note' in viewer,false);assert.equal('budgetCents' in viewer,false)
  for(const patch of [{budgetCents:-1},{budgetCents:1.5},{note:'字'.repeat(1001)},
    {days:[{items:[{name:'x',period:'凌晨'}]}]},{days:[{items:[{name:'x',durationMinutes:0}]}]}])
    assert.equal((await call(api,alice,'trip.update',{id:trip.id,expectedVersion:1,route:{...input,...patch}},'invalid-edit')).error.code,'INVALID_INPUT')
  const updated=(await call(api,alice,'trip.update',{id:trip.id,expectedVersion:1,route:route()},'route-only-edit')).data
  assert.equal(updated.budgetCents,12345);assert.equal(updated.note,'私人备注')
})

test('a database commit conflict surfaces as CONFLICT, so the loser of a concurrent edit can re-read', async () => {
  const { createDatabase } = require('../../cloudfunctions/api/database')
  const raw = {
    collection: () => ({ doc: () => ({ get: async () => ({ data: null }) }) }),
    runTransaction: async () => { throw { code: 'DATABASE_TRANSACTION_CONFLICT', message: 'database transaction conflict' } }
  }
  const api = createApi({ db: createDatabase(raw), appId: 'test-app', now: () => 1794844800000 })
  const result = await call(api, alice, 'trip.update', { id: 'a'.repeat(64), expectedVersion: 1, route: route() })
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.error.code, 'CONFLICT')
})