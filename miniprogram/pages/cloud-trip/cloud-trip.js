const trips = require('../../services/trips')
const routePreviewActions = require('./route-preview')
const placeEditorActions = require('./place-editor')
const features = require('../../config/features')
const request = require('../../services/request')
const user = require('../../services/user')
const ui = require('../../utils/ui')
const {KIND_NAME,MEAL_NAME,formatSpot} = require('../../utils/schedule')
const {SPOTS,getSpot} = require('../../data/spot-data')
const PERIODS = ['上午','下午','晚上','未定']
const ROUTE_FIELDS = {name:'名称',city:'目的地',startDate:'出发日期'}
function summaryLabel({fields,days}) {
  return [...fields.map(field=>ROUTE_FIELDS[field]),...days.map(day=>'第 '+day+' 天')].join('、')||'路线内容相同'
}
function placeSig(place) {
  if (!place || !place.location) return ''
  return [place.address || '',place.location.lat,place.location.lng,place.providerPoiId || ''].join(',')
}
function stopSig(stop) {
  return [stop.period||'',stop.kind||'',stop.name||'',stop.meal||'',stop.plannedArrival||'',stop.durationMinutes||'',stop.note||'',placeSig(stop.place)].join('|')
}
function endpointSig(ep) {
  if (!ep) return ''
  return [ep.kind||'',ep.name||'',placeSig(ep.place)].join('|')
}
function snapshotEndpoint(ep,otherEp,changed,kind) {
  if (!ep) return null
  const loc = ep.place && ep.place.location
  return {
    name:ep.name,
    kindLabel:ep.kind === 'hotel' ? '酒店' : '地点',
    addressText:ep.place && ep.place.address || '',
    coordText:loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng) ? loc.lat.toFixed(4)+','+loc.lng.toFixed(4) : '',
    diff:changed && endpointSig(ep) !== endpointSig(otherEp) ? kind : ''
  }
}
function foodNames(ids,foodMap) {
  return (ids || []).map(id => {
    if (foodMap && foodMap.has(id)) return foodMap.get(id).name
    const poi = placeEditorActions.POI_BY_ID.get(id)
    return poi ? poi.name : id
  })
}
function decorateDiffRoute(route,otherRoute,changedDaysSet,kind,foodMap) {
  if(!route||!Array.isArray(route.days))return route
  const otherDays=(otherRoute&&otherRoute.days)||[]
  return {
    ...route,
    days:route.days.map((day,idx)=>{
      const changed=changedDaysSet.has(idx+1)
      const otherDay=otherDays[idx]||{}
      const otherSigs=new Set((otherDay.items||[]).map(stopSig))
      const items=(day.items||[]).map(stop=>{
        const loc=stop.place&&stop.place.location
        return {
          ...stop,
          kindLabel:KIND_NAME[stop.kind]||'',
          mealLabel:stop.kind==='restaurant'?(MEAL_NAME[stop.meal]||''):'',
          addressText:stop.place&&stop.place.address||'',
          coordText:loc&&Number.isFinite(loc.lat)&&Number.isFinite(loc.lng)?loc.lat.toFixed(4)+','+loc.lng.toFixed(4):'',
          diff:changed&&!otherSigs.has(stopSig(stop))?kind:''
        }
      })
      const originView=snapshotEndpoint(day.routeEndpoints&&day.routeEndpoints.origin,otherDay.routeEndpoints&&otherDay.routeEndpoints.origin,changed,kind)
      const destinationView=snapshotEndpoint(day.routeEndpoints&&day.routeEndpoints.destination,otherDay.routeEndpoints&&otherDay.routeEndpoints.destination,changed,kind)
      const foods=foodNames(day.localFoodIds,foodMap)
      const foodsDiff=changed&&JSON.stringify(day.localFoodIds||[])!==JSON.stringify(otherDay.localFoodIds||[])?kind:''
      return {...day,changed,items,originView,destinationView,foodSummary:foods.join('、'),foodsDiff}
    })
  }
}
function decoratePreview(preview,foodMap) {
  const changedDaysSet=new Set((preview.summary&&preview.summary.days)||[])
  return {
    ...preview,
    summaryLabel:summaryLabel(preview.summary),
    beforeView:decorateDiffRoute(preview.currentRoute,preview.route,changedDaysSet,'removed',foodMap),
    afterView:decorateDiffRoute(preview.route,preview.currentRoute,changedDaysSet,'added',foodMap)
  }
}
function savedLabel(timestamp) {
  const local = new Date(timestamp+8*3600000)
  return local.toISOString().slice(0,16).replace('T',' ')
}
function buildGroups(enriched) {
  const groups = []
  for (const item of enriched) {
    const period = item.period || '未定'
    const last = groups[groups.length - 1]
    if (last && last.period === period) last.items.push(item)
    else groups.push({period,items:[item]})
  }
  return groups
}
function formatEndpointView(ep,roleLabel) {
  if (!ep) return null
  return {
    roleLabel,
    name:ep.name,
    kindLabel:ep.kind === 'hotel' ? '酒店' : '自定义起终点',
    addressText:ep.place && ep.place.address || '',
    location:ep.place && ep.place.location || null
  }
}
function display(trip,foodMap) {
  const days = (trip.days || []).map(day => {
    const enriched = (day.items || []).map((item,idx) => ({
      ...formatSpot(item,idx+1,day.schedule),
      durationLabel:item.durationMinutes ? item.durationMinutes+' 分钟' : (getSpot(item.spotId) || {}).suggestedDuration || ''
    }))
    const groups = buildGroups(enriched)
    const ep = day.routeEndpoints || {}
    const localFoods = (day.localFoodIds || []).map(id => {
      if (foodMap && foodMap.has(id)) return foodMap.get(id)
      const local = placeEditorActions.POI_BY_ID.get(id)
      return local
        ? {id,name:local.name,district:local.district||'',summary:local.summary||'',missing:false}
        : {id,name:id,district:'',summary:'',missing:false}
    })
    return {
      ...day,
      groups,
      orderedItems:enriched,
      originView:formatEndpointView(ep.origin,'当天出发'),
      destinationView:formatEndpointView(ep.destination,'当天入住/终点'),
      localFoods
    }
  })
  return {trip,viewDays:days,endDate:days.length ? days[days.length-1].date : '',budgetLabel:trip.budgetCents === undefined ? '' : (trip.budgetCents/100).toFixed(2)}
}
Page({
  ...routePreviewActions,
  ...placeEditorActions,
  data:{periods:PERIODS,trip:null,loading:true,slowLoading:false,refreshing:false,error:'',mutationError:'',offline:false,saving:false,editing:false,form:null,formFoodViews:[],placeEditor:null,foodPicker:null,conflict:false,features,
    historyOpen:false,historyLoading:false,historyItems:[],historyPreview:null,historyError:'',restorePending:false,savedRouteDays:[]},
  onLoad(query) { this.tripId=query.id;wx.hideShareMenu() },
  onShow() {
    this.hidden=false
    if(this.deleted){wx.switchTab({url:'/pages/trips/trips'});return}
    const s=typeof user.sessionKey==='function'?user.sessionKey(request):''
    if(request.isClearing()||request.isStale()||this.sessionKey&&this.sessionKey!==s){this.sessionKey='';this.setData({trip:null,viewDays:[]})}
    if(!this.data.trip||this.data.conflict||!this.data.editing&&!this.pendingMutation)return this.load()
  },
  onHide() {
    this.hidden=true;this.loadVersion=(this.loadVersion||0)+1;this.closeHistory();this.closeRoutePreview();this.closePlaceEditor();this.closeFoodPicker();ui.stopLoading(this,wx)
    const s=typeof user.sessionKey==='function'?user.sessionKey(request):''
    const clear=this.data.trip&&this.data.trip.role==='viewer'||request.isClearing()||request.isStale()||Boolean(this.sessionKey&&this.sessionKey!==s)
    if(clear)this.sessionKey=''
    this.setData({loading:false,slowLoading:false,refreshing:false,...(clear?{trip:null,viewDays:[]}:{})})
  },
  onUnload() {this.onHide();this.unloaded=true},
  openMembers() {wx.navigateTo({url:'/pages/members/members?id='+encodeURIComponent(this.tripId)})},
  openReminders() {if(this.data.trip && this.data.trip.role==='owner'&&!this.data.offline)wx.navigateTo({url:'/pages/reminder/reminder?id='+encodeURIComponent(this.tripId)})},
  adjustWithAI() {
    if(!this.data.trip||this.data.trip.role!=='owner'||this.data.offline||this.data.editing||this.data.saving||this.pendingMutation)return
    wx.setStorageSync('jm_adjust_trip',this.tripId)
    wx.switchTab({url:'/pages/ai/ai'})
  },
  canReadHistory() {
    return !this.hidden&&!this.data.offline&&!this.data.loading&&!this.data.editing&&!this.data.saving&&this.data.trip?.role==='owner'
  },
  closeHistory() {
    if(this.pendingMutation?.kind==='restore')return
    this.historyRead=(this.historyRead||0)+1
    this.setData({historyOpen:false,historyLoading:false,historyItems:[],historyPreview:null,historyError:''})
  },
  openHistory() {return this.readHistory()},
  previewVersion(e) {return this.readHistory(Number(e.currentTarget.dataset.version))},
  async readHistory(version) {
    if(!this.canReadHistory()||this.pendingMutation)return
    const read=this.historyRead=(this.historyRead||0)+1
    const isCurrent=()=>read===this.historyRead&&!this.hidden
    this.setData({historyOpen:true,historyLoading:true,historyError:'',historyPreview:null})
    try {
      if(version===undefined){
        const history=await trips.history(this.tripId)
        if(isCurrent())this.setData({historyItems:history.items.map(item=>({...item,savedLabel:savedLabel(item.savedAt),summaryLabel:summaryLabel(item.summary)}))})
      }else{
        const preview=await trips.historyPreview(this.tripId,version)
        if(isCurrent())this.setData({historyPreview:decoratePreview(preview,this.foodDetailsMap)})
      }
    }catch(e){if(isCurrent())this.setData({historyError:e.message})}
    finally{if(isCurrent())this.setData({historyLoading:false})}
  },
  confirmRestore() {
    const preview=this.data.historyPreview
    if(!preview||!this.canReadHistory()||this.data.historyLoading||this.pendingMutation)return
    const read=this.historyRead
    wx.showModal({title:'确认恢复版本 '+preview.version,content:'恢复后会生成一个新版本。',success:r=>{
      if(!r.confirm||read!==this.historyRead||!this.canReadHistory()||this.pendingMutation)return
      this.pendingMutation={kind:'restore',requestId:request.newRequestId(),version:preview.version,expectedVersion:preview.currentVersion}
      return this.retryRestore()
    }})
  },
  async retryRestore() {
    const pending=this.pendingMutation
    if(pending?.kind!=='restore'||!this.canReadHistory())return
    this.setData({saving:true,restorePending:true,historyError:''})
    let refresh='',saved=false,permissionLost=false
    try{
      const trip=await trips.restore(this.tripId,pending.version,pending.expectedVersion,pending.requestId)
      this.pendingMutation=null
      saved=true
      if(!this.hidden&&!this.unloaded){
        this.setData({...display(trip,this.foodDetailsMap),savedRouteDays:this.savedRouteDays(trip,this.data.offline),historyPreview:null})
        this.hydrateTripFoods(trip,false)
        wx.setNavigationBarTitle({title:trip.name})
        wx.showToast({title:'已恢复行程'})
      }
    }catch(e){
      if(!e.uncertain)this.pendingMutation=null
      const message=e.message+(e.uncertain?'。恢复结果待确认，请重试。':'')
      if(['CONFLICT','TRIP_VERSION_NOT_FOUND'].includes(e.code))refresh=message
      else if(['NOT_FOUND','FORBIDDEN','UNAUTHENTICATED','DATA_CLEARING','DATA_CLEARED'].includes(e.code))permissionLost=true
      else if(!this.hidden&&!this.unloaded)this.setData({historyError:message})
    }finally{
      if(!this.unloaded)this.setData({saving:false,restorePending:!!this.pendingMutation})
    }
    if(this.unloaded)return
    if(this.hidden||permissionLost){this.closeHistory();if(!this.hidden)await this.load();return}
    if(refresh)await this.load()
    if((saved||refresh)&&this.data.historyOpen){
      await this.openHistory()
      if(refresh&&!this.hidden&&this.data.historyOpen)this.setData({historyError:refresh})
    }
  },
  async load() {
    this.closeRoutePreview()
    if(this.hidden)return
    const version=this.loadVersion=(this.loadVersion||0)+1
    const keep=Boolean(this.data.trip)
    this.setData({loading:true,slowLoading:false,refreshing:keep,error:''})
    ui.startLoading(this,wx,!keep)
    try {
      const result = await trips.get(this.tripId)
      if(version!==this.loadVersion)return
      if(result.offline||result.trip.role!=='owner')this.closeHistory()
      this.sessionKey=typeof user.sessionKey==='function'?user.sessionKey(request):''
      this.setData({...display(result.trip,this.foodDetailsMap),offline:result.offline,savedRouteDays:this.savedRouteDays(result.trip,result.offline)})
      this.hydrateTripFoods(result.trip,result.offline)
      wx.setNavigationBarTitle({title:result.trip.name})
    } catch(e) { if(version===this.loadVersion){this.sessionKey='';this.closeHistory();this.setData({trip:null,viewDays:[],error:e.message})} }
    finally { if(version===this.loadVersion){ui.stopLoading(this,wx);this.setData({loading:false,refreshing:false})} }
  },
  openPhotos() {if(this.data.trip&&!this.data.offline&&(this.data.trip.role==='owner'||this.data.trip.sharing.photos))wx.navigateTo({url:'/pages/photos/photos?id='+encodeURIComponent(this.tripId)})},
  openEntries(e) {wx.navigateTo({url:'/pages/entries/entries?id='+encodeURIComponent(this.tripId)+'&kind='+e.currentTarget.dataset.kind})},
  openPlaceMap(e) {
    const {lat,lng,name,address}=e.currentTarget.dataset
    const latitude=Number(lat),longitude=Number(lng)
    if(!Number.isFinite(latitude)||!Number.isFinite(longitude)){wx.showToast({title:'该点位缺少可用坐标',icon:'none'});return}
    wx.openLocation({latitude,longitude,name:name||'',address:address||'',fail:()=>wx.showToast({title:'无法打开地图，请重试',icon:'none'})})
  },
  edit() {
    if (this.hidden || this.data.saving || this.pendingMutation || this.data.offline || !this.data.trip || this.data.trip.role !== 'owner') return
    this.closeHistory()
    this.closeRoutePreview()
    this.closePlaceEditor()
    this.closeFoodPicker()
    const form = trips.routeOf(this.data.trip)
    this.targetEpoch = (this.targetEpoch || 0) + 1
    this.draftRevision = (this.draftRevision || 0) + 1
    this.applyModalId = (this.applyModalId || 0) + 1
    this.setData({
      editing:true,
      mutationError:'',
      form,
      formFoodViews:form.days.map(d => this.buildDayFoodsView(d.localFoodIds)),
      budgetInput:((this.data.trip.budgetCents || 0)/100).toFixed(2),
      dayLabels:this.data.trip.days.map((_,i)=>'第 '+(i+1)+' 天')
    })
  },
  cancelEdit() {
    if (this.pendingMutation) { wx.showToast({title:'保存结果待确认，请先重试保存',icon:'none'}); return }
    this.closePlaceEditor()
    this.closeFoodPicker()
    this.setData({editing:false,form:null,formFoodViews:[],conflict:false,features,mutationError:''})
  },
  field(e) {
    if (this.data.saving) return
    this.setData({['form.'+e.currentTarget.dataset.field]:e.detail.value})
    if (typeof this.onDraftFieldChanged === 'function') this.onDraftFieldChanged()
  },
  budgetField(e) { if (!this.data.saving) this.setData({budgetInput:e.detail.value}) },
  spotField(e) {
    if (this.data.saving) return
    const {di,si,field} = e.currentTarget.dataset
    let value = e.detail.value
    if (field === 'period') value = PERIODS[Number(value)]
    if (field === 'durationMinutes') value = value === '' ? null : Number(value)
    const days = JSON.parse(JSON.stringify(this.data.form.days))
    days[di].items[si][field] = value
    this.setData({'form.days':days})
    if (typeof this.onDraftFieldChanged === 'function') this.onDraftFieldChanged({di,si,field,value})
  },
  moveSpot(e) {
    if (this.data.saving) return
    const {di,si,step} = e.currentTarget.dataset
    const days = JSON.parse(JSON.stringify(this.data.form.days)), items=days[Number(di)].items
    const from=Number(si),to=from+Number(step)
    if (to<0 || to>=items.length) return
    items.splice(to,0,items.splice(from,1)[0]);this.setData({'form.days':days});this.onDraftStructureChanged()
  },
  moveDay(e) {
    if (this.data.saving) return
    const {di,si} = e.currentTarget.dataset, to=Number(e.detail.value)
    if(to===Number(di))return
    const days=JSON.parse(JSON.stringify(this.data.form.days))
    days[to].items.push(days[Number(di)].items.splice(Number(si),1)[0])
    this.setData({'form.days':days});this.onDraftStructureChanged()
  },
  chooseSpot(e) {
    if(this.hidden || this.data.saving || !this.data.form)return
    const form=this.data.form
    const di=Number(e.currentTarget.dataset.di)
    wx.showActionSheet({itemList:SPOTS.map(s=>s.name),success:r=>{
      if(this.hidden || this.data.form!==form || this.data.saving)return
      const spot=SPOTS[r.tapIndex],days=JSON.parse(JSON.stringify(this.data.form.days))
      days[di].items.push({name:spot.name,spotId:spot.id,note:'',period:'未定',durationMinutes:null})
      this.setData({'form.days':days});this.onDraftStructureChanged()
    }})
  },
  openSpot(e) { const id=e.currentTarget.dataset.id;if(getSpot(id))wx.navigateTo({url:'/pages/spot/spot?id='+encodeURIComponent(id)}) },
  addDay() {
    if (this.data.saving || this.data.form.days.length >= 30) return
    const days=this.data.form.days.concat([{items:[]}])
    this.setData({'form.days':days,formFoodViews:days.map(d=>this.buildDayFoodsView(d.localFoodIds)),dayLabels:days.map((_,i)=>'第 '+(i+1)+' 天')})
    this.onDraftStructureChanged()
  },
  removeDay(e) {
    if (this.data.saving || this.data.form.days.length <= 1) return
    const days = this.data.form.days.slice(); days.splice(Number(e.currentTarget.dataset.di),1)
    this.closePlaceEditor()
    this.closeFoodPicker()
    this.setData({'form.days':days,formFoodViews:days.map(d=>this.buildDayFoodsView(d.localFoodIds)),dayLabels:days.map((_,i)=>'第 '+(i+1)+' 天')})
    this.onDraftStructureChanged()
  },
  addSpot(e) {
    if (this.hidden || this.data.saving || !this.data.form) return
    const form=this.data.form
    const di = Number(e.currentTarget.dataset.di)
    wx.showModal({title:'添加地点',editable:true,placeholderText:'输入地点名称（最多 80 字）',success:r=>{
      if (!r.confirm || this.hidden || this.data.form!==form || !r.content.trim() || this.data.saving) return
      const days = JSON.parse(JSON.stringify(this.data.form.days))
      days[di].items.push({name:r.content.trim(),spotId:'',note:'',period:'未定',durationMinutes:null})
      this.setData({'form.days':days});this.onDraftStructureChanged()
    }})
  },
  removeSpot(e) {
    if (this.data.saving) return
    const days = JSON.parse(JSON.stringify(this.data.form.days))
    days[Number(e.currentTarget.dataset.di)].items.splice(Number(e.currentTarget.dataset.si),1)
    this.setData({'form.days':days});this.onDraftStructureChanged()
  },
  async save() {
    if (this.hidden || this.data.saving || this.data.offline || !this.data.trip || this.data.trip.role !== 'owner' || !this.data.form) return
    if (this.data.conflict) { this.reviewConflict(); return }
    if (this.pendingMutation && this.pendingMutation.kind !== 'update') return
    if (this.data.budgetInput != null) {
      const amount = String(this.data.budgetInput).trim()
      if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount) || Number(amount)>1000000) { wx.showToast({title:'预算请输入 0 到 1000000 元，最多两位小数',icon:'none'});return }
      const parts=amount.split('.')
      this.data.form.budgetCents=Number(parts[0])*100+Number(((parts[1] || '')+'00').slice(0,2))
    }
    if (!this.pendingMutation || JSON.stringify(this.pendingMutation.route)!==JSON.stringify(this.data.form))
      this.pendingMutation = {kind:'update',id:request.newRequestId(),trip:this.pendingMutation ? this.pendingMutation.trip : this.data.trip,route:JSON.parse(JSON.stringify(this.data.form))}
    this.setData({saving:true,mutationError:''})
    try {
      const p = this.pendingMutation
      const trip = await trips.update(p.trip,p.route,p.id)
      this.pendingMutation = null
      if(this.unloaded)return
      this.closePlaceEditor()
      this.closeFoodPicker()
      this.setData({...display(trip,this.foodDetailsMap),savedRouteDays:this.savedRouteDays(trip,this.data.offline),editing:false,form:null,formFoodViews:[]})
      this.hydrateTripFoods(trip,false)
      if(!this.hidden){wx.setNavigationBarTitle({title:trip.name});wx.showToast({title:'已保存到云端'})}
    } catch(e) {
      if(this.unloaded)return
      if (!e.uncertain) this.pendingMutation = null
      const message=e.message+(e.uncertain ? '。保存结果未确认，请重试；修改草稿后会提交新内容。' : e.code === 'CONFLICT' ? '。本地草稿已保留，请核对最新路线后决定。' : '')
      this.setData({mutationError:message})
      if(!this.hidden)wx.showModal({title:'未完成保存',content:message,showCancel:false})
      if (e.code === 'CONFLICT') { this.setData({conflict:true}); await this.load() }
      if (['NOT_FOUND','FORBIDDEN','UNAUTHENTICATED','DATA_CLEARING','DATA_CLEARED'].includes(e.code)) {
        this.setData({trip:null,viewDays:[],error:e.message});await this.load()
      }
    } finally { if(!this.unloaded)this.setData({saving:false}) }
  },
  reviewConflict() {
    const trip = this.data.trip
    if(!trip || this.data.offline || this.data.loading || this.data.saving)return
    wx.showModal({title:'核对最新云端路线',content:trip.name+'\n'+trip.startDate+'\n完整云端路线已展示在页面草稿上方，请先核对。\n\n确认后将用当前草稿替换云端路线，其他模块不变。',confirmText:'使用草稿',cancelText:'继续核对',success:r=>{
      if (r.confirm && !this.hidden) { this.setData({conflict:false}); this.save() }
    }})
  },
  remove() {
    if (this.hidden || this.data.saving || this.pendingMutation || this.data.offline || !this.data.trip || this.data.trip.role !== 'owner') return
    wx.showModal({title:'删除行程',content:'将删除此行程及账单、行李清单、照片和关联备忘，所有成员立即失去访问权限。内容分批清理，中断后可到“我的”继续。',success:r=>{if(r.confirm) this.confirmRemove()}})
  },
  async confirmRemove() {
    if(this.hidden || this.data.saving || this.data.offline || !this.data.trip || this.data.trip.role!=='owner')return
    if (!this.pendingMutation) this.pendingMutation = {kind:'delete',id:request.newRequestId(),trip:this.data.trip}
    if (this.pendingMutation.kind !== 'delete') return
    this.setData({saving:true,mutationError:''})
    try {
      const result=await trips.remove(this.pendingMutation.trip,this.pendingMutation.id)
      this.pendingMutation = null
      this.deleted=true
      if(this.unloaded)return
      this.setData({trip:null,viewDays:[],form:null,editing:false})
      if(this.hidden)return
      if(result.cleanupPending)wx.showToast({title:'行程已删除，关联内容清理待续；可从“我的”继续',icon:'none',duration:3000})
      wx.switchTab({url:'/pages/trips/trips'})
    } catch(e) {
      if(this.unloaded)return
      if (!e.uncertain) this.pendingMutation = null
      const message=e.message+(e.uncertain?'。删除结果未确认，请重试。':'')
      this.setData({mutationError:message})
      if(!this.hidden)wx.showToast({title:message,icon:'none',duration:3000})
      if (e.code === 'CONFLICT') await this.load()
    } finally { if(!this.unloaded)this.setData({saving:false}) }
  }
})
