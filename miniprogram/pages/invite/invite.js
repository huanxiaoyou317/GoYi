const members=require('../../services/members')
const ui=require('../../utils/ui')
Page({
  data:{loading:true,slowLoading:false,error:'',invite:null,busy:false},
  onLoad(q){this.token=q.token;wx.hideShareMenu()},
  onShow(){this.hidden=false;return this.load()},
  onHide(){this.hidden=true;this.loadVersion=(this.loadVersion||0)+1;ui.stopLoading(this,wx);this.setData({invite:null,sharingText:'',loading:false,slowLoading:false})},
  onUnload(){this.onHide();this.unloaded=true},
  async load(){
    if(this.hidden||this.data.busy)return
    const version=this.loadVersion=(this.loadVersion||0)+1
    this.setData({loading:true,slowLoading:false,error:'',invite:null,sharingText:''})
    ui.startLoading(this,wx,true)
    try{
      const invite=await members.call('invite.preview',{token:this.token})
      if(version!==this.loadVersion)return
      if(invite.joined){wx.redirectTo({url:'/pages/cloud-trip/cloud-trip?id='+encodeURIComponent(invite.tripId)});return}
      this.setData({invite,sharingText:['路线',invite.sharing.bills?'账单':'',invite.sharing.packing?'行李清单':'',invite.sharing.photos?'照片':''].filter(Boolean).join('、')})
    }catch(e){if(version===this.loadVersion)this.setData({error:e.message,invite:null})}finally{if(version===this.loadVersion){ui.stopLoading(this,wx);this.setData({loading:false})}}
  },
  async join(){
    if(this.data.busy||this.data.loading||!this.data.invite||this.hidden)return
    const version=this.loadVersion
    this.setData({busy:true,error:''})
    try{const result=await members.call('invite.accept',{token:this.token});if(!this.hidden&&version===this.loadVersion)wx.redirectTo({url:'/pages/cloud-trip/cloud-trip?id='+encodeURIComponent(result.tripId)})}
    catch(e){if(version===this.loadVersion)this.setData({error:e.message,invite:null,sharingText:''})}
    finally{if(!this.unloaded){this.setData({busy:false});if(!this.hidden&&version!==this.loadVersion)await this.load()}}
  },
  back(){wx.switchTab({url:'/pages/trips/trips'})}
})
