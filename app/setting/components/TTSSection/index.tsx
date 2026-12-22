'use client'

import { Menu, Switch } from 'antd'
import { Card } from '../index'
import useTranslation from '@/i18n/useTranslation'
import { useCallback } from 'react'
import { useTTSStore } from '@/store/useTTSStore'
import { normalizeTTSProvider } from '@/types/tts'
import { CustomOpenAITTSForm, TTSForm } from './cpns'

export default function TTSSection() {
  const { t } = useTranslation()
  const {
    ttsProvider,
    setTTSProvider,
    ttsConfig,
    setTTSConfig,
    ttsGlobalConfig,
    setTTSGlobalConfig,
  } = useTTSStore()

  const activeProvider = normalizeTTSProvider(ttsProvider)

  const menuItems = [
    {
      key: 'custom_openai',
      label: t('settings.customOpenAITTS'),
    },
    {
      key: 'browser_native',
      label: t('settings.browserNativeTTS'),
    },
  ]

  const handleMenuSelect = useCallback(({ key }: { key: string }) => {
    setTTSProvider(key)
  }, [setTTSProvider])

  return (
    <Card className="min-h-[50vh] flex justify-between overflow-hidden">
      <div className="w-[22%] h-full flex flex-col overflow-y-auto">
        <Menu
          mode="vertical"
          selectedKeys={[activeProvider]}
          className="w-full h-full"
          items={menuItems}
          onClick={handleMenuSelect}
        />
      </div>

      <div className="p-4 flex-1 overflow-y-auto">
        {activeProvider === 'custom_openai' ? (
          <CustomOpenAITTSForm
            config={ttsConfig.custom_openai}
            onChange={patch => setTTSConfig('custom_openai', patch)}
          />
        ) : (
          <TTSForm
            ttsConfig={ttsConfig.system}
            providerId="system"
            setTTSConfig={setTTSConfig}
          />
        )}
      </div>

      <div className="w-[26%] flex flex-col overflow-y-auto border-l border-[var(--ant-color-border)]">
        <div className="p-4">
          <h3 className="mb-4 font-medium">{t('settings.globalTTSSettings')}</h3>
          <div className="flex flex-col gap-4">
            <div className="flex justify-between items-center gap-2">
              <span>{t('settings.autoSentenceTTS')}</span>
              <Switch
                checked={ttsGlobalConfig.autoSentenceTTS}
                onChange={checked => setTTSGlobalConfig({ autoSentenceTTS: checked })}
              />
            </div>
            <div className="flex justify-between items-center gap-2">
              <span>{t('settings.autoWordTTS')}</span>
              <Switch
                checked={ttsGlobalConfig.autoWordTTS}
                onChange={checked => setTTSGlobalConfig({ autoWordTTS: checked })}
              />
            </div>
            <div className="flex justify-between items-center gap-2">
              <span>{t('settings.autoSelectionTTS')}</span>
              <Switch
                checked={Boolean(ttsGlobalConfig.autoSelectionTTS)}
                onChange={checked => setTTSGlobalConfig({ autoSelectionTTS: checked })}
              />
            </div>
            <div className="flex justify-between items-center gap-2">
              <span>{t('settings.autoScrollFollow')}</span>
              <Switch
                checked={ttsGlobalConfig.autoScrollFollow !== false}
                onChange={checked => setTTSGlobalConfig({ autoScrollFollow: checked })}
              />
            </div>
          </div>
        </div>
      </div>
    </Card>
  )
}
