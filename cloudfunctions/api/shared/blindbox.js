const {randomInt}=require('node:crypto')
const {knowledge}=require('./knowledge-context')
const content=require('./ai-content')
const itinerary=require('./itinerary')
const rules=require('./plan-rules')
const signature=draft=>(draft?.days?.[0]?.items||[]).map(i=>i.poiId||i.id).sort().join('|')
function draw(conditions,previous,random=()=>randomInt(0x1000000)/0x1000000,allowReuse=false){
 const unsupported=()=>content.validate(JSON.stringify({kind:'unsupported',text:'当前条件下没有足够的可核实地点组合，请更换区域或调整偏好后重新确认。',draft:null}),content.preferences(),null,1)
 if(conditions?.span!==1)return unsupported()
 const prefs=content.preferences(conditions.preferences)
 const pool=[...knowledge.spots,...(prefs.includeNearby?knowledge.pois.filter(p=>p.cat==='spot'):[])]
 const old=signature(previous),candidates=[],reusable=[]
 // Two distinct visits keep time for meals and unverified travel; no invented venue or transfer time.
 for(const a of pool)for(const b of pool){
  if(a.id===b.id||a.district!==b.district)continue
  const periods=prefs.lateStart?['下午','晚上']:['上午','下午']
  const raw={kind:'answer',text:'已抽出一天盲盒草稿，预留用餐及交通时间；请核对开放安排后保存。',refs:[a.id,b.id],draft:{title:'江门一天盲盒',span:1,days:[{day:1,items:[a,b].map((p,i)=>({id:p.id,period:periods[i],durationMinutes:prefs.relaxed?60:90,note:'按所选节奏参观，交通及开放安排需出发前核实'}))}]}}
  const repeated=signature(raw.draft)===old
  try{
   const answer=content.validate(JSON.stringify(raw),prefs,null,1)
   itinerary.enrichDraft(answer,conditions)
   answer.draft.source='blindbox'
   const score=[a,b].reduce((sum,p)=>sum+rules.preferenceScore(p,prefs),0)
   if(repeated)reusable.push({answer,score});else candidates.push({answer,score})
  }catch(e){if(e.safeCode!=='AI_INVALID_OUTPUT')throw e}
 }
 if(!candidates.length&&reusable.length){
  if(allowReuse)candidates.push(...reusable)
  else return {...unsupported(),text:'当前条件下暂无其他地点组合。可沿用上一组合并重新核验，或更换区域和偏好。',blindboxStatus:'exhausted'}
 }
 if(!candidates.length)return {...unsupported(),text:'当前条件下资料不足以组成两站路线，请更换区域或调整偏好。',blindboxStatus:'insufficient'}
 const best=Math.max(...candidates.map(c=>c.score)),choices=candidates.filter(c=>c.score===best)
 const answer=choices[Math.floor(random()*choices.length)].answer
 if(prefs.family)answer.warnings.push('已保留两站及休息时间，亲子设施请向景区核实。')
 if(prefs.interests.includes('food'))answer.warnings.push('当前未核实具体餐厅，不随机指定商家；用餐请另行选择。')
 return answer
}
module.exports={draw}
