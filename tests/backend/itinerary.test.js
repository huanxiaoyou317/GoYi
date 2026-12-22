const {test}=require('node:test')
const assert=require('node:assert/strict')
const {scheduleDay}=require('../../cloudfunctions/api/shared/itinerary')

test('a named origin uses the selected location key even when the catalogue knows its name',()=>{
  const facts={spots:[{id:'a',name:'起点'},{id:'b'}],pois:[]}
  const schedule=scheduleDay({items:[{poiId:'b',period:'上午',durationMinutes:120}]},
    {origin:'起点',transport:'drive'},null,facts,(from,to)=>from==='起点'&&to==='b'?10:undefined)
  assert.equal(schedule.visits[0].plannedStart,'09:25')
  assert.equal(schedule.legs[0].from.poiId,'a')
})

test('dinner reservations use the same slots in the schedule and driving review',async()=>{
  const {auditDrive}=require('../../cloudfunctions/api/shared/drive-audit')
  const conditions={span:1,transport:'drive'}
  for(const [plannedArrival,conflict] of [['18:00',false],['19:00',false],['23:45',true]]){
    const day={day:1,items:[{name:'晚餐',kind:'restaurant',meal:'dinner',period:'晚上',durationMinutes:60,plannedArrival}]}
    const schedule=scheduleDay(day,conditions,null)
    const visit=schedule.visits[0]
    if(!conflict)assert.ok(schedule.meals[1].startsWith(plannedArrival))
    assert.equal(visit.openingStatus==='conflict',conflict)
    const review=await auditDrive({},{conditions,days:[day]},Infinity)
    assert.equal(review.uncertainDays.has(1),conflict)
  }
})

test('a known leg shifts the next visit and the full visit must fit an official opening window',()=>{
  const source={label:'测试运营公告',url:'https://example.test/notice',verifiedOn:'2026-11-10'}
  const facts={spots:[
    {id:'a',openingWindows:[{weekday:3,windows:[{start:'09:00',end:'11:00'}],source}]},
    {id:'b',openingWindows:[{weekday:3,windows:[{start:'10:00',end:'12:00'}],source},
      {date:'2026-11-25',windows:[],source}]}
  ],pois:[{segments:[{from:'a',to:'b',transport:'transit',estimatedMinutes:25,transfer:'步行换乘',source}]}]}
  const day={items:[
    {poiId:'a',name:'地点 A',period:'上午',durationMinutes:60},
    {poiId:'b',name:'地点 B',period:'上午',durationMinutes:45}
  ]}
  const schedule=scheduleDay(day,{transport:'transit'},'2026-11-18',facts)
  assert.deepEqual(schedule.visits.map(v=>[v.startsAt,v.endsAt,v.openingStatus]),
    [['09:00','10:00','within_window'],['10:40','11:25','within_window']])
  assert.equal(schedule.legs[0].estimatedMinutes,25)
  assert.equal(schedule.legs[0].source.verifiedOn,'2026-11-10')
  assert.equal(scheduleDay(day,{transport:'transit'},'2026-11-25',facts).visits[1].openingStatus,'conflict')
  const {datedSchedule}=require('../../cloudfunctions/api/shared/itinerary')
  const pending=scheduleDay(day,{transport:'transit'},null,facts)
  assert.equal(datedSchedule(day,pending,'2026-11-25',facts),null)
  assert.equal(datedSchedule(day,pending,'2026-11-18',facts).visits[1].openingStatus,'within_window')
  const late={items:[day.items[0],{...day.items[1],durationMinutes:90}]}
  assert.equal(scheduleDay(late,{transport:'transit'},'2026-11-18',facts).visits[1].openingStatus,'conflict')
  const unverified=scheduleDay(day,{transport:'drive'},'2026-11-18',facts)
  assert.equal(unverified.legs[0].estimatedMinutes,null)
  assert.equal(unverified.legs[0].source,null)
  assert.equal(unverified.visits[1].startsAt,null)
  assert.equal(unverified.visits[1].openingStatus,'unverified')
})

test('a half day cannot fit known stops and transfer time beyond its allotted period',()=>{
  const source={label:'测试运营公告',url:'https://example.test/notice',verifiedOn:'2026-11-10'}
  const facts={spots:[],pois:[{segments:[{from:'a',to:'b',transport:'drive',estimatedMinutes:10,source}]}]}
  const day={items:[
    {poiId:'a',name:'地点 A',period:'下午',durationMinutes:180},
    {poiId:'b',name:'地点 B',period:'下午',durationMinutes:180}
  ]}
  assert.equal(scheduleDay(day,{transport:'drive',span:.5},'2026-11-18',facts).visits[1].openingStatus,'conflict')
})

test('normal and relaxed budgets reserve both meals, travel and transfer buffers',()=>{
  const {arrivalAfter,visitDuration}=require('../../cloudfunctions/api/shared/itinerary')
  const stop=(period,durationMinutes)=>({period,durationMinutes})
  const day={items:[stop('上午',120),stop('下午',180),stop('晚上',120)]}
  const schedule=(relaxed,minutes)=>scheduleDay(day,{preferences:{relaxed}},null,undefined,()=>minutes)
  const normal=schedule(false,60)
  assert.deepEqual(normal.meals,['12:00–13:00','18:00–19:00'])
  assert.deepEqual(normal.visits.map(v=>[v.startsAt||v.plannedStart,v.endsAt||v.plannedEnd]),[
    ['09:00','11:00'],['13:15','16:15'],['19:00','21:00']])
  assert.equal(arrivalAfter(17*60+45,30),19*60+30)
  assert.equal(schedule(false,180).visits[1].openingStatus,'conflict')
  const relaxed=schedule(true,60)
  assert.equal(relaxed.visits[0].startsAt,'10:00')
  assert.equal(relaxed.visits[1].plannedStart,'14:15')
  assert.equal(relaxed.visits[2].openingStatus,'conflict')
  assert.equal(visitDuration({suggestedDuration:'20–30 分钟'},null,120),20)
  assert.equal(visitDuration({suggestedDuration:'约1.5～2小时'}),90)
  assert.equal(visitDuration({suggestedDuration:'1小时30分钟'}),90)
  assert.equal(visitDuration({suggestedDuration:'45分钟'},120),120)
  assert.equal(visitDuration({},null,15),60)
  assert.equal(visitDuration({},null,250),180)
})
test('missing travel time still consumes time and the second day also uses the relaxed window',()=>{
  const {scheduleRoute}=require('../../cloudfunctions/api/shared/itinerary')
  const stop={period:'上午',durationMinutes:60,district:'新会区'}
  const days=scheduleRoute([{items:[stop]},{items:[stop,stop]}],{preferences:{relaxed:true}},null)
  assert.equal(days[1].schedule.visits[0].startsAt,'10:00')
  assert.equal(days[1].schedule.visits[1].openingStatus,'conflict')
  assert.equal(days[1].schedule.legs[0].estimatedMinutes,null)
})
