const {randomUUID}=require('node:crypto')
const {accessDatabase}=require('./shared/access-database')
const {resumeClear}=require('./modules/clear-data')
const {expirePending,cleanupJob}=require('./modules/photos')
const STATE='cleanup-v1',LEASE=120000

function createMaintenance({db,storage,now=Date.now,log=()=>{}}){
  return async function run(event,context={},env={}){
    if(env.CLEANUP_ENABLED!=='true')return {ok:false,error:{code:'MAINTENANCE_DISABLED'}}
    // Event fields alone are forgeable. TRIGGER_SRC comes from the runtime,
    // never event.data; ordinary mini-program and HTTP sources stay denied.
    if(env.TRIGGER_SRC!=='timer'||context.OPENID||(context.SOURCE&&context.SOURCE!=='timer')||
      !event||event.Type!=='Timer'||event.TriggerName!=='cleanupExpired'||!Number.isFinite(Date.parse(event.Time))||
      Object.keys(event).some(k=>!['Type','TriggerName','Time','Message'].includes(k)))
      return {ok:false,error:{code:'UNAUTHENTICATED'}}
    const started=now(),token=randomUUID()
    const state=await db.transaction(async tx=>{
      const old=await tx.get('maintenance_state',STATE)||{}
      if(old.leaseUntil>now())return null
      const next={...old,token,leaseUntil:now()+LEASE}
      await tx.set('maintenance_state',STATE,next);return next
    })
    if(!state)return {ok:true,busy:true}
    const counts={remindersRemoved:0,uploadsQueued:0,accountsAdvanced:0,tripsAdvanced:0,failures:[]}
    async function attempt(stage,work){
      if(now()-started>=40000)return
      try{await work()}catch(_){counts.failures.push(stage);log('cleanup failed',{stage})}
    }
    async function nextJob(collection,where,cursor){
      const query={where,orderBy:[['_id','asc']],after:cursor?{_id:cursor}:null,limit:1}
      let rows=await db.list(collection,query)
      if(!rows.length&&cursor)rows=await db.list(collection,{...query,after:null})
      return rows[0]
    }
    try{
      await attempt('reminders',async()=>{
        const rows=await db.list('reminders',{where:{},atMost:{expiresAt:new Date(now())},orderBy:[['_id','asc']],after:null,limit:20})
        counts.remindersRemoved=await db.transaction(async tx=>{
          let count=0
          for(const row of rows){
            const current=await tx.get('reminders',row._id)
            if(current&&new Date(current.expiresAt).getTime()<=now()){await tx.remove('reminders',row._id);count++}
          }
          return count
        })
      })
      await attempt('uploads',async()=>{
        const rows=await db.list('photos',{where:{status:'pending'},atMost:{expiresAt:now()},orderBy:[['_id','asc']],after:null,limit:20})
        for(const row of rows){if(now()-started>=40000)break;if(await expirePending({db,now},row))counts.uploadsQueued++}
      })
      await attempt('accounts',async()=>{
        const job=await nextJob('cleanup_jobs',{done:false},state.accountCursor)
        if(!job)return
        state.accountCursor=job._id
        const user=await db.get('users',job.userId)
        if(user?.clearing!==job._id||user.epoch!==job.epoch)return
        await resumeClear({db,userId:job.userId,now,storage},job);counts.accountsAdvanced++
      })
      await attempt('trips',async()=>{
        const job=await nextJob('photo_cleanup_jobs',{},state.tripCursor)
        if(!job)return
        state.tripCursor=job._id
        const user=await db.get('users',job.userId)
        if(user?.clearing)return // Account clear owns this trip until its lock is released.
        const scoped=accessDatabase(db,job.userId,false,user?.epoch||0)
        const trip=await scoped.get('trips',job.tripId)
        if(!trip||trip.ownerId!==job.userId)throw new Error('invalid cleanup owner')
        const result=await cleanupJob({db:scoped,userId:job.userId,now,storage},job.tripId)
        if(result.pending)throw new Error('cleanup waiting')
        counts.tripsAdvanced++
      })
      return {ok:true,...counts}
    }finally{
      await db.transaction(async tx=>{
        const current=await tx.get('maintenance_state',STATE)
        if(current?.token===token)await tx.set('maintenance_state',STATE,{...state,leaseUntil:0,finishedAt:now()})
      })
    }
  }
}
module.exports={createMaintenance}
