const TRANSPORT_NAME={drive:'自驾',transit:'公共交通',walk:'步行',taxi:'打车',mixed:'混合出行'}
const OPENING={within_window:'开放时段内',unverified:'开放时间待核实',conflict:'与开放时间冲突'}
const KIND_NAME={restaurant:'餐厅',hotel:'酒店',custom:'自定义地点'}
const MEAL_NAME={breakfast:'早餐',lunch:'午餐',dinner:'晚餐',other:'加餐/茶点'}

function placeMeta(item){
  const isUserPlace=Boolean(item&&(item.place||['restaurant','hotel','custom'].includes(item.kind)))
  return {
    isUserPlace,
    kindLabel:item&&KIND_NAME[item.kind]||'',
    mealLabel:item&&item.kind==='restaurant'?(MEAL_NAME[item.meal]||''):'',
    addressText:item&&item.place&&item.place.address||'',
    plannedArrivalText:item&&item.plannedArrival?'计划到店 '+item.plannedArrival+'（仅个人记录，未核实营业或预约）':''
  }
}

function formatSpot(item,itemIndex,schedule){
  const meta=placeMeta(item)
  if(!schedule)return {...item,...meta,seq:itemIndex,hasSchedule:false,timeText:'',openText:'',openClass:'',openNote:'',legText:''}
  const visits=schedule.visits||[],legs=schedule.legs||[]
  const v=visits.find(x=>x.itemIndex===itemIndex),l=legs.find(x=>x.to&&x.to.itemIndex===itemIndex)
  let legText=''
  if(l){
    const name=TRANSPORT_NAME[l.transport]||'交通',from=l.from&&l.from.kind==='origin'?'出发地 → ':'上一站 → '
    legText=l.status==='verified'&&l.estimatedMinutes!=null
      ? from+name+' 约 '+l.estimatedMinutes+' 分钟'+(l.transfer?' · '+l.transfer:'')+(l.source&&l.source.label?'（'+l.source.label+'）':'')
      : from+name+'耗时待核实'
  }
  if(meta.isUserPlace){
    return {...item,...meta,seq:itemIndex,hasSchedule:false,timeText:'',openText:'',openClass:'',openNote:'',legText}
  }
  return {
    ...item,
    ...meta,
    seq:itemIndex,
    hasSchedule:true,
    timeText:v&&v.startsAt&&v.endsAt?v.startsAt+'-'+v.endsAt:v&&v.plannedStart?'预计 '+v.plannedStart+'-'+v.plannedEnd:'时间待核实',
    openText:v?OPENING[v.openingStatus]||'待核实':'待核实',
    openClass:v&&v.openingStatus?v.openingStatus:'unverified',
    openNote:v&&v.openingNote||'',
    legText
  }
}

module.exports={TRANSPORT_NAME,OPENING,KIND_NAME,MEAL_NAME,formatSpot}
