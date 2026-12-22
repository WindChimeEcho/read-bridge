import { getSystemTTSDriver } from '@/services/platform/ttsAdapter'
import { clampTTSSpeed } from '@/store/useTTSStore'
import {
  type CustomOpenAITTSConfig,
  type TTSConfig,
  type TTSProviderType,
  normalizeTTSProvider,
} from '@/types/tts'
import { isTauriAndroid } from '@/utils/platform'
import {
  type SynthesizedAudioChunk,
  formatTtsNetworkError,
  isAbortError,
  normalizeTtsBaseUrl,
  synthesizeOpenAITts,
} from './openaiCompatible'
import { type ReadUnit } from './textChunker'
import {
  type AlignedWordTimestamp,
  alignTimestampsToUnit,
  findActiveTimestampIndex,
} from './wordAlignment'

export const READER_TTS_PREFETCH_AHEAD = 2
export const READER_TTS_RETAIN_PAST = 5

export type ReaderTTSStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error'

export interface ActiveWordRange {
  lineIndex: number
  startOffset: number
  endOffset: number
}

export interface ReaderTTSState {
  status: ReaderTTSStatus
  provider: TTSProviderType
  currentUnitIndex: number
  totalUnits: number
  activePrimaryLineIndex: number | null
  activeLineIndices: number[]
  activeWordRange: ActiveWordRange | null
  prefetchedCount: number
  speedRatio: number
  errorMessage: string | null
  isLocalNetworkAccessHint: boolean
}

export interface CachedAudioEntry {
  unitIndex: number
  cacheKey: string
  audioUrl: string
  alignedTimestamps: AlignedWordTimestamp[]
}

export interface ReaderTTSEngineDeps {
  synthesize?: typeof synthesizeOpenAITts
  revokeObjectUrl?: (url: string) => void
  createAudio?: () => HTMLAudioElement
  requestAnimationFrame?: (cb: FrameRequestCallback) => number
  cancelAnimationFrame?: (id: number) => void
  onBeforePlay?: () => void
}

type StateListener = (state: ReaderTTSState) => void

function buildSynthesisCacheKey(config: CustomOpenAITTSConfig): string {
  return JSON.stringify([
    normalizeTtsBaseUrl(config.baseUrl),
    config.model.trim() || 'kokoro',
    config.voice.trim() || 'af_heart',
    config.zhVoice?.trim() || 'zf_xiaobei',
    config.jaVoice?.trim() || 'jf_alpha',
    config.autoDetectLanguage !== false,
    config.responseFormat || 'mp3',
    Boolean(config.enableWordTimestamps),
  ])
}

function defaultRevokeObjectUrl(url: string): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

export class ReaderTTSEngine {
  private units: ReadUnit[] = []
  private config: TTSConfig
  private provider: TTSProviderType
  private status: ReaderTTSStatus = 'idle'
  private currentUnitIndex = -1
  private activeWordRange: ActiveWordRange | null = null
  private errorMessage: string | null = null
  private isLocalNetworkAccessHint = false

  private cache = new Map<number, CachedAudioEntry>()
  private cacheSignature = ''
  private captionedUnsupportedOrigins = new Set<string>()

  private activeController: AbortController | null = null
  private prefetchController: AbortController | null = null
  private prefetchPromise: Promise<void> | null = null
  private inFlightPromise: Promise<unknown> | null = null
  private playbackGeneration = 0

  private audio: HTMLAudioElement | null = null
  private rafId: number | null = null
  private lastWordHintIndex = -1
  private nativeUtteranceToken = 0
  private nativeVoices: SpeechSynthesisVoice[] = []
  private nativeVoicesHandler: (() => void) | null = null
  private listeners = new Set<StateListener>()

  private readonly synthesizeFn: typeof synthesizeOpenAITts
  private readonly revokeUrlFn: (url: string) => void
  private readonly createAudioFn: (() => HTMLAudioElement) | null
  private readonly rafFn: (cb: FrameRequestCallback) => number
  private readonly cancelRafFn: (id: number) => void
  private readonly onBeforePlay?: () => void

