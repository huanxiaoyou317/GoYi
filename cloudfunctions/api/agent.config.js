// Static limits for one non-streaming Agent run. The lease must outlive the run.
const assert=require('node:assert/strict')
const config={
  perRound:3,runMs:45000,modelMs:15000,leaseMs:50000,
  viewBytes:32*1024,days:3,perDay:100,places:12,options:6,titleChars:60,noteChars:120,textChars:400
}
for(const [key,max] of Object.entries({perRound:5,runMs:49999,modelMs:15000,
  leaseMs:59999,viewBytes:32768,days:3,perDay:100,places:12,options:6,titleChars:60,noteChars:120,textChars:400})){
  assert(Number.isInteger(config[key])&&config[key]>0&&config[key]<=max,key)
}
assert(config.modelMs<=config.runMs&&config.runMs<config.leaseMs)
const str={type:'string'},num={type:'integer'}
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false})
const array=(items,maxItems)=>({type:'array',items,maxItems})
const pageLimit={...num,minimum:1,maximum:50}
const fields={
  'knowledge.search':obj({query:str,district:str,cat:{enum:['spot','food','traffic']},tags:array(str,10),limit:{...num,minimum:1,maximum:20}}),
  'knowledge.get':obj({ids:{...array({...str,minLength:1,maxLength:80},12),minItems:1}},['ids']),
  'knowledge.regions':obj({}),'rule.list':obj({}),
  'route.drive':obj({fromId:str,toId:str},['fromId','toId']),
  'trip.list':obj({cursor:str,limit:pageLimit}),'trip.get':obj({id:str},['id']),
  'bill.list':obj({tripId:str,cursor:str,limit:pageLimit},['tripId']),
  'packing.list':obj({tripId:str,cursor:str,limit:pageLimit},['tripId'])
}
const title={type:'string',maxLength:config.titleChars},note={type:'string',maxLength:config.noteChars}
const description={type:'string',maxLength:config.textChars}
const stop=obj({id:str,period:{enum:['上午','下午','晚上']},note,durationMinutes:{type:'integer',minimum:1,maximum:1440}},['id','period'])
const action=obj({kind:{enum:['save','add','remove','spot','trip']},tripId:str,day:num,index:num,id:str},['kind'])
const slots={
  plan:obj({title,description,days:array(array(stop,config.perDay),config.days),actions:array(action,12)},['days']),
  places:obj({title,description,ids:array(str,config.places),actions:array(action,12)},['ids']),
  trip:obj({tripId:str,description,actions:array(action,12)},['tripId']),
  clarify:obj({field:{enum:['span','transport','region']}},['field']),
  assist:obj({reason:{enum:['outside','duration','nearby','trip_lookup']}},['reason']),
  refuse:obj({reason:{enum:['unauthorized','unsafe','fabrication']}},['reason'])
}
const tool=(name,description,parameters)=>({type:'function',function:{name,description,parameters}})
// Provider function names use underscores. Only names in this table map to actions.
const names=Object.freeze(Object.fromEntries(Object.keys(fields).map(key=>[key.replace('.','_'),key])))
const descriptions={
  'knowledge.search':'按区域、分类或关键词找候选点，返回摘要和 ID。推荐或排程前用 knowledge_get 取详情。',
  'knowledge.get':'批量读取候选 ID 的事实、来源和缺失字段。多站规划可一次读齐候选。',
  'knowledge.regions':'查看知识库覆盖的区市及条目数。条目数包括非景点资料。',
  'rule.list':'查询当前知识版本的规划规则、适用条件和参数。',
  'route.drive':'用两个有来源坐标的知识点 ID 估算单向车程。未核实路段保留未知。估算仅供本次选点，不写入草稿。',
  'trip.list':'分页列出本人创建的行程，供用户查找行程 ID。',
  'trip.get':'用行程 ID 读取本人创建的行程详情。指定行程查不到时用 assist/trip_lookup 给出下一步。',
  'bill.list':'用本人行程的 tripId 分页读取账单和汇总。',
  'packing.list':'用本人行程的 tripId 分页读取清单和勾选统计。'
}
const tools=Object.entries(names).map(([name,key])=>tool(name,descriptions[key],fields[key]))
tools.push(tool('submit_view','单独调用以提交一个布局。确认规划用 plan，days 引用本轮已读的点位 ID；用户指定的时长优先，其次采用景点推荐时长。无资料时 durationMinutes 填 60 至 180 分钟。可选说明遇到事实校验错误时删去无依据的地名或数字再提交。周边替代用 assist/nearby。正式保存由用户确认。',{
  type:'object',oneOf:Object.entries(slots).map(([layout,schema])=>obj({layout:{const:layout},slots:schema},['layout','slots']))
}))
module.exports=Object.freeze({...config,names,tools,slots})
