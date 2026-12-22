const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const root=path.resolve(__dirname,'../../miniprogram')
const field=(name,value)=>({currentTarget:{dataset:{field:name}},detail:{value}})
const event=data=>({type:'tap',currentTarget:{dataset:data}})
async function setup(){
  const db=memory(),storage=new Map(),calls=[],modals=[],sheets=[],navigation=[],toasts=[]
  let now=1794844800000,sequence=0
  const api=createApi({db,appId:'trip-flow',now:()=>++now})
  const h={actor:'alice',offline:false,hold:'',release:null,calls,modals,sheets,navigation,toasts}
  h.direct=async(action,data={},actor=h.actor)=>{
    const result=await api({action,data,requestId:'trip-flow-'+(++sequence)},{APPID:'trip-flow',OPENID:actor})
    assert.equal(result.ok,true,JSON.stringify(result));return result.data
  }
  const wx={getStorageSync:k=>storage.has(k)?structuredClone(storage.get(k)):'',setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),removeStorageSync:k=>storage.delete(k),getStorageInfoSync:()=>({keys:[...storage.keys()]}),
    showModal:o=>modals.push(o),showActionSheet:o=>sheets.push(o),showToast:o=>toasts.push(o.title),setNavigationBarTitle(){},hideShareMenu(){},
    switchTab:o=>navigation.push(o.url),navigateTo:o=>navigation.push(o.url),
    cloud:{callFunction:async({data})=>{
      calls.push(structuredClone(data))
      if(h.offline)throw new Error('offline')
      const result=await api(data,{APPID:'trip-flow',OPENID:h.actor})
      if(h.hold===data.action){h.hold='';await new Promise(resolve=>{h.release=resolve})}
      if(h.failAfter===data.action){h.failAfter='';throw new Error('network response lost')}
      return{result}
    }}}
  global.wx=wx
  for(const file of Object.keys(require.cache))if(file.startsWith(path.join(root,'services')+path.sep))delete require.cache[file]
  for(const name of ['user','trips','entries','cache'])h[name]=require(path.join(root,'services',name))
  await h.user.me()
  h.create=name=>h.trips.create({name,city:'江门',startDate:'2026-11-18',days:[{items:[{name:'长堤',spotId:'changdi',period:'上午',durationMinutes:null,note:'原备注'}]}]},'create-flow-'+(++sequence))
  h.page=file=>{
    const filename=path.join(root,'pages',file);let definition
    vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx,require:name=>require(path.resolve(path.dirname(filename),name))})
    return Object.assign({},definition,{data:structuredClone(definition.data),setData(value){for(const [key,v] of Object.entries(value)){const parts=key.split('.');let obj=this.data;for(const part of parts.slice(0,-1))obj=obj[part];obj[parts.at(-1)]=v}}})
  }
  return h
}
const settle=()=>new Promise(resolve=>setImmediate(resolve))

test('route history confirms restore, replays a lost response, and refreshes stale previews',async()=>{
  const h=await setup(),first=await h.create('旧行程'),p=h.page('cloud-trip/cloud-trip.js')
  const changed=await h.trips.update(first,{...h.trips.routeOf(first),name:'当前行程'},'history-change-001')
  p.onLoad({id:first.id});await p.load()
  await p.openHistory();assert.equal(p.data.historyItems[0].version,1)
  await p.previewVersion(event({version:1}))
  assert.equal(p.data.historyPreview.route.name,'旧行程')
  assert.equal(p.data.historyPreview.currentRoute.name,'当前行程')
  p.confirmRestore();await h.modals.at(-1).success({confirm:false})
  assert.equal(h.calls.filter(x=>x.action==='trip.restore').length,0)
  h.failAfter='trip.restore'
  p.confirmRestore();await h.modals.at(-1).success({confirm:true})
  assert.equal(p.data.trip.name,'当前行程')
  assert.equal((await h.direct('trip.get',{id:first.id})).name,'旧行程')
  await p.retryRestore()
  assert.equal(p.data.trip.name,'旧行程')
  assert.equal(p.data.trip.version,changed.version+1)
  assert.equal(h.cache.get(first.id).version,p.data.trip.version)
  const writes=h.calls.filter(x=>x.action==='trip.restore')
  assert.equal(writes.length,2)
  assert.equal(writes[0].requestId,writes[1].requestId)
  await p.previewVersion(event({version:2}))
  await h.trips.update(p.data.trip,{...h.trips.routeOf(p.data.trip),name:'他端行程'},'history-change-002')
  p.confirmRestore();await h.modals.at(-1).success({confirm:true})
  assert.equal(p.data.trip.name,'他端行程')
  assert.equal(p.data.historyPreview,null)
  assert.ok(p.data.historyError)
  p.closeHistory();h.offline=true;await p.load()
  const reads=h.calls.length
  await p.openHistory()
  assert.equal(h.calls.length,reads)
})