  constructor(
    initialProvider: string,
    initialConfig: TTSConfig,
    deps: ReaderTTSEngineDeps = {}
  ) {
    this.provider = normalizeTTSProvider(initialProvider)
    this.config = initialConfig
    this.cacheSignature = buildSynthesisCacheKey(initialConfig.custom_openai)
    this.synthesizeFn = deps.synthesize ?? synthesizeOpenAITts
    this.revokeUrlFn = deps.revokeObjectUrl ?? defaultRevokeObjectUrl
    this.createAudioFn =
      deps.createAudio ??
      (typeof Audio !== 'undefined' ? () => new Audio() : null)
    this.rafFn =
      deps.requestAnimationFrame ??
      (typeof requestAnimationFrame === 'function'
        ? cb => requestAnimationFrame(cb)
        : cb => setTimeout(() => cb(Date.now()), 16) as unknown as number)
    this.cancelRafFn =
      deps.cancelAnimationFrame ??
      (typeof cancelAnimationFrame === 'function'
        ? id => cancelAnimationFrame(id)
        : id => clearTimeout(id as unknown as ReturnType<typeof setTimeout>))
    this.onBeforePlay = deps.onBeforePlay
  }

  mount(): void {
    this.bindNativeVoicesListener()
  }

  private bindNativeVoicesListener(): void {
    if (
      this.nativeVoicesHandler ||
      typeof window === 'undefined' ||
      !('speechSynthesis' in window)
    ) {
      return
    }
    const refresh = () => {
      this.nativeVoices = window.speechSynthesis.getVoices()
    }
    this.nativeVoicesHandler = refresh
    refresh()
    window.speechSynthesis.addEventListener('voiceschanged', refresh)
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener)
    listener(this.getState())
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState(): ReaderTTSState {
    const activeUnit =
      this.currentUnitIndex >= 0 && this.currentUnitIndex < this.units.length
        ? this.units[this.currentUnitIndex]
        : null

    let prefetchedCount = 0
    if (this.currentUnitIndex >= 0) {
      for (let offset = 1; offset <= READER_TTS_PREFETCH_AHEAD; offset += 1) {
        if (this.cache.has(this.currentUnitIndex + offset)) {
          prefetchedCount += 1
        }
      }
    }

    const activeSpeed =
      this.provider === 'custom_openai'
        ? this.config.custom_openai.speedRatio
        : this.config.system.speedRatio

    return {
      status: this.status,
      provider: this.provider,
      currentUnitIndex: this.currentUnitIndex,
      totalUnits: this.units.length,
      activePrimaryLineIndex: activeUnit ? activeUnit.primaryLineIndex : null,
      activeLineIndices: activeUnit ? activeUnit.lineIndices : [],
      activeWordRange: this.activeWordRange,
      prefetchedCount,
      speedRatio: clampTTSSpeed(activeSpeed),
      errorMessage: this.errorMessage,
      isLocalNetworkAccessHint: this.isLocalNetworkAccessHint,
    }
  }

  private emit(): void {
    const snapshot = this.getState()
    this.listeners.forEach(listener => listener(snapshot))
  }

  setUnits(units: ReadUnit[]): void {
    const unchanged =
      units.length === this.units.length &&
      units.every(
        (u, idx) =>
          u.id === this.units[idx]?.id &&
          u.text === this.units[idx]?.text &&
          u.primaryLineIndex === this.units[idx]?.primaryLineIndex
      )
    if (unchanged) return

    this.stop()
    this.units = units
    this.emit()
  }

  updateConfig(provider: string, nextConfig: TTSConfig): void {
    const nextProvider = normalizeTTSProvider(provider)
    const nextSignature = buildSynthesisCacheKey(nextConfig.custom_openai)
    const providerChanged = nextProvider !== this.provider
    const synthesisChanged = nextSignature !== this.cacheSignature

    this.provider = nextProvider
    this.config = nextConfig

    if (providerChanged || synthesisChanged) {
      this.cacheSignature = nextSignature
      this.stop()
      return
    }

    // Only speed (or non-synthesis fields) changed: update playbackRate in-place!
    if (this.audio) {
      this.applyPlaybackRate(this.audio, nextConfig.custom_openai.speedRatio)
    }
    this.emit()
  }

  setSpeed(speedRatio: number): void {
    const clamped = clampTTSSpeed(speedRatio)
    if (this.provider === 'custom_openai') {
      this.config = {
        ...this.config,
        custom_openai: {
          ...this.config.custom_openai,
          speedRatio: clamped,
        },
      }
      if (this.audio) {
        this.applyPlaybackRate(this.audio, clamped)
      }
    } else {
      this.config = {
        ...this.config,
        system: {
          ...this.config.system,
          speedRatio: clamped,
        },
      }
    }
    this.emit()
  }

