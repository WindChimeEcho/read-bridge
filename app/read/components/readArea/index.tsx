'use client'

import { Book, ReadingProgress } from "@/types/book"
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Radio } from "antd"
import { useStyleStore, FontSize } from "@/store/useStyleStore"
import { useTTSStore } from "@/store/useTTSStore"
import { useReadArea } from "@/hooks/useReadArea"
import { useReaderTTS } from "@/hooks/useReaderTTS"
import { useQuickTranslate } from "@/hooks/useQuickTranslate"
import { useReaderSessionStore } from "@/store/useReaderSessionStore"
import { useReaderTTSBridgeStore } from "@/store/useReaderTTSBridgeStore"
import { useTranslation } from "@/i18n/useTranslation"
import { notify } from "@/services/platform/notify"
import { createTTSController } from "@/services/ttsService"
import type { ActiveWordRange } from "@/services/tts"
import {
  copyTextToClipboard,
  getWordAtViewportPoint,
  isPointInRects,
  resolveContextMenuTarget,
  type FloatingPoint,
  type LineContextRange,
  type ReaderContextTarget,
} from "@/utils/readerContextMenu"
import HighlightedSentence from "./HighlightedSentence"
import ReaderContextMenu from "./ReaderContextMenu"
import QuickTranslatePopover from "./QuickTranslatePopover"

const FONT_SIZE_CLASSES: Record<FontSize, string> = {
  small: 'text-sm',
  medium: 'text-lg',
  large: 'text-xl'
}

const TITLE_FONT_SIZE_CLASSES: Record<FontSize, string> = {
  small: 'text-xl',
  medium: 'text-2xl',
  large: 'text-3xl'
}

const RADIO_SIZE_CLASSES: Record<FontSize, string> = {
  small: 'w-5 h-5 pt-0.5',
  medium: 'w-6 h-6 pt-[4.5px]',
  large: 'w-7 h-7 pt-[5px]'
}

