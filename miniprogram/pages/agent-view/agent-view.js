const {maintenanceParts}=require('../../utils/maintenance')
const chat=require('../../services/chat')
const user=require('../../services/user')
const request=require('../../services/request')
const trips=require('../../services/trips')
const slotNames={
  research:['title','answer','suggestion','sources'],
  plan:['title','aiTitle','description','days','actions','warnings','startDate'],
  places:['title','aiTitle','description','places','actions','warnings'],
  trip:['title','aiTitle','description','trip','bills','packing','warnings','actions'],
  clarify:['field','question','options'],refuse:['reason']
}
const labels={save:'保存为新行程',add:'加入已有行程',remove:'从行程移除点位',spot:'听讲解',trip:'查看行程'}
function display(view){
  if(!view||!Object.hasOwn(slotNames,view.layout)||!view.slots||
    Object.keys(view.slots).some(k=>!slotNames[view.layout].includes(k))||
    view.slots.actions?.some(action=>!Object.hasOwn(labels,action.kind)))throw new Error('当前版本无法显示此内容')
  const slots={...view.slots}
  if(view.layout==='research'&&(!Array.isArray(slots.suggestion)||slots.suggestion.length>2||
    slots.suggestion.some(row=>!row.id||typeof row.name!=='string')||typeof slots.answer!=='string'))throw Error('无法显示游览建议')
  return {...view,slots}
}
const confirm=content=>new Promise(resolve=>wx.showModal({title:'确认操作',content,success:r=>resolve(r.confirm),fail:()=>resolve(false)}))
function label(action){
  if(action.kind==='add')return '将「'+action.item.name+'」加入第 '+action.day+' 天'
  if(action.kind==='remove')return '从第 '+action.day+' 天移除「'+action.name+'」'
  return labels[action.kind]
}
Page({
  data:{view:null,date:'',busy:false,error:'',answerParts:null,status:'',saved:false,buttons:[],retry:false},
  onLoad(options){this.id=options.id;this.loadId=0},
  onShow(){return this.load()},
  onHide(){this.loadId++;this.setData({view:null,buttons:[]})},
  onUnload(){this.loadId++;this.operation=null},
  async load(){
    const id=++this.loadId
    this.setData({view:null,error:'',buttons:[],answerParts:null})
    try{
      const actor=await user.me(true)
      if(id!==this.loadId)return
      const key=actor.id+'_'+actor.epoch
      if(this.actor!==key){this.operation=null;this.done=new Set();this.actor=key;this.setData({date:'',retry:false,status:''})}
      const history=await chat.call('history')
      const msg=history.messages.find(m=>m.id===this.id)
      if(!msg)throw new Error('这份规划已不在当前会话中')
      const view=display(msg.agentView)
      if(id!==this.loadId)return
      this.version=history.version
      this.latest=history.messages.at(-1)?.id===this.id
      this.setData({view,playbackId:msg.draft&&!msg.draft.target?msg.id:null,date:view.slots.startDate||this.data.date||'',saved:!!msg.savedTripId,
        answerParts:maintenanceParts(view.slots.answer,msg.maintenanceAlert),
        buttons:(view.slots.actions||[]).map((a,index)=>({index,label:label(a),disabled:!!this.done?.has(index)||(a.kind==='save'&&!!msg.savedTripId)}))})
    }catch(e){if(id===this.loadId)this.setData({error:e.message})}
  },
  pickDate(e){if(!this.operation&&!this.data.busy)this.setData({date:e.detail.value})},
  listen(e){wx.navigateTo({url:'/pages/spot/spot?id='+encodeURIComponent(e.currentTarget.dataset.id)})},
  copy(e){const url=e.currentTarget.dataset.url;if(/^https:\/\//.test(url))wx.setClipboardData({data:url})},
  ordinary(){
    this.getOpenerEventChannel()?.emit('ordinaryPlan')
    wx.navigateBack()
  },
  async clarify(e){
    if(this.data.busy)return
    if(!this.latest){this.setData({error:'这是历史追问，请回到最近一条消息继续规划。'});return}
    const choice=e.currentTarget.dataset.choice
    if(!this.data.view?.slots.options?.includes(choice))return
    if(this.operation&&this.operation.choice!==choice)return
    const op=this.operation||{choice,id:request.newRequestId(),data:{message:choice,version:this.version,replyTo:this.id,
      preferences:chat.preferences(wx.getStorageSync('quiz_answers'))}}
    this.operation=op
    const loadId=this.loadId
    this.setData({busy:true,error:''})
    try{
      const history=await chat.agent(op.data,op.id)
      this.operation=null
      if(loadId!==this.loadId)return
      this.id=history.answerId
      await this.load()
    }catch(e){if(!e.uncertain&&e.code!=='AI_BUSY')this.operation=null
      if(loadId===this.loadId)this.setData({error:e.message+(this.operation?'。请再次点选相同选项确认结果。':'')})
    }finally{this.setData({busy:false})}
  },
  async act(e){
    const index=Number(e.currentTarget.dataset.index),action=this.data.view?.slots.actions?.[index]
    if(!action||this.data.busy||this.done?.has(index)||this.operation&&this.operation.index!==index)return
    if(action.kind==='spot')return wx.navigateTo({url:'/pages/spot/spot?id='+encodeURIComponent(action.id)})
    if(action.kind==='trip')return wx.navigateTo({url:'/pages/cloud-trip/cloud-trip?id='+encodeURIComponent(action.tripId)})
    if(action.kind==='save'&&!this.data.date){this.setData({error:'请先选择出发日期'});return}
    const loadId=this.loadId
    this.setData({busy:true,error:''})
    try{
      if(!this.operation){
        if(!await confirm(label(action)+(action.kind==='save'?' · '+this.data.date:''))||loadId!==this.loadId)return
        const op={index,id:request.newRequestId()}
        if(action.kind==='save')op.data={messageId:this.id,startDate:this.data.date}
        if(loadId!==this.loadId)return
        this.operation=op
      }
      const op=this.operation
      if(action.kind==='save')await chat.call('save',op.data,op.id)
      else await trips.applyAgentAction(action.tripId,action.version,this.id,index,op.id)
      this.operation=null
      this.done??=new Set();this.done.add(index)
      if(loadId===this.loadId)this.setData({status:'已完成：'+label(action),retry:false,saved:action.kind==='save'||this.data.saved,
        buttons:this.data.buttons.map(b=>b.index===index?{...b,disabled:true}:b)})
    }catch(e){
      if(!e.uncertain)this.operation=null
      if(loadId===this.loadId)this.setData({error:e.code==='CONFLICT'?'行程版本已更新。请刷新行程并重新生成方案后确认。':e.message,
        retry:!!this.operation})
    }finally{this.setData({busy:false})}
  }
})
