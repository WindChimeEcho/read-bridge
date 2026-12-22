'use client'

import { useEffect, useMemo, useState } from 'react'
import {
  LoadingOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  SoundOutlined,
} from '@ant-design/icons'
import { useOpenAITTSPreview } from '@/hooks/useOpenAITTSPreview'
import { useTranslation } from '@/i18n/useTranslation'
import { getSystemTTSDriver } from '@/services/platform/ttsAdapter'
import { DEFAULT_TTS_BASE_URL } from '@/services/tts'
import { clampTTSSpeed, useTTSStore } from '@/store/useTTSStore'
import { type TTSVoiceOption, type Voice, normalizeTTSProvider } from '@/types/tts'
import { getRuntimePlatform } from '@/utils/platform'
import MobileSelect, { type MobileSelectGroup } from '../components/MobileSelect'
import { SectionCard, SubpageHeader, ToggleSwitch } from './SettingsPrimitives'

const SAMPLE_TEXT_BY_LANG: Record<string, string> = {
  'zh-CN': '这是一个文字转语音的测试',
  'zh-TW': '這是一個文字轉語音的測試',
  'zh-HK': '這是一個文字轉語音的測試',
  'en-US': 'This is a test for text to speech',
  'en-GB': 'This is a test for text to speech',
  'ja-JP': 'これは音声合成のテストです',
  'ko-KR': '이것은 텍스트 음성 변환 테스트입니다',
  'fr-FR': 'Ceci est un test de synthèse vocale',
  'de-DE': 'Dies ist ein Test für Text-zu-Sprache',
  'es-ES': 'Esta es una prueba de texto a voz',
  'ru-RU': 'Это тест преобразования текста в речь',
}

