const {test}=require('node:test')
const assert=require('node:assert/strict')
const {routePreview}=require('../../miniprogram/utils/route-preview')
const c={lat:22.6,lng:113.1,coordinateSystem:'GCJ-02'}
const make=()=>[
 {id:'origin',label:'起点',candidate:{name:'车站',location:c}},
 {id:'stop-0',label:'甲',period:'上午',movable:true,candidate:{name:'甲门',location:c}},
 {id:'stop-1',label:'乙',period:'上午',movable:true,candidate:{name:'乙门',location:c}}
]
test('preview sends a return trip with confirmed POIs and only explicitly movable stops',()=>{
 const points=make()
 points[2].movable=false
 assert.deepEqual(routePreview.input(points,'optimize','return'),{
  mode:'optimize',origin:{id:'origin',location:c,locationSource:'confirmed-poi'},
  stops:[
   {id:'stop-0',location:c,locationSource:'confirmed-poi',period:'上午',movable:true},
   {id:'stop-1',location:c,locationSource:'confirmed-poi',period:'上午',movable:false}
  ],end:{type:'return'}
 })
 points[0].candidate=null
 assert.throws(()=>routePreview.input(points,'fixed','return'),/起点/)
})
test('recommendation changes just the chosen day and keeps item data',()=>{
 const a={name:'甲',period:'上午',poiId:'p-a',note:'入口'},b={name:'乙',period:'上午',durationMinutes:45}
 const other={items:[{name:'别的一天'}]}
 const draft={days:[other,{items:[a,b]}]}
 const out=routePreview.reorder(draft,1,make(),['stop-1','stop-0'])
 assert.deepEqual(out.days,[other,{items:[b,a]}])
 assert.deepEqual(draft.days[1].items,[a,b])
 assert.throws(()=>routePreview.reorder(draft,1,make(),['stop-0','stop-0']))
})
test('display keeps drive estimates separate from matrix comparisons',()=>{
 const res=routePreview.result({
  mode:'optimize',status:'estimated',originalOrder:['stop-0','stop-1'],
  recommendedOrder:['stop-1','stop-0'],changed:true,distanceMeters:11554,durationSeconds:1620,
  selection:{originalDurationSeconds:1567,recommendedDurationSeconds:1496},
  legs:[{fromId:'origin',toId:'stop-1',distanceMeters:2000,durationSeconds:300,polyline:[22.6,113.1,100,200]}]
 },make())
 assert.equal(res.minutes,27)
 assert.equal(res.orderLabel,'乙 → 甲')
 assert.equal(res.originalLabel,'甲 → 乙')
 assert.equal(res.legs[0].label,'车站 → 乙门')
 assert.deepEqual(res.lines[0].points,[{latitude:22.6,longitude:113.1},{latitude:22.6001,longitude:113.1002}])
 assert.equal(res.selection,undefined)
})

test('owner must confirm before a recommendation enters the edit draft',()=>{
 const fs=require('node:fs'),vm=require('node:vm')
 const filename=require.resolve('../../miniprogram/pages/cloud-trip/route-preview')
 let modal
 const module={exports:{}}
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{
  module,require(name){
   if(name==='../../services/request')return {}
   if(name==='../../services/trips')return {routeOf:trip=>structuredClone(trip)}
   return {routePreview}
  },wx:{showModal(options){modal=options},showToast(){}}
 })
 const p={
  ...module.exports,previewRead:1,
  data:{trip:{version:4,days:[{items:[{name:'甲',note:'保留'},{name:'乙',durationMinutes:30}]}]},
   routePreview:{dayIndex:0,version:4,rows:make(),result:{mode:'optimize',changed:true,orderLabel:'乙 → 甲',recommendedOrder:['stop-1','stop-0']}}},
  canReadHistory:()=>true,
  edit(){this.data.editing=true;this.closeRoutePreview()},
  setData(value){Object.assign(this.data,value)}
 }
 p.applyRoutePreview()
 assert.equal(p.data.editing,undefined)
 modal.success({confirm:false})
 assert.equal(p.data.form,undefined)
 p.applyRoutePreview()
 modal.success({confirm:true})
 assert.deepEqual(p.data.form.days[0].items,[{name:'乙',durationMinutes:30},{name:'甲',note:'保留'}])
 assert.deepEqual(p.data.trip.days[0].items.map(x=>x.name),['甲','乙'])
 assert.equal(p.data.routePreview,null)
})

