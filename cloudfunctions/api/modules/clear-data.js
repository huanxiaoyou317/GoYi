const hash=require('../shared/hash')
const {object,fail}=require('../shared/validation')
const {cleanupTrip}=require('./photos')
const CHILDREN=['memberships','trip_invites','bills','packing_items','photo_cleanup_jobs','trip_versions']
const page=(db,collection,where,cursor='')=>db.list(collection,{where,orderBy:[['_id','asc']],after:cursor?{_id:cursor}:null,limit:20})

async function clear({db,userId,requestId,now,data,epoch,storage}){
  object(data,[])
  const id=hash('clear\0'+userId+'\0'+requestId)
  const job=await db.transaction(async tx=>{
    const previous=await tx.get('cleanup_jobs',id)
    if(previous)return previous.alias?tx.get('cleanup_jobs',previous.alias):previous
    const user=await tx.get('users',userId)||{}
    if(user.clearing){
      await tx.set('cleanup_jobs',id,{userId,alias:user.clearing})
      return tx.get('cleanup_jobs',user.clearing)
    }
    if((user.epoch||0)!==epoch)fail('DATA_CLEARED')
    const next={_id:id,userId,epoch:epoch+1,stage:'owned',cursor:'',tripId:'',child:0,version:1,done:false,createdAt:now()}
    await tx.set('cleanup_jobs',id,next)
    await tx.set('users',userId,{...user,epoch:next.epoch,displayName:'旅行者',clearing:id,updatedAt:now()})
    return next
  })
  return resumeClear({db,userId,now,storage},job)
}
async function resumeClear({db,userId,now,storage},job){
  if(job.done)return {cleared:true,pending:false,epoch:job.epoch}

  // One bounded page per call. The durable cursor and version also tolerate
  // two devices resuming the same job or losing a response after commit.
  let rows=[]
  if(job.stage==='owned' && !job.tripId)rows=await page(db,'trips',{ownerId:userId},job.cursor)
  if(job.stage==='owned' && job.tripId && job.child<CHILDREN.length)rows=await page(db,CHILDREN[job.child],{tripId:job.tripId})
  if(job.stage==='memberships')rows=await page(db,'memberships',{userId},job.cursor)
  if(job.stage==='reminders')rows=await page(db,'reminders',{userId},job.cursor)
  let photos
  if(job.stage==='owned'&&job.tripId&&job.child===CHILDREN.length){
    photos=await cleanupTrip({db,now,storage},job.tripId,job.photoCursor||'',true)
    if(photos.pending)fail('PHOTO_CLEANUP_PENDING')
  }
  return db.transaction(async tx=>{
    const current=await tx.get('cleanup_jobs',job._id)
    if(current.done)return {cleared:true,pending:false,epoch:current.epoch}
    if(current.version!==job.version)return {cleared:true,pending:true,epoch:current.epoch}
    const next={...current,version:current.version+1}
    if(job.stage==='owned'){
      if(!job.tripId){
        const row=rows.find(t=>!t.clearTombstone)
        if(row){next.tripId=row._id;next.cursor=row._id;next.child=0;next.photoCursor=''}
        else if(rows.length){next.cursor=rows[rows.length-1]._id}
        else {next.stage='reminders';next.cursor=''}
      }else if(job.child<CHILDREN.length){
        for(const row of rows)await tx.remove(CHILDREN[job.child],row._id)
        if(rows.length<20)next.child++
      }else if(photos.nextCursor){next.photoCursor=photos.nextCursor
      }else{
        const trip=await tx.get('trips',job.tripId)
        // A minimal tombstone prevents a delayed old create request resurrecting it.
        if(trip)await tx.set('trips',trip._id,{ownerId:userId,version:trip.version+1,deletedAt:now(),updatedAt:now(),clearTombstone:true})
        next.tripId='';next.child=0
      }
    }else if(job.stage==='reminders'){
      for(const row of rows)await tx.set('reminders',row._id,{userId,version:row.version+1,deletedAt:now(),clearTombstone:true,expiresAt:row.expiresAt})
      if(rows.length)next.cursor=rows[rows.length-1]._id
      if(rows.length<20){next.stage='chat';next.cursor=''}
    }else if(job.stage==='chat'){
      const chat=await tx.get('chat_sessions',userId)
      await tx.set('chat_sessions',userId,{version:(chat?.version||0)+1,messages:[],pending:null,attempt:0})
      next.stage='memberships';next.cursor=''
    }else{
      for(const row of rows){
        const member=await tx.get('memberships',row._id)
        if(!member)continue
        if(member.active){
          const trip=await tx.get('trips',member.tripId)
          if(trip && trip.deletedAt===null)await tx.set('trips',trip._id,{...trip,memberCount:Math.max(0,(trip.memberCount||0)-1)})
        }
        // Retain only the version boundary, so an old removal cannot hit a later rejoin.
        await tx.set('memberships',row._id,{userId,tripId:member.tripId,active:false,version:(member.version||1)+1})
      }
      if(rows.length)next.cursor=rows[rows.length-1]._id
      if(rows.length<20){
        next.done=true;next.finishedAt=now()
        const user=await tx.get('users',userId)
        const visionQuota=user?.visionQuota
        await tx.set('users',userId,{displayName:'旅行者',createdAt:now(),epoch:job.epoch,clearing:null,...(user?.aiQuota?{aiQuota:user.aiQuota}:{}),...(user?.mapQuota?{mapQuota:user.mapQuota}:{}),
          ...(visionQuota?{visionQuota:{day:visionQuota.day,daily:visionQuota.daily}}:{})})
      }
    }
    await tx.set('cleanup_jobs',job._id,next)
    return {cleared:true,pending:!next.done,epoch:next.epoch}
  })
}
module.exports={actions:{'user.clear':clear},resumeClear}
