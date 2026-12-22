const {test}=require('node:test')
const assert=require('node:assert/strict')
const content=require('../../cloudfunctions/api/shared/ai-content')
const context=require('../../cloudfunctions/api/shared/knowledge-context')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const source={label:'合成核验来源',url:'https://example.test/verified',status:'verified'}
test('assistant answers include point-level sources and preserve explicit pending labels',()=>{
 const facts={version:'synthetic',spots:[],pois:[{id:'new-point',name:'合成点',district:'新会区',cat:'spot',tags:[],summary:'合成资料',sources:[source],fieldSources:{summary:{label:'字段来源',url:'https://example.test/field',verifiedOn:'2026-11-29'}}},
  {id:'pending-point',name:'待核点',district:'交通',cat:'traffic',tags:[],summary:'待核',sources:[{label:'Go邑整理资料，暂无外部链接',url:'',status:'pending'}]}]}
 context.run(facts,()=>{
  const answer=content.validate(JSON.stringify({kind:'answer',text:'合成资料',refs:['new-point','pending-point'],draft:null}),content.preferences())
  assert.ok(answer.sources.some(s=>s.url==='https://example.test/verified'))
  assert.ok(answer.sources.some(s=>s.url==='https://example.test/field'))
  assert.ok(answer.sources.some(s=>s.label==='Go邑整理资料，暂无外部链接'&&s.status==='pending'))
 })
})
test('a pending placeholder never satisfies missing external provenance',async()=>{
 const api=createApi({db:memory(),appId:'app'})
 const facts={version:'synthetic',spots:[],pois:[{id:'pending-point',name:'待核点',cat:'traffic',tags:[],summary:'待核',sources:[{label:'整理资料',url:'',status:'pending'}]}]}
 const result=await context.run(facts,()=>api({action:'knowledge.get',requestId:'provenance-test',data:{ids:['pending-point']}},{APPID:'app',OPENID:'reader'}))
 assert.ok(result.data.items[0].missing.includes('sources'))
})
test('an evidenced area address does not satisfy the missing navigation coordinate',async()=>{
 const api=createApi({db:memory(),appId:'app'})
 const facts={version:'synthetic',spots:[],pois:[{id:'area',name:'区域',cat:'spot',tags:[],summary:'合成区域',address:{text:'合成区域地址',scope:'area'},fieldSources:{address:{label:'地址来源',url:'https://example.test/area',verifiedOn:'2026-11-29'}}}]}
 const result=await context.run(facts,()=>api({action:'knowledge.get',requestId:'area-address-test',data:{ids:['area']}},{APPID:'app',OPENID:'reader'}))
 const point=result.data.items[0]
 assert.equal(point.address.scope,'area')
 assert.equal(point.missing.includes('address'),false)
 assert.equal(point.missing.includes('location'),true)
 assert.equal('location' in point,false)
})
