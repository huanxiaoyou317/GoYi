const {knowledge}=require('./knowledge-context')
const {isDeepStrictEqual}=require('node:util')

const BUFFER_MINUTES=15
const {windows}=require('./plan-rules')
const periods=['上午','下午','晚上']
function dayWindows(prefs={}){
  const {normal,relaxed,lunch,dinner}=windows()
  const [start,end]=prefs.relaxed?relaxed:normal
  return {上午:[start,lunch[0]],下午:[lunch[1],dinner[0]],晚上:[dinner[1],end],中午:lunch,晚餐:dinner}
}
// Reserve travel separately from meals. An unknown route is never free.
function visitRange(item,ranges){
  if(item.kind==='restaurant'){
    const fixed=toMinutes(item.plannedArrival)
    if(Number.isFinite(fixed))return [fixed,1440]
    if(item.meal==='dinner')return ranges.晚餐
    if(item.meal==='lunch')return ranges.中午
  }
  return ranges[item.period]
}
function arrivalAfter(end,minutes,previous,next){
  let arrival=end+minutes+BUFFER_MINUTES
  const {lunch,dinner}=windows()
  for(const [meal,[start,finish]] of [['lunch',lunch],['dinner',dinner]]){
    if(previous?.meal===meal||next?.meal===meal)continue
    if(end<finish&&arrival>start)arrival+=finish-Math.max(start,end)
  }
  return arrival
}
const travelReserve=(from,to)=>from?.district&&from.district===to?.district?30:60
function visitSlot(range,opening,earliest,duration){
  if(!range)return null
  let best=null
  for(const [from,to] of opening?.windows||[[0,1440]]){
    const at=Math.max(range[0],from,earliest)
    if(at<range[1]&&at+duration<=Math.min(range[1],to)&&(best==null||at<best))best=at
  }
  return best
}
function visitDuration(point,requested,proposed,fallback=90){
  if(requested!=null)return requested
  const value=String(point?.suggestedDuration||'')
  const hit=value.match(/(\d+(?:\.\d+)?)\s*(小时|分钟|分|h|min)?(?:\s*[-–—~～至到]\s*(\d+(?:\.\d+)?)\s*(小时|分钟|分|h|min)?)?/i)
  const minutes=(v,unit)=>Math.round(Number(v)*(/小时|^h$/i.test(unit)?60:1))
  const extra=hit?.[2]==='小时'&&value.slice(hit.index+hit[0].length).match(/^\s*(\d+)\s*分/)
  const low=hit&&minutes(hit[1],hit[2]||hit[4])+Number(extra?.[1]||0)
  const high=hit?.[3]?minutes(hit[3],hit[4]||hit[2]):low
  if(low>0&&high>=low&&high<=1440)return proposed>=low&&proposed<=high?proposed:low
  return Math.min(180,Math.max(60,proposed??fallback))
}
const pointId=item=>item.poiId||item.spotId||null
const poiIds=()=>new Map([...knowledge.spots,...knowledge.pois.filter(point=>point.cat!=='traffic')].map(point=>[point.id,point.name]))
const toMinutes=value=>{
  if(typeof value!=='string'||!/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/.test(value))return NaN
  const [hours,minutes]=value.split(':').map(Number)
  return hours*60+minutes
}
const clock=minutes=>minutes===null?null:String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0')
const verified=source=>typeof source?.label==='string'&&/^https?:\/\//.test(source.url||'')&&/^20\d\d-\d\d-\d\d$/.test(source.verifiedOn||'')
const sourceView=({label,url,verifiedOn})=>({label,url,verifiedOn})
const dateFor=(startDate,index)=>startDate
  ?new Date(Date.parse(startDate+'T00:00:00Z')+index*86400000).toISOString().slice(0,10):null

function legFor(previous,item,transport,segments){
  const from=previous.poiId,to=pointId(item)
  const fact=from&&to&&segments.find(row=>row.from===from&&row.to===to&&row.transport===transport&&
    Number.isInteger(row.estimatedMinutes)&&row.estimatedMinutes>0&&row.estimatedMinutes<1440&&verified(row.source))
  return {from:previous,to:{poiId:to},transport,status:fact?'verified':'unverified',
    estimatedMinutes:fact?.estimatedMinutes??null,transfer:fact?.transfer??null,source:fact?sourceView(fact.source):null}
}

function openingFor(point,date){
  if(!date||!point?.openingWindows)return null
  const weekday=new Date(date+'T00:00:00Z').getUTCDay()
  // An invalid exact-date override suppresses the weekly fallback.
  const record=point.openingWindows.find(row=>row.date===date)||
    point.openingWindows.find(row=>!row.date&&row.weekday===weekday)
  if(!verified(record?.source)||!Array.isArray(record.windows))return null
  const windows=record.windows.map(({start,end})=>[toMinutes(start),toMinutes(end)])
  if(windows.some(([from,to])=>!(from<to)))return null
  return {windows,source:sourceView(record.source)}
}

