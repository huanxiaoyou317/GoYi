const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
let js=0,json=0
function visit(dir) {
  for (const name of fs.readdirSync(dir)) {
    if(name==='node_modules')continue
    const file=path.join(dir,name)
    if(fs.statSync(file).isDirectory())visit(file)
    else if(file.endsWith('.js')){execFileSync(process.execPath,['--check',file]);js++}
    else if(file.endsWith('.json')){JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));json++}
  }
}
for(const dir of ['cloudfunctions','miniprogram','tests'])visit(dir)
execFileSync(process.execPath,['scripts/build-knowledge-vault.js','--check'],{stdio:'inherit'})
console.log('Syntax OK: '+js+' JavaScript files, '+json+' JSON files')
