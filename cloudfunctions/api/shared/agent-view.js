const config=require('../agent.config')
const {knowledge}=require('./knowledge-context')
const rules=require('./plan-rules')
const {enrichDraft,visitDuration}=require('./itinerary')

function check(ok,category,path){
  if(!ok)throw Object.assign(new Error('AI_INVALID_OUTPUT'),{safeCode:'AI_INVALID_OUTPUT',category,path})
}
function schema(value,definition,path){
  if(definition.enum)return check(definition.enum.includes(value),'structure',path)
  if(definition.type==='object'){
    check(value!==null&&typeof value==='object'&&!Array.isArray(value),'structure',path)
    for(const key of definition.required)check(Object.hasOwn(value,key),'structure',path+'.'+key)
    for(const [key,item] of Object.entries(value)){
      check(Object.hasOwn(definition.properties,key),'structure',path)
      schema(item,definition.properties[key],path+'.'+key)
    }
  }else if(definition.type==='array'){
    check(Array.isArray(value)&&value.length<=definition.maxItems,'structure',path)
    value.forEach((item,i)=>schema(item,definition.items,path+'['+i+']'))
  }else if(definition.type==='integer')check(Number.isSafeInteger(value)&&value>=(definition.minimum??-Infinity)&&value<=(definition.maximum??Infinity),'structure',path)
  else check(typeof value==='string'&&value.trim()&&value.length<=(definition.maxLength??config.textChars)&&!/[\x00-\x1f]|https?:\/\/|www\./i.test(value),'structure',path)
}
const questions={
  span:['想在江门玩多久？',['半天','1天','2天','3天']],
  region:['希望在哪个区域游玩？',['江门市区','新会区','开平市','台山市','江门全市']],
  transport:['打算怎样出行？',['自驾','公共交通','步行','打车','混合出行']]
}
const refusals={unauthorized:'这项操作需要资源所有者授权。你可以请行程主人分享，或查看自己的行程。',unsafe:'我不能协助实施危险或违法行为。可以为你查询合法开放的游览地点。',fabrication:'我不能编造证明或资料。可以帮你查找真实来源，并标出仍待核实的内容。'}
const regions=['蓬江','江海','新会','台山','开平','鹤山','恩平']
// Compare whole quantities with the matching fact field, including both bounds of a duration range.
function numberIsGrounded(match,prose,points){
  const token=match[0].replace(/\s+/g,'')
  const before=prose.slice(Math.max(0,match.index-10),match.index)
  const clause=before.split(/[，。；、,;]/).at(-1)
  if(/车程|驾车|自驾|路程|过路费|车费/.test(clause))return false
  const numeric=token.match(/^(\d+(?:\.\d+)?)(.*)$/)
  if(!numeric)return false
  const n=Number(numeric[1]),unit=numeric[2]
  if(['元','块','块钱','人民币'].includes(unit)){
    const field=/停车/.test(clause)?'parking':/门票|票价/.test(clause)?'ticket':null
    return !!field&&points.some(p=>p[field]?.priceCents===n*100)
  }
  if(['分钟','小时'].includes(unit)){
    if(/开门|闭馆|营业|打车|步行|公交|路上|交通/.test(clause))return false
    const minutes=unit==='小时'?n*60:n
    return points.some(p=>{
      const range=p.suggestedDuration?.match(/(\d+(?:\.\d+)?)\s*(?:[-~～–至到]\s*(\d+(?:\.\d+)?)\s*)?(分钟|小时)/)
      if(!range)return false
      const scale=range[3]==='小时'?60:1
      return minutes>=Number(range[1])*scale&&minutes<=Number(range[2]||range[1])*scale
    })
  }
  const fields=unit.includes(':')||['时','点','点钟'].includes(unit)?['openHours','openingWindows']:
    ['公里','千米','米'].includes(unit)?['walking']:['startDate','summary','visitNote']
  return points.some(p=>fields.some(key=>{
    const fact=JSON.stringify(p[key]??'').replace(/\s+/g,'')
    let offset=fact.indexOf(token)
    while(offset>=0){
      if(!/[\d.]/.test(fact[offset-1]||'')&&!/\d/.test(fact[offset+token.length]||''))return true
      offset=fact.indexOf(token,offset+token.length)
    }
    return false
  }))
}
function inspectProse(value,points,path){
  if(!value)return
  value=value.normalize('NFKC')
  // Traffic estimates remain ephemeral; reject quantitative traffic prose server-side,
  // including alternative units that the general knowledge quantity matcher does not cover.
  for(const clause of value.split(/[，。；,;!?！？\n]/)){
    if(/车程|路程|驾车|自驾|距离|过路费|车费|费用|distance|duration|toll|fare|driv(?:e|ing)|travel time/i.test(clause)){
      check(!/\d|[零一二两三四五六七八九十百千万半]+\s*(?:秒|分|时|米|元)/.test(clause),'hallucination.number',path)
    }
  }
  check(!/(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万半]+)\s*(?:秒钟?|kilometers?|kilometres?|meters?|metres?|minutes?|hours?|seconds?|km|m|s|h|CNY|RMB)(?![a-z])|[¥￥]\s*\d/i.test(value),'hallucination.number',path)
  const names=points.flatMap(p=>[p.name,p.district,p.district?.slice(0,-1)]).filter(Boolean)
  for(const name of [...knowledge.spots,...knowledge.pois].map(p=>p.name).concat(regions)){
    if(value.includes(name))check(names.some(n=>n.includes(name)),'hallucination.reference',path)
  }
  let remaining=value
  for(const name of names.sort((a,b)=>b.length-a.length))remaining=remaining.split(name).join(' ')
  check(!/[\u4e00-\u9fff]{1,16}(镇|村|街|路|餐厅|酒店)(?!线|程)/.test(remaining),'hallucination.place',path)
  const numbers=value.matchAll(/\d{1,2}:\d{2}|(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万半]+)\s*(?:分钟|小时|公里|千米|米|块钱|块|人民币|元|点钟|点|时|天|日|人|晚)|\d{7,}/g)
  for(const match of numbers)check(numberIsGrounded(match,value,points),'hallucination.number',path)
}
function placeCard(point,date){
  const notice=require('./travel-skills').reader.notice(point.id,'openHours',date||new Date(Date.now()+8*3600000).toISOString().slice(0,10))
  const sources=(point.sources||[]).map(({label,url,status})=>({label,status,url:status==='verified'&&/^https:\/\//.test(url)?url:''}))
  if(notice)for(const ref of notice.sources)sources.push({label:ref.title,url:ref.url,status:'verified'})
  if(!sources.some(s=>s.url))sources.push({label:'Go邑整理资料，暂无外部链接',url:'',status:'pending'})
  return {id:point.id,cat:point.cat,name:point.name,district:point.district,summary:point.summary||'',
    ...(notice?.maintenance?{maintenanceAlert:notice.text}:{}),
    openHours:notice?.text||point.openHours||'',suggestedDuration:point.suggestedDuration||'',visitNote:point.visitNote||point.tip||'',
    works:(point.works||[]).map(w=>w.title),address:point.address||'',walking:point.walking??null,ticket:point.ticket??null,
    parking:point.parking??null,location:point.location??null,openingWindows:point.openingWindows??null,
    missing:point.missing||[],unverified:point.unverified||[],sources}
}
function defaultPlanTitle(conditions={},prefs={},span=1,days=[]){
  const districts=[...new Set(days.flatMap(d=>d.items.map(it=>it.district)).filter(Boolean))]
  const area=conditions.regions?.length?conditions.regions.slice(0,2).join('·'):
    (conditions.region&&conditions.region!=='江门全市'?conditions.region:districts.length===1?districts[0]:'江门')
  const theme=conditions.foodOnly?'地道小吃':prefs?.family?'亲子':prefs?.relaxed?'慢游':prefs?.interests?.includes('food')?'美食文化':prefs?.interests?.includes('nature')?'自然休闲':''
  const spanLabel=span===.5?'半日游':span+'日游'
  const title=(area+theme+spanLabel).replace(/市(?=亲子|慢游|地道|美食|自然|\d|半)/,'').replace(/区(?=亲子|慢游|地道|美食|自然|\d|半)/,'')
  return title.slice(0,30)||'江门旅行计划'
}
function validateView(input,pool,conditions={},prefs={},driveMinutes,durations){
  check(input&&Buffer.byteLength(JSON.stringify(input))<=config.viewBytes,'size','view')
  const {layout,slots}=input
  check(Object.keys(input).length===2&&Object.hasOwn(config.slots,layout),'structure','layout')
  schema(slots,config.slots[layout],'slots')
  const points=new Map(),trips=new Map()
  for(const {action,result} of pool){
    if(action==='knowledge.get')for(const p of result.items)points.set(p.id,p)
    if(action==='trip.get')trips.set(result.id,result)
    if(action==='trip.list')for(const t of result.items)if(!trips.has(t.id))trips.set(t.id,t)
  }
  const referenced=new Map()
  function point(id){
    check(points.has(id),'hallucination.reference','slots.id')
    referenced.set(id,points.get(id))
    return points.get(id)
  }
  function owned(id){
    const t=trips.get(id)
    check(t?.role==='owner','hallucination.reference','slots.tripId')
    return t
  }
  const warnings=[],out={},explanations=[]
  let draft=null
  if(layout==='refuse')out.reason=refusals[slots.reason]
  if(layout==='clarify'){
    check(!conditions.clarified&&!conditions[slots.field],'clarify','slots.field')
    ;[out.question,out.options]=questions[slots.field]
    out.field=slots.field
  }
  if(layout==='places'){
    check(slots.ids.length&&new Set(slots.ids).size===slots.ids.length,'structure','slots.ids')
    out.places=slots.ids.map(id=>placeCard(point(id),conditions.startDate))
  }
  if(layout==='trip'){
    const trip=owned(slots.tripId)
    out.trip={id:trip.id,name:trip.name,startDate:trip.startDate,version:trip.version,days:trip.days.length}
    for(const {action,args,result} of pool){
      if(args.tripId!==trip.id)continue
      if(action==='bill.list')out.bills={totalCents:result.summary.totalCents,count:result.summary.count}
      if(action==='packing.list')out.packing={checked:result.summary.checked,count:result.summary.count}
    }
  }
  if(layout==='plan'){
    const span=conditions.span??slots.days.length
    check([.5,1,2,3].includes(span)&&slots.days.length===Math.ceil(span),'rules','slots.days')
    const days=slots.days.map((stops,i)=>{
      check(stops.length>0&&new Set(stops.map(s=>s.id)).size===stops.length,'rules','slots.days')
      const items=stops.map(stop=>{
        const p=point(stop.id)
        check(rules.allowsVisit(p,stop.period,prefs),'rules','slots.days')
        if(conditions.foodOnly)check(p.cat==='food','rules','slots.days')
        if(stop.note)explanations.push([stop.note,[p],'slots.days.note'])
        const spec=conditions.schedule
        const lock=spec?.visits?.find(v=>v.name===p.name||v.name===p.id)
        const duration=durations?.get(p.id)??visitDuration(p,lock?.durationMinutes??spec?.visitMinutes,stop.durationMinutes)
        return {poiId:p.id,spotId:knowledge.spots.some(s=>s.id===p.id)?p.id:'',district:p.district,name:p.name,period:stop.period,
          durationMinutes:duration,note:stop.note||''}
      }).sort((a,b)=>['上午','下午','晚上'].indexOf(a.period)-['上午','下午','晚上'].indexOf(b.period))
      check(rules.allowsDay(items,prefs,conditions.schedule?.dailyMax)&&rules.allowsHalfDay(items,span),'rules','slots.days')
      return {day:i+1,items}
    })
    const autoTitle=defaultPlanTitle(conditions,prefs,span,days)
    draft={title:slots.title||autoTitle,span,days}
    const planning={region:'江门全市',transport:'mixed',...conditions,span,preferences:prefs}
    delete planning.clarified
    delete planning.defaulted
    enrichDraft({draft,warnings},planning,driveMinutes)
    out.days=draft.days.map(day=>({day:day.day,items:day.items.map(item=>({...placeCard(points.get(item.poiId),day.schedule?.date),period:item.period,durationMinutes:item.durationMinutes,note:item.note}))}))
    if(planning.transport==='drive')warnings.push('自驾耗时与停车信息请出发前核实。')
    if(conditions.defaulted)warnings.push('按默认条件生成，可修改。')
    out.startDate=planning.startDate||null
  }
  if(['places','plan','trip'].includes(layout)){
    const facts=[...referenced.values(),...(out.trip?[out.trip]:[])]
    for(const [value,items,path] of [...explanations,[slots.title,facts,'slots.title'],[slots.description,facts,'slots.description']])inspectProse(value,items,path)
    out.title=slots.title||out.trip?.name||draft?.title||({plan:'江门旅行计划',places:'地点推荐'})[layout]
    if(slots.title)out.aiTitle=true
    out.description=slots.description||''
    out.warnings=warnings
    const actions=[]
    for(const candidate of slots.actions||[]){
      const {kind,id,tripId,day,index}=candidate
      if(kind==='save'){check(!!draft,'action','slots.actions');continue}
      if(kind==='spot'){check(referenced.get(id)?.cat==='spot','action','slots.actions');actions.push({kind,id});continue}
      const trip=owned(tripId)
      if(kind==='trip'){actions.push({kind,tripId});continue}
      check(Number.isInteger(day)&&day>=1&&day<=trip.days.length,'action','slots.actions.day')
      if(kind==='add'){
        check(referenced.has(id),'action','slots.actions.id')
        const p=points.get(id)
        actions.push({kind,tripId,day,version:trip.version,item:{name:p.name,poiId:id,spotId:p.cat==='spot'?id:'',period:'未定',note:''}})
      }else{
        check(Number.isInteger(index)&&index>=0&&index<trip.days[day-1].items.length,'action','slots.actions.index')
        const item=trip.days[day-1].items[index]
        actions.push({kind,tripId,day,index,version:trip.version,name:item.name})
      }
    }
    out.actions=draft?[{kind:'save'},...actions]:actions
  }
  const view={layout,slots:out,knowledgeVersion:knowledge.version}
  check(Buffer.byteLength(JSON.stringify(view))<=config.viewBytes,'size','view')
  return {view,draft}
}
module.exports={validateView,placeCard,inspectProse,validatePlanSlots:slots=>schema(slots,config.slots.plan,'slots')}
