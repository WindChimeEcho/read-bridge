import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TTS_BASE_URL,
  RECOMMENDED_KOKORO_VOICES,
  ReaderTTSEngine,
  alignTimestampsToUnit,
  buildChapterReadUnits,
  detectSentenceLanguage,
  fetchOpenAIVoices,
  findActiveTimestampIndex,
  findUnitIndexForLine,
  formatTtsNetworkError,
  getTtsEndpoints,
  normalizeTtsBaseUrl,
  parseVoicesResponse,
  resolveOpenAIVoiceForText,
  segmentTextWithIntl,
  synthesizeOpenAITts,
} from '../services/tts'
import { READING_THEME_PALETTES } from '../config/theme'
import {
  DEFAULT_CUSTOM_OPENAI_TTS_CONFIG,
  mergeTTSState,
  useTTSStore,
} from '../store/useTTSStore'
import type { CustomOpenAITTSConfig, TTSConfig } from '../types/tts'

function makeConfig(overrides: Partial<CustomOpenAITTSConfig> = {}): TTSConfig {
  return {
    system: { voiceType: 'Google US English', speedRatio: 1.0 },
    custom_openai: { ...DEFAULT_CUSTOM_OPENAI_TTS_CONFIG, ...overrides },
    volcengine: { voiceType: '', speedRatio: 1.0, appid: '', token: '' },
  }
}

class MockAudioElement {
  src = ''
  playbackRate = 1.0
  preservesPitch = false
  paused = true
  currentTime = 0
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  playCount = 0

  async play() {
    this.paused = false
    this.playCount += 1
  }

  pause() {
    this.paused = true
  }

  removeAttribute() {}

  load() {}
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('normalizeTtsBaseUrl & endpoint derivation', () => {
  it('defaults to http://127.0.0.1:8880 and strips trailing slashes and /v1 suffixes', () => {
    expect(normalizeTtsBaseUrl('')).toBe(DEFAULT_TTS_BASE_URL)
    expect(normalizeTtsBaseUrl('   ')).toBe(DEFAULT_TTS_BASE_URL)
    expect(normalizeTtsBaseUrl('http://127.0.0.1:8880/')).toBe('http://127.0.0.1:8880')
    expect(normalizeTtsBaseUrl('http://127.0.0.1:8880/v1')).toBe('http://127.0.0.1:8880')
    expect(normalizeTtsBaseUrl('http://127.0.0.1:8880/v1/')).toBe('http://127.0.0.1:8880')
    expect(normalizeTtsBaseUrl('https://tts.example.com/proxy/v1/audio/speech')).toBe(
      'https://tts.example.com/proxy'
    )
    expect(normalizeTtsBaseUrl('127.0.0.1:8880/v1')).toBe('http://127.0.0.1:8880')

    expect(getTtsEndpoints('http://127.0.0.1:8880/v1/')).toEqual({
      origin: 'http://127.0.0.1:8880',
      health: 'http://127.0.0.1:8880/health',
      voices: 'http://127.0.0.1:8880/v1/audio/voices',
      speech: 'http://127.0.0.1:8880/v1/audio/speech',
      captionedSpeech: 'http://127.0.0.1:8880/dev/captioned_speech',
    })
  })
})

describe('parseVoicesResponse & fetchOpenAIVoices', () => {
  it('handles both string-array and object-array /v1/audio/voices formats', () => {
    const stringShape = parseVoicesResponse({ voices: ['af_heart', 'bf_emma', 'zf_xiaobei'] })
    expect(stringShape).toEqual([
      { id: 'af_heart', name: 'af_heart', lang: 'en-US' },
      { id: 'bf_emma', name: 'bf_emma', lang: 'en-GB' },
      { id: 'zf_xiaobei', name: 'zf_xiaobei', lang: 'zh-CN' },
    ])

    const objectShape = parseVoicesResponse({
      voices: [
        { id: 'af_heart', name: 'Heart', target_quality: 'A' },
        { id: 'am_michael', name: 'Michael', lang: 'en-US' },
      ],
    })
    expect(objectShape).toEqual([
      { id: 'af_heart', name: 'Heart', lang: 'en-US' },
      { id: 'am_michael', name: 'Michael', lang: 'en-US' },
    ])
  })

  it('degrades smoothly to recommended presets when /v1/audio/voices returns 404', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Not Found', { status: 404 }))
    )

    const result = await fetchOpenAIVoices({
      baseUrl: 'http://127.0.0.1:8880',
      apiKey: '',
    })

    expect(result.isFallback).toBe(true)
    expect(result.httpStatus).toBe(404)
    expect(result.voices).toEqual(RECOMMENDED_KOKORO_VOICES)
  })
})

