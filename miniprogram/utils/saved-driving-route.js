function savedRouteKey(sessionKey,trip,dayIndex){
 return sessionKey&&trip?.id?'jm_route_preview:'+sessionKey+':'+trip.id+':'+dayIndex:''
}

function readSavedRoute(sessionKey,trip,dayIndex){
 const key=savedRouteKey(sessionKey,trip,dayIndex)
 if(!key)return null
 try{
  const saved=wx.getStorageSync(key)
  return saved?.version===trip.version&&saved.result?saved:null
 }catch(_){return null}
}

module.exports={savedRouteKey,readSavedRoute}
