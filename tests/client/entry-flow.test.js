const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const root=path.resolve(__dirname,'../../miniprogram')
const event=data=>({currentTarget:{dataset:data}})
const field=(name,value)=>({...event({field:name}),detail:{value}})
const settle=()=>new Promise(resolve=>setImmediate(resolve))
async function setup(){
  const storage=new Map(),modals=[],calls=[],db=memory();let seq=0,now=1794844800000
  const api=createApi({db,appId:'entries-flow',now:()=>++now}),h={actor:'alice',offline:false,hold:'',fail:'',modals,calls,storage}
  h.direct=async(action,data={},actor=h.actor)=>{
    const result=await api({action,data,requestId:'entry-direct-'+(++seq)},{APPID:'entries-flow',OPENID:actor})
    assert.equal(result.ok,true,JSON.stringify(result));return result.data
  }
  const wx={getStorageSync:k=>structuredClone(storage.get(k)||''),setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),removeStorageSync:k=>storage.delete(k),getStorageInfoSync:()=>({keys:[...storage.keys()]}),
    showModal:o=>modals.push(o),showToast(){},setNavigationBarTitle(){},cloud:{callFunction:async({data})=>{
      calls.push(structuredClone(data))
      if(h.offline||h.fail===data.action){h.fail='';throw new Error('offline')}
      const result=await api(data,{APPID:'entries-flow',OPENID:h.actor})
      if(h.hold===data.action){h.hold='';await new Promise(resolve=>{h.release=resolve})}
      if(h.offlineAfter===data.action){h.offlineAfter='';h.offline=true}
      return {result}
    }}}
  global.wx=wx
  for(const file of Object.keys(require.cache))if(file.startsWith(path.join(root,'services')+path.sep))delete require.cache[file]
  for(const name of ['trips','entries','cache','user'])h[name]=require(path.join(root,'services',name))
  h.trip=await h.trips.create({name:'账单清单联动',city:'江门',startDate:'2026-11-18',budgetCents:100,note:'私人行程备注',days:[{items:[]}]},'entry-trip-create')
  h.page=async kind=>{
    const filename=path.join(root,'pages/entries/entries.js');let definition
    vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx,require:name=>require(path.resolve(path.dirname(filename),name))})
    const p=Object.assign({},definition,{data:structuredClone(definition.data),setData(value){for(const [key,v] of Object.entries(value)){const parts=key.split('.');let obj=this.data;for(const part of parts.slice(0,-1))obj=obj[part];obj[parts.at(-1)]=v}}})
    p.onLoad({id:h.trip.id,kind});await p.onShow();return p
  }
  return h
}
async function confirmDelete(h,p,id){
  p.remove(event({id}));const submit=p.submit.bind(p);let pending
  p.submit=()=>{pending=submit();return pending};h.modals.at(-1).success({confirm:true});await pending;p.submit=submit
}

test('bill page keeps integer totals, ordering, validation and route-independent records through create edit delete',async()=>{
  const h=await setup(),p=await h.page('bill')
  p.add();assert.match(p.data.form.date,/^20\d\d-\d\d-\d\d$/)
  for(const amount of ['-1','1.001','1000000.01']){p.field(field('amount',amount));await p.save();assert.ok(p.data.formError)}
  assert.equal(h.calls.filter(c=>c.action==='bill.create').length,0)
  p.field(field('amount','0.10'));p.field(field('category',0));p.field(field('date','2026-11-17'));await p.save()
  p.add();p.field(field('amount','0.20'));p.field(field('category',2));p.field(field('date','2026-11-18'));p.field(field('note','午饭'));await p.save()
  assert.equal(p.data.total,'0.30');assert.equal(p.data.remaining,'0.70');assert.equal(p.data.items[0].note,'午饭')
  assert.equal(p.data.categoryTotals.find(c=>c.name==='交通').amount,'0.10')
  const first=p.data.items[1];p.edit(event({id:first.id}));p.field(field('amount','0.40'));await p.save()
  assert.equal(p.data.total,'0.60');assert.equal(p.data.remaining,'0.40')
  p.remove(event({id:first.id}));h.modals.at(-1).success({confirm:false});assert.equal(p.data.items.length,2)
  await confirmDelete(h,p,first.id);assert.equal(p.data.total,'0.20')
  const trip=(await h.trips.get(h.trip.id)).trip
  await h.trips.update(trip,{...h.trips.routeOf(trip),name:'新路线',budgetCents:0},'entry-route-change')
  await p.load();assert.equal(p.data.total,'0.20');assert.equal(p.data.items[0].note,'午饭');assert.equal(p.data.categoryTotals.length,0)
  p.onUnload();const reopened=await h.page('bill');assert.equal(reopened.data.items.length,1)
  assert.equal(JSON.stringify([...h.storage.values()]).includes('午饭'),false)
})

