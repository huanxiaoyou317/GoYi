const speech = require('../../services/speech')

Page({
  data: {
    side: 'visitor',
    visitorText: '',
    localText: '',
    translated: '',
    note: '',
    error: '',
    translateAvailable: false,
    speechAvailable: false,
    translating: false,
    recording: false,
    recognizing: false,
    speaking: false
  },

  onLoad() {
    this.loadStatus()
  },

  onShow() {
    this.hidden = false
    if (!this.data.translateAvailable && !this.data.speechAvailable) this.loadStatus()
  },

  onHide() {
    this.hidden = true
    this.stopAudio()
    this.stopRecording(true)
  },

  onUnload() {
    this.unloaded = true
    this.stopAudio()
    this.stopRecording(true)
    this.setData({ visitorText: '', localText: '', translated: '', note: '', error: '' })
  },

  async loadStatus() {
    try {
      const res = await speech.status()
      if (this.unloaded) return
      this.setData({
        translateAvailable: Boolean(res?.translateAvailable),
        speechAvailable: Boolean(res?.speechAvailable)
      })
    } catch (_) {
      if (this.unloaded) return
      this.setData({ translateAvailable: false, speechAvailable: false })
    }
  },

  setSide(e) {
    const side = e.currentTarget.dataset.side
    if (!['visitor', 'local'].includes(side) || side === this.data.side) return
    this.stopAudio()
    this.stopRecording(true)
    this.setData({ side, translated: '', note: '', error: '' })
  },

  swapSide() {
    const next = this.data.side === 'visitor' ? 'local' : 'visitor'
    this.stopAudio()
    this.stopRecording(true)
    this.setData({ side: next, translated: '', note: '', error: '' })
  },

  onInput(e) {
    const field = this.data.side === 'visitor' ? 'visitorText' : 'localText'
    this.setData({ [field]: String(e.detail.value || '').slice(0, 500), error: '' })
  },

  currentText() {
    return (this.data.side === 'visitor' ? this.data.visitorText : this.data.localText).trim()
  },

  async runTranslate() {
    const source = this.currentText()
    if (!source) {
      this.setData({ error: '请先输入或说出要翻译的内容' })
      return
    }
    if (!this.data.translateAvailable || this.data.translating) return
    const direction = this.data.side === 'visitor' ? 'zh_to_yue' : 'yue_to_zh'
    const token = (this.translateToken = (this.translateToken || 0) + 1)
    this.stopAudio()
    this.setData({ translating: true, error: '' })
    try {
      const res = await speech.translate(source, direction)
      if (this.unloaded || token !== this.translateToken) return
      this.setData({
        translated: res?.translated || '',
        note: res?.note || '',
        error: ''
      })
    } catch (err) {
      if (this.unloaded || token !== this.translateToken) return
      this.setData({ error: err?.message || '翻译暂时失败，请稍后重试' })
    } finally {
      if (!this.unloaded && token === this.translateToken) {
        this.setData({ translating: false })
      }
    }
  },

  stopAudio() {
    this.speakToken = (this.speakToken || 0) + 1
    if (this.audioHandle) {
      try { this.audioHandle.stop() } catch (_) {}
      this.audioHandle = null
    }
    if (this.data.speaking) this.setData({ speaking: false })
  },

  async speakTranslated() {
    if (this.data.speaking) {
      this.stopAudio()
      return
    }
    const text = (this.data.translated || '').trim()
    if (!text || !this.data.speechAvailable) return
    const lang = this.data.side === 'visitor' ? 'yue' : 'zh'
    const token = (this.speakToken = (this.speakToken || 0) + 1)
    this.setData({ speaking: true, error: '' })
    try {
      const res = await speech.synthesize({ text, lang })
      if (this.unloaded || this.hidden || token !== this.speakToken) return
      if (!res?.audioBase64) throw new Error('语音合成失败')
      this.audioHandle = await speech.playBase64(res.audioBase64, res.format || 'wav', {
        onEnd: () => {
          if (!this.unloaded && token === this.speakToken) {
            this.audioHandle = null
            this.setData({ speaking: false })
          }
        },
        onError: () => {
          if (!this.unloaded && token === this.speakToken) {
            this.audioHandle = null
            this.setData({ speaking: false, error: '语音播放失败，请重试' })
          }
        }
      })
    } catch (err) {
      if (!this.unloaded && token === this.speakToken) {
        this.setData({ speaking: false, error: err?.message || '语音播报失败，请稍后重试' })
      }
    }
  },

  toggleRecord() {
    if (!this.data.speechAvailable || this.data.recognizing) return
    if (this.data.recording) {
      this.stopRecording(false)
      return
    }
    this.startRecording()
  },

  startRecording() {
    if (typeof wx.getRecorderManager !== 'function') {
      this.setData({ error: '当前微信版本不支持语音录制' })
      return
    }
    this.stopAudio()
    const recorder = (this.recorder = wx.getRecorderManager())
    const recordSide = this.data.side
    this.recordCancelled = false
    recorder.onStop(res => {
      if (this.unloaded) return
      this.setData({ recording: false })
      if (this.recordCancelled || !res?.tempFilePath) return
      this.handleRecordedAudio(res.tempFilePath, recordSide)
    })
    recorder.onError(() => {
      if (this.unloaded) return
      this.setData({ recording: false, error: '无法开启麦克风，请检查微信录音权限后重试' })
    })
    this.setData({ recording: true, error: '' })
    recorder.start({
      duration: 30000,
      sampleRate: 16000,
      numberOfChannels: 1,
      encodeBitRate: 32000,
      format: 'mp3'
    })
  },

  stopRecording(cancel) {
    if (!this.data.recording) return
    this.recordCancelled = Boolean(cancel)
    try {
      if (this.recorder) this.recorder.stop()
    } catch (_) {
      this.setData({ recording: false })
    }
  },

  async handleRecordedAudio(filePath, recordSide) {
    const lang = recordSide === 'visitor' ? 'zh' : 'yue'
    const token = (this.asrToken = (this.asrToken || 0) + 1)
    this.setData({ recognizing: true, error: '' })
    try {
      const res = await speech.transcribeFile(filePath, lang, 'audio/mp3')
      if (this.unloaded || token !== this.asrToken) return
      const recognized = (res?.text || '').trim()
      if (!recognized) {
        this.setData({ error: '未听清说话内容，请靠近麦克风重试' })
        return
      }
      const field = recordSide === 'visitor' ? 'visitorText' : 'localText'
      this.setData({ side: recordSide, [field]: recognized.slice(0, 500), error: '' })
      if (this.data.translateAvailable) {
        await this.runTranslate()
      }
    } catch (err) {
      if (this.unloaded || token !== this.asrToken) return
      this.setData({ error: err?.message || '语音识别失败，请重试' })
    } finally {
      if (!this.unloaded && token === this.asrToken) {
        this.setData({ recognizing: false })
      }
    }
  }
})
