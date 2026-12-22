'use client'

import { useEffect, useState } from 'react'
import {
  CloseOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  LoadingOutlined,
} from '@ant-design/icons'
import { useReadingLogExport } from '@/hooks/useReadingLogExport'
import { useTranslation } from '@/i18n/useTranslation'
import type { Book, ReadingProgress } from '@/types/book'
import type { ReadingLogActionType, ReadingLogContextMode } from '@/types/readingLog'
import { MobileIconButton } from '../components/MobileButtons'
import MobileSheet from '../components/MobileSheet'

interface MobileReadingLogSheetProps {
  open: boolean
  onClose: () => void
  book: Book
  readingProgress: ReadingProgress
}

export default function MobileReadingLogSheet(props: MobileReadingLogSheetProps) {
  if (!props.open) return null
  return <MobileReadingLogSheetContent {...props} />
}

function MobileReadingLogSheetContent({
  open,
  onClose,
  book,
  readingProgress,
}: MobileReadingLogSheetProps) {
  const { t } = useTranslation()
  const {
    scope,
    setScope,
    contextMode,
    setContextMode,
    chapterFilter,
    setChapterFilter,
    currentChapter,
    availableChapters,
    includedTypes,
    toggleType,
    loading,
    exporting,
    hasScopeEvents,
    exportResult,
    copyMarkdown,
    downloadMarkdown,
    clearCurrentScope,
  } = useReadingLogExport({ book, readingProgress, open })

  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    setConfirmClear(false)
  }, [open, scope])

  const typeChips: Array<{ value: ReadingLogActionType; label: string }> = [
    { value: 'word_lookup', label: t('readingLog.typeWordLookup') },
    { value: 'quick_explain', label: t('readingLog.typeQuickExplain') },
    { value: 'quick_translate', label: t('readingLog.typeQuickTranslate') },
    { value: 'sentence_analysis', label: t('readingLog.typeSentenceAnalysis') },
    { value: 'chat_question', label: t('readingLog.typeChatQuestion') },
    { value: 'bookmark_add', label: t('readingLog.typeBookmark') },
  ]

  const contextModeOptions: Array<{ value: ReadingLogContextMode; label: string }> = [
    { value: 'trigger_only', label: t('readingLog.contextTriggerOnly') },
    { value: 'surrounding', label: t('readingLog.contextSurrounding') },
    { value: 'read_passage', label: t('readingLog.contextReadPassage') },
  ]

  const hasContent = exportResult.filteredEventCount > 0

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      ariaLabel={t('readingLog.modalTitle')}
      height="full"
      zIndexClass="z-40"
      backdropClassName="bg-black/30"
      backPriority={85}
    >
      <div className="px-4 pt-3.5 pb-3 shrink-0 border-b border-[var(--rb-border)] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t('readingLog.modalTitle')}</h2>
          <MobileIconButton
            size="sm"
            variant="ghost"
            onClick={onClose}
            aria-label={t('common.cancel')}
          >
            <CloseOutlined className="text-xs" />
          </MobileIconButton>
        </div>

        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--rb-bg-muted)]">
          <button
            type="button"
            onClick={() => setScope('session')}
            className={`h-8 rounded-lg text-xs font-semibold transition-colors ${
              scope === 'session'
                ? 'bg-[var(--rb-bg-surface)] text-[var(--rb-text-primary)] shadow-sm'
                : 'text-[var(--rb-text-secondary)]'
            }`}
          >
            {t('readingLog.scopeSession')}
          </button>
          <button
            type="button"
            onClick={() => setScope('book')}
            className={`h-8 rounded-lg text-xs font-semibold transition-colors ${
              scope === 'book'
                ? 'bg-[var(--rb-bg-surface)] text-[var(--rb-text-primary)] shadow-sm'
                : 'text-[var(--rb-text-secondary)]'
            }`}
          >
            {t('readingLog.scopeBook')}
          </button>
        </div>

        {scope === 'book' && (
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none">
            <button
              type="button"
              onClick={() => setChapterFilter('all')}
              className={`shrink-0 h-7 px-2.5 rounded-full text-xs border transition-colors ${
                chapterFilter === 'all'
                  ? 'border-[var(--rb-accent)] bg-[var(--rb-highlight-bg)] text-[var(--rb-accent)] font-medium'
                  : 'border-[var(--rb-border)] bg-[var(--rb-bg-surface)] text-[var(--rb-text-secondary)]'
              }`}
            >
              {t('readingLog.allChapters')}
            </button>
            <button
              type="button"
              onClick={() => setChapterFilter(currentChapter)}
              className={`shrink-0 h-7 px-2.5 rounded-full text-xs border transition-colors ${
                chapterFilter === currentChapter
                  ? 'border-[var(--rb-accent)] bg-[var(--rb-highlight-bg)] text-[var(--rb-accent)] font-medium'
                  : 'border-[var(--rb-border)] bg-[var(--rb-bg-surface)] text-[var(--rb-text-secondary)]'
              }`}
            >
              {t('readingLog.currentChapterOnly')} ({currentChapter + 1})
            </button>
            {availableChapters
              .filter(ch => ch.index !== currentChapter)
              .map(ch => (
                <button
                  key={ch.index}
                  type="button"
                  onClick={() => setChapterFilter(ch.index)}
                  className={`shrink-0 h-7 px-2.5 rounded-full text-xs border transition-colors ${
                    chapterFilter === ch.index
                      ? 'border-[var(--rb-accent)] bg-[var(--rb-highlight-bg)] text-[var(--rb-accent)] font-medium'
                      : 'border-[var(--rb-border)] bg-[var(--rb-bg-surface)] text-[var(--rb-text-secondary)]'
                  }`}
                >
                  {ch.index + 1}. {ch.title}
                </button>
              ))}
          </div>
        )}

        <div
          role="group"
          aria-label={t('readingLog.contextModeLabel')}
          className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--rb-bg-muted)]"
        >
          {contextModeOptions.map(option => {
            const active = contextMode === option.value
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setContextMode(option.value)}
                className={`h-7 rounded-lg text-[11px] font-medium transition-colors px-1 truncate ${
                  active
                    ? 'bg-[var(--rb-bg-surface)] text-[var(--rb-text-primary)] shadow-sm'
                    : 'text-[var(--rb-text-secondary)]'
                }`}
              >
                {option.label}
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {typeChips.map(chip => {
            const active = includedTypes.includes(chip.value)
            return (
              <button
                key={chip.value}
                type="button"
                onClick={() => toggleType(chip.value)}
                className={`h-7 px-2.5 rounded-full text-xs border transition-colors ${
                  active
                    ? 'border-[var(--rb-accent)] bg-[var(--rb-highlight-bg)] text-[var(--rb-accent)] font-medium'
                    : 'border-[var(--rb-border)] bg-[var(--rb-bg-surface)] text-[var(--rb-text-secondary)]'
                }`}
              >
                {chip.label}
              </button>
            )
          })}
        </div>

        {hasContent && (
          <div className="text-[11px] text-[var(--rb-text-secondary)]">
            {t('readingLog.summaryMeta', {
              count: String(exportResult.filteredEventCount),
              chars: String(exportResult.charCount),
            })}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        {loading ? (
          <div className="py-12 flex items-center justify-center text-[var(--rb-text-secondary)]">
            <LoadingOutlined className="text-xl" />
          </div>
        ) : hasContent ? (
          <pre className="p-3 m-0 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-canvas)] text-xs leading-relaxed font-mono whitespace-pre-wrap break-words text-[var(--rb-text-primary)] select-text">
            {exportResult.markdown}
          </pre>
        ) : (
          <div className="py-12 px-4 text-center text-xs text-[var(--rb-text-secondary)] leading-relaxed">
            {t('readingLog.emptyHint')}
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-[var(--rb-border)] px-4 pt-3 pb-safe-4 bg-[var(--rb-bg-chrome)] space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!hasContent || exporting}
            onClick={() => {
              void downloadMarkdown()
            }}
            className="h-10 rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-surface)] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 active:bg-[var(--rb-bg-muted)]"
          >
            <DownloadOutlined />
            <span>{t('readingLog.exportFile')}</span>
          </button>
          <button
            type="button"
            disabled={!hasContent}
            onClick={() => {
              void copyMarkdown()
            }}
            className="h-10 rounded-xl bg-[var(--rb-accent)] text-[var(--rb-accent-contrast)] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 active:opacity-90"
          >
            <CopyOutlined />
            <span>{t('readingLog.copyMarkdown')}</span>
          </button>
        </div>

        <button
          type="button"
          disabled={!hasScopeEvents || loading}
          onClick={() => {
            if (!confirmClear) {
              setConfirmClear(true)
              return
            }
            setConfirmClear(false)
            void clearCurrentScope()
          }}
          className="w-full h-9 rounded-xl text-xs font-medium text-red-500 flex items-center justify-center gap-1.5 disabled:opacity-35 active:bg-red-500/10"
        >
          <DeleteOutlined />
          <span>
            {confirmClear
              ? t('readingLog.confirmClearAgain')
              : scope === 'session'
                ? t('readingLog.clearSession')
                : t('readingLog.clearBook')}
          </span>
        </button>
      </div>
    </MobileSheet>
  )
}
