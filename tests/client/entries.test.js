const {test}=require('node:test')
const assert=require('node:assert/strict')
const entries=require('../../miniprogram/services/entries')
const {PACKING_TEMPLATE}=require('../../miniprogram/utils/data')
test('money parser is exact and rejects invalid decimal representations',()=>{
  assert.equal(entries.cents('0.10')+entries.cents('0.20'),30)
  assert.equal(entries.cents('1000000'),100000000)
  for(const value of ['','0','-1','1.001','1e2','NaN','1000000.01'])assert.throws(()=>entries.cents(value),{code:'INVALID_INPUT'})
  assert.equal(PACKING_TEMPLATE.length,6)
  assert.equal(PACKING_TEMPLATE.reduce((n,g)=>n+g.items.length,0),30)
})

test('interrupted template import resumes with stable ids and keeps edited rows',async()=>{
  const seen=new Map(),storage=new Map();let calls=0,interrupt=true
  global.wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),removeStorageSync:k=>storage.delete(k),cloud:{callFunction:async({data})=>{
    if(data.action==='user.me')return{result:{ok:true,data:{id:'owner',displayName:'我'}}}
    calls++
    if(interrupt && calls===6)throw new Error('offline')
    if(!seen.has(data.requestId))seen.set(data.requestId,data.data.entry)
    return{result:{ok:true,data:{id:data.requestId,...seen.get(data.requestId)}}}
  }}}
  const trip={id:'a'.repeat(64),role:'owner'}
  await assert.rejects(entries.template(trip),{code:'NETWORK_ERROR'})
  assert.equal(seen.size,5)
  const first=[...seen.keys()][0];seen.get(first).checked=true
  interrupt=false;await entries.template(trip)
  assert.equal(seen.size,30);assert.equal(seen.get(first).checked,true)
  const cache=require('../../miniprogram/services/cache')
  cache.put({...trip,_modules:{packing:{items:[],summary:{count:0}}}})
  cache.put({...trip,name:'刷新路线'})
  assert.ok(cache.get(trip.id)._modules.packing)
})

test('bills stay online-only and legacy bill caches are removed without losing routes or packing',async()=>{
  const user=require('../../miniprogram/services/user'),cache=require('../../miniprogram/services/cache'),trips=require('../../miniprogram/services/trips')
  const storage=new Map(),trip={id:'private-trip',role:'owner',name:'保留路线'},packing={items:[{id:'p',name:'证件',checked:true}],summary:{count:1,checked:1}}
  global.wx={getStorageSync:k=>structuredClone(storage.get(k)),setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),removeStorageSync:k=>storage.delete(k),cloud:{callFunction:async()=>({result:{ok:true,data:{id:'owner'}}})}}
  await user.me()
  const key='gx_cloud_v1_'+user.current().id
  storage.set(key,{[trip.id]:{...trip,_modules:{bill:{items:[{note:'旧账单私密备注'}]},packing}}})
  wx.cloud.callFunction=async()=>{throw new Error('offline')}
  await assert.rejects(entries.list('bill',trip),{code:'NETWORK_ERROR'})
  assert.equal(JSON.stringify([...storage.values()]).includes('旧账单私密备注'),false)
  assert.equal((await trips.get(trip.id)).trip.name,'保留路线')
  assert.equal((await entries.list('packing',trip)).offline,true)
  assert.equal((await entries.list('packing',trip)).items[0].checked,true)
  wx.cloud.callFunction=async()=>({result:{ok:true,data:{items:[{id:'b',note:'新账单私密备注',amountCents:30}],summary:{totalCents:30},nextCursor:null}}})
  assert.equal((await entries.list('bill',trip)).items[0].amountCents,30)
  assert.equal(JSON.stringify([...storage.values()]).includes('新账单私密备注'),false)
  cache.put({...trip,_modules:{packing,bill:{items:[{note:'禁止间接写入'}]}}})
  assert.equal(cache.get(trip.id)._modules.bill,undefined)
  wx.cloud.callFunction=async()=>{throw new Error('offline')}
  await assert.rejects(entries.list('bill',trip),{code:'NETWORK_ERROR'})
  await assert.rejects(entries.list('packing',{...trip,role:'viewer'}),{code:'NETWORK_ERROR'})
})
