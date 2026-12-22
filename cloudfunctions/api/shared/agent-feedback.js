const {knowledge,attractions}=require('./knowledge-context')
const {recommendPlaces}=require('./skills/research-skill')
const rules=require('./plan-rules')
const {permitsTheme,strictWorks}=require('./travel-skills')
const {validateView}=require('./agent-view')
const { 'knowledge.get':get }=require('../modules/knowledge')

// Jiangmen administrative neighbours, not driving distances.
// https://www.jiangmen.gov.cn/attachment/0/292/292976/3029963.pdf
const neighbours={
  '开平市':['台山市','新会区','鹤山市','恩平市'],'台山市':['开平市','新会区','恩平市'],
  '新会区':['江海区','蓬江区','台山市','开平市','鹤山市'],'鹤山市':['蓬江区','新会区','开平市'],
  '恩平市':['开平市','台山市'],'蓬江区':['江海区','新会区','鹤山市'],'江海区':['蓬江区','新会区']
}
const scope={
  outside:'目前可规划江门五邑的路线。如果行程包含江门段，你想从哪个区市开始？',
  duration:'目前可规划半天至三天。你想先安排哪一段？'
}
function note(text){return {text,draft:null}}
function tripLookup(code){
  if(code==='NOT_FOUND'||code==='FORBIDDEN')return note('当前账号查不到这份行程。请核对行程编号后再发给我，也可以打开「我的行程」，选择你创建的行程查看。')
  if(code==='INVALID_INPUT')return note('这个行程编号的格式有误。请重新复制完整编号发给我，或从「我的行程」打开。')
  return note('这次暂时没能读取行程详情。你可以用同一编号再查一次，或从「我的行程」打开。')
}
function nearbyRegions(conditions,message){
  const mentioned=Object.keys(neighbours).filter(d=>message.includes(d.slice(0,-1)))
  if(conditions.regions?.length)return conditions.regions
  if(neighbours[conditions.region])return [conditions.region]
  if(mentioned.length)return mentioned
  const anchor=knowledge.spots.find(p=>message.includes(p.name))
  return anchor?[anchor.district]:[]
}
function isFoodQuery(conditions,message=''){
  if(conditions?.foodOnly)return true
  const text=String(message||'')
  if(/景点|取景|碉楼|古镇|故居|公园|博物馆|温泉|海岛|美景|风景/.test(text)&&!/小吃|美食|好吃|吃什么|吃的|特色菜|名吃/.test(text))return false
  return /小吃|美食|寻味|吃货|逛吃|特色吃|好吃|吃什么|吃的|特色菜|名吃|什么美\s*[?？]?$/.test(text)
}
function eligibleSpots(conditions,pool){
  const prefs=conditions.preferences||{}
  return pool.filter(p=>['上午','下午','晚上'].some(t=>rules.allowsVisit(p,t,prefs))&&
    permitsTheme(conditions,p.id))
}
async function placesView(ids,conditions){
  const result=await get({data:{ids}})
  return validateView({layout:'places',slots:{ids}},[{action:'knowledge.get',result}],conditions)
}

