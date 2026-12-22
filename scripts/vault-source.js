const fs=require('node:fs'),path=require('node:path')
const {createReader,resource,policy}=require('../cloudfunctions/api/shared/viking-reader')
const root=path.resolve(__dirname,'../knowledge-vault')
const readText=file=>fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n')
function scan(dir){
  return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1).flatMap(entry=>{
    const file=path.join(dir,entry.name)
    if(entry.name.startsWith('.'))return []
    if(entry.isDirectory())return scan(file)
    const match=readText(file).match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/)
    if(!match)throw Error('缺少文件头 '+file)
    const rel=path.relative(root,file).split(path.sep).join('/')
    const uri=rel.startsWith('wiki/rules/')?policy+path.basename(file):resource+rel.replace(/^wiki\//,'')
    return [{...JSON.parse(match[1]),uri,body:match[2].split('\n<!-- generated:relations -->')[0].trim()}]
  })
}
function readVault(){
  const records=[...scan(path.join(root,'wiki')),...scan(path.join(root,'raw'))]
  return {records,reader:createReader(records)}
}
module.exports={readVault}
