const trips = require('../../services/trips')
const cache = require('../../services/cache')
const user = require('../../services/user')
const request = require('../../services/request')
const ui = require('../../utils/ui')
const sessionOf=()=>typeof user.sessionKey==='function'?user.sessionKey(request):''
function beijingToday(){
  return new Date(Date.now()+8*3600000).toISOString().slice(0,10)
}
function decorateTrip(trip,today){
  if(!trip||typeof trip!=='object')return trip
  const days=Array.isArray(trip.days)?trip.days:[]
  const daysCount=days.length||1
  const names=[]
  for(const d of days)for(const it of (d&&d.items)||[])if(it&&it.name)names.push(it.name)
  const stopCount=names.length
  const routePreview=!stopCount?'暂未添加具体站点 · 点击进入编排':names.length<=3?names.join(' → '):names.slice(0,3).join(' → ')+'…'
  let statusText='',statusClass=''
  if(typeof trip.startDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(trip.startDate)){
    const diff=Math.round((Date.parse(trip.startDate+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000)
    if(Number.isFinite(diff)){
      if(diff===0){statusText='今天出发';statusClass='st-today'}
      else if(diff>0){statusText=diff===1?'明天出发':diff+' 天后出发';statusClass='st-upcoming'}
      else if(diff+daysCount>0){statusText='出行中';statusClass='st-today'}
      else{statusText='已结束';statusClass='st-past'}
    }
  }
  return {...trip,daysCount,daysUnit:daysCount>1?'DAYS':'DAY',stopCount,routePreview,statusText,statusClass}
}
function decorateList(list){
  const today=beijingToday()
  return (list||[]).map(t=>decorateTrip(t,today))
}
Page({
  data:{items:[],loading:false,slowLoading:false,refreshing:false,loaded:false,error:'',offline:false,scope:'owned',nextCursor:null},
  onShow(){
    this.hidden=false
    if(this.getTabBar && this.getTabBar()) this.getTabBar().init(2)
    const s=sessionOf()
    if(!s||this.sessionKey&&this.sessionKey!==s){this.sessionKey='';this.scopeCache={};this.setData({items:[],nextCursor:null,offline:false,loaded:false})}
    this.load()
  },
  onHide(){
    this.hidden=true;this.loadVersion=(this.loadVersion||0)+1;ui.stopLoading(this,wx)
    const s=sessionOf(),bad=!s||this.sessionKey!==s
    if(bad){this.sessionKey='';this.scopeCache={}}
    else if(this.scopeCache)delete this.scopeCache.shared
    const clear=this.data.scope==='shared'||bad
    this.setData({loading:false,slowLoading:false,refreshing:false,...(clear?{items:[],nextCursor:null,loaded:false}:{})})
  },
  onUnload(){this.onHide();this.unloaded=true},
  async load(e){
    if(this.hidden||this.data.loading) return
    const version=this.loadVersion=(this.loadVersion||0)+1
    const scope=this.data.scope
    const more = Boolean(e && e.type === 'tap' && e.currentTarget.dataset.more)
    const s=sessionOf()
    if(!s){this.sessionKey='';this.scopeCache={}}
    let keep=Boolean(!more&&this.data.loaded&&s&&this.sessionKey===s)
    if(!more&&!keep&&scope==='owned'&&s&&(!this.sessionKey||this.sessionKey===s)){
      const cached=typeof cache.list==='function'?decorateList(cache.list().sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))):[]
      if(cached.length){this.sessionKey=s;this.setData({items:cached,nextCursor:null,offline:false,loaded:true});keep=true}
    }
    this.setData({loading:true,slowLoading:false,refreshing:keep,error:'',...(more||keep?{}:{items:[],nextCursor:null,offline:false,loaded:false})})
    ui.startLoading(this,wx,!more&&!keep)
    try {
      const result=await trips.list(scope,more ? this.data.nextCursor : '')
      if(version!==this.loadVersion)return
      this.sessionKey=sessionOf()
      const items=more&&!result.offline ? this.data.items.concat(result.items) : result.items
      const unique=new Map(items.map(trip=>[trip.id,trip]))
      const list=decorateList([...unique.values()])
      this.scopeCache=this.scopeCache||{}
      if(this.sessionKey)this.scopeCache[scope]={items:list,nextCursor:result.nextCursor,offline:result.offline}
      this.setData({items:list,nextCursor:result.nextCursor,offline:result.offline,loaded:true})
    }catch(e){if(version===this.loadVersion){this.sessionKey='';this.scopeCache={};this.setData({items:[],nextCursor:null,offline:false,loaded:false,error:e.message})}}
    finally{if(version===this.loadVersion){ui.stopLoading(this,wx);this.setData({loading:false,refreshing:false})}}
  },
  scope(e){
    if(this.data.loading)return
    const next=e.currentTarget.dataset.scope
    if(next!==this.data.scope){
      const s=sessionOf(),saved=s&&this.sessionKey===s&&this.scopeCache&&this.scopeCache[next]
      this.setData(saved?{scope:next,items:saved.items,nextCursor:saved.nextCursor,offline:saved.offline,loaded:true,error:''}:{scope:next,items:[],nextCursor:null,offline:false,loaded:false,error:''})
    }
    this.load()
  },
  create(){wx.navigateTo({url:'/pages/create/create'})},
  assistant(){wx.switchTab({url:'/pages/ai/ai'})},
  open(e){wx.navigateTo({url:'/pages/cloud-trip/cloud-trip?id='+e.currentTarget.dataset.id})}
})
