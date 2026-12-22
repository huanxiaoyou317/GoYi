// 知识字段由 Viking 生成。以下演示坐标只用于前端兼容，不参与知识构建。
const demoLocations = {
  "changdi": {
    "lat": 22.7856,
    "lng": 113.0779
  },
  "renminhuitang": {
    "lat": 22.5251,
    "lng": 113.029
  },
  "yamen": {
    "lat": 22.36,
    "lng": 113.11
  },
  "chencun": {
    "lat": 22.5085,
    "lng": 113.036
  },
  "zilicun": {
    "lat": 22.326,
    "lng": 112.689
  }
}
const SPOTS = require('./generated-spots.js').map(spot =>
  !spot.location && Object.prototype.hasOwnProperty.call(demoLocations, spot.id)
    ? { ...spot, location: demoLocations[spot.id] } : spot
)

const TOPICS = [
  { id: 0, title: '跟着《狂飙》游江门', emoji: '🎬', cover: '长堤 · 会堂 · 崖门' },
  { id: 1, title: '跟着影视·综艺逛江门', emoji: '🎞️', cover: '陈皮村 · 碉楼 · 大院' }
]

function getSpot(id) {
  return SPOTS.find((s) => s.id === id)
}

module.exports = { SPOTS, TOPICS, getSpot }
