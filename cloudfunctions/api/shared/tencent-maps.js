const {createHash}=require('node:crypto')
const {performance}=require('node:perf_hooks')
const {setTimeout:delay}=require('node:timers/promises')
const {fail}=require('./validation')
const {input,coordinate,districts}=require('./maps-input')
const coords=p=>Number(p.lat.toFixed(6))+','+Number(p.lng.toFixed(6))
const cents=value=>value==null?null:typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1000000?Math.round(value*100):null
function string(value,max=300){if(typeof value!=='string'||value.length>max||/[\u0000-\u001f]/.test(value))fail('MAP_UNAVAILABLE');return value}
function location(value){return coordinate({...value,coordinateSystem:'GCJ-02'})}
async function read(response,controller,detail){
 detail.stage='http'
 if(Number.isInteger(response.status))detail.httpStatus=response.status
 if(!response.ok)fail('MAP_UNAVAILABLE')
 detail.stage='response'
 let body=''
 if(response.body?.getReader){
  const reader=response.body.getReader(),chunks=[];let size=0
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength
   if(size>262144){controller.abort();fail('MAP_UNAVAILABLE')}chunks.push(Buffer.from(part.value))}
   body=Buffer.concat(chunks).toString('utf8')
  }finally{reader.releaseLock()}
 }else body=await response.text()
 if(Buffer.byteLength(body)>262144)fail('MAP_UNAVAILABLE')
 const data=JSON.parse(body)
 detail.stage='provider'
 if(Number.isInteger(data?.status))detail.providerStatus=data.status
 if(data?.status!==0)fail('MAP_UNAVAILABLE')
 detail.stage='result'
 return data
}
const metric=(value,max)=>Number.isFinite(value)&&value>=0&&value<=max

function drivingSeconds(body,points){
 const rows=body.result?.rows
 if(!Array.isArray(rows)||rows.length!==points.length)fail('MAP_UNAVAILABLE')
 return rows.map((row,i)=>{
  const elements=row?.elements
  if(!Array.isArray(elements)||elements.length!==points.length)fail('MAP_UNAVAILABLE')
  return elements.map((edge,j)=>{
   if(!edge||typeof edge!=='object')fail('MAP_UNAVAILABLE')
   if(edge.status!==undefined&&edge.status!==0)return null
   if(!metric(edge.distance,10000000)||!metric(edge.duration,6000000))fail('MAP_UNAVAILABLE')
   // Tencent's documented success example omits per-pair status.
   if(coords(points[i])!==coords(points[j])&&(edge.duration===0||edge.distance===0))return null
   return edge.duration
  })
 })
}

function validPolyline(line){
 if(!Array.isArray(line)||line.length<4||line.length%2!==0||line.length>40000)return false
 let lat=line[0],lng=line[1]
 for(let i=0;i<line.length;i+=2){
  if(i>0){
   if(!Number.isSafeInteger(line[i])||!Number.isSafeInteger(line[i+1]))return false
   lat+=line[i]/1000000
   lng+=line[i+1]/1000000
  }
  if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return false
 }
 return true
}

