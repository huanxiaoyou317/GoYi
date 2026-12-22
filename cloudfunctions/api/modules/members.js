const crypto=require('node:crypto')
const hash=require('../shared/hash')
const {fail,object,text,integer}=require('../shared/validation')
const {requireReadable,requireOwner,membershipId}=require('../shared/permissions')
function id(v){const s=text(v,64,64);if(!/^[a-f0-9]{64}$/.test(s))fail('INVALID_INPUT');return s}
async function read(tx,userId,tripId,owner=false){
  const trip=await tx.get('trips',tripId)
  const member=trip && trip.ownerId!==userId ? await tx.get('memberships',membershipId(tripId,userId)):null
  requireReadable(userId,trip,member);if(owner)requireOwner(userId,trip)
  return trip
}
async function create({db,userId,now,requestId,data}){
  object(data,['tripId']);const tripId=id(data.tripId)
  return db.transaction(async tx=>{
    const trip=await read(tx,userId,tripId,true)
    const user=await tx.get('users',userId)||{displayName:'旅行者',createdAt:now()}
    // Private per-user server key makes retries recover the same token; invitations store only its hash.
    const key=user.inviteKey || crypto.randomBytes(32).toString('hex')
    const token=crypto.createHmac('sha256',key).update(tripId+'\0'+requestId).digest('hex'),inviteId=hash(token)
    const old=await tx.get('trip_invites',inviteId)
    if(old){if(!old.active||old.expiresAt<=now())fail('INVITE_INVALID');return {id:inviteId,token,expiresAt:old.expiresAt}}
    if((trip.memberCount||0)>=10)fail('QUOTA_EXCEEDED')
    if(!user.inviteKey)await tx.set('users',userId,{...user,inviteKey:key})
    const expiresAt=now()+86400000
    await tx.set('trip_invites',inviteId,{tripId,createdBy:userId,tokenHash:inviteId,createdAt:now(),expiresAt,active:true,consumedBy:null,revokedAt:null})
    return {id:inviteId,token,expiresAt}
  })
}
async function inspect(tx,userId,token,now){
  const invite=await tx.get('trip_invites',hash(id(token)))
  if(!invite)fail('INVITE_INVALID')
  const trip=await tx.get('trips',invite.tripId)
  if(!trip||trip.deletedAt!==null)fail('INVITE_INVALID')
  const member=await tx.get('memberships',membershipId(invite.tripId,userId))
  const joined=trip.ownerId===userId || (invite.consumedBy===userId && member && member.active)
  if(!joined && (!invite.active||invite.revokedAt||invite.expiresAt<=now()))fail('INVITE_INVALID')
  return {invite,trip,member,joined}
}
async function preview({db,userId,now,data}){
  object(data,['token'])
  return db.transaction(async tx=>{
    const {trip,joined}=await inspect(tx,userId,data.token,now)
    return {tripId:trip._id,name:trip.name,city:trip.city,startDate:trip.startDate,endDate:trip.days[trip.days.length-1].date,sharing:trip.sharing,joined}
  })
}
async function accept({db,userId,now,data,epoch}){
  object(data,['token'])
  return db.transaction(async tx=>{
    const {invite,trip,member,joined}=await inspect(tx,userId,data.token,now)
    if(joined)return {tripId:trip._id}
    const existing=member && member.active
    if(!existing && (trip.memberCount||0)>=10)fail('QUOTA_EXCEEDED')
    const mid=membershipId(trip._id,userId)
    if(!existing)await tx.set('memberships',mid,{tripId:trip._id,userId,userEpoch:epoch,active:true,role:'viewer',joinedAt:now(),version:member?(member.version||1)+1:1,lastRequest:null})
    await tx.set('trip_invites',invite._id,{...invite,active:false,consumedBy:userId,consumedAt:now()})
    if(!existing)await tx.set('trips',trip._id,{...trip,memberCount:(trip.memberCount||0)+1})
    return {tripId:trip._id}
  })
}
async function list({db,userId,data}){
  object(data,['tripId']);const tripId=id(data.tripId)
  await db.transaction(tx=>read(tx,userId,tripId))
  const rows=await db.list('memberships',{where:{tripId,active:true},orderBy:[['_id','asc']],after:null,limit:10})
  return db.transaction(async tx=>{
    const trip=await read(tx,userId,tripId)
    const owner=await tx.get('users',trip.ownerId)
    const members=[{userId:trip.ownerId,displayName:owner?owner.displayName:'旅行者',role:'owner',joinedAt:trip.createdAt}]
    for(const row of rows){
      const current=await tx.get('memberships',row._id)
      if(!current || !current.active)continue
      const user=await tx.get('users',current.userId)
      members.push({userId:current.userId,displayName:user?user.displayName:'旅行者',role:'viewer',joinedAt:current.joinedAt,version:current.version||1})
    }
    return {members}
  })
}
async function invites({db,userId,now,data}){
  object(data,['tripId','cursor']);const tripId=id(data.tripId),cursor=data.cursor?id(data.cursor):null
  await db.transaction(tx=>read(tx,userId,tripId,true))
  const rows=await db.list('trip_invites',{where:{tripId,active:true},orderBy:[['_id','asc']],after:cursor?{_id:cursor}:null,limit:21})
  await db.transaction(tx=>read(tx,userId,tripId,true))
  return {items:rows.slice(0,20).filter(x=>x.expiresAt>now()).map(x=>({id:x._id,createdAt:x.createdAt,expiresAt:x.expiresAt})),nextCursor:rows.length>20?rows[19]._id:null}
}
async function revoke({db,userId,now,data}){
  object(data,['id']);const inviteId=id(data.id)
  return db.transaction(async tx=>{
    const invite=await tx.get('trip_invites',inviteId);if(!invite)fail('NOT_FOUND')
    await read(tx,userId,invite.tripId,true)
    if(!invite.revokedAt)await tx.set('trip_invites',inviteId,{...invite,active:false,revokedAt:now()})
    return {revoked:true}
  })
}
function remove(leave){return async({db,userId,requestId,now,data})=>{
  object(data,leave?['tripId','expectedVersion']:['tripId','userId','expectedVersion'])
  const tripId=id(data.tripId),target=leave?userId:id(data.userId),version=integer(data.expectedVersion,1,Number.MAX_SAFE_INTEGER)
  return db.transaction(async tx=>{
    const trip=await tx.get('trips',tripId)
    if(!trip||trip.deletedAt!==null)fail('NOT_FOUND')
    if(target===trip.ownerId)fail('FORBIDDEN')
    if(!leave) {requireReadable(userId,trip,null);requireOwner(userId,trip)}
    const mid=membershipId(tripId,target),member=await tx.get('memberships',mid)
    if(!member)fail('NOT_FOUND')
    if(member.lastRequest===requestId)return {removed:true}
    if((member.version||1)!==version)fail('CONFLICT')
    if(!member.active)fail('NOT_FOUND')
    await tx.set('memberships',mid,{...member,active:false,version:version+1,leftAt:now(),lastRequest:requestId})
    await tx.set('trips',tripId,{...trip,memberCount:Math.max(0,(trip.memberCount||0)-1)})
    return {removed:true}
  })
}}
module.exports={'invite.create':create,'invite.preview':preview,'invite.accept':accept,'invite.list':invites,'invite.revoke':revoke,'member.list':list,'member.remove':remove(false),'member.leave':remove(true)}
