const {fail,object,text}=require('../shared/validation')
const store=require('../shared/knowledge-store')
const hash=require('../shared/hash')
const operation=(userId,epoch,requestId,action,data)=>({id:'operation-'+hash(userId+'\0'+epoch+'\0'+requestId),fingerprint:hash(JSON.stringify({action,data}))})
function version(value){
 if(value===null)return null
 const result=text(value,64,64)
 if(!/^[a-f0-9]{64}$/.test(result))fail('INVALID_INPUT')
 return result
}
module.exports={
 'knowledge.status':async({db,data,isAdmin})=>{
  if(!isAdmin)fail('FORBIDDEN')
  object(data,[])
  const pointer=await db.get('knowledge_releases','current')
  return {version:pointer?.version??null,history:pointer?.history||[],pendingCleanup:pointer?.pendingCleanup||[]}
 },
 'knowledge.cleanup':async({db,data,isAdmin,userId,requestId,epoch})=>{
  if(!isAdmin)fail('FORBIDDEN')
  object(data,['version'])
  const orphan=data.version===undefined?undefined:version(data.version)
  if(data.version!==undefined&&!orphan)fail('INVALID_INPUT')
  return store.cleanup(db,operation(userId,epoch,requestId,'cleanup',data),orphan)
 },
 'knowledge.publish':async({db,data,isAdmin,userId,now,requestId,epoch})=>{
  if(!isAdmin)fail('FORBIDDEN')
  object(data,['knowledge','expectedVersion'])
  return store.publish(db,data.knowledge,version(data.expectedVersion),userId,now(),operation(userId,epoch,requestId,'publish',data))
 },
 'knowledge.rollback':async({db,data,isAdmin,userId,now,requestId,epoch})=>{
  if(!isAdmin)fail('FORBIDDEN')
  object(data,['version','expectedVersion'])
  const target=version(data.version)
  if(!target)fail('INVALID_INPUT')
  return store.activate(db,target,version(data.expectedVersion),userId,now(),operation(userId,epoch,requestId,'rollback',data))
 }
}