  private applyPlaybackRate(audio: HTMLAudioElement, speedRatio: number): void {
    const rate = clampTTSSpeed(speedRatio)
    audio.playbackRate = rate
    const audioWithPitch = audio as HTMLAudioElement & {
      preservesPitch?: boolean
      mozPreservesPitch?: boolean
      webkitPreservesPitch?: boolean
    }
    if ('preservesPitch' in audioWithPitch) {
      audioWithPitch.preservesPitch = true
    }
    if ('webkitPreservesPitch' in audioWithPitch) {
      audioWithPitch.webkitPreservesPitch = true
    }
    if ('mozPreservesPitch' in audioWithPitch) {
      audioWithPitch.mozPreservesPitch = true
    }
  }

  async playFromUnit(unitIndex: number): Promise<void> {
    if (this.units.length === 0) return
    const clampedIndex = Math.max(0, Math.min(unitIndex, this.units.length - 1))
    this.onBeforePlay?.()

    this.playbackGeneration += 1
    const generation = this.playbackGeneration

    this.abortInFlightRequests()
    this.stopCurrentAudioElement()
    this.stopNativeSpeech()
    this.cancelWordHighlightLoop()

    this.currentUnitIndex = clampedIndex
    this.activeWordRange = null
    this.errorMessage = null
    this.isLocalNetworkAccessHint = false
    this.lastWordHintIndex = -1

    if (this.provider === 'browser_native') {
      await this.playNativeUnit(clampedIndex, generation)
      return
    }

    this.evictOutsideWindow(clampedIndex)
    await this.playOpenAIUnit(clampedIndex, generation)
  }

  async togglePlayPause(): Promise<void> {
    if (this.status === 'playing' || this.status === 'loading') {
      this.pause()
      return
    }
    if (this.status === 'paused') {
      await this.resume()
      return
    }
    if (this.units.length > 0) {
      const startIndex = this.currentUnitIndex >= 0 ? this.currentUnitIndex : 0
      await this.playFromUnit(startIndex)
    }
  }

  pause(): void {
    if (this.status !== 'playing' && this.status !== 'loading') return

    if (this.provider === 'browser_native') {
      this.cancelWordHighlightLoop()
      if (isTauriAndroid()) {
        // Android TTS pause() stops playback and emits inactive status; bump generation so subscribeStatus does not advance.
        this.playbackGeneration += 1
        this.status = 'paused'
        void getSystemTTSDriver().pause()
      } else if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.pause()
        this.status = 'paused'
      } else {
        this.status = 'paused'
      }
      this.emit()
      return
    }

    if (this.status === 'loading') {
      this.playbackGeneration += 1
      this.abortInFlightRequests()
      this.status = 'paused'
      this.emit()
      return
    }

