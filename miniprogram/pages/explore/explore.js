const D = require('../../data/spot-data.js')
const { GUIDE_SPOTS } = require('../../data/guide-spots.js')

const TOPIC_BG = ['#DFF1FB', '#FDF6DC']

Page({
  data: {
    topics: [],
    groups: []
  },

  onLoad() {
    const topics = D.TOPICS.map((t, i) => ({ ...t, bg: TOPIC_BG[i % TOPIC_BG.length] }))
    const groups = D.TOPICS.map((t) => ({
      title: t.title,
      emoji: t.emoji,
      spots: GUIDE_SPOTS.filter((s) => s.topic === t.id)
    }))
    this.setData({ topics, groups })
  },

  onShow() {
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().init(1)
    }
    const topic=wx.getStorageSync('jm_topic')
    if(topic===0 || topic===1){
      wx.removeStorageSync('jm_topic')
      wx.nextTick(()=>wx.pageScrollTo({selector:'#grp-'+topic,offsetTop:-70,duration:300}))
    }
  },

  goTopic(e) {
    const i = e.currentTarget.dataset.i
    wx.pageScrollTo({ selector: '#grp-' + i, offsetTop: -70, duration: 300 })
  },

  openSpot(e) {
    wx.navigateTo({ url: '/pages/spot/spot?id=' + e.currentTarget.dataset.id })
  },

  onShareAppMessage() {
    return {
      title: '跟着《狂飙》《让子弹飞》游江门 · 粤语讲解',
      path: '/pages/explore/explore'
    }
  }
})
