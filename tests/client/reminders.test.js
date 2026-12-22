const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const db=memory(),api=createApi({db,appId:'app'}),values=new Map()
let transport=async args=>({result:await api(args.data,{APPID:'app',OPENID:'alice'})})
global.wx={getStorageSync:k=>values.get(k)||'',setStorageSync:(k,v)=>values.set(k,v),removeStorageSync:k=>values.delete(k),getStorageInfoSync:()=>({keys:[...values.keys()]}),cloud:{callFunction:args=>transport(args)}}
const reminders=require('../../miniprogram/services/reminders')
const trips=require('../../miniprogram/services/trips')
test('Beijing input is independent of host timezone and rejects normalized invalid dates',()=>{
  const stamp=reminders.timestamp('2026-11-17','08:30')
  assert.equal(stamp,Date.UTC(2026,10,17,0,30))
  assert.equal(reminders.beijing(stamp),'2026-11-17 08:30')
  assert.equal(reminders.timestamp('2026-11-17','00:05'),Date.UTC(2026,10,16,16,5))
  for(const [date,time] of [['2026-02-30','08:00'],['2026-11-17','24:00'],['2026-11-17','8:30'],['bad','08:00']])
    assert.throws(()=>reminders.timestamp(date,time),{code:'INVALID_INPUT'})
})
test('actual reminder client persists against dispatcher, recovers response loss, and has no offline cache',async()=>{
  const trip=await trips.create({name:'自己的行程',city:'江门',startDate:'2026-11-18',days:[{items:[]}]},'memo-parent-trip')
  const data={tripId:trip.id,note:'收拾行李',scheduledAt:Date.now()+86400000}
  const direct=transport;let lost=false
  transport=async args=>{const response=await direct(args);if(args.data.action==='reminder.create'&&!lost){lost=true;throw new Error('network response lost')}return response}
  await assert.rejects(reminders.write('create',data,'memo-retry-request'),{code:'NETWORK_ERROR'})
  const saved=await reminders.write('create',data,'memo-retry-request')
  let rows=await reminders.list()
  assert.equal(rows.length,1);assert.equal(rows[0].id,saved.id);assert.equal(rows[0].notificationAvailable,false)
  await reminders.write('update',{id:saved.id,expectedVersion:1,enabled:false},'memo-disable-request')
  rows=await reminders.list();assert.equal(rows[0].status,'disabled')
  transport=async()=>{throw new Error('offline')}
  await assert.rejects(reminders.list(),{code:'NETWORK_ERROR'})
  assert.equal([...values.keys()].some(k=>k.includes('reminder')),false)
  transport=direct
  await reminders.write('delete',{id:saved.id,expectedVersion:2},'memo-remove-request')
  assert.equal((await reminders.list()).length,0)
})
