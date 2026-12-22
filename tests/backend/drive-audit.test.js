const test=require('node:test')
const assert=require('node:assert/strict')
const {auditDrive}=require('../../cloudfunctions/api/shared/drive-audit')
const {run,current}=require('../../cloudfunctions/api/shared/knowledge-context')
const {memory}=require('./memory')
const stop=(poiId,name,extra={})=>({poiId,name,period:'下午',durationMinutes:60,...extra})
const context=maps=>({db:memory(),userId:'driver',now:Date.now,maps})

test('Viking supplies sourced mainland access when the active release has no Taishan coordinates',async()=>{
  const calls=[],draft={conditions:{origin:'台山汽车总站'},days:[
    {day:1,items:[stop('meijiayuan','台山梅家大院')]},{day:2,items:[stop('chuanislands','上下川岛')]}]}
  const old={...current(),spots:[],pois:[]}
  const result=await run(old,()=>auditDrive(context(async(action,args)=>{
    assert.equal(action,'route.leg');calls.push(args);return {durationSeconds:2000}
  }),draft))
  assert.equal(calls.length,2)
  assert.deepEqual(calls[1].from,calls[0].to)
  assert.equal(calls[0].from.lat,22.263026)
  assert.equal(calls[1].to.lat,21.847562)
  assert.match(result.text,/跨日两站直达参考.*山咀港.*34分钟/)
  assert.match(result.text,/15分钟转场/)
  assert.match(result.text,/候船、乘船及岛上接驳/)
})

test('a missed appointment or unavailable route cannot be reported as feasible',async()=>{
  const first=stop('meijiayuan','台山梅家大院',{period:'上午',plannedArrival:'09:00'})
  const second=stop('shanzui-port','山咀港',{period:'上午',plannedArrival:'09:30'})
  const draft={days:[{day:1,items:[first,second,stop('unknown','未选餐馆')]}]}
  const report=await auditDrive(context(async()=>({durationSeconds:1200})),draft)
  assert.match(report.text,/排不下/)
  assert.match(report.text,/缺具体可导航点/)
  assert.ok(report.uncertainDays.has(1))
  const failed=await auditDrive(context(null),draft)
  assert.match(failed.text,/地图服务未配置/)
  assert.doesNotMatch(failed.text,/驾车约0分钟|可衔接/)
})
