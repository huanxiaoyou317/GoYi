const {performance}=require('node:perf_hooks')
const TTL=300000
const source={provider:'腾讯位置服务',kind:'external_realtime'}

function resultEnvelope(now,status,reason,rateLimitSource){
 const queriedAt=now()
 return {status,...(reason?{reason}:{}),...(rateLimitSource?{rateLimitSource}:{}),source:reason?null:{...source},
  queriedAt,expiresAt:reason?queriedAt:queriedAt+TTL}
}

function quotaWindow(now,old={}){
 const timestamp=now()
 const minute=Math.floor(timestamp/60000),day=Math.floor((timestamp+8*3600000)/86400000)
 const minutes=old.minute===minute?old.minutes:0,daily=old.day===day?old.daily:0
 return {minute,day,minutes,daily}
}

function quotaError(quota,count){
 if(quota.daily+count>100)return 'quota-daily'
 if(quota.minutes+count>10)return 'quota-minute'
 return null
}

async function checkQuota({db,userId,now},count){
 const user=await db.get('users',userId)
 const quota=quotaWindow(now,user?.mapQuota)
 return quotaError(quota,count)
}

async function query(context,action,args,deadline){
 const {maps,db,userId,now}=context
 const unavailable=(reason,rateLimitSource)=>resultEnvelope(now,'unverified',reason,rateLimitSource)
 if(!maps)return unavailable('MAP_NOT_CONFIGURED')
 if(deadline!==undefined&&performance.now()>=deadline)return unavailable('MAP_TIMEOUT')
 const limit=await db.transaction(async tx=>{
  const user=await tx.get('users',userId)||{displayName:'旅行者',createdAt:now()}
  const quota=quotaWindow(now,user.mapQuota)
  if(deadline!==undefined&&performance.now()>=deadline)return 'timeout'
  const exceeded=quotaError(quota,1)
  if(exceeded)return exceeded
  // Only counters are stored: never coordinates, keywords or provider response data.
  await tx.set('users',userId,{...user,mapQuota:{...quota,minutes:quota.minutes+1,daily:quota.daily+1}})
  return null
 })
 const remaining=deadline===undefined?undefined:Math.floor(deadline-performance.now())
 if(remaining!==undefined&&remaining<1)return unavailable('MAP_TIMEOUT')
 if(limit==='timeout')return unavailable('MAP_TIMEOUT')
 if(limit)return unavailable('MAP_RATE_LIMITED',limit)
 try{
  const result=await maps(action,args,remaining)
  if(deadline!==undefined&&performance.now()>=deadline)return unavailable('MAP_TIMEOUT')
  return {...result,...resultEnvelope(now,action.startsWith('route.')?'estimated':'candidate')}
 }catch(error){
  const code=error?.safeCode
  const rateLimitSource=code==='MAP_RATE_LIMITED'?(error?.providerStatus===121?'provider-daily':'provider-qps'):undefined
  return unavailable(['MAP_TIMEOUT','MAP_RATE_LIMITED','MAP_NOT_AUTHORIZED'].includes(code)?code:'MAP_UNAVAILABLE',rateLimitSource)
 }
}
module.exports={query,checkQuota,resultEnvelope}
