'use client'

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Alert, Button, Tooltip } from 'antd'
import {
  AlignLeftOutlined,
  BookOutlined,
  BulbOutlined,
  CheckOutlined,
  CloseOutlined,
  CopyOutlined,
  LoadingOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  SoundOutlined,
  TranslationOutlined,
} from '@ant-design/icons'
import MarkdownRendererWrapper from '@/app/components/common/MarkdownRendererWrapper'
import ReasoningCollapse from '@/app/components/common/ReasoningCollapse'
import type { QuickPopupMode } from '@/hooks/useQuickTranslate'
import { useTranslation } from '@/i18n/useTranslation'
import { notify } from '@/services/platform/notify'
import {
  clampFloatingPosition,
  copyTextToClipboard,
  type FloatingPoint,
} from '@/utils/readerContextMenu'

interface QuickTranslatePopoverProps {
  open: boolean
  mode: QuickPopupMode
  anchor: FloatingPoint | null
  sourceText: string
  translation: string
  reasoning: string
  loading: boolean
  error: string | null
  modelName?: string
  isSpeaking?: boolean
  canSendToWord: boolean
  onToggleSpeak?: () => void
  onRetry: () => void
  onClose: () => void
  onSendToSentence: () => void
  onSendToWord: () => void
}

const DEFAULT_POPOVER_SIZE = { width: 380, height: 240 }

