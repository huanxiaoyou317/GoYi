const { fail } = require('./validation')

const DEFAULT_TTS_MODEL = 'qwen3-tts-flash'
const DEFAULT_ASR_MODEL = 'qwen3-asr-flash'
const DEFAULT_VOICE_ZH = 'Cherry'
const DEFAULT_VOICE_YUE = 'Kiki'
const TIMEOUT_MS = 18000
const MAX_JSON_BYTES = 65536
const MAX_AUDIO_IN_BYTES = 512 * 1024
const MAX_AUDIO_OUT_BYTES = 4 * 1024 * 1024
const ALLOWED_AUDIO_MIMES = new Set(['audio/mp3', 'audio/mpeg', 'audio/wav', 'audio/aac', 'audio/m4a'])

async function readBounded(response, maxBytes) {
  if (!response.body) fail('SPEECH_FAILED')
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) fail('SPEECH_FAILED')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

function safeAudioUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (!/(?:^|\.)aliyuncs\.com$/i.test(parsed.hostname)) return null
    return parsed.toString()
  } catch (_) {
    return null
  }
}

function inferFormat(contentType, url) {
  const ct = String(contentType || '').toLowerCase()
  if (ct.includes('mpeg') || ct.includes('mp3')) return 'mp3'
  if (ct.includes('wav')) return 'wav'
  if (/\.mp3(?:[?#]|$)/i.test(String(url || ''))) return 'mp3'
  return 'wav'
}

function configuredSpeech(env = process.env, fetchImpl = globalThis.fetch) {
  if (env.QWEN_SPEECH_ENABLED === '0') return null
  const workspace = env.QWEN_SPEECH_WORKSPACE_ID || env.QWEN_VISION_WORKSPACE_ID
  const key = env.QWEN_SPEECH_API_KEY || env.QWEN_VISION_API_KEY
  const enabled = env.QWEN_SPEECH_ENABLED === '1' || env.QWEN_VISION_ENABLED === '1'
  const ttsModel = env.QWEN_TTS_MODEL || DEFAULT_TTS_MODEL
  const asrModel = env.QWEN_ASR_MODEL || DEFAULT_ASR_MODEL
  const voiceZh = env.QWEN_TTS_VOICE_ZH || DEFAULT_VOICE_ZH
  const voiceYue = env.QWEN_TTS_VOICE_YUE || DEFAULT_VOICE_YUE
  if (!enabled ||
    typeof workspace !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(workspace) ||
    typeof key !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(key) ||
    typeof fetchImpl !== 'function') {
    return null
  }
  const endpoint = `https://${workspace}.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation`

  async function synthesize({ text, lang }, log = () => {}) {
    const voice = lang === 'yue' ? voiceYue : voiceZh
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({
          model: ttsModel,
          input: { text, voice, language_type: 'Chinese' }
        })
      })
      if (!response.ok) {
        log('speech_tts_http', { status: response.status })
        if (response.body) await response.body.cancel()
        fail('SPEECH_FAILED')
      }
      const payload = JSON.parse((await readBounded(response, MAX_JSON_BYTES)).toString('utf8'))
      const audio = payload?.output?.audio
      if (typeof audio?.data === 'string' && audio.data.length > 0) {
        return { audioBase64: audio.data, format: 'wav' }
      }
      const url = safeAudioUrl(audio?.url)
      if (!url) {
        log('speech_tts_bad_url', { hasUrl: Boolean(audio?.url) })
        fail('SPEECH_FAILED')
      }
      const audioRes = await fetchImpl(url, { method: 'GET', redirect: 'error', signal })
      if (!audioRes.ok) {
        log('speech_tts_download_http', { status: audioRes.status })
        if (audioRes.body) await audioRes.body.cancel()
        fail('SPEECH_FAILED')
      }
      const buf = await readBounded(audioRes, MAX_AUDIO_OUT_BYTES)
      if (!buf.length) fail('SPEECH_FAILED')
      const format = inferFormat(audioRes.headers?.get?.('content-type'), url)
      return { audioBase64: buf.toString('base64'), format }
    } catch (error) {
      if (error?.safeCode) throw error
      log('speech_tts_err', { aborted: signal.aborted, code: error?.code || error?.name || '' })
      fail(signal.aborted ? 'SPEECH_TIMEOUT' : 'SPEECH_FAILED')
    }
  }

  async function transcribe({ audioBase64, mime, lang }) {
    if (typeof audioBase64 !== 'string' || !audioBase64 ||
      audioBase64.length > 4 * Math.ceil(MAX_AUDIO_IN_BYTES / 3) ||
      !ALLOWED_AUDIO_MIMES.has(mime)) {
      fail('SPEECH_AUDIO_INVALID')
    }
    const decoded = Buffer.from(audioBase64, 'base64')
    if (!decoded.length || decoded.length > MAX_AUDIO_IN_BYTES) fail('SPEECH_AUDIO_INVALID')
    const dataUri = `data:${mime};base64,${audioBase64}`
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: JSON.stringify({
          model: asrModel,
          input: {
            messages: [{ role: 'user', content: [{ audio: dataUri }] }]
          },
          parameters: {
            asr_options: { language: lang === 'yue' ? 'yue' : 'zh', enable_itn: true }
          }
        })
      })
      if (!response.ok) {
        if (response.body) await response.body.cancel()
        fail('SPEECH_FAILED')
      }
      const payload = JSON.parse((await readBounded(response, MAX_JSON_BYTES)).toString('utf8'))
      const content = payload?.output?.choices?.[0]?.message?.content
      const text = typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
          : ''
      return { text: text.trim() }
    } catch (error) {
      if (error?.safeCode) throw error
      fail(signal.aborted ? 'SPEECH_TIMEOUT' : 'SPEECH_FAILED')
    }
  }

  return { synthesize, transcribe }
}

module.exports = { configuredSpeech, TIMEOUT_MS, MAX_AUDIO_IN_BYTES, ALLOWED_AUDIO_MIMES }
