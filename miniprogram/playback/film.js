const {SPOTS}=require('../data/spot-data')
const {POIS}=require('../data/poi-knowledge')
const {routePreview}=require('../utils/route-preview')

const catalogue=[...SPOTS,...POIS]
const INTRO_MS=600
const HOLD_MS=1800
const MIN_DRIVE_MS=10000
const MAX_DRIVE_MS=26000
const TARGET_PX_PER_SEC=95
const DEFAULT_SCALE=15
const MAX_SILENT_LOOKUPS=4
const RADIANS=Math.PI/180
const AUTH_CODES=new Set(['UNAUTHENTICATED','DATA_CLEARING','DATA_CLEARED','FORBIDDEN'])
const FREE_ACTIVITY_RE=/自由活动|休整|早餐|午餐|晚餐/

// Playback-only GCJ-02 reference coordinates for built-in spots without fieldSources.location.
const PREVIEW_LOCATIONS={
  changdi:{lat:22.5852,lng:113.0858,coordinateSystem:'GCJ-02'},
  qimingli:{lat:22.5812,lng:113.0949,coordinateSystem:'GCJ-02'},
  renminhuitang:{lat:22.5256,lng:113.0368,coordinateSystem:'GCJ-02'},
  xiaoniaotiantang:{lat:22.5028,lng:113.0694,coordinateSystem:'GCJ-02'},
  guifengshan:{lat:22.5656,lng:113.0345,coordinateSystem:'GCJ-02'},
  chencun:{lat:22.4800,lng:113.0470,coordinateSystem:'GCJ-02'},
  zilicun:{lat:22.3760,lng:112.5746,coordinateSystem:'GCJ-02'},
  yamen:{lat:22.1886,lng:113.0739,coordinateSystem:'GCJ-02'},
  gudou:{lat:22.1490,lng:113.0240,coordinateSystem:'GCJ-02'}
}

function validGcj02(loc){
  return Boolean(
    loc&&loc.coordinateSystem==='GCJ-02'&&
    Number.isFinite(loc.lat)&&Number.isFinite(loc.lng)&&
    loc.lat>=20&&loc.lat<=25&&loc.lng>=109&&loc.lng<=117
  )
}

function mapPoint(location){
  return {longitude:location.lng,latitude:location.lat}
}

function haversineMeters(a,b){
  const lat1=a.lat??a.latitude
  const lng1=a.lng??a.longitude
  const lat2=b.lat??b.latitude
  const lng2=b.lng??b.longitude
  const dLat=(lat2-lat1)*RADIANS
  const dLng=(lng2-lng1)*RADIANS
  const x=Math.sin(dLat/2)**2+Math.cos(lat1*RADIANS)*Math.cos(lat2*RADIANS)*Math.sin(dLng/2)**2
  return 6371000*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x))
}

function tripScale(legs){
  const valid=(Array.isArray(legs)?legs:[]).filter(leg=>leg?.road)
  if(!valid.length)return DEFAULT_SCALE
  const avgMeters=valid.reduce((sum,leg)=>sum+(leg.road.distanceMeters||0),0)/valid.length
  return avgMeters>12000?14:15
}

function legDuration(distanceMeters,scale=DEFAULT_SCALE){
  const meters=Math.max(0,distanceMeters||0)
  const metersPerPx=156543.03*Math.cos(22.5*RADIANS)/Math.pow(2,scale)
  const rawMs=(meters/(metersPerPx*TARGET_PX_PER_SEC))*1000
  return Math.round(Math.min(MAX_DRIVE_MS,Math.max(MIN_DRIVE_MS,rawMs)))
}

function findFact(item){
  const key=item?.poiId||item?.spotId||item?.name
  return key?catalogue.find(p=>p.id===key||p.name===key):null
}

function shouldIncludeItem(item){
  if(!item||!item.name||!String(item.name).trim())return false
  if(item.place?.source==='user-confirmed'&&validGcj02(item.place.location))return true
  const fact=findFact(item)
  if(fact?.cat==='food')return false
  if(item.kind==='restaurant'||item.kind==='hotel')return false
  if(!fact&&FREE_ACTIVITY_RE.test(item.name))return false
  return true
}

