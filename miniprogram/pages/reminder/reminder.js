const reminders=require('../../services/reminders')
const trips=require('../../services/trips')
const request=require('../../services/request')
const user=require('../../services/user')
const ui=require('../../utils/ui')
const labels={memo:'未开启微信通知',disabled:'已关闭',expired:'已过期'}
const sessionOf=()=>typeof user.sessionKey==='function'?user.sessionKey(request):''
Page({
  data:{reminders:[],plans:[],planNames:['不关联行程'],loading:false,slowLoading:false,refreshing:false,loaded:false,error:'',operationError:'',busy:false,uncertain:false,editing:false,form:null},
  onLoad(q){this.initialTripId=q.id||'';wx.hideShareMenu()},
  onShow(){
    this.hidden=false
    const s=sessionOf()
    if(!s||this.sessionKey&&this.sessionKey!==s){this.sessionKey='';this.setData({reminders:[],plans:[],planNames:['不关联行程'],loaded:false})}
    return this.load()
  },
  onHide(){
    this.hidden=true;this.loadVersion=(this.loadVersion||0)+1;ui.stopLoading(this,wx)
    const s=sessionOf(),clear=!s||this.sessionKey!==s
    if(clear)this.sessionKey=''
    this.setData({loading:false,slowLoading:false,refreshing:false,...(clear?{reminders:[],plans:[],planNames:['不关联行程'],loaded:false}:{})})
  },
  onUnload(){this.onHide();this.unloaded=true},
  async load(){
    if(this.hidden)return
    const version=this.loadVersion=(this.loadVersion||0)+1
    const s=sessionOf(),keep=Boolean(this.data.loaded&&s&&this.sessionKey===s)
    if(!s)this.sessionKey=''
    this.setData({loading:true,slowLoading:false,refreshing:keep,error:'',...(keep?{}:{reminders:[],plans:[],planNames:['不关联行程'],loaded:false})})
    ui.startLoading(this,wx,!keep)
    try{
      const items=await reminders.list()
      let cursor='',plans=[]
      do{
        if(version!==this.loadVersion)return
        const page=await trips.list('owned',cursor)
        if(page.offline)throw new Error('备忘需要联网，请恢复网络后重试')
        plans=plans.concat(page.items);cursor=page.nextCursor
      }while(cursor)
      if(version!==this.loadVersion)return
      const names=new Map(plans.map(t=>[t.id,t.name]))
      this.sessionKey=sessionOf()
      this.setData({plans,planNames:['不关联行程',...plans.map(t=>t.name)],reminders:items.map(r=>({...r,time:reminders.beijing(r.scheduledAt),plan:names.get(r.tripId)||'不关联行程',statusLabel:labels[r.status]})),loaded:true})
    }catch(e){if(version===this.loadVersion){this.sessionKey='';this.setData({reminders:[],plans:[],planNames:['不关联行程'],loaded:false,error:e.message})}}
    finally{if(version===this.loadVersion){ui.stopLoading(this,wx);this.setData({loading:false,refreshing:false})}}
  },
  startAdd(){
    if(this.hidden||this.data.busy||this.data.refreshing||this.pending||this.data.loading&&!this.data.loaded||this.data.error)return
    const time=reminders.beijing(Date.now()+3600000),trip=this.data.plans.find(t=>t.id===this.initialTripId)
    this.setData({editing:true,operationError:'',form:{tripId:trip?trip.id:'',plan:trip?trip.name:'不关联行程',date:time.slice(0,10),time:time.slice(11),note:''}})
  },
  cancel(){if(!this.pending&&!this.data.busy)this.setData({editing:false,form:null,operationError:''})},
  setPlan(e){if(this.pending||this.data.busy)return;const trip=this.data.plans[Number(e.detail.value)-1];this.setData({'form.tripId':trip?trip.id:'','form.plan':trip?trip.name:'不关联行程'})},
  field(e){if(!this.pending&&!this.data.busy)this.setData({['form.'+e.currentTarget.dataset.field]:e.detail.value})},
  async saveForm(){
    if(this.hidden||this.data.busy)return
    if(this.pending){await this.run();return}
    try{
      const f=this.data.form,scheduledAt=reminders.timestamp(f.date,f.time),note=f.note.trim()
      if(!note||note.length>30||scheduledAt<=Date.now())throw new Error('请填写 1–30 字内容，并选择晚于现在的北京时间')
      this.pending={op:'create',data:{tripId:f.tripId,scheduledAt,note},id:request.newRequestId()}
      await this.run()
    }catch(e){if(!this.unloaded)this.setData({operationError:e.message})}
  },
  async run(){
    if(this.hidden||this.data.busy||!this.pending)return
    this.loadVersion=(this.loadVersion||0)+1
    this.setData({busy:true,operationError:''})
    try{
      const pending=this.pending
      await reminders.write(pending.op,pending.data,pending.id)
      this.pending=null
      if(this.unloaded)return
      if(pending.op==='create')this.setData({editing:false,form:null})
      if(!this.hidden)wx.showToast({title:pending.op==='delete'?'已删除':'已保存到云端',icon:'success'})
      await this.load()
    }catch(e){
      if(this.unloaded)return
      if(!e.uncertain)this.pending=null
      this.setData({operationError:e.message+(e.uncertain?'。请重试确认同一次操作':'')})
      if(['CONFLICT','NOT_FOUND','REMINDER_EXPIRED'].includes(e.code))await this.load()
    }finally{if(!this.unloaded)this.setData({busy:false,uncertain:!!this.pending})}
  },
  toggleOn(e){
    if(this.hidden||this.pending||this.data.busy||this.data.refreshing||this.data.editing)return
    const item=this.data.reminders.find(r=>r.id===e.currentTarget.dataset.id)
    this.setData({reminders:this.data.reminders.map(r=>({...r}))})
    if(!item||item.status==='expired')return
    this.pending={op:'update',data:{id:item.id,expectedVersion:item.version,enabled:!item.enabled},id:request.newRequestId()}
    return this.run()
  },
  delReminder(e){
    if(this.hidden||this.pending||this.data.busy||this.data.refreshing||this.data.editing)return
    const item=this.data.reminders.find(r=>r.id===e.currentTarget.dataset.id)
    if(!item)return
    const version=this.loadVersion
    wx.showModal({title:'删除备忘',content:'确定删除这条云端备忘？',success:r=>{
      if(r.confirm&&!this.hidden&&version===this.loadVersion&&!this.pending&&!this.data.busy){this.pending={op:'delete',data:{id:item.id,expectedVersion:item.version},id:request.newRequestId()};return this.run()}
    }})
  },
  openTrip(e){const id=e.currentTarget.dataset.id;if(id)wx.navigateTo({url:'/pages/cloud-trip/cloud-trip?id='+encodeURIComponent(id)})}
})
