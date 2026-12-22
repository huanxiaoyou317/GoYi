const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {createTencentMaps}=require('../../cloudfunctions/api/shared/tencent-maps')
const hash=require('../../cloudfunctions/api/shared/hash')
const {memory}=require('./memory')

const point=(id,i)=>({id,location:{lat:22.5+i/100,lng:113,coordinateSystem:'GCJ-02'},locationSource:'confirmed-coordinate'})
const origin=point('origin',0)
const a={...point('a',1),period:'上午',movable:true}
const b={...point('b',2),period:'上午',movable:true,locationSource:'confirmed-poi'}
const c={...point('c',3),period:'下午',movable:true}
const base={origin,stops:[a,b,c],end:{type:'return'}}
const user={APPID:'app',OPENID:'reader'}
const userId=hash('app\0reader')
const path='/ws/direction/v1/driving/'
const matrixPath='/ws/distance/v1/matrix'

test('restaurant and hotel occurrences stay locked even if a caller requests movable',async()=>{
 const s=setup()
 const result=await s.call({...base,mode:'optimize',stops:[{...a,kind:'restaurant',period:'中午'},{...b,kind:'hotel'},c]})
 assert.equal(result.ok,true,JSON.stringify(result))
 assert.equal(result.data.stops[0].kind,'restaurant')
 assert.equal(result.data.stops[0].movable,false)
 assert.equal(result.data.stops[1].movable,false)
 assert.deepEqual(result.data.recommendedOrder,['a','b','c'])
 assert.equal(s.requests.some(r=>r.pathname===matrixPath),false)
})

test('repeated visits to the same hotel keep occurrence IDs and skip zero-distance provider requests',async()=>{
 const s=setup()
 const result=await s.call({origin,stops:[{...origin,id:'luggage',kind:'hotel'}],end:{type:'return'}})
 assert.equal(result.data?.status,'estimated',JSON.stringify(result))
 assert.deepEqual(result.data.recommendedOrder,['luggage'])
 assert.equal(result.data.legs.length,2)
 assert.equal(result.data.distanceMeters,0)
 assert.equal(s.requests.length,0)
})
test('zero-distance legs do not require remaining external-query quota',async()=>{
 const s=setup()
 s.db.put('users',userId,{mapQuota:{minute:0,minutes:10,day:0,daily:100}})
 const result=await s.call({origin,stops:[{...origin,id:'luggage',kind:'hotel'}],end:{type:'return'}})
 assert.equal(result.data?.status,'estimated',JSON.stringify(result))
 assert.equal(s.requests.length,0)
})

function setup({rows, failAt, geometry=[22.5,113,100,200],providerStatus=190,knowledgeSource='snapshot'}={}){
 const db=memory(),requests=[]
 const maps=createTencentMaps({key:'test-key',secret:'test-secret',fetchImpl:async raw=>{
   const {pathname,searchParams}=new URL(raw)
   const from=searchParams.get('from'),to=searchParams.get('to')
   requests.push({pathname,from,to})
   const data=pathname===matrixPath
     ? {status:0,result:{rows:rows.map(elements=>({elements:elements.map(duration=>
         duration===null?{status:4,distance:1,duration:1}:{distance:1500,duration})}))}}
     : requests.length===failAt?{status:providerStatus}:{status:0,result:{routes:[
         {distance:1500,duration:2.5,polyline:geometry,privateField:'raw-provider-data'}
       ]}}
   return {ok:true,text:async()=>JSON.stringify(data)}
 }})
 const api=createApi({db,appId:'app',now:()=>1000,maps,knowledgeSource})
 const call=(data,context=user,epoch=0)=>api({action:'route.plan',data,requestId:'route-plan-test',epoch},context)
 return {call,requests,db}
}