test('segment navigation opens the confirmed destination, including a return to the origin',()=>{
 const fs=require('node:fs'),vm=require('node:vm')
 const filename=require.resolve('../../miniprogram/pages/cloud-trip/route-preview')
 const module={exports:{}},locations=[]
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{
  module,require:()=>({}),wx:{openLocation:options=>locations.push(options),showToast(){}}
 })
 const rows=make()
 rows[0].candidate={name:'江门东站',address:'站前路',location:c}
 rows[1].candidate={name:'停车场',address:'停车入口',location:{...c,lat:22.61}}
 const p={...module.exports,data:{routePreview:{busy:false,rows,result:{legs:[{toId:'stop-0'},{toId:'origin'}]}}}}
 const tap=index=>p.navigatePreviewLeg({currentTarget:{dataset:{index}}})
 tap(0);tap(1);tap(2)
 assert.equal(locations.length,2)
 assert.equal(locations[0].name,'停车场')
 assert.equal(locations[0].latitude,22.61)
 assert.equal(locations[0].address,'停车入口')
 assert.equal(locations[1].name,'江门东站')
 assert.equal(locations[1].longitude,113.1)
})


test('origin and destination search nationwide while sightseeing stops retain local search',async()=>{
 const fs=require('node:fs'),vm=require('node:vm')
 const module={exports:{}},queries=[]
 const outside={name:'合成外地车站',address:'合成北京市地址',location:{lat:39.9,lng:116.4,coordinateSystem:'GCJ-02'}}
 vm.runInNewContext(fs.readFileSync(require.resolve('../../miniprogram/pages/cloud-trip/route-preview'),'utf8'),{
  module,require(name){
   if(name==='../../services/request')return {call:async(action,data)=>{
    queries.push(data)
    return {items:data.district==='全国'?[outside]:[{name:'本地景点',location:c}]}
   }}
   return {}
  },wx:{}
 })
 const p={...module.exports,previewRead:1,canReadHistory:()=>true,
  data:{routePreview:{busy:false,rows:[{id:'origin',label:'起点',keyword:'外地车站'},
   {id:'destination',label:'终点',keyword:'外地车站'},{id:'stop-0',label:'景点',keyword:'本地景点'}]}},
  setData(patch){for(const [key,value] of Object.entries(patch)){
   const parts=key.replace(/\[(\d+)\]/g,'.$1').split('.');let target=this.data
   for(const part of parts.slice(0,-1))target=target[part]
   target[parts.at(-1)]=value
  }}
 }
 for(let index=0;index<3;index++){
  await p.previewSearch({currentTarget:{dataset:{index}}})
  assert.equal(queries[index].district,index<2?'全国':'江门市')
  assert.equal(p.data.routePreview.candidates[0].name,index<2?'合成外地车站':'本地景点')
  p.choosePreviewPoint({currentTarget:{dataset:{index:0}}})
 }
 assert.equal(p.data.routePreview.rows[0].candidate.location.lat,39.9)
 assert.equal(p.data.routePreview.rows[1].candidate.location.lat,39.9)
})