describe('synthesizeOpenAITts contract & fallback', () => {
  it('posts stream:false and speed:1.0 to /dev/captioned_speech and handles null timestamps', async () => {
    const fakeBase64 = Buffer.from('fake-mp3-bytes').toString('base64')
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({
          audio: fakeBase64,
          audio_format: 'mp3',
          timestamps: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const createdUrls: string[] = []
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => {
        const u = `blob:mock-${createdUrls.length}`
        createdUrls.push(u)
        return u
      }),
      revokeObjectURL: vi.fn(),
    })

    const res = await synthesizeOpenAITts({
      config: { ...DEFAULT_CUSTOM_OPENAI_TTS_CONFIG, speedRatio: 1.5 },
      text: 'Hello world.',
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [calledUrl, init] = fetchMock.mock.calls[0]
    expect(calledUrl).toBe('http://127.0.0.1:8880/dev/captioned_speech')
    const sentBody = JSON.parse(String(init?.body))
    expect(sentBody).toMatchObject({
      model: 'kokoro',
      input: 'Hello world.',
      voice: 'af_heart',
      response_format: 'mp3',
      speed: 1.0,
      stream: false,
    })
    expect(res.usedCaptionedEndpoint).toBe(true)
    expect(res.timestamps).toEqual([])
    expect(res.audioUrl).toBe('blob:mock-0')
  })

  it('falls back to /v1/audio/speech when /dev/captioned_speech returns 404', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/dev/captioned_speech')) {
        return new Response('Not Found', { status: 404 })
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:fallback-audio'),
      revokeObjectURL: vi.fn(),
    })

    const res = await synthesizeOpenAITts({
      config: DEFAULT_CUSTOM_OPENAI_TTS_CONFIG,
      text: 'Fallback sentence.',
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toBe('http://127.0.0.1:8880/v1/audio/speech')
    expect(res.usedCaptionedEndpoint).toBe(false)
    expect(res.captionedUnsupported).toBe(true)
    expect(res.timestamps).toEqual([])
    expect(res.audioUrl).toBe('blob:fallback-audio')
  })

  it('routes Chinese and Japanese text to zhVoice/jaVoice and honors explicit voiceOverride', async () => {
    const fakeBase64 = Buffer.from('mp3').toString('base64')
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ audio: fakeBase64, audio_format: 'mp3', timestamps: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:lang-test'),
      revokeObjectURL: vi.fn(),
    })

    await synthesizeOpenAITts({ config: DEFAULT_CUSTOM_OPENAI_TTS_CONFIG, text: '你好世界。' })
    await synthesizeOpenAITts({ config: DEFAULT_CUSTOM_OPENAI_TTS_CONFIG, text: 'こんにちは世界。' })
    await synthesizeOpenAITts({
      config: DEFAULT_CUSTOM_OPENAI_TTS_CONFIG,
      text: '你好世界。',
      voiceOverride: 'zf_xiaoxiao',
    })

    const bodies = fetchMock.mock.calls.map(call => JSON.parse(String(call[1]?.body)))
    expect(bodies[0].voice).toBe('zf_xiaobei')
    expect(bodies[1].voice).toBe('jf_alpha')
    expect(bodies[2].voice).toBe('zf_xiaoxiao')
  })
})

