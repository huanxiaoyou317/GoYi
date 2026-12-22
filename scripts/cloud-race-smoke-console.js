// 只在本人小程序调试器的 Console 里运行；不打印密钥或账号标识，只创建并删除自己的合成行程。
// 用同一个 expectedVersion 并发发起 N 次 trip.update：只能有一个成功，其余必须全部是 CONFLICT，
// 出现 INTERNAL_ERROR 就说明事务冲突没有映射过来（旧版本的故障）。
;(async()=>{
  const tag='race_'+Date.now(),N=8
  let seq=0,epoch=0,trip
  const raw=async(action,data={})=>{
    const response=await wx.cloud.callFunction({name:'api',data:{action,data,epoch,requestId:tag+'_'+(++seq)}})
    return response.result
  }
  const call=async(action,data)=>{const result=await raw(action,data);if(!result.ok)throw new Error(action+':'+result.error.code);return result.data}
  const route=i=>({name:'并发验收_'+tag+(i===undefined?'':'#'+i),city:'江门',startDate:'2026-11-17',days:[{items:[{name:'并发验收地点'}]}]})
  try{
    const user=await call('user.me');epoch=user.epoch||0
    if(user.clearing)throw new Error('Account clearing; stop smoke')
    trip=await call('trip.create',route())
    const version=trip.version
    const results=await Promise.all(Array.from({length:N},(_,i)=>raw('trip.update',{id:trip.id,expectedVersion:version,route:route(i)})))
    const ok=results.filter(r=>r.ok).length
    const codes=results.filter(r=>!r.ok).map(r=>r.error.code)
    const conflict=codes.filter(c=>c==='CONFLICT').length
    const internal=codes.filter(c=>c==='INTERNAL_ERROR').length
    console.log('CLOUD_RACE_SMOKE',JSON.stringify({ok,conflict,internal,codes,pass:ok===1&&conflict===N-1&&internal===0}))
  }finally{
    if(trip){const current=await raw('trip.get',{id:trip.id});if(current.ok)await call('trip.delete',{id:trip.id,expectedVersion:current.data.version})}
  }
})().catch(error=>console.log('CLOUD_RACE_SMOKE_ERROR',error.message))
