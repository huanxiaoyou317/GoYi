const vision=require('../../services/vision')
const {narration,explain,splitText}=require('./narration')
const speech=require('../../services/speech')
const user=require('../../services/user')
const request=require('../../services/request')

const noticeKey='gx_photo_guide_notice_v1'
async function confirmUpload(){
  try{if(wx.getStorageSync(noticeKey)===true)return true}catch(_){}
  const accepted=await new Promise(resolve=>wx.showModal({
    title:'首次使用拍照听讲',
    content:'照片会经微信云函数处理后发送给阿里云百炼的千问模型，用于识别景点、生成讲解。请避开人脸和证件。详情见「隐私与数据」。',
    confirmText:'同意识别',
    cancelText:'取消',
    success:res=>resolve(res.confirm===true),
    fail:()=>resolve(false)
  }))
  if(accepted){
    try{wx.setStorageSync(noticeKey,true)}catch(_){}
  }
  return accepted
}

Page({
  data:{path:'',busy:'',error:'',result:null,lang:'yue',player:''},
  onLoad(){this.guideCache={};this.token=0;this.audioToken=0;this.queues={}},
  onShow(){this.checkSession()},
  checkSession(){
    if(!this.session||this.session===user.sessionKey())return true
    this.stop()
    this.token++
    this.guideCache={};this.session=null
    this.queues={}
    this.photo=null
    this.id=''
    this.setData({path:'',busy:'',result:null,error:'账号状态已变化，请重新选择照片。'})
    return false
  },
  onHide(){this.stop()},
  onUnload(){this.guideCache={};this.queues={};this.closed=true;this.token++;this.stop()},
  async pick(e){
    if(this.data.busy)return
    this.stop()
    const token=++this.token
    this.setData({busy:'正在准备照片…',error:''})
    try{
      const photo=await vision.choose(e.currentTarget.dataset.source)
      if(token!==this.token||!photo)return
      this.session=user.sessionKey()
      this.queues={}
      this.photo=photo
      this.id=''
      this.setData({path:photo.path,result:null})
    }catch(err){
      if(!this.closed)this.setData({error:err.message})
    }finally{if(!this.closed)this.setData({busy:''})}
  },
  async recognize(){
    if(!this.checkSession()||!this.photo||this.data.busy)return
    const token=++this.token
    const active=()=>token===this.token&&!this.closed&&this.checkSession()
    let waitTimer
    this.setData({busy:'准备识别…',error:''})
    try{
      if(!await confirmUpload()||!active())return
      this.id=this.id||request.newRequestId()
      this.setData({busy:'正在读取照片…'})
      const result=await vision.guide(this.photo,this.id,active,this.guideCache,()=>{
        this.setData({busy:'正在识别景点，准备讲解…'})
        waitTimer=setTimeout(()=>{
          if(active())this.setData({busy:'识别比平时久，请稍候，无需重复提交。'})
        },12000)
      })
      if(!active())return
      this.session=user.sessionKey()
      if(!result?.message)throw request.error('INVALID_RESPONSE')
      this.setData({result})
    }catch(err){
      if(!active())return
      if(!err.uncertain&&err.code!=='VISION_BUSY')this.id=''
      this.setData({error:err.code==='VISION_TIMEOUT'?'本次识别超时，照片已保留。可重试或换个角度拍摄。':err.message})
    }finally{clearTimeout(waitTimer);if(active())this.setData({busy:''})}
  },
  stop(){
    this.audioToken++
    if(this.audio)this.audio.stop()
    this.audio=null
    if(!this.closed)this.setData({player:''})
  },
  language(e){
    this.stop()
    this.setData({lang:e.currentTarget.dataset.lang,error:''})
  },
  async play(){
    const {result,lang,player}=this.data
    if(!this.checkSession()||result?.scope!=='jiangmen'||player==='loading')return
    if(this.audio){
      const playing=player==='playing'
      try{
        if(playing)this.audio.pause()
        else this.audio.resume()
        this.setData({player:playing?'paused':'playing'})
      }catch(_){
        this.stop()
        this.setData({error:explain({code:'AUDIO_PLAY'})})
      }
      return
    }
    const queue=this.queues[lang]||(this.queues[lang]=narration(result,lang))
    return this.playPart(queue,++this.audioToken)
  },
  async playPart(queue,token,pending){
    const active=()=>token===this.audioToken&&!this.closed&&this.checkSession()
    if(!active())return
    const index=queue.index
    const fail=error=>{
      if(!active()||index!==queue.index)return
      this.stop()
      this.setData({error:explain(error)})
    }
    this.setData({player:'loading',error:''})
    const {audio,error}=await (pending||queue.load(index))
    if(!active())return
    if(error){
      const length=Array.from(queue.parts[index]).length
      if(error?.code==='AUDIO_SIZE'&&length>8){
        queue.parts.splice(index,1,...splitText(queue.parts[index],Math.ceil(length/2)))
        return this.playPart(queue,token)
      }
      fail(error)
      return
    }
    let next
    try{
      const handle=await speech.playBase64(audio.audioBase64,audio.format,{
        onEnd:()=>{
          if(!active()||index!==queue.index)return
          this.audio=null
          if(++queue.index===queue.parts.length){
            queue.index=0
            this.stop()
          }else this.playPart(queue,token,next)
        },
        onError:()=>fail({code:'AUDIO_PLAY'})
      })
      if(!active()||index!==queue.index){handle.stop();return}
      this.audio=handle
      this.setData({player:'playing'})
      if(index+1<queue.parts.length)next=queue.load(index+1)
    }catch(err){fail({code:err?.code==='AUDIO_WRITE'?'AUDIO_WRITE':'AUDIO_PLAY'})}
  }
})