test('owned pagination uses 20 rows, offline more replaces the list, and authoritative page ranges remove deleted cache entries',async()=>{
  const h=await setup(),trips=[]
  for(let i=0;i<25;i++)trips.push(await h.create('行程'+i))
  await h.direct('trip.create',{name:'其他账号',city:'江门',startDate:'2026-11-18',days:[{items:[]}]},'bob')
  const p=h.page('trips/trips.js');await p.load()
  assert.equal(p.data.items.length,20);assert.equal(p.data.items[0].id,trips[24].id)
  assert.equal(h.calls.filter(c=>c.action==='trip.list').at(-1).data.limit,20)
  h.offline=true;await p.load(event({more:true}))
  assert.equal(p.data.offline,true);assert.equal(p.data.items.length,25);assert.equal(new Set(p.data.items.map(t=>t.id)).size,25)
  p.setData({scope:'shared'});await p.load();assert.equal(p.data.items.length,0);assert.match(p.data.error,/网络/)
  h.offline=false;p.setData({scope:'owned'})
  await h.direct('trip.delete',{id:trips[24].id,expectedVersion:1})
  await h.direct('trip.delete',{id:trips[0].id,expectedVersion:1})
  await p.load();assert.equal(h.cache.get(trips[24].id),undefined)
  assert.ok(h.cache.get(trips[0].id),'a later page has not been checked yet')
  await p.load(event({more:true}));assert.equal(p.data.items.length,23);assert.equal(h.cache.get(trips[0].id),undefined)
  h.offline=true;await p.load();assert.equal(p.data.items.length,23)
  assert.equal(p.data.items.some(t=>t.id===trips[24].id||t.id===trips[0].id),false)
})

test('list reconciliation preserves writes made while the response is in flight and retains packing caches for returned trips',async()=>{
  const h=await setup()
  h.hold='trip.list';const listing=h.trips.list('owned');await settle()
  const trip=await h.create('列表读取期间新增')
  h.release();await listing;assert.equal(h.cache.get(trip.id).name,trip.name)
  await h.entries.write('packing','create',{tripId:trip.id,entry:{group:'常用',name:'水壶',checked:false}},'create-packing-flow')
  const current=(await h.trips.get(trip.id)).trip
  await h.entries.list('packing',current);await h.trips.list('owned')
  assert.equal(h.cache.get(trip.id)._modules.packing.items[0].name,'水壶')
})

for(const action of ['trip.get','trip.list','packing.list','trip.update'])test('a late '+action+' response cannot restore a locally deleted offline cache',async()=>{
  const h=await setup(),trip=await h.create('将删除')
  h.hold=action
  const pending=action==='trip.get'?h.trips.get(trip.id):action==='trip.list'?h.trips.list('owned'):
    action==='packing.list'?h.entries.list('packing',trip):h.trips.update(trip,{...h.trips.routeOf(trip),name:'更新后删除'},'late-update-flow')
  await settle();assert.equal(typeof h.release,'function')
  const latest=await h.direct('trip.get',{id:trip.id})
  await h.trips.remove(latest,'delete-held-flow')
  assert.equal(h.cache.get(trip.id),undefined)
  h.release();await pending;assert.equal(h.cache.get(trip.id),undefined)
  h.offline=true;await assert.rejects(h.trips.get(trip.id),{code:'NETWORK_ERROR'})
})