test('route.plan defaults to fixed, preserves stops, and totals actual driving legs',async()=>{
 const s=setup()
 const result=await s.call(base)
 assert.equal(result.ok,true)
 const p=result.data
 assert.equal(p.mode,'fixed')
 assert.equal(p.status,'estimated')
 assert.deepEqual(p.originalOrder,['a','b','c'])
 assert.deepEqual(p.recommendedOrder,p.originalOrder)
 assert.deepEqual(p.stops.map(stop=>stop.period),['上午','上午','下午'])
 assert.equal(p.stops[1].locationSource,'confirmed-poi')
 assert.equal(p.stops[1].entranceVerified,false)
 assert.equal(p.changed,false)
 assert.equal(p.durationSeconds,600)
 assert.equal(p.distanceMeters,6000)
 assert.deepEqual(p.legs.map(({fromId,toId,durationSeconds})=>[fromId,toId,durationSeconds]),
  [['origin','a',150],['a','b',150],['b','c',150],['c','origin',150]])
 assert.deepEqual(p.legs[0].polyline,[22.5,113,100,200])
 assert.equal(JSON.stringify(p).includes('raw-provider-data'),false)
 assert.equal(p.source.provider,'腾讯位置服务')
 assert.equal(p.expiresAt-p.queriedAt,300000)
 assert.deepEqual(s.requests.map(request=>request.pathname),Array(4).fill(path))
 const row=await s.db.get('users',userId)
 assert.deepEqual(Object.keys(row).sort(),['_id','createdAt','displayName','mapQuota'])
 assert.equal(row.mapQuota.minutes,4)
})

const directional=[
 [0,20,2,1],
 [1,0,15,3],
 [1,2,0,40],
 [4,1,1,0]
]

test('recommendation uses directed seconds and preserves time blocks',async()=>{
 const s=setup({rows:directional})
 const p=(await s.call({...base,mode:'optimize'})).data
 assert.equal(p.status,'estimated')
 assert.deepEqual(p.recommendedOrder,['b','a','c'])
 assert.equal(p.changed,true)
 assert.deepEqual(p.selection,{originalDurationSeconds:79,recommendedDurationSeconds:11})
 assert.equal(p.durationSeconds,600)
 assert.equal(s.requests[0].pathname,matrixPath)
 assert.equal(s.requests[0].from,'22.5,113;22.51,113;22.52,113;22.53,113')
 assert.deepEqual(s.requests.slice(1).map(request=>[request.from,request.to]),
  [['22.5,113','22.52,113'],['22.52,113','22.51,113'],['22.51,113','22.53,113'],['22.53,113','22.5,113']])
 assert.equal((await s.db.get('users',userId)).mapQuota.minutes,5)
})

test('same-cost recommendations preserve the original order',async()=>{
 const s=setup({rows:Array.from({length:4},(_,i)=>Array.from({length:4},(_,j)=>i===j?0:10))})
 const p=(await s.call({...base,mode:'optimize'})).data
 assert.deepEqual(p.recommendedOrder,['a','b','c'])
 assert.equal(p.changed,false)
})

test('precedence and fixed stops constrain the recommendation',async()=>{
 const first=setup({rows:directional})
 const withPrecedence=await first.call({...base,mode:'optimize',precedence:[['a','b']]})
 assert.deepEqual(withPrecedence.data.recommendedOrder,['a','b','c'])
 assert.equal(first.requests.length,4)
 const second=setup({rows:directional})
 const withAnchor=await second.call({...base,mode:'optimize',stops:[a,{...b,movable:false},c]})
 assert.deepEqual(withAnchor.data.recommendedOrder,['a','b','c'])
 assert.equal(second.requests.length,4)
})

test('an unreachable matrix edge cannot win and an unreachable tour is explicit',async()=>{
 const rows=directional.map(row=>[...row])
 rows[0][2]=null
 const s=setup({rows})
 assert.deepEqual((await s.call({...base,mode:'optimize'})).data.recommendedOrder,['a','b','c'])
 rows[0][1]=null
 const noRoute=setup({rows})
 const result=await noRoute.call({...base,mode:'optimize'})
 assert.equal(result.data.status,'unverified')
 assert.equal(result.data.reason,'ROUTE_UNREACHABLE')
 assert.equal(noRoute.requests.length,1)
})

