// Both CLI entry points build the catalogue and all compatible point data.
const path = require('node:path')
const crypto = require('node:crypto')
const { readVault } = require('./vault-source')
const { contentHash } = require('../cloudfunctions/api/shared/knowledge-format')
const { facts } = require('../cloudfunctions/api/shared/knowledge-facts')
const root = path.resolve(__dirname, '..')
const targets = [path.join(root, 'cloudfunctions/api/knowledge.json')]
const client = name => path.join(root, 'miniprogram/data', name + '.js')
const json = data => JSON.stringify(data, null, 2) + '\n'
const fields = new Set([
  'id','name','district','summary','sources','fieldSources','address','location','roadAccess',
  'openHours','openingWindows','walking','ticket','parking','suggestedDuration','visitNote',
  'tip','planning','tags','cat','sceneCode','emoji','narration','topic'
])

function project(records) {
  const works = new Map(records.filter(r => r.kind === 'work').map(r => [r.id, r]))
  const groups = { spots: new Map(), pois: new Map() }
  for (const row of records) {
    if (row.kind === 'guide' && row.pointOrder === undefined) continue
    if (!['place','food','guide'].includes(row.kind)) continue
    const core = row.kind === 'place' && row.sceneCode !== undefined
    const group = core ? groups.spots : groups.pois
    const order = row.pointOrder
    if (!Number.isSafeInteger(order) || order < 1 || group.has(order))
      throw Error('点位顺序缺失或重复 ' + row.id)
    const only = row.catalogueOnly || []
    if (!Array.isArray(only) || only.some(key => !['openHours','address'].includes(key) || !(key in row)))
      throw Error('无效的目录专用字段 ' + row.id)
    const point = {}
    for (const [key,value] of Object.entries(row)) {
      if (key === 'displayWorks') {
        point.works = value.map(({workId,filmingNote,sources}) => {
          const work = works.get(workId)
          const link = records.find(r => r.kind === 'relation' && r.workId === workId && r.placeId === row.id)
          if (!work || !link || link.status === 'withdrawn') throw Error('无效的展示作品 ' + row.id)
          return {title:work.title,type:work.type,filmingNote,sources}
        })
      } else if (fields.has(key) && !only.includes(key)) point[key] = value
    }
    if (!core) {
      const expected = {place:'spot',food:'food',guide:'traffic'}[row.kind]
      if (point.cat !== expected || !Array.isArray(point.tags)) throw Error('点位分类或标签错误 ' + row.id)
    }
    if (!point.id || !point.name || !point.district || !point.summary) throw Error('点位资料不完整 ' + row.id)
    facts(point)
    group.set(order,point)
  }
  const sorted = group => [...group].sort(([a],[b]) => a-b).map(([,point]) => point)
  return {spots:sorted(groups.spots),pois:sorted(groups.pois)}
}

function build(records = readVault().records) {
  const body = project(records)
  const version = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0,12)
  return json({generatedBy:'scripts/build-knowledge-vault.js，请修改 knowledge-vault 后重新生成，勿手改',
    version,contentHash:contentHash(body),...body})
}

function artifacts(records) {
  const content = build(records)
  const {spots,pois,version,contentHash} = JSON.parse(content)
  return new Map([
    [targets[0],content],
    [client('generated-spots'),'module.exports = '+json(spots)],
    [client('generated-pois'),'module.exports = '+json(pois)],
    [client('knowledge-version'),'module.exports = '+json({version,contentHash})],
    [path.join(root,'miniprogram/data/knowledge-version.json'),json({version,contentHash})]
  ])
}

module.exports = { build, targets, project, artifacts }
if (require.main === module) require('./build-knowledge-vault')
