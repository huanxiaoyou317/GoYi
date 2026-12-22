const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const place={address:'合成地址',source:'user-confirmed',location:{lat:22.6,lng:113.1,coordinateSystem:'GCJ-02'}}
async function setup(items=[{name:'甲',period:'上午'},{name:'乙',period:'下午'}]){
 const db=memory(),api=createApi({db,appId:'test'});let seq=0
 const call=(action,data,actor='owner')=>api({action,data,requestId:'placement-'+(++seq)},{APPID:'test',OPENID:actor})
 const created=await call('trip.create',{name:'合成行程',city:'江门',startDate:'2026-12-02',days:[{items},{items:[]}]})
 assert.equal(created.ok,true)
 return {db,call,trip:created.data}
}
test('confirmed restaurant gets a between-visits suggestion and all manual alternatives without saving',async()=>{
 const s=await setup(),before=structuredClone(await s.db.get('trips',s.trip.id))
 const result=await s.call('trip.suggestPlacement',{id:s.trip.id,day:1,candidate:{name:'自选餐厅',kind:'restaurant',place}})
 assert.equal(result.ok,true,JSON.stringify(result))
 const data=result.data
 assert.deepEqual(data.recommended,{type:'insert',index:1})
 assert.equal(data.tripVersion,s.trip.version)
 assert.equal(data.distanceCompared,false)
 assert.equal(data.basis,'day-periods')
 assert.equal(data.alternatives.length,3)
 assert.deepEqual(await s.db.get('trips',s.trip.id),before)
})
test('explicit eating habit overrides default placement; hotel has start, rest and end uses',async()=>{
 const s=await setup(),base={id:s.trip.id,day:1}
 const food={name:'自选餐厅',kind:'restaurant',place},hotel={name:'自选酒店',kind:'hotel',place}
 for(const [mealPlacement,index] of [['before-visits',0],['after-visits',2],['between-visits',1]]){
  const res=await s.call('trip.suggestPlacement',{...base,candidate:food,habits:{mealPlacement}})
  assert.equal(res.data.recommended.index,index)
  assert.equal(res.data.basis,'user-habit')
 }
 for(const [hotelUse,type] of [['origin','origin'],['destination','destination'],['rest','insert']]){
  const res=await s.call('trip.suggestPlacement',{...base,candidate:hotel,habits:{hotelUse}})
  assert.equal(res.data.recommended.type,type)
  assert.equal(res.data.canCopyToNextDay,type==='destination')
 }
 const last=await s.call('trip.suggestPlacement',{...base,day:2,candidate:hotel})
 assert.equal(last.data.canCopyToNextDay,false)
})
test('suggestions require confirmed coordinates, reject wrong types, and enforce ownership',async()=>{
 const s=await setup(),base={id:s.trip.id,day:1,candidate:{name:'自选餐厅',kind:'restaurant',place}}
 assert.equal((await s.call('trip.suggestPlacement',base,'other')).error.code,'NOT_FOUND')
 for(const bad of [{...base,day:3},{...base,habits:{mealPlacement:'invent'}},
  {...base,candidate:{...base.candidate,place:{address:'仅文字'}}},
  {...base,candidate:{...base.candidate,kind:'spot'}}]){
  assert.equal((await s.call('trip.suggestPlacement',bad)).error?.code,'INVALID_INPUT')
 }
})
test('a full itinerary cannot turn a requested hotel start into a different suggested position',()=>{
 const {suggest}=require('../../cloudfunctions/api/shared/placement-suggestions')
 const trip={_id:'synthetic',version:1,days:[{items:Array.from({length:99},()=>({name:'合成点'})),routeEndpoints:{destination:{name:'旧终点'}}}]}
 const result=suggest(trip,1,'hotel',{hotelUse:'origin'})
 assert.equal(result.status,'unavailable')
 assert.equal(result.recommended,null)
 assert.equal(result.reason,'TRIP_LOCATION_LIMIT')
 assert.deepEqual(result.alternatives,[{type:'destination',label:'当天终点'}])
})
test('suggestions use the unsaved route and echo its revision without persisting it',async()=>{
 const s=await setup(),before=structuredClone(await s.db.get('trips',s.trip.id))
 const route={name:s.trip.name,city:s.trip.city,startDate:s.trip.startDate,routeSchema:2,
  days:[{items:[{name:'甲',period:'上午'},{name:'乙',period:'下午'},{name:'丙',period:'晚上'}]},{items:[]}]}
 const request={id:s.trip.id,day:1,candidate:{name:'自选餐厅',kind:'restaurant',place},
  habits:{mealPlacement:'after-visits'},route,expectedVersion:s.trip.version,draftRevision:7}
 const result=await s.call('trip.suggestPlacement',request)
 assert.equal(result.ok,true,JSON.stringify(result))
 assert.deepEqual(result.data.recommended,{type:'insert',index:3})
 assert.equal(result.data.basedOn,'draft')
 assert.equal(result.data.draftRevision,7)
 assert.match(result.data.draftHash,/^[a-f0-9]{64}$/)
 const originalHash=result.data.draftHash
 route.days[0].items.reverse();request.draftRevision=8
 const revised=await s.call('trip.suggestPlacement',request)
 assert.equal(revised.data.draftRevision,8)
 assert.notEqual(revised.data.draftHash,originalHash)
 assert.deepEqual(await s.db.get('trips',s.trip.id),before)
})
test('draft suggestions validate ownership, base version and every draft field',async()=>{
 const s=await setup()
 const route={name:s.trip.name,city:s.trip.city,startDate:s.trip.startDate,routeSchema:2,days:[{items:[]}]}
 const valid={id:s.trip.id,day:1,candidate:{name:'自选酒店',kind:'hotel',place},route,expectedVersion:1,draftRevision:0}
 assert.equal((await s.call('trip.suggestPlacement',valid,'other')).error.code,'NOT_FOUND')
 for(const patch of [{expectedVersion:undefined},{draftRevision:undefined},{draftRevision:-1},
  {route:{...route,ownerId:'forged'}},{day:2},
  {route:{...route,days:[{items:[],localFoodIds:['changdi']}]}},
  {route:{...route,days:[{items:[{name:'自选酒店',kind:'hotel',place:{...place,location:{...place.location,coordinateSystem:'BD-09'}}}]}]}}]){
  assert.equal((await s.call('trip.suggestPlacement',{...valid,...patch})).error?.code,'INVALID_INPUT',JSON.stringify(patch))
 }
 assert.equal((await s.call('trip.suggestPlacement',{...valid,expectedVersion:2})).error?.code,'CONFLICT')
})
test('draft suggestions validate food references against the active database knowledge release',async()=>{
 const db=memory(),snapshot=require('../../cloudfunctions/api/knowledge.json')
 const source={label:'合成来源',url:'https://example.test/food',verifiedOn:'2026-12-01'}
 const extra={...structuredClone(snapshot.pois.find(p=>p.cat==='food')),id:'synthetic-food',name:'合成主题',summary:'合成资料',
  sources:[{label:source.label,url:source.url,status:'verified'}],fieldSources:{summary:source}}
 await require('../../cloudfunctions/api/shared/knowledge-store').publish(db,{spots:snapshot.spots,pois:[...snapshot.pois,extra],rules:require('../../cloudfunctions/api/shared/plan-rules').list()},null,'synthetic-admin',1)
 const api=createApi({db,appId:'test',knowledgeSource:'database'});let seq=0
 const call=(action,data)=>api({action,data,requestId:'draft-active-'+(++seq)},{APPID:'test',OPENID:'owner'})
 const route={name:'合成行程',city:'江门',startDate:'2026-12-02',routeSchema:2,days:[{items:[]}]}
 const trip=(await call('trip.create',route)).data
 assert.ok(trip)
 route.days[0].localFoodIds=['synthetic-food']
 const result=await call('trip.suggestPlacement',{id:trip.id,day:1,route,expectedVersion:trip.version,draftRevision:1,
  candidate:{name:'合成餐厅',kind:'restaurant',place}})
 assert.equal(result.ok,true,JSON.stringify(result))
 assert.equal(result.data.basedOn,'draft')
 assert.equal((await call('trip.get',{id:trip.id})).data.days[0].localFoodIds,undefined)
})