export default function QuickTranslatePopover({
  open,
  mode,
  anchor,
  sourceText,
  translation,
  reasoning,
  loading,
  error,
  modelName,
  isSpeaking = false,
  canSendToWord,
  onToggleSpeak,
  onRetry,
  onClose,
  onSendToSentence,
  onSendToWord,
}: QuickTranslatePopoverProps) {
  const { t } = useTranslation()
  const popoverRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isExplain = mode === 'explain'
  const headerTitle = isExplain
    ? t('readerContextMenu.simpleExplain')
    : t('readerContextMenu.directTranslate')
  const loadingText = isExplain
    ? t('readerContextMenu.explaining')
    : t('readerContextMenu.translating')
  const retryText = isExplain
    ? t('readerContextMenu.retryExplain')
    : t('readerContextMenu.retry')

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    setCopied(false)
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [open, mode, sourceText])

  useLayoutEffect(() => {
    if (!open || !anchor) {
      setPosition(null)
      return
    }

    const updatePosition = () => {
      const rect = popoverRef.current?.getBoundingClientRect()
      const boxSize = rect && rect.width > 0 && rect.height > 0
        ? { width: rect.width, height: rect.height }
        : DEFAULT_POPOVER_SIZE

      const next = clampFloatingPosition(
        { x: anchor.x, y: anchor.y + 8 },
        boxSize,
        { width: window.innerWidth, height: window.innerHeight },
        12
      )

      setPosition(prev => (prev && prev.left === next.left && prev.top === next.top ? prev : next))
    }

    updatePosition()

    const node = popoverRef.current
    if (!node || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      updatePosition()
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [open, anchor])

  useEffect(() => {
    if (!open) return

    const handlePointerDown = (event: MouseEvent) => {
      if (popoverRef.current?.contains(event.target as Node)) return
      onClose()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }

    const handleResize = () => {
      if (!anchor) return
      const rect = popoverRef.current?.getBoundingClientRect()
      const boxSize = rect && rect.width > 0 && rect.height > 0
        ? { width: rect.width, height: rect.height }
        : DEFAULT_POPOVER_SIZE
      const next = clampFloatingPosition(
        { x: anchor.x, y: anchor.y + 8 },
        boxSize,
        { width: window.innerWidth, height: window.innerHeight },
        12
      )
      setPosition(prev => (prev && prev.left === next.left && prev.top === next.top ? prev : next))
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', handleResize)

    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', handleResize)
    }
  }, [open, anchor, onClose])

  if (!open || !anchor || typeof document === 'undefined') {
    return null
  }

  const pos = position ?? clampFloatingPosition(
    { x: anchor.x, y: anchor.y + 8 },
    DEFAULT_POPOVER_SIZE,
    { width: window.innerWidth, height: window.innerHeight },
    12
  )

  const handleCopyContent = async () => {
    if (!translation.trim()) return
    const ok = await copyTextToClipboard(translation.trim())
    if (ok) {
      setCopied(true)
      notify.success(t('readerContextMenu.copied'))
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800)
    } else {
      notify.error(t('readerContextMenu.copyFailed'))
    }
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={headerTitle}
      style={{
        position: 'fixed',
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        zIndex: 990,
      }}
      className={`${isExplain ? 'w-[400px]' : 'w-[360px]'} max-w-[calc(100vw-24px)] rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-elevated)] text-[var(--rb-text-primary)] shadow-xl overflow-hidden`}
    >
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--rb-border)]">
        <div className="flex items-center gap-2 min-w-0">
          {isExplain ? (
            <BulbOutlined className="text-[var(--rb-accent)] shrink-0" />
          ) : (
            <TranslationOutlined className="text-[var(--rb-accent)] shrink-0" />
          )}
          <span className="text-sm font-semibold shrink-0">{headerTitle}</span>
          {modelName && (
            <span
              className="text-[11px] text-[var(--rb-text-secondary)] bg-[var(--rb-bg-muted)] rounded px-1.5 py-0.5 truncate"
              title={modelName}
            >
              {modelName}
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {onToggleSpeak && sourceText && (
            <Tooltip title={isSpeaking ? t('readerContextMenu.stopSpeak') : t('readerContextMenu.speak')}>
              <Button
                type="text"
                size="small"
                icon={isSpeaking ? <PauseCircleOutlined className="text-[var(--rb-accent)]" /> : <SoundOutlined />}
                onClick={onToggleSpeak}
              />
            </Tooltip>
          )}
          {translation.trim() && (
            <Tooltip title={t('readerContextMenu.copy')}>
              <Button
                type="text"
                size="small"
                icon={copied ? <CheckOutlined className="text-green-600" /> : <CopyOutlined />}
                onClick={() => {
                  void handleCopyContent()
                }}
              />
            </Tooltip>
          )}
          <Tooltip title={retryText}>
            <Button
              type="text"
              size="small"
              icon={<ReloadOutlined />}
              disabled={loading}
              onClick={onRetry}
            />
          </Tooltip>
          <Tooltip title={t('readerContextMenu.close')}>
            <Button
              type="text"
              size="small"
              icon={<CloseOutlined />}
              onClick={onClose}
            />
          </Tooltip>
        </div>
      </div>

      <div className="p-3 space-y-2.5 max-h-[340px] overflow-y-auto">
        {sourceText && (
          <div
            className="rounded-lg bg-[var(--rb-bg-muted)] px-2.5 py-1.5 text-xs text-[var(--rb-text-secondary)] line-clamp-2 break-words"
            title={sourceText}
          >
            {sourceText}
          </div>
        )}

        <ReasoningCollapse content={reasoning} />

        {error && <Alert type="error" showIcon message={error} />}

        {loading && !translation && !error && (
          <div className="py-2 flex items-center gap-2 text-xs text-[var(--rb-text-secondary)]">
            <LoadingOutlined />
            <span>{loadingText}</span>
          </div>
        )}

        {translation && (
          isExplain ? (
            <div className="text-sm leading-relaxed select-text">
              <MarkdownRendererWrapper content={translation} />
            </div>
          ) : (
            <div className="text-sm leading-relaxed whitespace-pre-wrap break-words select-text">
              {translation}
            </div>
          )
        )}
      </div>

      <div className="px-3 py-2 border-t border-[var(--rb-border)] flex items-center justify-end gap-1.5 bg-[var(--rb-bg-chrome)]">
        <Button
          size="small"
          type="text"
          icon={<AlignLeftOutlined />}
          onClick={() => {
            onClose()
            onSendToSentence()
          }}
        >
          {t('readerContextMenu.sendToSentenceAnalysis')}
        </Button>
        {canSendToWord && (
          <Button
            size="small"
            type="text"
            icon={<BookOutlined />}
            onClick={() => {
              onClose()
              onSendToWord()
            }}
          >
            {t('readerContextMenu.sendToWordAnalysis')}
          </Button>
        )}
      </div>
    </div>,
    document.body
  )
}
