const photos=require('../../services/photos')
const trips=require('../../services/trips')
const user=require('../../services/user')
const request=require('../../services/request')
const ui=require('../../utils/ui')
const sessionOf=()=>typeof user.sessionKey==='function'?user.sessionKey(request):''
Page({
  data:{trip:null,items:[],uploads:[],loading:false,slowLoading:false,refreshing:false,choosing:false,busy:false,error:'',operationError:'',cleanupPending:false},
  onLoad(q){this.tripId=q.id;this.queue=[];wx.hideShareMenu()},
  onShow(){this.hidden=false;return this.load()},
  onHide(){
    this.hidden=true;this.generation=(this.generation||0)+1;this.loadVersion=(this.loadVersion||0)+1;this.sessionKey='';ui.stopLoading(this,wx)
    this.setData({items:[],uploads:[],trip:null,loading:false,slowLoading:false,refreshing:false})
    for(const item of this.queue||[])if(item.status!=='已保存'){
      item.cancelRequested=true
      if(item.photoId)photos.cancel(item,this.tripId).catch(()=>{})
    }
  },
  onUnload(){this.onHide();this.unloaded=true},
  sync(){if(!this.hidden&&!this.unloaded)this.setData({uploads:this.data.trip&&this.data.trip.role==='owner'?this.queue.map(({key,path,progress,status,error})=>({key,path,progress,status,error})):[]})},
  async load(){
    if(this.hidden)return
    const version=this.loadVersion=(this.loadVersion||0)+1
    const s=sessionOf(),keep=Boolean(this.data.trip&&s&&this.sessionKey===s)
    if(!s)this.sessionKey=''
    this.setData({loading:true,slowLoading:false,refreshing:keep,error:'',...(keep?{}:{trip:null,items:[],uploads:[]})})
    ui.startLoading(this,wx,!keep)
    try{
      const result=await trips.get(this.tripId)
      if(version!==this.loadVersion)return
      if(result.offline)throw new Error('照片仅支持联网查看，请恢复网络后重试')
      const list=await photos.call('list',{tripId:this.tripId})
      if(version!==this.loadVersion)return
      this.queue=this.queue.filter(item=>item.status!=='已保存')
      this.sessionKey=sessionOf()
      this.setData({trip:result.trip,items:list.items})
      if(result.trip.role==='owner'){
        try{const cleanup=await photos.cleanup(this.tripId);if(version===this.loadVersion)this.setData({cleanupPending:cleanup.pending})}
        catch(_){if(version===this.loadVersion)this.setData({cleanupPending:true})}
      }
    }catch(e){if(version===this.loadVersion){this.sessionKey='';this.setData({trip:null,items:[],error:e.message})}}
    finally{if(version===this.loadVersion){ui.stopLoading(this,wx);this.setData({loading:false,refreshing:false});this.sync()}}
  },
  async choose(){
    if(this.hidden||this.data.choosing||this.data.busy||this.data.refreshing||!this.data.trip||this.data.trip.role!=='owner')return
    if(this.data.items.length+this.queue.filter(x=>x.status!=='已保存').length>=20){this.setData({operationError:'每条行程最多 20 张照片，请先移除不需要的图片'});return}
    this.setData({choosing:true,operationError:''})
    try{
      const selected=await photos.choose()
      if(this.hidden)return
      for(const source of selected.slice(0,9)){
        if(this.hidden)return
        if(this.data.items.length+this.queue.filter(x=>x.status!=='已保存').length>=20){this.setData({operationError:'已达到 20 张上限，其余图片已跳过'});break}
        try{const item=await photos.file(source);if(this.hidden)return;this.queue.push(item);this.sync()}
        catch(e){if(!this.hidden&&!this.unloaded)this.setData({operationError:e.message+'；此文件已跳过'})}
      }
      await this.runQueue()
    }catch(e){if(!e.cancelled&&!this.hidden)this.setData({operationError:e.message})}
    finally{if(!this.unloaded)this.setData({choosing:false})}
  },
  async runQueue(){
    if(this.data.busy||this.hidden||!this.data.trip||this.data.trip.role!=='owner')return
    const generation=this.generation||0,active=()=>!this.hidden&&!this.unloaded&&generation===(this.generation||0)
    this.setData({busy:true})
    try{
      for(const item of this.queue){
        if(!active())break
        if(item.status!=='等待上传')continue
        try{await photos.upload(item,this.tripId,(progress,status)=>{item.progress=progress;item.status=status;this.sync()},active);item.status='已保存';item.error=''}
        catch(e){item.status='上传未完成';item.error=e.message}
        this.sync()
      }
    }finally{
      if(!this.unloaded){this.setData({busy:false});if(!this.hidden)await this.load()}
    }
  },
  retry(e){
    if(this.hidden||this.data.busy||this.data.refreshing||!this.data.trip||this.data.trip.role!=='owner')return
    const item=this.queue.find(x=>x.key===e.currentTarget.dataset.key)
    if(item){item.status='等待上传';item.error='';return this.runQueue()}
  },
  async removePending(e){
    if(this.hidden||this.data.busy||this.data.refreshing||!this.data.trip||this.data.trip.role!=='owner')return
    const item=this.queue.find(x=>x.key===e.currentTarget.dataset.key)
    if(!item)return
    try{await photos.cancel(item,this.tripId);this.queue=this.queue.filter(x=>x!==item);this.sync();await this.load()}
    catch(error){item.error=error.message+'；移除结果待确认，请重试';this.sync()}
  },
  remove(e){
    if(this.hidden||!this.data.trip||this.data.trip.role!=='owner'||this.data.busy||this.data.refreshing)return
    const id=e.currentTarget.dataset.id
    wx.showModal({title:'删除照片',content:'照片将从相册移除，成员不再获得新的访问链接。此前已发出的链接最多 5 分钟后失效。',success:async r=>{
      if(!r.confirm||this.hidden||this.data.busy||!this.data.trip||this.data.trip.role!=='owner')return
      const generation=this.generation||0
      this.setData({busy:true,operationError:''})
      try{const result=await photos.call('delete',{id});if(!this.hidden&&generation===(this.generation||0)){this.setData({cleanupPending:result.cleanupPending});await this.load()}}
      catch(error){if(!this.hidden&&generation===(this.generation||0))this.setData({operationError:error.message+'；请重试删除'})}
      finally{if(!this.unloaded)this.setData({busy:false})}
    }})
  },
  async preview(e){
    if(this.hidden||!this.data.trip)return
    const id=e.currentTarget.dataset.id,version=this.loadVersion
    try{
      const list=await photos.call('list',{tripId:this.tripId})
      if(this.hidden||version!==this.loadVersion)return
      const item=list.items.find(x=>x.id===id)
      if(!item)throw new Error('照片已删除，请刷新相册')
      if(!item.url)throw new Error('照片暂时无法读取，请稍后重试')
      this.setData({items:list.items})
      wx.previewImage({current:item.url,urls:list.items.filter(x=>x.url).map(x=>x.url)})
    }catch(error){if(!this.hidden&&version===this.loadVersion){this.setData({items:[],operationError:error.message});await this.load()}}
  },
  imageError(){if(!this.hidden)this.setData({operationError:'照片链接可能已过期，请刷新后查看'})}
})
