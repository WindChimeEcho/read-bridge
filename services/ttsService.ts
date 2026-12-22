import { createTranslator } from '@/i18n'
import { getSystemTTSDriver } from '@/services/platform/ttsAdapter'
import { notify } from '@/services/platform/notify'
import { useStyleStore } from '@/store/useStyleStore'
import { clampTTSSpeed } from '@/store/useTTSStore'
import type { TTSStatus, TTSStatusListener } from '@/services/tts/cpns/system'
import {
  formatTtsNetworkError,
  isAbortError,
  synthesizeOpenAITts,
} from '@/services/tts/openaiCompatible'
import {
  type CustomOpenAITTSConfig,
  type TTSConfig,
  type Voice,
  normalizeTTSProvider,
} from '@/types/tts'

export interface TTSController {
  speak: (text: string) => Promise<void>
  stop: () => Promise<void>
  pause: () => Promise<void>
  resume: () => Promise<void>
  getVoices: () => Promise<Voice[]>
  getStatus: () => TTSStatus
  subscribeStatus: (listener: TTSStatusListener) => () => void
}

const activeSingleShotStoppers = new Set<() => void>()
const externalStopCallbacks = new Set<() => void>()

export function registerExternalTTSStopper(stopper: () => void): () => void {
  externalStopCallbacks.add(stopper)
  return () => {
    externalStopCallbacks.delete(stopper)
  }
}

export function stopAllSingleShotTTS(): void {
  for (const stopFn of Array.from(activeSingleShotStoppers)) {
    stopFn()
  }
}

function stopExternalContinuousTTS(): void {
  for (const stopFn of Array.from(externalStopCallbacks)) {
    stopFn()
  }
}

function createCustomOpenAISingleShotController(config: CustomOpenAITTSConfig): TTSController {
  let status: TTSStatus = { isSpeaking: false, isPaused: false }
  const listeners = new Set<TTSStatusListener>()
  let currentAudio: HTMLAudioElement | null = null
  let currentAudioUrl: string | null = null
  let abortController: AbortController | null = null
  let activeToken = 0

  const emit = (next: TTSStatus) => {
    if (status.isSpeaking === next.isSpeaking && status.isPaused === next.isPaused) return
    status = next
    listeners.forEach(listener => listener({ ...status }))
  }

  const cleanupAudio = () => {
    if (currentAudio) {
      currentAudio.onended = null
      currentAudio.onerror = null
      try {
        currentAudio.pause()
        currentAudio.removeAttribute('src')
        currentAudio.load()
      } catch {
        // Ignore non-DOM cleanup errors
      }
      currentAudio = null
    }
    if (currentAudioUrl) {
      URL.revokeObjectURL(currentAudioUrl)
      currentAudioUrl = null
    }
  }

  const stopSync = () => {
    activeSingleShotStoppers.delete(stopSync)
    activeToken += 1
    abortController?.abort()
    abortController = null
    cleanupAudio()
    emit({ isSpeaking: false, isPaused: false })
  }

  return {
    speak: async (text: string) => {
      const trimmed = text.trim()
      if (!trimmed) return

      stopExternalContinuousTTS()
      stopAllSingleShotTTS()
      activeSingleShotStoppers.add(stopSync)

      const token = ++activeToken
      const controller = new AbortController()
      abortController = controller
      emit({ isSpeaking: true, isPaused: false })

      try {
        const result = await synthesizeOpenAITts({
          config: {
            ...config,
            // Single-shot word/sentence speak doesn't need word timestamps
            enableWordTimestamps: false,
          },
          text: trimmed,
          signal: controller.signal,
          forceStandardEndpoint: true,
        })

        if (token !== activeToken || controller.signal.aborted) {
          URL.revokeObjectURL(result.audioUrl)
          return
        }

        if (typeof Audio === 'undefined') {
          URL.revokeObjectURL(result.audioUrl)
          emit({ isSpeaking: false, isPaused: false })
          return
        }

        const audio = new Audio(result.audioUrl)
        currentAudio = audio
        currentAudioUrl = result.audioUrl
        audio.playbackRate = clampTTSSpeed(config.speedRatio)
        const audioWithPitch = audio as HTMLAudioElement & {
          preservesPitch?: boolean
          webkitPreservesPitch?: boolean
        }
        if ('preservesPitch' in audioWithPitch) audioWithPitch.preservesPitch = true
        if ('webkitPreservesPitch' in audioWithPitch) audioWithPitch.webkitPreservesPitch = true

        audio.onended = () => {
          if (token !== activeToken) return
          activeSingleShotStoppers.delete(stopSync)
          cleanupAudio()
          emit({ isSpeaking: false, isPaused: false })
        }

        audio.onerror = () => {
          if (token !== activeToken) return
          activeSingleShotStoppers.delete(stopSync)
          cleanupAudio()
          emit({ isSpeaking: false, isPaused: false })
        }

        await audio.play()
      } catch (err) {
        if (token !== activeToken || isAbortError(err)) {
          return
        }
        activeSingleShotStoppers.delete(stopSync)
        cleanupAudio()
        emit({ isSpeaking: false, isPaused: false })
        const formatted = formatTtsNetworkError(err, config.baseUrl)
        const tr = createTranslator(useStyleStore.getState().language)
        notify.error(
          formatted.isLocalNetworkAccessHint
            ? tr('readerTts.localNetworkAccessHint')
            : tr('readerTts.synthesisFailed', { error: formatted.message })
        )
      } finally {
        if (abortController === controller) {
          abortController = null
        }
      }
    },

    stop: async () => {
      stopSync()
    },

    pause: async () => {
      if (currentAudio && !currentAudio.paused) {
        currentAudio.pause()
        emit({ isSpeaking: true, isPaused: true })
      }
    },

    resume: async () => {
      if (currentAudio && currentAudio.paused) {
        await currentAudio.play().catch(() => {})
        emit({ isSpeaking: true, isPaused: false })
      }
    },

    getVoices: async () => [],

    getStatus: () => ({ ...status }),

    subscribeStatus: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export function createTTSController(provider: string, config: TTSConfig): TTSController {
  const normalized = normalizeTTSProvider(provider)
  if (normalized === 'custom_openai') {
    return createCustomOpenAISingleShotController(config.custom_openai)
  }

  const driver = getSystemTTSDriver()
  return {
    speak: (text: string) => {
      stopExternalContinuousTTS()
      return driver.speak(text, config.system.voiceType, config.system.speedRatio)
    },
    stop: () => driver.stop(),
    pause: () => driver.pause(),
    resume: () => driver.resume(),
    getVoices: () => driver.getVoices(),
    getStatus: () => driver.getStatus(),
    subscribeStatus: (listener) => driver.subscribeStatus(listener),
  }
}

export function createTTSSpeak(provider: string, config: TTSConfig): ((text: string) => void) {
  const controller = createTTSController(provider, config)
  return (text: string) => {
    void controller.speak(text)
  }
}
