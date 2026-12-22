const local=require('../data/knowledge-version.js')
function compare(remote){
 const hash=remote?.contentHash
 const status=typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)?'unverified':hash===local.contentHash?'matched':'changed'
 return {status,localContentHash:local.contentHash,remoteContentHash:status==='unverified'?null:hash}
}
module.exports={compare}