export default function TTSSubpage({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation()
  const {
    ttsProvider,
    setTTSProvider,
    ttsConfig,
    setTTSConfig,
    ttsGlobalConfig,
    setTTSGlobalConfig,
  } = useTTSStore()
  const driver = useMemo(() => getSystemTTSDriver(), [])
  const runtime = useMemo(() => getRuntimePlatform(), [])
  const activeProvider = normalizeTTSProvider(ttsProvider)

  const [available, setAvailable] = useState(true)
  const [voices, setVoices] = useState<Voice[]>([])
  const [isSpeaking, setIsSpeaking] = useState(false)

  const systemConfig = ttsConfig.system
  const customConfig = ttsConfig.custom_openai

  const {
    endpoints,
    voices: openAIVoices,
    zhVoices,
    jaVoices,
    voicesFallback,
    loadingVoices: loadingOpenAIVoices,
    testing: testingOpenAI,
    isPlayingPreview: isPreviewPlaying,
    testStatus: testNotice,
    refreshVoices: handleRefreshOpenAIVoices,
    testAndPreview: handleTestOpenAI,
  } = useOpenAITTSPreview(customConfig)

  useEffect(() => {
    let active = true
    const loadVoices = () => {
      void driver.getVoices().then(list => {
        if (active) setVoices(list)
      })
    }
    void driver.isAvailable().then(flag => {
      if (active) setAvailable(flag)
    })
    loadVoices()
    const unsubscribe = driver.subscribeStatus(status => {
      setIsSpeaking(status.isSpeaking)
    })
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener('voiceschanged', loadVoices)
    }
    return () => {
      active = false
      unsubscribe()
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener('voiceschanged', loadVoices)
      }
      void driver.stop()
    }
  }, [driver])

  const groupedVoices = useMemo(() => {
    const byLang: Record<string, Voice[]> = {}
    voices.forEach(voice => {
      const lang = voice.lang || 'Unknown'
      if (!byLang[lang]) byLang[lang] = []
      byLang[lang].push(voice)
    })
    const entries = Object.entries(byLang).map(([lang, items]) => ({ lang, items }))
    const priority = entries.filter(item => item.lang === 'en-US' || item.lang === 'zh-CN')
    const others = entries.filter(item => item.lang !== 'en-US' && item.lang !== 'zh-CN')
    return [...priority, ...others]
  }, [voices])

  const voiceGroups = useMemo<MobileSelectGroup[]>(() => (
    groupedVoices.map(group => ({
      label: group.lang,
      options: group.items.map(voice => ({
        value: voice.name,
        label: voice.name,
      })),
    }))
  ), [groupedVoices])

  const openAIVoiceGroups = useMemo<MobileSelectGroup[]>(() => {
    const byLang: Record<string, TTSVoiceOption[]> = {}
    openAIVoices.forEach(voice => {
      const lang = voice.lang || 'Other'
      if (!byLang[lang]) byLang[lang] = []
      byLang[lang].push(voice)
    })
    return Object.entries(byLang).map(([label, items]) => ({
      label,
      options: items.map(item => ({
        value: item.id,
        label: item.name,
      })),
    }))
  }, [openAIVoices])

  const handleTestSystemSpeech = () => {
    if (isSpeaking) {
      void driver.stop()
      return
    }
    const matched = voices.find(v => v.name === systemConfig.voiceType)
    const lang = matched?.lang || 'en-US'
    const sample = SAMPLE_TEXT_BY_LANG[lang] || SAMPLE_TEXT_BY_LANG['en-US']
    void driver.speak(sample, systemConfig.voiceType, systemConfig.speedRatio)
  }

  return (
    <div className="h-full w-full flex flex-col bg-[var(--rb-bg-canvas)] text-[var(--rb-text-primary)]">
      <SubpageHeader title={t('mobileSettings.ttsSettings')} onBack={onBack} />

      <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-4 pb-safe-4 space-y-4">
        <SectionCard className="space-y-3">
          <h2 className="text-sm font-semibold">{t('settings.ttsConfig')}</h2>
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[var(--rb-bg-muted)]">
            <button
              type="button"
              onClick={() => setTTSProvider('custom_openai')}
              className={`h-9 px-2 rounded-lg text-xs font-medium transition-colors ${
                activeProvider === 'custom_openai'
                  ? 'bg-[var(--rb-bg-surface)] text-[var(--rb-accent)] shadow-sm'
                  : 'text-[var(--rb-text-secondary)]'
              }`}
            >
              {t('settings.customOpenAITTS')}
            </button>
            <button
              type="button"
              onClick={() => setTTSProvider('browser_native')}
              className={`h-9 px-2 rounded-lg text-xs font-medium transition-colors ${
                activeProvider === 'browser_native'
                  ? 'bg-[var(--rb-bg-surface)] text-[var(--rb-accent)] shadow-sm'
                  : 'text-[var(--rb-text-secondary)]'
              }`}
            >
              {t('settings.browserNativeTTS')}
            </button>
          </div>
        </SectionCard>

        {activeProvider === 'custom_openai' ? (
          <SectionCard className="space-y-4">
            <h2 className="text-sm font-semibold">{t('settings.customOpenAITTS')}</h2>

            <div>
              <label className="block text-xs font-medium text-[var(--rb-text-secondary)] mb-1">
                {t('settings.ttsBaseUrl')}
              </label>
              <input
                type="text"
                value={customConfig.baseUrl}
                placeholder={DEFAULT_TTS_BASE_URL}
                onChange={e => setTTSConfig('custom_openai', { baseUrl: e.target.value })}
                className="w-full h-10 px-3 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-canvas)] text-sm"
              />
              <div className="mt-1 text-[11px] text-[var(--rb-text-secondary)]">
                {t('settings.ttsNormalizedOrigin', { origin: endpoints.origin })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--rb-text-secondary)] mb-1">
                {t('settings.ttsApiKey')}
              </label>
              <input
                type="password"
                value={customConfig.apiKey}
                placeholder={t('settings.ttsApiKeyPlaceholder')}
                onChange={e => setTTSConfig('custom_openai', { apiKey: e.target.value })}
                className="w-full h-10 px-3 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-canvas)] text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--rb-text-secondary)] mb-1">
                {t('settings.ttsModel')}
              </label>
              <input
                type="text"
                value={customConfig.model}
                placeholder="kokoro"
                onChange={e => setTTSConfig('custom_openai', { model: e.target.value })}
                className="w-full h-10 px-3 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-canvas)] text-sm"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-[var(--rb-text-secondary)]">
                  {t('settings.ttsEnVoice')}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    void handleRefreshOpenAIVoices()
                  }}
                  className="text-xs text-[var(--rb-accent)] flex items-center gap-1"
                >
                  <ReloadOutlined spin={loadingOpenAIVoices} />
                  <span>{t('settings.ttsRefreshVoices')}</span>
                </button>
              </div>
              <MobileSelect
                variant="field"
                surface="canvas"
                title={t('settings.ttsEnVoice')}
                placeholder="af_heart"
                value={customConfig.voice}
                onChange={voice => setTTSConfig('custom_openai', { voice })}
                groups={openAIVoiceGroups}
              />
              <input
                type="text"
                value={customConfig.voice}
                placeholder="af_heart"
                onChange={e => setTTSConfig('custom_openai', { voice: e.target.value })}
                className="w-full h-9 px-3 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-canvas)] text-xs"
              />
              {voicesFallback && (
                <div className="text-[11px] text-amber-600 dark:text-amber-400">
                  {t('settings.ttsVoicesFallback')}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--rb-border)]">
              <div>
                <div className="text-sm">{t('settings.ttsAutoDetectLang')}</div>
                <div className="text-[11px] text-[var(--rb-text-secondary)]">
                  {t('settings.ttsAutoDetectLangHint')}
                </div>
              </div>
              <ToggleSwitch
                checked={customConfig.autoDetectLanguage !== false}
                onChange={checked =>
                  setTTSConfig('custom_openai', { autoDetectLanguage: checked })
                }
                ariaLabel={t('settings.ttsAutoDetectLang')}
              />
            </div>

            {customConfig.autoDetectLanguage !== false && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--rb-text-secondary)]">
                    {t('settings.ttsZhVoice')}
                  </label>
                  <MobileSelect
                    variant="field"
                    surface="canvas"
                    title={t('settings.ttsZhVoice')}
                    placeholder="zf_xiaobei"
                    value={customConfig.zhVoice ?? 'zf_xiaobei'}
                    onChange={zhVoice => setTTSConfig('custom_openai', { zhVoice })}
                    groups={[
                      {
                        label: 'zh-CN',
                        options: zhVoices.map(v => ({ value: v.id, label: v.name })),
                      },
                    ]}
                  />
                  <input
                    type="text"
                    value={customConfig.zhVoice ?? 'zf_xiaobei'}
                    placeholder="zf_xiaobei"
                    onChange={e => setTTSConfig('custom_openai', { zhVoice: e.target.value })}
                    className="w-full h-9 px-3 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-canvas)] text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--rb-text-secondary)]">
                    {t('settings.ttsJaVoice')}
                  </label>
                  <MobileSelect
                    variant="field"
                    surface="canvas"
                    title={t('settings.ttsJaVoice')}
                    placeholder="jf_alpha"
                    value={customConfig.jaVoice ?? 'jf_alpha'}
                    onChange={jaVoice => setTTSConfig('custom_openai', { jaVoice })}
                    groups={[
                      {
                        label: 'ja-JP',
                        options: jaVoices.map(v => ({ value: v.id, label: v.name })),
                      },
                    ]}
                  />
                  <input
                    type="text"
                    value={customConfig.jaVoice ?? 'jf_alpha'}
                    placeholder="jf_alpha"
                    onChange={e => setTTSConfig('custom_openai', { jaVoice: e.target.value })}
                    className="w-full h-9 px-3 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-canvas)] text-xs"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--rb-border)]">
              <div>
                <div className="text-sm">{t('settings.ttsWordTimestamps')}</div>
                <div className="text-[11px] text-[var(--rb-text-secondary)]">
                  {t('settings.ttsWordTimestampsHint')}
                </div>
              </div>
              <ToggleSwitch
                checked={customConfig.enableWordTimestamps}
                onChange={checked =>
                  setTTSConfig('custom_openai', { enableWordTimestamps: checked })
                }
                ariaLabel={t('settings.ttsWordTimestamps')}
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-[var(--rb-text-secondary)]">
                  {t('settings.ttsSpeed')}
                </label>
                <span className="text-xs font-semibold text-[var(--rb-accent)]">
                  {clampTTSSpeed(customConfig.speedRatio).toFixed(2).replace(/\.00$/, '.0')}x
                </span>
              </div>
              <input
                type="range"
                min={0.75}
                max={2.0}
                step={0.05}
                value={customConfig.speedRatio}
                onChange={e =>
                  setTTSConfig('custom_openai', {
                    speedRatio: clampTTSSpeed(parseFloat(e.target.value)),
                  })
                }
                className="w-full accent-[var(--rb-accent)]"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                void handleTestOpenAI(customConfig.voice)
              }}
              className="w-full h-10 rounded-full bg-[var(--rb-accent)] text-[var(--rb-accent-contrast)] text-xs font-semibold flex items-center justify-center gap-2 active:opacity-90"
            >
              {testingOpenAI ? (
                <LoadingOutlined spin />
              ) : isPreviewPlaying ? (
                <PauseCircleOutlined />
              ) : (
                <SoundOutlined />
              )}
              <span>
                {isPreviewPlaying
                  ? t('mobileSettings.stopSpeech')
                  : t('settings.ttsTestAndPreview')}
              </span>
            </button>

            {testNotice && (
              <div
                className={`rounded-xl border px-3 py-2 text-xs leading-relaxed ${
                  testNotice.kind === 'error'
                    ? 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-300'
                    : testNotice.kind === 'warning'
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                <div>{testNotice.summary}</div>
                {testNotice.isLocalNetworkAccessHint && (
                  <div className="mt-1 opacity-90">{t('readerTts.localNetworkAccessHint')}</div>
                )}
              </div>
            )}
          </SectionCard>
        ) : (
          <>
            <div
              className={`rounded-2xl border px-3.5 py-3 text-xs leading-relaxed ${
                available
                  ? 'border-[var(--rb-border)] bg-[var(--rb-bg-chrome)] text-[var(--rb-text-secondary)]'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
            >
              {!available
                ? t('mobileSettings.ttsUnavailable')
                : runtime === 'tauri-android'
                  ? t('mobileSettings.ttsEnvAndroid')
                  : t('mobileSettings.ttsEnvWeb')}
            </div>

            <SectionCard className="space-y-4">
              <h2 className="text-sm font-semibold">{t('settings.browserNativeTTS')}</h2>

              <div>
                <label className="block text-xs font-medium text-[var(--rb-text-secondary)] mb-1">
                  {t('settings.ttsVoice')}
                </label>
                <MobileSelect
                  variant="field"
                  surface="canvas"
                  title={t('settings.ttsVoice')}
                  placeholder={t('settings.ttsVoice')}
                  value={systemConfig.voiceType}
                  onChange={voiceType =>
                    setTTSConfig('system', {
                      ...systemConfig,
                      voiceType,
                    })
                  }
                  groups={voiceGroups}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-[var(--rb-text-secondary)]">
                    {t('settings.ttsSpeed')}
                  </label>
                  <span className="text-xs font-semibold text-[var(--rb-accent)]">
                    {clampTTSSpeed(systemConfig.speedRatio).toFixed(2).replace(/\.00$/, '.0')}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.75}
                  max={2.0}
                  step={0.05}
                  value={systemConfig.speedRatio}
                  onChange={e =>
                    setTTSConfig('system', {
                      ...systemConfig,
                      speedRatio: clampTTSSpeed(parseFloat(e.target.value)),
                    })
                  }
                  className="w-full accent-[var(--rb-accent)]"
                />
              </div>

              <button
                type="button"
                disabled={!available}
                onClick={handleTestSystemSpeech}
                className="w-full h-10 rounded-full bg-[var(--rb-accent)] text-[var(--rb-accent-contrast)] text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-45 active:opacity-90"
              >
                {isSpeaking ? <PauseCircleOutlined /> : <SoundOutlined />}
                <span>
                  {isSpeaking ? t('mobileSettings.stopSpeech') : t('mobileSettings.testSpeech')}
                </span>
              </button>
            </SectionCard>
          </>
        )}

        <SectionCard className="space-y-4">
          <h2 className="text-sm font-semibold">{t('settings.globalTTSSettings')}</h2>

          <div className="flex items-center justify-between gap-3">
            <span className="text-sm">{t('settings.autoSentenceTTS')}</span>
            <ToggleSwitch
              checked={ttsGlobalConfig.autoSentenceTTS}
              onChange={checked => setTTSGlobalConfig({ autoSentenceTTS: checked })}
              ariaLabel={t('settings.autoSentenceTTS')}
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--rb-border)]">
            <span className="text-sm">{t('settings.autoWordTTS')}</span>
            <ToggleSwitch
              checked={ttsGlobalConfig.autoWordTTS}
              onChange={checked => setTTSGlobalConfig({ autoWordTTS: checked })}
              ariaLabel={t('settings.autoWordTTS')}
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--rb-border)]">
            <span className="text-sm">{t('settings.autoSelectionTTS')}</span>
            <ToggleSwitch
              checked={Boolean(ttsGlobalConfig.autoSelectionTTS)}
              onChange={checked => setTTSGlobalConfig({ autoSelectionTTS: checked })}
              ariaLabel={t('settings.autoSelectionTTS')}
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--rb-border)]">
            <span className="text-sm">{t('settings.autoScrollFollow')}</span>
            <ToggleSwitch
              checked={ttsGlobalConfig.autoScrollFollow !== false}
              onChange={checked => setTTSGlobalConfig({ autoScrollFollow: checked })}
              ariaLabel={t('settings.autoScrollFollow')}
            />
          </div>
        </SectionCard>
      </div>
    </div>
  )
}
