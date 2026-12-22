const fs=require('node:fs'),path=require('node:path')
const {resource,policy}=require('../cloudfunctions/api/shared/viking-reader')
const root=path.resolve(__dirname,'../knowledge-vault')
const check=process.argv.includes('--check')
const readText=file=>fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n')
function output(file,body){
  if(fs.existsSync(file)&&readText(file)===body)return
  if(check)throw Error('知识库生成文件过期 '+file)
  fs.writeFileSync(file,body)
}
const {records,reader}=require('./vault-source').readVault()
const outputs=require('./prepare-knowledge').artifacts(records)
for(const item of records.filter(r=>['place','work'].includes(r.kind))){
  const links=reader.relations('filmed_at',item.kind==='place'?{placeId:item.id}:{workId:item.id}).items
    .filter(r=>r.status==='verified').map(r=>records.find(x=>x.id===(item.kind==='place'?r.workId:r.placeId)))
  const file=path.join(root,'wiki',item.uri.slice(resource.length))
  const original=readText(file).split('\n<!-- generated:relations -->')[0].trimEnd()
  output(file,original+'\n\n<!-- generated:relations -->\n核准关联：'+(links.map(x=>x.title||x.name).join('、')||'暂无')+'\n')
}
function render(uri,dir){
  const rows=reader.read(uri,'L1')
  output(path.join(dir,'.abstract.md'),reader.read(uri,'L0')+'\n')
  output(path.join(dir,'.overview.md'),rows.map(row=>'- '+row.title+' · '+row.uri).join('\n')+'\n')
  for(const row of rows.filter(r=>r.uri.endsWith('/')))render(row.uri,path.join(dir,row.uri.split('/').at(-2)))
}
for(const uri of reader.ls(resource).filter(u=>u!==resource+'raw/'))render(uri,path.join(root,'wiki',uri.slice(resource.length)))
render(policy,path.join(root,'wiki/rules'))
render(resource+'raw/',path.join(root,'raw'))
output(path.join(root,'index.md'),'# Go邑条目索引\n\n'+records.map(r=>'- '+r.kind+' · '+(r.name||r.title||r.id)+' · '+r.uri).join('\n')+'\n')
output(path.resolve(root,'../cloudfunctions/api/viking-catalogue.json'),JSON.stringify(records,null,2)+'\n')
for(const [file,body] of outputs)output(file,body)