describe('textChunker & wordAlignment', () => {
  it('preserves abbreviations and normalizes chunk lengths to 80-350 chars', () => {
    const text =
      'Dr. Smith met Mr. Jones at 10 a.m. outside the station. They talked briefly about the upcoming expedition. It was cold. Yet nobody turned back because the forecast looked promising enough for an early departure across the ridge.'
    const chunks = segmentTextWithIntl(text, 'en')
    expect(chunks.length).toBeGreaterThanOrEqual(1)
    expect(chunks[0]).toContain('Dr. Smith met Mr. Jones')
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(350)
    }
  })

  it('keeps each rendered line as its own unit(s) so only one line highlights at a time', () => {
    const lines = [
      'First short sentence.',
      'Second sentence continues here to exceed eighty characters comfortably in this unit.',
      '',
      'Another paragraph starts cleanly.',
    ]
    const units = buildChapterReadUnits(lines, 'en')
    expect(units).toHaveLength(3)
    expect(units[0].lineIndices).toEqual([0])
    expect(units[1].lineIndices).toEqual([1])
    expect(units[2].lineIndices).toEqual([3])
    expect(findUnitIndexForLine(units, 0)).toBe(0)
    expect(findUnitIndexForLine(units, 1)).toBe(1)
    expect(findUnitIndexForLine(units, 2)).toBe(2)
    expect(findUnitIndexForLine(units, 3)).toBe(2)

    const aligned = alignTimestampsToUnit(units[1], [
      { word: 'Second', start_time: 0.0, end_time: 0.3 },
      { word: 'sentence', start_time: 0.3, end_time: 0.6 },
      { word: 'comfortably', start_time: 1.5, end_time: 2.1 },
    ])
    expect(aligned[0]).toMatchObject({ lineIndex: 1, startOffset: 0, endOffset: 6 })
    expect(aligned[1]).toMatchObject({ lineIndex: 1, startOffset: 7, endOffset: 15 })
    expect(findActiveTimestampIndex(aligned, 0.45, 0)).toBe(1)
    expect(findActiveTimestampIndex(aligned, 1.8, -1)).toBe(2)
    expect(findActiveTimestampIndex(aligned, 0.8, 1)).toBe(-1)
  })

  it('auto-detects EN / ZH / JA text and resolves the matching Kokoro voice', () => {
    expect(detectSentenceLanguage('Hello world, 123.')).toBe('en')
    expect(detectSentenceLanguage('你好，这是一段中文正文。')).toBe('zh')
    expect(detectSentenceLanguage('こんにちは、日本語の文章です。')).toBe('ja')
    expect(detectSentenceLanguage('カタカナのテスト')).toBe('ja')

    expect(resolveOpenAIVoiceForText('Hello world.', DEFAULT_CUSTOM_OPENAI_TTS_CONFIG)).toBe('af_heart')
    expect(resolveOpenAIVoiceForText('你好世界。', DEFAULT_CUSTOM_OPENAI_TTS_CONFIG)).toBe('zf_xiaobei')
    expect(resolveOpenAIVoiceForText('こんにちは世界。', DEFAULT_CUSTOM_OPENAI_TTS_CONFIG)).toBe('jf_alpha')
    expect(
      resolveOpenAIVoiceForText('你好世界。', {
        ...DEFAULT_CUSTOM_OPENAI_TTS_CONFIG,
        autoDetectLanguage: false,
      })
    ).toBe('af_heart')
  })

  it('provides reading highlight tokens for the finalized Sage Green palette across themes', () => {
    for (const theme of ['dark', 'paper', 'light'] as const) {
      const palette = READING_THEME_PALETTES[theme]
      expect(palette.accent).toBeTruthy()
      expect(palette.accentContrastText).toBeTruthy()
      expect(palette.tocActiveBorder).toBeTruthy()
      expect(palette.tocActiveText).toBeTruthy()
      expect(palette.ttsSentenceBg).toBeTruthy()
      expect(palette.ttsWordBg).toBeTruthy()
      expect(palette.ttsWordText).toBeTruthy()
      expect(palette.ttsWordUnderline).toBeTruthy()
    }
    expect(READING_THEME_PALETTES.paper.accent).toBe('#2F7D5D')
    expect(READING_THEME_PALETTES.light.accent).toBe('#2F7D5D')
    expect(READING_THEME_PALETTES.dark.accent).toBe('#52B78F')
  })

  it('aligns short 1-2 character CJK word timestamps without false boundary skipping', () => {
    const units = buildChapterReadUnits(['今天天气真好，我们去散步吧。'], 'zh-CN')
    expect(units).toHaveLength(1)
    const aligned = alignTimestampsToUnit(units[0], [
      { word: '今天', start_time: 0.0, end_time: 0.3 },
      { word: '天气', start_time: 0.3, end_time: 0.6 },
      { word: '我们', start_time: 0.9, end_time: 1.2 },
    ])
    expect(aligned).toHaveLength(3)
    expect(aligned[0]).toMatchObject({ lineIndex: 0, startOffset: 0, endOffset: 2 })
    expect(aligned[1]).toMatchObject({ lineIndex: 0, startOffset: 2, endOffset: 4 })
    expect(aligned[2]).toMatchObject({ lineIndex: 0, startOffset: 7, endOffset: 9 })
  })

  it('preserves exact source offsets when splitting >350 char CJK and multi-space English lines', () => {
    const longZhLine =
      Array.from({ length: 12 }, (_, idx) =>
        `第${idx + 1}段中文长文测试句子，包含独特编号标记#${idx + 1}以模拟真实段落内容，用来验证超长行内部切分偏移。`
      ).join('') +
      '最后一句包含关键目标词用于验证逐词高亮定位精确性。' +
      Array.from({ length: 5 }, (_, idx) =>
        `补充尾段${idx + 1}继续延长整行长度，确保触发多次三百五十字符上限的行内分段。`
      ).join('')
    expect(longZhLine.length).toBeGreaterThan(350)

    const zhUnits = buildChapterReadUnits([longZhLine], 'zh-CN')
    expect(zhUnits.length).toBeGreaterThan(1)
    for (const u of zhUnits) {
      expect(u.lineIndices).toEqual([0])
      expect(u.spans).toHaveLength(1)
      expect(longZhLine.slice(u.spans[0].startOffset, u.spans[0].endOffset)).toBe(u.text)
    }

    const targetUnit = zhUnits.find(u => u.text.includes('关键目标词'))
    expect(targetUnit).toBeDefined()
    const prefixIndex = targetUnit!.text.indexOf('关键目标词')
    const sampleTs: Array<{ word: string; start_time: number; end_time: number }> = []
    for (let pos = 0; pos < prefixIndex; pos += 50) {
      sampleTs.push({
        word: targetUnit!.text.slice(pos, Math.min(prefixIndex, pos + 8)),
        start_time: pos * 0.01,
        end_time: pos * 0.01 + 0.1,
      })
    }
    sampleTs.push({ word: '关键目标词', start_time: 5.0, end_time: 5.6 })
    const alignedZh = alignTimestampsToUnit(targetUnit!, sampleTs)
    const matchedZh = alignedZh.find(item => item.word === '关键目标词')
    expect(matchedZh).toBeDefined()
    expect(longZhLine.slice(matchedZh!.startOffset, matchedZh!.endOffset)).toBe('关键目标词')

    const longEnLine =
      Array.from({ length: 8 }, (_, idx) =>
        `Sentence ${idx + 1} has   multiple spaces and unique marker token${idx + 1} for chunking verification.  `
      ).join('') +
      'TargetToken appears right here for exact alignment check. ' +
      Array.from({ length: 4 }, (_, idx) =>
        `Trailing clause ${idx + 1} extends the paragraph well past three hundred fifty characters. `
      ).join('')
    const enUnits = buildChapterReadUnits([longEnLine], 'en')
    expect(enUnits.length).toBeGreaterThan(1)
    for (const u of enUnits) {
      expect(longEnLine.slice(u.spans[0].startOffset, u.spans[0].endOffset)).toBe(u.text)
    }
    const enTarget = enUnits.find(u => u.text.includes('TargetToken'))
    expect(enTarget).toBeDefined()
    const enPrefix = enTarget!.text.indexOf('TargetToken')
    const enTs: Array<{ word: string; start_time: number; end_time: number }> = []
    for (let pos = 0; pos < enPrefix; pos += 50) {
      const m = enTarget!.text.slice(pos).match(/[A-Za-z0-9]+/)
      if (m) {
        enTs.push({ word: m[0], start_time: pos * 0.01, end_time: pos * 0.01 + 0.1 })
      }
    }
    enTs.push({ word: 'TargetToken', start_time: 5.0, end_time: 5.5 })
    const alignedEn = alignTimestampsToUnit(enTarget!, enTs)
    const matchedEn = alignedEn.find(item => item.word === 'TargetToken')
    expect(matchedEn).toBeDefined()
    expect(longEnLine.slice(matchedEn!.startOffset, matchedEn!.endOffset)).toBe('TargetToken')
  })
})

