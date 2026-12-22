const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const miniPath=path.resolve(__dirname,'../../miniprogram')
function setup(){
  const network=[],stored=new Map()
  const app=createApi({db:memory(),appId:'app'})
  global.wx={
    getStorageSync:key=>stored.get(key)||'',
    getStorageInfoSync:()=>({keys:[...stored.keys()]}),
    setStorageSync:(key,value)=>stored.set(key,value),
    removeStorageSync:key=>stored.delete(key),
    hideLoading(){},showLoading(){},setNavigationBarTitle(){},hideKeyboard(){},
    getWindowInfo:()=>({windowHeight:640}),
    cloud:{callFunction:async ({data})=>{
      network.push(data)
      return {result:await app(data,{APPID:'app',OPENID:'synthetic-user'})}
    }}
  }
  for(const file of Object.keys(require.cache))
    if(file.startsWith(miniPath+path.sep))delete require.cache[file]
  const filename=path.join(miniPath,'pages/ai/ai.js')
  let definition
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx:global.wx,
    require:name=>require(path.resolve(path.dirname(filename),name))})
  const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value)}}
  stored.set('gx_ai_notice_v2',true)
  page.onLoad()
  return {page,network}
}

test('text chat cannot submit pictures or forward a pending image into the agent',async()=>{
  const run=setup(),p=run.page
  await p.onShow()
  assert.equal(p.submitVision,undefined)
  assert.equal(p.pickVisionPhoto,undefined)
  p.pendingVisionContext={spotName:'旧图片'}
  p.setData({chatOpen:true,input:'你好'})
  await p.send()
  const sent=run.network.find(n=>n.action==='agent.run')
  assert.ok(sent)
  assert.equal(sent.data.visionContext,undefined)
  assert.ok(!run.network.some(n=>n.action==='guide.recognize'||n.action==='agent.vision'))
})
test('legacy vision text and archived conversation remain readable',async()=>{
  const run=setup(),p=run.page
  await p.onShow()
  p.apply({version:1,messages:[{id:'legacy',role:'assistant',source:'vision_context',text:'旧照片的讲解'}],
    archives:[{id:'archive',title:'[识图] 旧照片',messages:[]}]})
  assert.match(p.data.chatItems[0].text,/旧照片/)
  assert.equal(p.data.archivedChats[0].title,'[识图] 旧照片')
})
