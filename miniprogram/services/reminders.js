const request=require('./request')
const user=require('./user')
async function list(){
  await user.me()
  let cursor='',items=[]
  do{const page=await request.call('reminder.list',{cursor,limit:20});items=items.concat(page.items);cursor=page.nextCursor}while(cursor)
  return items.sort((a,b)=>a.scheduledAt-b.scheduledAt||a.id.localeCompare(b.id))
}
async function write(op,data,id){await user.me();return request.call('reminder.'+op,data,id)}
function beijing(stamp){return new Date(stamp+8*3600000).toISOString().slice(0,16).replace('T',' ')}
function timestamp(date,time){
  if(!/^20\d\d-\d\d-\d\d$/.test(date)||!/^\d\d:\d\d$/.test(time))throw request.error('INVALID_INPUT')
  const stamp=Date.parse(date+'T'+time+':00+08:00')
  if(!Number.isFinite(stamp)||beijing(stamp)!==date+' '+time)throw request.error('INVALID_INPUT')
  return stamp
}
module.exports={list,write,beijing,timestamp}
