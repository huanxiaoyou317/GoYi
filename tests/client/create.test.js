const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const {SPOTS}=require('../../miniprogram/data/spot-data')
const filename=path.resolve(__dirname,'../../miniprogram/pages/create/create.js')
function page(wx={},now=Date.parse('2026-11-17T16:30:00Z')) {
  let definition
  class Clock extends Date { static now(){return now} }
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{
    Page:value=>{definition=value},wx,Date:Clock,require:name=>require(path.resolve(path.dirname(filename),name))
  })
  return Object.assign({},definition,{data:JSON.parse(JSON.stringify(definition.data)),setData(value){Object.assign(this.data,value)}})
}
const input=value=>({detail:{value}})
const select=id=>({currentTarget:{dataset:{id}}})
test('manual wizard defaults to Beijing tomorrow across device time zones, year and leap-day boundaries',()=>{
  const previous=process.env.TZ
  try {
    for(const timezone of ['UTC','Asia/Shanghai','America/Los_Angeles']){
      process.env.TZ=timezone
      for(const [now,date] of [['2026-11-17T16:30:00Z','2026-11-19'],['2026-12-31T15:59:00Z','2027-01-01'],['2028-02-28T01:00:00Z','2028-02-29']]){
        const p=page({},Date.parse(now));p.onLoad()
        assert.equal(p.data.startDate,date);assert.equal(p.data.city,'江门');assert.equal(p.data.days,1)
        assert.equal(p.data.attractions.length,6);assert.equal(p.defaultName(),'江门1日游')
        for(const step of [2,3,4]){p.next();assert.equal(p.data.step,step)}
        p.next();assert.equal(p.data.step,4);p.prev();assert.equal(p.data.step,3)
      }
    }
  } finally {if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous}
})
test('selection is balanced, optional, and cleared when changing destination; invalid inputs cannot proceed',()=>{
  const notices=[],p=page({showToast:o=>notices.push(o.title)});p.onLoad()
  for(const spot of SPOTS)p.toggleAdd(select(spot.id))
  p.onDays(input('3'))
  const route=p.mkTrip(true),counts=route.days.map(d=>d.items.length)
  assert.equal(Math.max(...counts)-Math.min(...counts),1)
  assert.equal(new Set(route.days.flatMap(d=>d.items.map(s=>s.spotId))).size,6)
  for(const s of route.days.flatMap(d=>d.items))assert.equal(s.period,'未定')
  p.toggleAdd(select(SPOTS[0].id));assert.equal(p.data.addedCount,5)
  p.clearCity();assert.equal(p.data.addedCount,0);assert.equal(p.data.attractions.length,0)
  p.next();assert.equal(p.data.step,1)
  p.onCity(input(' 景德镇 '));assert.equal(p.data.attractions.length,0);assert.equal(p.defaultName(),'景德镇4日游')
  p.onName(input(' 我的计划 '));assert.equal(p.defaultName(),'我的计划')
  for(const [field,value] of [['city','x'.repeat(41)],['startDate','2026-02-30'],['days',0],['days',31],['days',1.5],['name','x'.repeat(61)]]){
    const before=p.data[field];p.data[field]=value
    assert.equal(p.valid(),false,field);p.data[field]=before
  }
  assert.equal(notices.length,7)
  p.onLoad({city:'景德镇'});assert.equal(p.data.city,'景德镇');assert.equal(p.data.attractions.length,0)
})
test('manual page saves empty, selected and other-city routes through real services; lost response retries one creation',async()=>{
  const db=memory(),api=createApi({db,appId:'test-app',now:()=>1794844800000}),values=new Map(),calls=[],redirects=[],modals=[]
  let loseResponse=false,release,started
  const wx={getStorageSync:k=>values.get(k),setStorageSync:(k,v)=>values.set(k,structuredClone(v)),removeStorageSync:k=>values.delete(k),getStorageInfoSync:()=>({keys:[...values.keys()]}),
    showLoading(){},hideLoading(){},showToast:o=>assert.fail(o.title),showModal:o=>modals.push(o),redirectTo:o=>redirects.push(o.url),
    cloud:{callFunction:async({data})=>{
      const result=await api(structuredClone(data),{APPID:'test-app',OPENID:'creator'})
      assert.equal(result.ok,true,JSON.stringify(result))
      if(data.action==='trip.create'){
        calls.push(structuredClone(data))
        if(loseResponse){loseResponse=false;started();await new Promise(r=>{release=r});throw new Error('network timeout')}
      }
      return {result}
    }}}
  global.wx=wx
  const trips=require('../../miniprogram/services/trips')
  const p=page(wx);p.onLoad();p.next();p.next();p.next()
  await p.genTrip()
  let id=redirects.at(-1).split('id=')[1],saved=(await trips.get(id)).trip
  assert.equal(saved.name,'江门1日游');assert.equal(saved.days.length,1);assert.equal(saved.days[0].items.length,0)
  assert.equal(saved.startDate,'2026-11-19');assert.equal(saved.budgetCents,0)

  const selected=page(wx);selected.onLoad();selected.onDate(input('2026-12-30'));selected.onDays(input('29'));selected.onName(input('跨年行程'))
  for(const spot of SPOTS)selected.toggleAdd(select(spot.id))
  selected.next();selected.next();selected.next()
  const ready=new Promise(r=>{started=r});loseResponse=true
  const saving=selected.genTrip();await ready
  await selected.genTrip();assert.equal(calls.length,2)
  selected.onName(input('不能覆盖保存中的内容'));assert.equal(selected.data.name,'跨年行程')
  release();await saving
  assert.equal(selected.data.pending,true);assert.equal(selected.data.saving,false);assert.match(modals.at(-1).content,/重试/)
  assert.equal(selected.data.name,'跨年行程');assert.equal(selected.data.addedCount,6);assert.equal(selected.data.days,30)
  await selected.genTrip()
  assert.equal(calls.length,3);assert.deepEqual(calls[1],calls[2]);assert.equal(selected.data.pending,false)
  id=redirects.at(-1).split('id=')[1];saved=(await trips.get(id)).trip
  assert.equal(saved.name,'跨年行程');assert.equal(saved.startDate,'2026-12-30');assert.equal(saved.days.length,30)
  assert.deepEqual(saved.days.flatMap(d=>d.items.map(s=>s.spotId)),SPOTS.map(s=>s.id))
  for(const stop of saved.days.flatMap(d=>d.items)){assert.equal(stop.period,'未定');assert.equal(stop.durationMinutes,null)}

  const other=page(wx);other.onLoad({city:'景德镇'});other.next();other.next();other.next();await other.genTrip()
  id=redirects.at(-1).split('id=')[1];saved=(await trips.get(id)).trip
  assert.equal(saved.name,'景德镇1日游');assert.equal(saved.days[0].items.length,0)
  assert.equal((await trips.list('owned')).items.length,3)
})
