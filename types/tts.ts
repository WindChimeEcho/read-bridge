export type TTSProviderType = 'custom_openai' | 'browser_native'

export type TTSRequest = {
  text: string
  token: string
  appid: string
  voiceType: string
  speedRatio: number
}

export type TTSAPI = {
  speak: (text: string, voiceType: string, speedRatio: number) => void
  pause: () => void
  resume: () => void
  stop: () => void
  getVoices: () => Promise<Voice[]>
  getStatus: () => { isSpeaking: boolean; isPaused: boolean }
}

export type Voice = {
  lang: string
  name: string
}

export interface TTSVoiceOption {
  id: string
  name: string
  lang?: string
}

export interface WordTimestamp {
  word: string
  start_time: number
  end_time: number
}

export interface SystemTTSConfig {
  voiceType: string
  speedRatio: number
}

export interface CustomOpenAITTSConfig {
  baseUrl: string
  apiKey: string
  model: string
  voice: string
  zhVoice?: string
  jaVoice?: string
  autoDetectLanguage?: boolean
  speedRatio: number
  enableWordTimestamps: boolean
  responseFormat: 'mp3' | 'wav' | 'opus'
}

export interface VolcengineTTSConfig {
  voiceType: string
  speedRatio: number
  appid: string
  token: string
}

export interface TTSConfig {
  system: SystemTTSConfig
  custom_openai: CustomOpenAITTSConfig
  volcengine: VolcengineTTSConfig
}

export function normalizeTTSProvider(provider: string | undefined | null): TTSProviderType {
  if (provider === 'custom_openai') return 'custom_openai'
  return 'browser_native'
}
