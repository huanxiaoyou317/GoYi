const request = require('./request')
const CLEAR_KEY='gx_clear_pending_v1'
let identity=null,pending=null,clearPending=null,generation=0
function clearMarker(){try{return wx.getStorageSync(CLEAR_KEY)||null}catch(_){return null}}
function clearCloudCaches(){
  try{for(const key of wx.getStorageInfoSync().keys)if(key.startsWith('gx_cloud_v1_'))wx.removeStorageSync(key)}catch(_){}
}
function accept(value){
  if(!value || typeof value.id!=='string')throw request.error('INVALID_RESPONSE')
  if(identity&&identity.id!==value.id){clearCloudCaches();request.invalidateSession()}
  if(value.epoch){
    const prefix='gx_cloud_v1_'+value.id,active=prefix+'_'+value.epoch
    for(const key of wx.getStorageInfoSync().keys)if(key.startsWith(prefix) && key!==active)wx.removeStorageSync(key)
  }
  const marker=clearMarker()
  identity={...value,clearing:!!value.clearing || !!(marker && marker.userId===value.id)}
  request.setSession(identity.epoch,identity.clearing)
  return identity
}
function me(force=false){
  if(identity && !force && !request.isStale())return Promise.resolve(identity)
  if(!pending){
    const current=generation
    pending=request.call('user.me',{}).then(value=>current===generation?accept(value):identity).catch(e=>{
      if(current===generation){identity=null;request.invalidateSession();clearCloudCaches()}
      throw e
    }).finally(()=>{pending=null})
  }
  return pending
}
async function update(displayName){
  const actor=await me()
  const value=await request.call('user.update',{displayName})
  if(!identity || identity.id!==actor.id || identity.epoch!==actor.epoch || identity.clearing || request.isStale())
    throw request.error(identity&&identity.clearing?'DATA_CLEARING':'UNAUTHENTICATED')
  generation++ // An older identity refresh cannot restore the previous name.
  return accept(value)
}
function eraseLocal(){
  for(const key of wx.getStorageInfoSync().keys){
    if(key!==CLEAR_KEY && (/^(gx_|jm_)/.test(key)||['taste_done','quiz_answers','blindbox_history','ai_notice_ok'].includes(key)))wx.removeStorageSync(key)
  }
}
function clear(){
  if(clearPending)return clearPending
  clearPending=(async()=>{
    const actor=await me()
    let marker=clearMarker()
    if(!marker || marker.userId!==actor.id){
      marker={userId:actor.id,requestId:request.newRequestId()}
      wx.setStorageSync(CLEAR_KEY,marker)
    }
    generation++
    identity={...actor,clearing:true}
    request.setSession(identity.epoch,true)
    eraseLocal()
    let result
    do{
      result=await request.call('user.clear',{},marker.requestId)
      request.setSession(result.epoch,true)
    }while(result.pending)
    // Discard any late local writes before unlocking; server rejects older epochs.
    eraseLocal()
    const value=await request.call('user.me',{})
    wx.removeStorageSync(CLEAR_KEY)
    identity=null
    return accept(value)
  })().finally(()=>{clearPending=null})
  return clearPending
}
function sessionKey(req=request){
  if(req&&(typeof req.isClearing==='function'&&req.isClearing()||typeof req.isStale==='function'&&req.isStale()))return ''
  return identity&&!identity.clearing?identity.id+':'+(identity.epoch||0):''
}
module.exports={me,update,clear,current:()=>identity,sessionKey}