describe('ReaderTTSEngine scheduling, speed control & Blob revocation', () => {
  it('enforces single-concurrency prefetch (ahead=2), live playbackRate updates, and window eviction', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const synthesizedIndices: number[] = []
    const revokedUrls: string[] = []
    const audioInstances: MockAudioElement[] = []

    const lines = Array.from({ length: 10 }, (_, idx) =>
      `Sentence number ${idx} is deliberately long enough to stand as its own reading unit in the test suite.`
    )
    const units = buildChapterReadUnits(lines, 'en')

    const synthesize = vi.fn(async ({ text, signal }: Parameters<typeof synthesizeOpenAITts>[0]) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      const match = /Sentence number (\d+)/.exec(text)
      const idx = match ? Number(match[1]) : -1
      synthesizedIndices.push(idx)

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 10)
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer)
            const err = new Error('Aborted')
            err.name = 'AbortError'
            reject(err)
          },
          { once: true }
        )
      })

      inFlight -= 1
      return {
        audioUrl: `blob:unit-${idx}`,
        audioFormat: 'mp3',
        timestamps: [],
        usedCaptionedEndpoint: true,
        captionedUnsupported: false,
      }
    })

    const engine = new ReaderTTSEngine('custom_openai', makeConfig(), {
      synthesize: async params => {
        try {
          return await synthesize(params)
        } catch (err) {
          inFlight = Math.max(0, inFlight - 1)
          throw err
        }
      },
      revokeObjectUrl: url => revokedUrls.push(url),
      createAudio: () => {
        const inst = new MockAudioElement()
        audioInstances.push(inst)
        return inst as unknown as HTMLAudioElement
      },
    })

    engine.setUnits(units)
    await engine.playFromUnit(0)

    // Wait for background serial prefetch of units 1 and 2
    await new Promise(resolve => setTimeout(resolve, 80))

    expect(maxInFlight).toBe(1)
    expect(synthesizedIndices).toEqual([0, 1, 2])
    expect(engine.getState().prefetchedCount).toBe(2)

    // Changing speed updates playbackRate immediately without re-synthesizing
    const callCountBeforeSpeed = synthesize.mock.calls.length
    engine.setSpeed(1.45)
    expect(audioInstances[0].playbackRate).toBe(1.45)
    expect(audioInstances[0].preservesPitch).toBe(true)
    expect(synthesize.mock.calls.length).toBe(callCountBeforeSpeed)

    // Advance sequentially to unit 8 so unit 0 slides outside [active - 5 .. active + 2]
    for (let step = 0; step < 8; step += 1) {
      audioInstances[audioInstances.length - 1].onended?.()
      await new Promise(resolve => setTimeout(resolve, 45))
    }

    expect(maxInFlight).toBe(1)
    expect(revokedUrls).toContain('blob:unit-0')
    expect(revokedUrls).toContain('blob:unit-1')

    engine.destroy()
    // Remaining cached entries in window must also be revoked on destroy
    expect(revokedUrls.length).toBeGreaterThanOrEqual(8)
  })

  it('aborts in-flight prefetch immediately when jumping to a distant sentence', async () => {
    const abortedTexts: string[] = []
    const revokedUrls: string[] = []

    const lines = Array.from({ length: 6 }, (_, idx) =>
      `Paragraph block ${idx} is sufficiently long to avoid merging with neighbors during chunking.`
    )
    const units = buildChapterReadUnits(lines, 'en')

    const engine = new ReaderTTSEngine('custom_openai', makeConfig(), {
      synthesize: async ({ text, signal }) => {
        if (text.includes('block 1')) {
          await new Promise<void>((_, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                abortedTexts.push(text)
                const err = new Error('Aborted')
                err.name = 'AbortError'
                reject(err)
              },
              { once: true }
            )
          })
        }
        return {
          audioUrl: `blob:${text.slice(0, 18)}`,
          audioFormat: 'mp3',
          timestamps: [],
          usedCaptionedEndpoint: true,
          captionedUnsupported: false,
        }
      },
      revokeObjectUrl: url => revokedUrls.push(url),
      createAudio: () => new MockAudioElement() as unknown as HTMLAudioElement,
    })

    engine.setUnits(units)
    await engine.playFromUnit(0)
    await new Promise(resolve => setTimeout(resolve, 15))
    // Prefetch for block 1 is now in-flight; jump immediately to block 5
    await engine.playFromUnit(5)

    expect(abortedTexts.some(t => t.includes('block 1'))).toBe(true)
    expect(engine.getState().currentUnitIndex).toBe(5)
    expect(engine.getState().status).toBe('playing')
    engine.destroy()
    expect(revokedUrls.length).toBeGreaterThanOrEqual(1)
  })

  it('pauses while loading the next sentence after onended and resumes the next sentence instead of replaying the previous one', async () => {
    const audioInstances: MockAudioElement[] = []
    let releaseUnit1!: () => void
    const unit1Gate = new Promise<void>(resolve => {
      releaseUnit1 = resolve
    })

    const lines = [
      'Sentence zero is definitely longer than eighty characters to form its own playback unit cleanly.',
      'Sentence one is also longer than eighty characters so that it forms the second playback unit cleanly.',
    ]
    const units = buildChapterReadUnits(lines, 'en')

    let synthCount = 0
    const engine = new ReaderTTSEngine('custom_openai', makeConfig(), {
      synthesize: async ({ text, signal }) => {
        synthCount += 1
        if (text.includes('Sentence one') && synthCount === 2) {
          await new Promise<void>((resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('Aborted')
                err.name = 'AbortError'
                reject(err)
              },
              { once: true }
            )
            void unit1Gate.then(resolve)
          })
        }
        const idx = text.includes('Sentence zero') ? 0 : 1
        return {
          audioUrl: `blob:pause-test-${idx}-${synthCount}`,
          audioFormat: 'mp3',
          timestamps: [],
          usedCaptionedEndpoint: true,
          captionedUnsupported: false,
        }
      },
      revokeObjectUrl: vi.fn(),
      createAudio: () => {
        const inst = new MockAudioElement()
        audioInstances.push(inst)
        return inst as unknown as HTMLAudioElement
      },
    })

    engine.setUnits(units)
    await engine.playFromUnit(0)
    expect(audioInstances).toHaveLength(1)
    expect(audioInstances[0].src).toContain('pause-test-0')

    // End sentence 0 while sentence 1 synthesis is still pending -> engine moves to unit 1 in loading state
    audioInstances[0].onended?.()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(engine.getState().currentUnitIndex).toBe(1)
    expect(engine.getState().status).toBe('loading')

    // Pause while loading, then resume -> must play sentence 1 (not replay sentence 0)
    engine.pause()
    expect(engine.getState().status).toBe('paused')
    releaseUnit1()

    await engine.resume()
    expect(engine.getState().status).toBe('playing')
    expect(engine.getState().currentUnitIndex).toBe(1)
    expect(audioInstances).toHaveLength(2)
    expect(audioInstances[1].src).toContain('pause-test-1')

    engine.destroy()
  })

  it('transitions to error on audio decode failure or synthesis error and recovers on replay', async () => {
    const audioInstances: MockAudioElement[] = []
    let failFirstSynth = true
    const lines = [
      'Error recovery unit zero is long enough to remain an independent chunk during playback.',
      'Error recovery unit one is long enough to remain an independent chunk during playback.',
    ]
    const units = buildChapterReadUnits(lines, 'en')

    const engine = new ReaderTTSEngine('custom_openai', makeConfig(), {
      synthesize: async ({ text }) => {
        if (failFirstSynth) {
          failFirstSynth = false
          throw new Error('Upstream 500')
        }
        return {
          audioUrl: `blob:recover-${text.includes('one') ? 1 : 0}`,
          audioFormat: 'mp3',
          timestamps: [],
          usedCaptionedEndpoint: true,
          captionedUnsupported: false,
        }
      },
      revokeObjectUrl: vi.fn(),
      createAudio: () => {
        const inst = new MockAudioElement()
        audioInstances.push(inst)
        return inst as unknown as HTMLAudioElement
      },
    })

    engine.setUnits(units)
    await engine.playFromUnit(0)
    expect(engine.getState().status).toBe('error')
    expect(engine.getState().errorMessage).toContain('Upstream 500')

    await engine.playFromUnit(0)
    expect(engine.getState().status).toBe('playing')
    expect(audioInstances).toHaveLength(1)

    audioInstances[0].onerror?.()
    expect(engine.getState().status).toBe('error')

    await engine.playFromUnit(1)
    expect(engine.getState().status).toBe('playing')
    expect(engine.getState().currentUnitIndex).toBe(1)

    engine.destroy()
  })

  it('supports browser_native SpeechSynthesis play, pause, resume, and onboundary word highlighting', async () => {
    const spokenUtterances: Array<{
      text: string
      rate: number
      onboundary: ((e: { name: string; charIndex: number; charLength?: number }) => void) | null
      onend: (() => void) | null
      onerror: ((e: { error: string }) => void) | null
    }> = []

    const speechMock = {
      paused: false,
      getVoices: vi.fn(() => [{ name: 'Mock Voice', lang: 'en-US' }]),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      cancel: vi.fn(() => {
        speechMock.paused = false
      }),
      pause: vi.fn(() => {
        speechMock.paused = true
      }),
      resume: vi.fn(() => {
        speechMock.paused = false
      }),
      speak: vi.fn((u: (typeof spokenUtterances)[number]) => {
        spokenUtterances.push(u)
      }),
    }

    class MockUtterance {
      text: string
      rate = 1
      voice: unknown = null
      onboundary = null
      onend = null
      onerror = null
      constructor(text: string) {
        this.text = text
      }
    }

    vi.stubGlobal('window', { speechSynthesis: speechMock })
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance)

    const units = buildChapterReadUnits([
      'Browser native speech synthesis plays smoothly across sentences with word boundaries.',
    ], 'en')

    const engine = new ReaderTTSEngine('browser_native', {
      ...makeConfig(),
      system: { voiceType: 'Mock Voice', speedRatio: 1.2 },
    })

    engine.mount()
    engine.setUnits(units)
    await engine.playFromUnit(0)
    expect(engine.getState().status).toBe('playing')
    expect(spokenUtterances).toHaveLength(1)
    expect(spokenUtterances[0].rate).toBe(1.2)

    spokenUtterances[0].onboundary?.({ name: 'word', charIndex: 8, charLength: 6 })
    expect(engine.getState().activeWordRange).toEqual({
      lineIndex: 0,
      startOffset: 8,
      endOffset: 14,
    })

    engine.pause()
    expect(engine.getState().status).toBe('paused')
    expect(speechMock.pause).toHaveBeenCalledTimes(1)

    await engine.resume()
    expect(engine.getState().status).toBe('playing')
    expect(speechMock.resume).toHaveBeenCalledTimes(1)

    spokenUtterances[0].onend?.()
    expect(engine.getState().status).toBe('idle')

    engine.destroy()
    expect(speechMock.removeEventListener).toHaveBeenCalledTimes(1)
  })

  it('pauses on togglePlayPause during loading and invalidates cache when zhVoice/jaVoice/autoDetectLanguage changes', async () => {
    const revokedUrls: string[] = []
    let synthCalls = 0
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => {
      releaseFirst = resolve
    })

    const engine = new ReaderTTSEngine('custom_openai', makeConfig(), {
      synthesize: async ({ signal }) => {
        synthCalls += 1
        if (synthCalls === 1) {
          await new Promise<void>((resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                const err = new Error('Aborted')
                err.name = 'AbortError'
                reject(err)
              },
              { once: true }
            )
            void firstGate.then(resolve)
          })
        }
        return {
          audioUrl: `blob:cfg-${synthCalls}`,
          audioFormat: 'mp3',
          timestamps: [],
          usedCaptionedEndpoint: true,
          captionedUnsupported: false,
        }
      },
      revokeObjectUrl: url => revokedUrls.push(url),
      createAudio: () => new MockAudioElement() as unknown as HTMLAudioElement,
    })

    engine.setUnits(buildChapterReadUnits(['你好世界，这是一句中文。'], 'zh-CN'))
    const playPromise = engine.playFromUnit(0)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(engine.getState().status).toBe('loading')

    // Toggling while loading pauses cleanly without starting a duplicate request
    await engine.togglePlayPause()
    expect(engine.getState().status).toBe('paused')
    expect(synthCalls).toBe(1)
    releaseFirst()
    await playPromise

    // Resume plays and caches blob:cfg-2
    await engine.resume()
    expect(engine.getState().status).toBe('playing')
    expect(synthCalls).toBe(2)

    // Updating zhVoice invalidates cache and stops playback
    engine.updateConfig('custom_openai', makeConfig({ zhVoice: 'zf_xiaoxiao' }))
    expect(engine.getState().status).toBe('idle')
    expect(revokedUrls).toContain('blob:cfg-2')

    engine.destroy()
  })
})

