'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dayjs from 'dayjs'
import { useTranslation } from '@/i18n/useTranslation'
import { sanitizeArchiveFilename } from '@/services/BackupService'
import db from '@/services/DB'
import { fileAdapter } from '@/services/platform/fileAdapter'
import { notify } from '@/services/platform/notify'
import { formatReadingLogMarkdown } from '@/services/ReadingLogExporter'
import { readingLogService, resolveLatestReadingLocation } from '@/services/ReadingLogService'
import { useReaderSessionStore } from '@/store/useReaderSessionStore'
import { extractBookReadRanges, useReadingLogStore } from '@/store/useReadingLogStore'
import type { Book, ReadingProgress } from '@/types/book'
import {
  ALL_READING_LOG_ACTION_TYPES,
  type ReadingLogActionType,
  type ReadingLogContextMode,
  type ReadingLogEvent,
  type ReadingLogScope,
} from '@/types/readingLog'
import { copyTextToClipboard } from '@/utils/readerContextMenu'

export interface UseReadingLogExportOptions {
  book: Book
  readingProgress: ReadingProgress
  open: boolean
}

export function useReadingLogExport({
  book,
  readingProgress,
  open,
}: UseReadingLogExportOptions) {
  const { t, locale } = useTranslation()
  const revision = useReadingLogStore(state => state.revision)
  const sessionReadRanges = useReadingLogStore(state => state.sessionReadRanges)
  const clearEvents = useReadingLogStore(state => state.clearEvents)
  const activeBookId = useReaderSessionStore(state => state.activeBookId)
  const selectedLineIndex = useReaderSessionStore(state => state.selectedLineIndex)

  const [scope, setScope] = useState<ReadingLogScope>('session')
  const [contextMode, setContextMode] = useState<ReadingLogContextMode>('read_passage')
  const [chapterFilter, setChapterFilter] = useState<number | 'all'>('all')
  const [includedTypes, setIncludedTypes] = useState<ReadingLogActionType[]>(ALL_READING_LOG_ACTION_TYPES)
  const [events, setEvents] = useState<ReadingLogEvent[]>([])
  const [persistedLocation, setPersistedLocation] = useState<{
    chapterIndex: number
    lineIndex: number
  } | null>(null)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [snapshotAt, setSnapshotAt] = useState<number>(() => Date.now())

  const loadSeqRef = useRef(0)

  const latestLocation = useMemo(
    () =>
      resolveLatestReadingLocation({
        persistedLocation,
        storeLocation: readingProgress.currentLocation,
        selectedLineIndex,
        activeBookMatches: !activeBookId || activeBookId === book.id,
      }),
    [activeBookId, book.id, persistedLocation, readingProgress.currentLocation, selectedLineIndex]
  )

  const currentChapter = latestLocation?.chapterIndex ?? readingProgress.currentLocation.chapterIndex

  useEffect(() => {
    setChapterFilter('all')
    setEvents([])
    setPersistedLocation(null)
    setContextMode(scope === 'session' ? 'read_passage' : 'surrounding')
  }, [book.id, scope])

  useEffect(() => {
    if (!open || !book.id) return
    const seq = ++loadSeqRef.current
    setLoading(true)

    void Promise.all([
      readingLogService.list(book.id, { scope }),
      db.getReadingProgress(book.id).catch(() => null),
    ])
      .then(([loaded, latestProgress]) => {
        if (loadSeqRef.current === seq) {
          setEvents(loaded)
          setPersistedLocation(latestProgress?.currentLocation ?? null)
          setSnapshotAt(Date.now())
        }
      })
      .catch(error => {
        console.error('Failed to load reading log events:', error)
        if (loadSeqRef.current === seq) {
          setEvents([])
          setPersistedLocation(null)
        }
      })
      .finally(() => {
        if (loadSeqRef.current === seq) {
          setLoading(false)
        }
      })

    return () => {
      loadSeqRef.current += 1
    }
  }, [open, book.id, scope, revision])

  const availableChapters = useMemo(() => {
    const indices = new Set<number>()
    for (const event of events) {
      if (event.type !== 'chapter_enter') {
        indices.add(event.chapterIndex)
      }
    }
    return Array.from(indices)
      .sort((a, b) => a - b)
      .map(index => ({
        index,
        title: book.chapterList[index]?.title || `${t('book.chapter')} ${index + 1}`,
      }))
  }, [book.chapterList, events, t])

  const readRangesByChapter = useMemo(
    () => (open ? extractBookReadRanges(sessionReadRanges, book.id) : {}),
    [open, book.id, sessionReadRanges]
  )

  const exportResult = useMemo(() => {
    if (!open) {
      return {
        markdown: '',
        stats: {
          totalActions: 0,
          wordLookups: 0,
          uniqueWords: 0,
          quickExplains: 0,
          quickTranslates: 0,
          subSentenceTranslates: 0,
          fullSentenceTranslates: 0,
          subSentenceExplains: 0,
          fullSentenceExplains: 0,
          sentenceAnalyses: 0,
          chatQuestions: 0,
          chatSessions: 0,
          bookmarks: 0,
          repeatedTerms: [],
          highFrictionLines: [],
        },
        filteredEventCount: 0,
        charCount: 0,
      }
    }
    return formatReadingLogMarkdown({
      book,
      events,
      scope,
      contextMode,
      includedTypes,
      chapterFilter,
      sentenceChapters: readingProgress.sentenceChapters,
      readRangesByChapter,
      currentLocation: latestLocation,
      locale: locale === 'en' ? 'en' : 'zh',
      exportedAt: scope === 'session' ? snapshotAt : undefined,
    })
  }, [
    open,
    book,
    events,
    scope,
    contextMode,
    includedTypes,
    chapterFilter,
    readingProgress.sentenceChapters,
    readRangesByChapter,
    latestLocation,
    locale,
    snapshotAt,
  ])

  const toggleType = useCallback((type: ReadingLogActionType) => {
    setIncludedTypes(prev => {
      if (prev.includes(type)) {
        if (prev.length === 1) return prev
        return prev.filter(item => item !== type)
      }
      return [...prev, type]
    })
  }, [])

  const copyMarkdown = useCallback(async () => {
    if (exportResult.filteredEventCount === 0) return false
    const ok = await copyTextToClipboard(exportResult.markdown)
    if (ok) {
      notify.success(t('readingLog.copiedSuccess'))
    } else {
      notify.error(t('readerContextMenu.copyFailed'))
    }
    return ok
  }, [exportResult.filteredEventCount, exportResult.markdown, t])

  const downloadMarkdown = useCallback(async () => {
    if (exportResult.filteredEventCount === 0 || exporting) return false
    setExporting(true)
    try {
      const safeTitle = sanitizeArchiveFilename(book.title)
      const stamp = dayjs().format('YYYYMMDD-HHmm')
      const scopeSuffix = scope === 'session' ? 'session' : 'book'
      const filename = `${safeTitle}-reading-log-${scopeSuffix}-${stamp}.md`
      const data = new TextEncoder().encode(exportResult.markdown)
      const result = await fileAdapter.saveBinaryFile({
        filename,
        data,
        mimeType: 'text/markdown',
      })
      if (result.saved) {
        notify.success(t('readingLog.exportSuccess', { filename }))
      }
      return result.saved
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      notify.error(t('readingLog.exportFailed', { error: msg }))
      return false
    } finally {
      setExporting(false)
    }
  }, [book.title, exportResult.filteredEventCount, exportResult.markdown, exporting, scope, t])

  const clearCurrentScope = useCallback(async () => {
    try {
      await clearEvents(book.id, scope)
      setEvents([])
      notify.success(t('readingLog.clearedSuccess'))
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      notify.error(t('readingLog.clearFailed', { error: msg }))
    }
  }, [book.id, clearEvents, scope, t])

  const hasScopeEvents = events.length > 0

  return {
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
    toggleType,
    loading,
    exporting,
    hasScopeEvents,
    exportResult,
    copyMarkdown,
    downloadMarkdown,
    clearCurrentScope,
  }
}
