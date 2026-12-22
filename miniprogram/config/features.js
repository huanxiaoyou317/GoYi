// 未就绪功能总开关：入口不渲染，后端能力与代码保持原样。
// photos：需要配置私有存储并在云函数设置 PHOTO_STORAGE_READY=true；未配置时打开入口会直接报不可用，所以保持关闭。
// sharing：2026-11-17 微信认证已通过，分享能力恢复，已开启。
// pro：会员权益页仅展示"尚未开放"说明，无破坏性，已开启。
// chooseLocation：当前 app.json 未声明定位/地图选点隐私权限（requiredPrivateInfos），默认关闭以避免真机静默失败。
module.exports = { photos: false, sharing: true, pro: true, chooseLocation: false }
