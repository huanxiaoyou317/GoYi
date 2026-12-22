const {knowledge,attractions}=require('./knowledge-context')
const content=require('./ai-content')
const rules=require('./plan-rules')
const itinerary=require('./itinerary')

function replacementAnswer(card,original,replacementName){
  const source=card.draft,name=original.name,items=source.days.flatMap(day=>day.items)
  const reply=text=>({text,draft:null,links:[],sources:[],warnings:[],knowledgeVersion:knowledge.version})
  if(card.savedTripId||source.target)return reply('请打开已保存的行程，选择要调整的日期和地点，再确认修改预览。')
  const used=new Set(items.map(item=>item.poiId||item.spotId))
  const conditions=source.conditions,prefs=content.preferences(conditions?.preferences)
  const points=attractions(conditions)
  const target=replacementName&&require('./multiday-plan').matchVisit(points,replacementName)
  if(replacementName&&!target)return reply('没有唯一匹配「'+replacementName+'」的景点，请核对全名。原草稿已保留。')
  const candidates=points
    .filter(p=>(target?p.id===target.id:p.district===original.district)&&!used.has(p.id)&&rules.allowsVisit(p,original.period,prefs))
    .sort((a,b)=>rules.preferenceScore(b,prefs)-rules.preferenceScore(a,prefs))
  for(const point of candidates){
    const item={id:point.id,period:original.period,durationMinutes:itinerary.visitDuration(point,conditions?.schedule?.visitMinutes),note:'按原时段游览，出发前请核对开放安排。'}
    const text='已把「'+name+'」换为「'+point.name+'」。请核对新草稿后保存。'
    try{
      const answer=content.validate(JSON.stringify({kind:'answer',text,refs:[point.id],
        draft:{title:source.title,span:1,days:[{day:1,items:[item]}]}}),prefs,null,1)
      const replacement=answer.draft.days[0].items[0]
      answer.draft={...source,days:source.days.map(day=>({...day,items:day.items.map(stop=>stop===original?replacement:stop)}))}
      if(!answer.draft.days.every(day=>rules.allowsDay(day.items,prefs,conditions?.schedule?.dailyMax)))continue
      if(conditions){
        const updated=target&&!conditions.strictRegion?require('./draft-stops').withPoint(conditions,target):conditions
        itinerary.enrichDraft(answer,updated)
        answer.draft.days=answer.draft.days.map((day,index)=>source.days[index].schedule&&!source.days[index].items.includes(original)?source.days[index]:day)
      }
      return answer
    }catch(error){if(error.safeCode!=='AI_INVALID_OUTPUT')throw error}
  }
  if(target)return reply('「'+target.name+'」已在行程内或与原行程条件冲突，原草稿已保留。')
  return reply('在原区域和时段内没有找到可替换的其他景点，原草稿仍可查看。')
}
module.exports=replacementAnswer
