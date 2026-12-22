import type { CustomOpenAITTSConfig, TTSVoiceOption, WordTimestamp } from '@/types/tts'

export const DEFAULT_TTS_BASE_URL = 'http://127.0.0.1:8880'

export const RECOMMENDED_KOKORO_VOICES: TTSVoiceOption[] = [
  { id: 'af_heart', name: 'af_heart (US Female · Heart)', lang: 'en-US' },
  { id: 'af_bella', name: 'af_bella (US Female · Bella)', lang: 'en-US' },
  { id: 'am_michael', name: 'am_michael (US Male · Michael)', lang: 'en-US' },
  { id: 'bf_emma', name: 'bf_emma (UK Female · Emma)', lang: 'en-GB' },
  { id: 'af_heart(2)+af_bella(1)', name: 'af_heart(2)+af_bella(1) (Mixed)', lang: 'en-US' },
]

export const RECOMMENDED_ZH_VOICES: TTSVoiceOption[] = [
  { id: 'zf_xiaobei', name: 'zf_xiaobei (中文女声 · 小北)', lang: 'zh-CN' },
  { id: 'zf_xiaoxiao', name: 'zf_xiaoxiao (中文女声 · 晓晓)', lang: 'zh-CN' },
  { id: 'zf_xiaoni', name: 'zf_xiaoni (中文女声 · 小妮)', lang: 'zh-CN' },
  { id: 'zf_xiaoyi', name: 'zf_xiaoyi (中文女声 · 小艺)', lang: 'zh-CN' },
  { id: 'zm_yunxi', name: 'zm_yunxi (中文男声 · 云希)', lang: 'zh-CN' },
  { id: 'zm_yunyang', name: 'zm_yunyang (中文男声 · 云扬)', lang: 'zh-CN' },
]

export const RECOMMENDED_JA_VOICES: TTSVoiceOption[] = [
  { id: 'jf_alpha', name: 'jf_alpha (日本語女性 · Alpha)', lang: 'ja-JP' },
  { id: 'jf_gongitsune', name: 'jf_gongitsune (日本語女性 · Gongitsune)', lang: 'ja-JP' },
  { id: 'jf_nezumi', name: 'jf_nezumi (日本語女性 · Nezumi)', lang: 'ja-JP' },
  { id: 'jf_tebukuro', name: 'jf_tebukuro (日本語女性 · Tebukuro)', lang: 'ja-JP' },
  { id: 'jm_kumo', name: 'jm_kumo (日本語男性 · Kumo)', lang: 'ja-JP' },
]

export type DetectedTTSLanguage = 'en' | 'zh' | 'ja'

export function detectSentenceLanguage(text: string): DetectedTTSLanguage {
  if (!text) return 'en'
  // Presence of Hiragana, Katakana, or half-width Katakana reliably signals Japanese
  if (/[\u3040-\u309F\u30A0-\u30FF\u31F0-\u31FF\uFF65-\uFF9F]/.test(text)) {
    return 'ja'
  }
  // CJK Unified Ideographs without Kana -> Chinese
  if (/[\u4E00-\u9FFF\u3400-\u4DBF]/.test(text)) {
    return 'zh'
  }
  return 'en'
}

export function resolveOpenAIVoiceForText(
  text: string,
  config: CustomOpenAITTSConfig
): string {
  const defaultVoice = config.voice.trim() || 'af_heart'
  if (config.autoDetectLanguage === false) {
    return defaultVoice
  }

  const detected = detectSentenceLanguage(text)
  if (detected === 'ja') {
    return config.jaVoice?.trim() || 'jf_alpha'
  }
  if (detected === 'zh') {
    return config.zhVoice?.trim() || 'zf_xiaobei'
  }
  return defaultVoice
}

export interface TTSEndpoints {
  origin: string
  health: string
  voices: string
  speech: string
  captionedSpeech: string
}

export interface FetchVoicesResult {
  voices: TTSVoiceOption[]
  isFallback: boolean
  httpStatus: number
}

