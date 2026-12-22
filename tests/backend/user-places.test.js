const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const location={lat:22.6,lng:113.1,coordinateSystem:'GCJ-02'}
const place={address:'合成测试地址',location,source:'user-confirmed'}
const hotel={name:'合成酒店',kind:'hotel',place}
const restaurant={name:'合成餐厅',kind:'restaurant',place,meal:'lunch',plannedArrival:'11:30',durationMinutes:60}
const route=()=>structuredClone({name:'地点测试',city:'江门',startDate:'2026-12-02',routeSchema:2,days:[
 {items:[restaurant,{name:'长堤历史文化街区',spotId:'changdi'}],routeEndpoints:{origin:hotel,destination:hotel},localFoodIds:['duruanliangua']},
 {items:[],routeEndpoints:{origin:hotel}}
]})
function setup(model=async()=>{throw new Error('model must not be called')}){
 const api=createApi({db:memory(),appId:'test',now:()=>1794844800000,model});let seq=0
 return (action,data={},actor='owner',requestId='places-request-'+(++seq))=>api({action,data,requestId},{APPID:'test',OPENID:actor})
}
test('user places survive three saved versions, history preview, restore and a lost response retry',async()=>{
 const call=setup(),created=await call('trip.create',route())
 assert.equal(created.ok,true,JSON.stringify(created))
 let trip=created.data
 assert.deepEqual(trip.days[0].items[0].place,place)
 assert.deepEqual(trip.days[1].routeEndpoints.origin,hotel)
 for(let i=0;i<3;i++){
  const next=route();next.days[0].items[0].place={...place,address:'合成地址'+i}
  const res=await call('trip.update',{id:trip.id,expectedVersion:trip.version,route:next})
  assert.equal(res.ok,true,JSON.stringify(res));trip=res.data
 }
 const history=await call('trip.history',{id:trip.id})
 assert.equal(history.data.items.length,3)
 const preview=await call('trip.historyPreview',{id:trip.id,version:1})
 assert.deepEqual(preview.data.route.days[0].localFoodIds,['duruanliangua'])
 assert.deepEqual(preview.data.route.days[0].routeEndpoints.destination,hotel)
 const data={id:trip.id,expectedVersion:trip.version,version:1}
 const restored=await call('trip.restore',data,'owner','places-restore')
 assert.equal(restored.data.days[0].items[0].place.address,place.address)
 assert.deepEqual((await call('trip.restore',data,'owner','places-restore')).data,restored.data)
 assert.equal((await call('trip.get',{id:trip.id},'other')).error.code,'NOT_FOUND')
})
test('new place fields reject false knowledge identity, invalid coordinates, meals and times',async()=>{
 for(const patch of [
  {place:{...place,location:{...location,coordinateSystem:'BD-09'}}},
  {place:{...place,location:{...location,lat:90}}},
  {place:{...place,source:'verified'}},{spotId:'changdi'},
  {plannedArrival:'25:00'},{meal:'invalid'},{kind:'hotel',meal:'lunch'}
 ]){
  const r=route();Object.assign(r.days[0].items[0],patch)
  assert.equal((await setup()('trip.create',r)).error?.code,'INVALID_INPUT',JSON.stringify(patch))
 }
 const r=route();r.days[0].localFoodIds=['changdi']
 assert.equal((await setup()('trip.create',r)).error?.code,'INVALID_INPUT')
})
test('an old client cannot erase extended route data by submitting its older field whitelist',async()=>{
 const call=setup(),trip=(await call('trip.create',route())).data
 assert.ok(trip)
 const old={name:'旧客户端',city:'江门',startDate:'2026-12-02',days:[{items:[]}]}
 assert.equal((await call('trip.update',{id:trip.id,expectedVersion:trip.version,route:old})).error?.code,'CLIENT_UPDATE_REQUIRED')
 assert.equal((await call('trip.get',{id:trip.id})).data.version,trip.version)
})
test('linked trip research uses local sources and a vague follow-up does not repeat the answer',async()=>{
 const call=setup(async(messages,o)=>{
  assert.equal(o?.phase,'intent','local research must not ask the generation model to repeat the reply')
  return JSON.stringify({intent:'research',topic:'summary'})
 })
 const trip=(await call('trip.create',route())).data
 const scope={baseVersion:trip.version,day:1}
 const ask=(version,message)=>call('chat.send',{version,message,tripId:trip.id,editScope:scope})
 const first=await ask(0,'关于小鸟天堂的历史')
 assert.equal(first.ok,true,JSON.stringify(first))
 const reply=first.data.messages.at(-1)
 assert.match(reply.text,/巴金/)
 assert.equal(reply.subjectId,'xiaoniaotiantang')
 assert.ok(reply.sources.some(source=>source.url))
 const second=await ask(1,'还有吗')
 assert.equal(second.ok,true,JSON.stringify(second))
 const followup=second.data.messages.at(-1)
 assert.match(followup.text,/小鸟天堂.*开放安排/)
 assert.doesNotMatch(followup.text,/巴金/)
 assert.equal(followup.draft,null)
 assert.deepEqual((await call('trip.get',{id:trip.id})).data.days,trip.days)
})

