// Offline smoke only. All provider replies and coordinates below are synthetic.
// Usage: node scripts/maps-smoke.js. No environment keys are read and no network call occurs.
const assert=require('node:assert/strict')
const {createApi}=require('../cloudfunctions/api/core')
const {createTencentMaps}=require('../cloudfunctions/api/shared/tencent-maps')
const {memory}=require('../tests/backend/memory')
const from={lat:22.5,lng:113,coordinateSystem:'GCJ-02'},to={...from,lat:22.6}
async function run(){
 const maps=createTencentMaps({key:'synthetic-offline',secret:'synthetic-offline',fetchImpl:async url=>{
  const path=new URL(url).pathname
  const data=path.includes('/search')?{status:0,data:[{id:'synthetic',title:'合成地点',address:'合成地址',location:{lat:22.5,lng:113}}]}:
   path.includes('/geocoder')?{status:0,result:{location:{lat:22.5,lng:113},level:4,reliability:6}}:
   {status:0,result:{routes:[{distance:10000,duration:20,toll:0}]}}
  return {ok:true,text:async()=>JSON.stringify(data)}
 }})
 const api=createApi({db:memory(),appId:'synthetic-app',maps})
 const cases=[['place.search',{keyword:'合成地点'}],['geo.resolve',{address:'江门合成地址'}],['route.drive',{from,to}],['cost.estimate',{route:{from,to},passengers:2}]]
 for(const [action,data] of cases){
  const result=await api({action,data,requestId:'offline-'+action.replace('.','-')},{APPID:'synthetic-app',OPENID:'synthetic-reader'})
  assert.equal(result.ok,true);assert.ok(['candidate','estimated'].includes(result.data.status))
  if(action==='cost.estimate'){assert.equal(result.data.fuelCents,null);assert.equal(result.data.totalCents,null)}
  console.log(action+': offline synthetic OK')
 }
}
if(require.main===module)run().catch(()=>{console.error('Offline map smoke failed');process.exitCode=1})
module.exports={run}