export interface SynthesizedAudioChunk {
  audioUrl: string
  audioFormat: string
  timestamps: WordTimestamp[]
  usedCaptionedEndpoint: boolean
  captionedUnsupported: boolean
}

export interface FormattedTtsError {
  message: string
  isLocalNetworkAccessHint: boolean
  isAbort: boolean
}

export class TtsHttpError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'TtsHttpError'
    this.status = status
  }
}

export function normalizeTtsBaseUrl(rawUrl: string | undefined | null): string {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) {
    return DEFAULT_TTS_BASE_URL
  }

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  let cleaned = withProtocol.replace(/\/+$/, '')

  const suffixes = [
    '/v1/audio/speech',
    '/dev/captioned_speech',
    '/v1/audio/voices',
    '/v1',
  ]

  let changed = true
  while (changed) {
    changed = false
    for (const suffix of suffixes) {
      if (cleaned.toLowerCase().endsWith(suffix)) {
        cleaned = cleaned.slice(0, cleaned.length - suffix.length).replace(/\/+$/, '')
        changed = true
      }
    }
  }

  return cleaned || DEFAULT_TTS_BASE_URL
}

export function getTtsEndpoints(rawUrl: string | undefined | null): TTSEndpoints {
  const origin = normalizeTtsBaseUrl(rawUrl)
  return {
    origin,
    health: `${origin}/health`,
    voices: `${origin}/v1/audio/voices`,
    speech: `${origin}/v1/audio/speech`,
    captionedSpeech: `${origin}/dev/captioned_speech`,
  }
}

export function inferKokoroVoiceLang(voiceId: string): string | undefined {
  const lower = voiceId.trim().toLowerCase()
  if (!lower) return undefined
  if (lower.startsWith('af_') || lower.startsWith('am_')) return 'en-US'
  if (lower.startsWith('bf_') || lower.startsWith('bm_')) return 'en-GB'
  if (lower.startsWith('zf_') || lower.startsWith('zm_')) return 'zh-CN'
  if (lower.startsWith('jf_') || lower.startsWith('jm_')) return 'ja-JP'
  if (lower.startsWith('kf_') || lower.startsWith('km_')) return 'ko-KR'
  if (lower.startsWith('ef_') || lower.startsWith('em_')) return 'es-ES'
  if (lower.startsWith('ff_')) return 'fr-FR'
  if (lower.startsWith('hf_') || lower.startsWith('hm_')) return 'hi-IN'
  if (lower.startsWith('if_') || lower.startsWith('im_')) return 'it-IT'
  if (lower.startsWith('pf_') || lower.startsWith('pm_')) return 'pt-BR'
  return undefined
}

export function parseVoicesResponse(payload: unknown): TTSVoiceOption[] {
  let rawList: unknown[] = []

  if (Array.isArray(payload)) {
    rawList = payload
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>
    if (Array.isArray(obj.voices)) {
      rawList = obj.voices
    } else if (Array.isArray(obj.data)) {
      rawList = obj.data
    }
  }

  const seen = new Set<string>()
  const result: TTSVoiceOption[] = []

  for (const item of rawList) {
    if (typeof item === 'string') {
      const id = item.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      result.push({
        id,
        name: id,
        lang: inferKokoroVoiceLang(id),
      })
      continue
    }

    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      const rawId = record.id ?? record.voice ?? record.name
      const id = typeof rawId === 'string' ? rawId.trim() : ''
      if (!id || seen.has(id)) continue
      seen.add(id)

      const rawName = record.name ?? record.id
      const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : id
      const lang = typeof record.lang === 'string' && record.lang.trim()
        ? record.lang.trim()
        : typeof record.language === 'string' && record.language.trim()
          ? record.language.trim()
          : inferKokoroVoiceLang(id)

      result.push({ id, name, lang })
    }
  }

  return result
}

function buildAuthHeaders(apiKey?: string, includeContentType = false): Record<string, string> {
  const headers: Record<string, string> = {}
  if (includeContentType) {
    headers['Content-Type'] = 'application/json'
  }
  const trimmedKey = apiKey?.trim()
  if (trimmedKey) {
    headers.Authorization = `Bearer ${trimmedKey}`
  }
  return headers
}

