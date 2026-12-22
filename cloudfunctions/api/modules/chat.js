const hash=require('../shared/hash')
const {fail,object,integer,dateInput,routeInput}=require('../shared/validation')
const {requireReadable,requireOwner}=require('../shared/permissions')
const content=require('../shared/ai-content')
const skills=require('../shared/travel-skills')
const agentSkills=require('../shared/skills')
const semantic=require('../shared/agent-intent')
const stops=require('../shared/draft-stops')
const {auditDrive,assessDrive,optimizeDrive}=require('../shared/drive-audit')
const {replyTimeout}=require('../shared/ai-model')
const {collectModel,describe}=require('../shared/planning')
const itinerary=require('../shared/itinerary')
const {knowledge}=require('../shared/knowledge-context')
const trips=require('./trips')
const spotIds=()=>new Set(knowledge.spots.map(s=>s.id))
const empty=()=>({version:0,messages:[],pending:null,attempt:0})
const view=(state,model)=>({version:state.version,messages:state.messages.map(({fingerprint,...message})=>message),...(state.archives?.length?{archives:state.archives}:{}),modelAvailable:!!model,agentAvailable:!!model&&model.supportsTools!==false,planning:state.planning??null})
function id(value){if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))fail('INVALID_INPUT');return value}
async function owner(tx,userId,tripId){
  const trip=await tx.get('trips',tripId);requireReadable(userId,trip,null);requireOwner(userId,trip);return trip
}
function editScope(target,selection){
  if(!target){
    if(selection!==undefined)fail('INVALID_INPUT')
    return null
  }
  if(!selection)fail('AI_EDIT_SCOPE_REQUIRED')
  object(selection,['baseVersion','day','itemIndex'])
  if(integer(selection.baseVersion,1,Number.MAX_SAFE_INTEGER)!==target.version)fail('CONFLICT')
  const day=integer(selection.day,1,target.days.length),items=target.days[day-1].items
  const itemIndex=selection.itemIndex===undefined ? undefined : integer(selection.itemIndex,1,items.length)
  if(itemIndex&&items[itemIndex-1].place)fail('AI_EDIT_CONTAINS_USER_PLACES')
  return itemIndex===undefined ? {baseVersion:target.version,day} : {baseVersion:target.version,day,itemIndex}
}
async function history({db,userId,data,model,visionModel,speechService}){
  object(data,[])
  return {...view(await db.get('chat_sessions',userId)||empty(),model),visionAvailable:!!visionModel,speechAvailable:!!speechService}
}
function buildArchive(state,visionSummary,now){
  const items=[]
  const seenVision=new Set()
  if(Array.isArray(visionSummary)){
    for(const row of visionSummary.slice(0,12)){
      if(!row||!['user','assistant'].includes(row.role)||typeof row.text!=='string'||!row.text.trim())continue
      if(typeof row.visionId==='string'&&row.visionId)seenVision.add(row.visionId)
      items.push({role:row.role,text:row.text.trim().slice(0,500)})
    }
  }
  for(const m of (state.messages||[]).slice(-30)){
    if(!m||!m.text)continue
    if(m.source==='vision_context'&&m.visionContextId&&seenVision.has(m.visionContextId))continue
    items.push({role:m.role,text:String(m.text).trim().slice(0,500)})
  }
  const bounded=items.slice(-30)
  if(!bounded.length)return null
  const firstUser=bounded.find(m=>m.role==='user')||bounded[0]
  const lastReply=[...bounded].reverse().find(m=>m.role==='assistant')
  const bj=new Date(now()+8*3600000)
  const pad=n=>String(n).padStart(2,'0')
  const timeText=`${bj.getUTCMonth()+1}/${bj.getUTCDate()} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`
  return {
    id:'arc-'+now(),
    timeText,
    title:firstUser.text.slice(0,40)||'旅行对话',
    preview:(lastReply?.text||'').slice(0,90),
    items:bounded
  }
}
async function reset({db,userId,requestId,data,model,now}){
  object(data,['keepArchive','visionSummary'])
  if(data.keepArchive!==undefined&&typeof data.keepArchive!=='boolean')fail('INVALID_INPUT')
  if(data.visionSummary!==undefined&&(!Array.isArray(data.visionSummary)||data.visionSummary.length>12))fail('INVALID_INPUT')
  const resetId=hash('chat-reset\0'+userId+'\0'+requestId)
  return db.transaction(async tx=>{
    const state=await tx.get('chat_sessions',userId)||empty()
    if(await tx.get('chat_resets',resetId))return view(state,model)
    let archives=[]
    if(data.keepArchive===true){
      const entry=buildArchive(state,data.visionSummary,now)
      archives=[...(entry?[entry]:[]),...(state.archives||[])].slice(0,10)
    }
    const next={...empty(),version:state.version+1,...(archives.length?{archives}:{})}
    await tx.set('chat_sessions',userId,next)
    // No chat content: retain this boundary so a lost reset response cannot
    // delete messages created after the original reset completed.
    await tx.set('chat_resets',resetId,{userId,createdAt:now()})
    return view(next,model)
  })
}
async function boundedModel(model,messages){
  let timer
  try{return await Promise.race([model(messages),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error('timeout'),{safeCode:'AI_TIMEOUT'})),replyTimeout())})])}
  finally{clearTimeout(timer)}
}
async function send({db,userId,requestId,data,model,maps,now,log=()=>{}},confirm=false,blindbox=false){
  const report=(stage,attempt,error)=>{
    const categories=['structure','content','references','itinerary','region','opening']
    const codes=['AI_UNAVAILABLE','AI_TIMEOUT','AI_BUSY','AI_FAILED','AI_INVALID_OUTPUT']
    try{log('ai diagnostic',{requestId,action:confirm?'chat.plan':'chat.send',stage,attempt,
      code:codes.includes(error?.safeCode)?error.safeCode:'AI_FAILED',
      category:stage==='provider'?'provider':categories.includes(error?.diagnosticCategory)?error.diagnosticCategory:'itinerary'})}catch(_){}
  }
  object(data,confirm?(blindbox?['version','summaryId','reuse']:['version','summaryId']):['message','version','preferences','tripId','draftMessageId','editScope','intent','conditions'])
  if(!confirm&&(typeof data.message!=='string'||!data.message.trim()||data.message.length>1000||/[\u0000-\u0008\u000b-\u001f]/.test(data.message)))fail('INVALID_INPUT')
  if(blindbox&&data.reuse!==undefined&&typeof data.reuse!=='boolean')fail('INVALID_INPUT')
  const intent=data.intent
  if(intent!==undefined&&!['ask','plan'].includes(intent))fail('INVALID_INPUT')
  if(intent!=='plan'&&data.conditions!==undefined)fail('INVALID_INPUT')
  const message=confirm?'按已确认的出游条件生成行程':data.message.trim()
  const version=integer(data.version,0,Number.MAX_SAFE_INTEGER),summaryId=confirm?id(data.summaryId):undefined
  const prefs=content.preferences(data.preferences),tripId=data.tripId===undefined||data.tripId===''?'':id(data.tripId)
  const draftMessageId=data.draftMessageId===undefined||data.draftMessageId===''?'':id(data.draftMessageId)
  if(intent&&(tripId||draftMessageId||data.editScope!==undefined))fail('INVALID_INPUT')
  const turnId=hash('chat-turn\0'+userId+'\0'+requestId),answerId=hash('chat-answer\0'+turnId)
  const fingerprint=hash(JSON.stringify({message,prefs,tripId,...(blindbox?{blindbox:true,...(data.reuse?{reuse:true}:{})}:{}),...(draftMessageId?{draftMessageId}:{}),editScope:data.editScope,intent,conditions:data.conditions,summaryId}))
  const record=(state,answer)=>({...state,version:version+1,pending:null,messages:[...state.messages,
    {id:turnId,role:'user',text:message,fingerprint},{id:answerId,role:'assistant',...answer}].slice(-50)})
  const claim=await db.transaction(async tx=>{
    const state=await tx.get('chat_sessions',userId)||empty()
    const previous=state.messages.find(m=>m.id===turnId)
    if(previous){if(previous.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT');return {cached:state}}
    if(state.version!==version)fail('AI_HISTORY_CHANGED')
    if(state.pending&&state.pending.until>now())fail('AI_BUSY')
    const reference=draftMessageId?state.messages.find(m=>m.id===draftMessageId&&m.role==='assistant'&&m.draft):null
    if(draftMessageId&&!reference)fail('AI_DRAFT_NOT_FOUND')
    if(reference&&(reference.savedTripId||reference.draft.target?.id||'')!==tripId)fail('AI_DRAFT_CHANGED')
    if(confirm&&(!state.planning||state.planning.status!=='ready'||state.planning.summaryId!==summaryId))fail('AI_PLAN_SUMMARY_CHANGED')
    if(blindbox&&state.planning.conditions.span!==1)fail('INVALID_INPUT')
    if(!model&&!blindbox&&!data.conditions)fail('AI_UNAVAILABLE')
    const target=tripId?await owner(tx,userId,tripId):null,attempt=state.attempt+1
    const scope=editScope(target,data.editScope)
    await tx.set('chat_sessions',userId,{...state,attempt,pending:{id:turnId,attempt,until:now()+50000}})
    return {state,target,scope,attempt,reference,draft:reference?.draft,conditions:confirm?state.planning.conditions:null}
  })
  if(claim.cached)return view(claim.cached,model)
  const current=async tx=>{
    const state=await tx.get('chat_sessions',userId)
    if(!state||state.version!==version||state.pending?.id!==turnId||state.pending.attempt!==claim.attempt)fail('AI_HISTORY_CHANGED')
    return state
  }
  const charge=()=>db.transaction(async tx=>{
    await current(tx)
    await require('../shared/ai-quota')(tx,userId,now)
  })
  try{
    const history=claim.state.messages
    const prior=claim.reference||history.findLast(m=>m.role==='assistant'&&m.draft)
    const card=claim.target?{savedTripId:tripId,draft:{title:claim.target.name,span:claim.target.days.length,
      conditions:claim.target.planning,days:claim.target.days.map((d,i)=>({...d,day:i+1}))}}:prior
    const started=performance.now()
    const followup=claim.target&&!confirm&&!data.conditions?skills.researchFollowup(message,history):null
    const decision=confirm||data.conditions?{intent:'plan'}:followup||intent==='ask'?{intent:'research'}:
      await semantic.classify({model,remaining:()=>24000-(performance.now()-started),message,history,card,planning:claim.state.planning})
    const kind=decision.intent
    const editDay=claim.scope?.day
    if(kind==='replace'&&editDay&&!claim.scope.itemIndex&&
       (decision.sourceDay??editDay)===editDay&&claim.target.days[editDay-1].items[decision.sourceStop-1]?.place){
      fail('AI_EDIT_CONTAINS_USER_PLACES')
    }
    const priorSpan=card?.draft.span||claim.state.planning?.conditions?.span
    const span=claim.conditions?.span??(kind==='resize'||decision.restart===true||!priorSpan?decision.totalDays:priorSpan)
    const constraints=claim.conditions?.preferences??prefs
    const planningRequest=['plan','resize','research_plan'].includes(kind)
    const allowDraft=planningRequest||semantic.edits.has(kind)
    let answer,planning,routeCheck
    const checkRoute=draft=>auditDrive({db,userId,maps,now},draft,started+45000)
    const subject=card?.draft.days.find(day=>day.day===decision.sourceDay)?.items[decision.sourceStop-1]
    const lastReply=history.at(-1)
    const fallbackSubjectId=lastReply?.role==='assistant'&&!lastReply.draft?lastReply.subjectId:null
    const selectedId=subject?.poiId||subject?.spotId||(decision.previousSubject?lastReply?.subjectId:fallbackSubjectId)
    const travelDay=message.match(/20\d{2}-\d{2}-\d{2}/)?.[0]||
      (decision.asOfToday!==true&&claim.target?.days[editDay-1]?.date)||new Date(now()+8*3600000).toISOString().slice(0,10)
    const research=claim.target&&kind==='research'?await agentSkills.research.run({
      message,selectedId,travelDay,targets:decision,topic:decision.topic||'summary',
      previousAnswer:lastReply,explicitPrevious:decision.previousSubject===true,
      history,model,remaining:()=>24000-(performance.now()-started)
    }):null
    if(research){
      const guide=knowledge.spots.find(spot=>spot.id===research.subjectId)
      answer={text:research.text,draft:null,links:guide?[{spotId:guide.id,label:guide.name}]:[],sources:research.sources,warnings:[],
        ...(research.subjectId?{subjectId:research.subjectId}:{}),...(research.maintenanceAlert?{maintenanceAlert:research.maintenanceAlert}:{})}
    }else if(['review','clarify','unavailable','outside','policy'].includes(kind)){
      const text=kind==='policy'?require('../shared/agent-view').validateView({layout:'refuse',slots:{reason:decision.reason}},[]).view.slots.reason:
        kind==='outside'?require('../shared/agent-feedback').scope.outside:decision.answer
      answer={text,draft:null,links:[],sources:[],warnings:[]}
    }else if(kind==='replan_around'){
      const result=await require('../shared/replan-around')(card,decision,{db,userId,maps,now},started+45000)
      routeCheck=result.routeCheck
      answer={text:result.text,draft:result.draft||null,links:[],sources:[],warnings:[],...(result.view?{agentView:result.view}:{})}
    }else if(kind==='optimize_route'){
      const result=await optimizeDrive(card,decision.days,checkRoute)
      routeCheck=result.check
      answer={text:result.text,draft:result.draft||null,links:[],sources:[],warnings:[],...(result.view?{agentView:result.view}:{})}
    }else if(!claim.target&&semantic.edits.has(kind)){
      const selected=card?.draft.days.find(d=>d.day===decision.sourceDay)?.items[decision.sourceStop-1]
      const result=!card?null:kind==='fill_period'?await stops.fillPeriod(card,decision):kind==='add'?await stops.append(decision,card):
        kind==='replace'?(selected&&require('../shared/replace-draft-stop')(card,selected)):await stops.editPosition(card,decision)
      answer={text:result?.text||'请选择需要修改的草稿和站点。',draft:result?.draft||null,links:[],sources:[],warnings:[],...(result?.view?{agentView:result.view}:{})}
    }else if(!confirm&&intent==='plan'&&planningRequest){
      planning=collectModel(claim.state.planning?.conditions||prior?.draft.conditions,decision,data.conditions,data.preferences,answerId)
      answer={text:describe(planning),draft:null,links:[],sources:[],warnings:[]}
    }else if(blindbox){
      await charge()
      const previous=[...claim.state.messages].reverse().find(m=>m.draft?.source==='blindbox')
      answer=require('../shared/blindbox').draw(claim.conditions,previous?.draft,undefined,!!data.reuse)
    }else if(intent!=='ask'&&!claim.target&&planningRequest&&span!=null&&![.5,1,2,3].includes(span))answer={text:'目前支持半天、1 天、2 天或 3 天，最多规划 3 天。是否调整到其中一种时长？',draft:null,links:[],sources:[],warnings:[],knowledgeVersion:knowledge.version}
    else{
      const messages=[{role:'system',content:content.prompt(constraints,claim.target,claim.draft,claim.scope,claim.conditions,!allowDraft)},...claim.state.messages.slice(-10).map(m=>({role:m.role,content:m.role==='assistant'?content.modelContextJSON({text:m.text.slice(0,1000),draft:m.draft}):m.text})),{role:'user',content:message}]
      for(let attempt=0;attempt<2;attempt++){
        await charge()
        let raw
        try{raw=await boundedModel(model,messages)}catch(e){report('provider',attempt+1,e);if(e.safeCode)throw e;fail('AI_FAILED')}
        try{
          answer=content.validate(raw,constraints,claim.target,span,claim.scope,allowDraft)
          if(answer.draft?.before?.some(item=>item.place)){
            const route=editedRoute(claim.target,claim.scope,answer.draft.days[0].items)
            routeInput(route,spotIds(),itinerary.poiIds)
          }
          if(claim.conditions&&answer.draft)itinerary.enrichDraft(answer,claim.conditions)
          else if(claim.conditions&&answer.kind==='answer')fail('AI_INVALID_OUTPUT')
          break
        }
        catch(e){
          report('validation',attempt+1,e)
          if(attempt)throw e
          messages.push({role:'assistant',content:typeof raw==='string'?raw.slice(0,3000):''},{role:'user',content:'上次输出未通过校验。请严格按系统JSON格式、资料ID、天数、每天点位数、时段及偏好限制重新生成一次；无法满足就返回unsupported。'})
        }
      }
    }
    const routeDraft=kind==='review'?card?.draft:answer.draft
    if(!blindbox&&(kind==='review'||planningRequest)&&!routeCheck&&routeDraft?.conditions?.transport==='drive')routeCheck=await checkRoute(routeDraft)
    if(kind==='review'&&routeCheck){
      routeCheck.assessment=await assessDrive(model,message,routeDraft,routeCheck,started+45000)
      answer.text='已核对这份自驾草稿。再次询问可刷新逐段车程。'
    }
    return await db.transaction(async tx=>{
      const state=await current(tx)
      if(claim.target){const target=await owner(tx,userId,tripId);if(target.version!==claim.target.version)fail('CONFLICT')}
      const next=record(state,answer)
      if(planning)next.planning=planning
      if(!claim.target&&answer.draft&&semantic.edits.has(kind))next.planning={status:'generated',conditions:answer.draft.conditions||{},draftMessageId:answerId}
      if(confirm&&answer.draft)next.planning={...state.planning,status:'generated',draftMessageId:answerId}
      await tx.set('chat_sessions',userId,next)
      const result=view(next,model)
      if(routeCheck)result.routeCheck={answerId,text:routeCheck.text,...(routeCheck.assessment?{assessment:routeCheck.assessment}:{}),expiresAt:now()+300000}
      return result
    })
  }catch(error){
    try{await db.transaction(async tx=>{const state=await current(tx);await tx.set('chat_sessions',userId,{...state,pending:null})})}catch(_){}
    throw error
  }
}
// Older Agent drafts also put nearby, non-narrated POIs in spotId.
const routeItems=(items,keepPoiId=true)=>items.map(({name,spotId,poiId,note,period,durationMinutes,kind,place,meal,plannedArrival})=>({name,
  spotId:poiId&&spotId===poiId&&!spotIds().has(poiId)&&itinerary.poiIds.get(poiId)===name?'':spotId,...(keepPoiId&&poiId?{poiId}:{}),note,period,durationMinutes,
  ...(kind?{kind}:{}),...(place?{place}:{}),...(meal?{meal}:{}),...(plannedArrival?{plannedArrival}:{})}))
function editedRoute(target,scope,replacement){
  const days=target.days.map(({schedule,date,...day})=>({...day,items:routeItems(day.items)}))
  const items=routeItems(replacement,!!target.planning)
  if(scope.itemIndex)days[scope.day-1].items[scope.itemIndex-1]=items[0]
  else days[scope.day-1].items=items
  return {name:target.name,city:target.city,startDate:target.startDate,days,...(target.routeSchema?{routeSchema:target.routeSchema}:{})}
}
async function save(context){
  const {db,userId,data,model}=context
  object(data,['messageId','startDate'])
  const messageId=id(data.messageId),requestId='draft-'+messageId
  const prepared=await db.transaction(async tx=>{
    const state=await tx.get('chat_sessions',userId),message=state?.messages.find(m=>m.id===messageId&&m.role==='assistant')
    if(!message?.draft)fail('NOT_FOUND')
    if(message.savedTripId)return {savedTripId:message.savedTripId}
    const draft=message.draft
    let route,target,planningDays
    if(draft.target){
      target=await owner(tx,userId,draft.target.id)
      if(target.version!==draft.target.version&&target.lastMutation?.requestId!==requestId)fail('CONFLICT')
      const scope=editScope({...target,version:draft.target.version},draft.scope),[replacement]=draft.days
      if(draft.days.length!==1||replacement.day!==scope.day||scope.itemIndex&&replacement.items.length!==1)fail('AI_INVALID_OUTPUT')
      route=editedRoute(target,scope,replacement.items)
    }else{
      const agreedDate=draft.conditions?.startDate
      if(agreedDate&&data.startDate!==undefined&&data.startDate!==agreedDate)fail('AI_PLAN_DATE_CONFLICT')
      const startDate=dateInput(message.saveDate||agreedDate||data.startDate)
      if(message.saveDate&&data.startDate!==undefined&&data.startDate!==message.saveDate)fail('IDEMPOTENCY_CONFLICT')
      route={name:draft.title,city:'江门',startDate,days:draft.days.map(day=>({items:routeItems(day.items,!!draft.conditions)}))}
      const checked=routeInput(route,spotIds(),itinerary.poiIds)
      if(draft.conditions){
        // Reuse the server's validated visit times for the same date and facts.
        // Recalculating with a generic travel reserve can reject a measured route.
        const previous=checked.days.map((day,i)=>{
          const schedule=draft.days[i].schedule
          if(!schedule?.meals||schedule.knowledgeVersion!==knowledge.version)return null
          if(!agreedDate&&schedule.date===null){
            const dated=itinerary.datedSchedule(day,schedule,itinerary.dateFor(startDate,i))
            return dated?{...day,schedule:dated}:null
          }
          return {...day,schedule}
        })
        planningDays=itinerary.scheduleRoute(checked.days,draft.conditions,startDate,previous)
        if(itinerary.hasConflict(planningDays))fail('AI_PLAN_DATE_CONFLICT')
      }
      if(!message.saveDate){message.saveDate=startDate;await tx.set('chat_sessions',userId,state)}
    }
    return {route,target:draft.target,conditions:draft.conditions,planningDays}
  })
  if(prepared.savedTripId)return {trip:await trips['trip.get']({...context,data:{id:prepared.savedTripId}}),history:await history({...context,data:{}})}
  const action=prepared.target?'trip.update':'trip.create'
  const trip=await trips[action]({...context,requestId,planningConditions:prepared.conditions,planningDays:prepared.planningDays,data:prepared.target?{id:prepared.target.id,expectedVersion:prepared.target.version,route:prepared.route}:prepared.route})
  const result=await db.transaction(async tx=>{
    const state=await tx.get('chat_sessions',userId)||empty(),message=state.messages.find(m=>m.id===messageId)
    if(message){message.savedTripId=trip.id;await tx.set('chat_sessions',userId,state)}
    return view(state,model)
  })
  return {trip,history:result}
}
module.exports={'chat.history':history,'chat.reset':reset,'chat.send':send,'chat.plan':context=>send(context,true),'chat.blindbox':context=>send(context,true,true),'chat.save':save}
