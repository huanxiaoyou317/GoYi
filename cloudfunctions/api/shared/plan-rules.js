// Declarative planning policy, not verified opening hours or accessibility facts.
const rules=require('../viking-catalogue.json')
  .filter(row=>row.kind==='rule'&&row.type)
  .map(({kind,uri,body,...rule})=>rule)
const active=()=>require('./knowledge-context').current().rules||rules
// Old published snapshots carry a station count. Do not reintroduce it on rollback.
const capacity=rules.find(r=>r.id==='day-capacity')
const effective=r=>r.id===capacity.id&&!r.params.normal?capacity:r
const params=id=>effective(active().find(rule=>rule.id===id)).params
const windows=()=>params('day-capacity')
function allowsVisit(point,period,prefs={}){
  return !params('visit-category').excludedCategories.includes(point.cat)&&
    !(prefs.lowWalking&&point.planning?.avoidLowWalking)&&
    !(point.planning?.excludedPeriods||[]).includes(period)
}
function allowsDay(items,prefs={},dailyMax){
  const late=params('late-start')
  return (!dailyMax||items.length<=dailyMax)&&
    (!prefs.lateStart||items.filter(p=>p.period===late.period).length<=late.max)&&
    (!prefs.sameDistrict||new Set(items.map(p=>p.district)).size<=params('same-district').maxDistricts)
}
function allowsHalfDay(items,span){
  return span!==.5||new Set(items.map(p=>p.period)).size<=params('half-day').maxPeriods
}
function preferenceScore(point,prefs){
  const theme=params('theme-score')
  return theme.interests.filter(interest=>prefs.interests?.includes(interest)&&point.planning?.interests?.includes(interest))
    .reduce((score,interest)=>score+theme.weight*(prefs.interestWeights?.[interest]??100)/100,0)
}
module.exports={allowsVisit,allowsDay,allowsHalfDay,preferenceScore,windows,list:()=>structuredClone(active().map(effective)),definitions:()=>structuredClone(rules)}