function scheduleDay(day,conditions,date,facts=knowledge,driveMinutes){
  const points=new Map([...facts.spots,...facts.pois].map(point=>[point.id,point]))
  const segments=facts.pois.flatMap(point=>point.segments||[])
  const ranges=dayWindows(conditions.preferences),legs=[],visits=[]
  let end=ranges.上午[0],provisional=false
  for(const [index,item] of day.items.entries()){
    const point=points.get(pointId(item))
    const opening=openingFor(point,date)
    const range=visitRange(item,ranges)
    const previous=day.items[index-1]
    let earliest=end
    if(previous||conditions.origin){
      const from=previous?{poiId:pointId(previous),itemIndex:index}:
        {poiId:points.has(conditions.origin)?conditions.origin:[...points.values()].find(p=>p.name===conditions.origin)?.id??null,kind:'origin'}
      const leg=legFor(from,item,conditions.transport,segments)
      leg.to.itemIndex=index+1
      legs.push(leg)
      const measured=driveMinutes?.(previous?from.poiId:conditions.origin,pointId(item))
      const minutes=measured??leg.estimatedMinutes
      if(measured!=null||minutes==null)provisional=true
      earliest=arrivalAfter(end,minutes??travelReserve(points.get(from.poiId)||previous,point||item),previous,item)
    }
    const duration=item.durationMinutes
    const fixed=toMinutes(item.plannedArrival)
    const start=visitSlot(range,opening,Math.max(earliest,Number.isFinite(fixed)?fixed:0),duration||0)
    const conflict=!!range&&(start===null||Number.isFinite(fixed)&&fixed!==start)
    const openingStatus=conflict?'conflict':opening&&!provisional&&start!==null&&duration?'within_window':'unverified'
    end=start===null?earliest:start+(duration||0)
    visits.push({itemIndex:index+1,startsAt:provisional?null:clock(start),
      endsAt:!provisional&&start!==null&&duration?clock(end):null,openingStatus,openingSource:opening?.source??null,
      ...(provisional&&start!==null&&duration?{plannedStart:clock(start),plannedEnd:clock(end)}:{}),
      openingNote:point?.openHours??null})
  }
  const meals=conditions.span===.5?[]:['lunch','dinner'].map((meal,i)=>{
    const v=visits[day.items.findIndex(item=>item.kind==='restaurant'&&item.meal===meal)]
    const [a,b]=i?ranges.晚餐:ranges.中午
    return v?.endsAt||v?.plannedEnd?(v.startsAt||v.plannedStart)+'–'+(v.endsAt||v.plannedEnd):clock(a)+'–'+clock(b)
  })
  return {date,bufferMinutes:BUFFER_MINUTES,meals,visits,legs}
}

// A pending-date draft already has server-computed visit slots. Recheck those
// slots against the chosen day's openings without persisting map responses.
function datedSchedule(day,schedule,date,facts=knowledge){
  const points=new Map([...facts.spots,...facts.pois].map(p=>[p.id,p]))
  if(schedule.visits.length!==day.items.length)return null
  const visits=[]
  for(const [i,item] of day.items.entries()){
    const v=schedule.visits[i],start=toMinutes(v.startsAt||v.plannedStart)
    const end=toMinutes(v.endsAt||v.plannedEnd)
    if(!Number.isFinite(start)||end-start!==item.durationMinutes||v.openingStatus==='conflict')return null
    const opening=openingFor(points.get(pointId(item)),date)
    if(opening&&!opening.windows.some(([a,b])=>a<=start&&end<=b))return null
    visits.push({...v,openingSource:opening?sourceView(opening.source):null,
      openingStatus:opening&&v.startsAt?'within_window':'unverified'})
  }
  return {...schedule,date,visits}
}

function scheduleRoute(days,conditions,startDate,previousDays=[],driveMinutes){
  return days.map((day,index)=>{
    const date=dateFor(startDate,index),original=previousDays[index]
    if(original?.schedule?.date===date&&isDeepStrictEqual(original.items,day.items))return {...day,schedule:original.schedule}
    const schedule=scheduleDay(day,index===0?conditions:{...conditions,origin:null},date,knowledge,driveMinutes)
    return {...day,schedule:{...schedule,knowledgeVersion:knowledge.version}}
  })
}

function hasConflict(days){
  return days.some(day=>day.schedule.visits.some(visit=>visit.openingStatus==='conflict'))
}

function enrichDraft(answer,conditions,driveMinutes){
  const {draft}=answer
  if(draft.days.some(day=>day.items.some(item=>!require('./travel-skills').permitsTheme(conditions,pointId(item))))){
    throw Object.assign(new Error('AI_INVALID_OUTPUT'),{safeCode:'AI_INVALID_OUTPUT',diagnosticCategory:'work-theme'})
  }
  if(draft.days.some(day=>{
    const row=conditions.dayRegions?.find(row=>row.day===day.day)
    const daily=row&&(row.regions||[row.region])
    const allowed=conditions.regions||(conditions.region!=='江门全市'?[conditions.region]:null)
    return day.items.some(item=>daily&&!daily.includes(item.district)||allowed&&!allowed.includes(item.district))
  }))throw Object.assign(new Error('AI_INVALID_OUTPUT'),{safeCode:'AI_INVALID_OUTPUT',diagnosticCategory:'region'})
  const days=scheduleRoute(draft.days,conditions,conditions.startDate,[],driveMinutes)
  if(hasConflict(days))throw Object.assign(new Error('AI_INVALID_OUTPUT'),{safeCode:'AI_INVALID_OUTPUT',diagnosticCategory:'opening'})
  draft.days=days
  draft.conditions=conditions
  if(!conditions.startDate)answer.warnings.push('出发日期待定，保存前需选择日期并核对开放安排。')
  if(days.some(day=>day.schedule.legs.some(leg=>leg.status==='unverified')))answer.warnings.push('部分交通段缺少可核实的资料，暂无可靠的预计耗时。')
}

module.exports={get poiIds(){return poiIds()},scheduleDay,scheduleRoute,datedSchedule,visitRange,hasConflict,enrichDraft,periods,dayWindows,arrivalAfter,travelReserve,visitSlot,visitDuration,BUFFER_MINUTES,toMinutes,openingFor,dateFor,legFor}