    if (this.audio && !this.audio.paused) {
      this.audio.pause()
    }
    this.cancelWordHighlightLoop()
    this.status = 'paused'
    this.emit()
  }

  async resume(): Promise<void> {
    if (this.status !== 'paused') return

    if (this.provider === 'browser_native') {
      if (isTauriAndroid()) {
        if (this.currentUnitIndex >= 0) {
          await this.playFromUnit(this.currentUnitIndex)
        }
        return
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume()
          this.status = 'playing'
          this.emit()
          return
        }
      }
      if (this.currentUnitIndex >= 0) {
        await this.playFromUnit(this.currentUnitIndex)
      }
      return
    }

    if (this.audio && this.audio.src) {
      this.applyPlaybackRate(this.audio, this.config.custom_openai.speedRatio)
      this.status = 'playing'
      this.emit()
      try {
        await this.audio.play()
        this.startWordHighlightLoop()
      } catch (err) {
        this.handlePlaybackError(err)
      }
      return
    }

    if (this.currentUnitIndex >= 0) {
      await this.playFromUnit(this.currentUnitIndex)
    }
  }

  async nextUnit(): Promise<void> {
    if (this.units.length === 0) return
    const nextIdx = this.currentUnitIndex < 0 ? 0 : this.currentUnitIndex + 1
    if (nextIdx >= this.units.length) {
      this.stop()
      return
    }
    await this.playFromUnit(nextIdx)
  }

  async prevUnit(): Promise<void> {
    if (this.units.length === 0) return
    const prevIdx = this.currentUnitIndex <= 0 ? 0 : this.currentUnitIndex - 1
    await this.playFromUnit(prevIdx)
  }

  stop(): void {
    this.playbackGeneration += 1
    this.nativeUtteranceToken += 1
    this.abortInFlightRequests()
    this.cancelWordHighlightLoop()
    this.stopCurrentAudioElement()
    this.stopNativeSpeech()
    this.clearCache()

    this.status = 'idle'
    this.currentUnitIndex = -1
    this.activeWordRange = null
    this.errorMessage = null
    this.isLocalNetworkAccessHint = false
    this.lastWordHintIndex = -1
    this.emit()
  }

  destroy(): void {
    this.stop()
    if (
      this.nativeVoicesHandler &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window
    ) {
      window.speechSynthesis.removeEventListener('voiceschanged', this.nativeVoicesHandler)
      this.nativeVoicesHandler = null
    }
    this.listeners.clear()
  }

  private abortInFlightRequests(): void {
    this.activeController?.abort()
    this.activeController = null
    this.prefetchController?.abort()
    this.prefetchController = null
  }

  private stopCurrentAudioElement(): void {
    if (!this.audio) return
    this.audio.onended = null
    this.audio.onerror = null
    try {
      this.audio.pause()
      this.audio.removeAttribute('src')
      this.audio.load()
    } catch {
      // Ignore cleanup errors in non-DOM test environments
    }
    this.audio = null
  }

  private stopNativeSpeech(): void {
    if (isTauriAndroid()) {
      void getSystemTTSDriver().stop()
      return
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel()
    }
  }

  private clearCache(): void {
    for (const entry of this.cache.values()) {
      this.revokeUrlFn(entry.audioUrl)
    }
    this.cache.clear()
  }

  private evictOutsideWindow(centerIndex: number): void {
    const minKeep = centerIndex - READER_TTS_RETAIN_PAST
    const maxKeep = centerIndex + READER_TTS_PREFETCH_AHEAD
    for (const [idx, entry] of this.cache.entries()) {
      if (idx < minKeep || idx > maxKeep) {
        this.revokeUrlFn(entry.audioUrl)
        this.cache.delete(idx)
      }
    }
  }

  private async ensureSingleFlightWait(): Promise<void> {
    if (this.inFlightPromise) {
      try {
        await this.inFlightPromise
      } catch {
        // Ignore aborted or failed prior request
      }
    }
  }

  private async synthesizeUnit(unitIndex: number, signal: AbortSignal): Promise<CachedAudioEntry> {
    const existing = this.cache.get(unitIndex)
    if (existing && existing.cacheKey === this.cacheSignature) {
      return existing
    }
    if (existing) {
      this.revokeUrlFn(existing.audioUrl)
      this.cache.delete(unitIndex)
    }

    const unit = this.units[unitIndex]
    const origin = normalizeTtsBaseUrl(this.config.custom_openai.baseUrl)
    const forceStandardEndpoint = this.captionedUnsupportedOrigins.has(origin)

    const task: Promise<SynthesizedAudioChunk> = this.synthesizeFn({
      config: this.config.custom_openai,
      text: unit.text,
      signal,
      forceStandardEndpoint,
    })

    this.inFlightPromise = task
    try {
      const result = await task
      if (result.captionedUnsupported) {
        this.captionedUnsupportedOrigins.add(origin)
      }
      if (signal.aborted) {
        this.revokeUrlFn(result.audioUrl)
        throw new DOMException('Aborted', 'AbortError')
      }

      const entry: CachedAudioEntry = {
        unitIndex,
        cacheKey: this.cacheSignature,
        audioUrl: result.audioUrl,
        alignedTimestamps: alignTimestampsToUnit(unit, result.timestamps),
      }
      this.cache.set(unitIndex, entry)
      return entry
    } finally {
      if (this.inFlightPromise === task) {
        this.inFlightPromise = null
      }
    }
  }

  private async playOpenAIUnit(unitIndex: number, generation: number): Promise<void> {
    let entry = this.cache.get(unitIndex)
    if (!entry || entry.cacheKey !== this.cacheSignature) {
      this.status = 'loading'
      this.emit()

      // Wait for any just-aborted request to unwind so server CPU stays single-concurrency
      await this.ensureSingleFlightWait()
      if (generation !== this.playbackGeneration) return

      const controller = new AbortController()
      this.activeController = controller

      try {
        entry = await this.synthesizeUnit(unitIndex, controller.signal)
      } catch (err) {
        if (generation !== this.playbackGeneration || isAbortError(err)) {
          return
        }
        this.handlePlaybackError(err)
        return
      } finally {
        if (this.activeController === controller) {
          this.activeController = null
        }
      }
    }

    if (generation !== this.playbackGeneration) return

    this.evictOutsideWindow(unitIndex)

    if (!this.createAudioFn) {
      this.handlePlaybackError(new Error('Audio playback is unavailable in this environment'))
      return
    }

    this.stopCurrentAudioElement()
    const audio = this.createAudioFn()
    this.audio = audio
    audio.src = entry.audioUrl
    this.applyPlaybackRate(audio, this.config.custom_openai.speedRatio)

    audio.onended = () => {
      if (generation !== this.playbackGeneration) return
      this.cancelWordHighlightLoop()
      this.stopCurrentAudioElement()
      this.activeWordRange = null
      this.lastWordHintIndex = -1

      const nextIndex = unitIndex + 1
      if (nextIndex < this.units.length) {
        this.currentUnitIndex = nextIndex
        void this.playOpenAIUnit(nextIndex, generation)
      } else {
        this.stop()
      }
    }

    audio.onerror = () => {
      if (generation !== this.playbackGeneration) return
      this.handlePlaybackError(new Error('Audio element failed to decode or play stream'))
    }

    this.status = 'playing'
    this.emit()

    // Start serial prefetch worker for i+1, i+2 (Concurrency = 1)
    this.schedulePrefetch(generation)

    try {
      await audio.play()
      if (generation !== this.playbackGeneration) return
      this.startWordHighlightLoop(entry)
    } catch (err) {
      if (generation !== this.playbackGeneration || isAbortError(err)) return
      this.handlePlaybackError(err)
    }
  }

  private findNextPrefetchTarget(): number {
    if (this.currentUnitIndex < 0) return -1
    const maxTarget = Math.min(
      this.units.length - 1,
      this.currentUnitIndex + READER_TTS_PREFETCH_AHEAD
    )
    for (let idx = this.currentUnitIndex + 1; idx <= maxTarget; idx += 1) {
      const existing = this.cache.get(idx)
      if (!existing || existing.cacheKey !== this.cacheSignature) {
        return idx
      }
    }
    return -1
  }

  private schedulePrefetch(generation: number): void {
    if (this.prefetchPromise || this.provider !== 'custom_openai') return

    const run = async () => {
      try {
        while (true) {
          if (generation !== this.playbackGeneration) return
          if (this.status !== 'playing' && this.status !== 'paused') return

          const targetIdx = this.findNextPrefetchTarget()
          if (targetIdx === -1) return

          await this.ensureSingleFlightWait()
          if (generation !== this.playbackGeneration) return

          const recheckIdx = this.findNextPrefetchTarget()
          if (recheckIdx === -1) return

          const controller = new AbortController()
          this.prefetchController = controller
          try {
            await this.synthesizeUnit(recheckIdx, controller.signal)
            if (generation === this.playbackGeneration) {
              this.emit()
            }
          } catch (err) {
            if (isAbortError(err) || generation !== this.playbackGeneration) {
              return
            }
            // Do not crash active playback if background prefetch hits transient error
            return
          } finally {
            if (this.prefetchController === controller) {
              this.prefetchController = null
            }
          }
        }
      } finally {
        this.prefetchPromise = null
      }
    }

    this.prefetchPromise = run()
  }

  private startWordHighlightLoop(entryOverride?: CachedAudioEntry): void {
    this.cancelWordHighlightLoop()
    const entry = entryOverride ?? this.cache.get(this.currentUnitIndex)
    if (!entry || entry.alignedTimestamps.length === 0 || !this.audio) {
      return
    }

    const tick = () => {
      if (this.status !== 'playing' || !this.audio) {
        this.rafId = null
        return
      }

      const currentEntry = this.cache.get(this.currentUnitIndex)
      if (!currentEntry || currentEntry.alignedTimestamps.length === 0) {
        this.rafId = null
        return
      }

      const idx = findActiveTimestampIndex(
        currentEntry.alignedTimestamps,
        this.audio.currentTime,
        this.lastWordHintIndex
      )

      if (idx !== -1) {
        this.lastWordHintIndex = idx
        const item = currentEntry.alignedTimestamps[idx]
        const nextRange: ActiveWordRange = {
          lineIndex: item.lineIndex,
          startOffset: item.startOffset,
          endOffset: item.endOffset,
        }
        if (
          !this.activeWordRange ||
          this.activeWordRange.lineIndex !== nextRange.lineIndex ||
          this.activeWordRange.startOffset !== nextRange.startOffset ||
          this.activeWordRange.endOffset !== nextRange.endOffset
        ) {
          this.activeWordRange = nextRange
          this.emit()
        }
      } else if (this.activeWordRange !== null) {
        this.activeWordRange = null
        this.emit()
      }

      this.rafId = this.rafFn(tick)
    }

    this.rafId = this.rafFn(tick)
  }

  private cancelWordHighlightLoop(): void {
    if (this.rafId !== null) {
      this.cancelRafFn(this.rafId)
      this.rafId = null
    }
  }

  private async playNativeUnit(unitIndex: number, generation: number): Promise<void> {
    const unit = this.units[unitIndex]
    if (!unit) return

    if (isTauriAndroid()) {
      const driver = getSystemTTSDriver()
      this.status = 'playing'
      this.emit()

      let unsub: (() => void) | null = null
      let hasStarted = false
      unsub = driver.subscribeStatus(next => {
        if (generation !== this.playbackGeneration || this.status !== 'playing') {
          unsub?.()
          return
        }
        if (next.isSpeaking) {
          hasStarted = true
          return
        }
        if (hasStarted && !next.isSpeaking && !next.isPaused) {
          unsub?.()
          const nextIndex = unitIndex + 1
          if (nextIndex < this.units.length) {
            this.currentUnitIndex = nextIndex
            void this.playNativeUnit(nextIndex, generation)
          } else {
            this.stop()
          }
        }
      })

      try {
        await driver.speak(
          unit.text,
          this.config.system.voiceType,
          clampTTSSpeed(this.config.system.speedRatio)
        )
        if (
          generation === this.playbackGeneration &&
          this.status === 'playing' &&
          !hasStarted &&
          !driver.getStatus().isSpeaking
        ) {
          unsub?.()
          this.stop()
        }
      } catch (err) {
        unsub?.()
        if (generation === this.playbackGeneration) {
          this.handlePlaybackError(err)
        }
      }
      return
    }

    if (
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      this.handlePlaybackError(new Error('Browser speech synthesis is unavailable'))
      return
    }

    const token = ++this.nativeUtteranceToken
    window.speechSynthesis.cancel()

    const utterance = new SpeechSynthesisUtterance(unit.text)
    if (this.nativeVoices.length === 0) {
      this.nativeVoices = window.speechSynthesis.getVoices()
    }
    const matchedVoice = this.nativeVoices.find(v => v.name === this.config.system.voiceType)
    if (matchedVoice) {
      utterance.voice = matchedVoice
    }
    utterance.rate = clampTTSSpeed(this.config.system.speedRatio)

    utterance.onboundary = event => {
      if (generation !== this.playbackGeneration || token !== this.nativeUtteranceToken) return
      if (event.name && event.name !== 'word') return
      const charIdx = event.charIndex
      const charLen = event.charLength && event.charLength > 0
        ? event.charLength
        : Math.max(1, unit.text.slice(charIdx).match(/^[^\s]+/)?.[0]?.length ?? 1)
      const span = unit.spans.find(
        s => charIdx >= s.unitStartOffset && charIdx < s.unitEndOffset
      )
      if (span) {
        const localStart = span.startOffset + (charIdx - span.unitStartOffset)
        const localEnd = Math.min(
          span.endOffset,
          span.startOffset + (charIdx + charLen - span.unitStartOffset)
        )
        this.activeWordRange = {
          lineIndex: span.lineIndex,
          startOffset: localStart,
          endOffset: localEnd,
        }
        this.emit()
      }
    }

    utterance.onend = () => {
      if (generation !== this.playbackGeneration || token !== this.nativeUtteranceToken) return
      this.activeWordRange = null
      const nextIndex = unitIndex + 1
      if (nextIndex < this.units.length) {
        this.currentUnitIndex = nextIndex
        void this.playNativeUnit(nextIndex, generation)
      } else {
        this.stop()
      }
    }

    utterance.onerror = event => {
      if (generation !== this.playbackGeneration || token !== this.nativeUtteranceToken) return
      if (event.error === 'interrupted' || event.error === 'canceled') return
      this.handlePlaybackError(new Error(`Speech synthesis error: ${event.error}`))
    }

    this.status = 'playing'
    this.emit()
    window.speechSynthesis.speak(utterance)
  }

  private handlePlaybackError(error: unknown): void {
    const formatted = formatTtsNetworkError(error, this.config.custom_openai.baseUrl)
    if (formatted.isAbort) return

    this.cancelWordHighlightLoop()
    this.stopCurrentAudioElement()
    this.status = 'error'
    this.activeWordRange = null
    this.errorMessage = formatted.message
    this.isLocalNetworkAccessHint = formatted.isLocalNetworkAccessHint
    this.emit()
  }
}
