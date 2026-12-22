const {fail,object,text,dateInput,integer}=require('./validation')
const {preferences}=require('./ai-content')
const {coordinate}=require('./maps-input')

const SPANS=[.5,1,2,3]
const REGIONS=['江门全市','蓬江区','江海区','新会区','台山市','开平市','鹤山市','恩平市']
const TRANSPORT=['drive','transit','walk','taxi','mixed']
const TRANSPORT_LABEL={drive:'自驾',transit:'公共交通',walk:'步行',taxi:'打车',mixed:'混合出行'}
const WIDE_WALK_REGIONS=new Set(['江门全市','开平市','台山市','恩平市','鹤山市'])
const QUESTIONS={span:'想玩半天、1 天、2 天还是 3 天？',startDate:'哪天出发？也可以回答“日期待定”。',transport:'打算自驾、坐公共交通、步行、打车，还是混合出行？'}
function collect(previous,detectedSpan,provided,inputPreferences,summaryId){
  object(provided,['span','startDate','region','origin','originLocation','transport','notes','restart','foodOnly'])
  const conditions={region:'江门全市',...previous}
  const issues=[]
  const span=provided.span===undefined?detectedSpan:provided.span
  if(span!==null){
    if(SPANS.includes(span))conditions.span=span
    else{
      delete conditions.span
      issues.push('SPAN_UNSUPPORTED')
    }
  }else if(provided.span===null)delete conditions.span
  if(provided.startDate!==undefined)conditions.startDate=provided.startDate===null?null:dateInput(provided.startDate)
  if(provided.region!==undefined){
    if(!REGIONS.includes(provided.region))fail('INVALID_INPUT')
    conditions.region=provided.region
    delete conditions.regions;delete conditions.dayRegions
  }
  if(provided.transport!==undefined){
    if(!TRANSPORT.includes(provided.transport))fail('INVALID_INPUT')
    conditions.transport=provided.transport
  }
  for(const [key,max] of [['origin',80],['notes',180]]){
    if(provided[key]===null)delete conditions[key]
    else if(provided[key]!==undefined)conditions[key]=text(provided[key],max)
  }
  if(provided.origin!==undefined&&provided.origin!==previous?.origin)delete conditions.originLocation
  if(provided.originLocation===null)delete conditions.originLocation
  else if(provided.originLocation!==undefined)conditions.originLocation=coordinate(provided.originLocation)
  if(provided.foodOnly!==undefined){
    if(typeof provided.foodOnly!=='boolean')fail('INVALID_INPUT')
    if(provided.foodOnly)conditions.foodOnly=true
    else delete conditions.foodOnly
  }
  conditions.preferences=preferences(inputPreferences??conditions.preferences)
  const missing=['span','startDate','transport'].filter(key=>conditions[key]===undefined)
  if(conditions.regions&&conditions.dayRegions?.some(row=>(row.regions||[row.region]).some(region=>!conditions.regions.includes(region)))){
    issues.push('REGION_CONFLICT');missing.push('region')
  }
  if(conditions.dayRegions?.some(row=>row.day>Math.ceil(conditions.span||0))){
    issues.push('REGION_DAY_OUT_OF_RANGE')
    if(!missing.includes('span'))missing.push('span')
  }
  const inherited=['startDate','transport'].filter(key=>previous?.[key]!==undefined&&conditions[key]===previous[key])
  return {status:missing.length?'clarify':'ready',conditions,missing,issues,inherited,summaryId:missing.length?null:summaryId}
}

