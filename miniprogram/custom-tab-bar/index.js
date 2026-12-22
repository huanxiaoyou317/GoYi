const TABS = [
  '/pages/ai/ai',
  '/pages/explore/explore',
  '/pages/trips/trips',
  '/pages/profile/profile'
]

Component({
  data: { active: 0, keyboardOpen:false },
  methods: {
    init(active) {
      this.setData({ active,keyboardOpen:false })
    },
    tap(e) {
      const i = Number(e.currentTarget.dataset.i)
      if (i === -1) {
        wx.navigateTo({ url: '/pages/create/create' })
        return
      }
      this.setData({ active: i })
      wx.switchTab({ url: TABS[i] })
    }
  }
})
