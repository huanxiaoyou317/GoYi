const {knowledge,attractions}=require('./knowledge-context')
const {reader,strictWorks,permitsTheme,filmEvidence}=require('./travel-skills')
const {neighbours,note,alternatives}=require('./agent-feedback')
const {validateView,placeCard,inspectProse}=require('./agent-view')
const {scheduleRoute,scheduleDay,hasConflict,visitDuration,dayWindows,periods,dateFor}=require('./itinerary')
const rules=require('./plan-rules')
const get=require('../modules/knowledge')['knowledge.get']

async function details(ids){
  const items=[]
  for(let i=0;i<ids.length;i+=12)items.push(...(await get({data:{ids:ids.slice(i,i+12)}})).items)
  return {items}
}
const regionsOf=c=>c.regions||(neighbours[c.region]?[c.region]:[])
function candidates({pointName,nearby:proximity,district},c,used){
  const points=attractions(c)
  const named=points.find(p=>p.name===pointName)
  if(pointName&&!named)return []
  const anchor=named?.district||district
  const regions=regionsOf(c)
  const local=anchor?[anchor]:regions
  const nearby=proximity?[...new Set(local.flatMap(d=>neighbours[d]||[]))]:[]
  return points.filter(p=>!used.has(p.id)&&(!named||(proximity?p.id!==named.id:p.id===named.id))&&
    (!local.length||local.includes(p.district)||nearby.includes(p.district))&&
    (!c.strictRegion||!regions.length||regions.includes(p.district))&&
    permitsTheme(c,p.id))
    .sort((a,b)=>Number(local.includes(b.district))-Number(local.includes(a.district))||
      rules.preferenceScore(b,c.preferences||{})-rules.preferenceScore(a,c.preferences||{})||
      nearby.indexOf(a.district)-nearby.indexOf(b.district))
}
function withPoint(c,point){
  const regions=regionsOf(c)
  return regions.length&&!regions.includes(point.district)?{...c,region:'江门全市',regions:[...regions,point.district]}:c
}
async function adoptPlaces(previous,ids,prepare){
  const result=await get({data:{ids}})
  const points=ids.map(id=>result.items.find(p=>p.id===id))
  if(points.some(p=>!p))return note('推荐里的地点资料已更新。请告诉我还想保留哪些地点。')
  const days=Math.ceil(previous.span)
  if(points.length<days)return note('选中了'+points.length+'个地点，原行程有'+days+'天。要保留这些地点并补充其他景点，还是缩短行程？')
  const conditions={...previous}
  delete conditions.candidateIds
  if(points.some(p=>!permitsTheme(conditions,p.id))){
    delete conditions.workId
    delete conditions.filmTheme
  }
  for(const point of points)Object.assign(conditions,withPoint(conditions,point))
  const spec=conditions.schedule||{}
  const visits=points.map(p=>spec.visits?.find(v=>v.name===p.name)||{name:p.name})
  conditions.schedule={...spec,count:points.length,visits}
  if(spec.dailyMax&&points.length>days*spec.dailyMax)
    return note('选中的地点超过原行程的每日容量。你想减少哪些地点，或调整每日上限？')
  const slots=Array.from({length:days},()=>[])
  for(const [i,p] of points.entries()){
    const day=Math.floor(i*days/points.length)
    const allowed=(spec.days?.find(d=>d.day===day+1)?.periods||spec.periods||periods)
      .filter(t=>rules.allowsVisit(p,t,conditions.preferences))
    const lock=visits[i],duration=lock.durationMinutes||spec.visitMinutes
    const period=lock.period||allowed[conditions.span===.5?0:Math.min(slots[day].length,allowed.length-1)]
    if(days===1&&(!allowed.includes(period)||lock.day&&lock.day!==1))
      return note('选中的地点与原定游览时段冲突，你愿意调整时段吗？')
    slots[day].push({id:p.id,period:period||'下午',...(duration?{durationMinutes:duration}:{})})
  }
  try{
    const answer=await prepare({layout:'plan',slots:{days:slots}},[{action:'knowledge.get',result}],conditions,conditions.preferences)
    return {...answer,text:'已按你选的'+points.length+'个地点排好'+(conditions.span===.5?'半天':conditions.span+'天')+'行程。'}
  }catch(e){
    if(e.safeCode!=='AI_INVALID_OUTPUT')throw e
    return note((e.category==='schedule'?e.path:'选中的地点与原行程条件有冲突。')+'可以调整哪一天的时段或停留时长？')
  }
}
// This path only runs when the confirmed route cannot be supplied by the model.
// Keep every day inside its confirmed area and never invent a point to fill it.
async function localPlan(c,message,prepare=validateView){
  const prefs=c.preferences||{},spec=c.schedule||{},count=Math.ceil(c.span)
  const pool=[...attractions(c),...(!c.foodOnly&&!spec.count&&!spec.visits?.length?knowledge.pois.filter(p=>p.cat==='food'):[])].filter(p=>permitsTheme(c,p.id))
  const themeOrder=new Map()
  if(c.filmTheme?.mode==='prefer'){
    for(const work of filmEvidence(c.filmTheme)){
      work.places.sort((a,b)=>Number(b.status==='verified')-Number(a.status==='verified'))
      work.places.forEach((point,index)=>themeOrder.set(point.id,Math.min(index,themeOrder.get(point.id)??Infinity)))
    }
  }
  const ranks=p=>rules.preferenceScore(p,prefs)
  const ranked=pool.slice().sort((a,b)=>Number(a.cat==='food')-Number(b.cat==='food')||(themeOrder.get(a.id)??999)-(themeOrder.get(b.id)??999)||ranks(b)-ranks(a))
  const required=[]
  for(const v of spec.visits||[]){
    const p=require('./multiday-plan').matchVisit(pool,v.name)
    if(!p)return note('当前可用资料中找不到「'+v.name+'」。可以提供景点全名或换一个景点吗？')
    if(!required.includes(p))required.push(p)
  }
  const areas=Array.from({length:count},(_,i)=>{
    const row=c.dayRegions?.find(r=>r.day===i+1)
    return row?(row.regions||[row.region]):regionsOf(c)
  })
  const permitted=(p,a)=>(!a.length||a.includes(p.district))&&(spec.periods||periods).some(t=>rules.allowsVisit(p,t,prefs))
  const available=ranked.filter(p=>areas.some(a=>permitted(p,a)))
  const options=[...new Set([...required,...available.filter(p=>c.candidateIds?.includes(p.id)),...available])]
  const capacity=spec.dailyMax?count*spec.dailyMax:available.length
  const ranges=dayWindows(prefs)
  const usable=(spec.periods||periods).map(t=>ranges[t][1]-ranges[t][0])
  const budget=(c.span===.5?Math.max(...usable):count*usable.reduce((a,b)=>a+b))*(1-(prefs.restWeight||0)/200)
  let spent=0,suggested=0
  for(const point of options){
    const cost=visitDuration(point,spec.visitMinutes)+(suggested<count?0:45)
    if(spent+cost>budget)continue
    spent+=cost
    suggested++
  }
  const target=spec.count??Math.max(required.length,Math.min(available.length,Math.max(count,suggested),capacity))
  if(target>capacity||target<required.length||target<count||available.length<target){
    if(!spec.count&&!required.length&&available.length<count)return alternatives(c,message)
    return note('按当前天数、区域和每日容量，无法排下所需景点。可以放宽游览区域、调整景点数量或修改天数吗？')
  }
  const days=areas.map(()=>[]),used=new Set()
  for(let i=0;i<target;i++){
    const sequence=days.map((_,j)=>j).sort((a,b)=>days[a].length-days[b].length)
    let added=false
    for(const j of sequence){
      if(spec.dailyMax&&days[j].length>=spec.dailyMax)continue
      const p=options.find(p=>!used.has(p.id)&&permitted(p,areas[j]))
      if(!p)continue
      days[j].push({id:p.id,period:(spec.periods||['上午','下午','晚上'])[days[j].length%(spec.periods?.length||3)]})
      used.add(p.id);added=true;break
    }
    if(!added)break
  }
  if(used.size!==target||required.some(p=>!used.has(p.id)))return note('指定区域内无法排下全部必去点，可以放宽哪一天的区域限制？')
  if(c.candidateIds?.length&&!c.candidateIds.some(id=>used.has(id)))return alternatives(c,message)
  const result=await details([...used])
  for(;;){
    try{
      return await prepare({layout:'plan',slots:{days}},[{action:'knowledge.get',result}],c,prefs)
    }catch(e){
      if(e.safeCode!=='AI_INVALID_OUTPUT')throw e
      if(e.category!=='schedule')break
      // Only trim optional fallback candidates. A requested count is binding.
      const optional=days.flat().reverse().find(s=>!required.some(p=>p.id===s.id)&&!c.candidateIds?.includes(s.id)&&
        days.some(row=>row.length>1&&row.includes(s)))
      if(spec.count||!optional)return note(e.path+' 可以放宽哪个时段或调整哪个景点？')
      const row=days.find(row=>row.includes(optional))
      row.splice(row.indexOf(optional),1)
    }
  }
  return alternatives(c,message)
}

