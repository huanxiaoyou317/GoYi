const {knowledge}=require('./knowledge-context')
const {endpoint}=require('./drive-audit')
const {measurements,generationPlanner,matchVisit}=require('./multiday-plan')
const {permitsTheme,reader}=require('./travel-skills')
const {note}=require('./agent-feedback')
const {allowsVisit,preferenceScore}=require('./plan-rules')
const get=require('../modules/knowledge')['knowledge.get']
const idOf=item=>item.poiId||item.spotId

// Try the closest set first. A set that fails a day or opening constraint
// must not prevent another combination from being scheduled.
function* selections(points,count,end=points.length){
  if(!count){yield [];return}
  for(let last=count-1;last<end;last++){
    for(const head of selections(points,count-1,last))yield [...head,points[last]]
  }
}

module.exports=async function replanAround(card,decision,context,deadline){
  if(!card)return note('请打开要调整的草稿，并指出一定要保留的景点。')
  if(card.savedTripId||card.draft.target)return note('请在已保存的行程详情中选择调整范围，再确认修改预览。')
  const original=card.draft,c=original.conditions
  if(c?.transport!=='drive')return note('目前可以比较自驾车程。你愿意用自驾方式重新规划吗？')
  const catalog=new Map([...knowledge.spots,...knowledge.pois.filter(p=>p.cat==='spot')].map(p=>[p.id,p]))
  const items=original.days.flatMap(day=>day.items)
  const kept=items.filter(p=>p.name===decision.anchorName)
  if(kept.length!==1)return note('请从当前草稿中指出要保留的具体景点。')
  const anchor=kept[0],oldIds=new Set(items.map(idOf)),needed=items.length-1
  if(!needed)return note('草稿中只有「'+anchor.name+'」。要在它附近新增几个景点？')
  if(items.some(p=>!catalog.has(idOf(p))||p.place||p.plannedArrival)||original.days.some(d=>d.routeEndpoints))
    return note('这份草稿还有自选地点、固定到达时间或指定起终点。请指出可替换的具体站点。')
  const road=endpoint(anchor)
  if(!road.location||road.transfer)return note('「'+anchor.name+'」缺少可直接驾车到达的已核实坐标。请指定附近可导航的景点作中心。')
  const prefs=c.preferences||{},spec=c.schedule||{}
  const anchorPoint=catalog.get(idOf(anchor))
  const oldPoints=items.map(p=>catalog.get(idOf(p)))
  const oldLocks=(spec.visits||[]).map(v=>({visit:v,point:matchVisit(oldPoints,v.name)}))
  if(oldLocks.some(v=>!v.point))return note('原条件中还有草稿未排入的必去点。也要用附近景点替换这些必去点吗？')
  const retainedVisits=oldLocks.filter(v=>v.point.id===anchorPoint.id).map(v=>v.visit)
  const regions=c.regions||(c.region&&c.region!=='江门全市'?[c.region]:null)
  const eligible=[...catalog.values()].filter(p=>!oldIds.has(p.id)&&permitsTheme(c,p.id)&&
    (!regions||regions.includes(p.district))&&
    (spec.periods||['上午','下午','晚上']).some(t=>allowsVisit(p,t,prefs)))
  const points=eligible.map(point=>({point,road:endpoint({poiId:point.id,name:point.name})})).filter(p=>p.road.location&&!p.road.transfer)
  const maps=measurements(context,deadline),oldRoads=items.map(endpoint)
  await maps.matrix([road.location,...points.map(p=>p.road.location),...oldRoads.map(r=>r.location)])
  const ranked=[]
  for(const p of points){
    let minutes=maps.minutes(road.location,p.road.location)
    if(minutes===undefined){
      await maps.verify(road.location,p.road.location)
      minutes=maps.minutes(road.location,p.road.location)
    }
    if(Number.isFinite(minutes)&&(decision.maxMinutes==null||minutes<=decision.maxMinutes))ranked.push({...p,minutes})
  }
  ranked.sort((a,b)=>a.minutes-b.minutes||preferenceScore(b.point,prefs)-preferenceScore(a.point,prefs))
  if(ranked.length<needed){
    if(!points.length)return note('当前区域和主题下没有带可导航坐标的替代景点。可以扩大游览区域，或指定其他景点吗？')
    if(!ranked.length&&!points.some(p=>Number.isFinite(maps.minutes(road.location,p.road.location))))return note('地图暂未核实从「'+anchor.name+'」到候选点的车程。可以稍后重试，或点名希望替换进去的景点。')
    return note('需要替换'+needed+'站，目前符合条件且车程已核实的有'+ranked.length+'站'+(ranked.length?'（'+ranked.map(p=>p.point.name).join('、')+'）':'')+'。你愿意减少替换数量，或放宽范围吗？')
  }
  const anchorDay=original.days.find(day=>day.items.includes(anchor)).day
  const anchorLock={...retainedVisits[0],name:anchorPoint.name,day:anchorDay,period:anchor.period,durationMinutes:anchor.durationMinutes}
  const conditions={...c,schedule:{...spec,...(c.span===0.5?{periods:[anchor.period]}:{}),visits:[anchorLock]}}
  const prepare=generationPlanner(context,deadline,maps)
  // Compare the same successive stops, including overnight direct references,
  // on both routes. Never count a missing edge or a ferry as a zero-minute leg.
  function total(stops){
    let sum=0
    for(let i=1;i<stops.length;i++){
      const minutes=maps.minutes(stops[i-1].location,stops[i].location)
      if(!Number.isFinite(minutes)||stops[i-1].transfer||stops[i].transfer)return null
      sum+=minutes
    }
    return sum
  }
  const previousDistances=items.flatMap((p,i)=>p===anchor?[]:[maps.minutes(road.location,oldRoads[i].location)])
  const oldFarthest=previousDistances.every(Number.isFinite)?Math.max(...previousDistances):null
  for(const set of selections(ranked,needed)){
    if(performance.now()>=deadline)break
    if(oldFarthest!==null&&set.some(p=>p.minutes>oldFarthest))continue
    const pool=[{action:'knowledge.get',result:await get({data:{ids:[idOf(anchor),...set.map(p=>p.point.id)]}})}]
    let i=0
    const days=original.days.map(d=>d.items.map(p=>({id:p===anchor?idOf(anchor):set[i++].point.id,period:p.period})))
    try{
      const result=await prepare({layout:'plan',slots:{days}},pool,conditions,prefs)
      const revised=result.draft.days
      if(revised.some(d=>d.items.some(p=>reader.notice(idOf(p),'openHours',d.schedule?.date)?.maintenance)))continue
      const oldTotal=total(oldRoads)
      // Individual route checks can refine the matrix estimate.
      const distances=set.map(p=>maps.minutes(road.location,p.road.location))
      if(distances.some(t=>!Number.isFinite(t)||t>Math.min(decision.maxMinutes??Infinity,oldFarthest??Infinity)))continue
      const newTotal=total(revised.flatMap(d=>d.items.map(endpoint)))
      if(newTotal===null||oldTotal!==null&&newTotal>oldTotal)continue
      const keptStop=revised.flatMap(d=>d.items).find(p=>idOf(p)===idOf(anchor))
      Object.assign(keptStop,anchor)
      const keptCard=result.view.slots.days.flatMap(d=>d.items).find(p=>p.id===idOf(anchor))
      keptCard.note=anchor.note||''
      result.draft.title=original.title
      result.view.slots.title=original.title
      // Timing locks used for this edit are not new user preferences.
      result.draft.conditions={...c,schedule:{...spec,visits:retainedVisits.length?retainedVisits:[{name:anchorPoint.name}]}}
      delete result.draft.conditions.candidateIds
      const comparison=oldTotal===null?'原站点间缺少完整车程，无法确认整条路线能节省多少时间。':
        '按相邻景点直达估算，原路线约'+oldTotal+'分钟，新路线约'+newTotal+'分钟（跨日按两站直达参考）。'
      result.routeCheck.text='从「'+anchor.name+'」单程自驾：'+set.map((p,index)=>p.point.name+'约'+distances[index]+'分钟').join('、')+'。\n'+comparison+'\n'+result.routeCheck.text
      result.text='已保留第'+anchorDay+'天的「'+anchor.name+'」，按可核实的自驾车程替换其余'+needed+'站。'+(oldTotal===null?'原路线部分车程待核，暂时无法确认总节省时间。':'')
      return result
    }catch(error){if(error.safeCode!=='AI_INVALID_OUTPUT')throw error}
  }
  return note('已比较从「'+anchor.name+'」出发的候选点，但未核实一套满足原定天数、时段和车程要求的完整路线。可以减少景点数量，或指定想保留的其他站点吗？')
}