test('a failed origin search displays its quota error beside that row, preserves input and permits retry',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),module={exports:{}}
 let complete
 vm.runInNewContext(fs.readFileSync(require.resolve('../../miniprogram/pages/cloud-trip/route-preview'),'utf8'),{
  module,require(name){return name==='../../services/request'?{call:()=>new Promise(resolve=>{complete=resolve})}:{}},wx:{}
 })
 const p={...module.exports,previewRead:1,canReadHistory:()=>true,
  data:{routePreview:{busy:false,rows:[{id:'origin',label:'起点',keyword:'合成车站'}]}},
  setData(patch){for(const [key,value] of Object.entries(patch)){
   const parts=key.replace(/\[(\d+)\]/g,'.$1').split('.');let target=this.data
   for(const part of parts.slice(0,-1))target=target[part]
   target[parts.at(-1)]=value
  }}
 }
 const tap={currentTarget:{dataset:{index:0}}}
 let search=p.previewSearch(tap)
 assert.equal(p.data.routePreview.busy,true)
 assert.equal(p.data.routePreview.searchIndex,0)
 complete({status:'unverified',reason:'MAP_RATE_LIMITED'});await search
 assert.equal(p.data.routePreview.busy,false)
 assert.match(p.data.routePreview.searchError,/额度/)
 assert.equal(p.data.routePreview.rows[0].keyword,'合成车站')
 search=p.previewSearch(tap)
 assert.equal(p.data.routePreview.searchError,'')
 complete({status:'candidate',items:[{id:'test-station',name:'合成车站',location:c}]});await search
 assert.equal(p.data.routePreview.busy,false)
 assert.equal(p.data.routePreview.candidates[0].name,'合成车站')
})

test('a saved driving route reopens without a map call until the trip version changes',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),module={exports:{}}
 const storage=new Map()
 const cache={exports:{}}
 const wx={
  setStorageSync:(key,value)=>storage.set(key,structuredClone(value)),
  getStorageSync:key=>storage.get(key)
 }
 vm.runInNewContext(fs.readFileSync(require.resolve('../../miniprogram/utils/saved-driving-route'),'utf8'),{module:cache,wx})
 vm.runInNewContext(fs.readFileSync(require.resolve('../../miniprogram/pages/cloud-trip/route-preview'),'utf8'),{
  module,require:path=>path.endsWith('/saved-driving-route')?cache.exports:{},wx
 })
 const trip={id:'trip-1',role:'owner',version:4,days:[{items:[{name:'甲',period:'上午'},{name:'乙',period:'上午'}]}]}
 const p={...module.exports,sessionKey:'user:0',previewRead:1,canReadHistory:()=>true,closeHistory(){},
  data:{trip,routePreview:{dayIndex:0,version:4,rows:make(),endIndex:1,mode:'fixed',result:{minutes:27}}},
  setData(patch){for(const [key,value] of Object.entries(patch)){
   if(key.startsWith('routePreview.'))this.data.routePreview[key.slice(13)]=value
   else this.data[key]=value
  }}
 }
 const open={currentTarget:{dataset:{day:0}}}
 p.saveRoutePreview()
 assert.equal(p.data.routePreview,null)
 assert.equal(p.data.savedRouteDays[0],true)
 const {tripInput}=require('../../miniprogram/playback/film')
 trip.planning={origin:'江门站'}
 const origin=()=>tripInput(trip,cache.exports.readSavedRoute(p.sessionKey,trip,0)).nodes[0]
 assert.equal(origin().name,'车站')
 assert.deepEqual(origin().location,c)
 assert.ok(storage.has('jm_route_preview:user:0:trip-1:0'))
 p.openRoutePreview(open)
 assert.equal(p.data.routePreview.result.minutes,27)
 assert.equal(p.data.routePreview.rows[0].candidate.name,'车站')
 assert.equal(p.data.routePreview.saved,true)
 p.sessionKey='another-user:0'
 p.openRoutePreview(open)
 assert.equal(p.data.routePreview.result,undefined)
 p.sessionKey='user:0'
 trip.version++
 assert.equal(origin().name,'江门站')
 assert.equal(p.savedRouteDays(trip,false)[0],false)
 p.openRoutePreview(open)
 assert.equal(p.data.routePreview.result,undefined)
 assert.equal(p.data.routePreview.endIndex,1)
})
