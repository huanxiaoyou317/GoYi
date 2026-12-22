const request=require('./request')
const user=require('./user')
const cache=require('./cache')
async function call(action,data={},id){
  if(data.conversation)return agent(data,id)
  await user.me()
  const since=cache.revision()
  const result=await request.call('chat.'+action,data,id)
  if(action==='save')cache.put(result.trip,since)
  return result
}
async function agent(data,id){
  await user.me()
  return request.call('agent.run',data,id)
}
function preferences(answers){
  const a=answers&&typeof answers==='object'?answers:{},expect=a.expect||{}
  const has=(key,value)=>Array.isArray(a[key])&&a[key].includes(value)
  const result={interests:[]}
  const party={'独自':'solo','和伴侣':'couple','和朋友':'friends','一家人':'family'}[a.who]
  if(typeof party==='string')result.party=party
  const strengths={}
  for(const [label,key] of [['当地美食','food'],['历史文化','history'],['自然风光','nature']]){
    const strength=Number(expect[label])
    if(strength>0){
      result.interests.push(key)
      if(Number.isInteger(strength)&&strength<=100)strengths[key]=strength
    }
  }
  if(Object.keys(strengths).length)result.interestWeights=strengths
  result.family=a.who==='一家人'||has('care','会带小朋友')
  const restWeight=has('annoy','行程太满')?100:Number(expect['酒店躺平'])
  if(Number.isInteger(restWeight)&&restWeight>0&&restWeight<=100)result.restWeight=restWeight
  result.lateStart=has('annoy','起得太早')
  if(has('annoy','路上太久')||has('care','容易晕车晕船'))result.preferShortTransfers=true
  result.avoidCrowds=has('annoy','景点拥挤')
  result.lowWalking=has('care','避免剧烈运动')||has('care','需要无障碍设施')
  result.includeNearby=has('surprise','发现隐藏景点')
  return result
}
function question(message,version,tripId,hasDraft,draftMessageId,editScope,intent,conditions){
  const data={message,version}
  if(intent&&!tripId&&!draftMessageId)data.intent=intent
  if(conditions)data.conditions=conditions
  if(tripId)data.tripId=tripId
  if(draftMessageId)data.draftMessageId=draftMessageId
  if(editScope)data.editScope=editScope
  const saved=wx.getStorageSync('quiz_answers')
  if(saved)data.preferences=preferences(saved)
  return data
}
module.exports={call,agent,preferences,question}
