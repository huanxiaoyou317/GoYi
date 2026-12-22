const {test} = require('node:test')
const assert = require('node:assert/strict')
const { createDatabase } = require('../../cloudfunctions/api/database')
test('wx SDK adapter unwraps object documents, strips _id on set, propagates failures', async () => {
  let written,removed=false
  const doc = {get:async()=>({data:{_id:'abc',name:'x'}}),set:async x=>{written=x},remove:async()=>{removed=true}}
  const raw = {collection:()=>({doc:()=>doc}),runTransaction:async fn=>fn(raw)}
  const db = createDatabase(raw)
  const result = await db.transaction(async tx=>{
    assert.equal((await tx.get('trips','abc')).name,'x')
    await tx.set('trips','abc',{_id:'abc',name:'new'})
    await tx.remove('trips','obsolete');assert.equal(removed,true)
    return 'committed'
  })
  assert.equal(result,'committed')
  assert.deepEqual(written,{data:{name:'new'}})
  doc.get = async()=>({data:null})
  assert.equal(await db.get('trips','absent'),null)
  doc.get = async()=>{throw new Error('network')}
  await assert.rejects(db.get('trips','abc'),/network/)
})
test('list builds keyset pagination after a compound cursor; getMany batches by _id', async () => {
  const calls = []
  const cmd = { and:x=>({and:x}), or:x=>({or:x}), lt:x=>({lt:x}), gt:x=>({gt:x}), in:x=>({in:x}) }
  const query = { where(x){calls.push(['where',x]);return query}, orderBy(f,d){calls.push(['orderBy',f,d]);return query},
    limit(n){calls.push(['limit',n]);return query}, async get(){return {data:[{_id:'t'}]}} }
  const db = createDatabase({ command:cmd, collection:()=>query })
  await db.list('trips',{where:{ownerId:'u'},orderBy:[['updatedAt','desc'],['_id','desc']],after:{updatedAt:5,_id:'x'},limit:3})
  assert.deepEqual(calls,[
    ['where',{and:[{ownerId:'u'},{or:[{updatedAt:{lt:5}},{updatedAt:5,_id:{lt:'x'}}]}]}],
    ['orderBy','updatedAt','desc'],['orderBy','_id','desc'],['limit',3]])
  calls.length = 0
  await db.list('memberships',{where:{userId:'u'},orderBy:[['_id','asc']],after:null,limit:2})
  assert.deepEqual(calls[0],['where',{userId:'u'}])
  calls.length = 0
  assert.deepEqual(await db.getMany('trips',['a','b']),[{_id:'t'}])
  assert.deepEqual(calls,[['where',{_id:{in:['a','b']}}],['limit',2]])
  calls.length = 0
  assert.deepEqual(await db.getMany('trips',[]),[])
  assert.equal(calls.length,0)
})

test('expiry queries pass a server comparison for dates and numeric upload deadlines',async()=>{
  let filter
  const query={where(v){filter=v;return this},orderBy(){return this},limit(){return this},get:async()=>({data:[]})}
  const db=createDatabase({command:{lte:v=>({lte:v})},collection:()=>query})
  const date=new Date('2026-11-17T00:00:00Z')
  await db.list('reminders',{where:{},atMost:{expiresAt:date},orderBy:[['_id','asc']],limit:20})
  assert.deepEqual(filter,{expiresAt:{lte:date}})
  await db.list('photos',{where:{status:'pending'},atMost:{expiresAt:date.getTime()},orderBy:[['_id','asc']],limit:20})
  assert.deepEqual(filter,{status:'pending',expiresAt:{lte:date.getTime()}})
})

test('a transaction conflict left by the SDK retries becomes a safe CONFLICT, and other failures keep their own error', async () => {
  const conflict = { code: 'DATABASE_TRANSACTION_CONFLICT', message: 'database transaction conflict' }
  const db = createDatabase({ runTransaction: async () => { throw conflict } })
  await assert.rejects(db.transaction(async () => 'committed'), error => {
    assert.equal(error.safeCode, 'CONFLICT')
    return true
  })
  const failure = new Error('network')
  const other = createDatabase({ runTransaction: async () => { throw failure } })
  await assert.rejects(other.transaction(async () => 'committed'), error => error === failure)
})