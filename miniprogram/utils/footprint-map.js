const {SPOTS}=require('../data/spot-data')
const {POIS}=require('../data/poi-knowledge')
function valid(location){return location&&location.coordinateSystem==='GCJ-02'&&Number.isFinite(location.lat)&&Number.isFinite(location.lng)&&Math.abs(location.lat)<=90&&Math.abs(location.lng)<=180}
function buildMap(items,knowledge=[],today=new Date(Date.now()+8*3600000).toISOString().slice(0,10)){
 const points=new Map([...SPOTS,...POIS,...knowledge].map(p=>[p.id,p])),markers=[],lines=[],missing=new Set(),missingIds=new Set(),palette=['#688EA9','#91B5A3','#BA9CC3','#D0AC78'];let total=0
 const trips=Array.from(new Map(items.map(t=>[t.id,t])).values()).sort((a,b)=>(a.startDate||'').localeCompare(b.startDate||''))
 for(const [ti,t] of trips.entries()){
  if(!/^20\d{2}-\d{2}-\d{2}$/.test(t.startDate||'')||!Number.isFinite(Date.parse(t.startDate)))continue
  for(const [di,day] of (t.days||[]).entries()){
   const date=new Date(Date.parse(t.startDate+'T00:00:00Z')+di*86400000).toISOString().slice(0,10)
   if(date>today)continue
   let segment=[]
   const flush=()=>{if(segment.length>1)lines.push({points:segment,color:palette[ti%palette.length],width:4,arrowLine:true});segment=[]}
   for(const item of day.items||[]){
    const id=item.spotId||item.poiId,p=points.get(id)
    const own=item.place?.source==='user-confirmed'&&valid(item.place.location)?item.place.location:null
    const known=p&&p.fieldSources?.location&&valid(p.location)?p.location:null
    const loc=own||known
    if(!loc){missing.add(id||item.name||'未定位地点');if(id)missingIds.add(id);flush();continue}
    total++
    if(markers.length>=200){flush();continue}
    const point={latitude:loc.lat,longitude:loc.lng};segment.push(point)
    markers.push({...point,id:markers.length+1,width:26,height:32,callout:{content:(item.name||p?.name||'行程地点')+'\n'+date+' · '+(t.name||'旅行记录'),display:'BYCLICK',padding:8,borderRadius:8,color:'#43576F',fontSize:13}})
   }
   flush()
  }
 }
 return {mapMarkers:markers,mapLines:lines,mapPoints:markers.map(({latitude,longitude})=>({latitude,longitude})),mapCenter:markers[0]||{latitude:22.58,longitude:113.08},mapMissing:missing.size,mapMissingIds:[...missingIds],mapTotal:total,mapLimited:total>200}
}
module.exports={buildMap}
