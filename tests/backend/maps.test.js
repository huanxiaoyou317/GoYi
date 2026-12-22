const {test}=require('node:test')
const assert=require('node:assert/strict')
const crypto=require('node:crypto')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const point={lat:22.5,lng:113,coordinateSystem:'GCJ-02'}
const route={from:point,to:{...point,lat:22.6},waypoints:[],preference:'least-time'}
const adapter=()=>require('../../cloudfunctions/api/shared/tencent-maps')
const response=data=>({ok:true,text:async()=>JSON.stringify(data)})

test('map diagnostics expose only failure stage and numeric status, never provider text or credentials',async()=>{
 const events=[]
 const maps=adapter().createTencentMaps({key:'private-key',secret:'private-secret',diagnostic:e=>events.push(e),
  fetchImpl:async()=>response({status:111,message:'private-key private-secret private-location'})})
 await assert.rejects(maps('route.drive',route),e=>e.safeCode==='MAP_UNAVAILABLE')
 assert.deepEqual(events,[{stage:'provider',providerStatus:111}])
 const network=adapter().createTencentMaps({key:'private-key',secret:'private-secret',diagnostic:e=>events.push(e),
  fetchImpl:async()=>{throw new Error('private-key private-secret')}})
 await assert.rejects(network('route.drive',route))
 assert.deepEqual(events[1],{stage:'network'})
 assert.equal(JSON.stringify(events).includes('private'),false)
})
test('Tencent GET signing sorts raw parameters before URL encoding and fixes the provider host',async()=>{
 let requested,options
 const maps=adapter().createTencentMaps({key:'synthetic-key',secret:'synthetic-secret',fetchImpl:async(url,opts)=>{
  requested=new URL(url);options=opts;return response({status:0,data:[]})
 }})
 await maps('place.search',{keyword:'咖啡&茶',district:'新会区',limit:2})
 assert.equal(requested.origin,'https://apis.map.qq.com')
 assert.equal(requested.pathname,'/ws/place/v1/search')
 assert.equal(requested.searchParams.get('keyword'),'咖啡&茶')
 assert.equal(requested.searchParams.get('boundary'),'region(440705,2)')
 const raw='/ws/place/v1/search?boundary=region(440705,2)&key=synthetic-key&keyword=咖啡&茶&page_index=1&page_size=2synthetic-secret'
 assert.equal(requested.searchParams.get('sig'),crypto.createHash('md5').update(raw).digest('hex'))
 assert.equal(options.headers['x-legacy-url-decode'],'no')
})
test('map routes preserve minutes and convert yuan to cents without treating missing toll as zero',async()=>{
 let toll
 const maps=adapter().createTencentMaps({key:'test',secret:'test',fetchImpl:async()=>response({status:0,result:{routes:[{distance:15000,duration:30.5,...(toll===undefined?{}:{toll}),taxi_fare:{fare:20.25}}]}})})
 let result=await maps('route.drive',route)
 assert.equal(result.distanceMeters,15000);assert.equal(result.durationMinutes,30.5)
 assert.equal(result.tollCents,null);assert.equal(result.taxiFareCents,2025)
 toll=0;assert.equal((await maps('route.drive',route)).tollCents,0)
 toll=12.34;assert.equal((await maps('route.drive',route)).tollCents,1234)
})
test('geocoding quality stays a candidate and reverse geocoding uses input coordinates, not district centre',async()=>{
 let reverse=false
 const maps=adapter().createTencentMaps({key:'test',secret:'test',fetchImpl:async()=>response({status:0,result:reverse?
  {address:'合成位置',ad_info:{location:{lat:23,lng:114}}}:
  {location:{lat:22.5,lng:113},reliability:8,level:9,address_components:{city:'江门市'}}})})
 const forward=await maps('geo.resolve',{address:'江门合成地址'})
 assert.equal(forward.location.coordinateSystem,'GCJ-02');assert.equal(forward.entranceVerified,false)
 assert.equal(forward.reliability,8)
 reverse=true
 assert.deepEqual((await maps('geo.resolve',{location:point})).location,point)
})
test('provider failures, oversized/malformed bodies and non-cooperative timeouts return safe errors only',async()=>{
 for(const fetchImpl of [async()=>{throw new Error('private-key-and-location')},async()=>response({status:120,message:'private'}),
  async()=>response({status:0,result:{routes:[{distance:'15000',duration:30}]}}),async()=>({ok:true,text:async()=>'x'.repeat(300000)})]){
  const maps=adapter().createTencentMaps({key:'test',secret:'test',fetchImpl})
  await assert.rejects(maps('route.drive',route),e=>e.safeCode==='MAP_UNAVAILABLE'&&!e.message.includes('private'))
 }
 const hanging=adapter().createTencentMaps({key:'test',secret:'test',timeoutMs:5,fetchImpl:()=>new Promise(()=>{})})
 await assert.rejects(hanging('route.drive',route),e=>e.safeCode==='MAP_TIMEOUT')
 assert.equal(adapter().configuredMaps({}),null)
 assert.equal(adapter().configuredMaps({TENCENT_MAP_KEY:'test',TENCENT_MAP_SECRET_KEY:'test'}),null)
})
function setup(maps){
 const db=memory();let time=1000,seq=0,calls=0
 const api=createApi({db,appId:'app',now:()=>time,maps:maps&& (async(action,data)=>{calls++;return maps(action,data)}),
 fuelConfig:{litresPer100Km:8,priceCentsPerLitre:800,source:{label:'合成油耗油价',url:'https://example.test/fuel',verifiedOn:'2026-11-29'}}})
 return {db,call:(action,data={},context={APPID:'app',OPENID:'reader'},extra={})=>api({action,data,requestId:'map-query-'+(++seq),...extra},context),calls:()=>calls,advance:ms=>{time+=ms}}
}
const drive=()=>({distanceMeters:15000,durationMinutes:30,tollCents:1200,taxiFareCents:null})
test('public map APIs reject forged identity, invalid coordinates, arbitrary filters and client route fees',async()=>{
 const s=setup(async()=>drive())
 assert.equal((await s.call('route.drive',route,{})).error.code,'UNAUTHENTICATED')
 for(const [action,data] of [['route.drive',{...route,url:'https://evil.test'}],['route.drive',{...route,from:{lat:22,lng:113}}],
  ['route.drive',{...route,waypoints:Array(6).fill(point)}],['place.search',{keyword:'x',district:'北京'}],
  ['place.search',{keyword:'中'.repeat(33)}],['place.search',{keyword:'x',category:'arbitrary=filter'}],
  ['geo.resolve',{address:'江门',location:point}],['cost.estimate',{route:{distanceMeters:100,tollCents:0},passengers:2}]]){
  assert.equal((await s.call(action,data)).error.code,'INVALID_INPUT',JSON.stringify(data))
 }
 assert.equal(s.calls(),0)
})
test('map results carry explicit provenance and unavailability never becomes invented zero fees',async()=>{
 const disabled=setup(null)
 assert.equal((await disabled.call('route.drive',route)).data.status,'unverified')
 assert.equal((await disabled.call('route.drive',route)).data.reason,'MAP_NOT_CONFIGURED')
 const s=setup(async()=>drive()),result=await s.call('route.drive',route)
 assert.equal(result.ok,true);assert.equal(result.data.status,'estimated')
 assert.equal(result.data.source.provider,'腾讯位置服务')
 assert.equal(result.data.expiresAt-result.data.queriedAt,300000)
 const failed=setup(async()=>{throw Object.assign(new Error('private'),{safeCode:'MAP_TIMEOUT'})})
 assert.equal((await failed.call('route.drive',route)).data.reason,'MAP_TIMEOUT')
})
test('cost estimates use a server route, known ticket amounts and explicit unknown totals',async()=>{
 const s=setup(async()=>drive())
 const result=await s.call('cost.estimate',{route,passengers:2,poiIds:[]})
 assert.equal(result.ok,true)
 assert.equal(result.data.fuelCents,960);assert.equal(result.data.tollCents,1200)
 assert.equal(result.data.knownSubtotalCents,2160);assert.equal(result.data.perPersonKnownCents,1080)
 assert.equal(result.data.parkingCents,null);assert.equal(result.data.totalCents,null)
 assert.equal(s.calls(),1)
})
test('rate limits persist per account and account epochs still gate map access',async()=>{
 const s=setup(async()=>drive())
 for(let i=0;i<10;i++)assert.equal((await s.call('route.drive',route)).data.status,'estimated')
 assert.equal((await s.call('route.drive',route)).data.reason,'MAP_RATE_LIMITED')
 assert.equal(s.calls(),10)
 s.advance(60000);assert.equal((await s.call('route.drive',route)).data.status,'estimated')
 const hash=require('../../cloudfunctions/api/shared/hash')
 s.db.put('users',hash('app\0reader'),{epoch:1})
 assert.equal((await s.call('route.drive',route)).error.code,'DATA_CLEARED')
})
test('clearing an account cannot reset its map quota and no location is retained in quota records',async()=>{
 const s=setup(async()=>drive())
 for(let i=0;i<10;i++)await s.call('route.drive',route)
 let clear=await s.call('user.clear')
 for(let i=0;i<20&&clear.data.pending;i++)clear=await s.call('user.clear')
 assert.equal(clear.data.pending,false)
 const result=await s.call('route.drive',route,{APPID:'app',OPENID:'reader'},{epoch:clear.data.epoch})
 assert.equal(result.data.reason,'MAP_RATE_LIMITED')
 const user=await s.db.get('users',require('../../cloudfunctions/api/shared/hash')('app\0reader'))
 assert.equal(JSON.stringify(user).includes('22.5'),false)
 assert.equal(JSON.stringify(user).includes('waypoints'),false)
})
test('costs keep missing fuel, toll and ticket facts unknown and reject invented ticket IDs',async()=>{
 const api=createApi({db:memory(),appId:'app',maps:async()=>({...drive(),tollCents:null})})
 const call=data=>api({action:'cost.estimate',requestId:'unknown-costs',data},{APPID:'app',OPENID:'reader'})
 const result=await call({route,passengers:2,poiIds:['changdi']})
 assert.equal(result.data.tollCents,null);assert.equal(result.data.fuelCents,null)
 assert.equal(result.data.ticketCents,null);assert.equal(result.data.totalCents,null)
 assert.deepEqual(result.data.missingTicketIds,['changdi'])
 assert.equal((await call({route,passengers:2,poiIds:['invented']})).error.code,'INVALID_INPUT')
})
test('map search and geocoding integrate through the real HTTP adapter with no provider body leakage',async()=>{
 const maps=adapter().createTencentMaps({key:'synthetic',secret:'synthetic',fetchImpl:async url=>new URL(url).pathname.includes('/search')?
  response({status:0,data:[{id:'candidate-1',title:'合成停车场',address:'江门合成地址',location:{lat:22.5,lng:113},category:'停车场',privateField:'do not return'}]}):
  response({status:0,result:{location:{lat:22.5,lng:113},reliability:6,level:4}})})
 const s=setup(maps)
 const search=await s.call('place.search',{keyword:'停车场',category:'parking'})
 assert.equal(search.data.status,'candidate');assert.equal(search.data.items[0].entranceVerified,false)
 assert.equal(JSON.stringify(search).includes('privateField'),false)
 assert.equal(JSON.stringify(search).includes('synthetic'),false)
 assert.equal((await s.call('geo.resolve',{address:'江门合成区域'})).data.level,4)
})
test('unavailable cost estimates do not label absent evidence as an estimated zero budget',async()=>{
 const api=createApi({db:memory(),appId:'app'})
 const result=await api({action:'cost.estimate',requestId:'no-map-budget',data:{route,passengers:2}},{APPID:'app',OPENID:'reader'})
 assert.equal(result.data.status,'unverified')
 assert.equal(result.data.reason,'MAP_NOT_CONFIGURED')
 assert.equal(result.data.knownSubtotalCents,null)
 assert.equal(result.data.perPersonKnownCents,null)
})
test('a first map call preserves the default profile returned by user.me',async()=>{
 const s=setup(async()=>drive())
 await s.call('route.drive',route)
 const me=await s.call('user.me')
 assert.equal(me.data.displayName,'旅行者')
 const row=await s.db.get('users',require('../../cloudfunctions/api/shared/hash')('app\0reader'))
 assert.equal(row.createdAt,1000)
})


