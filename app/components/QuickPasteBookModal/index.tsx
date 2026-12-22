'use client'

import { useCallback, useEffect, useRef } from 'react'
import { Button, Input, Modal, Segmented, Space, Tag } from 'antd'
import type { TextAreaRef } from 'antd/es/input/TextArea'
import { ClearOutlined, SnippetsOutlined } from '@ant-design/icons'
import { useQuickPasteBook } from '@/hooks/useQuickPasteBook'
import { useTranslation } from '@/i18n/useTranslation'
import type { QuickTextFormatMode } from '@/services/TextBookImport'

interface QuickPasteBookModalProps {
  open: boolean
  onClose: () => void
  onCreated: (bookId: string) => void
}

export default function QuickPasteBookModal({
  open,
  onClose,
  onCreated,
}: QuickPasteBookModalProps) {
  const { t } = useTranslation()
  const textAreaRef = useRef<TextAreaRef>(null)

  const focusContent = useCallback(() => {
    textAreaRef.current?.focus()
  }, [])

  const {
    title,
    setTitle,
    content,
    setContent,
    formatMode,
    setFormatMode,
    isImporting,
    readingClipboard,
    hasContent,
    resolvedFormat,
    estimatedChapters,
    charCount,
    formatHint,
    handlePasteFromClipboard,
    handleClear,
    handleSubmit,
  } = useQuickPasteBook({
    open,
    onClose,
    onCreated,
    onFocusContent: focusContent,
  })

  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => {
      textAreaRef.current?.focus()
    }, 60)
    return () => clearTimeout(timer)
  }, [open])

  return (
    <Modal
      open={open}
      title={t('quickPaste.modalTitle')}
      width={680}
      centered
      destroyOnClose
      maskClosable={!isImporting}
      closable={!isImporting}
      onCancel={onClose}
      footer={
        <div className="flex items-center justify-between gap-3 pt-1">
          <span className="text-xs text-[var(--rb-text-secondary)]">
            {t('quickPaste.shortcutHint')}
          </span>
          <Space>
            <Button onClick={onClose} disabled={isImporting}>
              {t('common.cancel')}
            </Button>
            <Button
              type="primary"
              loading={isImporting}
              disabled={!hasContent}
              onClick={() => {
                void handleSubmit()
              }}
            >
              {isImporting ? t('quickPaste.creating') : t('quickPaste.createAndRead')}
            </Button>
          </Space>
        </div>
      }
    >
      <div className="space-y-4 pt-2">
        <div>
          <label className="block text-xs font-medium text-[var(--rb-text-secondary)] mb-1.5">
            {t('quickPaste.titleLabel')}
          </label>
          <Input
            value={title}
            onChange={e => setTitle(e.target.value)}
            placeholder={t('quickPaste.titlePlaceholder')}
            allowClear
            disabled={isImporting}
          />
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <label className="text-xs font-medium text-[var(--rb-text-secondary)]">
              {t('quickPaste.formatLabel')}
            </label>
            <Tag
              color={resolvedFormat === 'md' && hasContent ? 'geekblue' : 'default'}
              className="!m-0 text-xs"
            >
              {formatHint}
            </Tag>
          </div>
          <Segmented
            block
            value={formatMode}
            disabled={isImporting}
            onChange={value => setFormatMode(value as QuickTextFormatMode)}
            options={[
              { label: t('quickPaste.formatAuto'), value: 'auto' },
              { label: t('quickPaste.formatTxt'), value: 'txt' },
              { label: t('quickPaste.formatMd'), value: 'md' },
            ]}
          />
        </div>

        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label className="text-xs font-medium text-[var(--rb-text-secondary)]">
              {t('quickPaste.contentLabel')}
            </label>
            <Space size={6}>
              <Button
                size="small"
                icon={<SnippetsOutlined />}
                loading={readingClipboard}
                disabled={isImporting}
                onClick={() => {
                  void handlePasteFromClipboard()
                }}
              >
                {t('quickPaste.pasteClipboard')}
              </Button>
              {content.length > 0 && (
                <Button
                  size="small"
                  icon={<ClearOutlined />}
                  disabled={isImporting}
                  onClick={handleClear}
                >
                  {t('quickPaste.clearContent')}
                </Button>
              )}
            </Space>
          </div>
          <Input.TextArea
            ref={textAreaRef}
            value={content}
            onChange={e => setContent(e.target.value)}
            placeholder={t('quickPaste.contentPlaceholder')}
            rows={12}
            disabled={isImporting}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && hasContent && !isImporting) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
            className="text-sm leading-relaxed"
          />
          <div className="mt-1.5 flex items-center justify-between text-xs text-[var(--rb-text-secondary)]">
            <span>
              {charCount > 0
                ? t('quickPaste.statsSummary', {
                    chars: charCount.toLocaleString(),
                    chapters: String(estimatedChapters),
                  })
                : ''}
            </span>
          </div>
        </div>
      </div>
    </Modal>
  )
}