function findLineIndexFromNode(node: Node | null): number | null {
  if (!node) return null
  const element = node.nodeType === Node.ELEMENT_NODE
    ? (node as HTMLElement)
    : node.parentElement
  const lineEl = element?.closest<HTMLElement>('[data-line-index]')
  if (!lineEl) return null
  const parsed = Number(lineEl.dataset.lineIndex)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

function getSelectionLineRange(range: Range): LineContextRange | null {
  const startIdx = findLineIndexFromNode(range.startContainer)
  const endIdx = findLineIndexFromNode(range.endContainer)
  if (startIdx === null && endIdx === null) return null
  const first = startIdx ?? endIdx!
  const last = endIdx ?? startIdx!
  return {
    startLineIndex: Math.min(first, last),
    endLineIndex: Math.max(first, last),
  }
}

export default function ReadArea({ book, readingProgress }: { book: Book, readingProgress: ReadingProgress }) {
  const { t } = useTranslation()
  const { fontSize } = useStyleStore()
  const { ttsProvider, ttsConfig, ttsGlobalConfig } = useTTSStore()
  const analyzeCustomText = useReaderSessionStore(state => state.analyzeCustomText)
  const selectWordInSentence = useReaderSessionStore(state => state.selectWordInSentence)

  const {
    title,
    lines,
    selectedLineIndex,
    containerRef,
    setLineRef,
    onSelectSentence,
    scrollLineIntoSafeArea,
  } = useReadArea(book, readingProgress)

  const chapterIndex = readingProgress.currentLocation.chapterIndex

  const readerTTS = useReaderTTS({
    bookId: book.id,
    chapterIndex,
    lines,
    language: book.metadata?.language,
    defaultStartLineIndex: selectedLineIndex,
    scrollLineIntoSafeArea,
    bottomObstructionPx: 36,
    topInsetPx: 16,
  })
  const hadSelectionOnMouseDownRef = useRef(false)
  const isContinuousTTSActive = readerTTS.status !== 'idle'
  const isContinuousTTSActiveRef = useRef(isContinuousTTSActive)
  isContinuousTTSActiveRef.current = isContinuousTTSActive
  const {
    playFromLine,
    togglePlayPause: toggleReaderPlayPause,
    stop: stopReaderTTS,
    prevUnit: prevReaderUnit,
    nextUnit: nextReaderUnit,
    setSpeed: setReaderSpeed,
    toggleAutoScrollFollow,
  } = readerTTS

  const bridgeActions = useMemo(() => ({
    togglePlayPause: () => {
      void toggleReaderPlayPause()
    },
    stop: stopReaderTTS,
    prevUnit: () => {
      void prevReaderUnit()
    },
    nextUnit: () => {
      void nextReaderUnit()
    },
    setSpeed: setReaderSpeed,
    toggleAutoScrollFollow,
  }), [
    nextReaderUnit,
    prevReaderUnit,
    setReaderSpeed,
    stopReaderTTS,
    toggleAutoScrollFollow,
    toggleReaderPlayPause,
  ])

  const bridgeOwnerIdRef = useRef(`read-area-${Math.random().toString(36).slice(2)}`)

  useEffect(() => {
    useReaderTTSBridgeStore.getState().sync(bridgeOwnerIdRef.current, {
      status: readerTTS.status,
      hasUnits: readerTTS.hasUnits,
      currentUnitIndex: readerTTS.currentUnitIndex,
      totalUnits: readerTTS.totalUnits,
      speedRatio: readerTTS.speedRatio,
      autoScrollFollow: readerTTS.autoScrollFollow,
      errorMessage: readerTTS.errorMessage,
      isLocalNetworkAccessHint: readerTTS.isLocalNetworkAccessHint,
      actions: bridgeActions,
    })
  }, [
    bridgeActions,
    readerTTS.autoScrollFollow,
    readerTTS.currentUnitIndex,
    readerTTS.errorMessage,
    readerTTS.hasUnits,
    readerTTS.isLocalNetworkAccessHint,
    readerTTS.speedRatio,
    readerTTS.status,
    readerTTS.totalUnits,
  ])

  useEffect(() => {
    const ownerId = bridgeOwnerIdRef.current
    return () => {
      useReaderTTSBridgeStore.getState().reset(ownerId)
    }
  }, [])

  const lastNotifiedTtsErrorRef = useRef<string | null>(null)
  useEffect(() => {
    if (!readerTTS.errorMessage) {
      lastNotifiedTtsErrorRef.current = null
      return
    }
    const displayError = readerTTS.isLocalNetworkAccessHint
      ? t('readerTts.localNetworkAccessHint')
      : readerTTS.errorMessage
    if (lastNotifiedTtsErrorRef.current === displayError) return
    lastNotifiedTtsErrorRef.current = displayError
    notify.error(displayError)
  }, [readerTTS.errorMessage, readerTTS.isLocalNetworkAccessHint, t])

  const quickTranslate = useQuickTranslate()
  const {
    close: closeQuickPopover,
    translate: runQuickTranslate,
    explain: runQuickExplain,
  } = quickTranslate

  const ttsController = useMemo(
    () => createTTSController(ttsProvider, ttsConfig),
    [ttsProvider, ttsConfig]
  )
  const [isSpeaking, setIsSpeaking] = useState(false)
  const autoSpeakRafRef = useRef<number | null>(null)
  const windowMouseUpHandlerRef = useRef<((event: MouseEvent) => void) | null>(null)
  const lastAutoSpokenKeyRef = useRef('')

  const [contextMenu, setContextMenu] = useState<{
    anchor: FloatingPoint
    target: ReaderContextTarget
  } | null>(null)
  const [activePopoverTarget, setActivePopoverTarget] = useState<ReaderContextTarget | null>(null)

  const clearPendingAutoSpeak = useCallback(() => {
    if (autoSpeakRafRef.current !== null) {
      cancelAnimationFrame(autoSpeakRafRef.current)
      autoSpeakRafRef.current = null
    }
    if (windowMouseUpHandlerRef.current) {
      window.removeEventListener('mouseup', windowMouseUpHandlerRef.current)
      windowMouseUpHandlerRef.current = null
    }
  }, [])

  useEffect(() => {
    setIsSpeaking(ttsController.getStatus().isSpeaking)
    return ttsController.subscribeStatus(status => {
      setIsSpeaking(status.isSpeaking)
    })
  }, [ttsController])

  useEffect(() => {
    return () => {
      clearPendingAutoSpeak()
      void ttsController.stop()
    }
  }, [clearPendingAutoSpeak, ttsController])

  useEffect(() => {
    clearPendingAutoSpeak()
    setContextMenu(null)
    setActivePopoverTarget(null)
    lastAutoSpokenKeyRef.current = ''
    closeQuickPopover()
    void ttsController.stop()
  }, [book.id, chapterIndex, clearPendingAutoSpeak, closeQuickPopover, ttsController])

  const handleLineClick = useCallback((index: number) => {
    void onSelectSentence(index)
  }, [onSelectSentence])

  const closeContextMenu = useCallback(() => {
    setContextMenu(null)
  }, [])

  const sendTargetToSentence = useCallback((target: ReaderContextTarget) => {
    if (target.sentenceMode === 'line' && target.lineIndex !== null) {
      void onSelectSentence(target.lineIndex)
    } else if (target.sentenceText) {
      analyzeCustomText(target.sentenceText, target.contextRange)
    }
  }, [analyzeCustomText, onSelectSentence])

  const sendTargetToWord = useCallback((target: ReaderContextTarget) => {
    if (!target.wordText) return
    selectWordInSentence(target.wordText, target.wordContext, {
      lineIndex: target.lineIndex,
      source: 'context_menu',
    })
  }, [selectWordInSentence])

  const scheduleAutoSpeakSelection = useCallback(() => {
    if (autoSpeakRafRef.current !== null) {
      cancelAnimationFrame(autoSpeakRafRef.current)
    }

    autoSpeakRafRef.current = requestAnimationFrame(() => {
      autoSpeakRafRef.current = null
      const container = containerRef.current
      if (!container) return

      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        lastAutoSpokenKeyRef.current = ''
        return
      }

      const range = selection.getRangeAt(0)
      const isInsideContainer =
        container.contains(range.startContainer) && container.contains(range.endContainer)
      if (!isInsideContainer) return

      const text = selection.toString().trim()
      if (!text) {
        lastAutoSpokenKeyRef.current = ''
        return
      }

      const lineRange = getSelectionLineRange(range)
      const lineKey = lineRange ? `${lineRange.startLineIndex}-${lineRange.endLineIndex}` : 'title'
      const selectionKey = `${lineKey}:${range.startOffset}:${range.endOffset}:${text}`
      if (lastAutoSpokenKeyRef.current === selectionKey) return
      lastAutoSpokenKeyRef.current = selectionKey

      void ttsController.speak(text)
    })
  }, [containerRef, ttsController])

  const handleMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const currentSelection = window.getSelection()
    hadSelectionOnMouseDownRef.current = Boolean(currentSelection && !currentSelection.isCollapsed)

    if (event.button !== 0 || !ttsGlobalConfig.autoSelectionTTS) {
      return
    }

    const container = containerRef.current
    const targetEl = event.target as HTMLElement | null
    if (!container || !targetEl || !container.contains(targetEl)) {
      return
    }
    if (targetEl.closest('.ant-radio-wrapper, button, input, textarea')) {
      return
    }

    // Reset dedupe key on new left-button drag/double-click so re-selecting the same word can replay TTS
    lastAutoSpokenKeyRef.current = ''
    clearPendingAutoSpeak()

    const handleWindowMouseUp = (upEvent: MouseEvent) => {
      window.removeEventListener('mouseup', handleWindowMouseUp)
      windowMouseUpHandlerRef.current = null
      if (upEvent.button !== 0) return
      scheduleAutoSpeakSelection()
    }

    windowMouseUpHandlerRef.current = handleWindowMouseUp
    window.addEventListener('mouseup', handleWindowMouseUp)
  }, [clearPendingAutoSpeak, containerRef, scheduleAutoSpeakSelection, ttsGlobalConfig.autoSelectionTTS])

  const handleContextMenu = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const container = containerRef.current
    const clickedEl = event.target as HTMLElement | null
    if (!container || !clickedEl || !container.contains(clickedEl)) return

    const lineEl = clickedEl.closest<HTMLElement>('[data-line-index]') ?? null
    const rawLineIdx = lineEl ? Number(lineEl.dataset.lineIndex) : null
    const lineIndex = rawLineIdx !== null && Number.isInteger(rawLineIdx) && rawLineIdx >= 0
      ? rawLineIdx
      : null
    const lineSentence = lineIndex !== null ? (lines[lineIndex] ?? '') : ''

    let selectedText = ''
    let selectionContainsPoint = false
    let selectionLineRange: LineContextRange | null = null

    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0)
      const isInsideContainer =
        container.contains(range.startContainer) && container.contains(range.endContainer)
      if (isInsideContainer) {
        selectedText = selection.toString().trim()
        selectionLineRange = getSelectionLineRange(range)
        selectionContainsPoint = isPointInRects(
          { x: event.clientX, y: event.clientY },
          range.getClientRects(),
          4
        )
      }
    }

    const useSelection = Boolean(selectedText && selectionContainsPoint)
    const wordAtPoint = !useSelection && lineEl
      ? getWordAtViewportPoint(event.clientX, event.clientY, lineEl)
      : ''

    const target = resolveContextMenuTarget({
      selectedText,
      selectionContainsPoint,
      selectionLineRange,
      lineIndex,
      lineSentence,
      wordAtPoint,
    })

    if (!target) {
      setContextMenu(null)
      return
    }

    event.preventDefault()
    closeQuickPopover()
    setContextMenu({
      anchor: { x: event.clientX, y: event.clientY },
      target,
    })
  }, [closeQuickPopover, containerRef, lines])

  const handleSimpleExplain = useCallback(() => {
    if (!contextMenu) return
    const { anchor, target } = contextMenu
    setActivePopoverTarget(target)
    void runQuickExplain({
      text: target.translateText,
      contextSentence: target.translateContext,
      anchor,
      bookId: book.id,
      chapterIndex,
      chapterTitle: title,
      lineIndex: target.lineIndex,
    })
  }, [book.id, chapterIndex, contextMenu, runQuickExplain, title])

  const handleDirectTranslate = useCallback(() => {
    if (!contextMenu) return
    const { anchor, target } = contextMenu
    setActivePopoverTarget(target)
    void runQuickTranslate({
      text: target.translateText,
      contextSentence: target.translateContext,
      anchor,
      bookId: book.id,
      chapterIndex,
      chapterTitle: title,
      lineIndex: target.lineIndex,
    })
  }, [book.id, chapterIndex, contextMenu, runQuickTranslate, title])

  const handleSentenceTextClick = useCallback((
    event: React.MouseEvent<HTMLDivElement>,
    index: number
  ) => {
    if (!isContinuousTTSActiveRef.current) return
    if (event.detail !== 1 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return
    }
    if (hadSelectionOnMouseDownRef.current) return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return
    void playFromLine(index)
  }, [playFromLine])

  const handleContextReadFromHere = useCallback(() => {
    if (contextMenu?.target.lineIndex === null || contextMenu?.target.lineIndex === undefined) {
      return
    }
    void playFromLine(contextMenu.target.lineIndex)
  }, [contextMenu, playFromLine])

  const handleContextSpeak = useCallback(() => {
    if (isSpeaking) {
      void ttsController.stop()
      return
    }
    if (!contextMenu?.target.translateText) return
    void ttsController.speak(contextMenu.target.translateText)
  }, [contextMenu, isSpeaking, ttsController])

  const handlePopoverSpeakToggle = useCallback(() => {
    if (isSpeaking) {
      void ttsController.stop()
      return
    }
    if (!quickTranslate.sourceText) return
    void ttsController.speak(quickTranslate.sourceText)
  }, [isSpeaking, quickTranslate.sourceText, ttsController])

  const handleCopy = useCallback(async () => {
    if (!contextMenu) return
    const ok = await copyTextToClipboard(contextMenu.target.copyText)
    if (ok) {
      notify.success(t('readerContextMenu.copied'))
    } else {
      notify.error(t('readerContextMenu.copyFailed'))
    }
  }, [contextMenu, t])

  return (
    <>
      <div
        ref={containerRef}
        onContextMenu={handleContextMenu}
        onMouseDown={handleMouseDown}
        className="w-full h-full overflow-auto p-2"
      >
        <div className={`${TITLE_FONT_SIZE_CLASSES[fontSize]} font-bold mb-4 ml-8`}>{title}</div>
        <div className={FONT_SIZE_CLASSES[fontSize]}>
          {lines.length > 0 && lines.map((sentence, index) => (
            <Line
              sentence={sentence}
              index={index}
              isSelected={selectedLineIndex === index}
              isTTSActive={readerTTS.activeLineSet.has(index)}
              activeWordRange={
                readerTTS.activeWordRange?.lineIndex === index
                  ? readerTTS.activeWordRange
                  : null
              }
              clickableToRead={isContinuousTTSActive}
              key={index}
              handleLineClick={handleLineClick}
              onSentenceTextClick={handleSentenceTextClick}
              setLineRef={setLineRef}
              size={fontSize}
            />
          ))}
        </div>
      </div>

      <ReaderContextMenu
        open={Boolean(contextMenu)}
        anchor={contextMenu?.anchor ?? null}
        target={contextMenu?.target ?? null}
        isSpeaking={isSpeaking}
        onClose={closeContextMenu}
        onSimpleExplain={handleSimpleExplain}
        onDirectTranslate={handleDirectTranslate}
        onSendToSentence={() => {
          if (contextMenu) sendTargetToSentence(contextMenu.target)
        }}
        onSendToWord={() => {
          if (contextMenu) sendTargetToWord(contextMenu.target)
        }}
        onSpeak={handleContextSpeak}
        onReadFromHere={handleContextReadFromHere}
        onCopy={() => {
          void handleCopy()
        }}
      />

      <QuickTranslatePopover
        open={quickTranslate.open}
        mode={quickTranslate.mode}
        anchor={quickTranslate.anchor}
        sourceText={quickTranslate.sourceText}
        translation={quickTranslate.translation}
        reasoning={quickTranslate.reasoning}
        loading={quickTranslate.loading}
        error={quickTranslate.error}
        modelName={quickTranslate.activeModelName}
        isSpeaking={isSpeaking}
        canSendToWord={Boolean(activePopoverTarget?.wordText)}
        onToggleSpeak={handlePopoverSpeakToggle}
        onRetry={quickTranslate.retry}
        onClose={quickTranslate.close}
        onSendToSentence={() => {
          if (activePopoverTarget) sendTargetToSentence(activePopoverTarget)
        }}
        onSendToWord={() => {
          if (activePopoverTarget) sendTargetToWord(activePopoverTarget)
        }}
      />
    </>
  )
}

