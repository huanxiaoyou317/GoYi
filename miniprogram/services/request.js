const messages = {
  NETWORK_ERROR:'网络连接失败，请稍后重试',INVALID_RESPONSE:'云端响应异常，请检查部署',
  CLOUD_UNAVAILABLE:'云服务尚未就绪，请检查云函数部署和环境关联',
  UNAUTHENTICATED:'未能确认微信身份，请重新进入小程序',NOT_FOUND:'行程不存在或你没有查看权限',
  FORBIDDEN:'只有创建者可以修改',CONFLICT:'行程已被修改，请刷新后重试',
  INVALID_INPUT:'填写内容不完整或超出限制',IDEMPOTENCY_CONFLICT:'重试内容已变化，请刷新后重试',
  INVITE_INVALID:'邀请已失效，请联系对方重新邀请',
  REMINDER_EXPIRED:'提醒时间已过，请新建一条备忘',
  AI_UNAVAILABLE:'AI 模型服务尚未配置，可先手动创建行程',
  AI_FAILED:'暂时无法回答，请重试',AI_TIMEOUT:'回答超时，请稍后重试',
  VISION_UNAVAILABLE:'当前暂未开放照片识景',VISION_FAILED:'暂时无法识别，请稍后换张照片再试',
  VISION_TIMEOUT:'照片识别超时，请稍后再试',VISION_BUSY:'有一张照片正在识别，请稍后重试',
  VISION_RATE_LIMITED:'今日照片识景次数已用完，请明天再试',VISION_REPLAY_EXPIRED:'这次识别已无法恢复，请重新选择照片',
  VISION_IMAGE_INVALID:'这张照片暂时无法处理，请换一张清晰的照片再试',
  VISION_PICK_FAILED:'无法打开相机或相册，请检查微信权限后重试',VISION_DEVICE_UNAVAILABLE:'当前微信版本无法选图，请更新后再试',
  VISION_CANCELLED:'已取消照片识景',
  SPEECH_UNAVAILABLE:'当前暂未开放语音识别与播报服务',
  SPEECH_FAILED:'语音处理暂时失败，请稍后重试',
  SPEECH_TIMEOUT:'语音处理超时，请稍后重试',
  SPEECH_AUDIO_INVALID:'录音无效或过长，请控制在 30 秒以内重试',
  AI_INVALID_OUTPUT:'暂时无法生成符合要求的回答，请重试',
  AI_BUSY:'上一条问题仍在处理中，请稍后重试',
  AI_RATE_LIMITED:'这一分钟提问较多，请在下一分钟再试。',
  AI_HISTORY_CHANGED:'对话已在其他会话更新，已保留输入，请重新发送',
  AI_DRAFT_NOT_FOUND:'这份草稿已不在当前历史中，请重新选择草稿或取消关联后提问',
  AI_DRAFT_CHANGED:'这份草稿的关联已变化，请重新点击对应草稿的“再调整一下”',
  AI_PLAN_SUMMARY_CHANGED:'需求摘要已变化，请重新确认后再生成',
  AI_PLAN_DATE_CONFLICT:'所选日期与景点开放安排冲突，请重新选择出发日期',
  AI_EDIT_SCOPE_REQUIRED:'请先选择要调整的日期或地点，再生成预览',
  AI_EDIT_CONTAINS_USER_PLACES:'所选范围包含你添加的餐厅或酒店，请使用编辑路线调整；原行程已保留',
  CLIENT_UPDATE_REQUIRED:'该行程包含新安排，请更新小程序后编辑',
  TRIP_VERSION_NOT_FOUND:'该历史版本已不可用，请刷新版本列表',
  PHOTO_PAUSED:'已停止上传，请返回页面后重试',PHOTO_UNAVAILABLE:'照片存储尚未配置，请稍后再试',PHOTO_INVALID:'图片无效，请选择不超过 5MB 的 JPEG、PNG 或 WebP 静态图片',
  PHOTO_EXPIRED:'本次上传已过期或已取消，请重新选择图片',PHOTO_BUSY:'图片仍在处理中，请稍后重试',
  PHOTO_INCOMPLETE:'图片尚未上传完整，请重试上传',PHOTO_STORAGE_FAILED:'照片存储操作未完成，请重试',
  PHOTO_CLEANUP_PENDING:'照片仍在上传或清理未完成，请稍后返回“我的”重试清除',
  DATA_CLEARING:'正在清除数据，请到“我的”继续清理',DATA_CLEARED:'数据已在其他会话清除，请重新连接后再操作',
  QUOTA_EXCEEDED:'已达到数量上限，请先删除不需要的记录',
  INTERNAL_ERROR:'云端暂不可用，请检查云函数日志',UNKNOWN_ACTION:'该功能尚未部署'
}
function error(code) { const e = new Error(messages[code] || '操作未完成，请稍后重试'); e.code = code; return e }
function newRequestId() { return 'r_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,12) }
let epoch=0,clearing=false,revision=0,stale=false
function setSession(value,blocked=false){
  const next=value||0
  if(next!==epoch || blocked!==clearing)revision++
  epoch=next;clearing=blocked;stale=false
}
function invalidateSession(){revision++;stale=true}
async function call(action,data,requestId) {
  const id=requestId||newRequestId()
  const failureFor=code=>Object.assign(error(code),{requestId:id})
  const management=action==='user.me'||action==='user.clear'
  if(!management && clearing)throw error('DATA_CLEARING')
  if(!management && stale)throw error('UNAUTHENTICATED')
  const before=revision
  let response
  try {
    if (!wx.cloud) throw new Error('cloud unavailable')
    response = await wx.cloud.callFunction({name:'api',data:{action,data:data || {},epoch,requestId:id}})
  } catch (e) {
    const message = String(e && (e.errMsg || e.message) || '')
    if(action==='speech.tts'&&/EXCEED_MAX_RESPONSE_SIZE|response (?:size exceeds|too large)|响应包体超限/i.test(message))throw failureFor('AUDIO_SIZE')
    const failure = failureFor(/network|offline|timeout|timed out|网络|超时/i.test(message) ? 'NETWORK_ERROR' : 'CLOUD_UNAVAILABLE')
    failure.uncertain = true
    throw failure
  }
  const result = response && response.result
  if(!management && (clearing || before!==revision))throw error(clearing?'DATA_CLEARING':'UNAUTHENTICATED')
  if (!result || typeof result.ok !== 'boolean') {
    const failure = failureFor('INVALID_RESPONSE'); failure.uncertain = true; throw failure
  }
  if (!result.ok) {
    const code=result.error && result.error.code || 'INTERNAL_ERROR'
    if(['DATA_CLEARING','DATA_CLEARED','UNAUTHENTICATED'].includes(code))stale=true
    throw failureFor(code)
  }
  return result.data
}
module.exports = {call,newRequestId,error,setSession,invalidateSession,isStale:()=>stale,isClearing:()=>clearing}
