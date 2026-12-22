const request = require('./request')
const user = require('./user')

const MAX_AUDIO_BYTES = 512 * 1024

function native(target, method, options) {
  return new Promise((resolve, reject) => target[method]({ ...options, success: resolve, fail: reject }))
}

async function ensureReady() {
  await user.me()
}

async function status() {
  await ensureReady()
  return request.call('dialect.status', {})
}

async function translate(text, direction) {
  await ensureReady()
  return request.call('dialect.translate', { text, direction })
}

async function transcribeFile(filePath, lang, mime = 'audio/mp3') {
  const fs = wx.getFileSystemManager()
  let info
  try {
    info = await native(fs, 'getFileInfo', { filePath })
  } catch (_) {
    throw request.error('SPEECH_AUDIO_INVALID')
  }
  const size = info?.size
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_AUDIO_BYTES) {
    throw request.error('SPEECH_AUDIO_INVALID')
  }
  let audioBase64
  try {
    const res = await native(fs, 'readFile', { filePath, encoding: 'base64', position: 0, length: size })
    audioBase64 = res?.data
  } catch (_) {
    throw request.error('SPEECH_AUDIO_INVALID')
  }
  if (typeof audioBase64 !== 'string' || !audioBase64) throw request.error('SPEECH_AUDIO_INVALID')
  await ensureReady()
  return request.call('speech.asr', { audioBase64, mime, lang })
}

async function synthesize({ text, lang, spotId }) {
  await ensureReady()
  const payload = spotId !== undefined ? { spotId, lang } : { text, lang }
  return request.call('speech.tts', payload)
}

// Some streaming WAV encoders leave placeholder lengths in the final file.
// Only patch out-of-range lengths on an actual RIFF/WAVE buffer.
function audioFile(audioBase64,ext){
  const original={data:audioBase64,encoding:'base64'}
  if(ext!=='wav'||!audioBase64.startsWith('UklGR')||!wx.base64ToArrayBuffer)return original
  const data=wx.base64ToArrayBuffer(audioBase64)
  const view=new DataView(data)
  const size=view.byteLength
  if(size<44||view.getUint32(0)!==0x52494646||view.getUint32(8)!==0x57415645)return original
  if(view.getUint32(4,true)>size-8)view.setUint32(4,size-8,true)
  for(let offset=12;offset+8<=size;){
    const length=view.getUint32(offset+4,true)
    if(view.getUint32(offset)===0x64617461){
      if(length>size-offset-8)view.setUint32(offset+4,size-offset-8,true)
      break
    }
    offset+=8+length+(length%2)
  }
  return {data}
}

function playBase64(audioBase64, format = 'wav', callbacks = {}) {
  const fs = wx.getFileSystemManager()
  const ext = format === 'mp3' ? 'mp3' : 'wav'
  const baseDir = wx.env && wx.env.USER_DATA_PATH ? wx.env.USER_DATA_PATH : ''
  const filePath = `${baseDir}/goyi-tts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
  let ctx = null
  let cleaned = false

  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    if (ctx) {
      try { ctx.stop() } catch (_) {}
      try { ctx.destroy() } catch (_) {}
      ctx = null
    }
    try { fs.unlink({ filePath, fail() {} }) } catch (_) {}
  }

  return native(fs, 'writeFile', { filePath, ...audioFile(audioBase64,ext) })
    .catch(() => { throw request.error('AUDIO_WRITE') })
    .then(() => {
      if (cleaned) return { stop: cleanup }
      ctx = wx.createInnerAudioContext()

      if (typeof ctx.onEnded === 'function') {
        ctx.onEnded(() => {
          if (cleaned) return
          cleanup()
          if (typeof callbacks.onEnd === 'function') callbacks.onEnd()
        })
      }
      if (typeof ctx.onError === 'function') {
        ctx.onError(err => {
          if (cleaned) return
          cleanup()
          if (typeof callbacks.onError === 'function') callbacks.onError(err)
        })
      }
      ctx.src = filePath
      ctx.play()
      return { stop: cleanup, pause: () => ctx && ctx.pause(), resume: () => ctx && ctx.play() }
    })
    .catch(err => {
      cleanup()
      throw err
    })
}

module.exports = { status, translate, transcribeFile, synthesize, playBase64, MAX_AUDIO_BYTES }