// A read-only recommendation has its own scope, independent of any draft or planning offer.
async function recommend({decision,message,prefs,model,remaining,diagnostics,prior}){
  const food=decision.foodOnly??isFoodQuery({},message)
  const pool=attractions({foodOnly:food})
  const anchors=attractions().filter(p=>decision.placeNames?.includes(p.name))
  const districts=decision.districts.length?decision.districts:[...new Set(anchors.map(p=>p.district))]
  if(!districts.length&&decision.placeNames?.length){
    return note('你想看哪个区市或景点附近的推荐？可以告诉我区市或景点全名。')
  }
  // Older intent replies may omit districts. Only a direct follow-up may borrow an anchor.
  const nearby=/这里|附近|周边|那边|这儿|周围/.test(message)
  const cityWide=/全市|全江门|整个江门|不限区|不限地区|全五邑/.test(message)
  if(!districts.length&&!cityWide&&(decision.scopeOmitted||nearby)){
    districts.push(...nearbyRegions({},message))
    if(!districts.length&&nearby){
      const subject=prior?.subjectId&&attractions().find(p=>p.id===prior.subjectId)
      const areas=new Set(prior?.agentView?.slots?.places?.map(p=>p.district))
      if(subject)districts.push(subject.district)
      else if(areas.size===1)districts.push(...areas)
    }
  }
  const eligible=eligibleSpots({preferences:prefs},pool).filter(p=>!anchors.includes(p))
    .sort((a,b)=>rules.preferenceScore(b,prefs)-rules.preferenceScore(a,prefs))
  const within=regions=>eligible.filter(p=>regions.includes(p.district))
  let candidates=districts.length?within(districts):eligible
  const covered=districts.filter(d=>candidates.some(p=>p.district===d))
  const missing=districts.filter(d=>!covered.includes(d))
  const category=food?'美食':'景点'
  let notice=missing.length?missing.join('、')+'暂时没有符合条件的'+category+'。':''
  if(!candidates.length&&eligible.length&&!decision.strictRegion){
    candidates=within(districts.flatMap(d=>neighbours[d]))
    if(candidates.length)notice+='以下是相邻区市的备选。'
    else{
      candidates=eligible
      notice+='相邻区市也没有匹配项，以下是江门全市的备选。'
    }
  }
  diagnostics.placeCandidates=candidates.length
  if(!candidates.length)return note(notice||'江门全市暂时没有符合条件的'+category+'资料。')
  const picks=await recommendPlaces({message,prefs,candidates,covered,model,remaining,category})
  diagnostics.placesSynthesized=!!picks
  // Avoid filling a city-wide fallback with the first district in catalogue order.
  const areas=covered.length?covered:[...new Set(candidates.map(p=>p.district))].slice(0,5)
  const selected=picks||(areas.length>1?areas.map(d=>candidates.find(p=>p.district===d)):candidates.slice(0,5))
  const answer=await placesView(selected.map(p=>p.id))
  const lines=answer.view.slots.places.map((p,i)=>p.name+'（'+p.district+'）\n'+(picks?.[i].reason||p.summary||p.visitNote))
  answer.text=[notice,...lines].filter(Boolean).join('\n\n')
  return answer
}
async function alternatives(conditions,message){
  const food=conditions.foodOnly??(!conditions.span&&isFoodQuery(conditions,message))
  const regions=nearbyRegions(conditions,message)
  if(!regions.length&&conditions.region!=='江门全市')return note(food?'你想品尝江门哪个区市的特色小吃？告诉我区市或“江门全市”，我来为你推荐当地美食。':'你希望在哪个区市或哪个景点附近游玩？告诉我一个地点，我可以查同区和周边的景点。')
  const adjacent=[...new Set(regions.flatMap(d=>neighbours[d]||[]))].filter(d=>!regions.includes(d))
  const pool=food||!conditions.span||conditions.preferences?.includeNearby?attractions({foodOnly:food}):knowledge.spots
  const eligible=eligibleSpots(conditions,pool)
  const prefs=conditions.preferences||{}
  const coreIds=new Set(knowledge.spots.map(p=>p.id))
  const byInterest=(a,b)=>{
    const diff=rules.preferenceScore(b,prefs)-rules.preferenceScore(a,prefs)
    if(diff!==0)return diff
    return Number(coreIds.has(b.id))-Number(coreIds.has(a.id))
  }
  eligible.sort(byInterest)
  const inRegion=eligible.filter(p=>!regions.length||regions.includes(p.district))
  let local
  if(!conditions.span&&!regions.length){
    // City-wide recommendation: pick balanced representatives across different Jiangmen districts first.
    const seenDistricts=new Set(),diverse=[],rest=[]
    for(const item of inRegion){
      if(!seenDistricts.has(item.district)){seenDistricts.add(item.district);diverse.push(item)}
      else rest.push(item)
    }
    local=[...diverse,...rest].slice(0,5)
  }else{
    local=inRegion.slice(0,!conditions.span?5:(food?4:2))
  }
  const nearby=(!conditions.span&&local.length>=3)?[]:adjacent.map(d=>eligible.find(p=>p.district===d)).filter(Boolean).sort(byInterest).slice(0,2)
  const points=[...local,...nearby]
  if(!points.length&&strictWorks(conditions).length){
    const ordinary=await alternatives({...conditions,workId:null,filmTheme:null},message)
    const breakdown=(conditions.filmTheme?.titles||[]).map(title=>'《'+title+'》在当前范围暂无已核准的取景点。')
    return {...ordinary,text:[...breakdown,'当前范围和周边尚无已核准的相关取景点。你也可以改为普通景点游。',ordinary.text].join('\n'),choices:['修改条件：改为普通景点游']}
  }
  if(!points.length)return note(food?'当前范围暂无收录的特色小吃，可以扩大到江门全市看看。':'当前范围和周边还缺少可核实的游览点。你愿意换一个区市，还是告诉我一个想去的景点？')
  const answer=await placesView(points.map(p=>p.id),conditions)
  const list=items=>items.map(p=>p.name+'（'+p.district+'）').join('、')
  const lines=[]
  if(conditions.span>1&&inRegion.length<Math.ceil(conditions.span))lines.push(food?'当前区域的特色小吃条目还不足以每天安排不同的美食主题。':'当前范围的资料还不足以每天安排一个不同的游览点。')
  if(local.length)lines.push((food?'当前区域特色美食可参考':'当前范围可参考')+list(local)+'。')
  if(nearby.length)lines.push('相邻区市还有'+list(nearby)+'。')
  answer.text=lines.join('\n')
  if(conditions.span)answer.choices=points.map(p=>'添加'+p.name)
  return answer
}
module.exports={neighbours,recommend,alternatives,scope,note,tripLookup,isFoodQuery}