test('a denied write evicts the route and older responses cannot roll back a newer cached version',async()=>{
  const h=await setup(),trip=await h.create('旧缓存')
  h.hold='trip.get';const old=h.trips.get(trip.id);await settle()
  await h.trips.update(trip,{...h.trips.routeOf(trip),name:'新版本'},'new-version-flow')
  h.release();await old;assert.equal(h.cache.get(trip.id).name,'新版本')
  const current=await h.direct('trip.get',{id:trip.id})
  await h.direct('trip.delete',{id:trip.id,expectedVersion:current.version})
  await assert.rejects(h.trips.update(current,h.trips.routeOf(current),'denied-update-flow'),{code:'NOT_FOUND'})
  h.offline=true;await assert.rejects(h.trips.get(trip.id),{code:'NETWORK_ERROR'})
})

test('route page edits persist only on save, preserve moved stop details and keep viewers and offline owners read-only',async()=>{
  const h=await setup(),trip=await h.create('原行程'),p=h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id});await p.load();p.edit();p.field(field('name','取消的名称'));p.cancelEdit()
  assert.equal((await h.direct('trip.get',{id:trip.id})).name,'原行程')
  p.edit();p.chooseSpot(event({di:0}));p.cancelEdit();h.sheets.at(-1).success({tapIndex:3});assert.equal(p.data.form,null)
  p.edit();p.addSpot(event({di:0}));p.cancelEdit();h.modals.at(-1).success({confirm:true,content:'过期输入'});assert.equal(p.data.form,null)
  p.edit();p.field(field('name','修改的行程'));p.field(field('city','江门市'));p.field(field('startDate','2026-12-31'));p.field(field('note','私人备注'))
  p.budgetField({detail:{value:'123.45'}});p.addDay();p.addDay();p.removeDay(event({di:2}))
  p.chooseSpot(event({di:0}));h.sheets.at(-1).success({tapIndex:3})
  p.spotField({...event({di:0,si:1,field:'period'}),detail:{value:1}})
  p.spotField({...event({di:0,si:1,field:'durationMinutes'}),detail:{value:'45'}})
  p.spotField({...event({di:0,si:1,field:'note'}),detail:{value:'陈皮文化体验'}})
  p.moveSpot(event({di:0,si:1,step:-1}));p.moveDay({...event({di:0,si:0}),detail:{value:1}})
  p.addSpot(event({di:1}));h.modals.at(-1).success({confirm:true,content:'自定义地点'})
  p.addSpot(event({di:1}));h.modals.at(-1).success({confirm:true,content:'稍后移除'})
  p.removeSpot(event({di:1,si:2}))
  assert.equal((await h.direct('trip.get',{id:trip.id})).name,'原行程')
  await p.save();await p.load()
  assert.equal(p.data.trip.name,'修改的行程');assert.equal(p.data.trip.city,'江门市');assert.equal(p.data.endDate,'2027-01-01')
  assert.equal(p.data.trip.budgetCents,12345);assert.equal(p.data.trip.note,'私人备注')
  const moved=p.data.trip.days[1].items[0]
  assert.equal(moved.spotId,'chencun');assert.equal(moved.period,'下午');assert.equal(moved.durationMinutes,45);assert.equal(moved.note,'陈皮文化体验')
  assert.equal(p.data.trip.days[1].items[1].name,'自定义地点')
  assert.ok(p.data.viewDays[0].groups[0].items[0].durationLabel)
  h.offline=true;await p.load();assert.equal(p.data.offline,true);p.edit();assert.equal(p.data.editing,false)
  h.offline=false;const invite=await h.direct('invite.create',{tripId:trip.id})
  await h.direct('invite.accept',{token:invite.token},'bob');h.actor='bob';await h.user.me(true)
  const viewer=h.page('cloud-trip/cloud-trip.js');viewer.onLoad({id:trip.id});await viewer.load();viewer.edit()
  assert.equal(viewer.data.trip.role,'viewer');assert.equal(viewer.data.editing,false);assert.equal('note' in viewer.data.trip,false);assert.equal('budgetCents' in viewer.data.trip,false)
  assert.equal(h.cache.get(trip.id),undefined)
})