test('associated-trip play question followed by history follow-up keeps subject without repeating summary',async()=>{
 const call=setup(async(messages,o)=>{
  assert.equal(o?.phase,'intent','catalogue research and follow-up must stay local read-only')
  const {message}=JSON.parse(messages[1].content)
  if(message.includes('好玩'))return JSON.stringify({intent:'research',topic:'summary'})
  if(message.includes('历史'))return JSON.stringify({intent:'research',topic:'summary'})
  return JSON.stringify({intent:'research',topic:'summary'})
 })
 const trip=(await call('trip.create',route())).data
 const scope={baseVersion:trip.version,day:1}
 const ask=(version,message)=>call('chat.send',{version,message,tripId:trip.id,editScope:scope})

 const t1=await ask(0,'小鸟天堂里面有什么好玩的')
 assert.equal(t1.ok,true,JSON.stringify(t1))
 const playReply=t1.data.messages.at(-1)
 assert.equal(playReply.subjectId,'xiaoniaotiantang')
 assert.equal(playReply.draft,null)
 assert.match(playReply.text,/观鸟|游船/)
 assert.ok(playReply.sources.some(s=>s.url))

 const t2=await ask(1,'有没有什么历史')
 assert.equal(t2.ok,true,JSON.stringify(t2))
 const histReply=t2.data.messages.at(-1)
 assert.equal(histReply.subjectId,'xiaoniaotiantang')
 assert.equal(histReply.draft,null)
 assert.notEqual(histReply.text,playReply.text)
 assert.match(histReply.text,/历史|沿革|典故/)
 assert.doesNotMatch(histReply.text,/榕须垂入水中/)
 assert.ok(histReply.sources.some(s=>s.url))

 const t3=await ask(2,'还有吗')
 assert.equal(t3.ok,true,JSON.stringify(t3))
 const moreReply=t3.data.messages.at(-1)
 assert.equal(moreReply.subjectId,'xiaoniaotiantang')
 assert.equal(moreReply.draft,null)
 assert.match(moreReply.text,/小鸟天堂.*开放安排/)

 const t4=await ask(3,'那自力村有什么历史')
 assert.equal(t4.ok,true,JSON.stringify(t4))
 const switched=t4.data.messages.at(-1)
 assert.equal(switched.subjectId,'zilicun')
 assert.equal(switched.draft,null)
 assert.match(switched.text,/开平自力村碉楼群/)
 assert.deepEqual(switched.links.map(l=>l.spotId),['zilicun'])

 const t5=await ask(4,'里面有什么好玩的')
 assert.equal(t5.ok,true,JSON.stringify(t5))
 const reversePlay=t5.data.messages.at(-1)
 assert.equal(reversePlay.subjectId,'zilicun')
 assert.equal(reversePlay.draft,null)
 assert.notEqual(reversePlay.text,switched.text)
 assert.match(reversePlay.text,/游览|参观|步行|看点/)

 assert.deepEqual((await call('trip.get',{id:trip.id})).data.days,trip.days)
})