function stop(item,dayNumber,isOrigin=false){
  const fact=findFact(item)
  const gate=fact?.roadAccess&&catalogue.find(p=>p.id===fact.roadAccess.pointId)
  const point=gate||fact
  let location=null
  if(item.place?.source==='user-confirmed'&&validGcj02(item.place.location)){
    location=item.place.location
  }else if(point?.fieldSources?.location&&validGcj02(point.location)){
    location=point.location
  }else if(point?.id&&PREVIEW_LOCATIONS[point.id]){
    location=PREVIEW_LOCATIONS[point.id]
  }
  return {
    name:String(item.name).trim(),
    roadName:gate?.name||String(item.name).trim(),
    district:item.district||point?.district||'江门市',
    day:dayNumber,
    isOrigin,
    location,
    needsLookup:!location
  }
}

function tripInput(trip,savedRoute){
  const days=Array.isArray(trip?.days)?trip.days:[]
  const conditions=trip?.conditions||trip?.planning||{}
  const nodes=[]
  const firstDay=days[0]
  const candidate=Array.isArray(savedRoute?.rows)?savedRoute.rows.find(row=>row?.id==='origin')?.candidate:null
  const savedOrigin=validGcj02(candidate?.location)
    ?{name:candidate.name||'出发点',place:{source:'user-confirmed',location:candidate.location}}:null
  const originSource=savedOrigin||firstDay?.routeEndpoints?.origin||((conditions.origin||conditions.originLocation)
    ?{name:conditions.origin||'出发点',...(validGcj02(conditions.originLocation)?{place:{source:'user-confirmed',location:conditions.originLocation}}:{})}
    :null)
  if(originSource&&originSource.name&&String(originSource.name).trim()){
    nodes.push(stop(originSource,firstDay?.day||1,true))
  }
  for(let i=0;i<days.length;i++){
    const day=days[i]
    const dayNumber=day?.day||i+1
    const items=Array.isArray(day?.items)?day.items:[]
    for(const item of items){
      if(shouldIncludeItem(item))nodes.push(stop(item,dayNumber,false))
    }
    const dest=day?.routeEndpoints?.destination
    if(dest&&shouldIncludeItem(dest)){
      const destNode=stop(dest,dayNumber,false)
      const last=nodes[nodes.length-1]
      if(!last||last.name!==destNode.name)nodes.push(destNode)
    }
  }
  return {nodes,totalDays:days.length}
}

async function resolveLocations(call,nodes,cache=new Map()){
  let lookupCount=0
  const resolved=[]
  for(const node of nodes){
    if(node.location){
      resolved.push({...node})
      continue
    }
    if(!node.needsLookup)continue
    const key=(node.district||'江门市')+'/'+node.roadName
    let loc
    if(cache.has(key)){
      loc=cache.get(key)
    }else if(lookupCount<MAX_SILENT_LOOKUPS){
      lookupCount++
      try{
        const res=await call('place.search',{keyword:node.roadName,district:node.district||'江门市',limit:1})
        const found=res?.items?.[0]?.location
        loc=validGcj02(found)?found:null
      }catch(e){
        if(AUTH_CODES.has(e?.code))throw e
        loc=null
      }
      cache.set(key,loc)
    }else{
      loc=null
    }
    if(loc)resolved.push({...node,location:loc,needsLookup:false})
  }
  const deduped=[]
  for(const node of resolved){
    const prev=deduped[deduped.length-1]
    if(prev&&haversineMeters(prev.location,node.location)<20){
      if(prev.isOrigin&&!node.isOrigin)deduped[deduped.length-1]=node
      continue
    }
    deduped.push(node)
  }
  let visitNum=0
  return deduped.map(node=>({...node,number:node.isOrigin?0:++visitNum}))
}

