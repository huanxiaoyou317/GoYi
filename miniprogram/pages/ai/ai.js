const {tripSummary}=require('../../utils/preference-plan')
const chat=require('../../services/chat')
const trips=require('../../services/trips')
const request=require('../../services/request')
const user=require('../../services/user')
const ui=require('../../utils/ui')
const {TRANSPORT_NAME,formatSpot}=require('../../utils/schedule')
const {maintenanceParts}=require('../../utils/maintenance')
const {getSpot}=require('../../data/spot-data')
const {POIS}=require('../../data/poi-knowledge')
const VALID_FOOD_DISTRICTS=['蓬江区','江海区','新会区','台山市','开平市','鹤山市','恩平市']
const AI_POI_BY_ID=new Map((POIS||[]).map(p=>[p.id,p]))
function stopOptionLabel(item,i){
  const tag=item.kind==='restaurant'?'[餐厅] ':item.kind==='hotel'?'[酒店] ':''
  return (i+1)+' · '+tag+item.name
}
function draftDayDistricts(day){
  const list=[]
  const add=d=>{if(d&&VALID_FOOD_DISTRICTS.includes(d)&&!list.includes(d))list.push(d)}
  for(const item of (day&&day.items)||[]){
    if(item.district)add(item.district)
    const sp=item.spotId&&getSpot(item.spotId)
    if(sp&&sp.district)add(sp.district)
    const poi=item.poiId&&AI_POI_BY_ID.get(item.poiId)
    if(poi&&poi.district)add(poi.district)
  }
  return list
}
const NOTICE='gx_ai_notice_v2'
const PREF_NAME={family:'亲子',relaxed:'轻松',lateStart:'晚出发',sameDistrict:'同区游',preferShortTransfers:'优先短转场',restWeight:'偏好休息',avoidCrowds:'避开人流',lowWalking:'少步行',includeNearby:'含周边'}
const INTEREST_NAME={food:'美食',history:'历史',nature:'自然'}
const SPAN_TEXT=v=>v===0.5?'半天':v+' 天'
const WIDE_WALK_REGIONS=new Set(['江门全市','开平市','台山市','恩平市','鹤山市'])
const ORIGIN_PRESETS=[
  {name:'江门站',location:{lat:22.5023,lng:113.0686,coordinateSystem:'GCJ-02'}},
  {name:'江门东站',location:{lat:22.5818,lng:113.1065,coordinateSystem:'GCJ-02'}},
  {name:'开平南站',location:{lat:22.3408,lng:112.7115,coordinateSystem:'GCJ-02'}},
  {name:'台山站',location:{lat:22.2636,lng:112.8157,coordinateSystem:'GCJ-02'}}
]
function beijingTodayInfo(){
  const bj=new Date(Date.now()+8*3600000)
  const today=bj.toISOString().slice(0,10)
  const hour=bj.getUTCHours()
  const tomorrow=new Date(bj.getTime()+86400000).toISOString().slice(0,10)
  return {today,tomorrow,isEvening:hour>=18,defaultDate:hour>=18?tomorrow:today}
}
function clarifyHint(plan,answers){
  const c=plan?.conditions||{}
  const transport=answers?.transport||c.transport
  const startDate=answers?.datePending?'':(answers?.startDate||c.startDate||'')
  const span=answers?.span??c.span
  const region=c.region||'江门全市'
  const tips=[]
  const bj=beijingTodayInfo()
  if(startDate&&startDate===bj.today&&bj.isEvening)tips.push('现在已近晚间，建议改选明天（'+bj.tomorrow+'）或“日期待定”。')
  if(transport==='walk'&&(span>=2||WIDE_WALK_REGIONS.has(region)||(c.regions?.length||0)>=2)){
    tips.push('跨镇或多日景点间距较远，纯步行会较吃力，建议改选自驾、打车或混合出行。')
  }
  return tips.join(' ')
}
function clarifySummaryText(conditions){
  const parts=[]
  if(conditions.span!==undefined)parts.push(SPAN_TEXT(conditions.span))
  if(conditions.startDate===null)parts.push('日期待定')
  else if(conditions.startDate)parts.push(conditions.startDate+' 出发')
  if(conditions.transport)parts.push(TRANSPORT_NAME[conditions.transport]||conditions.transport)
  if(conditions.origin)parts.push('从'+conditions.origin+'出发')
  return parts.length?'补充条件：'+parts.join(' · '):'补充出游条件'
}
function decorate(messages){
  return messages.map(m=>{
    if(m.role==='assistant'&&m.maintenanceAlert)m={...m,parts:maintenanceParts(m.text,m.maintenanceAlert)}
    if(m.agentView?.slots?.places?.length){
      const places=m.agentView.slots.places.map(place=>{
        const rawHours=typeof place.openHours==='string'?place.openHours:''
        const displayOpenHours=/\d{1,2}:\d{2}/.test(rawHours)?rawHours:''
        return {...place,displayOpenHours}
      })
      m={...m,agentView:{...m.agentView,slots:{...m.agentView.slots,places}}}
    }
    if(!m.draft||!Array.isArray(m.draft.days))return m
    const days=m.draft.days.map(day=>{
      const s=day.schedule||{}
      const cards=m.agentView?.slots?.days?.find(row=>row.day===day.day)?.items||[]
      const rows=(day.items||[]).map((item,i)=>{
        const row=formatSpot(item,i+1,s),card=cards.find(p=>p.id===item.poiId)
        return card?.maintenanceAlert?{...row,maintenanceAlert:card.maintenanceAlert}:row
      })
      return {...day,rows,dateText:s.date||''}
    })
    return {...m,draft:{...m.draft,days}}
  })
}
function planView(planning){
  if(!planning||planning.askInChat||planning.status==='generated')return null
  const c=planning.conditions||{},p=c.preferences||{},prefs=[]
  const party={solo:'独自出游',couple:'与伴侣同行',friends:'与朋友同行',family:'家人同行'}[p.party]
  if(party)prefs.push(party)
  for(const k of p.interests||[])prefs.push(INTEREST_NAME[k]||k)
  for(const k in PREF_NAME)if(p[k])prefs.push(PREF_NAME[k])
  const inherited=key=>planning.inherited?.includes(key)?'（沿用）':''
  return {status:planning.status,conditions:c,missing:planning.missing||[],needSpan:(planning.missing||[]).includes('span'),needDate:(planning.missing||[]).includes('startDate'),needTransport:(planning.missing||[]).includes('transport'),spanBad:(planning.issues||[]).includes('SPAN_UNSUPPORTED'),summaryId:planning.summaryId,
    defaultDate:beijingTodayInfo().defaultDate,
    lines:['天数：'+(c.span==null?'待补充':SPAN_TEXT(c.span)),'区域：'+(c.regions?.join('、')||c.region||'江门全市'),
      ...(c.filmTheme?[(c.filmTheme.mode==='only'?'仅限已核准取景点：':'优先体验取景相关地点：')+c.filmTheme.titles.join('、')]:[]),
      ...(c.schedule?.visitMinutes?['每站停留：'+c.schedule.visitMinutes+' 分钟']:[]),
      ...(c.foodOnly?['路线主题：纯特色小吃/美食']:[]),
      ...(c.origin?['出发点：'+c.origin]:[]),
      ...(c.dayRegions?.length?[c.dayRegions.map(row=>'第'+row.day+'天：'+(row.regions?.join('、')||row.region)).join('；')]:[]),
      ...((planning.issues||[]).includes('REGION_DAY_OUT_OF_RANGE')?['逐日区域超出游玩天数，请增加天数或重新指定区域。']:[]),
      ...((planning.issues||[]).includes('REGION_CONFLICT')?['逐日区域与全程区域限制冲突，请重新指定全程区域或修改逐日安排。']:[]),
      '出发日期：'+(c.startDate?c.startDate:c.startDate===null?'日期待定':'待补充')+inherited('startDate'),
      '交通方式：'+(TRANSPORT_NAME[c.transport]||'待补充')+inherited('transport'),'偏好：'+(prefs.length?prefs.join('、'):'无特别偏好')]}
}
Page({
  data:{chatItems:[],showHistory:false,historyEntries:[],archivedChats:[],viewingArchive:null,chatOpen:false,chatInputFocus:false,msgs:[],version:0,input:'',loading:false,slowLoading:false,refreshing:false,ready:false,error:'',operationError:'',retryLabel:'重试',busy:false,pending:false,
    viewportHeight:0,keyboardHeight:0,showLatest:false,
    plan:null,answers:{},clarifyTip:'',originPresets:ORIGIN_PRESETS,originQuery:'',originResults:[],originSearching:false,originTip:'',
    spanOptions:[{v:0.5,t:'半天'},{v:1,t:'1 天'},{v:2,t:'2 天'},{v:3,t:'3 天'}],
    transportOptions:[{v:'drive',t:'自驾'},{v:'transit',t:'公共交通'},{v:'walk',t:'步行'},{v:'taxi',t:'打车'},{v:'mixed',t:'混合出行'}],
    modelAvailable:false,showNotice:false,target:null,targetError:'',draftContext:null,dates:{},lockedDates:{},stale:{},scrollTop:0,scrollInto:'',myTrips:[],
    wantFoodRecommend:false,draftFoods:{},selectedDraftFoods:{},foodSync:null,
    editDay:-1,editStop:0,stopLabels:[],
    quick:['江门影视一日游','开平亲子半日游','按我的偏好推荐','长堤有什么取景故事'],
    welcomeCards:[
      {key:'kuangbiao',badge:'影',tone:'navy',title:'《狂飙》经典一日游',sub:'查看并编辑问题',q:'帮我规划《狂飙》取景地一日游'},
      {key:'diaolou',badge:'楼',tone:'gold',title:'开平碉楼亲子两日游',sub:'查看并编辑问题',q:'帮我规划开平碉楼亲子2日游'},
      {key:'food',badge:'食',tone:'navy',title:'长堤骑楼周边地道美食',sub:'查看并编辑问题',q:'长堤历史文化街区周边有什么地道美食和顺路点位？'},
      {key:'guide',badge:'讲',tone:'gold',title:'五邑影视点粤语讲解',sub:'直达现场语音导览',url:'/pages/explore/explore'}
    ],
    tools:[
  {
    "name": "旅行盲盒",
    "icon": "ic-sparkle",
    "description": "抽取一份未知的旅行惊喜",
    "url": "/pages/blindbox/blindbox"
  },
  {
    "name": "行程总览",
    "icon": "ic-home",
    "description": "看看你的下一段旅程",
    "url": "/pages/home/home"
  },
  {
    "name": "新建行程",
    "icon": "ic-calendar",
    "description": "亲手安排自己的出发计划",
    "url": "/pages/create/create"
  },
  {
    "name": "行程备忘",
    "icon": "ic-book",
    "description": "记住出发前的重要小事",
    "url": "/pages/reminder/reminder"
  }
]},
  onLoad(){
    this.measureViewport()
    this.restoreTarget=true
    if(typeof wx.setNavigationBarTitle==='function')wx.setNavigationBarTitle({title:'旅行助手'})
    this.setData({showNotice:!wx.getStorageSync(NOTICE)})
  },
  onReady(){if(typeof wx.setNavigationBarTitle==='function')wx.setNavigationBarTitle({title:'旅行助手'})},
  onShow(){
    this.openAtLatest=Boolean(this.data.chatOpen)
    if(!this.data.chatOpen)this.setData({scrollInto:'home-top',showLatest:false})
    this.hidden=false
    this.measureViewport()
    if(typeof wx.setNavigationBarTitle==='function')wx.setNavigationBarTitle({title:'旅行助手'})
    if(typeof this.getTabBar==='function'&&this.getTabBar())this.getTabBar().init(0)
    if(request.isClearing()||request.isStale()||this.sessionKey&&this.currentSession()&&this.sessionKey!==this.currentSession()){
      this.resetPrivate()
      if(request.isClearing()||request.isStale())this.setData({error:request.error(request.isClearing()?'DATA_CLEARING':'UNAUTHENTICATED').message})
    }
    if(!this.pending&&!this.data.busy){
      const ask=wx.getStorageSync('jm_ask'),target=wx.getStorageSync('jm_adjust_trip')
      if(target){this.restoreTarget=false;this.targetId=target;wx.removeStorageSync('jm_adjust_trip');wx.removeStorageSync('jm_ask');this.setData({chatOpen:true,target:null,targetError:'',draftContext:null,input:'请帮我调整这条行程：'})}
      else if(ask){const fromQuiz=!!wx.getStorageSync('jm_quiz_plan');wx.removeStorageSync('jm_quiz_plan');this.restoreTarget=false;this.targetId='';this.setData({...(fromQuiz?{quizGuide:tripSummary(wx.getStorageSync('quiz_answers'))}:{quizGuide:null}),target:null,targetError:'',draftContext:null,chatOpen:true,input:String(ask).slice(0,1000)});wx.removeStorageSync('jm_ask')}
    }
    return this.load()
  },
  measureViewport(){
    if(this.inputFocused||this.data.keyboardHeight)return
    try{
      const info=typeof wx.getWindowInfo==='function'?wx.getWindowInfo():wx.getSystemInfoSync()
      if(Number.isFinite(info.windowHeight)&&info.windowHeight>0)this.setData({viewportHeight:info.windowHeight})
    }catch(_){}
  },
  onResize(){
    if(this.inputFocused||this.data.keyboardHeight){this.viewportNeedsMeasure=true;return}
    this.measureViewport()
  },
  inputFocus(){this.measureViewport();this.inputFocused=true},
  inputBlur(){this.setData({chatInputFocus:false});this.inputFocused=false;this.restoreViewport()},
  restoreViewport(){
    if(!this.viewportNeedsMeasure||this.data.keyboardHeight)return
    const measure=()=>{
      if(this.hidden||this.unloaded||this.data.keyboardHeight)return
      this.inputFocused=false
      this.measureViewport()
      this.viewportNeedsMeasure=false
    }
    if(typeof wx.nextTick==='function')wx.nextTick(measure)
    else measure()
  },
  keyboardHeightChange(e){
    if(this.hidden||this.unloaded)return
    const height=e.detail.height
    if(!Number.isFinite(height)||height<0)return
    const keyboardHeight=Math.min(height,this.data.viewportHeight||height)
    this.setData({keyboardHeight})
    const tab=typeof this.getTabBar==='function'&&this.getTabBar()
    if(tab)tab.setData({keyboardOpen:keyboardHeight>0})
    if(!keyboardHeight)this.restoreViewport()
  },
  onHide(){
    this.hidden=true;this.inputFocused=false;this.loadVersion=(this.loadVersion||0)+1;ui.stopLoading(this,wx)
    // The native picker can hide this page temporarily before returning a photo.
    this.setData({showHistory:false,historyEntries:[],scrollInto:'',loading:false,slowLoading:false,refreshing:false,keyboardHeight:0})
    const tab=typeof this.getTabBar==='function'&&this.getTabBar()
    if(tab)tab.setData({keyboardOpen:false})
  },
  onUnload(){this.unloaded=true;this.onHide()},
  currentSession(){return typeof user.sessionKey==='function'?user.sessionKey(request):''},
  resetPrivate(keepInput=false){
    this.pending=null;this.failed=null;this.pendingFoodSync=null;this.targetId='';this.restoreTarget=false;this.lastScroll=0;this.sessionKey='';this.myTripsLoaded=false
    this.resetEditSelection()
    this.setData({showHistory:false,historyEntries:[],archivedChats:[],viewingArchive:null,quizGuide:null,msgs:[],chatItems:[],myTrips:[],plan:null,answers:{},input:keepInput?this.data.input:'',target:null,targetError:'',draftContext:null,dates:{},lockedDates:{},stale:{},wantFoodRecommend:false,draftFoods:{},selectedDraftFoods:{},foodSync:null,version:0,ready:false,refreshing:false,pending:false,showLatest:false,scrollTop:0,scrollInto:''})
  },
  onScroll(e){
    if(!this.data.chatOpen)return
    const top=e.detail.scrollTop
    if(top<(this.lastScroll||0)-8&&(!this.data.showLatest||this.data.scrollInto)){
      const patch={}
      if(!this.data.showLatest)patch.showLatest=true
      if(this.data.scrollInto)patch.scrollInto=''
      this.setData(patch)
    }
    this.lastScroll=top
  },
  atLatest(){
    if(this.data.showLatest||this.data.scrollInto){
      const patch={}
      if(this.data.showLatest)patch.showLatest=false
      if(this.data.scrollInto)patch.scrollInto=''
      this.setData(patch)
    }
  },
  goLatest(){
    if(!this.data.chatOpen)return
    if(this.data.scrollInto!=='chat-bottom'){
      this.setData({showLatest:false,scrollInto:'chat-bottom'})
      return
    }
    this.setData({scrollInto:'',showLatest:false})
    const jump=()=>{if(!this.hidden&&!this.unloaded&&this.data.chatOpen)this.setData({scrollInto:'chat-bottom'})}
    if(typeof wx.nextTick==='function')wx.nextTick(jump);else jump()
  },
  apply(history,scroll=false){
    const tDec=Date.now()
    const dates={...this.data.dates},lockedDates={...this.data.lockedDates}
    for(const m of history.messages){
      if(m.saveDate){dates[m.id]=m.saveDate;lockedDates[m.id]=true}
      else if(m.draft&&!m.draft.target&&m.draft.conditions&&m.draft.conditions.startDate){dates[m.id]=m.draft.conditions.startDate;lockedDates[m.id]=true}
    }
    const last=history.messages[history.messages.length-1]
    const plan=last?.choices?.length?null:planView(history.planning)
    const latest=this.openAtLatest||scroll&&!this.data.showLatest
    const into=!this.data.chatOpen?'home-top':this.focusPlan?(plan?'plan-card':history.messages.length?'m-'+history.messages[history.messages.length-1].id:''):latest?'chat-bottom':''
    this.openAtLatest=false
    this.sessionKey=this.currentSession()
    const checked=history.routeCheck
    const reports=this.routeReports||new Map()
    if(checked)reports.set(checked.answerId,checked)
    const ids=new Set(history.messages.map(m=>m.id))
    for(const [id,report] of reports)if(!ids.has(id)||report.expiresAt<=Date.now())reports.delete(id)
    this.routeReports=reports
    const msgs=decorate(history.messages.map(m=>{
      const report=reports.get(m.id)
      return report?{...m,text:(report.assessment||m.text)+'\n\n自驾路线核对（查询时估算）\n'+report.text}:m
    })),decorateMs=Date.now()-tDec
    this.lastTimings={...(this.lastTimings||{}),decorateMs,messageCount:msgs.length}
    const archivedChats=Array.isArray(history.archives)?history.archives:[]
    this.setData({msgs,chatItems:msgs.map((m,i)=>({...m,isLastChat:i===msgs.length-1})),archivedChats,version:history.version,modelAvailable:history.modelAvailable,plan,...(!plan&&this.data.plan?{answers:{}}:{}),
      dates,lockedDates,ready:true,error:'',...(latest?{showLatest:false}:{}),scrollTop:this.lastScroll||0,scrollInto:into})
    this.focusPlan=false
  },
  async load(opts){
    if(this.hidden||this.data.busy)return
    const skipTrips=Boolean(opts&&opts.skipTrips&&!opts.type)
    const version=this.loadVersion=(this.loadVersion||0)+1,timings={}
    const s=this.currentSession(),keep=Boolean((this.data.msgs.length||this.data.plan||this.data.myTrips.length||this.data.ready)&&s&&this.sessionKey===s)
    if(!s){this.sessionKey='';this.myTripsLoaded=false}
    this.setData({loading:true,slowLoading:false,refreshing:keep,error:'',...(keep?(!this.targetId?{target:null}:{}):{msgs:[],myTrips:[],plan:null,target:null,ready:false})})
    ui.startLoading(this,wx,!keep)
    try{
      const tHist=Date.now()
      const history=await chat.call('history')
      timings.historyMs=Date.now()-tHist
      if(version!==this.loadVersion)return
      if(this.restoreTarget){
        this.restoreTarget=false
        const last=history.messages[history.messages.length-1],target=last&&last.draft&&last.draft.target
        if(target)this.targetId=target.id
      }
      this.apply(history)
      if(this.targetId){
        try{
          const tTarget=Date.now()
          const result=await trips.get(this.targetId)
          timings.targetTripMs=Date.now()-tTarget
          if(version!==this.loadVersion)return
          if(result.offline||result.trip.role!=='owner')throw new Error('调整行程需要联网，并且只能调整本人创建的行程')
          this.setEditTarget(result.trip)
        }catch(e){if(version!==this.loadVersion)return;this.setData({target:null,targetError:e.message})}
      }
    }catch(e){if(version===this.loadVersion){
      this.sessionKey='';this.myTripsLoaded=false
      if(request.isClearing()||request.isStale())this.resetPrivate(!request.isClearing()&&['NETWORK_ERROR','CLOUD_UNAVAILABLE'].includes(e.code))
      this.setData({msgs:[],myTrips:[],plan:null,target:null,ready:false,error:'历史暂时无法加载：'+e.message})
    }}
    finally{if(version===this.loadVersion){ui.stopLoading(this,wx);if(typeof wx.setNavigationBarTitle==='function')wx.setNavigationBarTitle({title:'旅行助手'});this.setData({loading:false,refreshing:false})}}
    if(version!==this.loadVersion)return
    if(skipTrips&&keep&&this.myTripsLoaded){this.lastTimings={...(this.lastTimings||{}),...timings};return}
    try{
      const tList=Date.now()
      const result=await trips.list('owned')
      timings.myTripsMs=Date.now()-tList
      if(version===this.loadVersion){this.myTripsLoaded=true;this.setData({myTrips:result.items.slice(0,6)})}
    }
    catch(_){if(version===this.loadVersion){this.myTripsLoaded=false;this.setData({myTrips:[]})}}
    this.lastTimings={...(this.lastTimings||{}),...timings}
  },
  openHistory(){
    const messages=(this.data.chatItems&&this.data.chatItems.length)?this.data.chatItems:(this.data.msgs||[])
    const entries=[]
    for(let i=0;i<messages.length;i++){
      const message=messages[i]
      if(message.role!=='user')continue
      const answer=messages[i+1]?.role==='assistant'?messages[i+1]:null
      const title=(message.isVision?'[识图] ':'')+(message.text||'旅行对话')
      entries.push({id:message.id,title,preview:answer?(answer.draft?'行程草稿 · '+answer.draft.title:(answer.text||'').slice(0,90)):'暂未收到回复'})
    }
    this.setData({showHistory:true,historyEntries:entries.reverse(),viewingArchive:null,chatInputFocus:false})
    if(typeof wx.hideKeyboard==='function')wx.hideKeyboard()
  },
  closeHistory(){this.setData({showHistory:false,historyEntries:[],viewingArchive:null})},
  openArchive(e){
    const id=e.currentTarget.dataset.id
    const found=(this.data.archivedChats||[]).find(item=>item.id===id)
    if(found)this.setData({viewingArchive:found})
  },
  closeArchive(){this.setData({viewingArchive:null})},
  keepHistoryOpen(){},
  selectHistory(e){
    const id=e.currentTarget.dataset.id
    const list=(this.data.chatItems&&this.data.chatItems.length)?this.data.chatItems:(this.data.msgs||[])
    if(!list.some(m=>m.id===id)){this.closeHistory();return}
    this.setData({showHistory:false,historyEntries:[],viewingArchive:null,scrollInto:'',showLatest:true})
    const jump=()=>{if(!this.hidden&&!this.unloaded&&this.data.chatOpen)this.setData({scrollInto:'m-'+id})}
    if(typeof wx.nextTick==='function')wx.nextTick(jump);else jump()
  },
  openDialect(){if(!this.pending&&!this.data.busy)wx.navigateTo({url:'/pages/dialect/dialect'})},
  goQuiz(){wx.navigateTo({url:'/pages/quiz/quiz'})},
  enterAgent(){this.setData({chatOpen:true,chatInputFocus:true});this.goLatest()},
  leaveAgent(){this.setData({chatOpen:false,chatInputFocus:false,keyboardHeight:0,showLatest:false,scrollInto:'home-top'});if(typeof wx.hideKeyboard==='function')wx.hideKeyboard();const tab=this.getTabBar&&this.getTabBar();if(tab)tab.setData({keyboardOpen:false})},
  closeNotice(){wx.setStorageSync(NOTICE,true);this.setData({showNotice:false})},
  about(){wx.navigateTo({url:'/pages/about/about?sec=1'})},
  tapTool(e){wx.navigateTo({url:e.currentTarget.dataset.url})},
  goAllTrips(){wx.switchTab({url:'/pages/trips/trips'})},
  openAgent(e){
    const id=e.currentTarget.dataset.id
    if(!/^[a-f0-9]{64}$/.test(id))return
    wx.navigateTo({url:'/pages/agent-view/agent-view?id='+id})
  },
  openTrip(e){const id=e.currentTarget.dataset.id;if(/^[a-f0-9]{64}$/.test(id))wx.navigateTo({url:'/pages/cloud-trip/cloud-trip?id='+id})},
  openSpot(e){const id=e.currentTarget.dataset.id;if(getSpot(id))wx.navigateTo({url:'/pages/spot/spot?id='+id})},
  copySource(e){
    const {id,index}=e.currentTarget.dataset,m=this.data.msgs.find(m=>m.id===id),source=m&&m.sources&&m.sources[Number(index)]
    if(source&&source.status==='verified'&&/^https:\/\//.test(source.url))wx.setClipboardData({data:source.url})
  },
  onInput(e){if(!this.pending&&!this.data.busy)this.setData({input:e.detail.value,operationError:''})},
  tapQuick(e){if(!this.pending&&!this.data.busy)this.setData({chatOpen:true,chatInputFocus:true,input:e.currentTarget.dataset.q})},
  tapCard(e){
    if(this.pending||this.data.busy)return
    const card=(this.data.welcomeCards||[]).find(c=>c.key===e.currentTarget.dataset.k)
    if(!card)return
    if(card.url){wx.switchTab({url:card.url});return}
    this.setData({chatOpen:true,chatInputFocus:true,input:card.q,operationError:''})
  },
  resetEditSelection(){
    this.editTarget=null
    this.setData({editDay:-1,editStop:0,stopLabels:[]})
  },
  setEditTarget(trip){
    const changed=this.editTarget?.id!==trip.id||this.editTarget.version!==trip.version
    if(changed)this.resetEditSelection()
    this.editTarget=trip
    const dayLabels=['选择调整哪一天',...trip.days.map((day,i)=>'第 '+(i+1)+' 天 · '+day.date)]
    const patch={target:{id:trip.id,name:trip.name,dayLabels},targetError:''}
    if(trip.days.length===1&&(changed||this.data.editDay<0)){
      const day=trip.days[0]
      patch.editDay=0
      patch.editStop=0
      patch.stopLabels=['整天',...(day.items||[]).map(stopOptionLabel)]
    }
    this.setData(patch)
  },
  chooseEditDay(e){
    if(this.pending||this.data.busy||!this.data.target)return
    const editDay=Number(e.detail.value)-1,day=this.editTarget?.days[editDay]
    if(editDay===-1){this.setData({editDay,editStop:0,stopLabels:[]});return}
    if(!day)return
    this.setData({editDay,editStop:0,stopLabels:['整天',...day.items.map(stopOptionLabel)],operationError:''})
  },
  chooseEditStop(e){
    if(this.pending||this.data.busy||!this.data.target)return
    const editStop=Number(e.detail.value)
    if(this.data.stopLabels[editStop])this.setData({editStop,operationError:''})
  },
  clearTarget(){if(!this.pending&&!this.data.busy){this.restoreTarget=false;this.targetId='';this.resetEditSelection();this.setData({target:null,targetError:'',draftContext:null,operationError:''})}},
  async send(){
    if(this.data.busy||this.data.showNotice||this.data.loading)return
    if(this.pending){if(this.pending.action==='send')return this.run();return}
    if(!this.data.ready){this.setData({operationError:'请先重试加载历史，或开始新对话',retryLabel:'重新读取'});return}
    if(this.targetId&&!this.data.target){this.setData({operationError:'待调整行程尚未读取成功，请重试加载或取消关联',retryLabel:'重新读取'});return}
    const message=this.data.input.trim()
    if(!message||message.length>1000){this.setData({operationError:'请输入 1–1000 字的问题',retryLabel:'重试提交'});return}
    return this.sendWithText(message)
  },
  async sendWithText(message){
    const text=String(message||'').trim().slice(0,1000)
    if(!text)return
    const last=this.data.msgs[this.data.msgs.length-1]
    const draftId=this.data.draftContext?.id
    let scope
    if(this.targetId){
      const {editDay,editStop}=this.data
      if(editDay<0){this.setData({operationError:'请先选择调整哪一天',retryLabel:'重试提交'});return}
      scope={baseVersion:this.editTarget.version,day:editDay+1}
      if(editStop)scope.itemIndex=editStop
    }
    const hasDraft=!!last?.draft
    const data=chat.question(text,this.data.version,this.targetId,hasDraft,draftId,scope)
    if(!this.targetId){
      data.conversation=true
    }
    if(this.data.showLatest)this.setData({showLatest:false})
    this.pending={action:'send',id:request.newRequestId(),data,input:this.data.input}
    return this.run()
  },
  pickSpan(e){if(!this.pending&&!this.data.busy){const answers={...this.data.answers,span:Number(e.currentTarget.dataset.v)};this.setData({answers,clarifyTip:clarifyHint(this.data.plan,answers)})}},
  pickTransport(e){if(!this.pending&&!this.data.busy){const answers={...this.data.answers,transport:e.currentTarget.dataset.v};this.setData({answers,clarifyTip:clarifyHint(this.data.plan,answers)})}},
  pickPlanDate(e){if(!this.pending&&!this.data.busy){const answers={...this.data.answers,startDate:e.detail.value,datePending:false};this.setData({answers,clarifyTip:clarifyHint(this.data.plan,answers)})}},
  pickDatePending(){if(!this.pending&&!this.data.busy){const answers={...this.data.answers,startDate:'',datePending:true};this.setData({answers,clarifyTip:clarifyHint(this.data.plan,answers)})}},
  pickOriginPreset(e){
    if(this.pending||this.data.busy)return
    const preset=ORIGIN_PRESETS[Number(e.currentTarget.dataset.i)]
    if(!preset)return
    this.setData({answers:{...this.data.answers,origin:preset.name,originLocation:preset.location},originResults:[],originTip:''})
  },
  clearPlanOrigin(){
    if(this.pending||this.data.busy)return
    const next={...this.data.answers};delete next.origin;delete next.originLocation
    this.setData({answers:next,originQuery:'',originResults:[],originTip:''})
  },
  onOriginInput(e){if(!this.pending&&!this.data.busy)this.setData({originQuery:e.detail.value,originTip:''})},
  async searchPlanOrigin(){
    if(this.pending||this.data.busy||this.data.originSearching)return
    const keyword=String(this.data.originQuery||'').trim()
    if(!keyword){this.setData({originTip:'请输入出发地名称（如酒店、车站或商圈）'});return}
    this.setData({originSearching:true,originTip:'',originResults:[]})
    try{
      const res=await request.call('place.search',{keyword:keyword.slice(0,40),district:'江门市',limit:5})
      const items=(res&&res.items)||[]
      if(!this.unloaded)this.setData({originSearching:false,originResults:items,originTip:items.length?'':'未找到匹配地点，可换个关键词重试'})
    }catch(err){
      if(!this.unloaded)this.setData({originSearching:false,originTip:err.message||'出发地搜索失败，可直接选择常用枢纽'})
    }
  },
  chooseOriginCandidate(e){
    if(this.pending||this.data.busy)return
    const item=(this.data.originResults||[])[Number(e.currentTarget.dataset.i)]
    if(!item||!item.location)return
    this.setData({answers:{...this.data.answers,origin:item.name,originLocation:item.location},originQuery:item.name,originResults:[],originTip:''})
  },
  locatePlanOrigin(){
    if(this.pending||this.data.busy)return
    if(typeof wx.getLocation!=='function'){
      this.setData({originTip:'当前环境暂不支持定位，请直接在下方搜索出发点或选常用枢纽。'})
      return
    }
    this.setData({originTip:'正在获取当前位置…'})
    wx.getLocation({
      type:'gcj02',
      success:res=>{
        if(this.unloaded)return
        if(Number.isFinite(res.latitude)&&Number.isFinite(res.longitude)){
          this.setData({
            answers:{...this.data.answers,origin:'当前定位',originLocation:{lat:res.latitude,lng:res.longitude,coordinateSystem:'GCJ-02'}},
            originResults:[],
            originTip:'已定位当前位置作为出发点'
          })
        }else{
          this.setData({originTip:'未获取到有效坐标，请搜索或选择常用出发点。'})
        }
      },
      fail:()=>{
        if(!this.unloaded)this.setData({originTip:'当前小程序未开通或未授权定位，请在下方搜索出发点或点常用枢纽。'})
      }
    })
  },
  toggleWantFood(){if(!this.pending&&!this.data.busy)this.setData({wantFoodRecommend:!this.data.wantFoodRecommend})},
  async loadDraftFoods(e){
    const id=typeof e==='string'?e:e?.currentTarget?.dataset?.id
    const m=this.data.msgs.find(x=>x.id===id)
    if(!m||!m.draft||m.draft.target||m.savedTripId)return
    const cur=this.data.draftFoods[id]
    if(cur&&cur.loading)return
    this.setData({['draftFoods.'+id]:{open:true,loading:true,error:'',days:[]}})
    try{
      const byDistrict=new Map()
      const allDistricts=[...new Set((m.draft.days||[]).flatMap(draftDayDistricts))]
      const queryList=allDistricts.length?allDistricts:['']
      for(const d of queryList){
        const res=await request.call('knowledge.search',d?{district:d,cat:'food',limit:20}:{cat:'food',limit:20})
        byDistrict.set(d,res.items||[])
      }
      const pickedByDay=(this.data.selectedDraftFoods&&this.data.selectedDraftFoods[id])||{}
      const days=(m.draft.days||[]).map((day,di)=>{
        const ds=draftDayDistricts(day)
        const raw=ds.length?ds.flatMap(d=>byDistrict.get(d)||[]):(byDistrict.get('')||[])
        const seen=new Set(),items=[]
        const chosen=new Set(pickedByDay[di]||[])
        for(const it of raw){
          if(!seen.has(it.id)){seen.add(it.id);items.push({...it,checked:chosen.has(it.id)})}
        }
        return {dayIndex:di,dayLabel:'第 '+(di+1)+' 天'+(ds.length?'（'+ds.join('、')+'）':''),items}
      })
      if(!this.unloaded)this.setData({['draftFoods.'+id]:{open:true,loading:false,error:'',days}})
    }catch(err){
      if(!this.unloaded)this.setData({['draftFoods.'+id]:{open:true,loading:false,error:err.message||'当地美食加载失败，可直接保存行程',days:[]}})
    }
  },
  skipDraftFoods(e){
    const id=e.currentTarget.dataset.id
    const nextSelected={...this.data.selectedDraftFoods}
    delete nextSelected[id]
    this.setData({['draftFoods.'+id]:{open:false,loading:false,error:'',days:[]},selectedDraftFoods:nextSelected})
  },
  toggleDraftFood(e){
    if(this.pending||this.data.busy)return
    const {id,di,fid}=e.currentTarget.dataset
    const dayIdx=Number(di)
    const msgFoods=this.data.draftFoods[id]
    if(!msgFoods||!msgFoods.days[dayIdx])return
    const currentMsgSel={...(this.data.selectedDraftFoods[id]||{})}
    const set=new Set(currentMsgSel[dayIdx]||[])
    if(set.has(fid))set.delete(fid)
    else{
      if(set.size>=20){wx.showToast({title:'每天最多选 20 项当地美食',icon:'none'});return}
      set.add(fid)
    }
    currentMsgSel[dayIdx]=[...set]
    const nextDays=msgFoods.days.map((d,idx)=>idx===dayIdx?{...d,items:d.items.map(it=>({...it,checked:set.has(it.id)}))}:d)
    this.setData({
      ['selectedDraftFoods.'+id]:currentMsgSel,
      ['draftFoods.'+id+'.days']:nextDays
    })
  },
  submitClarify(){
    if(this.pending||this.data.busy||!this.data.ready)return
    const a=this.data.answers,conditions={}
    if(a.span!==undefined)conditions.span=a.span
    if(a.transport)conditions.transport=a.transport
    if(a.datePending)conditions.startDate=null
    else if(a.startDate)conditions.startDate=a.startDate
    if(a.origin){
      conditions.origin=a.origin
      if(a.originLocation)conditions.originLocation=a.originLocation
    }
    if(!Object.keys(conditions).length){this.setData({operationError:'请先选择要补充的条件'});return}
    if(this.data.showLatest)this.setData({showLatest:false})
    this.pending={action:'send',id:request.newRequestId(),data:{message:clarifySummaryText(conditions),version:this.data.version,conversation:true,conditions},input:null}
    this.setData({answers:{},clarifyTip:'',originResults:[],originTip:''})
    return this.run()
  },
  chooseAlternative(e){
    const choice=e.currentTarget.dataset.choice
    if(this.pending||this.data.busy||!this.data.msgs[this.data.msgs.length-1]?.choices?.includes(choice))return
    this.setData({input:choice})
    return this.send()
  },
  confirmPlan(){
    if(this.data.busy)return
    if(this.pending){if(this.pending.action==='plan')return this.run();return}
    const p=this.data.plan
    if(!p||p.status!=='ready'||!p.summaryId)return
    if(this.data.showLatest)this.setData({showLatest:false})
    this.pending={action:'plan',id:request.newRequestId(),data:{message:'确认生成行程',conversation:true,version:this.data.version,summaryId:p.summaryId}}
    return this.run()
  },
  editPlan(){
    if(this.pending||this.data.busy)return
    this.setData({input:'修改条件：',operationError:''})
  },
  resetChat(keepArchive=true){
    if(this.data.busy||this.pending&&this.pending.action==='save')return
    if(this.pending&&this.pending.action==='reset')return this.run()
    const data={}
    if(keepArchive){
      const hasAny=(this.data.msgs&&this.data.msgs.length)
      if(hasAny){
        data.keepArchive=true
      }
    }
    this.pending={action:'reset',id:request.newRequestId(),data}
    return this.run()
  },
  newChat(){return this.resetChat(true)},
  clearHistory(){
    if(this.data.busy||this.pending&&this.pending.action==='save')return
    wx.showModal({title:'清空会话历史',content:'删除云端的问题、回答和草稿。已保存的行程会保留。',success:r=>{if(r.confirm&&!this.data.busy)this.resetChat(false)}})
  },
  dateChange(e){
    const id=e.currentTarget.dataset.id
    if(this.pending||this.data.busy||this.data.lockedDates[id])return
    this.setData({dates:{...this.data.dates,[id]:e.detail.value},operationError:''})
  },
  saveDraft(e){
    if(this.data.busy)return
    const id=e.currentTarget.dataset.id
    if(this.pending){if(this.pending.action==='save'&&this.pending.data.messageId===id)return this.run();return}
    const m=this.data.msgs.find(m=>m.id===id)
    if(!m||!m.draft||m.savedTripId||this.data.stale[id])return
    const data={messageId:id},draft=m.draft
    if(draft.target&&!draft.scope){this.setData({operationError:'请先重新选择修改范围并生成预览',retryLabel:'重新调整'});return}
    if(!draft.target){
      data.startDate=m.saveDate||this.data.dates[id]
      const known=draft.conditions&&draft.conditions.startDate
      if(known&&!data.startDate)delete data.startDate
      else if(!/^20\d\d-\d\d-\d\d$/.test(data.startDate||'')){this.setData({operationError:'请先选择出发日期',retryLabel:'重试提交'});return}
    }
    const content=draft.target
      ? '将更新「'+draft.target.name+'」第 '+draft.scope.day+' 天'+(draft.scope.itemIndex?'的第 '+draft.scope.itemIndex+' 个地点。':'的安排。')
      : '将从 '+(data.startDate||draft.conditions.startDate)+' 出发的「'+draft.title+'」保存到我的行程。'
    wx.showModal({title:draft.target?'应用修改':'保存为行程',content,success:r=>{
      if(!r.confirm||this.hidden||this.pending||this.data.busy)return
      this.pending={action:'save',id:request.newRequestId(),data}
      if(data.startDate)this.setData({lockedDates:{...this.data.lockedDates,[id]:true}})
      this.run()
    }})
  },
  adjustDraft(e){
    if(this.pending||this.data.busy)return
    const m=this.data.msgs.find(m=>m.id===e.currentTarget.dataset.id)
    if(!m||!m.draft)return
    const target=m.savedTripId?{id:m.savedTripId,name:m.draft.target?m.draft.target.name:m.draft.title}:m.draft.target
    this.restoreTarget=false;this.targetId=target?target.id:''
    this.resetEditSelection()
    this.setData({target:null,targetError:'',draftContext:{id:m.id,title:m.draft.title},operationError:'',input:'请调整「'+m.draft.title+'」草稿：'})
    if(target)return this.load({skipTrips:true})
  },
  async run(){
    if(this.hidden||this.data.busy||!this.pending)return
    const p=this.pending,version=this.loadVersion=(this.loadVersion||0)+1,tAction=Date.now()
    this.setData({busy:true,pending:true,loading:false,operationError:''})
    let refresh=false,refreshMyTrips=false
    try{
      const result=await chat.call(p.action,p.data,p.id)
      this.lastTimings={...(this.lastTimings||{}),action:p.action,actionMs:Date.now()-tAction}
      if(this.unloaded)return
      this.pending=null;this.failed=null
      if(p.action==='send'){
        this.setData({draftContext:null,quizGuide:null})
      }
      if(p.action==='send'&&this.data.input===p.input)this.setData({input:''})
      if(p.action==='reset'){
        this.restoreTarget=false;this.targetId='';this.lastScroll=0;this.pendingFoodSync=null
        this.resetEditSelection()
        this.setData({input:'',target:null,targetError:'',draftContext:null,dates:{},lockedDates:{},stale:{},wantFoodRecommend:false,draftFoods:{},selectedDraftFoods:{},foodSync:null,quizGuide:null,showLatest:false,scrollTop:0,scrollInto:'',showHistory:false,viewingArchive:null})
      }
      let nextFoodSync=null
      if(p.action==='save'){
        this.myTripsLoaded=false
        this.pendingFoodSync=null
        const msgSel=this.data.selectedDraftFoods&&this.data.selectedDraftFoods[p.data.messageId]
        const hasPicked=msgSel&&Object.values(msgSel).some(arr=>Array.isArray(arr)&&arr.length>0)
        if(hasPicked&&result&&result.trip){
          const route=trips.routeOf(result.trip)
          route.days=route.days.map((d,idx)=>{
            const ids=msgSel[idx]
            return Array.isArray(ids)&&ids.length?{...d,localFoodIds:[...new Set(ids)]}:d
          })
          const syncRequestId=request.newRequestId()
          try{
            result.trip=await trips.update(result.trip,route,syncRequestId)
          }catch(syncErr){
            const uncertain=Boolean(syncErr&&syncErr.uncertain)
            const conflict=syncErr&&syncErr.code==='CONFLICT'
            if(!conflict){
              this.pendingFoodSync={trip:result.trip,route,requestId:syncRequestId,messageId:p.data.messageId,uncertain}
            }
            this.failed={kind:'foodSync',tripId:result.trip.id}
            nextFoodSync={
              tripId:result.trip.id,
              uncertain,
              canRetry:!conflict,
              error:conflict
                ? '行程已保存，但行程已被其他操作更新；请点「查看行程」在详情中补选当地美食。'
                : uncertain
                  ? '行程已保存，但所选当地美食同步结果未确认；可重试确认同一次同步（不会重复创建行程），或直接查看行程。'
                  : '行程已保存，但所选当地美食暂未同步；可重试同步，或直接查看行程。'
            }
          }
        }
      }
      if(!this.hidden&&version===this.loadVersion){
        if(p.action==='save'&&result.trip.id===this.targetId)this.setEditTarget(result.trip)
        this.apply(p.action==='save'?result.history:result,p.action==='send'||p.action==='plan')
        if(p.action==='save')this.setData({foodSync:nextFoodSync})
        if(p.action==='plan'&&this.data.wantFoodRecommend){
          const msgs=(result&&result.messages)||[]
          const last=msgs[msgs.length-1]
          if(last&&last.draft&&!last.draft.target)this.loadDraftFoods(last.id)
        }
        if(p.action==='save')refreshMyTrips=true
      }
      else refresh=true
    }catch(e){
      this.lastTimings={...(this.lastTimings||{}),action:p.action,actionMs:Date.now()-tAction,errorCode:e.code||'ERROR'}
      if(this.unloaded)return
      this.failed={operation:p,code:e.code,requestId:e.requestId||p.id}
      if(!e.uncertain&&!['AI_BUSY','INTERNAL_ERROR'].includes(e.code))this.pending=null
      if(e.code==='CONFLICT'&&p.action==='save')this.setData({stale:{...this.data.stale,[p.data.messageId]:true}})
      if(e.code==='AI_PLAN_DATE_CONFLICT'&&p.action==='save'){const id=p.data.messageId;this.setData({lockedDates:{...this.data.lockedDates,[id]:false},dates:{...this.data.dates,[id]:''}})}
      const summaryChanged=p.action==='plan'&&['AI_PLAN_SUMMARY_CHANGED','AI_HISTORY_CHANGED'].includes(e.code)
      if(summaryChanged){refresh=true;this.focusPlan=true}
      if(e.code==='CONFLICT'&&p.action==='send'){this.resetEditSelection();refresh=true}
      const text=p.action==='plan'&&e.code==='AI_HISTORY_CHANGED'
        ? '条件已在其他会话更新，请核对最新摘要后再点“确认生成”。'
        : e.message+(this.pending?'。请重试确认同一次操作。':e.code==='CONFLICT'?'。请重新生成修改预览。':e.code==='AI_PLAN_SUMMARY_CHANGED'?'。请查看最新摘要后再点“确认生成”。':'')
      const retryLabel=e.code==='AI_EDIT_CONTAINS_USER_PLACES'&&this.targetId
        ? '去编辑路线'
        : summaryChanged
          ? '查看最新摘要'
          : p.action==='save'&&e.code==='CONFLICT'
            ? '重新生成预览'
            : '重试提交'
      this.setData({operationError:text,retryLabel})
      if(['AI_DRAFT_CHANGED','AI_DRAFT_NOT_FOUND'].includes(e.code))refresh=true
      if(['AI_HISTORY_CHANGED','DATA_CLEARED','DATA_CLEARING','UNAUTHENTICATED'].includes(e.code)){
        if(e.code==='AI_HISTORY_CHANGED'){const s=this.currentSession();this.setData(s&&this.sessionKey===s?{ready:false}:{msgs:[],plan:null,target:null,ready:false})}
        else this.resetPrivate()
        refresh=true
      }
    }finally{
      if(!this.unloaded){
        this.setData({busy:false,pending:!!this.pending})
        if(!this.hidden&&(refresh||version!==this.loadVersion))await this.load({skipTrips:!refreshMyTrips})
        else if(!this.hidden&&refreshMyTrips){
          try{const r=await trips.list('owned');if(!this.hidden&&!this.unloaded){this.myTripsLoaded=true;this.setData({myTrips:r.items.slice(0,6)})}}catch(_){}
        }
      }
    }
  },
  openSavedTrip(e){
    const id=e&&e.currentTarget&&e.currentTarget.dataset&&e.currentTarget.dataset.id
      || this.data.foodSync&&this.data.foodSync.tripId
      || this.pendingFoodSync&&this.pendingFoodSync.trip&&this.pendingFoodSync.trip.id
      || ''
    if(/^[a-f0-9]{64}$/.test(id))wx.navigateTo({url:'/pages/cloud-trip/cloud-trip?id='+id})
  },
  async retryFoodSync(){
    const pending=this.pendingFoodSync
    if(!pending||this.data.busy||this.hidden)return
    this.setData({busy:true})
    try{
      const updated=await trips.update(pending.trip,pending.route,pending.requestId)
      if(this.unloaded)return
      this.pendingFoodSync=null
      if(this.failed&&this.failed.kind==='foodSync')this.failed=null
      if(updated.id===this.targetId)this.setEditTarget(updated)
      this.setData({foodSync:null})
      if(!this.hidden&&typeof wx.showToast==='function')wx.showToast({title:'已同步当地美食'})
    }catch(syncErr){
      if(this.unloaded)return
      const conflict=syncErr&&syncErr.code==='CONFLICT'
      const uncertain=Boolean(syncErr&&syncErr.uncertain)
      if(conflict)this.pendingFoodSync=null
      else pending.uncertain=uncertain
      this.setData({
        foodSync:{
          tripId:pending.trip.id,
          uncertain,
          canRetry:!conflict,
          error:conflict
            ? '行程已被其他操作更新，请点「查看行程」在详情中核对或补选当地美食。'
            : uncertain
              ? '当地美食同步结果仍未确认，请再次重试确认，或直接查看行程。'
              : (syncErr&&syncErr.message||'当地美食暂未同步')+'；可重试同步，或直接查看行程。'
        }
      })
    }finally{
      if(!this.unloaded)this.setData({busy:false})
    }
  },
  retry(){
    if(this.pending)return this.run()
    const failed=this.failed
    if(failed&&failed.kind==='foodSync'){
      this.openSavedTrip()
      return
    }
    if(failed&&failed.code==='AI_EDIT_CONTAINS_USER_PLACES'&&this.targetId){
      this.failed=null
      this.setData({operationError:''})
      wx.navigateTo({url:'/pages/cloud-trip/cloud-trip?id='+this.targetId})
      return
    }
    if(!failed&&this.data.foodSync){
      this.openSavedTrip()
      return
    }
    if(!failed&&(!this.data.ready||this.targetId&&!this.data.target))return this.load()
    if(!failed||failed.operation.action==='send')return this.send()
    if(failed.operation.action==='plan'){
      if(['AI_PLAN_SUMMARY_CHANGED','AI_HISTORY_CHANGED'].includes(failed.code)){
        if(!this.data.ready)return this.load({skipTrips:true})
        this.failed=null
        const into=this.data.plan?'plan-card':this.data.msgs.length?'m-'+this.data.msgs[this.data.msgs.length-1].id:''
        this.setData({operationError:'',scrollInto:''})
        const focus=()=>{if(!this.hidden&&!this.unloaded&&into)this.setData({scrollInto:into})}
        if(typeof wx.nextTick==='function')wx.nextTick(focus);else focus()
        return
      }
      return this.confirmPlan()
    }
    if(failed.operation.action==='reset')return this.newChat()
    const event={currentTarget:{dataset:{id:failed.operation.data.messageId}}}
    return failed.code==='CONFLICT'?this.adjustDraft(event):this.saveDraft(event)
  },
  onShareAppMessage(){return {title:'Go 邑 · 江门影视粤语导览与行程助手',path:'/pages/ai/ai'}}
})
