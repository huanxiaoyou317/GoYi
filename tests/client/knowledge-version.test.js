const {test}=require('node:test')
const assert=require('node:assert/strict')
test('knowledge version comparison uses content hash and reports unknown or changed data honestly',()=>{
 const {compare}=require('../../miniprogram/services/knowledge')
 const local=require('../../miniprogram/data/knowledge-version.json')
 assert.equal(compare({contentHash:local.contentHash,knowledgeVersion:'different-release'}).status,'matched')
 assert.equal(compare({contentHash:'a'.repeat(64)}).status,'changed')
 assert.equal(compare({knowledgeVersion:local.version}).status,'unverified')
 assert.equal(compare({contentHash:'invalid'}).status,'unverified')
})

test('WeChat runtime modules do not require JSON files directly',()=>{
 const fs=require('node:fs'),path=require('node:path')
 const root=path.resolve(__dirname,'../../miniprogram')
 for(const file of fs.readdirSync(root,{recursive:true}).filter(f=>f.endsWith('.js'))){
   assert.doesNotMatch(fs.readFileSync(path.join(root,file),'utf8'),/require\s*\(\s*['"][^'"]+\.json['"]/,file)
 }
 assert.deepEqual(require('../../miniprogram/data/knowledge-version.js'),require('../../miniprogram/data/knowledge-version.json'))
})
