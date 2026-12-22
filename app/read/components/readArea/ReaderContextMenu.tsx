'use client'

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlignLeftOutlined,
  BookOutlined,
  BulbOutlined,
  CopyOutlined,
  PauseCircleOutlined,
  SoundOutlined,
  TranslationOutlined,
} from '@ant-design/icons'
import { useTranslation } from '@/i18n/useTranslation'
import {
  clampFloatingPosition,
  type FloatingPoint,
  type ReaderContextTarget,
} from '@/utils/readerContextMenu'

interface ReaderContextMenuProps {
  open: boolean
  anchor: FloatingPoint | null
  target: ReaderContextTarget | null
  isSpeaking?: boolean
  onClose: () => void
  onSimpleExplain: () => void
  onDirectTranslate: () => void
  onSendToSentence: () => void
  onSendToWord: () => void
  onSpeak: () => void
  onReadFromHere?: () => void
  onCopy: () => void
}

const DEFAULT_MENU_SIZE = { width: 230, height: 276 }

export default function ReaderContextMenu({
  open,
  anchor,
  target,
  isSpeaking = false,
  onClose,
  onSimpleExplain,
  onDirectTranslate,
  onSendToSentence,
  onSendToWord,
  onSpeak,
  onReadFromHere,
  onCopy,
}: ReaderContextMenuProps) {
  const { t } = useTranslation()
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    if (!open || !anchor) {
      setPosition(null)
      return
    }

    const rect = menuRef.current?.getBoundingClientRect()
    const boxSize = rect && rect.width > 0 && rect.height > 0
      ? { width: rect.width, height: rect.height }
      : DEFAULT_MENU_SIZE

    setPosition(
      clampFloatingPosition(
        anchor,
        boxSize,
        { width: window.innerWidth, height: window.innerHeight },
        8
      )
    )
  }, [open, anchor, target])

  useEffect(() => {
    if (!open) return

    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return
      onClose()
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }

    const handleViewportChange = () => {
      onClose()
    }

    document.addEventListener('mousedown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown)
    window.addEventListener('resize', handleViewportChange)
    window.addEventListener('scroll', handleViewportChange, true)
    window.addEventListener('blur', handleViewportChange)

    return () => {
      document.removeEventListener('mousedown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('resize', handleViewportChange)
      window.removeEventListener('scroll', handleViewportChange, true)
      window.removeEventListener('blur', handleViewportChange)
    }
  }, [open, onClose])

  if (!open || !anchor || !target || typeof document === 'undefined') {
    return null
  }

  const pos = position ?? clampFloatingPosition(
    anchor,
    DEFAULT_MENU_SIZE,
    { width: window.innerWidth, height: window.innerHeight },
    8
  )

  const canSendWord = Boolean(target.wordText)
  const showAutoWordBadge = !target.hasSelection && Boolean(target.wordText)

  const preventSelectionLoss = (event: React.MouseEvent) => {
    event.preventDefault()
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={t('readerContextMenu.menuAriaLabel')}
      onContextMenu={event => event.preventDefault()}
      style={{
        position: 'fixed',
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        zIndex: 1000,
      }}
      className="min-w-[216px] max-w-[280px] rounded-xl border border-[var(--rb-border)] bg-[var(--rb-bg-elevated)] text-[var(--rb-text-primary)] shadow-lg p-1.5 select-none"
    >
      {target.hasSelection && (
        <div
          className="px-2.5 py-1 mb-1 text-xs text-[var(--rb-text-secondary)] truncate border-b border-[var(--rb-border)]"
          title={target.translateText}
        >
          “{target.translateText}”
        </div>
      )}

      <button
        type="button"
        role="menuitem"
        onMouseDown={preventSelectionLoss}
        onClick={() => {
          onClose()
          onSimpleExplain()
        }}
        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm text-left transition-colors hover:bg-[var(--rb-bg-muted)] focus:outline-none focus:bg-[var(--rb-bg-muted)] cursor-pointer"
      >
        <BulbOutlined className="text-[var(--rb-accent)] shrink-0" />
        <span className="truncate">{t('readerContextMenu.simpleExplain')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onMouseDown={preventSelectionLoss}
        onClick={() => {
          onClose()
          onDirectTranslate()
        }}
        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm text-left transition-colors hover:bg-[var(--rb-bg-muted)] focus:outline-none focus:bg-[var(--rb-bg-muted)] cursor-pointer"
      >
        <TranslationOutlined className="text-[var(--rb-accent)] shrink-0" />
        <span className="truncate">{t('readerContextMenu.directTranslate')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        onMouseDown={preventSelectionLoss}
        onClick={() => {
          onClose()
          onSendToSentence()
        }}
        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm text-left transition-colors hover:bg-[var(--rb-bg-muted)] focus:outline-none focus:bg-[var(--rb-bg-muted)] cursor-pointer"
      >
        <AlignLeftOutlined className="text-[var(--rb-accent)] shrink-0" />
        <span className="truncate">{t('readerContextMenu.sendToSentenceAnalysis')}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!canSendWord}
        onMouseDown={preventSelectionLoss}
        onClick={() => {
          if (!canSendWord) return
          onClose()
          onSendToWord()
        }}
        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-sm text-left transition-colors focus:outline-none ${
          canSendWord
            ? 'hover:bg-[var(--rb-bg-muted)] focus:bg-[var(--rb-bg-muted)] cursor-pointer'
            : 'opacity-45 cursor-not-allowed'
        }`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <BookOutlined className="text-[var(--rb-accent)] shrink-0" />
          <span className="truncate">{t('readerContextMenu.sendToWordAnalysis')}</span>
        </span>
        {showAutoWordBadge && (
          <span
            className="max-w-[84px] truncate rounded px-1.5 py-0.5 text-[11px] bg-[var(--rb-bg-muted)] text-[var(--rb-text-secondary)] shrink-0"
            title={target.wordText}
          >
            {target.wordText}
          </span>
        )}
      </button>

      <div className="my-1 border-t border-[var(--rb-border)]" />

      <button
        type="button"
        role="menuitem"
        onMouseDown={preventSelectionLoss}
        onClick={() => {
          onClose()
          onSpeak()
        }}
        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm text-left transition-colors hover:bg-[var(--rb-bg-muted)] focus:outline-none focus:bg-[var(--rb-bg-muted)] cursor-pointer"
      >
        {isSpeaking ? (
          <PauseCircleOutlined className="text-[var(--rb-accent)] shrink-0" />
        ) : (
          <SoundOutlined className="text-[var(--rb-text-secondary)] shrink-0" />
        )}
        <span className="truncate">
          {isSpeaking ? t('readerContextMenu.stopSpeak') : t('readerContextMenu.speak')}
        </span>
      </button>

      {onReadFromHere && target.lineIndex !== null && (
        <button
          type="button"
          role="menuitem"
          onMouseDown={preventSelectionLoss}
          onClick={() => {
            onClose()
            onReadFromHere()
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm text-left transition-colors hover:bg-[var(--rb-bg-muted)] focus:outline-none focus:bg-[var(--rb-bg-muted)] cursor-pointer"
        >
          <SoundOutlined className="text-[var(--rb-accent)] shrink-0" />
          <span className="truncate">{t('readerContextMenu.readFromHere')}</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onMouseDown={preventSelectionLoss}
        onClick={() => {
          onClose()
          onCopy()
        }}
        className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm text-left transition-colors hover:bg-[var(--rb-bg-muted)] focus:outline-none focus:bg-[var(--rb-bg-muted)] cursor-pointer"
      >
        <CopyOutlined className="text-[var(--rb-text-secondary)] shrink-0" />
        <span className="truncate">{t('readerContextMenu.copy')}</span>
      </button>
    </div>,
    document.body
  )
}
