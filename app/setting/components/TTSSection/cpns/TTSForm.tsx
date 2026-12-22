'use client'

import { Form, Select, Slider, Row, Col, Button, Tooltip } from 'antd'
import { PauseCircleOutlined, SoundOutlined } from '@ant-design/icons'
import useTranslation from '@/i18n/useTranslation'
import { useState, useEffect, useMemo } from 'react'
import { getSystemTTSDriver } from '@/services/platform/ttsAdapter'
import { clampTTSSpeed } from '@/store/useTTSStore'
import type { SystemTTSConfig } from '@/types/tts'

const { Option } = Select

const testTextByLanguage: Record<string, string> = {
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

interface TTSFormProps {
  ttsConfig: SystemTTSConfig
  providerId: 'system'
  setTTSConfig: (provider: 'system', config: Partial<SystemTTSConfig>) => void
}

export default function TTSForm({
  ttsConfig,
  providerId,
  setTTSConfig,
}: TTSFormProps) {
  const { t } = useTranslation()
  const driver = useMemo(() => getSystemTTSDriver(), [])
  const [voiceOptions, setVoiceOptions] = useState<Array<{
    label: string
    options: Array<{ label: string; value: string }>
  }>>([])
  const [voiceLanguageMap, setVoiceLanguageMap] = useState<Record<string, string>>({})
  const [isSpeaking, setIsSpeaking] = useState(false)

  useEffect(() => {
    let active = true
    const loadVoices = () => {
      void driver.getVoices().then(voices => {
        if (!active) return
        const voicesByLang: Record<string, { label: string; value: string }[]> = {}
        const voiceLangMap: Record<string, string> = {}

        voices.forEach(voice => {
          const lang = voice.lang || 'Unknown'
          if (!voicesByLang[lang]) {
            voicesByLang[lang] = []
          }
          voicesByLang[lang].push({
            label: voice.name,
            value: voice.name,
          })
          voiceLangMap[voice.name] = lang
        })

        const allOptions = Object.entries(voicesByLang).map(([lang, items]) => ({
          label: lang,
          options: items,
        }))

        const priorityOptions: typeof allOptions = []
        const otherOptions: typeof allOptions = []

        allOptions.forEach(opt => {
          if (opt.label === 'en-US' || opt.label === 'zh-CN') {
            priorityOptions.push(opt)
          } else {
            otherOptions.push(opt)
          }
        })

        setVoiceOptions([...priorityOptions, ...otherOptions])
        setVoiceLanguageMap(voiceLangMap)
      })
    }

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

  const handleVoiceChange = (value: string) => {
    setTTSConfig(providerId, {
      ...ttsConfig,
      voiceType: value,
    })
  }

  const handleSpeedChange = (value: number) => {
    setTTSConfig(providerId, {
      ...ttsConfig,
      speedRatio: clampTTSSpeed(value),
    })
  }

  const testTTS = () => {
    if (isSpeaking) {
      void driver.stop()
      return
    }
    const selectedVoice = ttsConfig.voiceType
    const voiceLanguage = voiceLanguageMap[selectedVoice] || 'en-US'
    const testText = testTextByLanguage[voiceLanguage] || testTextByLanguage['en-US']
    void driver.speak(testText, selectedVoice, ttsConfig.speedRatio)
  }

  return (
    <div className="space-y-6">
      <Form layout="horizontal" labelCol={{ span: 6 }} wrapperCol={{ span: 18 }}>
        <Form.Item label={t('settings.ttsVoice')}>
          <Row gutter={8} align="middle">
            <Col>
              <Select
                style={{ width: 260 }}
                showSearch
                value={ttsConfig.voiceType}
                onChange={handleVoiceChange}
                placeholder={t('settings.ttsVoice')}
              >
                {voiceOptions.map(group => (
                  <Select.OptGroup key={group.label} label={group.label}>
                    {group.options.map(option => (
                      <Option key={option.value} value={option.value}>
                        {option.label}
                      </Option>
                    ))}
                  </Select.OptGroup>
                ))}
              </Select>
            </Col>
            <Col>
              <Tooltip title={isSpeaking ? t('mobileSettings.stopSpeech') : t('settings.testVoice')}>
                <Button
                  icon={isSpeaking ? <PauseCircleOutlined /> : <SoundOutlined />}
                  onClick={testTTS}
                  type="text"
                  shape="circle"
                />
              </Tooltip>
            </Col>
          </Row>
        </Form.Item>

        <Form.Item label={t('settings.ttsSpeed')}>
          <Slider
            min={0.75}
            max={2.0}
            step={0.05}
            value={ttsConfig.speedRatio}
            onChange={handleSpeedChange}
            tooltip={{ formatter: value => `${value}x` }}
            style={{ width: 260 }}
          />
        </Form.Item>
      </Form>
    </div>
  )
}
