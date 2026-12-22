const user = require('../../services/user')
const photos = require('../../services/photos')
const features = require('../../config/features')
const request = require('../../services/request')
const sessionOf=()=>typeof user.sessionKey==='function'?user.sessionKey(request):''
Page({
 data:{displayName:'旅行者',connected:false,connecting:false,connection:'正在同步账号状态…',menus:[{name:'行程总览',emoji:'🏠',ic:'ic-home'},{name:'偏好设置',ic:'ic-sliders'},{name:'会员权益',emoji:'📋',ic:'ic-medal',feature:'pro'},{name:'行程账单',emoji:'📒',ic:'ic-wallet'},{name:'出行必带',emoji:'🧳',ic:'ic-bag'}].filter(m=>!m.feature||features[m.feature]),aboutMenus:[{name:'使用说明',emoji:'📖',ic:'ic-book'},{name:'隐私政策',emoji:'🔒',ic:'ic-shield'},{name:'关于 Go 邑',emoji:'ℹ️',ic:'ic-info'}]},
 onShow(){this.hidden=false;if(this.getTabBar && this.getTabBar())this.getTabBar().init(3);return this.connect()},
 onHide(){
  this.hidden=true;this.loadVersion=(this.loadVersion||0)+1
  const s=sessionOf(),clear=!s||this.sessionKey!==s
  if(clear)this.sessionKey=''
  this.setData({connecting:false,...(clear?{displayName:'旅行者',connected:false}:{})})
 },
 onUnload(){this.onHide();this.unloaded=true},
 onLoad(query={}){if(query.cleared)this.setData({clearMessage:'本人内容已清除，已退出全部受邀行程。平台备份不承诺立即清除。'})},
 async connect(force=false){
  if(this.hidden||this.data.clearBusy||this.data.nameSaving)return
  const version=this.loadVersion=(this.loadVersion||0)+1
  const s=sessionOf(),keep=Boolean(!force&&this.data.connected&&s&&this.sessionKey===s)
  if(!keep)this.setData({displayName:'旅行者',connected:false,connecting:true,connection:'正在同步账号状态…',photoCleanup:''})
  else this.setData({connecting:true})
  try{
   const me=await user.me(force)
   if(version!==this.loadVersion)return
   if(this.actorId&&this.actorId!==me.id)this.setData({editingName:false,nameDraft:'',nameError:'',clearMessage:'',clearError:''})
   this.actorId=me.id
   this.sessionKey=sessionOf()
   this.setData({displayName:me.clearing?'旅行者':me.displayName,connected:!me.clearing,connection:me.clearing?'正在清除数据…':'微信身份已确认 · 行程自动同步'})
   if(me.clearing)await this.resumeClear();else await this.resumePhotoCleanup()
  }catch(e){if(version===this.loadVersion){this.actorId='';this.sessionKey='';this.setData({connection:e.message,displayName:'旅行者',connected:false,editingName:false,nameDraft:'',nameError:''})}}
  finally{if(version===this.loadVersion)this.setData({connecting:false})}
 },
 async resumePhotoCleanup(){
  if(this.data.cleanupBusy||this.data.clearBusy)return
  const version=this.loadVersion
  this.setData({cleanupBusy:true})
  try{const result=await photos.sweep();if(version===this.loadVersion)this.setData({photoCleanup:result.pending?'已删除的行程内容或照片仍在分批清理，可稍后继续。':''})}
  catch(_){if(version===this.loadVersion)this.setData({photoCleanup:'删除后的清理暂未确认，恢复网络后可继续清理。'})}
  finally{if(!this.unloaded)this.setData({cleanupBusy:false})}
 },
 clearData(){
  if(this.hidden||this.data.clearBusy)return
  wx.showModal({title:'清除我的全部数据？',content:'将删除你创建的全部行程及账单、清单、照片、提醒和会话历史，并退出所有受邀行程。本机缓存、问卷和盲盒记录也会清除。本机立即停止提供内容；云端收到请求后撤销访问并分批清理。断网时尚不能确认云端删除，恢复网络后重新打开“我的”可继续。此操作不能撤销。',confirmText:'清除数据',confirmColor:'#c0392b',success:r=>{if(r.confirm&&!this.hidden)this.resumeClear()}})
 },
 async resumeClear(){
  if(this.data.clearBusy)return
  this.loadVersion=(this.loadVersion||0)+1
  this.setData({clearBusy:true,clearError:'',clearMessage:'',editingName:false,nameDraft:'',displayName:'旅行者',connected:false,connecting:false,connection:'正在清除数据…'})
  wx.showLoading({title:'正在清理，请稍候',mask:true})
  try{await user.clear();wx.reLaunch({url:'/pages/profile/profile?cleared=1'})}
  catch(e){if(!this.unloaded)this.setData({clearError:e.message+'。清理结果尚未全部确认，可点击继续清理；请勿重复创建内容。'})}
  finally{if(!this.unloaded)this.setData({clearBusy:false});wx.hideLoading()}
 },
 editName(){if(this.data.connected&&!this.data.nameSaving&&!this.data.clearBusy)this.setData({editingName:true,nameDraft:this.data.displayName,nameError:''})},
 nameInput(e){if(!this.data.nameSaving)this.setData({nameDraft:e.detail.value})},
 cancelName(){if(!this.data.nameSaving)this.setData({editingName:false})},
 async saveName(){
  if(this.data.nameSaving||!this.data.connected||this.data.clearBusy)return
  const name=(this.data.nameDraft || '').trim()
  if(!name || name.length>20){this.setData({nameError:'请输入 1 到 20 个字的显示名'});return}
  this.setData({nameSaving:true,nameError:''})
  const version=this.loadVersion=(this.loadVersion||0)+1
  try{const me=await user.update(name);if(version===this.loadVersion)this.setData({displayName:me.displayName,editingName:false})}
  catch(e){if(version===this.loadVersion)this.setData({nameError:e.message})}
  finally{if(!this.unloaded)this.setData({nameSaving:false});if(!this.hidden&&version!==this.loadVersion)await this.connect()}
 },
 tapMenu(e){const k=e.currentTarget.dataset.k;if(k==='行程总览')wx.navigateTo({url:'/pages/home/home'});else if(k==='偏好设置')wx.navigateTo({url:'/pages/quiz/quiz'});else if(k==='会员权益')wx.navigateTo({url:'/pages/pro/pro'});else if(k==='行程账单')wx.navigateTo({url:'/pages/trip-tools/trip-tools?kind=bill'});else if(k==='出行必带')wx.navigateTo({url:'/pages/trip-tools/trip-tools?kind=packing'});else {const sec=['使用说明','隐私政策','关于 Go 邑'].indexOf(k);if(sec>=0)wx.navigateTo({url:'/pages/about/about?sec='+sec})}}
})
