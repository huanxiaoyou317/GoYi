const {knowledge}=require('./knowledge-context')
const {openingFor,periods,dayWindows,arrivalAfter,travelReserve,visitSlot,visitDuration,dateFor,legFor}=require('./itinerary')
const rules=require('./plan-rules')
const {endpoint,auditDrive}=require('./drive-audit')
const {query}=require('./map-query')
const {validateView,validatePlanSlots}=require('./agent-view')
const geo=require('./geo-order')

function conflict(message){
  throw Object.assign(new Error(message),{safeCode:'AI_INVALID_OUTPUT',category:'schedule',path:message})
}
function matchVisit(points,name){
  const exact=points.find(p=>p.name===name||p.id===name)
  if(exact)return exact
  const matches=points.filter(p=>name.length>=2&&p.name.includes(name))
  return matches.length===1?matches[0]:null
}

const coord=p=>p.lat+','+p.lng
const edge=(a,b)=>coord(a)+'>'+coord(b)
// The cache belongs to one generation. Provider data never enters the saved draft.
function measurements(context,deadline){
  const costs=new Map(),attempted=new Set(),queries=new Map()
  async function measure(action,args){
    const key=action+JSON.stringify(args)
    if(queries.has(key))return queries.get(key)
    const result=await query(context,action,args,deadline)
    queries.set(key,result)
    if(action==='route.leg'&&result.status==='estimated')costs.set(edge(args.from,args.to),Math.ceil(result.durationSeconds/60))
    return result
  }
  async function matrix(places){
    const points=[...new Map(places.filter(Boolean).map(p=>[coord(p),p])).values()]
    // The maps adapter accepts at most eight coordinates per square matrix.
    const groups=[]
    for(let i=0;i<points.length;i+=4)groups.push(points.slice(i,i+4))
    const batches=points.length<=8?[points]:groups.flatMap((a,i)=>groups.slice(i+1).map(b=>a.concat(b)))
    for(const batch of batches){
      if(batch.length<2||batch.every(a=>batch.every(b=>costs.has(edge(a,b)))))continue
      const r=await measure('route.matrix',{points:batch})
      if(r.status!=='estimated')break
      for(const [i,a] of batch.entries())for(const [j,b] of batch.entries()){
        const seconds=r.seconds[i][j]
        if(!attempted.has(edge(a,b)))costs.set(edge(a,b),seconds===null?Infinity:Math.ceil(seconds/60))
      }
    }
  }
  async function verify(from,to){
    if(!from||!to||coord(from)===coord(to))return false
    const key=edge(from,to)
    if(attempted.has(key))return false
    attempted.add(key)
    const previous=costs.get(key)
    await measure('route.leg',{from,to})
    return previous!==costs.get(key)
  }
  return {costs,measure,matrix,verify,minutes:(a,b)=>a&&b?(coord(a)===coord(b)?0:costs.get(edge(a,b))):undefined}
}

