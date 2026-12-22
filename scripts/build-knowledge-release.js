// Offline only: prints an admin publication payload; never calls cloud APIs.
// node scripts/build-knowledge-release.js <current-version-or-null>
const {build}=require('./prepare-knowledge')
const {definitions}=require('../cloudfunctions/api/shared/plan-rules')
function payload(expectedVersion){
 if(expectedVersion!=='null'&&!/^[a-f0-9]{64}$/.test(expectedVersion||''))throw new Error('Expected current version (64 hex) or null')
 const {spots,pois}=JSON.parse(build())
 return {knowledge:{spots,pois,rules:definitions()},expectedVersion:expectedVersion==='null'?null:expectedVersion}
}
if(require.main===module){
 try{process.stdout.write(JSON.stringify(payload(process.argv[2]),null,2)+'\n')}
 catch(error){console.error(error.message);process.exitCode=1}
}
module.exports={payload}
