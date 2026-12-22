const test=require('node:test')
const assert=require('node:assert/strict')
const {
  tripInput,
  resolveLocations,
  loadRoads,
  cleanPath,
  prepareRoad,
  sample,
  tripScale,
  legDuration,
  MIN_DRIVE_MS,
  MAX_DRIVE_MS
}=require('../../miniprogram/playback/film')

const location=(lat,lng)=>({lat,lng,coordinateSystem:'GCJ-02'})
const point=(longitude,latitude)=>({longitude,latitude})

test('tripInput merges multi-day stops across any transport, resolves fallback spots and filters generic noise',()=>{
  const trip={
    conditions:{origin:'台山汽车总站',transport:'transit'},
    days:[
      {
        day:1,
        items:[
          {name:'长堤历史文化街区',spotId:'changdi'},
          {name:'古井烧鹅',poiId:'gujingshae'},
          {name:'出发地早餐与自由活动',kind:'custom'}
        ]
      },
      {
        day:2,
        items:[
          {name:'新会陈皮村',spotId:'chencun'},
          {name:'上下川岛',poiId:'chuanislands'},
          {name:'开平自力村碉楼群',spotId:'zilicun'},
          {name:'台山梅家大院',spotId:'meijiayuan'},
          {name:'启明里',poiId:'qimingli'},
          {name:'小鸟天堂',poiId:'xiaoniaotiantang'},
          {name:'圭峰山国家森林公园',poiId:'guifengshan'},
          {name:'古兜温泉小镇',poiId:'gudou'},
          {name:'新会人民会堂',spotId:'renminhuitang'},
          {name:'崖门渔港 · 崖南灯塔公园',spotId:'yamen'}
        ]
      },
      {
        day:3,
        items:[
          {name:'神秘取景地',district:'新会区'},
          {name:'晚餐与休整',kind:'custom'},
          {name:'私房菜馆',kind:'restaurant',place:{source:'user-confirmed',location:location(22.58,113.08)}}
        ]
      }
    ]
  }
  const {nodes,totalDays}=tripInput(trip)
  assert.equal(totalDays,3)
  assert.equal(nodes[0].isOrigin,true)
  assert.equal(nodes[0].name,'台山汽车总站')
  assert.equal(nodes[0].location.lat,22.263026)

  const names=nodes.map(n=>n.name)
  assert.ok(!names.includes('古井烧鹅'))
  assert.ok(!names.includes('出发地早餐与自由活动'))
  assert.ok(!names.includes('晚餐与休整'))
  assert.ok(names.includes('私房菜馆'))
  assert.ok(names.includes('神秘取景地'))

  const chuan=nodes.find(n=>n.name==='上下川岛')
  assert.equal(chuan.day,2)
  assert.equal(chuan.roadName,'山咀港')
  assert.equal(chuan.location.lat,21.847562)

  for(const spotName of ['长堤历史文化街区','新会陈皮村','开平自力村碉楼群','台山梅家大院','启明里','小鸟天堂','圭峰山国家森林公园','古兜温泉小镇','新会人民会堂','崖门渔港 · 崖南灯塔公园']){
    const found=nodes.find(n=>n.name===spotName)
    assert.ok(found?.location,'expected location for '+spotName)
    assert.equal(found.location.coordinateSystem,'GCJ-02')
  }

  const custom=nodes.find(n=>n.name==='神秘取景地')
  assert.equal(custom.location,null)
  assert.equal(custom.needsLookup,true)
  assert.equal(custom.day,3)
})

test('resolveLocations silently resolves custom stops, caches results, deduplicates same coordinates and surfaces auth failures',async()=>{
  const cache=new Map()
  let searches=0
  const nodes=[
    {name:'起点',roadName:'起点',district:'蓬江区',day:1,isOrigin:true,location:location(22.5852,113.0858),needsLookup:false},
    {name:'长堤',roadName:'长堤',district:'蓬江区',day:1,isOrigin:false,location:location(22.58525,113.08582),needsLookup:false},
    {name:'江门老街',roadName:'江门老街',district:'蓬江区',day:1,isOrigin:false,location:null,needsLookup:true},
    {name:'不存在之地',roadName:'不存在之地',district:'蓬江区',day:2,isOrigin:false,location:null,needsLookup:true}
  ]
  const resolved=await resolveLocations(async(action,data)=>{
    assert.equal(action,'place.search')
    searches++
    if(data.keyword==='江门老街')return {items:[{location:location(22.59,113.09)}]}
    return {items:[]}
  },nodes,cache)
  assert.equal(searches,2)
  assert.equal(resolved.length,2)
  assert.equal(resolved[0].name,'长堤')
  assert.equal(resolved[0].isOrigin,false)
  assert.equal(resolved[0].number,1)
  assert.equal(resolved[1].name,'江门老街')
  assert.equal(resolved[1].number,2)

  const again=await resolveLocations(async()=>{throw new Error('should use cache')},nodes.slice(2),cache)
  assert.equal(again.length,1)
  assert.equal(again[0].location.lat,22.59)

  await assert.rejects(
    resolveLocations(async()=>{throw Object.assign(new Error('未登录'),{code:'UNAUTHENTICATED'})},
      [{name:'新站',roadName:'新站',district:'蓬江区',day:1,isOrigin:false,location:null,needsLookup:true}]),
    /未登录/
  )
})

