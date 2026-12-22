const { fail, object, text } = require('../shared/validation')
const { knowledge } = require('../shared/knowledge-context')
const { scenicPoints } = require('../shared/vision-evidence')
const { MAX_AUDIO_IN_BYTES, ALLOWED_AUDIO_MIMES } = require('../shared/bailian-speech')

function parseJsonObject(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch (_) {
    return null
  }
}

async function status({ data, model, speechService }) {
  object(data, [])
  return {
    translateAvailable: Boolean(model),
    speechAvailable: Boolean(speechService)
  }
}

async function translate({ data, model }) {
  if (!model) fail('AI_UNAVAILABLE')
  object(data, ['text', 'direction'])
  const source = text(data.text, 500, 1)
  const direction = text(data.direction, 16, 1)
  if (!['zh_to_yue', 'yue_to_zh'].includes(direction)) fail('INVALID_INPUT')
  const systemPrompt = direction === 'zh_to_yue'
    ? '你是江门五邑实地参访的粤语口语翻译助手。请把用户的普通话翻译成自然、礼貌、地道的粤语口语（使用规范粤语书面口语字，如「唔该」「呢度」「点样」），并可选给出简短的读音或用词提示（不超过40字）。只输出 JSON：{"translated":"粤语译文","note":"简短提示，可为空字符串"}。不要编造额外内容。'
    : '你是江门五邑实地参访的粤语口语翻译助手。请把用户听到的粤语内容准确翻译成自然通顺的普通话，并可选补充一个简短的粤语词汇解释（不超过40字）。只输出 JSON：{"translated":"普通话译文","note":"简短提示，可为空字符串"}。不要编造额外内容。'
  const raw = await model([
    { role: 'system', content: systemPrompt },
    { role: 'user', content: source }
  ], { timeoutMs: 15000 })
  const parsed = parseJsonObject(raw)
  const translated = typeof parsed?.translated === 'string' ? parsed.translated.trim() : ''
  if (!translated) fail('AI_INVALID_OUTPUT')
  const note = typeof parsed?.note === 'string' ? parsed.note.trim().slice(0, 120) : ''
  return { direction, source, translated, note }
}

async function asr({ data, speechService }) {
  if (!speechService) fail('SPEECH_UNAVAILABLE')
  object(data, ['audioBase64', 'mime', 'lang'])
  const lang = text(data.lang, 8, 1)
  if (!['zh', 'yue'].includes(lang)) fail('INVALID_INPUT')
  const mime = text(data.mime, 32, 1)
  if (!ALLOWED_AUDIO_MIMES.has(mime)) fail('SPEECH_AUDIO_INVALID')
  if (typeof data.audioBase64 !== 'string' || !data.audioBase64 ||
    data.audioBase64.length > 4 * Math.ceil(MAX_AUDIO_IN_BYTES / 3)) {
    fail('SPEECH_AUDIO_INVALID')
  }
  const result = await speechService.transcribe({ audioBase64: data.audioBase64, mime, lang })
  return { lang, text: result.text || '' }
}

async function buildSpotNarration(point, lang, model) {
  const base = `${point.name}，位于${point.district}。${point.summary || ''}`.trim().slice(0, 220)
  if (lang !== 'yue' || !model) return base
  try {
    const raw = await model([
      {
        role: 'system',
        content: '你是江门五邑文旅导览员。请把给定景点介绍改写成自然亲切、适合朗读的地道粤语口语，严格保留给定事实，不要新增任何未提及的地点、时间、票价或历史细节，控制在180字以内。只输出 JSON：{"spoken":"粤语讲解词"}。'
      },
      { role: 'user', content: base }
    ], { timeoutMs: 12000 })
    const parsed = parseJsonObject(raw)
    const spoken = typeof parsed?.spoken === 'string' ? parsed.spoken.trim().slice(0, 220) : ''
    return spoken || base
  } catch (_) {
    return base
  }
}

async function tts({ data, model, speechService, log = () => {} }) {
  if (!speechService) fail('SPEECH_UNAVAILABLE')
  object(data, ['text', 'lang', 'spotId'])
  const lang = text(data.lang, 8, 1)
  if (!['zh', 'yue'].includes(lang)) fail('INVALID_INPUT')
  let spokenText = ''
  if (data.spotId !== undefined) {
    const spotId = text(data.spotId, 80, 1)
    const point = scenicPoints(knowledge).find(item => item.id === spotId)
    if (!point) fail('NOT_FOUND')
    spokenText = await buildSpotNarration(point, lang, model)
  } else {
    spokenText = text(data.text, 300, 1)
  }
  const synthesized = await speechService.synthesize({ text: spokenText, lang }, log)
  return {
    lang,
    text: spokenText,
    audioBase64: synthesized.audioBase64,
    format: synthesized.format
  }
}

module.exports = {
  'dialect.status': status,
  'dialect.translate': translate,
  'speech.asr': asr,
  'speech.tts': tts
}
