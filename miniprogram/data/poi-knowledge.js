// 兼容既有页面，点位统一由 Viking 生成。
const POIS = require('./generated-pois.js')

// 按关键词检索(name/tags/summary/district 命中)
function searchPOIs(q) {
  if (!q) return []
  return POIS.filter(
    (p) =>
      p.name.indexOf(q) > -1 ||
      p.district.indexOf(q) > -1 ||
      p.summary.indexOf(q) > -1 ||
      p.tags.some((t) => t.indexOf(q) > -1)
  )
}

module.exports = { POIS, searchPOIs }
