const REGIONS=['江门全市','蓬江区','江海区','新会区','台山市','开平市','鹤山市','恩平市']
const TRANSPORT={drive:'自驾',transit:'公共交通',walk:'步行',taxi:'打车',mixed:'混合出行'}
function tripSummary(answers){
  const t=answers&&answers.trip||{},conditions={restart:true},rows=[]
  if(REGIONS.includes(t.region)){conditions.region=t.region;rows.push({label:'游玩区域',value:t.region})}
  else rows.push({label:'游玩区域',value:'待和小Goo商量'})
  const span=Number(t.span)
  if([.5,1,2,3].includes(span)){conditions.span=span;rows.push({label:'游玩时长',value:span===.5?'半天':span+' 天'})}
  else rows.push({label:'游玩时长',value:'待补充'})
  if(/^20\d{2}-\d{2}-\d{2}$/.test(t.startDate||'')){conditions.startDate=t.startDate;rows.push({label:'出发日期',value:t.startDate})}
  else if(t.datePending===true){conditions.startDate=null;rows.push({label:'出发日期',value:'日期待定'})}
  else rows.push({label:'出发日期',value:'待补充'})
  if(TRANSPORT[t.transport]){conditions.transport=t.transport;rows.push({label:'交通方式',value:TRANSPORT[t.transport]})}
  else rows.push({label:'交通方式',value:'待补充'})
  const missing=['span','startDate','transport'].filter(k=>conditions[k]===undefined)
  const parts=['请重新规划一段江门旅行，参考我选择的旅行偏好']
  if(conditions.region)parts.push('游玩区域：'+conditions.region)
  if(conditions.span)parts.push('游玩时长：'+(span===.5?'半天':span+'天'))
  if(conditions.startDate!==undefined)parts.push(conditions.startDate===null?'日期待定':'出发日期：'+conditions.startDate)
  if(conditions.transport)parts.push('交通方式：'+TRANSPORT[conditions.transport])
  parts.push('请先帮我补齐未确定的条件，再让我确认需求后生成行程草稿。')
  return {conditions,rows,missing,message:parts.join('；')}
}
module.exports={tripSummary}
