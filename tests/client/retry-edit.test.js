const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const trips=require('../../miniprogram/services/trips'),entries=require('../../miniprogram/services/entries'),user=require('../../miniprogram/services/user')
const field=(name,value)=>({currentTarget:{dataset:{field:name}},detail:{value}})
async function setup(){
  const api=createApi({db:memory(),appId:'retry-app',now:()=>1794844800000}),calls=[],modals=[],storage=new Map()
  const h={calls,modals,fail:null,held:null}
  const dispatch=data=>api(data,{APPID:'retry-app',OPENID:'alice'})
  const wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),removeStorageSync:k=>storage.delete(k),getStorageInfoSync:()=>({keys:[...storage.keys()]}),
    showToast(){},showLoading(){},hideLoading(){},redirectTo(){},showModal:o=>modals.push(o),setNavigationBarTitle(){},hideShareMenu(){},
    cloud:{callFunction:async({data})=>{
      calls.push(structuredClone(data))
      const fail=h.fail && h.fail.action===data.action ? h.fail : null
      if(fail)h.fail=null
      if(fail && fail.when!=='after'){
        if(fail.when==='late')h.held=()=>dispatch(structuredClone(data))
        throw new Error('network timeout')
      }
      const result=await dispatch(structuredClone(data))
      if(fail)throw new Error('network timeout')
      return {result}
    }}}
  global.wx=wx;await user.me(true)
  h.page=file=>{
    const filename=path.resolve(__dirname,'../../miniprogram/pages',file)
    let definition
    vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx,Date,require:name=>require(path.resolve(path.dirname(filename),name))})
    return Object.assign({},definition,{data:JSON.parse(JSON.stringify(definition.data)),setData(value){for(const [key,v] of Object.entries(value)){const parts=key.split('.');let obj=this.data;for(const part of parts.slice(0,-1))obj=obj[part];obj[parts.at(-1)]=v}}})
  }
  h.trip=await trips.create({name:'原路线',city:'江门',startDate:'2026-11-17',days:[{items:[{name:'长堤',spotId:'changdi',period:'上午',durationMinutes:30,note:''}]}]},'create-trip-001')
  return h
}
async function confirm(page,modal,method='save'){
  const save=page[method].bind(page);let run
  page[method]=(...args)=>{run=save(...args);return run}
  modal.success({confirm:true});await run;page[method]=save
}
for(const when of ['before','after'])test('route editing after '+when+'-commit timeout submits new content and keeps version protection',async()=>{
  const h=await setup(),p=h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:h.trip.id});await p.load();p.edit()
  p.field(field('name','第一次修改'));h.fail={action:'trip.update',when};await p.save()
  const original=p.pendingMutation.id
  p.field(field('name','最新草稿'));p.budgetField({detail:{value:'12.34'}})
  p.spotField({currentTarget:{dataset:{di:0,si:0,field:'note'}},detail:{value:'保留备注'}})
  assert.equal(p.data.form.name,'最新草稿');await p.save()
  const writes=h.calls.filter(c=>c.action==='trip.update')
  assert.notEqual(writes[1].requestId,original);assert.equal(writes[1].data.route.name,'最新草稿')
  assert.equal(writes[1].data.expectedVersion,1)
  if(when==='after'){
    assert.equal(p.data.conflict,true);assert.equal(p.data.form.name,'最新草稿');assert.equal(p.data.trip.name,'第一次修改')
    await p.save();assert.match(h.modals.at(-1).content,/第一次修改/)
    await confirm(p,h.modals.at(-1))
  }
  const saved=(await trips.get(h.trip.id)).trip
  assert.equal(saved.name,'最新草稿');assert.equal(saved.budgetCents,1234);assert.equal(saved.days[0].items[0].note,'保留备注')
  assert.equal(saved.version,when==='after'?3:2);assert.equal(p.data.form,null)
})
test('an unchanged route retries the same request while edits are blocked only during the active request',async()=>{
  const h=await setup(),p=h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:h.trip.id});await p.load();p.edit();p.field(field('name','相同草稿'))
  h.fail={action:'trip.update',when:'after'}
  const running=p.save()
  p.field(field('name','保存中输入'));p.addDay();p.budgetField({detail:{value:'999'}})
  assert.equal(p.data.form.name,'相同草稿');assert.equal(p.data.form.days.length,1);assert.equal(p.data.budgetInput,'0.00')
  await running;await p.save()
  const writes=h.calls.filter(c=>c.action==='trip.update')
  assert.equal(writes[0].requestId,writes[1].requestId);assert.deepEqual(writes[0].data,writes[1].data)
  assert.equal((await trips.get(h.trip.id)).trip.version,2)
})
for(const kind of ['bill','packing'])for(const when of ['before','after','late'])test(kind+' revised creation after '+when+' timeout stays one record and later edits preserve conflicts',async()=>{
  const h=await setup(),p=h.page('entries/entries.js')
  p.onLoad({id:h.trip.id,kind});await p.load();p.add()
  const name=kind==='bill'?'amount':'name'
  p.field(field(name,kind==='bill'?'1.25':'证件'))
  h.fail={action:kind+'.create',when};await p.save()
  const original=p.pending.id,draftId=p.pending.data.draftId
  p.field(field(name,kind==='bill'?'2.50':'水壶'));assert.equal(p.data.form[name],kind==='bill'?'2.50':'水壶')
  await p.retry()
  const creates=h.calls.filter(c=>c.action===kind+'.create')
  assert.notEqual(creates[1].requestId,original);assert.equal(creates[1].data.draftId,draftId)
  if(when==='after'){
    assert.equal(p.data.conflict,true);assert.equal(p.data.form[name],kind==='bill'?'2.50':'水壶')
    await p.save();assert.match(h.modals.at(-1).content,kind==='bill'?/1.25/:/证件/)
    await confirm(p,h.modals.at(-1))
  }
  if(when==='late')assert.equal((await h.held()).error.code,'CONFLICT')
  let list=await entries.list(kind,h.trip)
  assert.equal(list.items.length,1);assert.equal(list.summary.count,1)
  assert.equal(kind==='bill'?list.summary.totalCents:list.items[0].name,kind==='bill'?250:'水壶')
  assert.equal(p.data.form,null)

  const id=list.items[0].id
  p.edit({currentTarget:{dataset:{id}}});p.field(field(name,kind==='bill'?'3.75':'雨伞'))
  h.fail={action:kind+'.update',when:'after'};await p.save()
  const first=p.pending.id
  p.field(field(name,kind==='bill'?'5.00':'充电线'));await p.retry()
  assert.notEqual(h.calls.filter(c=>c.action===kind+'.update').at(-1).requestId,first)
  assert.equal(p.data.conflict,true);assert.equal(p.data.form[name],kind==='bill'?'5.00':'充电线')
  await p.save();await confirm(p,h.modals.at(-1))
  list=await entries.list(kind,h.trip)
  assert.equal(list.items.length,1);assert.equal(list.items[0].id,id)
  assert.equal(kind==='bill'?list.summary.totalCents:list.items[0].name,kind==='bill'?500:'充电线')
})

