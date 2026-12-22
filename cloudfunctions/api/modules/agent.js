const config=require('../agent.config')
const {object,text,integer,fail}=require('../shared/validation')
const {preferences}=require('../shared/ai-content')
const {collectModel}=require('../shared/planning')
const skills=require('../shared/travel-skills')
const agentSkills=require('../shared/skills')
const feedback=require('../shared/agent-feedback')
const intent=require('../shared/agent-intent')
const stops=require('../shared/draft-stops')
const {generationPlanner}=require('../shared/multiday-plan')
const {assessDrive,endpoint,resource}=require('../shared/drive-audit')
const {knowledge}=require('../shared/knowledge-context')
const {validateView}=require('../shared/agent-view')
const memory=require('../shared/agent-memory')
const charge=require('../shared/ai-quota')
const hash=require('../shared/hash')
const handlers=Object.assign(Object.create(null),require('./knowledge'),require('./rules'),require('./trips'),require('./entries'),require('./maps'))
const providerErrors=['AI_UNAVAILABLE','AI_TIMEOUT','AI_BUSY','AI_FAILED','AI_INVALID_OUTPUT']
const errorResult=(reason,conditions)=>validateView({layout:'refuse',slots:{reason}},[],conditions)
const publicSession=(state,model,answerId)=>({answerId,version:state.version,modelAvailable:!!model,agentAvailable:!!model&&model.supportsTools!==false,planning:state.planning??null,
  messages:state.messages.map(({fingerprint,...item})=>item),...(state.archives?.length?{archives:state.archives}:{}),knowledgeVersion:knowledge.version})
