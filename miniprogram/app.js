const user = require('./services/user')

App({
  onLaunch() {
    if (wx.cloud) {
      wx.cloud.init({ env:'YOUR_CLOUDBASE_ENV_ID',traceUser:false })
      user.me().catch(() => {}) // 页面负责展示连接失败和重试入口。
    }
  },
  globalData: {
    appName: 'Go 邑'
  }
})
