const {performance}=require('node:perf_hooks')
const {readPlan,legalOrders,pathFor,selectOrder}=require('../shared/route-planner')

const TIME_BUDGET_MS=30000
const sameLocation=(a,b)=>a.lat===b.lat&&a.lng===b.lng

async function planRoute(context,{query,checkQuota,findKnowledgePoint,resultEnvelope}){
 const deadline=performance.now()+TIME_BUDGET_MS
 const plan=readPlan(context.data,findKnowledgePoint)
 const {mode,points,stops,endType,endIndex}=plan
 const original=stops.map((_,i)=>i+1)
 const originalOrder=stops.map(stop=>stop.id)
 const orders=legalOrders(plan)
 const missing=points.filter(point=>!point.location).map(point=>point.id)
 const warnings=[
  '车程为查询时估算，未校验营业、游览用时或指定时刻路况。',
  ...(points.some(point=>point.locationSource==='confirmed-poi')?['候选 POI 未核实车辆出入口。']:[])
 ]
 const base={mode,endType,origin:points[0],originalOrder,warnings,missing}
 const failed=(reason,failedLeg,rateLimitSource)=>({...base,...resultEnvelope(context.now,'unverified',reason,rateLimitSource),
  destination:points[endIndex??original.at(-1)],stops,recommendedOrder:null,changed:null,changeReason:null,
  legs:[],distanceMeters:null,durationSeconds:null,selection:null,...(failedLeg?{failedLeg}:{})})
 if(missing.length)return failed('ROUTE_MISSING_COORDINATES')
 if(orders.length===0)return failed('ROUTE_CONSTRAINT_CONFLICT')
 if(!context.maps)return failed('MAP_NOT_CONFIGURED')
 const originalIsLegal=orders[0].every((index,i)=>index===original[i])
 const needsMatrix=orders.length>1
 const requestCount=Number(needsMatrix)+Math.max(...orders.map(order=>{
  const path=pathFor(order,endIndex)
  return path.slice(1).filter((index,i)=>!sameLocation(points[path[i]].location,points[index].location)).length
 }))
 const preflight=await checkQuota(context,requestCount)
 if(preflight)return failed('MAP_RATE_LIMITED',undefined,typeof preflight==='string'?preflight:undefined)

 let chosen=orders[0],selection=null
 const legCache=new Map()
 const edgeKey=(a,b)=>a+'->'+b
 async function loadLeg(fromIdx,toIdx){
  const k=edgeKey(fromIdx,toIdx)
  if(legCache.has(k))return legCache.get(k)
  const from=points[fromIdx],to=points[toIdx]
  if(sameLocation(from.location,to.location)){
   const zero={fromId:from.id,toId:to.id,distanceMeters:0,durationSeconds:0,
    polyline:[from.location.lat,from.location.lng,0,0],sameLocation:true}
   legCache.set(k,zero)
   return zero
  }
  const result=await query(context,'route.leg',{from:from.location,to:to.location},deadline)
  if(result.status==='unverified')return result
  const {distanceMeters,durationSeconds,polyline}=result
  const leg={fromId:from.id,toId:to.id,distanceMeters,durationSeconds,polyline}
  legCache.set(k,leg)
  return leg
 }
 if(needsMatrix){
  const result=await query(context,'route.matrix',{points:points.map(point=>point.location)},deadline)
  if(result.status==='unverified'){
   if(result.reason==='MAP_RATE_LIMITED'&&result.rateLimitSource==='provider-qps'){
    const edges=[]
    const seen=new Set()
    for(const order of orders){
     const path=pathFor(order,endIndex)
     for(let i=1;i<path.length;i++){
      const k=edgeKey(path[i-1],path[i])
      if(!seen.has(k)&&!sameLocation(points[path[i-1]].location,points[path[i]].location)){
       seen.add(k);edges.push([path[i-1],path[i]])
      }
     }
    }
    if(edges.length>8)return failed(result.reason,undefined,result.rateLimitSource)
    const seconds=Array.from({length:points.length},()=>Array(points.length).fill(null))
    for(let i=0;i<points.length;i++)seconds[i][i]=0
    for(const [fromIdx,toIdx] of edges){
     const leg=await loadLeg(fromIdx,toIdx)
     if(leg.status==='unverified'){
      if(leg.reason==='ROUTE_UNREACHABLE'){seconds[fromIdx][toIdx]=null;continue}
      return failed(leg.reason,{fromId:points[fromIdx].id,toId:points[toIdx].id},leg.rateLimitSource)
     }
     seconds[fromIdx][toIdx]=leg.durationSeconds
    }
    const choice=selectOrder(orders,original,endIndex,seconds)
    if(!choice.chosen)return failed('ROUTE_UNREACHABLE')
    chosen=choice.chosen
    selection=choice.selection
   }else{
    return failed(result.reason,undefined,result.rateLimitSource)
   }
  }else{
   const seconds=result.seconds.map((row,i)=>row.map((value,j)=>sameLocation(points[i].location,points[j].location)?0:value))
   const choice=selectOrder(orders,original,endIndex,seconds)
   if(!choice.chosen)return failed('ROUTE_UNREACHABLE')
   chosen=choice.chosen
   selection=choice.selection
  }
 }
 const path=pathFor(chosen,endIndex),legs=[]
 for(let i=1;i<path.length;i++){
  const leg=await loadLeg(path[i-1],path[i])
  if(leg.status==='unverified')return failed(leg.reason,{fromId:points[path[i-1]].id,toId:points[path[i]].id},leg.rateLimitSource)
  legs.push(leg)
 }
 const orderedStops=chosen.map(index=>points[index])
 const changed=chosen.some((index,i)=>index!==original[i])
 let changeReason=null
 if(changed){
  if(!originalIsLegal)changeReason='constraints'
  else if(selection?.originalDurationSeconds===null)changeReason='original-unreachable'
  else changeReason='lower-estimated-driving-time'
 }
 return {...base,...resultEnvelope(context.now,'estimated'),destination:points[path.at(-1)],stops:orderedStops,
  recommendedOrder:orderedStops.map(point=>point.id),changed,changeReason,
  legs,distanceMeters:legs.reduce((sum,leg)=>sum+leg.distanceMeters,0),
  durationSeconds:legs.reduce((sum,leg)=>sum+leg.durationSeconds,0),selection}
}

module.exports={planRoute}
