const {SPOTS} = require('../../data/spot-data')
const trips = require('../../services/trips')
const request = require('../../services/request')

Page({
  data: {
    stepTitles:['选择目的地','确定出发日期','安排游玩天数','确认并创建'],validationError:'',endDate:'',previewDays:[],emptyDays:1,previewName:'江门1日游',
    step:1,city:'江门',startDate:'',days:1,name:'',
    dayOptions:Array.from({length:30},(_,i)=>i+1),attractions:[],addedCount:0,saving:false,pending:false,conflict:false,conflictTrip:null,conflictError:''
  },
  onLoad(query={}) {
    const city=typeof query.city==='string' && query.city.trim() ? query.city.trim().slice(0,40) : '江门'
    // Calendar dates use Beijing time even when the device is abroad.
    this.setData({city,startDate:new Date(Date.now()+8*3600000+86400000).toISOString().slice(0,10)})
    this.loadAttractions(city)
    this.syncPreview()
  },
  onShow() { this.hidden=false },
  onHide() { this.hidden=true },
  onUnload() { this.onHide() },
  locked() { return this.data.saving },
  onCity(e) {
    if(this.locked())return
    const same=e.detail.value.trim()===this.data.city.trim();this.setData({city:e.detail.value,validationError:''});if(!same)this.loadAttractions(e.detail.value);this.syncPreview()
  },
  clearCity() {
    if(this.locked())return
    this.setData({city:'',validationError:''});this.loadAttractions('');this.syncPreview()
  },
  loadAttractions(city) {
    const list=['江门','江门市'].includes(city.trim()) ? SPOTS : []
    this.setData({attractions:list.map(s=>({id:s.id,name:s.name,addr:s.district,emoji:s.emoji,added:false})),addedCount:0})
  },
  onDate(e) { if(!this.locked()){this.setData({startDate:e.detail.value,validationError:''});this.syncPreview()} },
  onDays(e) { if(!this.locked()){this.setData({days:Number(e.detail.value)+1,validationError:''});this.syncPreview()} },
  onName(e) { if(!this.locked()){this.setData({name:e.detail.value,validationError:''});this.syncPreview()} },
  valid() {
    const {city,startDate,days,name}=this.data
    const date=Date.parse(startDate+'T00:00:00Z')
    let message=''
    if(!city.trim() || city.trim().length>40)message='请填写 1–40 字目的地'
    else if(!/^20\d{2}-\d{2}-\d{2}$/.test(startDate) || !Number.isFinite(date) || new Date(date).toISOString().slice(0,10)!==startDate)message='请选择有效出发日期'
    else if(!Number.isInteger(days) || days<1 || days>30)message='请选择 1–30 天行程'
    else if(name.length>60)message='行程名称不能超过 60 字'
    this.setData({validationError:message})
    if(message)wx.showToast({title:message,icon:'none'})
    return !message
  },
  next() { if(!this.locked() && this.valid()){this.setData({step:Math.min(4,this.data.step+1)});this.syncPreview()} },
  prev() { if(!this.locked())this.setData({step:Math.max(1,this.data.step-1)}) },
  toggleAdd(e) {
    if(this.locked())return
    const attractions=this.data.attractions.map(a=>a.id===e.currentTarget.dataset.id ? {...a,added:!a.added} : a)
    this.setData({attractions,addedCount:attractions.filter(a=>a.added).length});this.syncPreview()
  },
  syncPreview(){
    const n=Number(this.data.days),date=Date.parse(this.data.startDate+'T00:00:00Z')
    const endDate=Number.isFinite(date)&&Number.isInteger(n)&&n>0&&n<=30?new Date(date+(n-1)*86400000).toISOString().slice(0,10):''
    const selected=this.data.attractions.filter(a=>a.added),previewDays=[]
    if(Number.isInteger(n)&&n>0&&n<=30)for(let i=0;i<n;i++){
      const names=selected.filter((_,index)=>index%n===i).map(a=>a.name)
      if(names.length)previewDays.push({day:i+1,names:names.join(' · ')})
    }
    this.setData({endDate,previewName:this.defaultName(),previewDays,emptyDays:Math.max(0,n-previewDays.length)})
  },
  defaultName() { return this.data.name.trim() || this.data.city.trim()+this.data.days+'日游' },
  mkTrip(fill) {
    const {city,startDate,days}=this.data,selected=fill ? this.data.attractions.filter(a=>a.added) : []
    return {name:this.defaultName(),city:city.trim(),startDate,
      days:Array.from({length:days},(_,i)=>({items:selected.filter((_,index)=>index%days===i)
        .map(a=>({name:a.name,spotId:a.id,period:'未定',durationMinutes:null,note:''}))}))}
  },
  genTrip() { return this.saveCloud(true) },
  async loadConflict() {
    try {
      const trip=await trips.created(this.creationId)
      if(!this.hidden)this.setData({conflictTrip:trip,conflictError:''})
    } catch(e) { if(!this.hidden)this.setData({conflictTrip:null,conflictError:e.message}) }
  },
  async saveCloud(fill,confirmed=false) {
    if(this.data.saving || !this.valid())return
    if(this.data.conflict && !confirmed){
      if(!this.data.conflictTrip){this.setData({saving:true});await this.loadConflict();this.setData({saving:false})}
      if(!this.data.conflictTrip || this.hidden)return
      wx.showModal({title:'核对已保存行程',content:'云端已有“'+this.data.conflictTrip.name+'”。完整路线已展示在创建按钮上方，确认后用当前草稿替换路线，预算、私人备注和其他模块保留。',confirmText:'使用草稿',cancelText:'继续核对',success:r=>{if(r.confirm&&!this.hidden)this.saveCloud(fill,true)}})
      return
    }
    const route=trips.routeOf(this.mkTrip(fill))
    if(!this.pendingCreate || JSON.stringify(this.pendingCreate.route)!==JSON.stringify(route)){
      const id=request.newRequestId()
      if(!this.creationId)this.creationId=id
      this.pendingCreate={route,id,trip:this.pendingCreate ? this.pendingCreate.trip : this.data.conflictTrip}
    }
    if(confirmed)this.setData({conflict:false})
    this.setData({saving:true})
    wx.showLoading({title:'正在保存到云端',mask:true})
    try {
      const p=this.pendingCreate
      const trip=p.trip ? await trips.update(p.trip,p.route,p.id) : await trips.create(p.route,p.id,this.creationId)
      this.pendingCreate=null
      this.setData({conflict:false,conflictTrip:null})
      if(!this.hidden)wx.redirectTo({url:'/pages/cloud-trip/cloud-trip?id='+trip.id})
    } catch(e) {
      if(!e.uncertain)this.pendingCreate=null
      if(e.code==='CONFLICT'){this.setData({conflict:true});await this.loadConflict()}
      if(!this.hidden)wx.showModal({title:'尚未确认保存',content:e.message+(e.uncertain ? '。保存结果未确认，请重试；修改草稿后会提交新内容。' : e.code==='CONFLICT' ? '。已保留当前草稿，请核对已保存的路线。' : ''),showCancel:false})
    } finally { this.setData({saving:false,pending:!!this.pendingCreate});wx.hideLoading() }
  }
})
