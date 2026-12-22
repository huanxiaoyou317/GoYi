// Local maintenance entry point. Run without --check-due to inspect the due queue.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const root=path.resolve(__dirname,'../knowledge-vault')
const digest=value=>crypto.createHash('sha256').update(value).digest('hex')
function entries(table){
  return table.split('\n').filter(line=>line.startsWith('| ')).slice(1).map(line=>{
    const [id,agency,url,placeId,field,frequency,due]=line.split('|').slice(1,-1).map(s=>s.trim())
    if(!id||!/^https:\/\//.test(url)||!['每日','每周','每季度'].includes(frequency)||!/^\d{4}-\d{2}-\d{2}$/.test(due))throw Error('无效巡检项 '+id)
    return {id,agency,url,placeId,field,frequency,due}
  })
}
function next(day,days){
  const date=new Date(day+'T00:00:00Z')
  date.setUTCDate(date.getUTCDate()+days)
  return date.toISOString().slice(0,10)
}
function normalize(html){
  return html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&nbsp;|\s+/g,' ').trim()
}
async function checkSources({table,history=[],day,fetchText,append}){
  const recent=new Map(history.map(r=>[r.url,r]))
  const groups=new Map()
  for(const row of entries(table)){
    if(!groups.has(row.url))groups.set(row.url,[])
    groups.get(row.url).push(row)
  }
  const due=[]
  for(const [url,rows] of groups){
    const prev=recent.get(url)
    if((prev?.due||rows.map(r=>r.due).sort()[0])>day)continue
    due.push({url,rows})
    if(!fetchText)continue
    let body
    try{body=normalize(await fetchText(url));if(!body)throw Error('empty')}
    catch{append({url,day,status:'unavailable',hash:prev?.hash||null,due:next(day,1)});continue}
    const hash=digest(body),changed=hash!==prev?.hash
    const days=Math.min(...rows.map(r=>({'每日':1,'每周':7,'每季度':90})[r.frequency]))
    append({url,day,hash,status:changed?'pending':'unchanged',due:next(day,days),
      ...(changed?{previousHash:prev?.hash||null,fields:rows.map(r=>[r.placeId,r.field]),body}:{})})
  }
  return due
}
async function main(){
  const table=fs.readFileSync(path.join(root,'watchlist.md'),'utf8')
  const log=path.join(root,'source-checks.md')
  const history=fs.existsSync(log)?fs.readFileSync(log,'utf8').split('\n').filter(s=>s.startsWith('{')).map(s=>JSON.parse(s)):[]
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())
  const apply=process.argv.includes('--check-due')
  const due=await checkSources({table,history,day,fetchText:apply?async url=>{
    const r=await fetch(url,{signal:AbortSignal.timeout(10000)})
    if(!r.ok)throw Error('HTTP '+r.status)
    return r.text()
  }:null,append:record=>{
    if(record.body){
      const id='revision-'+digest(record.url+record.hash).slice(0,24)
      const file=path.join(root,'raw',id+'.md')
      // Register the revision for editorial review. Do not publish page bodies as factual quotes.
      if(!fs.existsSync(file)){
        const data={kind:'source',id,title:'待复核的来源修订',url:record.url,accessedOn:record.day,contentHash:record.hash,excerpts:[]}
        fs.writeFileSync(file,'---\n'+JSON.stringify(data,null,2)+'\n---\n\n待编辑者核对的字段：'+record.fields.map(f=>f.join('/')).join('、')+'\n',{flag:'wx'})
      }
      delete record.body
      record.sourceId=id
    }
    fs.appendFileSync(log,JSON.stringify(record)+'\n')
  }})
  console.log(due.length+' 个来源到期')
  if(!apply)for(const r of due)console.log(r.url)
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1})
module.exports={checkSources}