// Simplify only the display line. Keep sharp bends by splitting at the
// vertex furthest from each chord; the moving car always uses the full road.
function displayIndices(points,ys,limit){
  if(points.length<=limit)return points.map((_,i)=>i)
  const indices=[0,points.length-1],sections=[]
  function section(a,b){
    const x=points[a].longitude,y=ys[a],dx=points[b].longitude-x,dy=ys[b]-y,norm=dx*dx+dy*dy
    let best=0,split=a
    for(let i=a+1;i<b;i++){
      const px=points[i].longitude-x,py=ys[i]-y
      const t=norm?Math.max(0,Math.min(1,(px*dx+py*dy)/norm)):0
      const error=(px-t*dx)**2+(py-t*dy)**2
      if(error>best){best=error;split=i}
    }
    if(best>1e-11)sections.push({a,b,split,best})
  }
  section(0,points.length-1)
  while(indices.length<limit&&sections.length){
    const next=sections.reduce((max,row,i)=>row.best>sections[max].best?i:max,0)
    const [{a,b,split}]=sections.splice(next,1)
    indices.push(split);section(a,split);section(split,b)
  }
  return indices.sort((a,b)=>a-b)
}

function cleanPath(points){
  if(!Array.isArray(points)||points.length<2)return Array.isArray(points)?points.slice():[]
  const cleaned=[points[0]]
  for(let i=1;i<points.length;i++){
    const prev=cleaned[cleaned.length-1]
    const curr=points[i]
    if(Math.abs(curr.latitude-prev.latitude)<1e-6&&Math.abs(curr.longitude-prev.longitude)<1e-6)continue
    cleaned.push(curr)
  }
  const last=points[points.length-1]
  const tail=cleaned[cleaned.length-1]
  if(tail&&(last.latitude!==tail.latitude||last.longitude!==tail.longitude)){
    if(cleaned.length===1)cleaned.push(last)
    else cleaned[cleaned.length-1]=last
  }
  return cleaned
}

function prepareRoad(points,metrics={},limit=512){
  const cleaned=cleanPath(points)
  if(cleaned.length<2)return null
  const ys=cleaned.map(p=>Math.log(Math.tan(Math.PI/4+p.latitude*RADIANS/2))/RADIANS)
  const lengths=[0]
  for(let i=1;i<cleaned.length;i++){
    lengths.push(lengths[i-1]+Math.hypot(cleaned[i].longitude-cleaned[i-1].longitude,ys[i]-ys[i-1]))
  }
  if(!lengths[lengths.length-1])return null
  let distanceMeters=metrics.distanceMeters
  if(!Number.isFinite(distanceMeters)){
    distanceMeters=0
    for(let i=1;i<cleaned.length;i++)distanceMeters+=haversineMeters(cleaned[i-1],cleaned[i])
  }
  const indices=displayIndices(cleaned,ys,limit)
  return {
    points:cleaned,
    ys,
    lengths,
    indices,
    line:indices.map(i=>cleaned[i]),
    source:metrics.source||'road',
    ...metrics,
    distanceMeters,
    durationMs:legDuration(distanceMeters)
  }
}

function sample(road,progress,linear=false){
  const {points,ys,lengths}=road
  const u=Math.min(1,Math.max(0,progress))
  // Gentle cruise easing avoids a sharp mid-segment speed surge while softening endpoints.
  const eased=linear?u:0.8*u+0.2*u*u*(3-2*u)
  const distance=lengths[lengths.length-1]*eased
  let lo=1,hi=points.length-1
  while(lo<hi){const mid=(lo+hi)>>1;if(lengths[mid]<distance)lo=mid+1;else hi=mid}
  const i=lo,a=points[i-1],b=points[i],dx=b.longitude-a.longitude,dy=ys[i]-ys[i-1]
  const t=(distance-lengths[i-1])/(lengths[i]-lengths[i-1]||1)
  const point={
    longitude:a.longitude+t*dx,
    latitude:(2*Math.atan(Math.exp((ys[i-1]+t*dy)*RADIANS))-Math.PI/2)/RADIANS
  }
  return {
    point,
    rotate:(Math.atan2(dx,dy)/RADIANS+360)%360,
    progressLine:[...road.indices.filter(n=>n<i).map(n=>points[n]),point]
  }
}