export function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(normalizeTtsBaseUrl(url))
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as { name?: string; message?: string }
  return err.name === 'AbortError' || /aborted/i.test(err.message ?? '')
}

export function formatTtsNetworkError(
  error: unknown,
  baseUrl: string,
  pageProtocol?: string
): FormattedTtsError {
  if (isAbortError(error)) {
    return {
      message: 'Request cancelled',
      isLocalNetworkAccessHint: false,
      isAbort: true,
    }
  }

  const rawMessage = error instanceof Error ? error.message : String(error || 'Unknown error')
  const protocol = pageProtocol ?? (typeof window !== 'undefined' ? window.location?.protocol : '')
  const isNetworkFetchError =
    error instanceof TypeError ||
    /failed to fetch|load failed|networkerror|network request failed/i.test(rawMessage)

  const isLocalNetworkAccessHint = Boolean(
    isNetworkFetchError &&
    protocol === 'https:' &&
    isLoopbackUrl(baseUrl)
  )

  return {
    message: rawMessage,
    isLocalNetworkAccessHint,
    isAbort: false,
  }
}

function resolveMimeType(format: string | undefined): string {
  const lower = (format ?? 'mp3').toLowerCase()
  if (lower.includes('wav')) return 'audio/wav'
  if (lower.includes('opus')) return 'audio/opus'
  if (lower.includes('ogg')) return 'audio/ogg'
  if (lower.includes('flac')) return 'audio/flac'
  return 'audio/mpeg'
}

export function getPreviewSampleText(voiceId: string): string {
  const lower = voiceId.trim().toLowerCase()
  if (lower.startsWith('zf_') || lower.startsWith('zm_')) {
    return '你好，这是 ReadBridge 离线语音引擎连接测试。'
  }
  if (lower.startsWith('jf_') || lower.startsWith('jm_')) {
    return 'こんにちは、ReadBridgeの音声テストです。'
  }
  return 'ReadBridge local voice engine connection test succeeded.'
}

export function decodeBase64AudioToBlobUrl(base64Audio: string, format = 'mp3'): string {
  const cleaned = base64Audio.replace(/^data:[^;]+;base64,/i, '').trim()
  let bytes: Uint8Array<ArrayBuffer>

  if (typeof atob === 'function') {
    const binary = atob(cleaned)
    bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
  } else {
    const buf = Buffer.from(cleaned, 'base64')
    bytes = new Uint8Array(buf.byteLength)
    bytes.set(buf)
  }

  const blob = new Blob([bytes], { type: resolveMimeType(format) })
  return URL.createObjectURL(blob)
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError')
  }
  const err = new Error('The operation was aborted.')
  err.name = 'AbortError'
  return err
}

export async function checkTtsHealth(
  baseUrl: string,
  apiKey?: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; payload?: unknown }> {
  const endpoints = getTtsEndpoints(baseUrl)
  const response = await fetch(endpoints.health, {
    method: 'GET',
    headers: buildAuthHeaders(apiKey),
    signal,
  })

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    payload = undefined
  }

  return {
    ok: response.ok,
    status: response.status,
    payload,
  }
}

export async function fetchOpenAIVoices(
  config: Pick<CustomOpenAITTSConfig, 'baseUrl' | 'apiKey'>,
  signal?: AbortSignal
): Promise<FetchVoicesResult> {
  const endpoints = getTtsEndpoints(config.baseUrl)
  const response = await fetch(endpoints.voices, {
    method: 'GET',
    headers: buildAuthHeaders(config.apiKey),
    signal,
  })

  if (response.status === 404) {
    return {
      voices: RECOMMENDED_KOKORO_VOICES,
      isFallback: true,
      httpStatus: 404,
    }
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new TtsHttpError(
      response.status,
      `HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`
    )
  }

  const payload = await response.json()
  const parsed = parseVoicesResponse(payload)
  if (parsed.length === 0) {
    return {
      voices: RECOMMENDED_KOKORO_VOICES,
      isFallback: true,
      httpStatus: response.status,
    }
  }

  return {
    voices: parsed,
    isFallback: false,
    httpStatus: response.status,
  }
}

