const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const filename=path.resolve(__dirname,'../../miniprogram/services/legacy.js')
function harness(){
  const store={},calls=[],rows=new Map();let lose=true,storageFails=false
  let me={id:'owner'}
  const deps={
    './trips':{create:async(route,id)=>{calls.push({kind:'trip',route:structuredClone(route),id});rows.set(id,route);return{id:'cloud-trip'}},get:async()=>({trip:{id:'cloud-trip'}})},
    './entries':{cents:value=>Math.round(Number(value)*100),write:async(kind,op,data,id)=>{calls.push({kind,data:structuredClone(data),id});rows.set(id,data);if(lose){lose=false;throw new Error('response lost')}}},
    './request':{newRequestId:()=> 'stable-request-001',isStale:()=>false,error:code=>Object.assign(new Error(code),{code})},'./user':{me:async()=>me,current:()=>me}
  }
  const wx={getStorageSync:k=>store[k]?structuredClone(store[k]):'',setStorageSync:(k,v)=>{if(storageFails)throw new Error('storage full');store[k]=structuredClone(v)}}
  const module={exports:{}}
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module,require:n=>deps[n]||require(path.resolve(path.dirname(filename),n)),wx,Date})
  return {store,calls,rows,deps,actor:value=>{me=value},service:module.exports,failStorage:()=>storageFails=true}
}
const old=()=>({id:'local1',name:'本人计划',city:'江门',start:'2026.11.8',budget:10.25,note:'保留',days:[{items:[{name:'长堤',spotId:'changdi'}]}],bills:[{amount:0.1,cat:'美食',date:'2026.11.8',note:'茶'}],packing:[{group:'证件',items:[{name:'身份证',checked:true}]}],members:[{name:'演示成员'}],photos:['fake.jpg']})
test('legacy import excludes preset trips, preserves original data and resumes lost responses without duplicates',async()=>{
  const h=harness();h.store.gx_trips_v1=[{id:'demo-cq'},{id:'demo-sh'},old()]
  assert.equal(h.service.list().length,1);assert.equal(h.service.list()[0].startDate,'2026-11-08')
  await assert.rejects(h.service.importTrip('gx_trips_v1:local1','2026-11-08'),/response lost/)
  h.store.gx_trips_v1[2].name='修改后'
  await h.service.importTrip('gx_trips_v1:local1','2026-12-01')
  assert.equal(h.rows.size,3);assert.equal(h.calls[0].id,h.calls[2].id)
  assert.equal(h.calls[2].route.name,'本人计划');assert.equal(h.calls[2].route.startDate,'2026-11-08')
  assert.equal(h.calls[2].route.budgetCents,1025)
  assert.equal(h.calls[3].data.entry.amountCents,10);assert.equal(h.calls[4].data.entry.checked,true)
  assert.equal(h.service.list()[0].done,true);assert.equal(h.store.gx_trips_v1.length,3)
  assert.ok(h.calls.every(c=>!c.route || (!c.route.members&&!c.route.photos)))
  const count=h.calls.length;await h.service.importTrip('gx_trips_v1:local1','2026-12-01');assert.equal(h.calls.length,count)
})
test('invalid legacy dates or failed recovery storage cannot create partial cloud data',async()=>{
  const h=harness();h.store.gx_trips_v1=[old()]
  h.store.gx_trips_v1[0].bills[0].date='2026.2.30'
  await assert.rejects(h.service.importTrip('gx_trips_v1:local1','2026-11-08'),/日期无效/)
  assert.equal(h.calls.length,0)
  h.store.gx_trips_v1=[old()];h.failStorage()
  await assert.rejects(h.service.importTrip('gx_trips_v1:local1','2026-11-08'),/storage full/)
  assert.equal(h.calls.length,0)
})
test('old Jiangmen itineraries require an explicit chosen date and import only under confirmed identity',async()=>{
  const h=harness();h.store.jm_itineraries=[{id:'jm-old',title:'江门两日',days:[{items:[{name:'长堤',spotId:'changdi',note:'慢游'}]},{items:[]}]}]
  await h.service.importTrip('jm_itineraries:jm-old','2026-11-19')
  assert.equal(h.calls[0].route.city,'江门');assert.equal(h.calls[0].route.days.length,2)
  assert.ok(h.store.gx_import_v1_owner)
})
test('clearing and account changes cannot restore a late import snapshot',async()=>{
  for(const actor of [{id:'owner',clearing:true},{id:'owner',epoch:1},{id:'other'}]){
    const h=harness();h.store.gx_trips_v1=[{...old(),bills:[],packing:[]}]
    h.deps['./trips'].create=async()=>{
      h.actor(actor)
      delete h.store.gx_import_v1_owner;delete h.store.gx_trips_v1
      return{id:'cloud-trip'}
    }
    await assert.rejects(h.service.importTrip('gx_trips_v1:local1','2026-11-08'),{code:actor.clearing?'DATA_CLEARING':'UNAUTHENTICATED'})
    assert.equal(h.store.gx_import_v1_owner,undefined)
  }
  const h=harness();h.store.gx_trips_v1=[old()];h.actor({id:'owner',clearing:true})
  await assert.rejects(h.service.importTrip('gx_trips_v1:local1','2026-11-08'),{code:'DATA_CLEARING'})
  assert.equal(h.calls.length,0);assert.equal(h.store.gx_import_v1_owner,undefined)
})