test('delete confirmation is required and a completed deletion cannot navigate from a different page',async()=>{
  const h=await setup(),trip=await h.create('删除确认'),p=h.page('cloud-trip/cloud-trip.js')
  const invite=await h.direct('invite.create',{tripId:trip.id})
  await h.direct('invite.accept',{token:invite.token},'bob')
  assert.equal((await h.direct('trip.list',{scope:'shared'},'bob')).items[0].id,trip.id)
  p.onLoad({id:trip.id});await p.load();p.remove();h.modals.at(-1).success({confirm:false})
  assert.equal((await h.direct('trip.list')).items.length,1)
  h.hold='trip.delete';p.remove();const remove=p.confirmRemove.bind(p);let pending
  p.confirmRemove=()=>{pending=remove();return pending}
  h.modals.at(-1).success({confirm:true});await settle();await p.confirmRemove()
  assert.equal(h.calls.filter(c=>c.action==='trip.delete').length,1)
  p.onHide();h.release();await pending
  assert.equal(h.navigation.length,0);assert.equal(h.cache.get(trip.id),undefined);assert.equal((await h.direct('trip.list')).items.length,0)
  p.onShow();assert.equal(h.navigation.at(-1),'/pages/trips/trips')
  assert.equal((await h.direct('trip.list',{scope:'shared'},'bob')).items.length,0)
  h.actor='bob';await h.user.me(true);await assert.rejects(h.trips.get(trip.id),{code:'NOT_FOUND'})
})

for(const action of ['trip.update','trip.delete'])test('a completed '+action+' does not touch an unloaded page or navigate away from the current page',async()=>{
  const h=await setup(),trip=await h.create('离页操作'),p=h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id});await p.load();h.hold=action
  if(action==='trip.update'){p.edit();p.field(field('name','后台确认的名称'))}
  const pending=action==='trip.update'?p.save():p.confirmRemove()
  await settle();p.onUnload();p.setData=()=>{throw new Error('unloaded page was updated')}
  h.release();await pending;assert.equal(h.navigation.length,0);assert.equal(h.toasts.length,0)
})

test('a save failure received in the background keeps its draft and error for a same-request retry on return',async()=>{
  const h=await setup(),trip=await h.create('后台失败'),p=h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id});await p.load();p.edit();p.field(field('name','保留草稿'))
  h.hold='trip.update';h.failAfter='trip.update';const pending=p.save();await settle()
  p.onHide();h.release();await pending
  assert.equal(h.modals.length,0);assert.match(p.data.mutationError,/保存结果未确认/);assert.equal(p.data.form.name,'保留草稿')
  const id=p.pendingMutation.id;p.onShow();await p.save()
  assert.equal(h.calls.filter(c=>c.action==='trip.update').at(-1).requestId,id)
  assert.equal(p.data.trip.name,'保留草稿');assert.equal(p.data.trip.version,2);assert.equal(p.data.mutationError,'')
})

test('returning after a background conflict loads the latest route while preserving the unsaved form',async()=>{
  const h=await setup(),trip=await h.create('旧路线'),p=h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id});await p.load();p.edit();p.field(field('name','本机未保存草稿'))
  await h.direct('trip.update',{id:trip.id,expectedVersion:1,route:{...h.trips.routeOf(trip),name:'云端新路线'}})
  h.hold='trip.update';const pending=p.save();await settle();p.onHide();h.release();await pending
  assert.equal(p.data.conflict,true);assert.equal(h.modals.length,0)
  await p.onShow();assert.equal(p.data.trip.name,'云端新路线');assert.equal(p.data.form.name,'本机未保存草稿')
  assert.equal(p.data.trip.version,2)
})