test('missing coordinates, inconsistent constraints and invalid requests make no map calls',async()=>{
 const s=setup()
 const {location,...missing}=a
 const result=await s.call({...base,stops:[missing,b,c]})
 assert.equal(result.data.reason,'ROUTE_MISSING_COORDINATES')
 assert.deepEqual(result.data.missing,['a'])
 assert.equal((await s.call({...base,mode:'optimize',precedence:[['c','a']]})).data.reason,'ROUTE_CONSTRAINT_CONFLICT')
 const invalid=[
  {...base,end:undefined}, {...base,stops:[a,a]}, {...base,stops:Array(7).fill(a)},
  {...base,origin:{...origin,entranceVerified:true}}, {...base,stops:[{...a,location:{lat:22.5,lng:113}},b]}
 ]
 for(const data of invalid) assert.equal((await s.call(data)).error.code,'INVALID_INPUT')
 assert.equal(s.requests.length,0)
 assert.equal(await s.db.get('users',userId),null)
})

test('explicit one-way and designated endpoints produce different final legs',async()=>{
 const oneWay=setup()
 const plan=await oneWay.call({...base,end:{type:'last-stop'}})
 assert.equal(plan.data.destination.id,'c')
 assert.equal(plan.data.legs.length,3)
 const fixedEnd=setup()
 const withEnd=await fixedEnd.call({...base,end:{type:'destination',point:point('station',4)}})
 assert.equal(withEnd.data.destination.id,'station')
 assert.equal(withEnd.data.legs.at(-1).toId,'station')
})

test('quota preflight, identity, and account epochs gate all upstream calls',async()=>{
 const s=setup()
 s.db.put('users',userId,{epoch:1,mapQuota:{minute:0,minutes:7,day:0,daily:7}})
 assert.equal((await s.call(base,{})).error.code,'UNAUTHENTICATED')
 assert.equal((await s.call(base)).error.code,'DATA_CLEARED')
 assert.equal((await s.call(base,user,1)).data.reason,'MAP_RATE_LIMITED')
 assert.equal(s.requests.length,0)
 assert.equal((await s.db.get('users',userId)).mapQuota.minutes,7)
})

test('a failed leg or invalid road geometry exposes no partial route totals',async()=>{
 for(const s of [setup({failAt:2}),setup({geometry:[22.5,113,400000000,0]})]){
  const p=(await s.call(base)).data
  assert.equal(p.status,'unverified')
  assert.equal(p.reason,'MAP_UNAVAILABLE')
  assert.deepEqual(p.legs,[])
  assert.equal(p.durationSeconds,null)
  assert.equal((await s.db.get('users',userId)).mapQuota.minutes,s.requests.length)
 }
})

test('provider rate and authorization failures remain explicit',async()=>{
 for(const [providerStatus,reason] of [[120,'MAP_RATE_LIMITED'],[121,'MAP_RATE_LIMITED'],[113,'MAP_NOT_AUTHORIZED']]){
  const s=setup({failAt:1,providerStatus})
  const p=(await s.call(base)).data
  assert.equal(p.reason,reason)
  assert.equal(s.requests.length,1)
 }
})

test('an upstream call cannot exceed the remaining route budget',async()=>{
 const maps=createTencentMaps({key:'test',secret:'test',timeoutMs:5000,fetchImpl:()=>new Promise(()=>{})})
 const started=performance.now()
 await assert.rejects(maps('route.leg',{from:a.location,to:b.location},5),error=>error.safeCode==='MAP_TIMEOUT')
 assert.ok(performance.now()-started<4000)
})

test('a one-way recommendation keeps the original destination even when moving it would be faster',async()=>{
 const s=setup({rows:[
  [0,1,20,1],
  [20,0,1,20],
  [20,20,0,1],
  [20,1,20,0]
 ]})
 const stops=[a,b,{...c,period:'上午'}]
 const p=(await s.call({...base,stops,end:{type:'last-stop'},mode:'optimize'})).data
 assert.equal(p.destination.id,'c')
 assert.deepEqual(p.recommendedOrder,['a','b','c'])
})

