'use client'

import React, { useMemo } from 'react'
import {
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  SoundOutlined,
} from '@ant-design/icons'
import { Alert, AutoComplete, Button, Form, Input, Slider, Space, Switch, Tag } from 'antd'
import { useOpenAITTSPreview } from '@/hooks/useOpenAITTSPreview'
import { useTranslation } from '@/i18n/useTranslation'
import { DEFAULT_TTS_BASE_URL } from '@/services/tts'
import { clampTTSSpeed } from '@/store/useTTSStore'
import type { CustomOpenAITTSConfig } from '@/types/tts'

interface CustomOpenAITTSFormProps {
  config: CustomOpenAITTSConfig
  onChange: (patch: Partial<CustomOpenAITTSConfig>) => void
}

export default function CustomOpenAITTSForm({ config, onChange }: CustomOpenAITTSFormProps) {
  const { t } = useTranslation()
  const {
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
  } = useOpenAITTSPreview(config)

  const autoCompleteOptions = useMemo(
    () =>
      voices.map(v => ({
        value: v.id,
        label: (
          <div className="flex items-center justify-between gap-2">
            <span className="truncate">{v.name}</span>
            {v.lang && <Tag className="!mr-0 text-[10px]">{v.lang}</Tag>}
          </div>
        ),
      })),
    [voices]
  )

  const zhVoiceOptions = useMemo(
    () => zhVoices.map(v => ({ value: v.id, label: v.name })),
    [zhVoices]
  )

  const jaVoiceOptions = useMemo(
    () => jaVoices.map(v => ({ value: v.id, label: v.name })),
    [jaVoices]
  )

  return (
    <div className="space-y-4">
      <Form layout="horizontal" labelCol={{ span: 6 }} wrapperCol={{ span: 18 }}>
        <Form.Item
          label={t('settings.ttsBaseUrl')}
          extra={
            <span className="text-xs text-[var(--rb-text-secondary)]">
              {t('settings.ttsNormalizedOrigin', { origin: endpoints.origin })}
            </span>
          }
        >
          <Input
            value={config.baseUrl}
            placeholder={DEFAULT_TTS_BASE_URL}
            onChange={e => onChange({ baseUrl: e.target.value })}
            style={{ maxWidth: 360 }}
          />
        </Form.Item>

        <Form.Item label={t('settings.ttsApiKey')}>
          <Input.Password
            value={config.apiKey}
            placeholder={t('settings.ttsApiKeyPlaceholder')}
            onChange={e => onChange({ apiKey: e.target.value })}
            style={{ maxWidth: 360 }}
          />
        </Form.Item>

        <Form.Item label={t('settings.ttsModel')}>
          <Input
            value={config.model}
            placeholder="kokoro"
            onChange={e => onChange({ model: e.target.value })}
            style={{ maxWidth: 260 }}
          />
        </Form.Item>

        <Form.Item
          label={t('settings.ttsEnVoice')}
          extra={
            voicesFallback ? (
              <span className="text-xs text-amber-600 dark:text-amber-400">
                {t('settings.ttsVoicesFallback')}
              </span>
            ) : null
          }
        >
          <Space wrap>
            <AutoComplete
              style={{ width: 280 }}
              value={config.voice}
              options={autoCompleteOptions}
              onChange={value => onChange({ voice: value })}
              placeholder="af_heart"
              filterOption={(inputValue, option) =>
                String(option?.value ?? '')
                  .toLowerCase()
                  .includes(inputValue.toLowerCase())
              }
            />
            <Button
              icon={<ReloadOutlined spin={loadingVoices} />}
              onClick={() => {
                void refreshVoices()
              }}
              loading={loadingVoices}
            >
              {t('settings.ttsRefreshVoices')}
            </Button>
          </Space>
        </Form.Item>

        <Form.Item label={t('settings.ttsAutoDetectLang')}>
          <div className="flex items-center gap-3">
            <Switch
              checked={config.autoDetectLanguage !== false}
              onChange={checked => onChange({ autoDetectLanguage: checked })}
            />
            <span className="text-xs text-[var(--rb-text-secondary)]">
              {t('settings.ttsAutoDetectLangHint')}
            </span>
          </div>
        </Form.Item>

        {config.autoDetectLanguage !== false && (
          <>
            <Form.Item label={t('settings.ttsZhVoice')}>
              <AutoComplete
                style={{ width: 280 }}
                value={config.zhVoice ?? 'zf_xiaobei'}
                options={zhVoiceOptions}
                onChange={value => onChange({ zhVoice: value })}
                placeholder="zf_xiaobei"
                filterOption={(inputValue, option) =>
                  String(option?.value ?? '')
                    .toLowerCase()
                    .includes(inputValue.toLowerCase())
                }
              />
            </Form.Item>

            <Form.Item label={t('settings.ttsJaVoice')}>
              <AutoComplete
                style={{ width: 280 }}
                value={config.jaVoice ?? 'jf_alpha'}
                options={jaVoiceOptions}
                onChange={value => onChange({ jaVoice: value })}
                placeholder="jf_alpha"
                filterOption={(inputValue, option) =>
                  String(option?.value ?? '')
                    .toLowerCase()
                    .includes(inputValue.toLowerCase())
                }
              />
            </Form.Item>
          </>
        )}

        <Form.Item label={t('settings.ttsWordTimestamps')}>
          <div className="flex items-center gap-3">
            <Switch
              checked={config.enableWordTimestamps}
              onChange={checked => onChange({ enableWordTimestamps: checked })}
            />
            <span className="text-xs text-[var(--rb-text-secondary)]">
              {t('settings.ttsWordTimestampsHint')}
            </span>
          </div>
        </Form.Item>

        <Form.Item label={t('settings.ttsSpeed')}>
          <div className="flex items-center gap-3" style={{ maxWidth: 320 }}>
            <Slider
              min={0.75}
              max={2.0}
              step={0.05}
              value={config.speedRatio}
              onChange={value => onChange({ speedRatio: clampTTSSpeed(value) })}
              tooltip={{ formatter: value => `${value}x` }}
              className="flex-1"
            />
            <span className="text-xs font-semibold tabular-nums text-[var(--rb-accent)] w-12">
              {clampTTSSpeed(config.speedRatio).toFixed(2).replace(/\.00$/, '.0')}x
            </span>
          </div>
        </Form.Item>

        <Form.Item wrapperCol={{ offset: 6, span: 18 }}>
          <Space wrap>
            <Button
              type="primary"
              icon={
                testing ? (
                  <LoadingOutlined spin />
                ) : isPlayingPreview ? (
                  <PauseCircleOutlined />
                ) : (
                  <SoundOutlined />
                )
              }
              onClick={() => {
                void testAndPreview(config.voice)
              }}
            >
              {isPlayingPreview
                ? t('mobileSettings.stopSpeech')
                : t('settings.ttsTestAndPreview')}
            </Button>
          </Space>
        </Form.Item>
      </Form>

      {testStatus && (
        <Alert
          type={testStatus.kind}
          showIcon
          icon={
            testStatus.kind === 'success' ? (
              <CheckCircleOutlined />
            ) : (
              <ExclamationCircleOutlined />
            )
          }
          message={testStatus.summary}
          description={
            testStatus.isLocalNetworkAccessHint ? (
              <div className="text-xs mt-1">{t('readerTts.localNetworkAccessHint')}</div>
            ) : undefined
          }
        />
      )}
    </div>
  )
}
