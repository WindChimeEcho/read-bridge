'use client'

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useBookImport } from '@/hooks/useBookImport'
import { useTranslation } from '@/i18n/useTranslation'
import {
  estimateQuickTextChapters,
  resolveQuickTextFormat,
  type QuickTextFormatMode,
} from '@/services/TextBookImport'
import { notify } from '@/services/platform/notify'

export interface UseQuickPasteBookOptions {
  open: boolean
  onClose: () => void
  onCreated: (bookId: string) => void
  onFocusContent?: () => void
}

export function useQuickPasteBook({
  open,
  onClose,
  onCreated,
  onFocusContent,
}: UseQuickPasteBookOptions) {
  const { t } = useTranslation()
  const { isImporting, importTextBook } = useBookImport()
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [formatMode, setFormatMode] = useState<QuickTextFormatMode>('auto')
  const [readingClipboard, setReadingClipboard] = useState(false)

  const activeRef = useRef(open)
  const onFocusContentRef = useRef(onFocusContent)
  onFocusContentRef.current = onFocusContent

  useEffect(() => {
    activeRef.current = open
    if (!open) return
    setTitle('')
    setContent('')
    setFormatMode('auto')
    setReadingClipboard(false)
    return () => {
      activeRef.current = false
    }
  }, [open])

  const deferredContent = useDeferredValue(content)
  const hasContent = useMemo(() => /\S/.test(content), [content])
  const deferredHasContent = useMemo(() => /\S/.test(deferredContent), [deferredContent])

  const resolvedFormat = useMemo(
    () => resolveQuickTextFormat(deferredContent, formatMode),
    [deferredContent, formatMode],
  )
  const estimatedChapters = useMemo(
    () => estimateQuickTextChapters(deferredContent, resolvedFormat),
    [deferredContent, resolvedFormat],
  )
  const charCount = useMemo(() => deferredContent.trim().length, [deferredContent])

  const formatHint = useMemo(() => {
    if (formatMode === 'auto') {
      if (!deferredHasContent) return t('quickPaste.mdSplitHint')
      return resolvedFormat === 'md'
        ? t('quickPaste.detectedAsMd')
        : t('quickPaste.detectedAsTxt')
    }
    return formatMode === 'md'
      ? t('quickPaste.mdSplitHint')
      : t('quickPaste.txtSplitHint')
  }, [formatMode, resolvedFormat, deferredHasContent, t])

  const handlePasteFromClipboard = useCallback(async () => {
    if (readingClipboard || isImporting) return
    if (typeof navigator === 'undefined' || typeof navigator.clipboard?.readText !== 'function') {
      notify.warning(t('quickPaste.clipboardFailed'))
      onFocusContentRef.current?.()
      return
    }

    setReadingClipboard(true)
    try {
      const clipText = await navigator.clipboard.readText()
      if (!activeRef.current) return
      if (!clipText.trim()) {
        notify.info(t('quickPaste.clipboardEmpty'))
      } else {
        setContent(clipText)
      }
    } catch {
      if (!activeRef.current) return
      notify.warning(t('quickPaste.clipboardFailed'))
    } finally {
      if (activeRef.current) {
        setReadingClipboard(false)
        onFocusContentRef.current?.()
      }
    }
  }, [isImporting, readingClipboard, t])

  const handleClear = useCallback(() => {
    if (isImporting) return
    setContent('')
    onFocusContentRef.current?.()
  }, [isImporting])

  const handleSubmit = useCallback(async () => {
    if (isImporting || !hasContent) return
    const result = await importTextBook({
      content,
      title,
      formatMode,
    })
    if (!activeRef.current) return
    if (result.bookId) {
      onClose()
      onCreated(result.bookId)
    }
  }, [content, formatMode, hasContent, importTextBook, isImporting, onClose, onCreated, title])

  return {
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
  }
}
