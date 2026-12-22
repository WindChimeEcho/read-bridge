'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from '@/i18n/useTranslation'
import {
  RECOMMENDED_JA_VOICES,
  RECOMMENDED_KOKORO_VOICES,
  RECOMMENDED_ZH_VOICES,
  checkTtsHealth,
  fetchOpenAIVoices,
  formatTtsNetworkError,
  getPreviewSampleText,
  getTtsEndpoints,
  isAbortError,
  synthesizeOpenAITts,
} from '@/services/tts'
import { clampTTSSpeed } from '@/store/useTTSStore'
import type { CustomOpenAITTSConfig, TTSVoiceOption } from '@/types/tts'

export interface OpenAITTSTestStatus {
  kind: 'success' | 'warning' | 'error'
  summary: string
  isLocalNetworkAccessHint?: boolean
}

function mergeVoiceOptions(fetched: TTSVoiceOption[]): TTSVoiceOption[] {
  const map = new Map<string, TTSVoiceOption>()
  for (const v of fetched) {
    map.set(v.id, v)
  }
  for (const preset of [
    ...RECOMMENDED_KOKORO_VOICES,
    ...RECOMMENDED_ZH_VOICES,
    ...RECOMMENDED_JA_VOICES,
  ]) {
    if (!map.has(preset.id)) {
      map.set(preset.id, preset)
    }
  }
  return Array.from(map.values())
}