test('packing template, five checked rows, group selection and local folds survive reopening without losing a draft',async()=>{
  const h=await setup(),p=await h.page('packing');assert.equal(p.data.items.length,0)
  await p.useTemplate();assert.equal(p.data.items.length,30);assert.equal(p.data.groups.length,6);assert.equal(p.data.summary.checked,0)
  const ids=p.data.items.slice(0,5).map(i=>i.id)
  for(const id of ids)await p.toggle(event({id}))
  assert.equal(p.data.summary.checked,5)
  p.add();p.chooseGroup({detail:{value:0}});const group=p.data.form.group;p.field(field('name','备用电池'))
  const before=h.calls.length;await p.toggle(event({id:ids[0]}));await p.useTemplate()
  assert.equal(h.calls.length,before);assert.equal(p.data.form.name,'备用电池')
  await p.save();assert.equal(p.data.items.length,31)
  const added=p.data.items.find(i=>i.name==='备用电池');assert.equal(added.group,group)
  p.edit(event({id:added.id}));p.field(field('group','摄影器材'));p.field(field('name','相机电池'));await p.save()
  p.collapse(event({name:group}));assert.equal(p.data.groups.find(g=>g.name===group).collapsed,true)
  p.onUnload();const reopened=await h.page('packing')
  assert.equal(reopened.data.summary.checked,5);assert.equal(reopened.data.items.filter(i=>i.checked).length,5)
  assert.equal(reopened.data.groups.find(g=>g.name===group).collapsed,true)
  await reopened.useTemplate();assert.equal(reopened.data.items.length,31);assert.equal(reopened.data.summary.checked,5)
  await confirmDelete(h,reopened,added.id);assert.equal(reopened.data.items.length,30)
  await h.user.clear();assert.equal([...h.storage.keys()].some(k=>k.startsWith('gx_packing_fold_')),false)
})

test('failed packing toggle preserves its state and confirmed writes never replay an obsolete offline checklist',async()=>{
  const h=await setup(),p=await h.page('packing');await p.useTemplate();const id=p.data.items[0].id
  h.fail='packing.update';await p.toggle(event({id}))
  assert.equal(p.data.items.find(i=>i.id===id).checked,false);assert.match(p.data.formError,/未确认/)
  h.offlineAfter='packing.update';await p.retry()
  assert.equal(p.data.error,'');assert.equal(p.data.items.find(i=>i.id===id).checked,true)
  await assert.rejects(h.entries.list('packing',h.trip),{code:'NETWORK_ERROR'})
  h.offline=false;await p.load();assert.equal(p.data.items.find(i=>i.id===id).checked,true)
  h.offline=true;await p.load();assert.equal(p.data.offline,true);assert.equal(p.data.summary.checked,1)
})

test('fresh packing reads retain a newer cached route and a pre-write response cannot repopulate stale items',async()=>{
  const h=await setup(),p=await h.page('packing');await p.useTemplate();const oldTrip=p.data.trip,item=p.data.items[0]
  const current=(await h.trips.get(h.trip.id)).trip
  await h.trips.update(current,{...h.trips.routeOf(current),name:'更新后的路线'},'newer-route-for-packing')
  h.hold='packing.list';const reading=h.entries.list('packing',oldTrip);await settle()
  await h.entries.write('packing','update',{id:item.id,expectedVersion:item.version,entry:{group:item.group,name:item.name,checked:true}},'packing-new-check')
  h.release();await reading;assert.equal(h.cache.get(h.trip.id)._modules.packing,undefined)
  await h.entries.list('packing',oldTrip)
  assert.equal(h.cache.get(h.trip.id).name,'更新后的路线');assert.equal(h.cache.get(h.trip.id)._modules.packing.summary.checked,1)
})

test('shared bills expose the explicitly shared budget while private notes and editing remain unavailable',async()=>{
  const h=await setup(),owner=await h.page('packing');await owner.useTemplate()
  const invitation=await h.direct('invite.create',{tripId:h.trip.id});await h.direct('invite.accept',{token:invitation.token},'bob')
  h.actor='bob';await h.user.me(true);let p=await h.page('packing');assert.ok(p.data.error)
  await h.direct('trip.updateSharing',{id:h.trip.id,expectedVersion:1,sharing:{bills:true,packing:true,photos:false}},'alice')
  p=await h.page('bill');assert.equal(p.data.budget,'1.00');assert.equal('note' in p.data.trip,false);p.add();assert.equal(p.data.form,null)
  p=await h.page('packing');assert.equal(p.data.items.length,30);await p.toggle(event({id:p.data.items[0].id}));assert.equal(p.data.summary.checked,0)
  h.offline=true;await p.load();assert.ok(p.data.error);assert.equal(p.data.items.length,0)
  h.offline=false;await h.direct('trip.updateSharing',{id:h.trip.id,expectedVersion:2,sharing:{bills:false,packing:false,photos:false}},'alice')
  await p.load();assert.ok(p.data.error);assert.equal(p.data.items.length,0)
})

for(const action of ['bill.create','packing.update','packing.create'])test(action+' completion cannot write to an unloaded entry page',async()=>{
  const h=await setup(),p=await h.page(action.startsWith('bill')?'bill':'packing');let pending
  if(action==='packing.update'){
    await p.useTemplate();h.hold=action;pending=p.toggle(event({id:p.data.items[0].id}))
  }else if(action==='packing.create'){h.hold=action;pending=p.useTemplate()}
  else{p.add();p.field(field('amount','1.00'));h.hold=action;pending=p.save()}
  await settle();assert.equal(typeof h.release,'function');p.onUnload();p.setData=()=>{throw new Error('unloaded page write')}
  h.release();await pending
})
