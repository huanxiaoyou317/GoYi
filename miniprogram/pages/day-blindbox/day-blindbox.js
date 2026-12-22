const chat=require('../../services/chat')
const request=require('../../services/request')
const user=require('../../services/user')
const {formatSpot}=require('../../utils/schedule')
const regions=['江门全市','蓬江区','江海区','新会区','台山市','开平市','鹤山市','恩平市']
const transports=[{id:'drive',label:'自驾'},{id:'transit',label:'公共交通'},{id:'taxi',label:'打车'},{id:'walk',label:'步行'},{id:'mixed',label:'混合出行'}]
const {SPOTS}=require('../../data/spot-data')
const {POIS}=require('../../data/poi-knowledge')
function coverage(data){
 const pool=[...SPOTS,...(data.includeNearby?POIS.filter(p=>p.cat==='spot'):[])].filter(p=>!data.lowWalking||!['guifengshan','zilicun'].includes(p.id))
 const counts=regions.map(region=>pool.filter(p=>p.district===region).length)
 const regionLabels=regions.map((region,i)=>region+(i===0?'（从有组合的区域抽取）':counts[i]>=2?'（'+counts[i]+'处候选）':'（暂缺两站组合）'))
 const unavailable=data.region===0?!counts.some(n=>n>=2):counts[data.region]<2
 return {regionLabels,unavailable,coverageHint:unavailable?(data.includeNearby?'该区域当前资料不足以组成两个同区站点，请更换区域。':'该区域当前资料不足以组成两个同区站点，请更换区域或开启周边景点。'):'候选数量仅表示资料覆盖；开放、时段及重抽排除仍由服务端校验。'}
}
Page({
 data:{...coverage({region:0,includeNearby:true,lowWalking:false}),regions,transports,region:0,transport:0,date:'',datePending:true,family:false,relaxed:true,lateStart:false,lowWalking:false,includeNearby:true,interest:'',busy:false,ready:false,summary:null,draft:null,messageId:'',error:'',uncertain:false,warnings:[],saved:false,canReuse:false},
 onShow(){this.hidden=false;if(this.pending){this.setData({busy:false,uncertain:true,error:'上次操作结果尚未确认，请先确认同一次操作结果'});return}return this.load()},
 onHide(){this.hidden=true;this.generation=(this.generation||0)+1;this.setData({summary:null,draft:null,messageId:'',ready:false,canReuse:false})},
 onUnload(){this.onHide();this.unloaded=true},
 async load(){
  if(this.pending)return
  const g=this.generation=(this.generation||0)+1
  this.setData({busy:true,error:'',ready:false,summary:null,draft:null,messageId:'',canReuse:false})
  try{
   const actor=await user.me()
   const h=await chat.call('history')
   if(this.hidden||g!==this.generation)return
   this.version=h.version
   this.actor=actor.id+':'+(actor.epoch||0)
   const prefs=chat.preferences(wx.getStorageSync('quiz_answers'))
   this.setData({ready:true,...(!this.preferencesInitialized?{family:prefs.family,relaxed:!!prefs.restWeight,lateStart:prefs.lateStart,lowWalking:prefs.lowWalking,interest:prefs.interests.find(i=>['history','nature'].includes(i))||'',includeNearby:true}:{})})
   this.preferencesInitialized=true
   this.setData(coverage(this.data))
  }catch(e){if(!this.hidden&&g===this.generation)this.setData({error:e.message})}
  finally{if(g===this.generation)this.setData({busy:false})}
 },
 change(e){
  if(this.data.busy||this.pending)return
  const key=e.currentTarget.dataset.key
  if(!['region','transport','date','datePending','family','relaxed','lateStart','lowWalking','includeNearby','interest'].includes(key))return
  const value=['region','transport'].includes(key)?Number(e.detail.value):e.detail.value
  this.setData({...coverage({...this.data,[key]:value}),[key]:value,summary:null,draft:null,messageId:'',saved:false,canReuse:false})
 },
 prepare(){
  if(!this.data.ready||this.data.busy||this.pending)return
  const d=this.data
  if(d.unavailable){this.setData({error:d.coverageHint});return}
  if(!d.datePending&&!d.date){this.setData({error:'请选择日期或开启日期待定'});return}
  const preferences={interests:d.interest?[d.interest]:[],family:d.family,relaxed:d.relaxed,lateStart:d.lateStart,lowWalking:d.lowWalking,includeNearby:d.includeNearby,sameDistrict:true}
  return this.run('send',{intent:'plan',message:'重新规划一天盲盒',version:this.version,conditions:{restart:true,span:1,region:regions[d.region],transport:transports[d.transport].id,startDate:d.datePending?null:d.date},preferences})
 },
 reusePrevious(){if(this.data.canReuse&&!this.data.busy&&!this.pending)return this.run('blindbox',{version:this.version,summaryId:this.reuseSummaryId,reuse:true})},
 confirm(){if(!this.data.busy&&!this.pending&&this.data.summary?.status==='ready')return this.run('blindbox',{version:this.version,summaryId:this.data.summary.summaryId})},
 save(){
  if(this.data.busy||this.pending||!this.data.messageId||this.data.saved)return
  if(this.data.datePending||!this.data.date){this.setData({error:'保存前请选择出发日期；修改日期后请重新确认并抽取'});return}
  const g=this.generation,messageId=this.data.messageId,date=this.data.date
  wx.showModal({title:'保存一天盲盒',content:'将这份草稿保存到我的行程，出发日期：'+date,success:r=>{if(r.confirm&&g===this.generation&&messageId===this.data.messageId&&date===this.data.date&&!this.hidden&&!this.pending&&!this.data.busy)this.run('save',{messageId,startDate:date})}})
 },
 async run(action,data){
  if(this.hidden||this.data.busy)return
  if(!this.pending)this.pending={action,data,id:request.newRequestId(),actor:this.actor}
  const p=this.pending,g=this.generation
  this.setData({busy:true,error:''})
  try{
   const actor=await user.me()
   if(actor.id+':'+(actor.epoch||0)!==p.actor)throw Object.assign(new Error('微信身份已变化，请重新读取会话'),{code:'UNAUTHENTICATED'})
   if(this.hidden||g!==this.generation)return
   const result=await chat.call(p.action,p.data,p.id)
   this.pending=null
   if(this.hidden||this.unloaded||g!==this.generation)return
   const h=p.action==='save'?result.history:result
   this.version=h.version
   if(p.action==='send'){
    const c=h.planning.conditions
    this.setData({summary:{...h.planning,text:[c.region,'1天',c.startDate||'日期待定',transports.find(t=>t.id===c.transport)?.label].join(' · ')},saved:false,canReuse:false,warnings:[],error:''})
   }else if(p.action==='blindbox'){
    const m=h.messages.at(-1)
    const draft=m.draft?{...m.draft,days:m.draft.days.map(day=>({...day,items:day.items.map((item,i)=>formatSpot(item,i+1,day.schedule))}))}:null
    this.reuseSummaryId=h.planning?.summaryId
    const exhausted=m.blindboxStatus==='exhausted'
    this.setData({summary:null,draft:exhausted?this.data.draft:draft,messageId:exhausted?this.data.messageId:(m.draft?m.id:''),warnings:m.warnings||[],error:m.draft?'':m.text,saved:false,canReuse:exhausted})
   }else this.setData({saved:true})
  }catch(e){
   if(!e.uncertain&&!['AI_BUSY','INTERNAL_ERROR'].includes(e.code))this.pending=null
   if(!this.hidden&&g===this.generation){
    const stale=['AI_HISTORY_CHANGED','AI_PLAN_SUMMARY_CHANGED','UNAUTHENTICATED','DATA_CLEARED','DATA_CLEARING'].includes(e.code)
    this.setData({error:e.code==='UNKNOWN_ACTION'?'一天盲盒后端尚未上线，请稍后再试':e.message,...(stale?{summary:null,draft:null,messageId:'',ready:false,canReuse:false}:{})})
   }
  }finally{if(!this.unloaded)this.setData({busy:false,uncertain:!!this.pending})}
 },
 retry(){if(this.pending)return this.run();return this.load()}
})
