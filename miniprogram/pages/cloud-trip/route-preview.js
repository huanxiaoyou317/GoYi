const request=require('../../services/request')
const trips=require('../../services/trips')
const {savedRouteKey,readSavedRoute}=require('../../utils/saved-driving-route')
const {routePreview}=require('../../utils/route-preview')
const ends=[{id:'',label:'请选择终点'},{id:'last-stop',label:'最后一个地点'},{id:'return',label:'返回起点'},{id:'destination',label:'指定终点'}]
const errors={
 MAP_NOT_CONFIGURED:'地图服务尚未配置，暂无法估算驾车路线。',
 MAP_RATE_LIMITED:'地图查询额度不足或请求过于频繁，请稍后重试；持续失败请检查地图服务额度。',
 MAP_UNAVAILABLE:'地点检索服务暂不可用，请稍后重试。',
 MAP_TIMEOUT:'地图查询超时，请重试。',
 ROUTE_UNREACHABLE:'这些地点之间未查到完整的驾车路线。',
 ROUTE_CONSTRAINT_CONFLICT:'当前时段或锁定条件无可用顺序。',
 ROUTE_MISSING_COORDINATES:'有地点缺少可用坐标，请重新确认。',
 MAP_NOT_AUTHORIZED:'地图服务未开通这项查询。'
}
const rateLimitErrors={
 'provider-qps':'地图并发请求受限，请稍后重试，或切换「按计划」查看。',
 'provider-daily':'腾讯地图今日调用额度已用完，请检查地图服务额度。',
 'quota-minute':'操作过于频繁（每分钟最多 10 次地图查询），请 1 分钟后再试。',
 'quota-daily':'今日地图查询次数已达上限（100 次/天），请明天再试。'
}
function mapErrorText(response){
 if(response?.reason==='MAP_RATE_LIMITED'&&rateLimitErrors[response.rateLimitSource])return rateLimitErrors[response.rateLimitSource]
 return errors[response?.reason]
}
function utf8Bytes(text){
 return encodeURIComponent(String(text||'')).replace(/%[0-9A-F]{2}/gi,'x').length
}
function confirmedRow(id,label,name,place,extra={}){
 const hasLoc=Boolean(place&&place.location&&Number.isFinite(place.location.lat)&&Number.isFinite(place.location.lng))
 return {
  id,
  label,
  keyword:name||'',
  ...(hasLoc?{
   locationSource:place.providerPoiId?'confirmed-poi':'confirmed-coordinate',
   candidate:{name:name||label,address:place.address||'',location:place.location}
  }:{}),
  ...extra
 }
}
function current(page,key){
 return page.previewRead===key&&page.data.routePreview&&page.canReadHistory()&&!page.pendingMutation&&!page.data.refreshing
}
module.exports={
 savedRouteDays(trip,offline){
  if(offline||trip.role!=='owner')return []
  return (trip.days||[]).map((_,i)=>Boolean(readSavedRoute(this.sessionKey,trip,i)))
 },
 openRoutePreview(e){
  if(!this.canReadHistory()||this.pendingMutation||this.data.refreshing)return
  const dayIndex=Number(e.currentTarget.dataset.day)
  const trip=this.data.trip
  const day=trip.days[dayIndex]
  if(!day||!day.items.length)return
  this.closeHistory()
  this.closeRoutePreview()
  const saved=readSavedRoute(this.sessionKey,trip,dayIndex)
  if(saved){
   this.setData({routePreview:{...saved,dayIndex,ends,busy:false,saved:true}})
   return
  }
  const ep=day.routeEndpoints||{}
  const originRow=ep.origin?confirmedRow('origin','起点（'+ep.origin.name+'）',ep.origin.name,ep.origin.place):{id:'origin',label:'起点',keyword:''}
  const stopRows=day.items.map((item,i)=>{
   const fixedKind=item.kind==='restaurant'||item.kind==='hotel'
   return confirmedRow('stop-'+i,item.name,item.name,item.place,{
    period:item.period||'未定',
    movable:false,
    fixedKind,
    ...(item.kind?{kind:item.kind}:{})
   })
  })
  const rows=[originRow,...stopRows]
  let endIndex=1
  if(ep.destination&&ep.destination.place?.location){
   endIndex=3
   rows.push(confirmedRow('destination','终点（'+ep.destination.name+'）',ep.destination.name,ep.destination.place))
  }
  const tooMany=day.items.length>6
  this.setData({routePreview:{dayIndex,version:trip.version,rows,ends,endIndex,tooMany,mode:'fixed',busy:false,error:tooMany?'每次最多规划 6 个中途地点（起点和独立终点不占名额）。':''}})
 },
 closeRoutePreview(){
  this.previewRead=(this.previewRead||0)+1
  if(this.data.routePreview)this.setData({routePreview:null})
 },
 previewEnd(e){
  if(!this.data.routePreview||this.data.routePreview.busy)return
  const endIndex=Number(e.detail.value)
  const rows=this.data.routePreview.rows.filter(row=>row.id!=='destination')
  const currentEnd=this.data.routePreview.rows.find(row=>row.id==='destination')
  if(ends[endIndex]?.id==='destination')rows.push(currentEnd||{id:'destination',label:'终点',keyword:''})
  this.setData({'routePreview.rows':rows,'routePreview.endIndex':endIndex,'routePreview.result':null,'routePreview.error':''})
 },
 previewMode(e){
  if(!this.data.routePreview||this.data.routePreview.busy)return
  this.setData({'routePreview.mode':e.currentTarget.dataset.mode,'routePreview.result':null,'routePreview.error':''})
 },
 previewKeyword(e){
  if(!this.data.routePreview||this.data.routePreview.busy)return
  const i=Number(e.currentTarget.dataset.index)
  const key='routePreview.rows['+i+']'
  this.setData({[key+'.keyword']:e.detail.value,'routePreview.searchError':'','routePreview.searchIndex':-1,[key+'.candidate']:null,[key+'.locationSource']:'confirmed-poi','routePreview.candidates':null,'routePreview.result':null,'routePreview.error':''})
 },
 previewMovable(e){
  if(!this.data.routePreview||this.data.routePreview.busy)return
  const i=Number(e.currentTarget.dataset.index)
  if(this.data.routePreview.rows[i]?.fixedKind)return
  this.setData({['routePreview.rows['+i+'].movable']:e.detail.value,'routePreview.result':null,'routePreview.error':''})
 },
 async previewSearch(e){
  const key=this.previewRead,view=this.data.routePreview
  if(!current(this,key)||view.busy)return
  const i=Number(e.currentTarget.dataset.index),row=view.rows[i]
  const keyword=row.keyword.trim()
  this.setData({'routePreview.searchIndex':i,'routePreview.searchError':''})
  if(!keyword){const error='请输入'+row.label+'的地点名称。';this.setData({'routePreview.error':error,'routePreview.searchError':error});return}
  if(keyword.length>96||utf8Bytes(keyword)>96){const error='搜索词过长（最多约 32 个汉字），请精简后再试。';this.setData({'routePreview.error':error,'routePreview.searchError':error});return}
  this.setData({'routePreview.busy':true,'routePreview.error':'','routePreview.candidates':null})
  try{
   const response=await request.call('place.search',{keyword,district:row.id==='origin'||row.id==='destination'?'全国':'江门市',limit:6})
   if(!current(this,key))return
   if(!response.items?.length)throw new Error(mapErrorText(response)||'未找到地点，请尝试更具体的名称。')
   this.setData({'routePreview.candidates':response.items,'routePreview.candidateIndex':i})
  }catch(error){
   if(current(this,key))this.setData({'routePreview.error':error.message,'routePreview.searchError':error.message})
  }finally{if(current(this,key))this.setData({'routePreview.busy':false})}
 },
 choosePreviewPoint(e){
  const view=this.data.routePreview
  if(!view||view.busy)return
  const picked=view.candidates?.[Number(e.currentTarget.dataset.index)]
  if(!picked)return
  this.setData({['routePreview.rows['+view.candidateIndex+'].candidate']:{name:picked.name,address:picked.address,location:picked.location},
   ['routePreview.rows['+view.candidateIndex+'].locationSource']:'confirmed-poi',
   'routePreview.candidates':null,'routePreview.result':null,'routePreview.error':''})
 },
 async queryRoutePreview(){
  const key=this.previewRead,view=this.data.routePreview
  if(!current(this,key)||view.busy)return
  if(view.tooMany){this.setData({'routePreview.error':'每次最多规划 6 个中途地点（起点和独立终点不占名额）。'});return}
  this.setData({'routePreview.busy':true,'routePreview.result':null,'routePreview.error':'','routePreview.candidates':null,'routePreview.searchError':'','routePreview.searchIndex':-1})
  try{
   const payload=routePreview.input(view.rows,view.mode,ends[view.endIndex]?.id)
   const route=await request.call('route.plan',payload)
   if(!current(this,key))return
   if(route.status!=='estimated')throw new Error(mapErrorText(route)||'未获得完整的路线估算。')
   this.setData({'routePreview.result':routePreview.result(route,view.rows),'routePreview.saved':false})
  }catch(error){
   if(current(this,key))this.setData({'routePreview.error':error.message})
  }finally{if(current(this,key))this.setData({'routePreview.busy':false})}
 },
 saveRoutePreview(){
  const {trip,routePreview:view,offline}=this.data
  if(!current(this,this.previewRead)||!view.result||view.busy)return
  const key=savedRouteKey(this.sessionKey,trip,view.dayIndex)
  if(!key||trip.version!==view.version){
   this.setData({'routePreview.error':'当前行程状态已变化，请重新打开路线后保存。'})
   return
  }
  const {version,rows,endIndex,mode,result}=view
  try{
   wx.setStorageSync(key,{version,rows,endIndex,mode,result})
  }catch(_){
   this.setData({'routePreview.error':'无法保存路线，请检查本机存储后重试。'})
   return
  }
  this.closeRoutePreview()
  this.setData({savedRouteDays:this.savedRouteDays(trip,offline)})
  if(typeof wx.pageScrollTo==='function')wx.pageScrollTo({selector:'#trip-day-'+view.dayIndex,duration:0})
 },
 navigatePreviewLeg(e){
  const view=this.data.routePreview
  if(!view||view.busy)return
  const leg=view.result?.legs[Number(e.currentTarget.dataset.index)]
  if(!leg)return
  const candidate=view.rows.find(row=>row.id===leg.toId)?.candidate
  const location=candidate?.location
  if(location?.coordinateSystem!=='GCJ-02'||!Number.isFinite(location.lat)||!Number.isFinite(location.lng)){
   wx.showToast({title:'该站缺少导航坐标',icon:'none'})
   return
  }
  wx.openLocation({
   latitude:location.lat,longitude:location.lng,name:candidate.name,address:candidate.address||'',
   fail:()=>wx.showToast({title:'无法打开地图，请重试',icon:'none'})
  })
 },
 applyRoutePreview(){
  const key=this.previewRead,view=this.data.routePreview,result=view?.result
  if(!current(this,key)||view.busy||!result?.changed||result.mode!=='optimize')return
  wx.showModal({title:'采用推荐顺序',content:'第 '+(view.dayIndex+1)+' 天调整为：'+result.orderLabel+'。确认后进入编辑草稿。',confirmText:'采用顺序',success:({confirm})=>{
   if(!confirm||!current(this,key)||this.data.routePreview.result!==result)return
   const trip=this.data.trip
   if(trip.version!==view.version){this.closeRoutePreview();wx.showToast({title:'行程已更新，请重新预览',icon:'none'});return}
   try{
    const form=routePreview.reorder(trips.routeOf(trip),view.dayIndex,view.rows,result.recommendedOrder)
    this.edit()
    if(this.data.editing){
     this.setData({form,...(form.budgetCents===undefined?{budgetInput:null}:{})})
     if(typeof this.onDraftStructureChanged==='function')this.onDraftStructureChanged()
    }
   }catch(error){this.setData({'routePreview.error':error.message})}
  }})
 }
}