function normalizeTimestamps(raw: unknown): WordTimestamp[] {
  if (!Array.isArray(raw)) return []
  const result: WordTimestamp[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const word = typeof rec.word === 'string' ? rec.word : ''
    const startTime = typeof rec.start_time === 'number' ? rec.start_time : Number(rec.start_time)
    const endTime = typeof rec.end_time === 'number' ? rec.end_time : Number(rec.end_time)
    if (!word || !Number.isFinite(startTime) || !Number.isFinite(endTime)) continue
    result.push({
      word,
      start_time: startTime,
      end_time: Math.max(startTime, endTime),
    })
  }
  return result
}

export async function synthesizeOpenAITts(params: {
  config: CustomOpenAITTSConfig
  text: string
  signal?: AbortSignal
  forceStandardEndpoint?: boolean
  voiceOverride?: string
}): Promise<SynthesizedAudioChunk> {
  const { config, text, signal, forceStandardEndpoint = false, voiceOverride } = params
  const endpoints = getTtsEndpoints(config.baseUrl)
  const model = config.model.trim() || 'kokoro'
  const voice = voiceOverride?.trim() || resolveOpenAIVoiceForText(text, config)
  const responseFormat = config.responseFormat || 'mp3'

  const tryCaptioned = Boolean(config.enableWordTimestamps && !forceStandardEndpoint)
  let captionedUnsupported = false

  if (tryCaptioned) {
    const response = await fetch(endpoints.captionedSpeech, {
      method: 'POST',
      headers: buildAuthHeaders(config.apiKey, true),
      signal,
      body: JSON.stringify({
        model,
        input: text,
        voice,
        response_format: responseFormat,
        // Always synthesize at 1.0x so client playbackRate can scale without re-synthesis.
        speed: 1.0,
        stream: false,
      }),
    })

    if (response.status === 404 || response.status === 405 || response.status === 501) {
      captionedUnsupported = true
    } else if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new TtsHttpError(
        response.status,
        `HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`
      )
    } else {
      const data = (await response.json()) as {
        audio?: string
        audio_format?: string
        timestamps?: unknown
      }

      if (signal?.aborted) {
        throw createAbortError()
      }
      if (!data.audio || typeof data.audio !== 'string') {
        throw new Error('TTS server returned empty audio payload')
      }

      const audioUrl = decodeBase64AudioToBlobUrl(data.audio, data.audio_format || responseFormat)
      if (signal?.aborted) {
        URL.revokeObjectURL(audioUrl)
        throw createAbortError()
      }

      return {
        audioUrl,
        audioFormat: data.audio_format || responseFormat,
        timestamps: normalizeTimestamps(data.timestamps),
        usedCaptionedEndpoint: true,
        captionedUnsupported: false,
      }
    }
  }

  const speechResponse = await fetch(endpoints.speech, {
    method: 'POST',
    headers: buildAuthHeaders(config.apiKey, true),
    signal,
    body: JSON.stringify({
      model,
      input: text,
      voice,
      response_format: responseFormat,
      speed: 1.0,
    }),
  })

  if (!speechResponse.ok) {
    const detail = await speechResponse.text().catch(() => '')
    throw new TtsHttpError(
      speechResponse.status,
      `HTTP ${speechResponse.status}${detail ? `: ${detail.slice(0, 160)}` : ''}`
    )
  }

  const buffer = await speechResponse.arrayBuffer()
  if (signal?.aborted) {
    throw createAbortError()
  }

  const blob = new Blob([buffer], { type: resolveMimeType(responseFormat) })
  const audioUrl = URL.createObjectURL(blob)
  if (signal?.aborted) {
    URL.revokeObjectURL(audioUrl)
    throw createAbortError()
  }

  return {
    audioUrl,
    audioFormat: responseFormat,
    timestamps: [],
    usedCaptionedEndpoint: false,
    captionedUnsupported,
  }
}
