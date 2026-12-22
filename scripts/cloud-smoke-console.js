// Copy this script into the WeChat mini-program debugger Console after deploying api.
// Creates synthetic data under the current identity, then soft-deletes only that record.
// Do not execute with Node.js: wx.cloud is provided by the mini-program runtime.
;(async () => {
  const tag = 'smoke_' + Date.now()
  const call = async (action,data,id) => (await wx.cloud.callFunction({name:'api',data:{action,data,requestId:id || tag+'_'+action.replace('.','_')}})).result
  const route = {name:'自动联调测试',city:'江门',startDate:'2026-11-17',days:[{items:[]}]}
  const created = await call('trip.create',route,tag+'_create')
  if (!created.ok) throw new Error(created.error.code)
  const trip = created.data
  try {
    const repeated = await call('trip.create',route,tag+'_create')
    const updated = await call('trip.update',{id:trip.id,expectedVersion:1,route:Object.assign({},route,{name:'自动联调更新'})},tag+'_update')
    const stale = await call('trip.update',{id:trip.id,expectedVersion:1,route},tag+'_stale')
    const race = await Promise.all(['a','b'].map(x=>call('trip.update',{id:trip.id,expectedVersion:2,route:Object.assign({},route,{name:'并发'+x})},tag+'_race_'+x)))
    const current = await call('trip.get',{id:trip.id},tag+'_get')
    if (!current.ok) throw new Error(current.error.code)
    const newest = await call('trip.list',{limit:1},tag+'_list')
    const deleted = await call('trip.delete',{id:trip.id,expectedVersion:current.data.version},tag+'_delete')
    const gone = await call('trip.get',{id:trip.id},tag+'_gone')
    const revived = await call('trip.create',route,tag+'_create')
    console.log('CLOUD_SMOKE',JSON.stringify({
      create:created.ok,repeatSameId:repeated.ok && repeated.data.id===trip.id,
      updateVersion:updated.ok && updated.data.version===2,
      staleRejected:stale.error && stale.error.code==='CONFLICT',
      raceOneWinner:race.filter(r=>r.ok).length===1,
      raceConflict:race.filter(r=>r.error && r.error.code==='CONFLICT').length===1,
      listNewestFirst:newest.ok && newest.data.items.length===1 && newest.data.items[0].id===trip.id,
      delete:deleted.ok,deletedUnreadable:gone.error && gone.error.code==='NOT_FOUND',
      retryCannotRevive:revived.error && revived.error.code==='NOT_FOUND'
    }))
  } finally {
    const current = await call('trip.get',{id:trip.id},tag+'_cleanup_get')
    if (current.ok) await call('trip.delete',{id:trip.id,expectedVersion:current.data.version},tag+'_cleanup_delete')
  }
})().catch(e=>console.log('CLOUD_SMOKE_ERROR',e.message))
