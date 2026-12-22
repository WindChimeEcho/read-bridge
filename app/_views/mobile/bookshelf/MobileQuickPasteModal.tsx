'use client'

import { useCallback, useEffect, useRef } from 'react'
import {
  ClearOutlined,
  LoadingOutlined,
  SnippetsOutlined,
} from '@ant-design/icons'
import { useQuickPasteBook } from '@/hooks/useQuickPasteBook'
import { useTranslation } from '@/i18n/useTranslation'
import type { QuickTextFormatMode } from '@/services/TextBookImport'
import { registerBackHandler } from '@/services/platform/backAdapter'

interface MobileQuickPasteModalProps {
  onClose: () => void
  onCreated: (bookId: string) => void
}

const FORMAT_OPTIONS: QuickTextFormatMode[] = ['auto', 'txt', 'md']

export default function MobileQuickPasteModal({
  onClose,
  onCreated,
}: MobileQuickPasteModalProps) {
  const { t } = useTranslation()
  const textAreaRef = useRef<HTMLTextAreaElement>(null)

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
    estimatedChapters,
    charCount,
    formatHint,
    handlePasteFromClipboard,
    handleClear,
    handleSubmit,
  } = useQuickPasteBook({
    open: true,
    onClose,
    onCreated,
    onFocusContent: focusContent,
  })

  useEffect(() => {
    return registerBackHandler(65, () => {
      if (isImporting) return true
      onClose()
      return true
    })
  }, [isImporting, onClose])

  const getFormatLabel = (mode: QuickTextFormatMode) => {
    if (mode === 'auto') return t('quickPaste.formatAuto')
    if (mode === 'txt') return t('quickPaste.formatTxtShort')
    return t('quickPaste.formatMdShort')
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[var(--rb-bg-canvas)] text-[var(--rb-text-primary)]"
      role="dialog"
      aria-modal="true"
      aria-label={t('quickPaste.modalTitle')}
    >
      <header className="pt-safe shrink-0 border-b border-[var(--rb-border)] bg-[var(--rb-bg-chrome)]">
        <div className="h-14 px-3.5 flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={isImporting}
            onClick={onClose}
            className="shrink-0 whitespace-nowrap text-sm text-[var(--rb-text-secondary)] active:opacity-70 disabled:opacity-50"
          >
            {t('common.cancel')}
          </button>

          <h1 className="min-w-0 flex-1 text-center text-sm sm:text-base font-semibold truncate">
            {t('quickPaste.modalTitle')}
          </h1>

          <button
            type="button"
            disabled={isImporting || !hasContent}
            onClick={() => {
              void handleSubmit()
            }}
            className="shrink-0 whitespace-nowrap h-8 px-3 rounded-full bg-[var(--rb-accent)] text-[var(--rb-accent-contrast)] text-xs font-semibold flex items-center gap-1 active:opacity-90 disabled:opacity-50"
          >
            {isImporting && <LoadingOutlined />}
            <span>{isImporting ? t('quickPaste.creating') : t('quickPaste.createAndRead')}</span>
          </button>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-4 pb-safe-4 flex flex-col gap-4">
        <div>
          <label className="block text-xs font-medium text-[var(--rb-text-secondary)] mb-1.5">
            {t('quickPaste.titleLabel')}
          </label>
          <input
            type="text"
            value={title}
            disabled={isImporting}
            onChange={e => setTitle(e.target.value)}
            placeholder={t('quickPaste.titlePlaceholder')}
            className="w-full h-10 px-3 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-surface)] text-sm text-[var(--rb-text-primary)] placeholder:text-[var(--rb-text-secondary)] focus:outline-none focus:border-[var(--rb-accent)]"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--rb-text-secondary)] mb-1.5">
            {t('quickPaste.formatLabel')}
          </label>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--rb-bg-muted)]">
            {FORMAT_OPTIONS.map(mode => {
              const active = formatMode === mode
              return (
                <button
                  key={mode}
                  type="button"
                  disabled={isImporting}
                  onClick={() => setFormatMode(mode)}
                  className={`h-8 rounded-lg text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-[var(--rb-bg-surface)] text-[var(--rb-accent)] shadow-sm'
                      : 'text-[var(--rb-text-secondary)]'
                  }`}
                >
                  {getFormatLabel(mode)}
                </button>
              )
            })}
          </div>
          <p className="mt-1.5 text-[11px] text-[var(--rb-text-secondary)]">
            {formatHint}
          </p>
        </div>

        <div className="flex-1 min-h-[240px] flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label className="text-xs font-medium text-[var(--rb-text-secondary)]">
              {t('quickPaste.contentLabel')}
            </label>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isImporting || readingClipboard}
                onClick={() => {
                  void handlePasteFromClipboard()
                }}
                className="h-7 px-2.5 rounded-full bg-[var(--rb-highlight-bg)] text-[var(--rb-accent)] text-xs font-medium flex items-center gap-1 whitespace-nowrap active:opacity-80 disabled:opacity-50"
              >
                {readingClipboard ? <LoadingOutlined /> : <SnippetsOutlined />}
                <span>{t('quickPaste.pasteClipboard')}</span>
              </button>
              {content.length > 0 && (
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={handleClear}
                  className="h-7 px-2.5 rounded-full border border-[var(--rb-border)] bg-[var(--rb-bg-surface)] text-[var(--rb-text-secondary)] text-xs font-medium flex items-center gap-1 whitespace-nowrap active:bg-[var(--rb-bg-muted)] disabled:opacity-50"
                >
                  <ClearOutlined />
                  <span>{t('quickPaste.clearContent')}</span>
                </button>
              )}
            </div>
          </div>

          <textarea
            ref={textAreaRef}
            value={content}
            disabled={isImporting}
            onChange={e => setContent(e.target.value)}
            placeholder={t('quickPaste.contentPlaceholder')}
            className="flex-1 min-h-[220px] w-full p-3 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-surface)] text-sm leading-relaxed text-[var(--rb-text-primary)] placeholder:text-[var(--rb-text-secondary)] resize-none focus:outline-none focus:border-[var(--rb-accent)]"
          />

          <div className="mt-1.5 min-h-[16px] text-[11px] text-[var(--rb-text-secondary)]">
            {charCount > 0 &&
              t('quickPaste.statsSummary', {
                chars: charCount.toLocaleString(),
                chapters: String(estimatedChapters),
              })}
          </div>
        </div>
      </div>
    </div>
  )
}
