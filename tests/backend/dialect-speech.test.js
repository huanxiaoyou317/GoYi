const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createApi } = require('../../cloudfunctions/api/core')
const { configuredSpeech } = require('../../cloudfunctions/api/shared/bailian-speech')
const { memory } = require('./memory')

const context = { APPID: 'app', OPENID: 'synthetic-dialect-user' }
const req = (api, action, data = {}, requestId = 'dialect-test-id') =>
  api({ action, data, requestId, epoch: 0 }, context)

test('dialect.status and chat.history report translate and speech availability', async () => {
  const db = memory()
  const offApi = createApi({ db, appId: 'app' })
  const offStatus = await req(offApi, 'dialect.status')
  assert.deepEqual(offStatus.data, { translateAvailable: false, speechAvailable: false })
  assert.equal((await req(offApi, 'chat.history')).data.speechAvailable, false)
  assert.equal((await req(offApi, 'dialect.translate', { text: '你好', direction: 'zh_to_yue' })).error.code, 'AI_UNAVAILABLE')
  assert.equal((await req(offApi, 'speech.tts', { text: '你好', lang: 'zh' })).error.code, 'SPEECH_UNAVAILABLE')
  assert.equal((await req(offApi, 'speech.asr', { audioBase64: 'AAAA', mime: 'audio/mp3', lang: 'zh' })).error.code, 'SPEECH_UNAVAILABLE')

  const speechService = { synthesize: async () => ({ audioBase64: 'QQ==', format: 'wav' }), transcribe: async () => ({ text: '你好' }) }
  const model = async () => JSON.stringify({ translated: '你好呀', note: '' })
  const onApi = createApi({ db, appId: 'app', model, speechService })
  assert.deepEqual((await req(onApi, 'dialect.status')).data, { translateAvailable: true, speechAvailable: true })
  assert.equal((await req(onApi, 'chat.history')).data.speechAvailable, true)
})

test('dialect.translate calls DeepSeek for Mandarin <-> Cantonese and validates direction', async () => {
  const db = memory()
  const calls = []
  const model = async (messages) => {
    calls.push(messages)
    const userMsg = messages[1].content
    if (userMsg.includes('请问')) {
      return JSON.stringify({ translated: '唔该，请问去长堤点行呀？', note: '“唔该”表示礼貌的请问/谢谢' })
    }
    return JSON.stringify({ translated: '前面直走就到了。', note: '“行”在粤语里是走的意思' })
  }
  const api = createApi({ db, appId: 'app', model })

  const toYue = await req(api, 'dialect.translate', { text: '请问去长堤怎么走？', direction: 'zh_to_yue' }, 'req-to-yue')
  assert.equal(toYue.ok, true)
  assert.equal(toYue.data.translated, '唔该，请问去长堤点行呀？')
  assert.equal(toYue.data.note, '“唔该”表示礼貌的请问/谢谢')

  const toZh = await req(api, 'dialect.translate', { text: '前面直行就到啦', direction: 'yue_to_zh' }, 'req-to-zh')
  assert.equal(toZh.ok, true)
  assert.equal(toZh.data.translated, '前面直走就到了。')

  const badDir = await req(api, 'dialect.translate', { text: '你好', direction: 'taishanese' }, 'req-bad-dir')
  assert.equal(badDir.ok, false)
  assert.equal(badDir.error.code, 'INVALID_INPUT')
  assert.equal(calls.length, 2)
})

test('configuredSpeech calls Bailian Beijing endpoint for qwen3-tts-flash and qwen3-asr-flash', async () => {
  const requests = []
  const fakeWav = Buffer.from('RIFF0000WAVEfmt ', 'ascii')
  const env = {
    QWEN_VISION_ENABLED: '1',
    QWEN_VISION_WORKSPACE_ID: 'ws-test123',
    QWEN_VISION_API_KEY: 'sk-synthetic'
  }
  const speechService = configuredSpeech(env, async (url, options) => {
    requests.push({ url, options })
    if (url.startsWith('http://dashscope-result.oss-cn-beijing.aliyuncs.com/')) {
      return new Response(fakeWav, { status: 200, headers: { 'content-type': 'audio/wav' } })
    }
    const body = JSON.parse(options.body)
    if (body.model === 'qwen3-tts-flash') {
      assert.equal(body.input.voice, 'Kiki')
      return Response.json({
        output: { audio: { url: 'http://dashscope-result.oss-cn-beijing.aliyuncs.com/sample.wav' } }
      })
    }
    if (body.model === 'qwen3-asr-flash') {
      assert.equal(body.parameters.asr_options.language, 'yue')
      return Response.json({
        output: { choices: [{ message: { content: [{ text: '唔该借过' }] } }] }
      })
    }
    throw new Error('Unexpected model: ' + body.model)
  })

  const db = memory()
  const model = async () => JSON.stringify({ spoken: '梅家大院喺台山，啲骑楼围成个大广场，好有侨乡味道。' })
  const api = createApi({ db, appId: 'app', model, speechService })

  const ttsSpot = await req(api, 'speech.tts', { spotId: 'meijiayuan', lang: 'yue' }, 'req-tts-spot')
  assert.equal(ttsSpot.ok, true)
  assert.equal(ttsSpot.data.lang, 'yue')
  assert.equal(ttsSpot.data.format, 'wav')
  assert.equal(ttsSpot.data.audioBase64, fakeWav.toString('base64'))
  assert.ok(ttsSpot.data.text.includes('梅家大院'))

  const asrRes = await req(api, 'speech.asr', {
    audioBase64: Buffer.from('synthetic-mp3-bytes').toString('base64'),
    mime: 'audio/mp3',
    lang: 'yue'
  }, 'req-asr-yue')
  assert.equal(asrRes.ok, true)
  assert.equal(asrRes.data.text, '唔该借过')

  assert.equal(requests[0].url, 'https://ws-test123.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')
  assert.equal(requests[2].url, 'https://ws-test123.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')
})

test('speech.tts spotId falls back to factual base text if DeepSeek fails and rejects unknown spotId', async () => {
  const db = memory()
  const spokenInputs = []
  const speechService = {
    synthesize: async ({ text, lang }) => {
      spokenInputs.push({ text, lang })
      return { audioBase64: 'QQ==', format: 'mp3' }
    },
    transcribe: async () => ({ text: '' })
  }
  const failingModel = async () => { throw new Error('model down') }
  const api = createApi({ db, appId: 'app', model: failingModel, speechService })

  const res = await req(api, 'speech.tts', { spotId: 'zilicun', lang: 'yue' }, 'req-tts-fallback')
  assert.equal(res.ok, true)
  assert.ok(res.data.text.includes('自力村'))
  assert.equal(spokenInputs[0].lang, 'yue')

  const notFound = await req(api, 'speech.tts', { spotId: 'nonexistent-spot', lang: 'zh' }, 'req-tts-missing')
  assert.equal(notFound.ok, false)
  assert.equal(notFound.error.code, 'NOT_FOUND')
})
