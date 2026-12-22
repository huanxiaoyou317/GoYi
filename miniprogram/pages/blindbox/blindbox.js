const D = require('../../utils/data.js')
const SD = require('../../data/spot-data.js')

// 江门盲盒池:六处取景地(开出后可去听讲解/让助手安排)
function jmPool() {
  return SD.SPOTS.map((s) => ({
    kind: 'jm',
    id: s.id,
    name: s.name,
    district: s.district,
    emoji: s.emoji,
    tag: s.works[0] ? '《' + s.works[0].title + '》取景地' : '影视取景地',
    summary: s.summary,
    secs: s.narration.durationSeconds
  }))
}
// 远方目的地只预填手动创建，不交给江门助手规划。
function farPool() {
  return D.BLINDBOX.map((b) => ({ kind: 'far', name: b.city, emoji: b.emoji, tag: b.tag, summary: '' }))
}
function poolOf(type) {
  return type === 'jm' ? jmPool() : farPool()
}
function pick(pool, excludeName) {
  const p = pool.filter((x) => x.name !== excludeName)
  return p[Math.floor(Math.random() * p.length)]
}

const HISTORY_KEY = 'blindbox_history'

Page({
  data: {
    stage: 'closed', // closed 待开启 | open 已开出
    type: 'jm', // jm 江门取景地 | far 远方小城
    result: null,
    rolling: false,
    history: []
  },

  onLoad() {
    this.setData({ history: wx.getStorageSync(HISTORY_KEY) || [] })
  },

  setType(e) {
    const t = e.currentTarget.dataset.t
    if (t === this.data.type || this.data.rolling) return
    // 换盒型回到待开启态
    this.setData({ type: t, stage: 'closed', result: null })
  },

  open() {
    if (this.data.rolling) return
    this.setData({ rolling: true, stage: 'open' })
    const pool = poolOf(this.data.type)
    const previous=(this.data.history.find(h=>h.kind===this.data.type)||{}).name || (this.data.result||{}).name
    let n = 0
    this.timer = setInterval(() => {
      this.setData({ result: pick(pool, this.data.result ? this.data.result.name : '') })
      n += 1
      if (n >= 8) {
        clearInterval(this.timer)
        this.timer=null
        this.setData({ rolling: false,result:pick(pool,previous) })
        wx.vibrateShort({ type: 'light' })
        this.pushHistory()
      }
    }, 120)
  },

  pushHistory() {
    const r = this.data.result
    if (!r) return
    const history = [{ kind: r.kind, name: r.name, emoji: r.emoji }]
      .concat(this.data.history)
      .filter((h, i, arr) => arr.findIndex((x) => x.name === h.name) === i) // 同名去重
      .slice(0, 3)
    this.setData({ history })
    wx.setStorageSync(HISTORY_KEY, history)
  },

  tapHistory(e) {
    if (this.data.rolling) return
    const hit = this.data.history.find((h) => h.name === e.currentTarget.dataset.n)
    if (!hit) return
    const full = poolOf(hit.kind).find((x) => x.name === hit.name)
    this.setData({ type: hit.kind, stage: 'open', result: full })
  },

  // ---------- 结果行动 ----------
  dayBox(){if(!this.data.rolling)wx.navigateTo({url:'/pages/day-blindbox/day-blindbox'})},
  goListen() {
    const r = this.data.result
    if (!r || r.kind !== 'jm') return
    wx.navigateTo({ url: '/pages/spot/spot?id=' + r.id })
  },
  aiArrange() {
    const r = this.data.result
    if (!r || r.kind!=='jm' || this.data.rolling) return
    // 带题跳到旅行助手(ai.onShow 消费预填,不自动发送)
    const q = `帮我安排「${r.name}」的江门2日游`
    wx.setStorageSync('jm_ask', q)
    wx.switchTab({ url: '/pages/ai/ai' })
  },
  customPlan() {
    if(this.data.rolling)return
    const r=this.data.result
    wx.navigateTo({ url: '/pages/create/create'+(r && r.kind==='far'?'?city='+encodeURIComponent(r.name):'') })
  },
  onHide(){if(this.timer){clearInterval(this.timer);this.timer=null;this.setData({rolling:false,stage:'closed',result:null})}},
  onUnload(){this.onHide()}
})