test('a whole-day AI edit preserves meals and a hotel in preview and after saving',async()=>{
 const message='调整这一天的景点'
 const call=setup(async(messages,o)=>{
  if(o?.phase==='intent')return JSON.stringify({intent:'replace',replacementName:null,explicit:true,quote:message})
  assert.doesNotMatch(messages[0].content,/合成测试地址/)
  return JSON.stringify({kind:'answer',text:'已拟好新安排',refs:['qimingli','changdi','chencun'],draft:{
   title:'调整',span:1,days:[{day:1,items:[
    {id:'chencun',period:'上午',note:'参观',durationMinutes:60},
    {id:'changdi',period:'下午',note:'参观',durationMinutes:60},
    {id:'qimingli',period:'晚上',note:'散步',durationMinutes:60}
   ]}]
  }})
 })
 const input=route()
 const dinner={...restaurant,name:'合成晚餐',meal:'dinner',plannedArrival:'18:30'}
 input.days[0].items=[restaurant,{name:'长堤历史文化街区',spotId:'changdi'},hotel,dinner]
 const trip=(await call('trip.create',input)).data
 const [lunch,,rest,eveningMeal]=trip.days[0].items
 const request={version:0,message,tripId:trip.id,editScope:{baseVersion:trip.version,day:1}}
 const sent=await call('chat.send',request)
 assert.equal(sent.ok,true,JSON.stringify(sent))
 const preview=sent.data.messages.at(-1)
 const items=preview.draft.days[0].items
 assert.deepEqual(items.map(item=>item.name),['新会陈皮村',lunch.name,rest.name,'长堤历史文化街区',eveningMeal.name,'启明里'])
 assert.deepEqual(items.filter(item=>item.place),[lunch,rest,eveningMeal])
 assert.deepEqual((await call('trip.get',{id:trip.id})).data.days,trip.days)
 const saved=await call('chat.save',{messageId:preview.id})
 assert.equal(saved.ok,true,JSON.stringify(saved))
 const updated=saved.data.trip
 assert.deepEqual(updated.days[0].items.map(item=>item.name),items.map(item=>item.name))
 assert.deepEqual(updated.days[0].items.filter(item=>item.place),[lunch,rest,eveningMeal])
 assert.deepEqual(updated.days[0].routeEndpoints,trip.days[0].routeEndpoints)
 assert.deepEqual(updated.days[0].localFoodIds,trip.days[0].localFoodIds)
 assert.deepEqual(updated.days[1],trip.days[1])
 assert.equal((await call('chat.save',{messageId:preview.id})).data.trip.version,updated.version)
})