const Line = React.memo(({
  sentence,
  index,
  isSelected,
  isTTSActive,
  activeWordRange,
  clickableToRead,
  handleLineClick,
  onSentenceTextClick,
  setLineRef,
  size,
}: {
  sentence: string,
  index: number,
  isSelected: boolean,
  isTTSActive: boolean,
  activeWordRange: ActiveWordRange | null,
  clickableToRead: boolean,
  handleLineClick: (index: number) => void,
  onSentenceTextClick: (event: React.MouseEvent<HTMLDivElement>, index: number) => void,
  setLineRef: (element: HTMLDivElement | null, index: number) => void,
  size: FontSize
}) => {
  if (!sentence) {
    return <div ref={(element) => setLineRef(element, index)} className="h-4" />
  }

  return (
    <div
      data-line-index={index}
      className={`flex mb-1 group rounded-lg min-h-[1.5em] ${
        isTTSActive
          ? 'bg-[var(--rb-tts-sentence-bg)]'
          : isSelected
            ? 'bg-[var(--ant-color-bg-text-hover)]'
            : ''
      } hover:bg-[var(--ant-color-bg-text-hover)]`}
      ref={(el) => setLineRef(el, index)}
      style={{ contentVisibility: 'auto', containIntrinsicSize: '1.75em' }}
    >
      <div
        className={`${RADIO_SIZE_CLASSES[size]} flex justify-center items-center shrink-0`}
        onClick={() => handleLineClick(index)}
      >
        <Radio
          checked={isSelected}
          className={`${isSelected ? "" : "hidden group-hover:block"}`}
        />
      </div>
      <div className="mx-1" />
      <div
        className={`flex-1 leading-relaxed ${clickableToRead ? 'cursor-pointer' : ''}`}
        onClick={(e) => onSentenceTextClick(e, index)}
      >
        <HighlightedSentence
          sentence={sentence}
          lineIndex={index}
          activeWordRange={activeWordRange}
        />
      </div>
    </div>
  )
})
Line.displayName = 'Line'