test('six movable stops choose the minimum among all 720 directed tours',async()=>{
 const stops=Array.from({length:6},(_,i)=>({...point('s'+(i+1),i+1),period:'上午',movable:true}))
 const rows=Array.from({length:8},(_,i)=>Array.from({length:8},(_,j)=>i===j?0:(i*23+j*17+i*j*3)%97+1))
 const s=setup({rows})
 const p=(await s.call({mode:'optimize',origin,stops,end:{type:'destination',point:point('end',7)}})).data
 const indices=stops.map((_,i)=>i+1)
 function permutations(input){
  if(input.length===0)return [[]]
  return input.flatMap(index=>permutations(input.filter(other=>other!==index)).map(rest=>[index,...rest]))
 }
 const cost=order=>[0,...order].reduce((sum,from,i)=>sum+rows[from][[...order,7][i]],0)
 const all=permutations(indices)
 assert.equal(all.length,720)
 assert.equal(p.selection.recommendedDurationSeconds,Math.min(...all.map(cost)))
 assert.equal(cost(p.recommendedOrder.map(id=>Number(id.slice(1)))),p.selection.recommendedDurationSeconds)
 assert.equal(s.requests.length,8)
})

test('the result identifies a change required by precedence even without an ETA comparison',async()=>{
 const s=setup()
 const p=(await s.call({...base,mode:'optimize',precedence:[['b','a']]})).data
 assert.deepEqual(p.recommendedOrder,['b','a','c'])
 assert.equal(p.changeReason,'constraints')
 assert.equal(p.selection,null)
})

test('published knowledge coordinates are used only when a point references them',async()=>{
 const s=setup({knowledgeSource:'database'})
 const knowledgeRef={id:'from-knowledge',knowledgeId:'changdi'}
 const data={...base,origin:knowledgeRef}
 assert.equal((await s.call(base)).data.status,'estimated')
 assert.equal((await s.call(data)).error.code,'KNOWLEDGE_UNAVAILABLE')

 const snapshot=require('../../cloudfunctions/api/knowledge.json')
 const facts={spots:structuredClone(snapshot.spots),pois:structuredClone(snapshot.pois),
  rules:require('../../cloudfunctions/api/shared/plan-rules').list()}
 const spot=facts.spots.find(item=>item.id==='changdi')
 spot.location=point('synthetic',4).location
 spot.fieldSources={...spot.fieldSources,location:{label:'合成资料',url:'https://example.test/location',verifiedOn:'2026-11-30'}}
 const {publish}=require('../../cloudfunctions/api/shared/knowledge-store')
 await publish(s.db,facts,null,'synthetic-admin',1000)

 const result=await s.call(data)
 assert.equal(result.data.status,'estimated')
 assert.equal(result.data.origin.locationSource,'knowledge')
 assert.deepEqual(result.data.origin.location,spot.location)
 assert.equal(s.requests[4].from,'22.54,113')
})


test('route planning accepts confirmed out-of-province origins and independent destinations',async()=>{
 const s=setup()
 const result=await s.call({...base,origin:{...origin,location:{lat:39.9,lng:116.4,coordinateSystem:'GCJ-02'}},
  end:{type:'destination',point:{...point('destination',0),location:{lat:31.2,lng:121.5,coordinateSystem:'GCJ-02'}}}})
 assert.equal(result.data?.status,'estimated',JSON.stringify(result))
 assert.equal(s.requests[0].from,'39.9,116.4')
 assert.equal(s.requests.at(-1).to,'31.2,121.5')
})

