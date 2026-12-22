import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  type CustomOpenAITTSConfig,
  type SystemTTSConfig,
  type TTSConfig,
  type VolcengineTTSConfig,
  normalizeTTSProvider,
} from '@/types/tts'

export interface TTSGlobalConfig {
  autoSentenceTTS: boolean
  autoWordTTS: boolean
  autoSelectionTTS: boolean
  autoScrollFollow: boolean
}

export const DEFAULT_TTS_GLOBAL_CONFIG: TTSGlobalConfig = {
  autoSentenceTTS: true,
  autoWordTTS: true,
  autoSelectionTTS: false,
  autoScrollFollow: true,
}

export const DEFAULT_SYSTEM_TTS_CONFIG: SystemTTSConfig = {
  voiceType: 'Google US English',
  speedRatio: 1.0,
}

export const DEFAULT_CUSTOM_OPENAI_TTS_CONFIG: CustomOpenAITTSConfig = {
  baseUrl: 'http://127.0.0.1:8880',
  apiKey: '',
  model: 'kokoro',
  voice: 'af_heart',
  zhVoice: 'zf_xiaobei',
  jaVoice: 'jf_alpha',
  autoDetectLanguage: true,
  speedRatio: 1.0,
  enableWordTimestamps: true,
  responseFormat: 'mp3',
}

export const DEFAULT_VOLCENGINE_TTS_CONFIG: VolcengineTTSConfig = {
  voiceType: '',
  speedRatio: 1.0,
  appid: '',
  token: '',
}

export function clampTTSSpeed(value: number): number {
  if (!Number.isFinite(value)) return 1.0
  const rounded = Math.round(value * 20) / 20
  return Math.min(2.0, Math.max(0.75, rounded))
}

type TTSConfigPatchMap = {
  system: Partial<SystemTTSConfig>
  custom_openai: Partial<CustomOpenAITTSConfig>
  volcengine: Partial<VolcengineTTSConfig>
}

interface TTSStore {
  ttsProvider: string
  setTTSProvider: (ttsProvider: string) => void
  ttsConfig: TTSConfig
  setTTSConfig: <K extends keyof TTSConfigPatchMap>(
    type: K,
    config: TTSConfigPatchMap[K]
  ) => void
  setActiveSpeedRatio: (speedRatio: number) => void
  ttsGlobalConfig: TTSGlobalConfig
  setTTSGlobalConfig: (config: Partial<TTSGlobalConfig>) => void
}

export function mergeTTSState(persistedState: unknown, currentState: TTSStore): TTSStore {
  const persisted = (persistedState ?? {}) as Partial<TTSStore>
  return {
    ...currentState,
    ...persisted,
    ttsProvider: normalizeTTSProvider(persisted.ttsProvider ?? currentState.ttsProvider),
    ttsConfig: {
      system: {
        ...DEFAULT_SYSTEM_TTS_CONFIG,
        ...currentState.ttsConfig.system,
        ...(persisted.ttsConfig?.system ?? {}),
      },
      custom_openai: {
        ...DEFAULT_CUSTOM_OPENAI_TTS_CONFIG,
        ...currentState.ttsConfig.custom_openai,
        ...(persisted.ttsConfig?.custom_openai ?? {}),
      },
      volcengine: {
        ...DEFAULT_VOLCENGINE_TTS_CONFIG,
        ...currentState.ttsConfig.volcengine,
        ...(persisted.ttsConfig?.volcengine ?? {}),
      },
    },
    ttsGlobalConfig: {
      ...DEFAULT_TTS_GLOBAL_CONFIG,
      ...(persisted.ttsGlobalConfig ?? {}),
    },
  }
}

export const useTTSStore = create<TTSStore>()(
  persist(
    (set) => ({
      ttsProvider: 'browser_native',
      setTTSProvider: (ttsProvider) => set({ ttsProvider: normalizeTTSProvider(ttsProvider) }),

      ttsConfig: {
        system: { ...DEFAULT_SYSTEM_TTS_CONFIG },
        custom_openai: { ...DEFAULT_CUSTOM_OPENAI_TTS_CONFIG },
        volcengine: { ...DEFAULT_VOLCENGINE_TTS_CONFIG },
      },
      setTTSConfig: (type, config) => set((state) => ({
        ttsConfig: {
          ...state.ttsConfig,
          [type]: {
            ...state.ttsConfig[type],
            ...config,
          },
        },
      })),
      setActiveSpeedRatio: (speedRatio) => set((state) => {
        const clamped = clampTTSSpeed(speedRatio)
        const active = normalizeTTSProvider(state.ttsProvider)
        if (active === 'custom_openai') {
          return {
            ttsConfig: {
              ...state.ttsConfig,
              custom_openai: {
                ...state.ttsConfig.custom_openai,
                speedRatio: clamped,
              },
            },
          }
        }
        return {
          ttsConfig: {
            ...state.ttsConfig,
            system: {
              ...state.ttsConfig.system,
              speedRatio: clamped,
            },
          },
        }
      }),

      ttsGlobalConfig: { ...DEFAULT_TTS_GLOBAL_CONFIG },
      setTTSGlobalConfig: (config) => set((state) => ({
        ttsGlobalConfig: {
          ...state.ttsGlobalConfig,
          ...config,
        },
      })),
    }),
    {
      name: 'tts-storage',
      merge: mergeTTSState,
    }
  )
)
