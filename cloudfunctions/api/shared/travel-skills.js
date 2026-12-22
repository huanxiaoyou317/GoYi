const {createReader}=require('./viking-reader')
const records=require('../viking-catalogue.json')
const reader=createReader(records)
const works=records.filter(r=>r.kind==='work')
const points=records.filter(r=>['place','food','guide'].includes(r.kind))
const placeShortNames=new Map([
  ['changdi',/长堤(?!路|大道)|三十三墟街/],
  ['zilicun',/自力村/],
  ['meijiayuan',/梅家大院/],
  ['chikan',/赤坎古镇|赤坎华侨古镇/],
  ['liangqichao-home',/梁启超|启超故里/],
  ['liyuan',/立园/],
  ['majianglong',/马降龙/],
  ['ruishilou',/瑞石楼|锦江里/],
  ['qiaodu-museum',/华侨华人博物馆|五邑华侨|侨博馆/],
  ['chensha-memorial',/陈白沙|白沙祠/],
  ['liangzan-home',/梁赞/],
  ['fengru',/冯如(?!航空文化纪念馆)/],
  ['chenshaobai',/陈少白/],
  ['chencun',/陈皮村/],
  ['renminhuitang',/人民会堂/],
  ['yamen',/崖门渔港|崖南灯塔|崖门灯塔/],
  ['gulaoshuixiang',/古劳水乡/],
  ['guifengshan',/圭峰山/],
  ['naqin',/那琴半岛/],
  ['shibansha',/石板沙/]
])
function namedWork(message){return works.find(w=>message.includes(w.title))}
function lookup(message,selectedId,travelDay,topic,targets={}){
  const places=[...new Set(targets.placeNames??points.filter(p=>message.includes(p.name)).map(p=>p.name))]
  const titles=[...new Set(targets.workTitles??works.filter(w=>message.includes(w.title)).map(w=>w.title))]
  if((places.length||titles.length)&&topic!=='search'){
    const answers=[]
    for(const title of titles.length?titles:[null]){
      for(const name of places.length?places:[null]){
        const point=name&&points.find(p=>p.name===name||p.aliases?.includes(name)||p.id===name||placeShortNames.get(p.id)?.exec(name)?.[0]===name)
        const work=title&&works.find(w=>w.title===title)
        if(name&&!point||title&&!work){
          answers.push({text:[title&&'《'+title+'》',name].filter(Boolean).join(' · ')+'：当前目录暂无对应资料。',sources:[],candidateIds:[]})
          continue
        }
        const result=singleLookup(message,point?.id||selectedId,travelDay,topic,{...targets,work,point})
        if(result)answers.push({...result,text:title&&!result.text.includes(title)?'《'+title+'》：'+result.text:result.text})
      }
    }
    if(answers.length===1)return answers[0]
    if(answers.length)return {text:answers.map(a=>a.text).join('\n'),sources:answers.flatMap(a=>a.sources),
      candidateIds:[...new Set(answers.flatMap(a=>a.candidateIds))],maintenanceAlert:answers.map(a=>a.maintenanceAlert).filter(Boolean).join('\n')||undefined}
  }
  return singleLookup(message,selectedId,travelDay,topic,targets)
}
function singleLookup(message,selectedId,travelDay,topic,selection){
  const result=lookupFacts(message,selectedId,travelDay,topic,selection)
  if(!result?.subjectId)return result
  const notice=reader.notice(result.subjectId,'openHours',travelDay)
  if(!notice?.maintenance)return result
  const name=points.find(p=>p.id===result.subjectId).name
  const maintenanceAlert=name+'：'+notice.text
  const text=result.text.split('\n').includes(maintenanceAlert)?result.text:result.text+'\n'+maintenanceAlert
  return {...result,text,maintenanceAlert}
}
function availableDetails(subject){
  return Object.entries({openHours:'开放安排',address:'位置',parking:'停车',ticket:'票务'})
    .filter(([field])=>subject.fieldSources?.[field]?.url).map(([,label])=>label)
}
function localSearchTopic(message,place,currentTopic='search'){
  if(/附近|周边|顺路|怎么去|怎么走|路线|车程|多久能到/.test(message))return currentTopic==='search'?'search':currentTopic
  if(/停车|车位/.test(message))return 'parking'
  if(/门票|票价|船票|收费/.test(message))return 'ticket'
  if(/开放|开门|关门|营业时间/.test(message))return 'opening'
  if(/地址|地理位置|在哪(?:里|儿|个区|个镇|个市|个地方)?[？?。！!]*$|位于哪里/.test(message))return 'address'
  if(/有什么好玩|好玩的|怎么玩|玩什么|看什么|体验|游览项目|有哪些项目|值得看|玩法/.test(message))return 'play'
  if(/历史|来历|背景|典故|起源|年代|建造|修建/.test(message))return 'history'
  if(currentTopic!=='search')return currentTopic
  if(/资料|介绍|是什么/.test(message))return 'summary'
  const name=message.replace(/^(?:请|麻烦)?(?:帮我)?(?:查一下|查一查|查查|查询|查)/,'').replace(/[？?。！!]+$/,'').trim()
  if(name===place.name||placeShortNames.get(place.id)?.exec(name)?.[0]===name)return 'summary'
  return 'search'
}
function historyClauses(summary){
  if(typeof summary!=='string'||!summary.trim())return []
  return summary.split(/[。；]/).map(s=>s.trim())
    .filter(s=>s&&/原型地|历史|建于|年代|世纪|故居|文化遗产|近代|民国|华侨|侨乡|古镇|古村|古宅|先驱|遗址|旧址/.test(s))
}
function lookupFacts(message,selectedId,travelDay,topic,options={}){
  const work=options.work||namedWork(message)
  const mentioned=options.point||points.find(p=>message.includes(p.name))
  const shortMatches=mentioned?[]:points.filter(p=>placeShortNames.get(p.id)?.test(message))
  const district=options.districts?.length===1?options.districts[0]:
    mentioned||shortMatches.length===1?undefined:points.find(p=>p.kind==='place'&&message.includes(p.district.slice(0,-1)))?.district
  const allowSelected=Boolean(selectedId)&&(options.explicitPrevious||(!work&&!district))
  const place=mentioned||(shortMatches.length===1?shortMatches[0]:undefined)||(allowSelected?points.find(p=>p.id===selectedId):undefined)
  if(/《[^》]+》/.test(message)&&!work&&(!place||topic==='film'||topic==='film_opening'||/取景|拍摄/.test(message)))return {text:'当前资料中未找到这部作品的取景证据。',sources:[],candidateIds:[]}
  if(!work&&!place)return null
  if((topic==='search'||topic==='summary')&&place?.kind==='place')topic=localSearchTopic(message,place,topic)
  const facts=[],sources=[],candidates=[]
  const opening=topic==='opening'||topic==='film_opening'
  if(work&&place&&opening){
    const film=lookupFacts(place.name+'《'+work.title+'》',place.id,travelDay,'film')
    const access=lookupFacts(place.name,place.id,travelDay,'opening')
    return {...film,text:film.text+'\n'+access.text,sources:[...film.sources,...access.sources]}
  }
  if(work||topic==='film'){
    const rows=reader.relations('filmed_at',{workId:work?.id,placeId:place?.id,district}).items
    for(const row of rows){
      if(row.status==='withdrawn')continue
      const p=points.find(p=>p.id===row.placeId),w=works.find(w=>w.id===row.workId)
      const refs=row.evidence.map(e=>reader.evidence(e.sourceId,e.locator)).filter(e=>e.quote)
      const status=row.status==='verified'?'已核准':'待核准'
      facts.push(p.name+'与《'+w.title+'》的取景关系'+status+'。'+refs.map(e=>'原文：“'+e.quote+'”。').join(''))
      for(const ref of refs)sources.push({label:ref.title+' · '+ref.position,status:'verified',url:ref.url})
      if(reader.permits(w.id,p.id))candidates.push(p)
    }
    if(!facts.length)facts.push('当前资料缺少符合该范围的作品取景依据。')
  }else if(topic==='play'&&place.kind==='place'){
    const prev=options.previousAnswer
    const repeatedSummary=prev?.subjectId===place.id&&!prev.draft&&place.summary&&typeof prev.text==='string'&&prev.text.includes(place.summary)
    const visit=place.visitNote||place.tip
    if(place.summary&&!repeatedSummary)facts.push(place.name+'游览看点：'+place.summary)
    if(visit)facts.push((facts.length?'游览提示：':place.name+'游览提示：')+visit)
    if(place.suggestedDuration)facts.push('建议停留：'+place.suggestedDuration+'。')
    if(!visit)facts.push('当前资料未收录更细的园内游玩项目，具体体验安排请以景区当日公告为准。')
    else if(!/项目|清单/.test(visit))facts.push('当前资料未收录更细的园内项目清单。')
    const source=place.fieldSources?.summary
    if(source?.url&&!repeatedSummary)sources.push({label:source.label,status:'verified',url:source.url})
    candidates.push(place)
  }else if(topic==='history'&&place.kind==='place'){
    const prev=options.previousAnswer
    const sameSubject=prev?.subjectId===place.id&&!prev.draft
    const details=availableDetails(place)
    const more=details.length?'如需继续了解，还可以查'+details.join('、')+'。':''
    const source=place.fieldSources?.summary
    if(sameSubject){
      const clauses=historyClauses(place.summary)
      if(clauses.length){
        facts.push('关于'+place.name+'的历史背景，当前已核实资料仅记录：'+clauses.join('；')+'，暂未收录更详细的历史沿革与典故。'+more)
        if(source?.url)sources.push({label:source.label,status:'verified',url:source.url})
      }else{
        facts.push('关于'+place.name+'，当前已核实资料暂未收录专门的历史沿革与典故。'+more)
      }
    }else{
      const summary=place.summary
      facts.push(place.name+'：'+(summary?summary+' 当前已核实资料暂未收录更详细的历史沿革与典故。':'这项历史资料仍待核实。'))
      if(summary&&source?.url)sources.push({label:source.label,status:'verified',url:source.url})
    }
    candidates.push(place)
  }else{
    if(topic==='search'&&place.kind==='place')return null
    const field=opening?'openHours':topic==='parking'?'parking':topic==='ticket'?'ticket':topic==='address'?'address':'summary'
    const day=travelDay||message.match(/20\d{2}-\d{2}-\d{2}/)?.[0]
    const notice=reader.notice(place.id,field,day)
    if(notice)return {subjectId:place.id,text:place.name+'：'+notice.text,sources:notice.sources.map(s=>({label:s.title,url:s.url,status:'verified'})),candidateIds:[]}
    const raw=place[field]
    const value=typeof raw==='string'?raw:field==='address'?raw?.text:raw?.note
    facts.push(place.name+'：'+(value||'这项资料仍待核实。'))
    const source=place.fieldSources?.[field]
    if(field==='summary'&&place.kind==='place'&&topic==='suggest'){
      const related=reader.relations('filmed_at',{placeId:place.id}).items.filter(r=>r.status!=='withdrawn')
      if(related.length){
        const report=lookupFacts(place.name,place.id,travelDay,'film')
        facts.splice(0,facts.length,report.text,place.openHours||'开放安排待核实。')
        sources.push(...report.sources)
      }
    }
    if(source?.url&&!sources.some(s=>s.url===source.url))sources.push({label:source.label,status:'verified',url:source.url})
    if(place.kind==='place')candidates.push(place)
  }
  return {text:facts.join('\n'),sources,subjectId:place?.id,candidateIds:[...new Set(candidates.map(p=>p.id))]}
}
function researchFollowup(message,history){
  if(!/^(?:还有吗|还有呢|还有别的吗|再多说一点|再多说点|再讲一点|还有什么资料)[？?。！!]*$/.test(message))return null
  const [question,answer]=history.slice(-2)
  if(answer?.role!=='assistant'||answer.draft)return null
  const previousQuestion=question?.role==='user'&&/历史|来历|故事|介绍|资料|开放|门票|取景|好玩|怎么玩|玩什么|玩法|看点|背景|典故/.test(question.text)
  const subjectId=answer.subjectId||(previousQuestion?lookupFacts(question.text,null,undefined,'summary')?.subjectId:null)
  const subject=points.find(point=>point.id===subjectId)
  if(!subject)return null
  const details=availableDetails(subject)
  return {subjectId,text:'关于'+subject.name+'，你想继续查哪一方面的资料？'+(details.length?'可以查'+details.join('、')+'。':''),sources:[],candidateIds:[]}
}
function workTitle(id){return works.find(w=>w.id===id)?.title||id.replace(/^unlisted:/,'')}
const workId=title=>works.find(w=>w.title===title)?.id||'unlisted:'+title
// Older summaries sometimes stored several titles in one unresolved, strict ID.
function legacyTitles(c){
  return c?.workId?.startsWith('unlisted:')?works.filter(w=>c.workId.includes(w.title)).map(w=>w.title):[]
}
function strictWorks(c){
  return c?.filmTheme?.mode==='only'?c.filmTheme.titles.map(workId):c?.workId?[c.workId]:[]
}
function permitsTheme(c,placeId){
  if(c?.foodOnly&&!require('./knowledge-context').knowledge.pois.some(p=>p.id===placeId&&p.cat==='food'))return false
  const ids=strictWorks(c)
  return !ids.length||ids.some(id=>reader.permits(id,placeId))
}
function filmEvidence(theme){
  return (theme?.titles||[]).map(title=>({title,places:reader.relations('filmed_at',{workId:workId(title)}).items
    .filter(r=>r.status!=='withdrawn').map(r=>({id:r.placeId,name:points.find(p=>p.id===r.placeId).name,status:r.status}))}))
}
module.exports={workId,reader,lookup,researchFollowup,workTitle,legacyTitles,strictWorks,permitsTheme,filmEvidence}