test('loadRoads queries 1 real road per call, retries MAP_TIMEOUT once, keeps partial failures null without fake arcs and caches real roads',async()=>{
  const nodes=[
    {name:'站0',day:1,number:0,location:location(22.10,112.60)},
    {name:'站1',day:1,number:1,location:location(22.15,112.65)},
    {name:'站2',day:1,number:2,location:location(22.20,112.70)},
    {name:'站3',day:2,number:3,location:location(22.25,112.75)}
  ]
  const attempts=new Map()
  const cache=new Map()
  const legs=await loadRoads(async(action,data)=>{
    assert.equal(action,'route.plan')
    assert.equal(data.mode,'fixed')
    assert.equal(data.stops.length,1)
    const key=data.origin.location.lat+'->'+data.stops[0].location.lat
    const count=(attempts.get(key)||0)+1
    attempts.set(key,count)
    if(key==='22.1->22.15'){
      // First attempt times out; retry succeeds with a real polyline.
      if(count===1)return {status:'unverified',reason:'MAP_TIMEOUT'}
      return {status:'estimated',legs:[{distanceMeters:8000,durationSeconds:600,polyline:[22.1,112.6,20000,30000,30000,20000]}]}
    }
    if(key==='22.15->22.2'){
      return {status:'unverified',reason:'MAP_RATE_LIMITED'}
    }
    return {status:'estimated',legs:[{distanceMeters:12000,durationSeconds:900,polyline:[22.2,112.7,50000,50000]}]}
  },nodes,cache)

  assert.equal(attempts.get('22.1->22.15'),2)
  assert.equal(attempts.get('22.15->22.2'),1)
  assert.equal(attempts.get('22.2->22.25'),1)
  assert.equal(legs.length,3)
  assert.equal(legs[0].road.source,'road')
  assert.equal(legs[0].road.points.length,3)
  assert.equal(legs[0].road.driveEstimate,'驾车约 10 分钟 · 8.00 公里')
  assert.ok(legs[0].durationMs>=MIN_DRIVE_MS&&legs[0].durationMs<=MAX_DRIVE_MS)
  assert.equal(legs[1].road,null)
  assert.equal(legs[1].durationMs,0)
  assert.equal(legs[2].road.source,'road')
  assert.equal(legs[2].road.driveEstimate,'驾车约 15 分钟 · 12.00 公里')

  // Cached real roads stay cached; only the missing leg re-queries on next run.
  const retryKeys=[]
  const secondRun=await loadRoads(async(_,data)=>{
    retryKeys.push(data.origin.location.lat+'->'+data.stops[0].location.lat)
    return {status:'estimated',legs:[{distanceMeters:9000,durationSeconds:660,polyline:[22.15,112.65,50000,50000]}]}
  },nodes,cache)
  assert.deepEqual(retryKeys,['22.15->22.2'])
  assert.equal(secondRun[1].road.source,'road')
  assert.equal(secondRun[0].road.driveEstimate,legs[0].road.driveEstimate)

  await assert.rejects(
    loadRoads(async()=>{throw Object.assign(new Error('登录失效'),{code:'UNAUTHENTICATED'})},nodes.slice(0,2)),
    /登录失效/
  )
})

test('tripScale, legDuration and sample behave smoothly for zoomed-in road following',()=>{
  assert.equal(tripScale([{road:{distanceMeters:8000}},{road:{distanceMeters:12000}}]),15)
  assert.equal(tripScale([{road:{distanceMeters:15000}},{road:{distanceMeters:20000}}]),14)
  assert.equal(tripScale([{road:null}]),15)

  assert.equal(legDuration(0,15),MIN_DRIVE_MS)
  assert.equal(legDuration(50000,15),MAX_DRIVE_MS)
  assert.ok(legDuration(7000,15)>legDuration(3000,15))
  assert.ok(legDuration(12000,15)>legDuration(12000,14))

  const points=[point(112,22),point(112.00001,22),point(112.02,22),point(112.02,22.01)]
  const road=prepareRoad(points)
  assert.deepEqual(sample(road,0.5),sample(road,0.5))
  const mid=sample(road,0.5)
  assert.ok(mid.point.longitude>112.008)
  assert.deepEqual(mid.point,mid.progressLine.at(-1))
  // Gentle cruise easing keeps mid-segment speed close to uniform (1.1x vs 1.5x for pure cubic).
  const s45=sample(road,0.45),s55=sample(road,0.55)
  const stepRatio=(s55.point.longitude-s45.point.longitude)/0.02
  assert.ok(stepRatio<0.18)
  const linearMid=sample(road,0.5,true)
  const expectedDist=road.lengths[road.lengths.length-1]*0.5
  assert.ok(linearMid.point.longitude>112.008)
  assert.ok(Math.abs(linearMid.point.longitude-(112+expectedDist))<1e-4)
  assert.ok(Math.abs(sample(road,1).point.latitude-22.01)<1e-9)
  assert.equal(prepareRoad([points[0],points[0]]),null)

  const noisy=[
    point(113.000000,22.500000),
    point(113.000000,22.500000),
    point(113.0000004,22.5000003),
    point(113.010000,22.505000),
    point(113.0100002,22.5050001)
  ]
  const cleaned=cleanPath(noisy)
  assert.equal(cleaned.length,2)
  assert.deepEqual(cleaned[0],noisy[0])
  assert.deepEqual(cleaned[1],noisy[4])
  const cleanedRoad=prepareRoad(noisy)
  assert.equal(cleanedRoad.line.length,2)
  assert.deepEqual(cleanedRoad.line[1],noisy[4])
})
