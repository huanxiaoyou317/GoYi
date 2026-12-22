const test=require('node:test')
const assert=require('node:assert/strict')
const rows=require('../../cloudfunctions/api/viking-catalogue.json')
const snapshot=require('../../cloudfunctions/api/knowledge.json')
const {createReader,resource,policy}=require('../../cloudfunctions/api/shared/viking-reader')
test('all 28 snapshot entities retain their sourced fields, works and rules have stable IDs',()=>{
  for(const {works,...p} of [...snapshot.spots,...snapshot.pois]){
    const item=rows.find(r=>r.id===p.id)
    assert.ok(item,p.id)
    for(const key of Object.keys(p)){
      if(['cat','tags','planning','tip'].includes(key)&&item[key]===undefined)continue
      assert.deepEqual(item[key],p[key])
    }
    for(const work of works||[])assert.ok(rows.some(r=>r.kind==='relation'&&r.placeId===p.id&&rows.some(w=>w.id===r.workId&&w.title===work.title)))
  }
  for(const id of ['benpaoba','kuangbiao','rangzidanfei','yuelvwanjia'])assert.ok(rows.some(r=>r.kind==='work'&&r.id===id))
  assert.equal(rows.filter(r=>r.kind==='rule'&&r.type).length,8)
})
test('directory navigation, both relation directions and exact source locator',()=>{
  const v=createReader(rows),uri=resource+'places/xinhui/'
  assert.ok(v.ls(resource).includes(resource+'places/'))
  assert.ok(v.read(uri,'L1').some(r=>r.uri.endsWith('/renminhuitang.md')))
  assert.equal(v.read(v.find('work','《狂飙》')[0].uri,'L2').id,'kuangbiao')
  assert.equal(v.read(policy+'work-theme-match.md','L2').requiredStatus,'verified')
  const r=v.relations('filmed_at',{workId:'kuangbiao',district:'新会区'}).items.find(row=>row.placeId==='renminhuitang')
  assert.ok(v.relations('filmed_at',{placeId:r.placeId}).items.includes(r))
  assert.equal(v.evidence(r.evidence[0].sourceId,r.evidence[0].locator).quote,'新会人民会堂曾为《狂飙》取景地')
  assert.equal(v.permits(r.workId,r.placeId),false)
})
test('synthetic approval and withdrawal affect both lookup directions and strict eligibility',()=>{
  const data=structuredClone(rows),r=data.find(r=>r.id==='kuangbiao-renminhuitang')
  for(const status of ['verified','withdrawn']){
    r.status=status;r.verifiedOn='2026-12-05'
    const v=createReader(data)
    for(const filter of [{workId:r.workId},{placeId:r.placeId}])assert.equal(v.relations('filmed_at',filter).items.find(x=>x.id===r.id).status,status)
    assert.equal(v.permits(r.workId,r.placeId),status==='verified')
  }
  r.status='verified';r.evidence=[]
  assert.throws(()=>createReader(data),/证据/)
})
test('approved notices use travel dates; overlapping disputes suspend certainty',()=>{
  const data=structuredClone(rows)
  const n={kind:'notice',id:'test-access',uri:resource+'notices/test.md',placeId:'renminhuitang',field:'openHours',value:'合成测试：暂停入内',
    from:'2026-12-10',until:'2026-12-12',status:'verified',verifiedOn:'2026-12-09',sourceId:'test-source',locator:'notice'}
  data.push({kind:'source',id:'test-source',uri:resource+'raw/test-source.md',title:'合成公告',url:'https://example.invalid',excerpts:[{locator:'notice',position:'第一段',quote:n.value}]},n)
  const v=createReader(data)
  assert.equal(v.notice(n.placeId,n.field,'2026-12-11').text,n.value)
  assert.equal(v.notice(n.placeId,n.field,'2026-12-11').maintenance,false)
  assert.equal(v.notice(n.placeId,n.field,'2026-12-13'),null)
  const ongoing=createReader([...data.slice(0,-1),{...n,until:null,operatingStatus:'maintenance',value:'维修中，恢复日期待定'}])
  assert.equal(ongoing.notice(n.placeId,n.field,'2027-01-01').maintenance,true)
  assert.match(ongoing.notice(n.placeId,n.field,'2027-01-01').text,/待定/)
  assert.equal(ongoing.notice(n.placeId,n.field,'2026-12-09'),null)
  n.operatingStatus='maintenance'
  data.push({...n,id:'other',uri:resource+'notices/other.md',value:'合成冲突',status:'pending'})
  assert.equal(createReader(data).notice(n.placeId,n.field,'2026-12-11').status,'pending')
  assert.equal(createReader(data).notice(n.placeId,n.field,'2026-12-11').maintenance,false)
})
test('only the verified maintenance sentence is highlighted in a mixed reply',t=>{
  const skills=require('../../cloudfunctions/api/shared/travel-skills')
  const {maintenanceParts}=require('../../miniprogram/utils/maintenance')
  const {validateView}=require('../../cloudfunctions/api/shared/agent-view')
  const point=snapshot.spots.find(p=>p.id==='renminhuitang')
  const notice={text:'维护中，恢复日期待定。',maintenance:true,sources:[]}
  t.mock.method(skills.reader,'notice',(id,field,day)=>id===point.id&&field==='openHours'&&day==='2026-12-11'?notice:null)
  const query='新会人民会堂和《狂飙》有什么关系，现在开放吗？'
  const report=skills.lookup(query,point.id,'2026-12-11')
  const parts=maintenanceParts(report.text,report.maintenanceAlert)
  assert.equal(parts.filter(p=>p.maintenance).length,1)
  assert.match(parts.find(p=>p.maintenance).text,/新会人民会堂：维护中/)
  assert.equal(parts[0].maintenance,false)
  const other=skills.lookup(query,point.id,'2026-12-12')
  assert.equal(maintenanceParts(other.text,other.maintenanceAlert),null)
  const view=day=>validateView({layout:'places',slots:{ids:[point.id]}},[{action:'knowledge.get',result:{items:[point]}}],{startDate:day}).view
  assert.equal(view('2026-12-11').slots.places[0].maintenanceAlert,notice.text)
  assert.equal(view('2026-12-12').slots.places[0].maintenanceAlert,undefined)
})
test('overdue checks catch up, normalize formatting, retain evidence on outage and propose revisions',async()=>{
  const table='| 表头 |\n| one | 管理方 | https://example.invalid | hall | opening | 每日 | 2026-12-01 |'
  const history=[],run=(day,body)=>require('../../scripts/check-vault-sources').checkSources({table,history,day,fetchText:async()=>{if(!body)throw Error();return body},append:r=>history.push(r)})
  await run('2026-12-05','<b>开放</b>')
  assert.equal(history[0].status,'pending')
  await run('2026-12-05','不同')
  assert.equal(history.length,1)
  await run('2026-12-06',' <i>开放</i> ')
  await run('2026-12-07',null)
  assert.equal(history[1].status,'unchanged');assert.equal(history[2].hash,history[0].hash)
  await run('2026-12-08','关闭')
  assert.equal(history[3].previousHash,history[0].hash)
})
test('every migrated work/place pair has a locatable excerpt; strict themes never use a neighbouring programme as evidence',()=>{
  const v=createReader(rows)
  for(const row of v.relations('filmed_at').items){
    assert.ok(row.evidence.some(ref=>v.evidence(ref.sourceId,ref.locator)?.quote))
  }
  assert.deepEqual(v.relations('filmed_at',{placeId:'chencun'}).items.map(r=>r.workId).sort(),['benpaoba','yuelvwanjia'])
  assert.equal(v.permits('kuangbiao','chencun'),false)
  for(const [workId,placeId] of [['kuangbiao','meijiayuan'],['rangzidanfei','meijiayuan'],['yidaizongshi','chikan'],['wusha2','changdi']]){
    assert.equal(v.permits(workId,placeId),true)
  }
})
