const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const context={APPID:'app',OPENID:'private-identity'}
const event={action:'chat.send',requestId:'diagnostic-request',data:{intent:'ask',version:0,message:'PRIVATE_QUESTION'}}

for(const category of ['region','opening'])test('plan '+category+' rejection keeps safe diagnostics and permits a fresh confirmed retry',async()=>{
  const records=[];let valid=false,calls=0
  const api=createApi({db:memory(),appId:'app',now:()=>1794844800000,
    model:async()=>{calls++;return JSON.stringify({kind:'answer',text:'PRIVATE_OUTPUT',refs:['changdi'],draft:{title:'PRIVATE_TITLE',span:.5,days:[{day:1,items:valid
      ?[{id:'changdi',period:'下午',durationMinutes:60,note:'参观'}]
      :category==='region'?[{id:'chencun',period:'下午',durationMinutes:60,note:'参观'}]
      :[{id:'changdi',period:'上午',durationMinutes:180,note:'参观'},{id:'qimingli',period:'上午',durationMinutes:180,note:'参观'}]}]}})},
    log:(...args)=>records.push(args)})
  const call=(action,data,requestId)=>api({action,data,requestId},context)
  const ready=await call('chat.send',{intent:'plan',message:'补充出游条件',conditions:{region:'蓬江区',span:0.5,startDate:null,transport:'drive'},version:0},'prepare-'+category)
  assert.equal(ready.ok,true,JSON.stringify(ready))
  const data={version:ready.data.version,summaryId:ready.data.planning.summaryId}
  const failed=await call('chat.plan',data,'reject-'+category)
  assert.equal(failed.error?.code,'AI_INVALID_OUTPUT',JSON.stringify(failed))
  assert.equal(calls,2)
  assert.deepEqual(records.map(row=>row[1]),[1,2].map(attempt=>({requestId:'reject-'+category,action:'chat.plan',stage:'validation',attempt,code:'AI_INVALID_OUTPUT',category})))
  assert.equal(JSON.stringify(records).includes('PRIVATE'),false)
  const history=await call('chat.history',{},'history-'+category)
  assert.equal(history.data.version,ready.data.version)
  assert.equal(history.data.messages.length,ready.data.messages.length)
  assert.equal(history.data.planning.status,'ready')
  valid=true
  const retry=await call('chat.plan',data,'retry-'+category)
  assert.equal(retry.ok,true,JSON.stringify(retry))
  assert.equal(retry.data.planning.status,'generated')
  assert.equal(calls,3)
  assert.equal(records.length,2)
})

test('failed validation records only safe request metadata for each of the two attempts',async()=>{
  const records=[]
  const api=createApi({db:memory(),appId:'app',model:async()=>JSON.stringify({kind:'answer',text:'PRIVATE_OUTPUT',refs:['PRIVATE_UNKNOWN_ID']}),log:(...args)=>records.push(args)})
  const result=await api(event,context)
  assert.equal(result.error.code,'AI_INVALID_OUTPUT')
  assert.equal(records.length,2)
  assert.deepEqual(records.map(row=>row[1]),[1,2].map(attempt=>({requestId:event.requestId,action:'chat.send',stage:'validation',attempt,code:'AI_INVALID_OUTPUT',category:'references'})))
  assert.equal(JSON.stringify(records).includes('PRIVATE'),false)
  assert.equal(JSON.stringify(records).includes('private-identity'),false)
  assert.deepEqual(Object.keys(result.error),['code'])
})

test('provider error details and untrusted categories never reach diagnostics',async()=>{
  const records=[]
  const api=createApi({db:memory(),appId:'app',model:async()=>{throw Object.assign(new Error('SECRET_KEY'),{safeCode:'AI_TIMEOUT',diagnosticCategory:'SECRET_ROUTE'})},log:(...args)=>records.push(args)})
  assert.equal((await api(event,context)).error.code,'AI_TIMEOUT')
  assert.deepEqual(records[0][1],{requestId:event.requestId,action:'chat.send',stage:'provider',attempt:1,code:'AI_TIMEOUT',category:'provider'})
  assert.equal(JSON.stringify(records).includes('SECRET'),false)
  assert.equal(records.length,1)
})

test('a diagnostic logger failure cannot prevent one repair and a successful answer',async()=>{
  let attempts=0
  const api=createApi({db:memory(),appId:'app',model:async()=>++attempts===1?'{}':JSON.stringify({kind:'answer',text:'长堤故事',refs:['changdi'],draft:null}),log:()=>{throw new Error('logger down')}})
  assert.equal((await api(event,context)).ok,true)
  assert.equal(attempts,2)
})
