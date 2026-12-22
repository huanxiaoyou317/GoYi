const trips=require('../../services/trips')
const members=require('../../services/members')
const user=require('../../services/user')
const request=require('../../services/request')
const ui=require('../../utils/ui')
const labels={bills:'账单',packing:'行李清单',photos:'照片'}
const date=t=>t?new Date(t+8*3600000).toISOString().slice(0,16).replace('T',' '):'—'
Page({
  data:{trip:null,loading:true,slowLoading:false,refreshing:false,error:'',operationError:'',busy:false,busyAction:'',uncertain:false,members:[],invites:[],invite:null},
  onLoad(q){this.tripId=q.id;wx.hideShareMenu()},
  onShow(){
    this.hidden=false
    if(this.left){wx.switchTab({url:'/pages/trips/trips'});return}
    const s=typeof user.sessionKey==='function'?user.sessionKey(request):''
    if(request.isClearing()||request.isStale()||this.sessionKey&&this.sessionKey!==s){this.sessionKey='';this.setData({trip:null,members:[],invites:[],invite:null})}
    return this.load()
  },
  onHide(){
    this.hidden=true;this.loadVersion=(this.loadVersion||0)+1;ui.stopLoading(this,wx)
    const s=typeof user.sessionKey==='function'?user.sessionKey(request):''
    const clear=!this.data.trip||this.data.trip.role!=='owner'||request.isClearing()||request.isStale()||Boolean(this.sessionKey&&this.sessionKey!==s)
    if(clear)this.sessionKey=''
    this.setData({loading:false,slowLoading:false,refreshing:false,...(clear?{trip:null,members:[],invites:[],invite:null}:{})})
  },
  onUnload(){this.onHide();this.unloaded=true},
  tripPatch(trip){
    const shared=Object.keys(labels).filter(k=>trip.sharing[k]).map(k=>labels[k])
    this.sessionKey=typeof user.sessionKey==='function'?user.sessionKey(request):''
    return {
      trip,
      sharingText:'路线'+(shared.length?'、'+shared.join('、'):'；账单、清单、照片未共享'),
      switches:Object.keys(labels).map(key=>({key,label:labels[key],on:Boolean(trip.sharing[key])}))
    }
  },
  async fetchInvites(version){
    let cursor='',items=[]
    do{
      const page=await members.call('invite.list',{tripId:this.tripId,cursor})
      if(version!==this.loadVersion)return null
      items=items.concat(page.items)
      cursor=page.nextCursor
    }while(cursor)
    return items
  },
  async load(){
    if(this.hidden)return
    const version=this.loadVersion=(this.loadVersion||0)+1
    const keep=Boolean(this.data.trip),startedAt=Date.now(),timings={}
    this.setData({loading:true,slowLoading:false,refreshing:keep,error:''})
    ui.startLoading(this,wx,!keep)
    try{
      const tTrip=Date.now()
      const result=await trips.get(this.tripId)
      timings.tripGetMs=Date.now()-tTrip
      if(version!==this.loadVersion)return
      if(result.offline)throw new Error('成员管理需要联网，请恢复网络后重试')
      const trip=result.trip
      const memberTask=(async()=>{const t=Date.now();const r=await members.call('member.list',{tripId:this.tripId});timings.memberListMs=Date.now()-t;return r})()
      const inviteTask=trip.role==='owner'
        ?(async()=>{const t=Date.now();const r=await this.fetchInvites(version);timings.inviteListMs=Date.now()-t;return r})()
        :Promise.resolve(null)
      const [list,inviteItems]=await Promise.all([memberTask,inviteTask])
      if(version!==this.loadVersion)return
      const patch={
        ...this.tripPatch(trip),
        members:list.members.map(m=>({...m,joined:date(m.joinedAt)}))
      }
      if(inviteItems){
        patch.invites=inviteItems.map(i=>({...i,expires:date(i.expiresAt)}))
        patch.invite=this.data.invite&&inviteItems.some(i=>i.id===this.data.invite.id)?this.data.invite:null
      }
      timings.totalMs=Date.now()-startedAt
      this.lastTimings={kind:'load',...timings}
      this.setData(patch)
    }catch(e){if(version===this.loadVersion){this.sessionKey='';this.setData({trip:null,members:[],invites:[],invite:null,error:e.message})}}
    finally{if(version===this.loadVersion){ui.stopLoading(this,wx);this.setData({loading:false,refreshing:false})}}
  },
  async run(action,data){
    if(this.hidden||this.data.busy||this.data.refreshing||!this.pending&&!this.data.trip)return
    if(!this.pending)this.pending={action,data,id:request.newRequestId()}
    const p=this.pending,version=this.loadVersion=(this.loadVersion||0)+1,startedAt=Date.now()
    this.setData({busy:true,busyAction:p.action,operationError:''})
    try{
      const tWrite=Date.now()
      const result=p.action==='trip.updateSharing'?await trips.sharing(p.data.trip,p.data.sharing,p.id):await members.call(p.action,p.data,p.id)
      const writeMs=Date.now()-tWrite
      this.pending=null
      if(p.action==='member.leave')this.left=true
      if(this.unloaded)return
      if(p.action==='trip.updateSharing'){
        this.lastTimings={kind:'trip.updateSharing',updateSharingMs:writeMs,totalMs:Date.now()-startedAt}
        if(!this.hidden&&version===this.loadVersion)this.setData(this.tripPatch(result))
        return
      }
      if(p.action==='invite.create')this.setData({invite:{...result,expires:date(result.expiresAt)}})
      if(p.action==='invite.revoke'&&this.data.invite&&this.data.invite.id===p.data.id)this.setData({invite:null})
      if(p.action==='member.leave'){this.setData({trip:null,members:[],invites:[],invite:null});if(!this.hidden)wx.switchTab({url:'/pages/trips/trips'});return}
      await this.load()
      this.lastTimings={...(this.lastTimings||{}),kind:p.action,writeMs,totalMs:Date.now()-startedAt}
    }catch(e){
      if(this.unloaded)return
      if(!e.uncertain)this.pending=null
      this.setData({operationError:e.message+(e.uncertain?'。请重试确认同一次操作':'')})
      if(['CONFLICT','NOT_FOUND','FORBIDDEN','UNAUTHENTICATED','DATA_CLEARING','DATA_CLEARED'].includes(e.code))await this.load()
    }finally{if(!this.unloaded)this.setData({busy:false,busyAction:'',uncertain:!!this.pending})}
  },
  retry(){if(this.pending)return this.run(this.pending.action,this.pending.data)},
  createInvite(){if(!this.hidden&&!this.pending&&!this.data.refreshing&&this.data.trip&&this.data.trip.role==='owner')return this.run('invite.create',{tripId:this.tripId})},
  revoke(e){if(!this.hidden&&!this.pending&&!this.data.refreshing&&this.data.trip&&this.data.trip.role==='owner')return this.run('invite.revoke',{id:e.currentTarget.dataset.id})},
  changeSharing(e){
    if(this.hidden||this.pending||this.data.busy||this.data.refreshing||!this.data.trip||this.data.trip.role!=='owner')return
    const key=e.currentTarget.dataset.key,on=e.detail.value,trip=this.data.trip
    const version=this.loadVersion
    const apply=()=>{if(!this.hidden&&!this.pending&&version===this.loadVersion)return this.run('trip.updateSharing',{trip,sharing:{...trip.sharing,[key]:on}})}
    // Reset the native switch until the server confirms the change.
    this.setData({switches:this.data.switches.map(x=>({...x}))})
    if(on)wx.showModal({title:'开启'+labels[key]+'共享',content:'全部现有和以后新增的内容都会对所有有效成员可见。是否开启？',success:r=>{if(r.confirm)return apply()}})
    else return apply()
  },
  removeMember(e){
    if(this.hidden||this.pending||this.data.busy||this.data.refreshing||!this.data.trip||this.data.trip.role!=='owner')return
    const member=this.data.members.find(m=>m.userId===e.currentTarget.dataset.id)
    if(!member||member.role==='owner')return
    const version=this.loadVersion
    wx.showModal({title:'移除成员',content:'移除后对方无法继续访问，已看过的内容和截图无法收回。',success:r=>{if(r.confirm&&!this.hidden&&!this.pending&&version===this.loadVersion)return this.run('member.remove',{tripId:this.tripId,userId:member.userId,expectedVersion:member.version})}})
  },
  leave(){
    if(this.hidden||this.pending||this.data.busy||this.data.refreshing||!this.data.trip||this.data.trip.role!=='viewer')return
    const actor=user.current(),member=actor&&this.data.members.find(m=>m.userId===actor.id)
    if(!member)return
    const version=this.loadVersion
    wx.showModal({title:'退出行程',content:'退出后需要新的邀请才能再次加入。',success:r=>{if(r.confirm&&!this.hidden&&!this.pending&&version===this.loadVersion)return this.run('member.leave',{tripId:this.tripId,expectedVersion:member.version})}})
  },
  onShareAppMessage(){
    if(this.hidden || this.data.loading || this.data.busy || this.pending || !this.data.invite || this.data.invite.expiresAt<=Date.now() || !this.data.trip || this.data.trip.role!=='owner')return {title:'Go 邑 · 景点导览',path:'/pages/explore/explore'}
    return {title:'邀你查看「'+this.data.trip.name+'」',path:'/pages/invite/invite?token='+encodeURIComponent(this.data.invite.token)}
  }
})