describe('formatTtsNetworkError & store migration', () => {
  it('flags Local Network Access hint when https page fails to fetch 127.0.0.1', () => {
    const err = new TypeError('Failed to fetch')
    const formatted = formatTtsNetworkError(err, 'http://127.0.0.1:8880', 'https:')
    expect(formatted.isLocalNetworkAccessHint).toBe(true)

    const nonLocal = formatTtsNetworkError(err, 'https://api.openai.com/v1', 'https:')
    expect(nonLocal.isLocalNetworkAccessHint).toBe(false)
  })

  it('migrates legacy system provider to browser_native and populates custom_openai defaults', () => {
    const current = useTTSStore.getState()
    const migrated = mergeTTSState(
      {
        ttsProvider: 'system',
        ttsConfig: {
          system: { voiceType: 'Microsoft Aria', speedRatio: 1.25 },
        },
        ttsGlobalConfig: {
          autoSentenceTTS: false,
          autoWordTTS: true,
        },
      },
      current
    )

    expect(migrated.ttsProvider).toBe('browser_native')
    expect(migrated.ttsConfig.system.voiceType).toBe('Microsoft Aria')
    expect(migrated.ttsConfig.custom_openai.baseUrl).toBe('http://127.0.0.1:8880')
    expect(migrated.ttsConfig.custom_openai.voice).toBe('af_heart')
    expect(migrated.ttsConfig.custom_openai.zhVoice).toBe('zf_xiaobei')
    expect(migrated.ttsConfig.custom_openai.jaVoice).toBe('jf_alpha')
    expect(migrated.ttsConfig.custom_openai.autoDetectLanguage).toBe(true)
    expect(migrated.ttsGlobalConfig.autoScrollFollow).toBe(true)
  })
})