test('two page instances racing on the same version have one winner and retain the losing draft',async()=>{
  for(const kind of ['trip','bill','packing']){
    const h=await setup(),pages=[]
    let row
    if(kind!=='trip')row=await entries.write(kind,'create',{tripId:h.trip.id,entry:kind==='bill'?{category:'其他',amountCents:100,date:'2026-11-17',note:''}:{group:'其他',name:'原物品',checked:false}},'initial-entry-001')
    for(let i=0;i<2;i++){
      const p=h.page(kind==='trip'?'cloud-trip/cloud-trip.js':'entries/entries.js')
      p.onLoad({id:h.trip.id,kind});await p.load()
      if(kind==='trip')p.edit();else p.edit({currentTarget:{dataset:{id:row.id}}})
      p.field(field(kind==='bill'?'amount':'name',kind==='bill'?String(i+2):'草稿'+i))
      pages.push(p)
    }
    await Promise.all(pages.map(p=>p.save()))
    const winners=pages.filter(p=>!p.data.form),losers=pages.filter(p=>p.data.form)
    assert.equal(winners.length,1);assert.equal(losers.length,1);assert.equal(losers[0].data.conflict,true)
    const saved=kind==='trip'?(await trips.get(h.trip.id)).trip:(await entries.list(kind,h.trip)).items[0]
    assert.equal(saved.version,2)
    assert.notEqual(kind==='bill'?saved.amountCents/100:saved.name,kind==='bill'?Number(losers[0].data.form.amount):losers[0].data.form.name)
  }
})

for(const when of ['before','after','late'])test('new trip draft changes after '+when+' timeout stay one itinerary',async()=>{
  const h=await setup(),p=h.page('create/create.js')
  p.onLoad();p.next();p.next();p.next()
  h.fail={action:'trip.create',when};await p.genTrip()
  const original=p.pendingCreate.id
  if(when==='after'){
    const saved=await trips.created(p.creationId)
    await trips.update(saved,{...trips.routeOf(saved),budgetCents:12345,note:'保留私人备注'},'another-device-001')
  }
  p.prev();p.onName({detail:{value:'新行程草稿'}});p.onDays({detail:{value:'2'}});p.next()
  p.toggleAdd({currentTarget:{dataset:{id:'changdi'}}})
  assert.equal(p.data.name,'新行程草稿');assert.equal(p.data.days,3);assert.equal(p.data.addedCount,1)
  await p.genTrip()
  const creates=h.calls.filter(c=>c.action==='trip.create' && c.requestId!=='create-trip-001')
  assert.notEqual(creates[1].requestId,original);assert.equal(creates[0].data.draftId,creates[1].data.draftId)
  if(when==='after'){
    assert.equal(p.data.conflict,true);assert.equal(p.data.conflictTrip.days.length,1)
    assert.equal(p.data.name,'新行程草稿')
    await p.genTrip();await confirm(p,h.modals.at(-1),'saveCloud')
  }
  if(when==='late')assert.equal((await h.held()).error.code,'CONFLICT')
  const list=(await trips.list('owned')).items.filter(t=>t.id!==h.trip.id)
  assert.equal(list.length,1);assert.equal(list[0].name,'新行程草稿');assert.equal(list[0].days.length,3)
  assert.equal(list[0].days[0].items[0].spotId,'changdi')
  if(when==='after'){assert.equal(list[0].budgetCents,12345);assert.equal(list[0].note,'保留私人备注')}
  assert.equal(p.pendingCreate,null)
})
