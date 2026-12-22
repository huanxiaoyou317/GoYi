const hash=require('../shared/hash')
const {fail,object,text,integer}=require('../shared/validation')
const {requireReadable,requireOwner}=require('../shared/permissions')
const WEEK=7*86400000
function id(value){const v=text(value,64,64);if(!/^[a-f0-9]{64}$/.test(v))fail('INVALID_INPUT');return v}
const activeSlots=(user,stamp)=>Object.fromEntries(Object.entries(user.reminderSlots||{}).filter(([,slot])=>slot.scheduledAt>stamp))
const view=(row,stamp)=>({id:row._id,tripId:row.tripId,note:row.note,scheduledAt:row.scheduledAt,enabled:row.enabled,
  version:row.version,status:row.scheduledAt<=stamp?'expired':row.enabled?'memo':'disabled',notificationAvailable:false})
async function parent(tx,userId,tripId){
  if(!tripId)return
  const trip=await tx.get('trips',tripId)
  requireReadable(userId,trip,null);requireOwner(userId,trip)
}
async function create({db,userId,requestId,now,data}){
  object(data,['tripId','scheduledAt','note'])
  const tripId=data.tripId===undefined||data.tripId===''?'':id(data.tripId),note=text(data.note,30)
  const scheduledAt=integer(data.scheduledAt,0,Date.UTC(2100,0,1)-1)
  const recordId=hash('reminder\0'+userId+'\0'+requestId),fingerprint=hash(JSON.stringify({tripId,note,scheduledAt}))
  return db.transaction(async tx=>{
    await parent(tx,userId,tripId)
    const old=await tx.get('reminders',recordId),stamp=now()
    if(old){
      if(old.deletedAt!==null)fail('NOT_FOUND')
      if(old.createFingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT')
      return view(old,stamp)
    }
    if(scheduledAt<=stamp)fail('INVALID_INPUT')
    const user=await tx.get('users',userId)||{displayName:'旅行者',createdAt:stamp},slots=activeSlots(user,stamp)
    if(Object.keys(slots).length>=20)fail('QUOTA_EXCEEDED')
    const row={_id:recordId,userId,tripId,note,scheduledAt,enabled:true,version:1,deletedAt:null,
      createdAt:stamp,createFingerprint:fingerprint,expiresAt:new Date(scheduledAt+WEEK)}
    slots[recordId]={scheduledAt,tripId}
    await tx.set('users',userId,{...user,reminderSlots:slots})
    await tx.set('reminders',recordId,row)
    return view(row,stamp)
  })
}
async function list({db,userId,now,data}){
  object(data,['cursor','limit'])
  const cursor=data.cursor?id(data.cursor):'',limit=data.limit===undefined?20:integer(data.limit,1,20)
  const rows=await db.list('reminders',{where:{userId},orderBy:[['_id','asc']],after:cursor?{_id:cursor}:null,limit:limit+1})
  const page=rows.slice(0,limit),stamp=now()
  const items=await db.transaction(async tx=>{
    const parents=new Map(),items=[]
    for(const snapshot of page){
      const row=await tx.get('reminders',snapshot._id)
      if(!row||row.userId!==userId)continue
      // Reading the page also clears expired content. A scheduler is still needed
      // to clean accounts which never return; do not claim background deletion.
      if(new Date(row.expiresAt).getTime()<=stamp){await tx.remove('reminders',row._id);continue}
      if(row.deletedAt!==null)continue
      if(row.tripId){
        if(!parents.has(row.tripId))parents.set(row.tripId,await tx.get('trips',row.tripId))
        const trip=parents.get(row.tripId)
        if(!trip||trip.deletedAt!==null||trip.ownerId!==userId){
          await tx.set('reminders',row._id,{userId,version:row.version+1,deletedAt:stamp,expiresAt:row.expiresAt})
          continue
        }
      }
      items.push(view(row,stamp))
    }
    return items
  })
  return {items,nextCursor:rows.length>limit?page[page.length-1]._id:null,notificationAvailable:false}
}
function mutate(op){return async({db,userId,requestId,now,data})=>{
  object(data,op==='delete'?['id','expectedVersion']:['id','expectedVersion','enabled'])
  const recordId=id(data.id),version=integer(data.expectedVersion,1,Number.MAX_SAFE_INTEGER)
  if(op!=='delete' && typeof data.enabled!=='boolean')fail('INVALID_INPUT')
  const fingerprint=hash(JSON.stringify({op,data}))
  return db.transaction(async tx=>{
    const old=await tx.get('reminders',recordId)
    if(!old || old.userId!==userId)fail('NOT_FOUND')
    if(old.lastMutation?.requestId===requestId){
      if(old.lastMutation.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT')
      if(op==='delete')return {id:recordId,deleted:true}
      if(old.deletedAt!==null)fail('NOT_FOUND')
      await parent(tx,userId,old.tripId)
      return view(old,now())
    }
    if(old.deletedAt!==null)fail('NOT_FOUND')
    if(old.version!==version)fail('CONFLICT')
    if(op!=='delete'){
      await parent(tx,userId,old.tripId)
      if(old.scheduledAt<=now())fail('REMINDER_EXPIRED')
    }
    const next={...old,version:old.version+1,lastMutation:{requestId,fingerprint}}
    if(op==='delete'){
      next.deletedAt=now();next.note='';next.tripId='';next.enabled=false
      const user=await tx.get('users',userId)||{},slots=activeSlots(user,now())
      delete slots[recordId]
      await tx.set('users',userId,{...user,reminderSlots:slots})
    }else next.enabled=data.enabled
    await tx.set('reminders',recordId,next)
    return op==='delete'?{id:recordId,deleted:true}:view(next,now())
  })
}}
// No subscription template is configured. These are cloud memos, never claimed as delivered notifications.
module.exports={'reminder.create':create,'reminder.list':list,'reminder.update':mutate('update'),'reminder.delete':mutate('delete')}
