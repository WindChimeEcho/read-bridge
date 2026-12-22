'use client'

import { Button, Checkbox, Empty, Modal, Popconfirm, Segmented, Select, Spin } from 'antd'
import { CopyOutlined, DeleteOutlined, DownloadOutlined } from '@ant-design/icons'
import { useReadingLogExport } from '@/hooks/useReadingLogExport'
import { useTranslation } from '@/i18n/useTranslation'
import type { Book, ReadingProgress } from '@/types/book'
import type { ReadingLogActionType, ReadingLogContextMode, ReadingLogScope } from '@/types/readingLog'

interface ReadingLogModalProps {
  open: boolean
  onClose: () => void
  book: Book
  readingProgress: ReadingProgress
}

export default function ReadingLogModal(props: ReadingLogModalProps) {
  if (!props.open) return null
  return <ReadingLogModalContent {...props} />
}

function ReadingLogModalContent({
  open,
  onClose,
  book,
  readingProgress,
}: ReadingLogModalProps) {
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
    setIncludedTypes,
    loading,
    exporting,
    hasScopeEvents,
    exportResult,
    copyMarkdown,
    downloadMarkdown,
    clearCurrentScope,
  } = useReadingLogExport({ book, readingProgress, open })

  const typeOptions: Array<{ value: ReadingLogActionType; label: string }> = [
    { value: 'word_lookup', label: t('readingLog.typeWordLookup') },
    { value: 'quick_explain', label: t('readingLog.typeQuickExplain') },
    { value: 'quick_translate', label: t('readingLog.typeQuickTranslate') },
    { value: 'sentence_analysis', label: t('readingLog.typeSentenceAnalysis') },
    { value: 'chat_question', label: t('readingLog.typeChatQuestion') },
    { value: 'bookmark_add', label: t('readingLog.typeBookmark') },
  ]

  const chapterSelectOptions = [
    { value: 'all' as const, label: t('readingLog.allChapters') },
    {
      value: currentChapter,
      label: `${t('readingLog.currentChapterOnly')} (${currentChapter + 1})`,
    },
    ...availableChapters
      .filter(ch => ch.index !== currentChapter)
      .map(ch => ({
        value: ch.index,
        label: `${ch.index + 1}. ${ch.title}`,
      })),
  ]

  const hasContent = exportResult.filteredEventCount > 0

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('readingLog.modalTitle')}
      width={680}
      footer={
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <Popconfirm
            title={scope === 'session' ? t('readingLog.confirmClearSession') : t('readingLog.confirmClearBook')}
            okText={t('common.ok')}
            cancelText={t('common.cancel')}
            onConfirm={() => {
              void clearCurrentScope()
            }}
            disabled={!hasScopeEvents || loading}
          >
            <Button
              danger
              type="text"
              icon={<DeleteOutlined />}
              disabled={!hasScopeEvents || loading}
            >
              {scope === 'session' ? t('readingLog.clearSession') : t('readingLog.clearBook')}
            </Button>
          </Popconfirm>

          <div className="flex items-center gap-2">
            <Button
              icon={<DownloadOutlined />}
              loading={exporting}
              disabled={!hasContent}
              onClick={() => {
                void downloadMarkdown()
              }}
            >
              {t('readingLog.exportFile')}
            </Button>
            <Button
              type="primary"
              icon={<CopyOutlined />}
              disabled={!hasContent}
              onClick={() => {
                void copyMarkdown()
              }}
            >
              {t('readingLog.copyMarkdown')}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3 pt-1">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <Segmented
            value={scope}
            onChange={val => setScope(val as ReadingLogScope)}
            options={[
              { value: 'session', label: t('readingLog.scopeSession') },
              { value: 'book', label: t('readingLog.scopeBook') },
            ]}
          />

          {scope === 'book' && (
            <Select
              value={chapterFilter}
              onChange={val => setChapterFilter(val)}
              options={chapterSelectOptions}
              style={{ minWidth: 200 }}
              size="small"
            />
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-[var(--rb-text-secondary)]">
            {t('readingLog.contextModeLabel')}:
          </span>
          <Segmented
            size="small"
            value={contextMode}
            onChange={val => setContextMode(val as ReadingLogContextMode)}
            options={[
              { value: 'trigger_only', label: t('readingLog.contextTriggerOnly') },
              { value: 'surrounding', label: t('readingLog.contextSurrounding') },
              { value: 'read_passage', label: t('readingLog.contextReadPassage') },
            ]}
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-[var(--rb-text-secondary)]">
            {t('readingLog.filterLabel')}:
          </span>
          <Checkbox.Group
            options={typeOptions}
            value={includedTypes}
            onChange={values => {
              if (values.length === 0) return
              setIncludedTypes(values as ReadingLogActionType[])
            }}
          />
        </div>

        {hasContent && (
          <div className="text-xs text-[var(--rb-text-secondary)]">
            {t('readingLog.summaryMeta', {
              count: String(exportResult.filteredEventCount),
              chars: String(exportResult.charCount),
            })}
          </div>
        )}

        <div className="rounded-lg border border-[var(--rb-border)] bg-[var(--rb-bg-muted)]/60 min-h-[260px] max-h-[380px] overflow-auto">
          {loading ? (
            <div className="h-[260px] flex items-center justify-center">
              <Spin />
            </div>
          ) : hasContent ? (
            <pre className="p-3 m-0 text-xs leading-relaxed font-mono whitespace-pre-wrap break-words text-[var(--rb-text-primary)] select-text">
              {exportResult.markdown}
            </pre>
          ) : (
            <div className="h-[260px] flex items-center justify-center px-6">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t('readingLog.emptyHint')}
              />
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
