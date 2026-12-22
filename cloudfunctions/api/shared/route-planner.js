const {fail,object,text}=require('./validation')
const {coordinate,MAX_ROUTE_STOPS}=require('./maps-input')
const PERIODS=['上午','下午','晚上','未定']

function readPoint(value, stop, findKnowledgePoint){
 const locationKeys=['id','location','locationSource','knowledgeId']
 object(value,stop?[...locationKeys,'period','movable','kind']:locationKeys)
 const id=text(value.id,80)
 let location=null, locationSource=null
 if(value.knowledgeId!==undefined){
  if(value.location!==undefined||value.locationSource!==undefined)fail('INVALID_INPUT')
  const item=findKnowledgePoint(text(value.knowledgeId,80))
  if(item?.location&&item.fieldSources?.location){
   location=coordinate(item.location)
   locationSource='knowledge'
  }
 }else{
  if(value.locationSource!==undefined&&!['confirmed-coordinate','confirmed-poi'].includes(value.locationSource))fail('INVALID_INPUT')
  if(value.location!=null){
   if(value.locationSource===undefined)fail('INVALID_INPUT')
   location=coordinate(value.location)
   locationSource=value.locationSource
  }
 }
 const point={id,location,locationSource,entranceVerified:false}
 if(!stop)return point
 const {period='未定',movable=false}=value
 const noonMeal=value.kind==='restaurant'&&period==='中午'
 if((!PERIODS.includes(period)&&!noonMeal)||typeof movable!=='boolean')fail('INVALID_INPUT')
 if(value.kind!==undefined&&!['spot','restaurant','hotel','custom'].includes(value.kind))fail('INVALID_INPUT')
 return {...point,period,movable:['restaurant','hotel'].includes(value.kind)?false:movable,...(value.kind?{kind:value.kind}:{})}
}

function readPlan(data,findKnowledgePoint){
 object(data,['mode','origin','stops','end','precedence'])
 const {mode='fixed',precedence=[]}=data
 if(!['fixed','optimize'].includes(mode)||!Array.isArray(data.stops)||
    data.stops.length<1||data.stops.length>MAX_ROUTE_STOPS||
    !Array.isArray(precedence)||precedence.length>MAX_ROUTE_STOPS*(MAX_ROUTE_STOPS-1))fail('INVALID_INPUT')
 const origin=readPoint(data.origin,false,findKnowledgePoint)
 const stops=data.stops.map(point=>readPoint(point,true,findKnowledgePoint))
 object(data.end,['type','point'])
 const {type}=data.end
 if(!['last-stop','return','destination'].includes(type)||
    (type==='destination')!==(data.end.point!==undefined))fail('INVALID_INPUT')
 const destination=type==='destination'?readPoint(data.end.point,false,findKnowledgePoint):null
 const points=[origin,...stops,...(destination?[destination]:[])]
 if(new Set(points.map(point=>point.id)).size!==points.length)fail('INVALID_INPUT')

 const stopIndex=new Map(stops.map(({id},i)=>[id,i+1]))
 const before=precedence.map(pair=>{
  if(!Array.isArray(pair)||pair.length!==2||pair[0]===pair[1]||
     !stopIndex.has(pair[0])||!stopIndex.has(pair[1]))fail('INVALID_INPUT')
  return pair.map(id=>stopIndex.get(id))
 })
 return {mode,points,stops,endType:type,before,
  endIndex:type==='return'?0:destination?points.length-1:null}
}

function legalOrders({mode,stops,endType,before}){
 const blocks=[]
 for(const [i,stop] of stops.entries()){
  const canMove=mode==='optimize'&&stop.movable&&!(endType==='last-stop'&&i===stops.length-1)
  const previous=blocks.at(-1)
  if(canMove&&previous?.canMove&&stop.period===previous.period){
   previous.indices.push(i+1)
  }else{
   blocks.push({canMove,period:stop.period,indices:[i+1]})
  }
 }
 const slots=blocks.flatMap(block=>block.indices.map(()=>block.indices))
 const orders=[]
 const order=[]
 const used=new Set()
 function enumerate(){
  if(order.length===stops.length){
   orders.push([...order])
   return
  }
  for(const index of slots[order.length]){
   if(used.has(index)||before.some(([first,second])=>second===index&&!used.has(first)))continue
   order.push(index)
   used.add(index)
   enumerate()
   order.pop()
   used.delete(index)
  }
 }
 enumerate()
 return orders
}

function pathFor(order,endIndex){
 return [0,...order,...(endIndex===null?[]:[endIndex])]
}

function selectOrder(orders,original,endIndex,seconds){
 const cost=order=>{
  const path=pathFor(order,endIndex)
  let total=0
  for(let i=1;i<path.length;i++){
   const duration=seconds[path[i-1]][path[i]]
   if(duration===null)return null
   total+=duration
  }
  return total
 }
 const originalDurationSeconds=cost(original)
 let chosen=null,recommendedDurationSeconds=null
 // The enumeration visits the original order first if it is legal.
 for(const order of orders){
  const duration=cost(order)
  if(duration!==null&&(recommendedDurationSeconds===null||duration<recommendedDurationSeconds)){
   chosen=order
   recommendedDurationSeconds=duration
  }
 }
 return {chosen,selection:{originalDurationSeconds,recommendedDurationSeconds}}
}

module.exports={readPlan,legalOrders,pathFor,selectOrder}
