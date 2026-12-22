const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { build, targets } = require('../../scripts/prepare-knowledge')
const { SPOTS } = require('../../miniprogram/data/spot-data')

test('cloud knowledge snapshot matches miniprogram/data and drops demo coordinates', () => {
  const content = build()
  for (const file of targets) assert.equal(fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n'), content, 'run node scripts/prepare-knowledge.js')
  const snapshot = JSON.parse(content)
  assert.deepEqual(snapshot.spots.map(s=>s.id), SPOTS.map(s=>s.id))
  assert.ok(snapshot.spots.find(s=>s.id==='meijiayuan').location)
  for(const spot of snapshot.spots){
    const source=SPOTS.find(s=>s.id===spot.id)
    assert.deepEqual(spot.location,source.fieldSources?.location?source.location:undefined)
  }
})

const { readVault } = require('../../scripts/vault-source')
const { project, artifacts } = require('../../scripts/prepare-knowledge')
const { payload } = require('../../scripts/build-knowledge-release')
const { POIS, searchPOIs } = require('../../miniprogram/data/poi-knowledge')
const { getSpot } = require('../../miniprogram/data/spot-data')

test('Viking source, legacy page exports and offline release agree by value and order', () => {
  const {spots,pois} = project(readVault().records)
  assert.deepEqual(pois,POIS)
  assert.deepEqual(spots,SPOTS.map(({location,...rest}) =>
    rest.fieldSources?.location ? {...rest,location} : rest))
  assert.deepEqual(getSpot(spots[0].id).works,spots[0].works)
  assert.ok(searchPOIs(pois[0].name).some(p=>p.id===pois[0].id))
  const release = payload('null').knowledge
  assert.deepEqual(release.spots,spots)
  assert.deepEqual(release.pois,pois)
  assert.equal(JSON.parse(build()).contentHash,require('../../miniprogram/data/knowledge-version.json').contentHash)
})

test('a Viking edit reaches both outputs without exporting catalogue-only metadata', () => {
  const {records} = readVault()
  const row = records.find(r=>r.kind==='place' && r.cat==='spot' && r.catalogueOnly?.includes('openHours'))
  row.summary = '合成测试地点'
  const outputs = artifacts(records)
  const client = [...outputs].find(([file])=>file.endsWith('generated-pois.js'))[1]
  const point = JSON.parse(client.slice('module.exports = '.length)).find(p=>p.id===row.id)
  assert.equal(point.summary,row.summary)
  assert.equal(point.openHours,undefined)
  assert.equal(point.body,undefined)
  assert.deepEqual(point,JSON.parse(outputs.get(targets[0])).pois.find(p=>p.id===row.id))
})

test('invalid ordering, withdrawn credits and unsourced coordinates fail before publication', () => {
  const {records} = readVault()
  const [a,b] = records.filter(r=>r.kind==='food')
  const order = b.pointOrder
  b.pointOrder = a.pointOrder
  assert.throws(()=>project(records),/点位顺序/)
  b.pointOrder = order
  const spot = records.find(r=>r.displayWorks?.length && !r.location)
  const relation = records.find(r=>r.kind==='relation' && r.placeId===spot.id && r.workId===spot.displayWorks[0].workId)
  const status = relation.status
  relation.status = 'withdrawn'
  assert.throws(()=>project(records),/展示作品/)
  relation.status = status
  spot.location = {lat:22.5,lng:113,coordinateSystem:'GCJ-02'}
  assert.throws(()=>project(records),/INVALID_INPUT/)
})