test('matrixMaxPairs splits driving matrix calls to stay within personal key pair limits',async()=>{
 const db=memory(),matrixCalls=[]
 const pts=[origin,a,b,{...c,period:'下午'},point('d',4)]
 const rows=Array.from({length:5},(_,i)=>Array.from({length:5},(_,j)=>i===j?0:10+i*3+j))
 rows[1][2]=50;rows[2][1]=1;rows[1][3]=1;rows[2][3]=50
 const maps=createTencentMaps({key:'test-key',secret:'test-secret',matrixMaxPairs:5,fetchImpl:async raw=>{
  const {pathname,searchParams}=new URL(raw)
  const from=searchParams.get('from').split(';')
  const to=searchParams.get('to').split(';')
  if(pathname===matrixPath){
   assert.ok(from.length*to.length<=5,`batch too large: ${from.length}x${to.length}`)
   matrixCalls.push({from:from.length,to:to.length})
   const data={status:0,result:{rows:from.map(f=>{
    const fi=pts.findIndex(p=>p.location.lat+','+p.location.lng===f)
    return {elements:to.map(t=>{
     const ti=pts.findIndex(p=>p.location.lat+','+p.location.lng===t)
     return {distance:1000,duration:rows[fi][ti]}
    })}
   })}}
   return {ok:true,text:async()=>JSON.stringify(data)}
  }
  return {ok:true,text:async()=>JSON.stringify({status:0,result:{routes:[{distance:1000,duration:2,polyline:[22.5,113,100,200]}]}})}
 }})
 const api=createApi({db,appId:'app',now:()=>1000,maps,knowledgeSource:'snapshot'})
 const res=await api({action:'route.plan',data:{mode:'optimize',origin,stops:[a,b,{...c,period:'下午'},{...point('d',4),period:'晚上',movable:false}],end:{type:'return'}},requestId:'batch-test',epoch:0},user)
 assert.equal(res.data?.status,'estimated',JSON.stringify(res))
 assert.deepEqual(res.data.recommendedOrder,['b','a','c','d'])
 assert.ok(matrixCalls.length>=5)
 assert.ok(matrixCalls.every(m=>m.from*m.to<=5))
})

test('rate limit responses distinguish provider qps, provider daily, minute quota and daily quota',async()=>{
 const qps=setup({failAt:1,providerStatus:120})
 assert.equal((await qps.call(base)).data.rateLimitSource,'provider-qps')
 const pDaily=setup({failAt:1,providerStatus:121})
 assert.equal((await pDaily.call(base)).data.rateLimitSource,'provider-daily')
 const minQ=setup()
 minQ.db.put('users',userId,{mapQuota:{minute:0,minutes:8,day:0,daily:8}})
 assert.equal((await minQ.call(base)).data.rateLimitSource,'quota-minute')
 const dayQ=setup()
 dayQ.db.put('users',userId,{mapQuota:{minute:0,minutes:0,day:0,daily:98}})
 assert.equal((await dayQ.call(base)).data.rateLimitSource,'quota-daily')
})

test('optimize falls back to cached driving legs when route matrix returns provider 120',async()=>{
 const db=memory(),legCalls=[]
 const pts=[origin,{...a,period:'上午',movable:true},{...b,period:'下午',movable:true},{...c,period:'下午',movable:true},{...point('d',4),period:'晚上',movable:true}]
 const durations=new Map([
  ['1->2',10],['2->3',50],['3->4',10],
  ['1->3',10],['3->2',1],['2->4',10],
  ['0->1',5],['4->0',5]
 ])
 const maps=createTencentMaps({key:'test-key',secret:'test-secret',fetchImpl:async raw=>{
  const {pathname,searchParams}=new URL(raw)
  if(pathname===matrixPath)return {ok:true,text:async()=>JSON.stringify({status:120})}
  const fi=pts.findIndex(p=>p.location.lat+','+p.location.lng===searchParams.get('from'))
  const ti=pts.findIndex(p=>p.location.lat+','+p.location.lng===searchParams.get('to'))
  legCalls.push(fi+'->'+ti)
  const mins=durations.get(fi+'->'+ti)??20
  return {ok:true,text:async()=>JSON.stringify({status:0,result:{routes:[{distance:mins*100,duration:mins,polyline:[22.5,113,100,200]}]}})}
 }})
 const api=createApi({db,appId:'app',now:()=>1000,maps,knowledgeSource:'snapshot'})
 const res=await api({action:'route.plan',data:{mode:'optimize',origin,stops:pts.slice(1),end:{type:'return'}},requestId:'fallback-test',epoch:0},user)
 assert.equal(res.data?.status,'estimated',JSON.stringify(res))
 assert.deepEqual(res.data.recommendedOrder,['a','c','b','d'])
 assert.equal(res.data.changed,true)
 assert.equal(res.data.legs.length,5)
 assert.equal(legCalls.length,new Set(legCalls).size)
 assert.equal(legCalls.length,8)
})
