function pointOf(row){
 if(!row.candidate?.location)throw new Error('请先确认'+row.label+'的地图地点')
 return {id:row.id,location:row.candidate.location,locationSource:row.locationSource==='confirmed-coordinate'?'confirmed-coordinate':'confirmed-poi'}
}
function input(rows,mode,endType){
 if(!['last-stop','return','destination'].includes(endType))throw new Error('请选择终点')
 const origin=pointOf(rows[0])
 const stops=rows.slice(1).filter(row=>row.id!=='destination').map(row=>{
  const fixed=row.kind==='restaurant'||row.kind==='hotel'
  const stop={...pointOf(row),period:row.period,movable:fixed?false:Boolean(row.movable)}
  if(row.kind)stop.kind=row.kind
  return stop
 })
 return {mode,origin,stops,end:endType==='destination'?{type:endType,point:pointOf(rows.find(row=>row.id==='destination'))}:{type:endType}}
}
function reorder(draft,dayIndex,rows,order){
 const day=draft.days[dayIndex]
 const stops=rows.filter(row=>row.id.startsWith('stop-'))
 const byId=new Map(stops.map((row,i)=>[row.id,day.items[i]]))
 if(order.length!==day.items.length||new Set(order).size!==order.length||order.some(id=>!byId.get(id)))throw new Error('推荐顺序已失效')
 return {...draft,days:draft.days.map((item,i)=>i===dayIndex?{...day,items:order.map(id=>byId.get(id))}:item)}
}
function decode(line){
 const points=[]
 let lat=line[0]*1e6,lng=line[1]*1e6
 for(let i=0;i<line.length;i+=2){
  if(i){lat+=line[i];lng+=line[i+1]}
  points.push({latitude:Math.round(lat)/1e6,longitude:Math.round(lng)/1e6})
 }
 return points
}
function result(route,rows){
 const labels=new Map(rows.map(row=>[row.id,row.label]))
 const placeLabels=new Map(rows.map(row=>[row.id,row.candidate?.name||row.label]))
 const minutes=seconds=>Math.round(seconds/60)
 const km=meters=>(meters/1000).toFixed(2)
 const totalPoints=route.legs.reduce((sum,leg)=>sum+leg.polyline.length/2,0)
 const stride=Math.max(1,Math.ceil(totalPoints/4000))
 const lines=route.legs.map(l=>{
  const points=decode(l.polyline)
  return {points:points.filter((_,i)=>i%stride===0||i===points.length-1),color:'#2864AE',width:5}
 })
 const mapPoints=lines.flatMap(l=>l.points)
 // Limit viewport fitting data sent to the native map.
 const step=Math.max(1,Math.ceil(mapPoints.length/250))
 const includePoints=mapPoints.filter((_,i)=>i%step===0||i===mapPoints.length-1)
 return {
  mode:route.mode,changed:route.changed,recommendedOrder:route.recommendedOrder,
  originalLabel:route.originalOrder.map(id=>labels.get(id)).join(' → '),
  orderLabel:route.recommendedOrder.map(id=>labels.get(id)).join(' → '),
  minutes:minutes(route.durationSeconds),km:km(route.distanceMeters),lines,includePoints,
  center:mapPoints[0],
  legs:route.legs.map((l,i)=>({id:i,toId:l.toId,label:placeLabels.get(l.fromId)+' → '+placeLabels.get(l.toId),km:km(l.distanceMeters),minutes:minutes(l.durationSeconds),...(l.sameLocation?{sameLocation:true}:{})}))
 }
}
module.exports={routePreview:{input,reorder,result,decode}}
