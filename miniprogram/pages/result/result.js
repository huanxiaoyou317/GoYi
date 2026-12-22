const {tripSummary}=require('../../utils/preference-plan')
const EXPECT_META = {
  '酒店躺平': '🏨',
  '当地美食': '🍜',
  '历史文化': '🏛️',
  '自然风光': '🌿'
}
const SURPRISE_META = {
  '发现隐藏景点': '🔍',
  '认识新朋友': '🤝',
  '淘到心动好物': '🧸',
  '赶上特色活动': '🎉'
}
const ANNOY_META = {
  '规划不清': '🗒️',
  '景点拥挤': '🚻',
  '行程太满': '📅',
  '过度省钱': '💰',
  '起得太早': '⏰',
  '路上太久': '🚗'
}
const CARE_META = {
  '避免剧烈运动': '🏃',
  '容易晕车晕船': '🚢',
  '需要无障碍设施': '♿',
  '会带小朋友': '🧒',
  '会带宠物': '🐶',
  '容易高反': '⛰️'
}
const WHO_EMOJI = { '独自': '🎒', '和伴侣': '💑', '和朋友': '👥', '一家人': '🏡' }
const taste = require('../../utils/taste.js')

function chips(list, meta) {
  return list.map((t) => ({ e: meta[t] || '✨', t }))
}

Page({
  data: {
    title: '自然与文化间的轻漫游',
    lines: []
  },

  onLoad() {
    const A = wx.getStorageSync('quiz_answers') || {}
    const expect = A.expect || {}
    const who = A.who || ''
    const surprise = A.surprise || []
    const annoy = A.annoy || []
    const care = A.care || []

    const lines = []
    if(who)lines.push([{ t: '我通常' }, { e: WHO_EMOJI[who] || '✈️', t: who }, { t: '出行' }])
    if (Object.keys(expect).length) {
      lines.push([{ t: '旅行时更期待' }].concat(chips(Object.keys(expect), EXPECT_META)))
    }
    if (surprise.length) {
      lines.push([{ t: '旅行中，也喜欢' }].concat(chips(surprise, SURPRISE_META)))
    }
    if (annoy.length) {
      lines.push([{ t: '我会尽量避开' }].concat(chips(annoy, ANNOY_META)))
    }
    if (care.length) {
      lines.push([{ t: '也请替我留意' }].concat(chips(care, CARE_META)))
    }
    if (!lines.length) {
      lines.push([{ t: '准备好时，随时告诉我你的想法 ✈️' }])
    }

    const summary=tripSummary(A)
    this.setData({ title: taste.tasteTitle(expect), lines,tripRows:summary.rows,missingCount:summary.missing.length })
  },

  back() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/ai/ai' }) })
  },
  // 完成后回到助手并预填问题，用户发送后才请求规划。
  go() {
    wx.setStorageSync('taste_done', true)
    wx.setStorageSync('jm_ask', tripSummary(wx.getStorageSync('quiz_answers')).message)
    wx.setStorageSync('jm_quiz_plan',true)
    wx.switchTab({ url: '/pages/ai/ai' })
  },
  redo() {
    wx.redirectTo({ url: '/pages/quiz/quiz' })
  }
})
