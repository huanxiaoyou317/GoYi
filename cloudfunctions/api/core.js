const hash = require('./shared/hash')
const { fail, object, text, integer } = require('./shared/validation')
const {accessDatabase,available}=require('./shared/access-database')
const knowledgeContext=require('./shared/knowledge-context')
const {MAX_ROUTE_STOPS}=require('./shared/maps-input')
const knowledgeActions=new Set(['agent.run','agent.vision','knowledge.search','knowledge.get','knowledge.regions','rule.list','chat.send','chat.plan','chat.blindbox','chat.save','trip.create','trip.update','spotCode.generate'])

// Null prototype so actions like "constructor" or "toString" never resolve to inherited functions.
const handlers = Object.assign(Object.create(null), require('./modules/users'), require('./modules/trips'), require('./modules/entries'), require('./modules/members'),require('./modules/clear-data').actions,require('./modules/reminders'),require('./modules/spot-codes'),require('./modules/chat'),require('./modules/photos').actions,require('./modules/knowledge'),require('./modules/rules'))

Object.assign(handlers,require('./modules/knowledge-admin'),require('./modules/maps'),require('./modules/agent'),require('./modules/vision'),require('./modules/dialect'))
knowledgeActions.add('cost.estimate')
function createApi({ db, appId, now = Date.now, log = () => {}, cloud, adminUserIds=[], model, visionModel, visionDailyLimit, speechService, storage, maps=null, fuelConfig=null, knowledgeSource='snapshot' }) {
  if(!['snapshot','database'].includes(knowledgeSource))throw new Error('Invalid knowledge source')
  const readKnowledge=knowledgeContext.createReader(db)
  const admins=new Set(adminUserIds.filter(id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id)))
  return async function dispatch(event, context) {
    let requestId = ''
    try {
      if (!context || !context.OPENID || context.APPID !== appId) fail('UNAUTHENTICATED')
      // Platform metadata is allowed but ignored; identity only comes from getWXContext().
      object(event, ['action','requestId','data','userInfo','tcbContext','epoch'])
      requestId = text(event.requestId, 80, 8)
      if (!/^[a-zA-Z0-9_-]+$/.test(requestId)) fail('INVALID_INPUT')
      const action = text(event.action, 40)
      const handler = handlers[action]
      if (!handler) fail('UNKNOWN_ACTION')
      const data = event.data === undefined ? {} : event.data
      const userId = hash(appId + '\0' + context.OPENID)
      const epoch=event.epoch===undefined?0:integer(event.epoch,0,Number.MAX_SAFE_INTEGER)
      const clearingAction=action==='user.clear',allowClearing=clearingAction || action==='user.me'
      if(!allowClearing)await available(db,userId,epoch)
      const invoke=()=>handler({ db:clearingAction?db:accessDatabase(db,userId,allowClearing,epoch), now, userId, requestId, data,epoch,isAdmin:admins.has(userId),cloud,model,visionModel,visionDailyLimit,speechService,storage,log,maps,fuelConfig })
      const routeUsesKnowledge=action==='route.plan'&&(data?.origin?.knowledgeId!==undefined||
        data?.end?.point?.knowledgeId!==undefined||
        (Array.isArray(data?.stops)&&data.stops.length<=MAX_ROUTE_STOPS&&data.stops.some(stop=>stop?.knowledgeId!==undefined)))
      const placementUsesKnowledge=action==='trip.suggestPlacement'&&data?.route!==undefined
      const speechUsesKnowledge=action==='speech.tts'&&data?.spotId!==undefined&&!!speechService
      const needsKnowledge=knowledgeActions.has(action)&&(action!=='agent.vision'||!!visionModel)
      const result = knowledgeSource==='database'&&(needsKnowledge||routeUsesKnowledge||placementUsesKnowledge||speechUsesKnowledge)
        ?await knowledgeContext.run(await readKnowledge(),invoke):await invoke()
      if(!allowClearing)await available(db,userId,epoch)
      return { ok:true,requestId,data:result }
    } catch (error) {
      const safe = error && error.safeCode
      if (!safe) log('api failure', {requestId,code:error && (error.code || error.errCode)})
      return { ok:false,requestId,error:{code:safe || 'INTERNAL_ERROR'} }
    }
  }
}
module.exports = { createApi }
