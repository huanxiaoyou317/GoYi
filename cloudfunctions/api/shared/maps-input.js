const {fail,object,text,integer}=require('./validation')
const MAX_ROUTE_STOPS=6
const districts={'江门市':'440700','蓬江区':'440703','江海区':'440704','新会区':'440705','台山市':'440781','开平市':'440783','鹤山市':'440784','恩平市':'440785'}
// Broad domestic bounds for user-confirmed map points; knowledge facts keep their own local bounds.
function coordinate(value){
 object(value,['lat','lng','coordinateSystem'])
 if(value.coordinateSystem!=='GCJ-02'||!Number.isFinite(value.lat)||!Number.isFinite(value.lng)||value.lat<3||value.lat>54||value.lng<73||value.lng>136)fail('INVALID_INPUT')
 return {lat:value.lat,lng:value.lng,coordinateSystem:'GCJ-02'}
}
function input(action,data){
 if(action==='place.search'){
  object(data,['keyword','district','category','limit'])
  const keyword=text(data.keyword,96),district=data.district===undefined?'江门市':text(data.district,20)
  if(Buffer.byteLength(keyword)>96||(district!=='全国'&&!Object.hasOwn(districts,district)))fail('INVALID_INPUT')
  const category=data.category===undefined?'':data.category
  if(!['','food','parking','spot'].includes(category))fail('INVALID_INPUT')
  return {keyword,district,category,limit:data.limit===undefined?10:integer(data.limit,1,10)}
 }
 if(action==='geo.resolve'){
  object(data,['address','location'])
  if((data.address===undefined)===(data.location===undefined))fail('INVALID_INPUT')
  return data.address===undefined?{location:coordinate(data.location)}:{address:text(data.address,200)}
 }
 if(action==='route.matrix'){
  object(data,['points'])
  if(!Array.isArray(data.points)||data.points.length<2||data.points.length>MAX_ROUTE_STOPS+2)fail('INVALID_INPUT')
  return {points:data.points.map(coordinate)}
 }
 if(action==='route.leg'){
  object(data,['from','to'])
  return {from:coordinate(data.from),to:coordinate(data.to),waypoints:[],preference:'least-time'}
 }
 if(action==='route.drive'){
  object(data,['from','to','waypoints','preference'])
  const preference=data.preference===undefined?'least-time':data.preference
  if(!['least-time','least-fee','avoid-highway'].includes(preference))fail('INVALID_INPUT')
  const waypoints=data.waypoints===undefined?[]:data.waypoints
  if(!Array.isArray(waypoints)||waypoints.length>5)fail('INVALID_INPUT')
  return {from:coordinate(data.from),to:coordinate(data.to),waypoints:waypoints.map(coordinate),preference}
 }
 fail('INVALID_INPUT')
}
module.exports={input,coordinate,districts,MAX_ROUTE_STOPS}