async function queryLeg(call,from,to,limit){
  const point=(id,location)=>({id,location,locationSource:'confirmed-coordinate'})
  for(let attempt=0;attempt<2;attempt++){
    const response=await call('route.plan',{
      mode:'fixed',
      origin:point('from',from.location),
      stops:[point('to',to.location)],
      end:{type:'last-stop'}
    })
    if(response?.status==='estimated'&&response.legs?.[0]){
      const leg=response.legs[0]
      if(!Array.isArray(leg.polyline)||leg.polyline.length<4)return null
      const metrics=[]
      if(Number.isFinite(leg.durationSeconds)&&leg.durationSeconds>=0)metrics.push(Math.ceil(leg.durationSeconds/60)+' 分钟')
      if(Number.isFinite(leg.distanceMeters)&&leg.distanceMeters>=0)metrics.push((leg.distanceMeters/1000).toFixed(2)+' 公里')
      return prepareRoad(routePreview.decode(leg.polyline),{
        distanceMeters:leg.distanceMeters,
        driveEstimate:metrics.length?'驾车约 '+metrics.join(' · '):'',
        source:'road'
      },limit)
    }
    if(response?.reason!=='MAP_TIMEOUT')return null
  }
  return null
}

async function loadRoads(call,nodes,cache=new Map()){
  if(!Array.isArray(nodes)||nodes.length<2)return []
  const count=nodes.length-1
  const limit=Math.min(512,Math.max(128,Math.floor(3500/count)))
  const legs=[]

  for(let i=0;i<count;i++){
    const from=nodes[i],to=nodes[i+1]
    const key=JSON.stringify([from.location,to.location])
    const saved=cache.get(key)
    let road=null
    if(saved&&saved.until>Date.now()){
      road=saved.road
    }else{
      try{
        road=await queryLeg(call,from,to,limit)
        if(road)cache.set(key,{road,until:Date.now()+300000})
      }catch(e){
        if(AUTH_CODES.has(e?.code))throw e
        road=null
      }
    }
    legs.push({
      index:i,
      from,
      to,
      road,
      durationMs:road?road.durationMs:0
    })
  }

  const scale=tripScale(legs)
  for(const leg of legs){
    if(leg.road){
      leg.durationMs=legDuration(leg.road.distanceMeters,scale)
      leg.road.durationMs=leg.durationMs
    }
  }

  return legs
}

function withCustomOrigin(nodes,customOrigin){
  const base=(Array.isArray(nodes)?nodes:[]).filter(n=>!n.isOrigin)
  if(!customOrigin||!validGcj02(customOrigin.location)){
    let num=0
    return base.map(n=>({...n,number:++num}))
  }
  const originNode={
    name:String(customOrigin.name||'出发点').trim(),
    roadName:String(customOrigin.name||'出发点').trim(),
    district:customOrigin.district||'江门市',
    day:base[0]?.day||1,
    isOrigin:true,
    location:customOrigin.location,
    needsLookup:false,
    number:0
  }
  const merged=[originNode]
  for(const n of base){
    if(haversineMeters(originNode.location,n.location)<20){
      merged[0]=n
      continue
    }
    merged.push(n)
  }
  let visitNum=0
  return merged.map(n=>({...n,number:n.isOrigin?0:++visitNum}))
}

module.exports={
  tripInput,
  resolveLocations,
  withCustomOrigin,
  loadRoads,
  mapPoint,
  cleanPath,
  prepareRoad,
  sample,
  tripScale,
  legDuration,
  haversineMeters,
  validGcj02,
  INTRO_MS,
  HOLD_MS,
  MIN_DRIVE_MS,
  MAX_DRIVE_MS
}
