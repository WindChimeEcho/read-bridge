'use client'

import { useCallback, useEffect, useMemo, useRef } from 'react'
import db from '@/services/DB'
import { useReaderSessionStore } from '@/store/useReaderSessionStore'
import { useReadingLogStore } from '@/store/useReadingLogStore'
import { useReadingProgressStore } from '@/store/useReadingProgress'
import type { Book, ReadingProgress } from '@/types/book'

function findNearestRegisteredIndex(
  elements: Map<number, HTMLElement>,
  middle: number,
  lower: number,
  upper: number
): number {
  if (elements.has(middle)) return middle
  const maxStep = Math.max(middle - lower, upper - middle)
  for (let step = 1; step <= maxStep; step += 1) {
    const left = middle - step
    if (left >= lower && elements.has(left)) return left
    const right = middle + step
    if (right <= upper && elements.has(right)) return right
  }
  return -1
}

export function findFirstVisibleLine(
  lines: string[],
  elements: Map<number, HTMLElement>,
  viewportTop: number,
  viewportBottom: number
): number {
  let lower = 0
  let upper = lines.length - 1
  let firstVisible = Infinity

  while (lower <= upper) {
    const middle = Math.floor((lower + upper) / 2)
    const probe = findNearestRegisteredIndex(elements, middle, lower, upper)
    if (probe === -1) break

    const element = elements.get(probe)
    if (!element) break

    if (element.getBoundingClientRect().bottom >= viewportTop) {
      firstVisible = probe
      upper = probe - 1
    } else {
      lower = probe + 1
    }
  }

  for (let index = firstVisible; index < lines.length; index += 1) {
    const element = elements.get(index)
    if (!element) continue
    const rect = element.getBoundingClientRect()
    if (rect.top > viewportBottom) break
    if (lines[index] && rect.bottom >= viewportTop) return index
  }

  return Infinity
}

export function findVisibleLineRange(
  lines: string[],
  elements: Map<number, HTMLElement>,
  viewportTop: number,
  viewportBottom: number
): { firstVisible: number; lastVisible: number } {
  const firstVisible = findFirstVisibleLine(lines, elements, viewportTop, viewportBottom)
  if (firstVisible === Infinity) {
    return { firstVisible: Infinity, lastVisible: -1 }
  }

  let lastVisible = firstVisible
  for (let index = firstVisible; index < lines.length; index += 1) {
    const element = elements.get(index)
    if (!element) continue
    const rect = element.getBoundingClientRect()
    if (rect.top > viewportBottom) break
    if (lines[index] && rect.bottom >= viewportTop) {
      lastVisible = index
    }
  }

  return { firstVisible, lastVisible }
}