const {bounded}=intent
async function readTool(name,args,context){
  if(!Object.hasOwn(config.names,name))fail('FORBIDDEN')
  const action=config.names[name]
  if(!args||typeof args!=='object'||Array.isArray(args))fail('INVALID_INPUT')
  let data=args,version
  if(action==='route.drive'){
    object(args,['fromId','toId'])
    const points=[...knowledge.spots,...knowledge.pois]
    const resolve=id=>{
      const key=text(id,80),point=points.find(p=>p.id===key)||resource(key)
      if(point?.id!==key)fail('INVALID_INPUT')
      return endpoint({name:point.name,poiId:point.id})
    }
    const from=resolve(args.fromId),to=resolve(args.toId)
    if(!from.location||!to.location)return {action,args,result:{status:'unverified',reason:'MAP_COORDINATES_UNVERIFIED'}}
    const result=await handlers[action]({...context,data:{from:from.location,to:to.location}})
    if(from.transfer||to.transfer)result.roadAccess=[from,to].filter(p=>p.transfer).map(p=>({name:p.name,via:p.roadName,note:p.transfer}))
    return {action,args,result}
  }
  if(action==='trip.list')data={...args,scope:'owned'}
  if(['trip.get','bill.list','packing.list'].includes(action)){
    const tripId=action==='trip.get'?args.id:args.tripId
    const trip=await handlers['trip.get']({...context,data:{id:tripId}})
    if(trip.role!=='owner')fail('FORBIDDEN')
    version=trip.version
    if(action==='trip.get'){object(args,['id']);return {action,args:data,result:trip,version}}
  }
  const result=await handlers[action]({...context,data})
  return {action,args:data,result,version}
}
function detect(message,last,prefs,planningRequest,decision){
  const follow=last?.agentView?.layout==='clarify'
  const previous=follow?last.agentConditions:undefined
  const constraints={...prefs}
  if(previous?.preferences){
    constraints.interests=[...new Set([...previous.preferences.interests,...prefs.interests])]
    for(const key of Object.keys(prefs))if(previous.preferences[key]===true)constraints[key]=true
  }
  const collected=collectModel(previous,decision,{},constraints,'')
  const conditions=collected.conditions
  const regionKnown=conditions.region!=='江门全市'||conditions.regions?.length||decision.fields?.region==='江门全市'||previous?.regionKnown
  conditions.regionKnown=!!regionKnown
  conditions.clarified=!!follow
  if(!regionKnown)delete conditions.region
  if(collected.issues.includes('SPAN_UNSUPPORTED'))return {conditions,immediate:feedback.note(feedback.scope.duration)}
  if(follow){
    if(!conditions.span){conditions.span=1;conditions.defaulted=true}
    if(!regionKnown){conditions.region='江门全市';conditions.regions=['蓬江区','江海区','新会区'];conditions.defaulted=true}
    conditions.transport??='mixed'
  }else if(planningRequest){
    const field=['span','region','transport'].find(key=>!conditions[key])
    if(field)return {conditions,immediate:validateView({layout:'clarify',slots:{field}},[],conditions,prefs)}
  }
  return {conditions}
}
function requestedTripId(message){
  return message.match(/(?:编号|\bID)\s*(?:是|为|[:：])?\s*([a-z\d_-]{1,128})(?![a-z\d_-])/i)?.[1]||
    message.match(/\b[a-f\d]{64}\b/i)?.[0]
}
async function generate(context,state,message,prefs,diagnostics,confirmed,queryOnly=false,tripId,decision,prepare){
  const kind=decision.intent
  const {conditions,immediate}=tripId?{conditions:{preferences:prefs}}:confirmed?{conditions:confirmed}:detect(message,state.messages.at(-1),prefs,!queryOnly,decision)
  if(immediate)return {...immediate,conditions}
  const messages=memory.messages({message,prefs:conditions.preferences,history:state.messages,conditions})
  const pool=[]
  const routeReserve=confirmed?.transport==='drive'?Math.min(14000,config.runMs/3):0
  const remaining=()=>config.runMs-routeReserve-(performance.now()-diagnostics.started)
  let lookupFailure
  const fallback=()=>lookupFailure?feedback.tripLookup(lookupFailure):kind==='trip'
    ?feedback.note('你想查看哪个自己的行程？可以告诉我行程名称，或从“我的行程”打开。')
    :confirmed?stops.localPlan(confirmed,message,prepare):context.data.conversation&&kind==='research'
      ?feedback.note('现有资料不足以核实这个问题。可以补充地点全名或作品名，我再帮你查。')
      :feedback.alternatives(conditions,message)
  let lastFailure
  function recover(code,instruction){
    diagnostics.errors.push(code)
    if(lastFailure===code)return false
    lastFailure=code
    messages.push({role:'user',content:JSON.stringify({feedback:code,instruction})})
    return true
  }
  if(tripId){
    diagnostics.tools.push('trip.get')
    let entry
    try{entry=await bounded(readTool('trip_get',{id:tripId},context),remaining())}
    catch(e){
      lookupFailure=['NOT_FOUND','FORBIDDEN','INVALID_INPUT','AI_TIMEOUT'].includes(e.safeCode)?e.safeCode:'TOOL_FAILED'
      diagnostics.errors.push(lookupFailure)
      messages.push({role:'assistant',content:null,tool_calls:[{id:'lookup_trip',type:'function',function:{name:'trip_get',arguments:JSON.stringify({id:tripId})}}]},
        {role:'tool',tool_call_id:'lookup_trip',content:memory.toolMessage('trip.get',{error:lookupFailure})},
        {role:'user',content:'根据本次行程查询错误，调用 submit_view，选择 assist/trip_lookup，展示对应的继续操作。'})
    }
    if(entry)return validateView({layout:'trip',slots:{tripId,actions:[{kind:'trip',tripId}]}},[entry],conditions,prefs)
  }
  if(!context.model||context.model.supportsTools===false)return fallback()
  while(remaining()>0){
    diagnostics.rounds++
    const timeoutMs=Math.min(config.modelMs,remaining())
    const tools=lookupFailure?config.tools.filter(t=>t.function.name==='submit_view'):config.tools
    let response
    try{response=await bounded(context.model(messages,{tools,tool_choice:'auto',timeoutMs}),timeoutMs)}
    catch(e){
      const code=providerErrors.includes(e.safeCode)?e.safeCode:'AI_FAILED'
      if(remaining()>0&&recover(code,'上一次调用中断。请基于已有查询结果继续，必要时请求补充条件。'))continue
      break
    }
    if(remaining()<=0)break
    for(const key of ['prompt_cache_hit_tokens','prompt_cache_miss_tokens','completion_tokens']){
      const n=response?.usage?.[key]
      if(Number.isSafeInteger(n)&&n>=0)diagnostics.usage[key]=(diagnostics.usage[key]||0)+n
    }
    const batch=response?.toolCalls
    if(lookupFailure&&(!Array.isArray(batch)||batch.length!==1||batch[0]?.function?.name!=='submit_view'))return fallback()
    if(!Array.isArray(batch)||!batch.length){
      if(lastFailure==='missing_view')break
      lastFailure='missing_view'
      diagnostics.failures.push('missing_view')
      messages.push({role:'assistant',content:String(response?.content||'').slice(0,600)},{role:'user',content:'请调用 submit_view 提交符合布局协议的视图。'})
      continue
    }
    if(batch.length>config.perRound||batch.some(c=>typeof c?.id!=='string'||c.id.length>120||c.type!=='function'||typeof c.function?.name!=='string'||typeof c.function.arguments!=='string')){
      if(recover('AI_INVALID_OUTPUT','工具调用格式有误。每批最多三个有效工具，提交结果须单独调用。'))continue
      break
    }
    lastFailure=null
    messages.push({role:'assistant',content:null,tool_calls:batch})
    for(const call of batch){
      if(remaining()<=0)return fallback()
      const name=call.function.name
      const submit=name==='submit_view'
      const action=Object.hasOwn(config.names,name)?config.names[name]:undefined
      diagnostics.tools.push(submit?name:action||'forbidden')
      let content
      try{
        let args
        try{args=JSON.parse(call.function.arguments)}catch{fail('INVALID_INPUT')}
        if(submit){
          const reason=args?.slots?.reason
          if(lookupFailure){
            if(args?.layout==='assist'&&reason==='trip_lookup')return feedback.tripLookup(lookupFailure)
            return fallback()
          }
          if(batch.length===1&&(args.layout==='assist'||args.layout==='refuse'&&['evidence','outside','duration'].includes(reason))){
            if(Object.hasOwn(feedback.scope,reason))return feedback.note(feedback.scope[reason])
            if(['evidence','nearby'].includes(reason))return fallback()
            fail('AI_INVALID_OUTPUT')
          }
          if(batch.length!==1||queryOnly&&['plan','clarify'].includes(args.layout)||confirmed&&!['plan','refuse'].includes(args.layout))fail('AI_INVALID_OUTPUT')
          if(conditions.clarified&&args?.layout==='clarify')fail('AI_INVALID_OUTPUT')
          if(args?.layout==='plan'&&!conditions.clarified){
            const missing=['span','region','transport'].find(key=>!conditions[key])
            if(missing)return {...validateView({layout:'clarify',slots:{field:missing}},[],conditions),conditions}
          }
          const result=await prepare(args,pool,conditions,conditions.preferences)
          if(confirmed?.candidateIds?.length&&result.draft&&!result.draft.days.some(day=>day.items.some(item=>confirmed.candidateIds.includes(item.poiId))))fail('AI_INVALID_OUTPUT')
          return {...result,conditions}
        }
        const entry=await bounded(readTool(name,args,{...context,deadline:performance.now()+remaining()}),remaining())
        pool.push(entry)
        content=memory.toolMessage(action,entry.result,entry.args,entry.version)
      }catch(e){
        if(submit){
          const category=e.category||e.diagnosticCategory||'structure'
          diagnostics.failures.push(category)
          content=JSON.stringify({error:category,path:e.path||'view'})
        }else{
          const code=['FORBIDDEN','NOT_FOUND','INVALID_INPUT','AI_TIMEOUT'].includes(e.safeCode)?e.safeCode:'TOOL_FAILED'
          diagnostics.errors.push(code)
          if(action==='trip.get'&&kind==='trip'&&!pool.some(entry=>entry.action==='trip.get'))lookupFailure=code
          content=memory.toolMessage(action||'forbidden',{error:code})
        }
      }
      messages.push({role:'tool',tool_call_id:call.id,content})
    }
  }
  return fallback()
}
function multilineText(value,max,min=1){
  if(typeof value!=='string')fail('INVALID_INPUT')
  const s=value.replace(/\r\n?/g,'\n').trim()
  if(s.length<min||s.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s))fail('INVALID_INPUT')
  return s
}
function parseVisionContext(raw){
  if(raw===undefined||raw===null)return null
  object(raw,['visionId','spotId','spotName','district','reply','scene'])
  const opt=(v,max)=>{
    if(v===undefined||v===null||v==='')return ''
    return multilineText(v,max)
  }
  const visionId=opt(raw.visionId,80)
  const spotId=opt(raw.spotId,80)
  const spotName=opt(raw.spotName,80)
  const district=opt(raw.district,40)
  const reply=opt(raw.reply,1200)
  const scene=opt(raw.scene,120)
  if(!reply&&!spotName&&!scene)return null
  return {visionId,spotId,spotName,district,reply,scene}
}
async function run(context){
  const {db,userId,requestId,data,model,now,log}=context
  object(data,['message','version','preferences','replyTo','conversation','summaryId','conditions','draftMessageId','visionContext'])
  if(data.conversation!==undefined&&data.conversation!==true)fail('INVALID_INPUT')
  if(data.summaryId!==undefined&&(!data.conversation||!/^[a-f0-9]{64}$/.test(text(data.summaryId,64,64))))fail('INVALID_INPUT')
  if(data.draftMessageId!==undefined&&(!data.conversation||!/^[a-f0-9]{64}$/.test(text(data.draftMessageId,64,64))))fail('INVALID_INPUT')
  if(data.conditions!==undefined&&!data.conversation)fail('INVALID_INPUT')
  if(data.visionContext!==undefined&&!data.conversation)fail('INVALID_INPUT')
  if(data.replyTo!==undefined&&!/^[a-f0-9]{64}$/.test(text(data.replyTo,64,64)))fail('INVALID_INPUT')
  const visionContext=parseVisionContext(data.visionContext)
  const message=multilineText(data.message,1000),version=integer(data.version,0,Number.MAX_SAFE_INTEGER),prefs=preferences(data.preferences)
  const turnId=hash('agent-turn\0'+userId+'\0'+requestId),answerId=hash('agent-answer\0'+turnId)
  const fingerprint=hash(JSON.stringify({message,version,prefs,replyTo:data.replyTo,conversation:data.conversation,summaryId:data.summaryId,conditions:data.conditions,draftMessageId:data.draftMessageId,...(visionContext?{visionContext}:{})}))
  const claim=await db.transaction(async tx=>{
    const state=await tx.get('chat_sessions',userId)||{version:0,messages:[],attempt:0}
    const previous=state.messages.find(item=>item.id===turnId)
    if(previous){if(previous.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT');return {cached:state}}
    const failed=state.agentFailures?.find(r=>r.id===turnId)
    if(failed){
      if(failed.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT')
      fail(failed.code)
    }
    if(data.replyTo&&(state.messages.at(-1)?.id!==data.replyTo||state.messages.at(-1)?.agentView?.layout!=='clarify'))fail('AI_HISTORY_CHANGED')
    if(state.pending?.id===turnId&&state.pending.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT')
    if(state.version!==version)fail('AI_HISTORY_CHANGED')
    if(state.pending?.until>now())fail('AI_BUSY')
    if(data.summaryId&&(state.planning?.status!=='ready'||state.planning.summaryId!==data.summaryId))fail('AI_PLAN_SUMMARY_CHANGED')
    const attempt=(state.attempt||0)+1
    await charge(tx,userId,now)
    await tx.set('chat_sessions',userId,{...state,attempt,pending:{id:turnId,attempt,fingerprint,until:now()+config.leaseMs}})
    return {state,attempt}
  })
  if(claim.cached)return publicSession(claim.cached,model,answerId)
  const current=async tx=>{
    const state=await tx.get('chat_sessions',userId)
    if(state?.version!==version||state.pending?.id!==turnId||state.pending?.attempt!==claim.attempt)fail('AI_HISTORY_CHANGED')
    return state
  }
  const diagnostics={started:performance.now(),rounds:0,tools:[],errors:[],failures:[],usage:{}}
  try{
    const state=claim.state
    const visionEntry=visionContext&&!(visionContext.visionId&&state.messages.some(m=>m.visionContextId===visionContext.visionId))
      ?{
        id:hash('agent-vision-ctx\0'+turnId),
        role:'assistant',
        text:(visionContext.spotName
          ?`【刚刚的识图结果：${visionContext.spotName}${visionContext.district?'（'+visionContext.district+'）':''}】\n`
          :'【刚刚的识图结果】\n')+(visionContext.reply||visionContext.scene),
        ...(visionContext.spotId?{subjectId:visionContext.spotId}:{}),
        ...(visionContext.visionId?{visionContextId:visionContext.visionId}:{}),
        source:'vision_context'
      }
      :null
    const effectiveMessages=visionEntry?[...state.messages,visionEntry]:state.messages
    const effectiveState=visionEntry?{...state,messages:effectiveMessages}:state
    const prior=visionEntry||state.messages.at(-1)
    const choice=prior?.choices?.find(option=>option===message)
    const sessionPlan=state.planning||state.pausedPlanning
    const latest=[...state.messages].reverse().find(m=>m.role==='assistant'&&m.draft&&
      (!sessionPlan?.draftMessageId||m.id===sessionPlan.draftMessageId))
    const previous=sessionPlan||(!latest?.savedTripId&&latest?.draft?.conditions?{conditions:latest.draft.conditions,status:'generated'}:null)
    const oldDistrict=choice?.startsWith('修改条件：游览区域为')&&choice.split('、').at(-1)
    const oldPoint=oldDistrict&&prior.agentView?.slots.places?.find(p=>p.district===oldDistrict)
    const chosen=data.draftMessageId?state.messages.find(m=>m.role==='assistant'&&m.id===data.draftMessageId&&m.draft):null
    if(data.draftMessageId&&!chosen)fail('AI_DRAFT_NOT_FOUND')
    const reviewed=prior?.reviewedDraftMessageId&&state.messages.find(m=>m.id===prior.reviewedDraftMessageId&&m.draft)
    const pendingCard=state.pendingAdd&&state.messages.find(m=>m.id===state.pendingAdd.draftId&&m.draft)
    const active=chosen||reviewed||pendingCard||latest
    // Keep the offer bound to the confirmed planning session, including cards made before this field existed.
    const latestPlaces=state.messages.findLast(m=>m.role==='assistant'&&m.agentView?.layout==='places')
    const offered=previous?.confirmed&&latestPlaces&&
      (previous.offerMessageId?latestPlaces.id===previous.offerMessageId:latestPlaces===prior)?latestPlaces:null
    const recommendation=offered?.agentView?.layout==='places'
      ?offered.agentView.slots.places.map(({id,name,district})=>({id,name,district})):undefined
    const followup=data.conversation&&!data.summaryId&&!data.conditions?skills.researchFollowup(message,effectiveMessages):null
    const decision=data.summaryId||data.conditions?{intent:'plan'}:followup?{intent:'research'}:
      await intent.classify({model,remaining:()=>config.runMs-(performance.now()-diagnostics.started),
        message,recommendation,selectedOption:oldPoint?.name,history:effectiveMessages,planning:previous,card:active,
        pendingAdd:active&&state.pendingAdd?.draftId===active.id?state.pendingAdd:undefined})
    const kind=decision.intent
    const policy=kind==='policy'&&decision.reason
    diagnostics.intent=kind
    diagnostics.skill=agentSkills.selectSkill(kind)
    const tripId=kind==='trip'&&decision.detailOnly===true&&requestedTripId(message)
    const edit=intent.edits.has(kind)
    const formal=kind==='plan'||kind==='research_plan'||kind==='resize'
    const card=chosen||(edit&&(reviewed||!sessionPlan||sessionPlan.status==='generated')?active:null)
    const subject=active?.draft.days.find(day=>day.day===decision.sourceDay)?.items[decision.sourceStop-1]
    const fallbackSubjectId=prior?.role==='assistant'&&!prior.draft?prior.subjectId:null
    const selectedId=subject?.poiId||subject?.spotId||(decision.previousSubject===true?prior?.subjectId:fallbackSubjectId)
    const travelDay=message.match(/20\d{2}-\d{2}-\d{2}/)?.[0]||(decision.asOfToday!==true&&previous?.conditions?.startDate)||new Date(now()+8*3600000).toISOString().slice(0,10)
    const report=data.conversation&&(followup||['research','research_plan','suggest'].includes(kind))
      ?await agentSkills.research.run({
        message,selectedId,travelDay,targets:decision,topic:decision.topic||'summary',
        previousAnswer:prior,explicitPrevious:decision.previousSubject===true,
        history:effectiveMessages,model,
        remaining:()=>config.runMs-(performance.now()-diagnostics.started),
        allowSynthesize:kind!=='research_plan'
      }):null
    if(report?.synthesized)diagnostics.researchSynthesized=true
    let planning,localText,replacement,suggestion,output,confirmedAddition,routeCheck
    const prepare=generationPlanner(context,diagnostics.started+config.runMs)
    const checkRoute=draft=>agentSkills.planning.auditDrive(context,draft,diagnostics.started+config.runMs)
    const outside=kind==='outside'
    if(outside&&!policy)localText=feedback.scope.outside
    if(kind==='review')localText=active?decision.answer:'请打开想评估的行程草稿，我可以按每天的站点、顺序和交通分析。'
    if(kind==='clarify'||kind==='unavailable')localText=decision.answer
    if((data.conversation||edit||kind==='places')&&!data.summaryId&&!policy&&!outside&&!localText){
      const edited=await agentSkills.planning.runEdit({
        kind,card,decision,previous,state,prior,answerId,prepare,checkRoute,formal,
        context,deadline:diagnostics.started+config.runMs
      })
      if(edited){
        ({output,routeCheck,localText,replacement,planning,confirmedAddition}=edited)
      }else if(formal){
        ({planning,localText}=agentSkills.planning.prepareConditions({
          previous,decision,dataConditions:data.conditions,dataPreferences:data.preferences,prefs,answerId,report
        }))
        if(planning.status==='ready'&&localText===prior?.text){
          localText+='（条件与上次一致，请点击「确认生成」查看草稿。）'
        }
      }else if(kind==='places'){
        output=await feedback.recommend({decision,message,prefs,model,diagnostics,prior,
          remaining:()=>config.runMs-(performance.now()-diagnostics.started)})
      }else if(report){
        localText=report.text
        if(kind==='suggest'){
          suggestion=report.candidateIds.slice(0,2).map(id=>skills.reader.read(skills.reader.find('place',id)[0].uri,'L2')).map(({id,name})=>({id,name}))
          const names=suggestion.map(s=>s.name)
          localText+=names.length?'\n游览建议：'+names.join(' → ')+'，出发前请核实开放安排。':'\n当前缺少可用于游览建议的点位依据。'
        }
      }
    }
    if(planning?.status==='clarify'&&previous?.status==='clarify'&&!data.conditions?.restart&&!decision.restart)planning.askInChat=true
    const confirmed=confirmedAddition||(data.summaryId?{...state.planning.conditions,...(state.planning.candidateIds?{candidateIds:state.planning.candidateIds}:{})}:null)
    const legacyTitles=skills.legacyTitles(confirmed)
    if(policy)output=errorResult(policy,{})
    else if(legacyTitles.length>1){
      output=feedback.note('旧摘要把'+legacyTitles.map(t=>'《'+t+'》').join('、')+'记成了一部作品。你想优先体验这些作品的相关地点，还是只去已核准的取景点？')
    }else if(confirmed&&skills.strictWorks(confirmed).length&&!skills.strictWorks(confirmed).some(workId=>skills.reader.relations('filmed_at',{workId,district:confirmed.region==='江门全市'?undefined:confirmed.region}).items.some(r=>skills.reader.permits(workId,r.placeId)))){
      output=await feedback.alternatives(confirmed,message)
    }else if(confirmedAddition)output=await stops.localPlan(confirmed,message,prepare)
    else if(!localText&&!output)output=await generate(context,effectiveState,message,prefs,diagnostics,confirmed,!formal&&!confirmed,tripId,decision,prepare)
    const {view,draft,conditions,choices}=output||{}
    routeCheck=routeCheck||output?.routeCheck
    const routeDraft=kind==='review'?active?.draft:replacement?.draft||draft
    if(routeDraft?.conditions?.transport==='drive'&&!routeCheck)routeCheck=await checkRoute(routeDraft)
    if(kind==='review'&&routeCheck){
      routeCheck.assessment=await assessDrive(model,message,routeDraft,routeCheck,diagnostics.started+config.runMs)
      localText='已核对这份自驾草稿。再次询问可刷新逐段车程。'
    }
    diagnostics.layout=view?.layout||'conversation'
    const description=data.conversation&&kind==='research'&&view?.layout==='places'?view.slots.description:null
    const summary=localText||description||output?.text||view.slots.title||view.slots.question||view.slots.reason
    const toolSources=description?view.slots.places.flatMap(place=>place.sources)
      .filter(source=>source.status==='verified'&&source.url):[]
    const sources=report?.sources||[...new Map(toolSources.map(source=>[source.url,source])).values()]
    const guide=kind==='research'&&report?.subjectId?knowledge.spots.find(spot=>spot.id===report.subjectId):null
    const filmDraft=replacement?.draft||draft
    const theme=filmDraft?.conditions?.filmTheme
    const stopsInDraft=new Set(filmDraft?.days.flatMap(d=>d.items.map(s=>s.poiId||s.spotId)))
    const filmNotes=theme?skills.filmEvidence(theme).map(({title,places})=>{
      const used=places.filter(p=>stopsInDraft.has(p.id))
      return '《'+title+'》：'+(used.length?used.map(p=>p.name+'（'+(p.status==='verified'?'取景已核准':'取景线索待核准')+'）').join('、'):places.length?'本次未排入相关点位。':'当前暂无相关取景资料。')
    }):[]
    return await db.transaction(async tx=>{
      const state=await current(tx)
      const answer={id:answerId,role:'assistant',text:[summary,...filmNotes].join('\n'),...(view?{agentView:view}:{}),draft:replacement?.draft||draft||null,knowledgeVersion:knowledge.version,
        ...(kind==='review'&&active?{reviewedDraftMessageId:active.id}:{}),
        ...(report?.subjectId?{subjectId:report.subjectId}:{}),
        links:guide?[{spotId:guide.id,label:guide.name}]:[],sources,warnings:view?.slots.warnings||output?.warnings||[],...(choices?.length?{choices}:{}),...(report?.maintenanceAlert?{maintenanceAlert:report.maintenanceAlert}:{})}
      if(suggestion?.length){
        answer.agentView={layout:'research',knowledgeVersion:knowledge.version,slots:{title:'资料与游览建议',answer:report.text,suggestion,sources:report.sources}}
      }
      if(view?.layout==='clarify')answer.agentConditions=conditions
      const prefix=visionEntry&&!(visionEntry.visionContextId&&state.messages.some(m=>m.visionContextId===visionEntry.visionContextId))?[visionEntry]:[]
      const messages=[...state.messages,...prefix,{id:turnId,role:'user',text:message,fingerprint},answer].slice(-50)
      const next={...state,version:version+1,messages,pending:null}
      delete next.pendingAdd
      if(kind==='clarify'&&decision.pendingAction==='add'&&active&&!active.savedTripId&&!active.draft.target){
        next.pendingAdd={draftId:active.id,addCount:decision.addCount??(active.id===state.pendingAdd?.draftId?state.pendingAdd?.addCount:undefined)??1}
      }
      if(planning){next.planning=planning;delete next.pausedPlanning}
      else if(data.conversation&&!confirmed&&kind!=='unavailable'&&['clarify','ready'].includes(state.planning?.status)){
        next.pausedPlanning=state.planning
        next.planning=null
      }
      if(confirmed&&choices?.length&&!draft)next.planning={...(planning||state.planning),confirmed:true,...(view?.layout==='places'?{offerMessageId:answerId}:{})}
      if(offered&&!previous.offerMessageId){
        const pending=next.planning||next.pausedPlanning
        if(pending?.confirmed&&pending.summaryId===previous.summaryId)pending.offerMessageId=offered.id
      }
      if(answer.draft&&(confirmed||edit||replacement||kind==='adopt_places')){
        next.planning={status:'generated',...(answer.draft.conditions?{conditions:answer.draft.conditions}:{}),draftMessageId:answerId,
          ...(kind==='add'&&!decision.pointName?{autoSelect:true}:{})}
        delete next.pausedPlanning
      }
      await tx.set('chat_sessions',userId,next)
      const session=publicSession(next,model,answerId)
      if(routeCheck)session.routeCheck={answerId,text:routeCheck.text,...(routeCheck.assessment?{assessment:routeCheck.assessment}:{}),expiresAt:now()+300000}
      return session
    })
  }catch(error){
    diagnostics.errors.push(providerErrors.includes(error.safeCode)?error.safeCode:'RUN_FAILED')
    try{
      await db.transaction(async tx=>{
        const state=await current(tx)
        const failure={id:turnId,fingerprint,code:providerErrors.includes(error.safeCode)?error.safeCode:'AI_FAILED'}
        await tx.set('chat_sessions',userId,{...state,pending:null,agentFailures:[...(state.agentFailures||[]),failure].slice(-50)})
      })
    }catch{}
    throw error
  }finally{
    const {started,...metadata}=diagnostics
    try{log('agent diagnostic',{requestId,elapsedMs:Math.round(performance.now()-started),...metadata})}catch{}
  }
}
module.exports={'agent.run':run}