function createTencentMaps({key,secret,fetchImpl=globalThis.fetch,timeoutMs=5000,legIntervalMs=0,matrixMaxPairs=0,matrixIntervalMs=0,diagnostic=()=>{}}){
 if(!key||!secret||typeof fetchImpl!=='function')throw new Error('Map configuration incomplete')
 if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000)throw new Error('Map timeout invalid')
 // Pace route-plan legs and matrix batches within this instance. Tencent enforces its account-wide rate.
 let nextLegAt=0,nextMatrixAt=0
 async function waitSlot(kind,intervalMs,deadline){
  if(intervalMs<=0)return
  let clock=performance.now()
  let next=kind==='leg'?nextLegAt:nextMatrixAt
  while(next>clock){
   if(next>=deadline)fail('MAP_TIMEOUT')
   await delay(Math.ceil(next-clock))
   clock=performance.now()
   next=kind==='leg'?nextLegAt:nextMatrixAt
  }
  if(clock>=deadline)fail('MAP_TIMEOUT')
  if(kind==='leg')nextLegAt=clock+intervalMs
  else nextMatrixAt=clock+intervalMs
 }
 async function fetchMatrix(fromPoints,toPoints,deadline){
  const path='/ws/distance/v1/matrix'
  const params={from:fromPoints.map(coords).join(';'),to:toPoints.map(coords).join(';'),mode:'driving'}
  const entries=Object.entries({...params,key}).sort(([a],[b])=>a<b?-1:a>b?1:0)
  const raw=entries.map(([k,v])=>k+'='+v).join('&')
  const sig=createHash('md5').update(path+'?'+raw+secret).digest('hex')
  const url='https://apis.map.qq.com'+path+'?'+new URLSearchParams([...entries,['sig',sig]])
  const controller=new AbortController(),detail={stage:'network'};let timer
  try{
   await waitSlot('matrix',matrixIntervalMs,deadline)
   const timeLeft=Math.floor(deadline-performance.now())
   if(timeLeft<1)fail('MAP_TIMEOUT')
   const work=async()=>{
    const body=await read(await fetchImpl(url,{method:'GET',headers:{'x-legacy-url-decode':'no'},signal:controller.signal,redirect:'error'}),controller,detail)
    const rows=body.result?.rows
    if(!Array.isArray(rows)||rows.length!==fromPoints.length)fail('MAP_UNAVAILABLE')
    return rows.map((row,i)=>{
     const elements=row?.elements
     if(!Array.isArray(elements)||elements.length!==toPoints.length)fail('MAP_UNAVAILABLE')
     return elements.map((edge,j)=>{
      if(!edge||typeof edge!=='object')fail('MAP_UNAVAILABLE')
      if(edge.status!==undefined&&edge.status!==0)return null
      if(!metric(edge.distance,10000000)||!metric(edge.duration,6000000))fail('MAP_UNAVAILABLE')
      if(coords(fromPoints[i])!==coords(toPoints[j])&&(edge.duration===0||edge.distance===0))return null
      return edge.duration
     })
    })
   }
   return await Promise.race([work(),new Promise((_,reject)=>{timer=setTimeout(()=>{
    controller.abort();reject(Object.assign(new Error('MAP_TIMEOUT'),{safeCode:'MAP_TIMEOUT'}))
   },timeLeft)})])
  }catch(error){
   try{diagnostic({...detail,...(error?.safeCode==='MAP_TIMEOUT'?{stage:'timeout'}:{})})}catch(_){}
   if(error?.safeCode==='MAP_TIMEOUT')throw error
   if(detail.httpStatus===429||[120,121].includes(detail.providerStatus)){
    throw Object.assign(new Error('MAP_RATE_LIMITED'),{safeCode:'MAP_RATE_LIMITED',providerStatus:detail.providerStatus})
   }
   if(detail.providerStatus===113)fail('MAP_NOT_AUTHORIZED')
   fail('MAP_UNAVAILABLE')
  }finally{clearTimeout(timer)}
 }
 return async(action,data,remainingMs)=>{
  const overallBudget=action==='route.matrix'&&matrixMaxPairs>0?(remainingMs??timeoutMs):Math.min(timeoutMs,remainingMs??timeoutMs)
  const deadline=performance.now()+overallBudget
  const args=input(action,data)
  if(action==='route.matrix'&&matrixMaxPairs>0&&args.points.length*args.points.length>matrixMaxPairs){
   const n=args.points.length
   const seconds=Array.from({length:n},()=>Array(n).fill(0))
   for(let i=0;i<n;i++){
    const targets=[]
    for(let j=0;j<n;j++)if(j!==i)targets.push(j)
    for(let start=0;start<targets.length;start+=matrixMaxPairs){
     const chunk=targets.slice(start,start+matrixMaxPairs)
     const batchDeadline=Math.min(deadline,performance.now()+timeoutMs)
     const [row]=await fetchMatrix([args.points[i]],chunk.map(j=>args.points[j]),batchDeadline)
     chunk.forEach((j,idx)=>{seconds[i][j]=row[idx]})
    }
   }
   return {seconds}
  }
  let path,params
  if(action==='place.search'){
   // Nationwide suggestions return concrete POIs rather than per-city search counts.
   const nationwide=args.district==='全国'
   path=nationwide?'/ws/place/v1/suggestion':'/ws/place/v1/search'
   params={...(nationwide?{}:{boundary:'region('+districts[args.district]+','+(args.district==='江门市'?0:2)+')'}),keyword:args.keyword,page_index:1,page_size:args.limit}
   if(args.category)params.filter='category='+{food:'美食',parking:'停车场',spot:'旅游景点'}[args.category]
  }else if(action==='geo.resolve'){
   path='/ws/geocoder/v1/'
   params=args.address?{address:args.address}:{location:coords(args.location),get_poi:0}
  }else if(action==='route.matrix'){
   path='/ws/distance/v1/matrix'
   const points=args.points.map(coords).join(';')
   params={from:points,to:points,mode:'driving'}
  }else{
   path='/ws/direction/v1/driving/'
   params={from:coords(args.from),to:coords(args.to),policy:{'least-time':'LEAST_TIME','least-fee':'LEAST_TIME,LEAST_FEE','avoid-highway':'LEAST_TIME,AVOID_HIGHWAY'}[args.preference],no_step:1}
   if(args.waypoints.length)params.waypoints=args.waypoints.map(coords).join(';')
  }
  const entries=Object.entries({...params,key}).sort(([a],[b])=>a<b?-1:a>b?1:0)
  const raw=entries.map(([k,v])=>k+'='+v).join('&')
  const sig=createHash('md5').update(path+'?'+raw+secret).digest('hex')
  const url='https://apis.map.qq.com'+path+'?'+new URLSearchParams([...entries,['sig',sig]])
  const controller=new AbortController(),detail={stage:'network'};let timer
  try{
   if(action==='route.leg'&&legIntervalMs>0){
    await waitSlot('leg',legIntervalMs,deadline)
   }
   const timeLeft=Math.floor(deadline-performance.now())
   if(timeLeft<1)fail('MAP_TIMEOUT')
   const work=async()=>{
    const body=await read(await fetchImpl(url,{method:'GET',headers:{'x-legacy-url-decode':'no'},signal:controller.signal,redirect:'error'}),controller,detail)
    if(action==='place.search'){
     if(!Array.isArray(body.data))fail('MAP_UNAVAILABLE')
     const candidates=args.district==='全国'?body.data.filter(p=>p&&[undefined,0,1,2].includes(p.type)):body.data
     return {items:candidates.slice(0,args.limit).map(p=>({id:string(p.id,100),name:string(p.title),address:string(p.address||''),
      location:location(p.location),category:string(p.category||''),entranceVerified:false}))}
    }
    if(action==='geo.resolve'){
     const p=body.result
     if(!p||typeof p!=='object')fail('MAP_UNAVAILABLE')
     return {address:string(p.address||args.address||''),location:args.location||location(p.location),
      reliability:Number.isInteger(p.reliability)&&p.reliability>=1&&p.reliability<=10?p.reliability:null,
      level:Number.isInteger(p.level)&&p.level>=1&&p.level<=11?p.level:null,entranceVerified:false}
    }
    if(action==='route.matrix')return {seconds:drivingSeconds(body,args.points)}
    const route=body.result?.routes?.[0]
    if(!route||typeof route.distance!=='number'||!Number.isFinite(route.distance)||route.distance<0||route.distance>10000000||
      typeof route.duration!=='number'||!Number.isFinite(route.duration)||route.duration<0||route.duration>100000)fail('MAP_UNAVAILABLE')
    if(action==='route.leg'){
     if(!validPolyline(route.polyline))fail('MAP_UNAVAILABLE')
     return {distanceMeters:route.distance,durationSeconds:Math.round(route.duration*60),polyline:route.polyline}
    }
    return {distanceMeters:route.distance,durationMinutes:route.duration,tollCents:cents(route.toll),taxiFareCents:cents(route.taxi_fare?.fare)}
   }
   return await Promise.race([work(),new Promise((_,reject)=>{timer=setTimeout(()=>{
    controller.abort();reject(Object.assign(new Error('MAP_TIMEOUT'),{safeCode:'MAP_TIMEOUT'}))
   },timeLeft)})])
  }catch(error){
   try{diagnostic({...detail,...(error?.safeCode==='MAP_TIMEOUT'?{stage:'timeout'}:{})})}catch(_){}
   if(error?.safeCode==='MAP_TIMEOUT')throw error
   if(action==='route.leg'||action==='route.matrix'||action==='place.search'){
    if(detail.httpStatus===429||[120,121].includes(detail.providerStatus)){
     throw Object.assign(new Error('MAP_RATE_LIMITED'),{safeCode:'MAP_RATE_LIMITED',providerStatus:detail.providerStatus})
    }
    if(detail.providerStatus===113)fail('MAP_NOT_AUTHORIZED')
   }
   fail('MAP_UNAVAILABLE')
  }
  finally{clearTimeout(timer)}
 }
}
function configuredMaps(env=process.env,fetchImpl=globalThis.fetch){
 if(env.TENCENT_MAP_ENABLED!=='1'||!env.TENCENT_MAP_KEY||!env.TENCENT_MAP_SECRET_KEY)return null
 return createTencentMaps({key:env.TENCENT_MAP_KEY,secret:env.TENCENT_MAP_SECRET_KEY,fetchImpl,legIntervalMs:1000,
  matrixMaxPairs:5,matrixIntervalMs:1000,diagnostic:detail=>console.error('map diagnostic',detail)})
}
module.exports={createTencentMaps,configuredMaps}
