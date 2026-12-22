// Suggestions arrange a user-confirmed venue; they never choose a merchant or save a trip.
function suggest(trip,dayNumber,kind,habits){
 const day=trip.days[dayNumber-1],items=day.items,n=items.length
 const boundary=items.findIndex((item,i)=>i>0&&items[i-1].period==='上午'&&item.period==='下午')
 const gap=boundary>=0?boundary:Math.floor(n/2)
 let recommended,basis='default',reason
 if(kind==='restaurant'){
  const where=habits.mealPlacement
  const fallback=boundary>=0?boundary:n&&items.every(p=>p.period==='上午')?n:n&&items[0].period==='下午'?0:gap
  recommended={type:'insert',index:where==='before-visits'?0:where==='after-visits'?n:where==='between-visits'?gap:fallback}
  basis=where?'user-habit':'day-periods'
  reason=where==='before-visits'?'按先用餐再游览的习惯，建议放在首个地点之前。':
   where==='after-visits'?'按游览后用餐的习惯，建议放在当天地点之后。':'建议在当天游览安排的间隙用餐，位置仍可手动调整。'
 }else{
  const use=habits.hotelUse||'destination'
  recommended=use==='rest'?{type:'insert',index:gap}:{type:use}
  basis=habits.hotelUse?'user-habit':'default'
  reason=use==='origin'?'按从酒店出发的习惯，建议设为当天起点。':use==='rest'?
   '按途中回酒店休息的习惯，建议放在游览间隙。':'建议游览结束后到酒店，是否同时设为次日出发地由你确认。'
 }
 const alternatives=Array.from({length:n+1},(_,index)=>({type:'insert',index,label:index===0?'所有地点之前':items[index-1].name+'之后'+(index<n?'、'+items[index].name+'之前':'')}))
 if(kind==='hotel')alternatives.push({type:'origin',label:'当天出发地'},{type:'destination',label:'当天终点'})
 const count=trip.days.reduce((sum,d)=>sum+d.items.length+Number(!!d.routeEndpoints?.origin)+Number(!!d.routeEndpoints?.destination),0)
 const allowed=alternatives.filter(slot=>count<100||slot.type!=='insert'&&day.routeEndpoints?.[slot.type])
 if(!allowed.some(slot=>slot.type===recommended.type&&slot.index===recommended.index))recommended=null
 return {status:recommended?'suggested':'unavailable',...(recommended?{}:{reason:'TRIP_LOCATION_LIMIT'}),
  tripId:trip._id,tripVersion:trip.version,day:dayNumber,recommended,recommendedReason:reason,basis,
  alternatives:allowed,distanceCompared:false,requiresConfirmation:true,
  canCopyToNextDay:recommended?.type==='destination'&&dayNumber<trip.days.length,
  overwritesEndpoint:!!(recommended&&recommended.type!=='insert'&&day.routeEndpoints?.[recommended.type]),
  warnings:['这是按习惯与当天顺序提出的位置建议，未比较绕路距离；可确认后调用驾车路线工具预览。',
   '商家地址由用户提供，未核验营业、价格、餐位或房态。',
   ...(kind==='restaurant'&&items.some(p=>p.kind==='restaurant')?['当天已有餐厅安排，请确认新增还是替换，系统不会自动删除。']:[])]}
}
module.exports={suggest}
