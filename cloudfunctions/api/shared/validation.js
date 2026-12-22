function fail(code) { const e = new Error(code); e.safeCode = code; throw e }
function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !Object.keys(value).every(k=>keys.includes(k))) fail('INVALID_INPUT')
}
function text(value, max, min = 1) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max || /[\u0000-\u001f]/.test(value)) fail('INVALID_INPUT')
  return value.trim()
}
function integer(value,min,max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail('INVALID_INPUT')
  return value
}
function requestToken(value) {
  const token=text(value,80,8)
  if(!/^[a-zA-Z0-9_-]+$/.test(token))fail('INVALID_INPUT')
  return token
}
function dateInput(value) {
  const startDate = text(value,10,10)
  if (!/^20\d\d-\d\d-\d\d$/.test(startDate)) fail('INVALID_INPUT')
  const timestamp = Date.parse(startDate+'T00:00:00Z')
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0,10) !== startDate) fail('INVALID_INPUT')
  return startDate
}
function routeInput(value, spotIds, poiIds) {
  object(value,['name','city','startDate','days','budgetCents','note','routeSchema'])
  if(value.routeSchema!==undefined&&value.routeSchema!==2)fail('INVALID_INPUT')
  const name = text(value.name,60), city = text(value.city,40)
  const startDate = dateInput(value.startDate)
  const timestamp = Date.parse(startDate+'T00:00:00Z')
  if (!Array.isArray(value.days) || value.days.length < 1 || value.days.length > 30) fail('INVALID_INPUT')
  let count = 0
  const days = value.days.map((day,i) => {
    object(day,['items','routeEndpoints','localFoodIds'])
    if (!Array.isArray(day.items) || day.items.length > 100) fail('INVALID_INPUT')
    count += day.items.length
    const extras={}
    if(day.routeEndpoints!==undefined){
      object(day.routeEndpoints,['origin','destination'])
      extras.routeEndpoints={}
      for(const key of ['origin','destination'])if(day.routeEndpoints[key]!==undefined){
        const endpoint=day.routeEndpoints[key]
        object(endpoint,['name','kind','place'])
        if(!['hotel','custom'].includes(endpoint.kind))fail('INVALID_INPUT')
        extras.routeEndpoints[key]={name:text(endpoint.name,80),kind:endpoint.kind,place:userPlace(endpoint.place)}
        count++
      }
    }
    if(day.localFoodIds!==undefined){
      if(!Array.isArray(day.localFoodIds)||day.localFoodIds.length>20)fail('INVALID_INPUT')
      extras.localFoodIds=[...new Set(day.localFoodIds.map(id=>text(id,80)))]
    }
    return { date:new Date(timestamp+i*86400000).toISOString().slice(0,10),...extras,items:day.items.map(item=>{
      object(item,['name','spotId','poiId','note','period','durationMinutes','kind','place','meal','plannedArrival'])
      const spotId = item.spotId ? text(item.spotId,80) : ''
      if (spotId && !spotIds.has(spotId)) fail('INVALID_INPUT')
      const period = item.period === undefined ? '未定' : item.period
      if (!['上午','下午','晚上','未定'].includes(period) && !(item.kind==='restaurant' && period==='中午')) fail('INVALID_INPUT')
      const durationMinutes = item.durationMinutes == null || item.durationMinutes === '' ? null : integer(item.durationMinutes,1,1440)
      const stopName = text(item.name,80)
      const poiId=item.poiId===undefined?undefined:text(item.poiId,80)
      if(poiId&&(poiIds?.get(poiId)!==stopName||(spotId&&spotId!==poiId)||(!spotId&&spotIds.has(poiId))))fail('INVALID_INPUT')
      const stop={ name:stopName,spotId,note:item.note ? text(item.note,500) : '',period,durationMinutes }
      if(poiId)stop.poiId=poiId
      if(item.kind!==undefined){
        if(!['spot','restaurant','hotel','custom'].includes(item.kind))fail('INVALID_INPUT')
        stop.kind=item.kind
      }
      if(item.place!==undefined){
        if(spotId||poiId||!['restaurant','hotel','custom'].includes(item.kind))fail('INVALID_INPUT')
        stop.place=userPlace(item.place)
      }
      if(['restaurant','hotel'].includes(item.kind)&&!stop.place)fail('INVALID_INPUT')
      if(item.meal!==undefined){
        if(item.kind!=='restaurant'||!['breakfast','lunch','dinner','other'].includes(item.meal))fail('INVALID_INPUT')
        stop.meal=item.meal
      }
      if(item.plannedArrival!==undefined&&item.plannedArrival!==''){
        if(typeof item.plannedArrival!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(item.plannedArrival))fail('INVALID_INPUT')
        stop.plannedArrival=item.plannedArrival
      }
      return stop
    }) }
  })
  if (count > 100) fail('INVALID_INPUT')
  const route = { name,city,startDate,days }
  if(value.routeSchema===2||days.some(d=>d.routeEndpoints||d.localFoodIds||d.items.some(s=>s.kind||s.place||s.plannedArrival)))route.routeSchema=2
  if (value.budgetCents !== undefined) route.budgetCents = integer(value.budgetCents,0,100000000)
  if (value.note !== undefined) route.note = value.note === '' ? '' : text(value.note,1000)
  return route
}
function userPlace(value){
  object(value,['address','location','source','providerPoiId'])
  if(value.source!=='user-confirmed')fail('INVALID_INPUT')
  return {address:value.address===''?'':text(value.address,200),location:require('./maps-input').coordinate(value.location),source:'user-confirmed',
    ...(value.providerPoiId!==undefined?{providerPoiId:text(value.providerPoiId,80)}:{})}
}
module.exports = { fail,object,text,integer,dateInput,routeInput,requestToken,userPlace }