// Apply only the fields selected by the model or submitted by the form.
function collectModel(previous,decision,form={},profile,summaryId){
  if(form.restart!==undefined&&typeof form.restart!=='boolean')fail('INVALID_INPUT')
  const patch=decision.fields||{}
  object(patch,['startDate','transport','region','regions','dayRegions','strictRegion','workTitle','filmTheme','preferences','origin','originLocation','notes','unset','schedule','foodOnly'])
  const restart=form.restart??(decision.intent!=='resize'&&decision.restart===true)
  const base={...(restart?{}:previous)}
  const fields={restart:false}
  for(const k of ['startDate','transport','region','origin','originLocation','notes','foodOnly'])if(patch[k]!==undefined)fields[k]=patch[k]
  if(patch.unset!==undefined){
    if(!Array.isArray(patch.unset)||patch.unset.some(k=>!['startDate','transport','visitMinutes'].includes(k)))fail('INVALID_INPUT')
    for(const k of patch.unset){
      if(k==='visitMinutes'){
        base.schedule={...base.schedule}
        delete base.schedule.visitMinutes
      }else delete base[k]
    }
  }
  if(patch.region!==undefined){delete base.regions;delete base.dayRegions}
  const regions=values=>{
    if(!Array.isArray(values)||!values.length||values.some(v=>!REGIONS.slice(1).includes(v)))fail('INVALID_INPUT')
    return [...new Set(values)]
  }
  if(patch.regions){base.region='江门全市';base.regions=regions(patch.regions);delete base.dayRegions;delete fields.region}
  if(patch.dayRegions){
    if(!Array.isArray(patch.dayRegions)||patch.dayRegions.length>3)fail('INVALID_INPUT')
    const byDay=new Map((base.dayRegions||[]).map(r=>[r.day,r]))
    for(const r of patch.dayRegions){
      if(!Number.isInteger(r?.day)||r.day<1||r.day>3)fail('INVALID_INPUT')
      const allowed=regions(r.regions)
      byDay.set(r.day,{day:r.day,region:allowed[0],...(allowed.length>1?{regions:allowed}:{})})
    }
    base.dayRegions=[...byDay.values()].sort((a,b)=>a.day-b.day)
    const whole=fields.region||base.region
    if(whole&&whole!=='江门全市')base.regions=[whole]
    base.region='江门全市';delete fields.region
  }
  if(patch.schedule!==undefined){
    const request=patch.schedule
    object(request,['count','periods','visits','dailyMax','days','visitMinutes'])
    const constraints={...base.schedule}
    const periodList=['上午','下午','晚上']
    for(const key of ['count','dailyMax'])if(request[key]!==undefined)constraints[key]=integer(request[key],1,99)
    if(request.visitMinutes!=null)constraints.visitMinutes=integer(request.visitMinutes,1,1440)
    if(request.periods!==undefined){
      if(!Array.isArray(request.periods)||!request.periods.length||request.periods.some(p=>!periodList.includes(p)))fail('INVALID_INPUT')
      constraints.periods=[...new Set(request.periods)]
    }
    if(request.days!==undefined){
      if(!Array.isArray(request.days)||request.days.length>3)fail('INVALID_INPUT')
      constraints.days=request.days.map(row=>{
        object(row,['day','periods'])
        if(!Array.isArray(row.periods)||!row.periods.length||row.periods.some(p=>!periodList.includes(p)))fail('INVALID_INPUT')
        return {day:integer(row.day,1,3),periods:[...new Set(row.periods)]}
      })
    }
    if(request.visits!==undefined){
      if(!Array.isArray(request.visits)||request.visits.length>20)fail('INVALID_INPUT')
      constraints.visits=request.visits.map(v=>{
        object(v,['name','day','period','durationMinutes'])
        const item={name:text(v.name,80)}
        if(v.day!=null)item.day=integer(v.day,1,3)
        if(v.period!=null){if(!periodList.includes(v.period))fail('INVALID_INPUT');item.period=v.period}
        if(v.durationMinutes!=null)item.durationMinutes=integer(v.durationMinutes,1,1440)
        return item
      })
    }
    base.schedule=constraints
  }
  if(patch.strictRegion!==undefined){
    if(typeof patch.strictRegion!=='boolean')fail('INVALID_INPUT')
    base.strictRegion=patch.strictRegion
  }
  if(patch.filmTheme!==undefined||patch.workTitle!==undefined){
    delete base.workId
    delete base.filmTheme
    const theme=patch.filmTheme!==undefined?patch.filmTheme:patch.workTitle===null?null:{mode:'only',titles:[patch.workTitle]}
    if(theme!==null){
      object(theme,['mode','titles'])
      if(!['only','prefer'].includes(theme.mode)||!Array.isArray(theme.titles)||!theme.titles.length||theme.titles.length>20)fail('INVALID_INPUT')
      const titles=[...new Set(theme.titles.map(title=>text(title,80)))]
      if(theme.mode==='only'&&titles.length===1)base.workId=require('./travel-skills').workId(titles[0])
      else base.filmTheme={mode:theme.mode,titles}
    }
  }
  const prefs=preferences({...((restart?profile:base.preferences||profile)||{}),...patch.preferences})
  const duration=decision.intent==='resize'||base.span==null?decision.totalDays??null:null
  const result=collect(base,duration,{...fields,...form},prefs,summaryId)
  if(restart)result.inherited=[]
  return result
}

function describe(planning){
  const {conditions,missing,issues}=planning
  if(missing.length)return [
    issues.includes('SPAN_UNSUPPORTED')?'目前支持半天、1 天、2 天或 3 天，不会自动缩短行程。':'',
    issues.includes('REGION_DAY_OUT_OF_RANGE')?'逐日区域超出游玩天数，请增加天数或重新指定区域。':'',
    issues.includes('REGION_CONFLICT')?'逐日区域与全程区域限制冲突，请重新指定全程区域或修改逐日安排。':'',
    ...missing.map(key=>QUESTIONS[key])
  ].filter(Boolean).join(' ')
  const walkTip=conditions.transport==='walk'&&(conditions.span>=2||WIDE_WALK_REGIONS.has(conditions.region)||(conditions.regions?.length||0)>=2)
    ?'（提示：该区域或跨日行程景点间距较远，纯步行会较吃力，也可改选自驾、打车或混合出行。）':''
  return [conditions.regions?.join('、')||conditions.region,
    ...(conditions.foodOnly?['纯特色小吃']:[]),
    ...(conditions.origin?['出发点：'+conditions.origin]:[]),
    ...(conditions.workId?['仅限已核准取景点：'+require('./travel-skills').workTitle(conditions.workId)]:[]),
    ...(conditions.filmTheme?[(conditions.filmTheme.mode==='only'?'仅限已核准取景点：':'优先体验取景相关地点：')+conditions.filmTheme.titles.join('、')]:[]),
    ...(conditions.schedule?.visitMinutes?['每站 '+conditions.schedule.visitMinutes+' 分钟']:[]),
    ...(conditions.dayRegions||[]).map(row=>'第'+row.day+'天：'+(row.regions?.join('、')||row.region)),conditions.span===.5?'半天':conditions.span+' 天',
    (conditions.startDate||'日期待定')+(planning.inherited?.includes('startDate')?'（沿用）':''),
    TRANSPORT_LABEL[conditions.transport]+(planning.inherited?.includes('transport')?'（沿用）':'')].join(' · ')+'。请确认出游条件后生成行程。'+walkTip
}

module.exports={REGIONS,collect,collectModel,describe}
