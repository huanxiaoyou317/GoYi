const {collect,collectModel,describe}=require('../planning')
const stops=require('../draft-stops')
const feedback=require('../agent-feedback')
const {auditDrive,assessDrive,optimizeDrive}=require('../drive-audit')

const intents=new Set([
  'plan','research_plan','resize','places','review',
  'adopt_places','replan_around','optimize_route','fill_period','move','remove','replace','add'
])

const handles=kind=>intents.has(kind)

async function runEdit({kind,card,decision,previous,state,prior,answerId,prepare,checkRoute,formal,context,deadline}){
  const adding=kind==='add'
  if(kind==='adopt_places'){
    return {output:await stops.adoptPlaces(previous.conditions,decision.placeIds,prepare)}
  }
  if(kind==='replan_around'){
    return {output:await require('../replan-around')(card,decision,context,deadline)}
  }
  if(kind==='optimize_route'){
    const output=await optimizeDrive(card,decision.days,checkRoute)
    return {output,routeCheck:output.check,localText:output.text}
  }
  if(kind==='fill_period'){
    return {output:card?await stops.fillPeriod(card,decision,context,deadline):feedback.note('请打开要补充时段的草稿，再告诉我需要安排哪几天。')}
  }
  if(kind==='move'||kind==='remove'){
    return {output:card?await stops.editPosition(card,decision):feedback.note('请指定想调整的那份草稿。')}
  }
  if(kind==='replace'){
    const target=card?.draft.days.find(d=>d.day===decision.sourceDay)?.items[decision.sourceStop-1]
    const replacement=target&&require('../replace-draft-stop')(card,target,decision.replacementName)
    return {replacement,localText:replacement?.text||'请指定要替换的日期和站次。'}
  }
  if(adding&&card){
    return {output:await stops.append(decision,card,previous?.conditions,context,deadline,state.messages)}
  }
  if(adding&&previous?.status==='generated'){
    return {localText:'这份草稿已超出当前会话可读取的记录。可以打开已保存的行程继续调整，或按上次的出游条件生成一份新草稿。'}
  }
  if(adding&&previous){
    const point=stops.candidates(decision,previous.conditions,new Set())[0]
    if(!point)return {localText:'没有找到符合要求的景点。请告诉我想加入的景点名称。'}
    const conditions=stops.withPoint(previous.conditions,point)
    const planning=collect(conditions,null,{},undefined,answerId)
    planning.candidateIds=[point.id]
    // Older sessions may already have confirmed generation and received a places card.
    const prevUser=state.messages.at(-2)?.text
    if(previous.confirmed||previous.status==='ready'&&(prevUser==='按已确认的条件生成草稿'||prevUser==='确认生成行程')&&prior?.agentView?.layout==='places'){
      return {planning,confirmedAddition:{...conditions,candidateIds:[point.id]}}
    }
    return {planning,localText:'已选「'+point.name+'」。'+describe(planning)}
  }
  if(adding&&!formal){
    return {localText:'你想把景点加到哪份行程？可以打开草稿点“再调整一下”，或告诉我想规划的路线。'}
  }
  return null
}

function prepareConditions({previous,decision,dataConditions,dataPreferences,prefs,answerId,report}){
  const reusePreferences=previous&&!dataConditions?.restart&&!decision.restart
  const planning=collectModel(previous?.conditions,decision,dataConditions,dataPreferences===undefined||reusePreferences?undefined:prefs,answerId)
  if(report?.candidateIds.length)planning.candidateIds=report.candidateIds
  else if(reusePreferences&&previous?.conditions?.workId===planning.conditions.workId&&
    JSON.stringify(previous?.conditions?.filmTheme)===JSON.stringify(planning.conditions.filmTheme)&&previous?.candidateIds)planning.candidateIds=previous.candidateIds
  const localText=[report?.text,describe(planning)].filter(Boolean).join('\n')
  return {planning,localText}
}

module.exports={
  name:'planning',
  intents,
  handles,
  runEdit,
  prepareConditions,
  auditDrive,
  assessDrive,
  optimizeDrive
}
