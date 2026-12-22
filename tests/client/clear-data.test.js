const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const values=new Map()
let transport
// Run the actual client services against the actual dispatcher; only platform I/O is replaced.
global.wx={getStorageSync:k=>values.has(k)?structuredClone(values.get(k)):'',setStorageSync:(k,v)=>values.set(k,structuredClone(v)),removeStorageSync:k=>values.delete(k),getStorageInfoSync:()=>({keys:[...values.keys()]}),cloud:{callFunction:args=>transport(args)}}
const request=require('../../miniprogram/services/request')
const user=require('../../miniprogram/services/user')
const trips=require('../../miniprogram/services/trips')
const cache=require('../../miniprogram/services/cache')
const db=memory(),api=createApi({db,appId:'app',now:()=>1794844800000}),context={APPID:'app',OPENID:'owner'}
const route={name:'我的内容',city:'江门',startDate:'2026-11-18',days:[{items:[]}]}
const direct=async({data})=>({result:await api(data,context)})
test('full clear resumes a lost response, erases all local personal data and rejects a late cached response',async()=>{
  transport=direct
  const actor=await user.me(),trip=await trips.create(route,'before-clear-create')
  const memo=await request.call('reminder.create',{note:'云端备忘',scheduledAt:1794844800000+86400000},'before-clear-memo')
  values.set('quiz_answers',{who:'一家人'});values.set('blindbox_history',[{name:'长堤'}]);values.set('gx_reminders',[{text:'test'}]);values.set('jm_itineraries',[{}]);values.set('gx_import_v1_'+actor.id,[{}]);values.set('unrelated-setting',true)
  let release,clearCalls=0
  transport=async(args)=>{
    if(args.data.action==='trip.get')return new Promise(resolve=>{release=()=>resolve({result:{ok:true,data:trip}})})
    const response=await direct(args)
    if(args.data.action==='user.clear' && ++clearCalls===1)throw new Error('network response lost')
    return response
  }
  const late=trips.get(trip.id);await new Promise(resolve=>setImmediate(resolve))
  await assert.rejects(user.clear(),{code:'NETWORK_ERROR'})
  const marker=values.get('gx_clear_pending_v1');assert.ok(marker)
  assert.equal(cache.get(trip.id),undefined)
  assert.equal(values.has('quiz_answers'),false);assert.equal(values.has('blindbox_history'),false);assert.equal(values.has('gx_reminders'),false)
  await assert.rejects(trips.create(route,'during-clear-create'),{code:'DATA_CLEARING'})
  release();await assert.rejects(late,{code:'DATA_CLEARING'})
  transport=direct
  const fresh=await user.clear()
  assert.equal(fresh.epoch,1);assert.equal(fresh.clearing,false)
  assert.equal(values.has('gx_clear_pending_v1'),false);assert.equal(values.get('unrelated-setting'),true)
  assert.equal((await trips.list()).items.length,0)
  assert.equal((await request.call('reminder.list')).items.length,0)
  assert.equal((await db.get('reminders',memo.id)).clearTombstone,true)
  const newTrip=await trips.create(route,'after-clear-create')
  assert.equal(newTrip.role,'owner');assert.equal(cache.get(newTrip.id).name,'我的内容')
})
test('completed cleanup response loss during identity refresh keeps the old request for safe recovery',async()=>{
  let completed=false
  transport=async args=>{
    const response=await direct(args)
    if(args.data.action==='user.clear' && !response.result.data.pending)completed=true
    if(args.data.action==='user.me' && completed)throw new Error('offline')
    return response
  }
  await assert.rejects(user.clear(),{code:'NETWORK_ERROR'})
  const marker=values.get('gx_clear_pending_v1');assert.ok(marker)
  // A different device creates after completion; the original recovery must not erase it.
  const other=await api({action:'trip.create',data:route,epoch:2,requestId:'other-device-new-trip'},context)
  assert.equal(other.ok,true)
  transport=direct
  await user.clear()
  assert.equal((await trips.get(other.data.id)).trip.name,'我的内容')
})