export function useReadArea(book: Book, readingProgress: ReadingProgress) {
  const { updateReadingProgress } = useReadingProgressStore()
  const sessionSelectedLineIndex = useReaderSessionStore(state => state.selectedLineIndex)
  const jumpSeq = useReaderSessionStore(state => state.jumpSeq)
  const selectSentence = useReaderSessionStore(state => state.selectSentence)

  const chapterIndex = readingProgress.currentLocation.chapterIndex

  const title = useMemo(() => {
    return book.chapterList[chapterIndex]?.title || ''
  }, [book, chapterIndex])

  const lines = useMemo(() => {
    return readingProgress.sentenceChapters[chapterIndex] ?? []
  }, [readingProgress.sentenceChapters, chapterIndex])

  const hasLines = lines.length > 0
  const selectedLineIndex = sessionSelectedLineIndex ?? readingProgress.currentLocation.lineIndex

  const containerRef = useRef<HTMLDivElement>(null)
  const lineRefsMap = useRef<Map<number, HTMLDivElement>>(new Map())
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestLineIndexRef = useRef(readingProgress.currentLocation.lineIndex)
  const linesRef = useRef(lines)
  const lastRestoredKeyRef = useRef('')
  const programmaticScrollUntilRef = useRef(0)

  latestLineIndexRef.current = readingProgress.currentLocation.lineIndex
  linesRef.current = lines

  const captureCurrentViewportRange = useCallback((targetBookId: string, targetChapterIndex: number) => {
    const container = containerRef.current
    if (!container) return
    const rect = container.getBoundingClientRect()
    const { firstVisible, lastVisible } = findVisibleLineRange(
      linesRef.current,
      lineRefsMap.current,
      rect.top + 10,
      rect.bottom
    )
    if (firstVisible !== Infinity && lastVisible >= firstVisible) {
      useReadingLogStore.getState().updateReadRange(
        targetBookId,
        targetChapterIndex,
        firstVisible,
        lastVisible
      )
    }
  }, [])

  useEffect(() => {
    if (!book.id || !hasLines) return
    const logStore = useReadingLogStore.getState()
    const initialLine = latestLineIndexRef.current ?? 0
    logStore.setActiveChapterTitle(book.id, chapterIndex, title)
    logStore.updateReadRange(book.id, chapterIndex, initialLine, initialLine)
    void logStore.recordEvent({
      bookId: book.id,
      chapterIndex,
      chapterTitle: title,
      lineIndex: initialLine,
      type: 'chapter_enter',
      source: 'navigation',
      text: title || `Chapter ${chapterIndex + 1}`,
    })
  }, [book.id, chapterIndex, title, hasLines])

  useEffect(() => {
    const container = containerRef.current
    if (!container || !hasLines) return

    const restoreKey = `${book.id}:${chapterIndex}:${jumpSeq}`
    if (lastRestoredKeyRef.current === restoreKey) return
    lastRestoredKeyRef.current = restoreKey

    const savedLineIndex = latestLineIndexRef.current
    if (savedLineIndex !== undefined && savedLineIndex !== Infinity && savedLineIndex > 0) {
      // Suppress intermediate scroll events until instant restore completes
      programmaticScrollUntilRef.current = Date.now() + 400
      let captureTimer: ReturnType<typeof setTimeout> | null = null
      const timer = setTimeout(() => {
        const lineElement = lineRefsMap.current.get(savedLineIndex)
        if (lineElement) {
          lineElement.scrollIntoView({ behavior: 'auto', block: 'start' })
        } else {
          container.scrollTo({ top: 0, behavior: 'auto' })
        }
        captureTimer = setTimeout(() => {
          captureCurrentViewportRange(book.id, chapterIndex)
        }, 80)
      }, 100)
      return () => {
        clearTimeout(timer)
        if (captureTimer) clearTimeout(captureTimer)
      }
    }

    programmaticScrollUntilRef.current = Date.now() + 250
    container.scrollTo({ top: 0, behavior: 'auto' })
    const timer = setTimeout(() => {
      captureCurrentViewportRange(book.id, chapterIndex)
    }, 120)
    return () => clearTimeout(timer)
  }, [book.id, chapterIndex, jumpSeq, hasLines, captureCurrentViewportRange])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const handleScroll = () => {
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current)
      }

      scrollTimeoutRef.current = setTimeout(() => {
        if (Date.now() < programmaticScrollUntilRef.current) {
          return
        }

        const containerRect = container.getBoundingClientRect()
        const containerTop = containerRect.top + 10

        const { firstVisible, lastVisible } = findVisibleLineRange(
          linesRef.current,
          lineRefsMap.current,
          containerTop,
          containerRect.bottom
        )

        if (firstVisible !== Infinity && firstVisible >= 0) {
          useReadingLogStore.getState().updateReadRange(
            book.id,
            chapterIndex,
            firstVisible,
            Math.max(firstVisible, lastVisible)
          )
          void db.updateCurrentLocation(book.id, {
            chapterIndex,
            lineIndex: firstVisible,
          })
        }
      }, 300)
    }

    container.addEventListener('scroll', handleScroll)
    return () => {
      container.removeEventListener('scroll', handleScroll)
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current)
      }
    }
  }, [book.id, chapterIndex])

  const setLineRef = useCallback((element: HTMLDivElement | null, index: number) => {
    if (element) {
      lineRefsMap.current.set(index, element)
    } else {
      lineRefsMap.current.delete(index)
    }
  }, [])

  const onSelectSentence = useCallback(async (
    index: number,
    options?: { openSheet?: boolean }
  ) => {
    const sentenceText = lines[index] ?? ''
    selectSentence(index, sentenceText, options?.openSheet)
    useReadingLogStore.getState().updateReadRange(book.id, chapterIndex, index, index)

    await db.updateCurrentLocation(book.id, {
      chapterIndex,
      lineIndex: index,
    })
    await updateReadingProgress(book.id)
  }, [book.id, chapterIndex, lines, selectSentence, updateReadingProgress])

  const scrollLineIntoSafeArea = useCallback((
    lineIndex: number,
    bottomObstructionPx: number,
    topInsetPx = 16
  ) => {
    const container = containerRef.current
    const element = lineRefsMap.current.get(lineIndex)
    if (!container || !element) return

    const containerRect = container.getBoundingClientRect()
    const elRect = element.getBoundingClientRect()
    const safeTop = containerRect.top + topInsetPx
    const safeBottom = Math.max(safeTop + 60, containerRect.bottom - bottomObstructionPx - 16)

    if (elRect.top < safeTop || elRect.bottom > safeBottom) {
      const targetOffset = (safeBottom - safeTop) * 0.35
      const delta = elRect.top - (safeTop + targetOffset)
      container.scrollBy({ top: delta, behavior: 'smooth' })
    }
  }, [])

  return {
    title,
    lines,
    selectedLineIndex,
    containerRef,
    setLineRef,
    onSelectSentence,
    scrollLineIntoSafeArea,
  }
}