test('AI protects explicit single-stop replacement of user-confirmed places',async()=>{
 const call=setup(),trip=(await call('trip.create',route())).data
 const res=await call('chat.send',{version:0,message:'替换这家餐厅',tripId:trip.id,
  editScope:{baseVersion:trip.version,day:1,itemIndex:1}})
 assert.equal(res.error?.code,'AI_EDIT_CONTAINS_USER_PLACES',JSON.stringify(res))
 assert.deepEqual((await call('trip.get',{id:trip.id})).data.days[0].items[0].place,place)
})
test('AI protects an explicitly targeted restaurant even when the whole day is selected',async()=>{
 const message='把第一站的餐厅换掉'
 const call=setup(async(messages,o)=>{
  assert.equal(o?.phase,'intent')
  return JSON.stringify({intent:'replace',replacementName:null,explicit:true,quote:message,sourceDay:1,sourceStop:1})
 })
 const trip=(await call('trip.create',route())).data
 const res=await call('chat.send',{version:0,message,tripId:trip.id,editScope:{baseVersion:trip.version,day:1}})
 assert.equal(res.error?.code,'AI_EDIT_CONTAINS_USER_PLACES',JSON.stringify(res))
 assert.deepEqual((await call('trip.get',{id:trip.id})).data.days,trip.days)
})
test('a scoped AI sight replacement preserves neighboring restaurant, hotel endpoints and selected foods',async()=>{
 const call=setup(async(messages,o)=>o?.phase==='intent'?JSON.stringify({intent:'replace',replacementName:null,explicit:true,quote:'替换这个景点',sourceDay:1,sourceStop:2}):JSON.stringify({kind:'answer',text:'已调整景点',refs:['qimingli'],draft:{title:'修改',span:1,days:[{day:1,items:[{id:'qimingli',period:'下午',note:'慢慢参观',durationMinutes:60}]}]}}))
 const trip=(await call('trip.create',route())).data
 const sent=await call('chat.send',{version:0,message:'替换这个景点',tripId:trip.id,editScope:{baseVersion:trip.version,day:1,itemIndex:2}})
 assert.equal(sent.ok,true,JSON.stringify(sent))
 const message=sent.data.messages.at(-1)
 const saved=await call('chat.save',{messageId:message.id})
 assert.equal(saved.ok,true,JSON.stringify(saved))
 const updated=(await call('trip.get',{id:trip.id})).data
 assert.deepEqual(updated.days[0].items[0],trip.days[0].items[0])
 assert.equal(updated.days[0].items[1].name,'启明里')
 assert.deepEqual(updated.days[0].routeEndpoints,trip.days[0].routeEndpoints)
 assert.deepEqual(updated.days[0].localFoodIds,trip.days[0].localFoodIds)
 assert.deepEqual(updated.days[1],trip.days[1])
})
test('replacing a food theme with a same-named restaurant never inherits its knowledge ID',async()=>{
 const call=setup(),r={name:'同名替换',city:'江门',startDate:'2026-12-02',days:[{items:[{name:'古井烧鹅',poiId:'gujingshae'}]}]}
 const first=(await call('trip.create',r)).data
 r.routeSchema=2;r.days[0].items=[{...restaurant,name:'古井烧鹅'}]
 const changed=await call('trip.update',{id:first.id,expectedVersion:first.version,route:r})
 assert.equal(changed.ok,true,JSON.stringify(changed))
 assert.equal(changed.data.days[0].items[0].poiId,undefined)
 assert.equal((await call('trip.update',{id:first.id,expectedVersion:changed.data.version,route:r})).ok,true)
})
test('owners can manually move restaurant and hotel before or after sights and across days',async()=>{
 const call=setup(),r=route()
 r.days[0].items.push({...hotel,durationMinutes:30})
 const first=(await call('trip.create',r)).data
 const [food,sight,stay]=r.days[0].items
 r.days[0].items=[stay,sight,food]
 const moved=await call('trip.update',{id:first.id,expectedVersion:first.version,route:r})
 assert.equal(moved.ok,true,JSON.stringify(moved))
 assert.deepEqual(moved.data.days[0].items.map(p=>p.kind||'spot'),['hotel','spot','restaurant'])
 r.days[0].items=[sight];r.days[1].items=[food,stay]
 const crossDay=await call('trip.update',{id:first.id,expectedVersion:moved.data.version,route:r})
 assert.equal(crossDay.ok,true,JSON.stringify(crossDay))
 assert.deepEqual(crossDay.data.days[1].items.map(p=>p.place),[place,place])
 assert.deepEqual(crossDay.data.days[0].routeEndpoints,first.days[0].routeEndpoints)
 assert.deepEqual((await call('trip.historyPreview',{id:first.id,version:1})).data.route.days[0].items.map(p=>p.name),[restaurant.name,'长堤历史文化街区',hotel.name])
})


test('confirmed out-of-province endpoints survive saving, editing and reloading a trip',async()=>{
 const call=setup(),r=route()
 r.days[0].routeEndpoints.origin.place={...place,location:{lat:39.9,lng:116.4,coordinateSystem:'GCJ-02'}}
 r.days[0].routeEndpoints.destination.place={...place,location:{lat:31.2,lng:121.5,coordinateSystem:'GCJ-02'}}
 const created=await call('trip.create',r)
 assert.equal(created.ok,true,JSON.stringify(created))
 const changed=await call('trip.update',{id:created.data.id,expectedVersion:created.data.version,route:{...r,name:'改名保留起终点'}})
 assert.equal(changed.ok,true,JSON.stringify(changed))
 const loaded=await call('trip.get',{id:created.data.id})
 assert.deepEqual(loaded.data.days[0].routeEndpoints,r.days[0].routeEndpoints)
})
