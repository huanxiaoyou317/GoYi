const hash=require('../shared/hash')
const {fail,object,text,integer}=require('../shared/validation')
const {requireReadable,requireOwner,canReadModule,membershipId}=require('../shared/permissions')
const {normalize,MAX_BYTES,CHUNK_BYTES}=require('../shared/photo-image')
const TTL=30*60000,LEASE=120000
const key=(id,index)=>hash('photo-part\0'+id+'\0'+index)
function id(value){const v=text(value,64,64);if(!/^[a-f0-9]{64}$/.test(v))fail('INVALID_INPUT');return v}
function enabled(storage){if(!storage)fail('PHOTO_UNAVAILABLE')}
async function access(tx,userId,tripId,write=false,deleted=false){
  const trip=await tx.get('trips',tripId)
  if(deleted){if(!trip||trip.ownerId!==userId)fail('NOT_FOUND');return trip}
  const member=trip&&trip.ownerId!==userId?await tx.get('memberships',membershipId(tripId,userId)):null
  requireReadable(userId,trip,member)
  if(write)requireOwner(userId,trip)
  else if(!canReadModule(userId,trip,'photos',member))fail('FORBIDDEN')
  return trip
}
const view=row=>({id:row._id,status:row.status,createdAt:row.createdAt,size:row.size,width:row.width,height:row.height,mime:row.mime})
const uploadView=row=>({id:row._id,status:row.status,chunkSize:CHUNK_BYTES,totalParts:Math.ceil(row.inputSize/CHUNK_BYTES),uploaded:Object.keys(row.parts||{}).map(Number),expiresAt:row.expiresAt})
async function prepare({db,userId,requestId,data,now,storage}){
  enabled(storage);object(data,['tripId','size','mime'])
  const tripId=id(data.tripId),size=integer(data.size,1,MAX_BYTES)
  if(!['image/jpeg','image/png','image/webp'].includes(data.mime))fail('PHOTO_INVALID')
  const photoId=hash('photo\0'+userId+'\0'+requestId),fingerprint=hash(JSON.stringify({tripId,size,mime:data.mime}))
  return db.transaction(async tx=>{
    const trip=await access(tx,userId,tripId,true),old=await tx.get('photos',photoId)
    if(old){
      if(old.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT')
      if(old.status==='deleted'||old.status==='deleting'||old.status!=='ready'&&old.expiresAt<=now())fail('PHOTO_EXPIRED')
      return uploadView(old)
    }
    const slots=Object.fromEntries(Object.entries(trip.photoSlots||{}).filter(([,s])=>!s.expiresAt||s.expiresAt>now()))
    if(Object.keys(slots).length>=20)fail('QUOTA_EXCEEDED')
    const row={_id:photoId,tripId,userId,fingerprint,status:'pending',inputSize:size,inputMime:data.mime,
      createdAt:now(),expiresAt:now()+TTL,parts:{},attempt:0,busyUntil:0,fileID:''}
    slots[photoId]={expiresAt:row.expiresAt}
    await tx.set('photos',photoId,row)
    await tx.set('trips',tripId,{...trip,photoSlots:slots})
    return uploadView(row)
  })
}
async function chunk({db,userId,data,now,storage}){
  enabled(storage);object(data,['id','index','base64'])
  const photoId=id(data.id),index=integer(data.index,0,19),encoded=data.base64
  if(typeof encoded!=='string'||!encoded.length||encoded.length>Math.ceil(CHUNK_BYTES/3)*4||!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))fail('PHOTO_INVALID')
  const bytes=Buffer.from(encoded,'base64')
  if(bytes.toString('base64')!==encoded||bytes.length>CHUNK_BYTES)fail('PHOTO_INVALID')
  const digest=hash(bytes)
  return db.transaction(async tx=>{
    const row=await tx.get('photos',photoId)
    if(!row)fail('NOT_FOUND')
    await access(tx,userId,row.tripId,true)
    if(row.userId!==userId)fail('NOT_FOUND')
    if(['deleted','deleting'].includes(row.status)||row.status!=='ready'&&row.expiresAt<=now())fail('PHOTO_EXPIRED')
    if(row.parts[index]){if(row.parts[index]!==digest)fail('IDEMPOTENCY_CONFLICT');return {received:index}}
    if(row.status!=='pending'||row.busyUntil>now())fail('PHOTO_BUSY')
    const count=Math.ceil(row.inputSize/CHUNK_BYTES),expected=index===count-1?row.inputSize-index*CHUNK_BYTES:CHUNK_BYTES
    if(index>=count||bytes.length!==expected)fail('PHOTO_INVALID')
    // ponytail: <=20 chunks for a 5 MiB photo; use scoped direct uploads only
    // if measured call overhead warrants the extra storage permission surface.
    await tx.set('photo_parts',key(photoId,index),{photoId,tripId:row.tripId,userId,base64:encoded,index,expiresAt:row.expiresAt})
    await tx.set('photos',photoId,{...row,parts:{...row.parts,[index]:digest}})
    return {received:index}
  })
}
async function dropParts(db,row){
  await db.transaction(async tx=>{for(let i=0;i<Math.ceil(row.inputSize/CHUNK_BYTES);i++)await tx.remove('photo_parts',key(row._id,i))})
}
async function markDeleted(db,row,now,queueMode=''){
  return db.transaction(async tx=>{
    const current=await tx.get('photos',row._id)
    if(!current)return null
    if(queueMode==='expired'&&(current.status!=='pending'||current.expiresAt>now()))return null
    const trip=await tx.get('trips',current.tripId)
    if(queueMode){
      const job=await tx.get('photo_cleanup_jobs',current.tripId)
      await tx.set('photo_cleanup_jobs',current.tripId,{userId:current.userId,tripId:current.tripId,cursor:'',version:(job?.version||0)+1,updatedAt:now()})
    }
    if(trip){const slots={...trip.photoSlots};delete slots[current._id];await tx.set('trips',trip._id,{...trip,photoSlots:slots})}
    const next={...current,status:'deleting',deletedAt:current.deletedAt||now()}
    await tx.set('photos',row._id,next)
    return next
  })
}
// Keep the file intent until deletion is confirmed. The upload lease must outlast
// the <=60s runtime; after it ends there can be no later write from that worker.
async function purge(db,row,now,storage){
  await dropParts(db,row)
  const current=await db.get('photos',row._id)
  if(!current||!['deleting','deleted'].includes(current.status))return true
  if(current.busyUntil>now())return false
  if(current.fileID&&!current.fileRemoved){enabled(storage);await storage.remove(current.fileID)}
  await db.transaction(async tx=>{
    const latest=await tx.get('photos',row._id)
    if(latest&&['deleting','deleted'].includes(latest.status)&&latest.busyUntil<=now())
      await tx.set('photos',row._id,{_id:row._id,tripId:latest.tripId,userId:latest.userId,fingerprint:latest.fingerprint,
        status:'deleted',deletedAt:latest.deletedAt,fileID:latest.fileID,fileRemoved:true,busyUntil:0,inputSize:0,parts:{},attempt:latest.attempt})
  })
  return true
}
async function complete(context){
  const {db,userId,data,now,storage}=context
  enabled(storage);object(data,['id']);const photoId=id(data.id)
  const claimed=await db.transaction(async tx=>{
    const row=await tx.get('photos',photoId)
    if(!row)fail('NOT_FOUND')
    await access(tx,userId,row.tripId,true)
    if(row.userId!==userId)fail('NOT_FOUND')
    if(row.status==='ready')return {row,ready:true}
    if(row.status!=='pending'||row.expiresAt<=now())fail('PHOTO_EXPIRED')
    if(row.busyUntil>now())fail('PHOTO_BUSY')
    const count=Math.ceil(row.inputSize/CHUNK_BYTES)
    if(Object.keys(row.parts).length!==count)fail('PHOTO_INCOMPLETE')
    const next={...row,attempt:row.attempt+1,busyUntil:now()+LEASE}
    await tx.set('photos',photoId,next)
    return {row:next}
  })
  const row=claimed.row
  if(claimed.ready){await dropParts(db,row);return view(row)}
  async function current(tx){
    const value=await tx.get('photos',photoId)
    await access(tx,userId,row.tripId,true)
    if(!value||value.status!=='pending'||value.attempt!==row.attempt||value.expiresAt<=now()||value.busyUntil<=now())fail('PHOTO_EXPIRED')
    return value
  }
  let writeStarted=false,writeConfirmed=false
  try{
    const parts=await db.getMany('photo_parts',Array.from({length:Math.ceil(row.inputSize/CHUNK_BYTES)},(_,i)=>key(photoId,i)))
    parts.sort((a,b)=>a.index-b.index)
    if(parts.length!==Object.keys(row.parts).length||parts.some((p,i)=>p.index!==i||hash(Buffer.from(p.base64,'base64'))!==row.parts[i]))fail('PHOTO_INCOMPLETE')
    const bytes=Buffer.concat(parts.map(p=>Buffer.from(p.base64,'base64')))
    if(bytes.length!==row.inputSize)fail('PHOTO_INVALID')
    const image=await normalize(bytes,row.inputMime)
    const path='photos/v1/'+userId+'/'+photoId+'.webp',fileID=row.fileID||await storage.reserve(path)
    await db.transaction(async tx=>{const value=await current(tx);await tx.set('photos',photoId,{...value,fileID})})
    writeStarted=true
    await storage.write(path,fileID,image.buffer)
    writeConfirmed=true
    const ready=await db.transaction(async tx=>{
      const value=await current(tx),trip=await access(tx,userId,row.tripId,true)
      if(!trip.photoSlots?.[photoId])fail('PHOTO_EXPIRED')
      const next={...value,status:'ready',busyUntil:0,size:image.size,width:image.width,height:image.height,mime:image.mime,createdAt:now()}
      await tx.set('photos',photoId,next)
      await tx.set('trips',trip._id,{...trip,photoSlots:{...trip.photoSlots,[photoId]:{expiresAt:0}},updatedAt:now()})
      return next
    })
    await dropParts(db,ready)
    return view(ready)
  }finally{
    // A cancelled upload must never become ready; release its worker before
    // retrying physical cleanup. Failed storage deletion retains the intent.
    try{
      const latest=await db.transaction(async tx=>{
        const value=await tx.get('photos',photoId)
        if(value&&value.attempt===row.attempt){
          const next={...value,busyUntil:writeStarted&&!writeConfirmed?value.busyUntil:0}
          await tx.set('photos',photoId,next);return next
        }
        return value
      })
      if(latest&&['deleting','deleted'].includes(latest.status))await purge(db,latest,now,storage)
    }catch(_){}
  }
}
async function remove({db,userId,data,now,storage}){
  object(data,['id']);const photoId=id(data.id)
  const row=await db.transaction(async tx=>{
    const value=await tx.get('photos',photoId)
    if(!value)fail('NOT_FOUND')
    await access(tx,userId,value.tripId,true,true)
    if(value.userId!==userId)fail('NOT_FOUND')
    return value
  })
  const deleted=await markDeleted(db,row,now,'requested')
  let done=false
  try{done=await purge(db,deleted,now,storage)}catch(_){}
  return {id:photoId,deleted:true,cleanupPending:!done}
}
async function list({db,userId,data,now,storage}){
  enabled(storage);object(data,['tripId']);const tripId=id(data.tripId)
  await db.transaction(tx=>access(tx,userId,tripId))
  const rows=await db.list('photos',{where:{tripId,status:'ready'},orderBy:[['createdAt','desc'],['_id','desc']],after:null,limit:20})
  let signed
  try{signed=await storage.urls(rows.map(row=>row.fileID),now())}
  catch(_){signed=rows.map(()=>({url:'',expiresAt:0,error:'图片暂时无法读取，请刷新或稍后重试'}))}
  // Batch re-read after signing so removed records are omitted without N+1 reads.
  const current=new Map((await db.getMany('photos',rows.map(row=>row._id))).map(row=>[row._id,row]))
  const items=rows.flatMap((row,index)=>current.get(row._id)?.status==='ready'?[{...view(current.get(row._id)),...signed[index]}]:[])
  const trip=await db.transaction(tx=>access(tx,userId,tripId))
  return {items,role:trip.ownerId===userId?'owner':'viewer'}
}
// Bounded foreground cleanup, also used by account clearing. No client file IDs.
async function cleanupTrip({db,now,storage},tripId,cursor='',all=false){
  const rows=await db.list('photos',{where:{tripId},orderBy:[['_id','asc']],after:cursor?{_id:cursor}:null,limit:5})
  let pending=false
  for(const row of rows){
    const current=await db.get('photos',row._id)
    if(!current)continue
    if(all||['deleting','deleted'].includes(current.status)||current.status==='pending'&&current.expiresAt<=now()){
      const deleted=await markDeleted(db,current,now)
      try{if(!await purge(db,deleted,now,storage))pending=true}catch(_){pending=true}
    }else if(current.status==='ready')await dropParts(db,current)
  }
  return {pending,nextCursor:rows.length===5?rows[rows.length-1]._id:null}
}
async function cleanup(context){
  const {db,userId,data}=context;object(data,['tripId','cursor'])
  const tripId=id(data.tripId),cursor=data.cursor?id(data.cursor):''
  const trip=await db.transaction(tx=>access(tx,userId,tripId,true,true))
  if(trip.deletedAt!==null)return cleanupJob(context,tripId)
  return cleanupTrip(context,tripId,cursor,trip.deletedAt!==null)
}
async function cleanupJob(context,tripId){
  const {db,now}=context,job=await db.get('photo_cleanup_jobs',tripId)
  const trip=await db.get('trips',tripId)
  if(!job&&trip?.clearTombstone)return {pending:false,nextCursor:null}
  if(job&&trip&&trip.deletedAt!==null&&await require('./trip-cleanup').cleanupChildren(context,tripId))
    return {pending:false,nextCursor:null,more:true}
  const result=await cleanupTrip(context,tripId,job?.cursor||'',!trip||trip.deletedAt!==null)
  if(job)await db.transaction(async tx=>{
    const current=await tx.get('photo_cleanup_jobs',tripId)
    if(!current||current.cursor!==job.cursor||(current.version||0)!==(job.version||0))return
    const parent=await tx.get('trips',tripId)
    // An old single-photo cleanup must not retire a newer whole-trip job.
    if(parent?.deletedAt!==trip?.deletedAt)return
    if(!result.pending&&!result.nextCursor){
      if(parent&&parent.deletedAt!==null)await tx.set('trips',tripId,{ownerId:parent.ownerId,ownerEpoch:parent.ownerEpoch||0,
        version:parent.version,deletedAt:parent.deletedAt,updatedAt:parent.updatedAt,clearTombstone:true,...(parent.lastMutation?{lastMutation:parent.lastMutation}:{})})
      await tx.remove('photo_cleanup_jobs',tripId)
    }
    else await tx.set('photo_cleanup_jobs',tripId,{...current,cursor:result.pending?job.cursor:result.nextCursor,version:(current.version||0)+1,updatedAt:now()})
  })
  return result
}
async function sweep(context){
  const {db,userId,data}=context;object(data,[])
  const jobs=await db.list('photo_cleanup_jobs',{where:{userId},orderBy:[['updatedAt','asc'],['_id','asc']],after:null,limit:1})
  if(!jobs.length)return {pending:false}
  await db.transaction(tx=>access(tx,userId,jobs[0].tripId,true,true))
  const result=await cleanupJob(context,jobs[0].tripId)
  const remaining=await db.list('photo_cleanup_jobs',{where:{userId},orderBy:[['_id','asc']],after:null,limit:1})
  return {pending:!!remaining.length,waiting:result.pending}
}
module.exports={actions:{'photo.prepare':prepare,'photo.chunk':chunk,'photo.complete':complete,'photo.list':list,'photo.delete':remove,'photo.cleanup':cleanup,'photo.sweep':sweep},cleanupTrip,cleanupJob,
  expirePending:({db,now},row)=>markDeleted(db,row,now,'expired')}