// Compare partial routes by elapsed time and travel cost. Keep a bounded
// frontier instead of enumerating every permutation of a densely packed day.
function arrange(stops,c,origin,maps,deadline){
  const n=stops.length,count=Math.ceil(c.span)
  const prefs=c.preferences||{},spec=c.schedule||{},ranges=dayWindows(prefs)
  const segments=knowledge.pois.flatMap(p=>p.segments||[])
  const days=Array.from({length:count},(_,index)=>{
    const day=index+1,scope=c.dayRegions?.find(r=>r.day===day)
    const regions=scope?(scope.regions||[scope.region]):c.regions||(c.region&&c.region!=='江门全市'?[c.region]:null)
    const allowed=spec.days?.find(r=>r.day===day)?.periods
    return stops.map(s=>({
      opening:openingFor(s.point,dateFor(c.startDate,index)),
      periods:s.lock.day&&s.lock.day!==day||regions&&!regions.includes(s.point.district)?[]:
        s.allowed.filter(p=>!allowed||allowed.includes(p))
    }))
  })
  const links=new Map()
  function travel(from,to){
    if(!from)return {penalty:0}
    const key=from.point.id+'>'+to.point.id
    if(!links.has(key)){
      const measured=c.transport==='drive'?maps.minutes(from.road.location,to.road.location):null
      const minutes=measured??legFor({poiId:from.point.id},{poiId:to.point.id},c.transport,segments).estimatedMinutes
      const reserve=travelReserve(from.point,to.point)
      // Geographic proximity only ranks unmeasured legs. Always reserve travel time.
      const km=minutes==null?geo.haversineKm(from.approxLoc,to.approxLoc):null
      links.set(key,{minutes:minutes??reserve,penalty:(minutes??(reserve+120+Math.round((km??0)*3)))+
        (from.road.transfer||to.road.transfer?90:0)})
    }
    return links.get(key)
  }
  const balance=rows=>12*(rows.length-n/count)**2
  const bits=stops.map((_,i)=>1n<<BigInt(i))
  let states=[{used:0n,score:0,days:[[]],last:null}]
  for(let pos=0;pos<n;pos++){
    const next=new Map()
    for(const state of states){
      if(performance.now()>=deadline)conflict('本次试排时间不足，请先保留必去点并减少可选项。')
      for(const newDay of [false,true]){
        const day=state.days.length+Number(newDay)
        if(day>count||n-pos-1<count-day||newDay&&(!pos||stops.some((s,i)=>s.lock.day<day&&!(state.used&bits[i]))))continue
        const rows=newDay?[]:state.days.at(-1)
        if(spec.dailyMax&&rows.length>=spec.dailyMax)continue
        const previous=newDay?null:state.last||origin
        for(const [i,s] of stops.entries()){
          if(state.used&bits[i])continue
          const choice=days[day-1][i],leg=travel(previous,s)
          if(!choice.periods.length||!Number.isFinite(leg.penalty))continue
          const earliest=previous?arrivalAfter(state.end??ranges.上午[0],leg.minutes):ranges.上午[0]
          for(const period of choice.periods){
            if(c.span===.5&&rows.length&&period!==rows[0].period)continue
            const start=visitSlot(ranges[period],choice.opening,earliest,s.duration)
            if(start===null)continue
            const items=[...rows,{i,period,district:s.point.district}]
            if(!rules.allowsDay(items,prefs,spec.dailyMax))continue
            const overnight=newDay?travel(state.last,s).penalty:0
            const cost=leg.penalty*(prefs.preferShortTransfers?2:1)+(prefs.restWeight||0)/100*rows.length*15+
              (period==='晚上'?12:0)+(rows.some(v=>v.period===period)?7:0)+
              (s.seedDay!==day?1:0)+(s.slot.period!==period?2:0)+
              (newDay?balance(state.days.at(-1))+(Number.isFinite(overnight)?overnight/4:60):0)
            const used=state.used|bits[i],end=start+s.duration,score=state.score+cost
            const key=[used,day,i,end,rows.length,items.filter(p=>p.period==='上午').length].join(':')
            if(!next.has(key)||next.get(key).score>score){
              next.set(key,{used,end,score,last:s,days:[...(newDay?state.days:state.days.slice(0,-1)),items]})
            }
          }
        }
      }
    }
    if(!next.size)return
    // A cheap early overnight move must not crowd out plans which still
    // have enough days left for the remaining visits.
    const groups=new Map()
    for(const state of next.values()){
      const key=state.days.length+':'+state.days.at(-1).length
      if(!groups.has(key))groups.set(key,[])
      groups.get(key).push(state)
    }
    const rank=s=>s.score+balance(s.days.at(-1))
    const width=Math.ceil(384/groups.size)
    states=[...groups.values()].flatMap(group=>group.sort((a,b)=>rank(a)-rank(b)||a.end-b.end).slice(0,width))
  }
  return states.sort((a,b)=>a.score+balance(a.days.at(-1))-b.score-balance(b.days.at(-1)))[0]?.days
}