test('nationwide endpoint search returns concrete out-of-province candidates through the HTTP adapter',async()=>{
 let requested
 const location={lat:39.9,lng:116.4,coordinateSystem:'GCJ-02'}
 const maps=adapter().createTencentMaps({key:'synthetic',secret:'synthetic',fetchImpl:async url=>{
  requested=new URL(url)
  return response({status:0,data:[{type:4,title:'合成行政区'},{type:3,title:'合成公交线路'},
   {type:0,id:'outside-poi',title:'合成外地车站',address:'合成北京市地址',location}]})
 }})
 const result=await setup(maps).call('place.search',{keyword:'合成外地车站',district:'全国',limit:6})
 assert.equal(result.ok,true,JSON.stringify(result))
 assert.equal(result.data.status,'candidate',JSON.stringify(result))
 assert.equal(requested.pathname,'/ws/place/v1/suggestion')
 assert.equal(requested.searchParams.has('region'),false)
 assert.equal(requested.searchParams.has('boundary'),false)
 assert.equal(requested.searchParams.get('keyword'),'合成外地车站')
 assert.equal(result.data.items.length,1)
 assert.deepEqual(result.data.items[0].location,location)
 assert.equal(result.data.items[0].entranceVerified,false)
})


test('place search reports provider quota and authorization failures safely instead of generic unavailability',async()=>{
 for(const [status,reason] of [[120,'MAP_RATE_LIMITED'],[121,'MAP_RATE_LIMITED'],[113,'MAP_NOT_AUTHORIZED']]){
  const maps=adapter().createTencentMaps({key:'synthetic',secret:'synthetic',fetchImpl:async()=>response({status,message:'private-provider-text'})})
  const result=await setup(maps).call('place.search',{keyword:'合成起点',district:'全国'})
  assert.equal(result.data.status,'unverified')
  assert.equal(result.data.reason,reason)
  assert.equal(JSON.stringify(result).includes('private-provider-text'),false)
 }
})
