const hash = require('../shared/hash')
const {fail,object,text,integer,requestToken} = require('../shared/validation')
const {requireReadable,requireOwner,canReadModule,membershipId} = require('../shared/permissions')
const CATEGORIES = ['交通','住宿','美食','门票','购物','其他']
function id(value) { const v=text(value,64,64);if(!/^[a-f0-9]{64}$/.test(v))fail('INVALID_INPUT');return v }
function fields(kind,data) {
  if(kind==='bill') {
    object(data,['category','amountCents','date','note'])
    if(!CATEGORIES.includes(data.category))fail('INVALID_INPUT')
    const date=text(data.date,10,10),stamp=Date.parse(date+'T00:00:00Z')
    if(!/^20\d\d-\d\d-\d\d$/.test(date)||!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==date)fail('INVALID_INPUT')
    return {category:data.category,amountCents:integer(data.amountCents,1,100000000),date,note:data.note ? text(data.note,100):''}
  }
  object(data,['group','name','checked'])
  if(typeof data.checked!=='boolean')fail('INVALID_INPUT')
  return {group:text(data.group,30),name:text(data.name,30),checked:data.checked}
}
const dto = row => {const {_id,createFingerprint,lastMutation,deletedAt,...value}=row;return {id:_id,...value}}
async function access(tx,userId,tripId,module,write) {
  const trip=await tx.get('trips',tripId)
  const member=trip && trip.ownerId!==userId ? await tx.get('memberships',membershipId(tripId,userId)):null
  requireReadable(userId,trip,member)
  if(write)requireOwner(userId,trip)
  else if(!canReadModule(userId,trip,module,member))fail('FORBIDDEN')
  return trip
}
const actions={}
// Both modules have the same ownership, version and quota rules; only their fields differ.
for(const [kind,collection,module] of [['bill','bills','bills'],['packing','packing_items','packing']]) {
  // Resolve an uncertain creation for its owner without retrying the old write.
  actions[kind+'.created']=async({db,userId,data})=>{
    object(data,['tripId','draftId'])
    const tripId=id(data.tripId),entryId=hash(kind+'\0'+userId+'\0'+requestToken(data.draftId))
    return db.transaction(async tx=>{
      await access(tx,userId,tripId,module,true)
      const row=await tx.get(collection,entryId)
      if(!row || row.tripId!==tripId || row.deletedAt!==null)fail('NOT_FOUND')
      return dto(row)
    })
  }
  actions[kind+'.list']=async({db,userId,data})=>{
    object(data,['tripId','cursor','limit'])
    const tripId=id(data.tripId),limit=data.limit===undefined?20:integer(data.limit,1,50)
    const cursor=data.cursor ? id(data.cursor):null
    await db.transaction(tx=>access(tx,userId,tripId,module,false))
    const rows=await db.list(collection,{where:{tripId,deletedAt:null},orderBy:[['_id','asc']],after:cursor?{_id:cursor}:null,limit:limit+1})
    // Recheck after reading so a revocation during the query cannot return private content.
    const trip=await db.transaction(tx=>access(tx,userId,tripId,module,false))
    return {items:rows.slice(0,limit).map(dto),nextCursor:rows.length>limit?rows[limit-1]._id:null,
      summary:trip[module+'Summary'] || {count:0,totalCents:0,categories:{},checked:0},budgetCents:module==='bills'?trip.budgetCents:undefined}
  }
  for(const op of ['create','update','delete']) actions[kind+'.'+op]=async({db,now,userId,requestId,data})=>{
    object(data,op==='create'?['tripId','entry','draftId']:op==='update'?['id','expectedVersion','entry']:['id','expectedVersion'])
    const creationId=op==='create' && data.draftId!==undefined ? requestToken(data.draftId) : requestId
    const entryId=op==='create'?hash(kind+'\0'+userId+'\0'+creationId):id(data.id)
    const patch=op==='delete'?{}:fields(kind,data.entry)
    const version=op==='create'?null:integer(data.expectedVersion,1,Number.MAX_SAFE_INTEGER)
    const fingerprint=hash(JSON.stringify({op,data}))
    return db.transaction(async tx=>{
      const old=await tx.get(collection,entryId)
      const tripId=op==='create'?id(data.tripId):old && old.tripId
      if(!tripId)fail('NOT_FOUND')
      const trip=await access(tx,userId,tripId,module,true)
      if(op==='create' && old) {
        if(old.deletedAt!==null)fail('NOT_FOUND')
        if(old.createFingerprint!==fingerprint)fail(data.draftId && old.lastMutation?.requestId!==requestId ? 'CONFLICT' : 'IDEMPOTENCY_CONFLICT')
        return dto(old)
      }
      if(op!=='create') {
        if(old.lastMutation && old.lastMutation.requestId===requestId) {
          if(old.lastMutation.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT')
          return op==='delete'?{id:entryId,deleted:true}:dto(old)
        }
        if(old.deletedAt!==null)fail('NOT_FOUND')
        if(old.version!==version)fail('CONFLICT')
      }
      const summary={count:0,totalCents:0,categories:{},checked:0,...trip[module+'Summary']}
      summary.categories={...summary.categories}
      if(op==='create' && summary.count>=200)fail('QUOTA_EXCEEDED')
      function adjust(row,sign) {
        summary.count+=sign
        if(kind==='bill') {
          summary.totalCents+=sign*row.amountCents
          summary.categories[row.category]=(summary.categories[row.category]||0)+sign*row.amountCents
        } else summary.checked+=sign*(row.checked?1:0)
      }
      const next={...old,...patch,_id:entryId,tripId,version:old?old.version+1:1,createdAt:old?old.createdAt:now(),updatedAt:now(),deletedAt:op==='delete'?now():null,
        createFingerprint:old?old.createFingerprint:fingerprint,lastMutation:{requestId,fingerprint}}
      if(old)adjust(old,-1)
      if(op!=='delete')adjust(next,1)
      await tx.set(collection,entryId,next)
      await tx.set('trips',tripId,{...trip,[module+'Summary']:summary,updatedAt:now()})
      return op==='delete'?{id:entryId,deleted:true}:dto(next)
    })
  }
}
module.exports=actions