function generationPlanner(context,deadline,maps=measurements(context,deadline)){
  return async function prepare(args,pool,c,prefs=c.preferences){
    if(args.layout!=='plan'||!c.span)return validateView(args,pool,c,prefs)
    validatePlanSlots(args.slots)
    if(args.slots.days.length!==Math.ceil(c.span))conflict('请按确认天数提交候选站点。')
    const points=pool.filter(e=>e.action==='knowledge.get').flatMap(e=>e.result.items)
    const spec=c.schedule||{},locks=new Map()
    for(const v of spec.visits||[]){
      const p=matchVisit([...new Map(points.map(p=>[p.id,p])).values()],v.name)
      if(!p)conflict('请查询并纳入指定景点「'+v.name+'」。')
      locks.set(p.id,v)
    }
    const stops=args.slots.days.flatMap((day,index)=>day.map(slot=>{
      const point=points.find(p=>p.id===slot.id)
      if(!point)conflict('请先读取所有候选景点详情。')
      const lock=locks.get(point.id)||{}
      const duration=visitDuration(point,lock.durationMinutes??spec.visitMinutes,slot.durationMinutes)
      const allowed=(spec.periods||periods).filter(p=>(!lock.period||p===lock.period)&&rules.allowsVisit(point,p,prefs))
      const road=endpoint({poiId:point.id,name:point.name})
      return {point,slot,lock,duration,seedDay:index+1,allowed,road,approxLoc:road.location||geo.approxLocation(point)}
    }))
    const ids=new Set(stops.map(s=>s.point.id))
    const counted=stops.filter(s=>c.foodOnly?s.point.cat==='food':s.point.cat==='spot'||knowledge.spots.some(p=>p.id===s.point.id)).length
    if(ids.size!==stops.length)throw Object.assign(new Error('duplicate stop'),{safeCode:'AI_INVALID_OUTPUT',category:'rules',path:'slots.days'})
    if([...locks.keys()].some(id=>!ids.has(id))||spec.count&&counted!==spec.count)
      conflict('保留全部指定景点，并满足已确认的景点数量。')
    const originName=c.origin||'出发点'
    const originRoad=c.originLocation?{name:originName,location:c.originLocation}:c.origin?endpoint({name:c.origin}):null
    const origin=originRoad?{point:{name:originName,id:originName},road:originRoad,approxLoc:originRoad.location||geo.approxOrigin(c.origin)}:null
    const ranges=dayWindows(prefs)
    const available=periods.map(p=>ranges[p][1]-ranges[p][0])
    if(stops.reduce((total,s)=>total+visitDuration(s.point,s.lock.durationMinutes??spec.visitMinutes,null,60),0)>(c.span===.5?Math.max(...available):c.span*available.reduce((a,b)=>a+b)))
      conflict('仅游览时长已超出扣除用餐后的可用时间。请保留必去点并调整可选站。')
    const drive=c.transport==='drive'
    if(drive){
      await maps.matrix([origin?.road.location,...stops.map(s=>s.road.location)])
      // If matrix access is unavailable, compare real directed legs for the
      // pairings of a small trip. Reverse travel is never inferred.
      if(!maps.costs.size&&stops.length<=4){
        for(let i=0;i<stops.length;i++)for(let j=i+1;j<stops.length;j++)
          await maps.verify(stops[i].road.location,stops[j].road.location)
      }
    }
    for(;;){
      let days=arrange(stops,c,origin,maps,deadline)
      if(!days){
        for(const s of stops)s.duration=visitDuration(s.point,s.lock.durationMinutes??spec.visitMinutes,null,60)
        days=arrange(stops,c,origin,maps,deadline)
      }
      if(!days)conflict('扣除用餐、路程和转场后，这些站点在指定日期及开放窗口内排不下。请保留必去点，换用顺路的可选站。')
      let changed=false
      if(drive)for(const [d,rows] of days.entries()){
        let from=d===0?origin:null
        for(const row of rows){
          const to=stops[row.i]
          if(await maps.verify(from?.road.location,to.road.location))changed=true
          from=to
        }
      }
      if(changed)continue
      const slots=days.map(rows=>rows.map(({i,period})=>({...stops[i].slot,period,durationMinutes:stops[i].duration})))
      const locations=new Map(stops.map(s=>[s.point.id,s.road.location]))
      if(origin)locations.set(originName,origin.road.location)
      const driveMinutes=drive?(a,b)=>maps.minutes(locations.get(a),locations.get(b)):undefined
      const result=validateView({...args,slots:{...args.slots,days:slots}},pool,c,prefs,driveMinutes,new Map(stops.map(s=>[s.point.id,s.duration])))
      if(drive)result.routeCheck=await auditDrive(context,result.draft,deadline,maps.measure)
      return result
    }
  }
}
module.exports={generationPlanner,matchVisit,measurements}