export function useOpenAITTSPreview(config: CustomOpenAITTSConfig) {
  const { t } = useTranslation()

  const [voices, setVoices] = useState<TTSVoiceOption[]>(() => mergeVoiceOptions([]))
  const [voicesFallback, setVoicesFallback] = useState(false)
  const [loadingVoices, setLoadingVoices] = useState(false)
  const [testing, setTesting] = useState(false)
  const [isPlayingPreview, setIsPlayingPreview] = useState(false)
  const [testStatus, setTestStatus] = useState<OpenAITTSTestStatus | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const voicesAbortRef = useRef<AbortController | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioUrlRef = useRef<string | null>(null)

  const endpoints = useMemo(() => getTtsEndpoints(config.baseUrl), [config.baseUrl])

  const zhVoices = useMemo(() => {
    const map = new Map<string, TTSVoiceOption>()
    RECOMMENDED_ZH_VOICES.forEach(v => map.set(v.id, v))
    voices
      .filter(v => v.lang === 'zh-CN' || /^z[fm]_/i.test(v.id))
      .forEach(v => {
        if (!map.has(v.id)) map.set(v.id, v)
      })
    return Array.from(map.values())
  }, [voices])

  const jaVoices = useMemo(() => {
    const map = new Map<string, TTSVoiceOption>()
    RECOMMENDED_JA_VOICES.forEach(v => map.set(v.id, v))
    voices
      .filter(v => v.lang === 'ja-JP' || /^j[fm]_/i.test(v.id))
      .forEach(v => {
        if (!map.has(v.id)) map.set(v.id, v)
      })
    return Array.from(map.values())
  }, [voices])

  const cleanupPreview = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    voicesAbortRef.current?.abort()
    voicesAbortRef.current = null
    if (audioRef.current) {
      audioRef.current.onended = null
      audioRef.current.onerror = null
      try {
        audioRef.current.pause()
        audioRef.current.removeAttribute('src')
        audioRef.current.load()
      } catch {
        // Ignore non-DOM cleanup errors
      }
      audioRef.current = null
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current)
      audioUrlRef.current = null
    }
    setIsPlayingPreview(false)
  }, [])

  useEffect(() => {
    return () => {
      cleanupPreview()
    }
  }, [cleanupPreview])

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = clampTTSSpeed(config.speedRatio)
    }
  }, [config.speedRatio])

  const refreshVoices = useCallback(async () => {
    voicesAbortRef.current?.abort()
    const controller = new AbortController()
    voicesAbortRef.current = controller
    setLoadingVoices(true)
    try {
      const res = await fetchOpenAIVoices(config, controller.signal)
      if (controller.signal.aborted) return
      setVoices(mergeVoiceOptions(res.voices))
      setVoicesFallback(res.isFallback)
      if (res.isFallback) {
        setTestStatus({
          kind: 'warning',
          summary: t('settings.ttsVoicesFallback'),
        })
      }
    } catch (err) {
      if (!isAbortError(err)) {
        const formatted = formatTtsNetworkError(err, config.baseUrl)
        setTestStatus({
          kind: 'error',
          summary: formatted.message,
          isLocalNetworkAccessHint: formatted.isLocalNetworkAccessHint,
        })
      }
    } finally {
      if (voicesAbortRef.current === controller) {
        voicesAbortRef.current = null
        setLoadingVoices(false)
      }
    }
  }, [config, t])

  const testAndPreview = useCallback(async (voiceOverride?: string) => {
    if (isPlayingPreview || testing) {
      cleanupPreview()
      setTesting(false)
      return
    }

    cleanupPreview()
    const controller = new AbortController()
    abortRef.current = controller
    setTesting(true)
    setTestStatus(null)

    const startedAt = performance.now()
    const previewVoice = (voiceOverride ?? config.voice).trim() || 'af_heart'

    try {
      const health = await checkTtsHealth(config.baseUrl, config.apiKey, controller.signal)
      const voiceRes = await fetchOpenAIVoices(config, controller.signal)
      setVoices(mergeVoiceOptions(voiceRes.voices))
      setVoicesFallback(voiceRes.isFallback)

      const sampleText = getPreviewSampleText(previewVoice)
      const synth = await synthesizeOpenAITts({
        config,
        text: sampleText,
        signal: controller.signal,
        voiceOverride: previewVoice,
      })

      if (controller.signal.aborted) {
        URL.revokeObjectURL(synth.audioUrl)
        return
      }

      const elapsedMs = Math.round(performance.now() - startedAt)
      const audio = new Audio(synth.audioUrl)
      audioRef.current = audio
      audioUrlRef.current = synth.audioUrl
      audio.playbackRate = clampTTSSpeed(config.speedRatio)
      const audioWithPitch = audio as HTMLAudioElement & {
        preservesPitch?: boolean
        webkitPreservesPitch?: boolean
      }
      if ('preservesPitch' in audioWithPitch) audioWithPitch.preservesPitch = true
      if ('webkitPreservesPitch' in audioWithPitch) audioWithPitch.webkitPreservesPitch = true

      audio.onended = () => cleanupPreview()
      audio.onerror = () => {
        cleanupPreview()
        setTestStatus({
          kind: 'error',
          summary: t('settings.ttsAudioDecodeFailed'),
        })
      }

      setIsPlayingPreview(true)
      await audio.play()

      setTestStatus({
        kind: health.ok || !voiceRes.isFallback ? 'success' : 'warning',
        summary: t('settings.ttsTestSuccessDetail', {
          ms: String(elapsedMs),
          count: String(voiceRes.voices.length),
          timestamps: synth.usedCaptionedEndpoint
            ? t('settings.ttsTimestampsCount', { count: String(synth.timestamps.length) })
            : t('settings.ttsTimestampsFallback'),
        }),
      })
    } catch (err) {
      if (isAbortError(err)) return
      cleanupPreview()
      const formatted = formatTtsNetworkError(err, config.baseUrl)
      setTestStatus({
        kind: 'error',
        summary: formatted.message,
        isLocalNetworkAccessHint: formatted.isLocalNetworkAccessHint,
      })
    } finally {
      setTesting(false)
    }
  }, [cleanupPreview, config, isPlayingPreview, t, testing])

  return {
    endpoints,
    voices,
    zhVoices,
    jaVoices,
    voicesFallback,
    loadingVoices,
    testing,
    isPlayingPreview,
    testStatus,
    refreshVoices,
    testAndPreview,
    cleanupPreview,
  }
}