const pointId=item=>item.poiId||item.spotId
const byPeriod=(a,b)=>periods.indexOf(a.period)-periods.indexOf(b.period)
function stopFor(point,period,c){
  return {poiId:point.id,spotId:knowledge.spots.some(s=>s.id===point.id)?point.id:'',name:point.name,district:point.district,period,durationMinutes:visitDuration(point,c.schedule?.visitMinutes,null,60),note:''}
}
function allowedDay(day,conditions){
  const row=conditions.dayRegions?.find(r=>r.day===day.day)
  const regions=row?(row.regions||[row.region]):regionsOf(conditions)
  const ids=day.items.map(pointId).filter(Boolean)
  return new Set(ids).size===ids.length&&day.items.every(s=>(!regions.length||regions.includes(s.district))&&
    permitsTheme(conditions,pointId(s)))&&
    rules.allowsDay(day.items,conditions.preferences,conditions.schedule?.dailyMax)&&rules.allowsHalfDay(day.items,conditions.span)
}
// Only server-held stops and catalogue-backed additions reach this path. Preserve
// each original item's fields; recalculate visits and legs on changed days only.
async function revisedDraft(card,days,c,driveMinutes){
  const source=card.draft
  if(days.length!==Math.ceil(source.span)||!days.every(d=>allowedDay(d,c)))return null
  const revised=scheduleRoute(days,c,c.startDate,source.days,driveMinutes)
  if(hasConflict(revised))return null
  const ids=[...new Set(days.flatMap(d=>d.items.map(pointId)).filter(Boolean))]
  const points=new Map((await details(ids)).items.map(p=>[p.id,p]))
  if(ids.some(id=>!points.has(id)))return null
  const rows=revised.map(d=>({day:d.day,items:d.items.map((s,i)=>({
    ...(pointId(s)?placeCard(points.get(pointId(s)),d.schedule.date):{id:'activity-'+d.day+'-'+i,name:s.name,district:s.district}),
    period:s.period,durationMinutes:s.durationMinutes,note:s.note}))}))
  const slots={title:source.title,startDate:c.startDate||null,days:rows,actions:[{kind:'save'}],warnings:[]}
  return {draft:{...source,days:revised,conditions:c},view:{layout:'plan',slots,knowledgeVersion:knowledge.version}}
}
// A pending choice is bound to the selected draft. The model ranks evidence,
// while the server owns stop IDs, constraints, and all edits to the draft.
async function propose(context,deadline,c,days,options,needed,feedback,history){
  const timeoutMs=Math.min(10000,Math.floor(deadline-performance.now()))
  if(!context?.model||timeoutMs<1)return []
  const messages=require('./agent-memory').messages({message:context.data.message,history,prefs:c.preferences,conditions:c})
  messages.push({role:'system',content:'本轮仅为已授权加站的内部选点，覆盖通用提交步骤。根据已有行程、剩余时间、偏好和试排反馈，从候选中选择顺路的新站。只返回 JSON {"ids":["候选ID"]}，按优先顺序列出，不能删除原站或修改条件。'},
    {role:'user',content:JSON.stringify({needed,feedback,
      days:days.map(d=>({day:d.day,items:d.items.map(({name,district,period,durationMinutes})=>({name,district,period,durationMinutes}))})),
      candidates:options.map(({id,name,district,suggestedDuration,summary})=>({id,name,district,suggestedDuration,summary:summary?.slice(0,100)}))})})
  try{
    const raw=await require('./agent-intent').bounded(context.model(messages,{phase:'add_selection',timeoutMs}),timeoutMs)
    const {ids}=JSON.parse(raw)
    if(Array.isArray(ids))return [...new Set(ids)].map(id=>options.find(p=>p.id===id)).filter(Boolean)
  }catch{/* The same evidence remains available to local insertion. */}
  return []
}
function insertion(day,point,c,decision,driveMinutes,reasons){
  const spec=c.schedule||{},scoped=spec.days?.find(d=>d.day===day.day)?.periods
  const permitted=(p,period)=>(!spec.periods||spec.periods.includes(period))&&(!scoped||scoped.includes(period))&&rules.allowsVisit(p,period,c.preferences)
  const date=dateFor(c.startDate,day.day-1)
  if(reader.notice(point.id,'openHours',date)?.maintenance){
    reasons.add('出游日维护中')
    return null
  }
  const lock=spec.visits?.find(v=>v.name===point.name)
  const slots=periods.filter(period=>(!decision.period||decision.period===period)&&(!lock?.period||lock.period===period)&&permitted(point,period))
  if(!slots.length||lock?.day&&lock.day!==day.day){
    reasons.add('与限定的游览日期或时段冲突')
    return null
  }
  let best
  const originals=day.items
  const ordered=[originals]
  // If a whole period is full, a delegated addition may shift an unlocked
  // visit within this day. Never move pinned visits or change relative order.
  if(!decision.pointName&&!decision.period&&c.span!==.5){
    for(const [i,item] of originals.entries()){
      if(item.plannedArrival||item.place||item.kind||spec.visits?.some(v=>v.name===item.name&&v.period))continue
      const old=attractions().find(p=>p.id===pointId(item))
      if(!old)continue
      for(const period of periods){
        if(period===item.period||!permitted(old,period))continue
        const shifted=originals.map((s,j)=>i===j?{...s,period}:s)
        if(shifted.every((s,j)=>!j||byPeriod(shifted[j-1],s)<=0))ordered.push(shifted)
      }
    }
  }
  for(const base of ordered){
    if(best&&base!==originals&&best.shift===false)break
    for(const period of slots){
      const stop=stopFor(point,period,c)
      if(lock?.durationMinutes)stop.durationMinutes=lock.durationMinutes
      for(let i=0;i<=base.length;i++){
        if(i&&byPeriod(base[i-1],stop)>0||i<base.length&&byPeriod(stop,base[i])>0)continue
        const items=[...base.slice(0,i),stop,...base.slice(i)]
        const trial={...day,items}
        if(!allowedDay(trial,c)){
          reasons.add('与区市、主题或明确的每日限制冲突')
          continue
        }
        const schedule=scheduleDay(trial,day.day===1?c:{...c,origin:null},date,knowledge,driveMinutes)
        if(hasConflict([{schedule}])){
          const v=schedule.visits.find(v=>v.openingStatus==='conflict')
          reasons.add('第'+day.day+'天'+period+'试排时，'+items[v.itemIndex-1].name+'无法在'+(v.openingSource?'开放窗口':'扣除用餐和交通后的时段')+'内游览完')
          continue
        }
        const cost=schedule.legs.reduce((sum,l)=>sum+(driveMinutes?.(l.from.kind==='origin'?c.origin:l.from.poiId,l.to.poiId)??l.estimatedMinutes??60),0)
        const shift=base!==originals
        const score=cost+base.filter(s=>s.spotId).length+(shift?500:0)+(base.some(p=>p.district===point.district)?0:60)+
          (base.some(p=>p.period===period)?15:0)+(period==='晚上'?30:0)
        if(!best||score<best.score)best={trial,score,stop,shift}
      }
    }
  }
  return best
}
function editRoutes(c,context,deadline){
  const drive=context&&c.transport==='drive'
  const maps=drive&&require('./multiday-plan').measurements(context,deadline)
  const locations=new Map()
  if(c.origin&&c.originLocation)locations.set(c.origin,c.originLocation)
  const locate=id=>{
    if(!id)return
    if(!locations.has(id))locations.set(id,require('./drive-audit').endpoint({name:id}).location)
    return locations.get(id)
  }
  const travel=drive?(a,b)=>maps.minutes(locate(a),locate(b)):undefined
  async function verify(day){
    if(!drive)return false
    const route=day.items.map(pointId)
    if(c.origin&&day.day===1)route.unshift(c.origin)
    let changed=false
    for(let i=1;i<route.length;i++)if(await maps.verify(locate(route[i-1]),locate(route[i])))changed=true
    return changed
  }
  return {drive,locate,maps,travel,verify}
}
async function append(decision,card,previous,context,deadline=Infinity,history=[]){
  const source=card.draft
  if(card.savedTripId||source.target)return note('请打开已保存的行程，选择要增加景点的日期，再确认修改预览。')
  let c=source.conditions||previous||{span:source.span,region:'江门全市',transport:'mixed',startDate:null}
  const used=new Set(source.days.flatMap(d=>d.items.map(pointId)))
  const named=attractions(c).find(p=>decision.pointName===p.name)
  if(named&&used.has(named.id)&&!decision.nearby)return note('「'+named.name+'」已经在这份草稿里了。')
  if(decision.day&&!source.days.some(d=>d.day===decision.day))return note('原行程没有第'+decision.day+'天。请指定已有日期，原草稿已保留。')
  const scope=d=>!decision.day||d.day===decision.day
  const limit=c.schedule?.dailyMax
  const full=days=>limit&&days.filter(scope).every(d=>d.items.length>=limit)
  if(full(source.days))return note('已达到你指定的每天最多'+limit+'站。要放宽这个上限吗？原草稿已保留。')
  let options=candidates(decision,c,used)
  if(!options.length)return note('当前区域和主题下没有符合条件的新景点。可以扩大游览区域吗？原草稿已保留。')
  const flexible=decision.addCount==='several',target=flexible?2:decision.addCount||1
  const days=[...source.days],added=[],failures=[]
  const {drive,locate,maps,travel,verify}=editRoutes(c,context,deadline)
  const proposeNext=!decision.pointName&&!decision.district
  const preferredDistrict=decision.nearby&&(named?.district||decision.district)
  let ranked=[]
  while(options.length&&added.length<target&&!full(days)){
    if(!ranked.length&&proposeNext)ranked=await propose(context,deadline,c,days,options,target-added.length,failures,history)
    // Compare neighbours only after exhausting the requested district.
    const local=preferredDistrict?options.filter(p=>p.district===preferredDistrict):[]
    const batch=ranked.length?ranked:local.length?local:options
    const points=drive?batch.slice(0,Math.max(1,8-used.size)):batch
    if(drive){
      const locations=[...used].map(locate).concat(points.map(p=>locate(p.id)))
      if(c.origin)locations.unshift(locate(c.origin))
      await maps.matrix(locations)
    }
    const reasons=new Set()
    let chosen
    for(;;){
      reasons.clear()
      chosen=null
      for(const point of points){
        const conditions=withPoint(c,point)
        for(const day of days.filter(scope)){
          const choice=insertion(day,point,conditions,decision,travel,reasons)
          if(choice&&(!chosen||choice.score<chosen.score))chosen={...choice,point,conditions}
        }
      }
      if(!drive||!chosen)break
      if(!await verify(chosen.trial))break
    }
    if(!chosen){
      failures.push({ids:points.map(p=>p.id),reasons:[...reasons].slice(0,4),instruction:'保留原站和日期，改选顺路或建议时长更短的候选。'})
      ranked=[]
      options=options.filter(p=>!points.includes(p))
      continue
    }
    const {point,trial,conditions,stop}=chosen
    days[trial.day-1]=trial
    c=conditions
    used.add(point.id)
    options=options.filter(p=>p!==point)
    ranked=ranked.filter(p=>p!==point)
    added.push({day:trial.day,stop})
  }
  if(!added.length||!flexible&&added.length<target){
    if(full(days))return note('按你指定的每天最多'+limit+'站，无法新增'+target+'站。要放宽这个上限吗？原草稿已保留。')
    if(!failures.length)return note('当前范围只有'+added.length+'个可新增的景点，少于要求的'+target+'个。要扩大范围吗？原草稿已保留。')
    const reason=failures.at(-1).reasons[0]||'没有可用时段'
    return note('已试排其他可用位置，仍有冲突。'+reason+'。原草稿已保留。可以放宽时段限制或替换其中一站吗？')
  }
  if(c.schedule?.count)c={...c,schedule:{...c.schedule,count:c.schedule.count+added.length}}
  const answer=await revisedDraft(card,days,c,travel)
  if(!answer)return note('原草稿中的点位资料或时段与当前条件冲突，已保留原稿。')
  answer.text=added.map(({day,stop})=>{
    const current=days[day-1].items.find(p=>pointId(p)===pointId(stop))
    return '已把'+stop.district+'的「'+stop.name+'」加到第'+day+'天'+current.period+'。'
  }).join('')
  if(flexible&&added.length<target)answer.text+='保留原有安排后，这次只找到一处合适的空位。'
  for(const [i,day] of source.days.entries())for(const old of day.items){
    const updated=days[i].items.find(item=>pointId(item)===pointId(old))
    if(updated&&updated.period!==old.period)answer.text+='「'+old.name+'」调到当天'+updated.period+'。'
  }
  if(decision.nearby&&!drive)answer.text+='选点按所在区市和相邻区市判断，实际路程尚未核实。'
  if(drive)answer.routeCheck=await require('./drive-audit').auditDrive(context,answer.draft,deadline,maps.measure)
  return answer
}
async function editPosition(card,decision){
  const source=card.draft
  if(card.savedTripId||source.target)return note('请打开已保存的行程，选择要调整的日期和站点。')
  const days=source.days.map(d=>({...d,items:[...d.items]}))
  const origin=days.find(d=>d.day===decision.sourceDay)
  const index=decision.sourceStop-1,stop=origin?.items[index]
  if(!Number.isInteger(decision.sourceStop)||!stop)return note('请指定原草稿里要调整的日期和站次。')
  origin.items.splice(index,1)
  let text
  if(decision.intent==='move'){
    const dest=days.find(d=>d.day===decision.day)
    if(!dest||!periods.includes(decision.period))return note('你希望把这一站放在哪一天、哪个时段？')
    dest.items.push({...stop,period:decision.period})
    dest.items.sort((a,b)=>periods.indexOf(a.period)-periods.indexOf(b.period))
    text='已把「'+stop.name+'」排到第'+dest.day+'天'+decision.period+'。'
  }else text='已从第'+origin.day+'天移除「'+stop.name+'」。'
  if(days.some(d=>!d.items.length))return note('这样会让其中一天没有任何站点。你想替换这一站，还是缩短行程？')
  const c=source.conditions||{span:source.span,region:'江门全市',transport:'mixed'}
  const point=attractions().concat(knowledge.pois).find(p=>p.id===pointId(stop))
  if(decision.intent!=='move'||!point||rules.allowsVisit(point,decision.period,c.preferences)){
    const answer=await revisedDraft(card,days,c)
    if(answer)return {...answer,text}
  }
  return note('这个调整与原行程的区域、时段或游览条件冲突。你想换一个时段吗？')
}
async function fillPeriod(card,{days:scope,period,activities},context,deadline){
  const source=card.draft
  if(card.savedTripId||source.target)return note('请打开已保存的行程，选择要调整的日期。')
  const c=source.conditions||{span:source.span,region:'江门全市',transport:'mixed'}
  if(scope!=='all'&&scope.some(n=>!source.days.some(d=>d.day===n)))return note('指定的日期超出了这份草稿，请确认要补哪一天。')
  const empty=source.days.filter(d=>(scope==='all'||scope.includes(d.day))&&!d.items.some(p=>p.period===period))
  if(!empty.length)return note('指定日期的'+period+'都已有安排，已保留原行程。')
  const days=[...source.days],used=new Set(days.flatMap(d=>d.items.map(pointId)))
  const {drive,maps,travel,verify}=editRoutes(c,context,deadline)
  const changes=[]
  for(const day of empty){
    const anchor=day.items.find(p=>p.district)
    const dayRegion=c.dayRegions?.find(row=>row.day===day.day)
    const district=anchor?.district||dayRegion?.region||regionsOf(c)[0]
    const pool=attractions(c).filter(p=>!used.has(p.id)&&(!district||p.district===district)&&
      rules.allowsVisit(p,period,c.preferences)&&!reader.notice(p.id,'openHours',day.schedule?.date)?.maintenance)
      .sort((a,b)=>rules.preferenceScore(b,c.preferences||{})-rules.preferenceScore(a,c.preferences||{}))
    const options=pool.map(p=>stopFor(p,period,c))
    const suggestion=Array.isArray(activities)&&activities.find(a=>a?.day===day.day)
    const at=day.items.find(s=>s.name===suggestion?.anchor)
    const fact=at&&[...attractions(),...knowledge.pois].find(p=>p.id===pointId(at))
    if(fact&&!strictWorks(c).length&&typeof suggestion.name==='string'&&suggestion.name.trim()&&suggestion.name.length<=38&&
      typeof suggestion.basis==='string'&&suggestion.basis.trim().length>=2&&fact.summary?.includes(suggestion.basis)&&
      !reader.notice(fact.id,'openHours',day.schedule?.date)?.maintenance){
      try{
        inspectProse(suggestion.name,[fact],'activity.name')
        options.push({kind:'custom',spotId:'',name:suggestion.name,district:fact.district,period,durationMinutes:45,
          note:'配合当天「'+fact.name+'」的安排。资料参考：'+suggestion.basis})
      }catch(e){if(e.safeCode!=='AI_INVALID_OUTPUT')throw e}
    }
    if(anchor&&!strictWorks(c).length){
      const name=period==='上午'?'出发地早餐与自由活动':period==='下午'?'当地街区自由活动':'晚餐与休整'
      const detail=period==='上午'?'在出发地附近用早餐，按个人节奏活动，随后前往':'在当天游览区域自行安排，衔接'
      options.push({kind:'custom',spotId:'',name,district,period,durationMinutes:45,note:detail+'「'+anchor.name+'」的行程。'})
    }
    let selected
    for(const stop of options){
      const revised={...day,items:[...day.items,stop].sort(byPeriod)}
      if(!allowedDay(revised,c))continue
      await verify(revised)
      const schedule=scheduleDay(revised,day.day===1?c:{...c,origin:null},dateFor(c.startDate,day.day-1),knowledge,travel)
      if(hasConflict([{schedule}]))continue
      days[days.indexOf(day)]=revised
      selected=stop
      used.add(pointId(stop))
      break
    }
    if(!selected)return note('第'+day.day+'天的'+period+'无法在现有时段和游览条件内加站。你愿意调整当天哪一站？原草稿已保留。')
    changes.push('第'+day.day+'天'+period+'：'+selected.name)
  }
  const answer=await revisedDraft(card,days,c,travel)
  if(!answer)return note('这份草稿的站点资料已变化，请重新核对后再补充时段。')
  if(drive)answer.routeCheck=await require('./drive-audit').auditDrive(context,answer.draft,deadline,maps.measure)
  return {...answer,text:changes.join('；')+'。原有站点和出游条件已保留。'}
}
module.exports={adoptPlaces,append,localPlan,candidates,withPoint,editPosition,fillPeriod,revisedDraft}
