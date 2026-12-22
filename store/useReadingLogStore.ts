import { create } from 'zustand'
import { readingLogService } from '@/services/ReadingLogService'
import type { ChapterLineRange, ReadingLogEventInput, ReadingLogScope } from '@/types/readingLog'

const READ_RANGES_STORAGE_KEY = 'readbridge-reading-session-ranges'
export const SESSION_READ_RANGE_MERGE_GAP = 25

export function mergeLineRangeList(
  ranges: ChapterLineRange[],
  mergeGap = SESSION_READ_RANGE_MERGE_GAP
): ChapterLineRange[] {
  const valid = ranges
    .filter(
      item =>
        item &&
        typeof item === 'object' &&
        Number.isInteger(item.startLine) &&
        Number.isInteger(item.endLine) &&
        item.startLine >= 0 &&
        item.endLine >= item.startLine
    )
    .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine)

  if (valid.length === 0) return []

  const merged: ChapterLineRange[] = [{ ...valid[0] }]
  for (let i = 1; i < valid.length; i += 1) {
    const prev = merged[merged.length - 1]
    const curr = valid[i]
    if (curr.startLine <= prev.endLine + mergeGap + 1) {
      prev.endLine = Math.max(prev.endLine, curr.endLine)
    } else {
      merged.push({ ...curr })
    }
  }
  return merged
}

export function parsePersistedReadRanges(raw: unknown): Record<string, ChapterLineRange[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: Record<string, ChapterLineRange[]> = {}

  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key.includes(':')) continue
    const candidates: unknown[] = Array.isArray(value) ? value : [value]
    const validRanges: ChapterLineRange[] = []
    for (const item of candidates) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const record = item as Record<string, unknown>
      const startLine = record.startLine
      const endLine = record.endLine
      if (
        typeof startLine === 'number' &&
        typeof endLine === 'number' &&
        Number.isInteger(startLine) &&
        Number.isInteger(endLine) &&
        startLine >= 0 &&
        endLine >= startLine
      ) {
        validRanges.push({ startLine, endLine })
      }
    }
    const merged = mergeLineRangeList(validRanges)
    if (merged.length > 0) {
      result[key] = merged
    }
  }

  return result
}

export function extractBookReadRanges(
  allRanges: Record<string, ChapterLineRange[]>,
  bookId: string
): Record<number, ChapterLineRange[]> {
  const result: Record<number, ChapterLineRange[]> = {}
  if (!bookId) return result
  const prefix = `${bookId}:`
  for (const [key, ranges] of Object.entries(allRanges)) {
    if (!key.startsWith(prefix)) continue
    const idx = Number(key.slice(prefix.length))
    if (Number.isInteger(idx) && idx >= 0 && ranges.length > 0) {
      result[idx] = ranges
    }
  }
  return result
}

function loadPersistedReadRanges(): Record<string, ChapterLineRange[]> {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return {}
    const raw = window.sessionStorage.getItem(READ_RANGES_STORAGE_KEY)
    if (!raw) return {}
    return parsePersistedReadRanges(JSON.parse(raw))
  } catch {
    return {}
  }
}

function savePersistedReadRanges(ranges: Record<string, ChapterLineRange[]>) {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return
    window.sessionStorage.setItem(READ_RANGES_STORAGE_KEY, JSON.stringify(ranges))
  } catch {
    // Ignore storage quota or privacy-mode failures
  }
}

function rangesEqual(a: ChapterLineRange[] | undefined, b: ChapterLineRange[]): boolean {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].startLine !== b[i].startLine || a[i].endLine !== b[i].endLine) {
      return false
    }
  }
  return true
}

function removeBookRanges(
  current: Record<string, ChapterLineRange[]>,
  bookId: string
): Record<string, ChapterLineRange[]> {
  const next: Record<string, ChapterLineRange[]> = {}
  const prefix = `${bookId}:`
  for (const [key, value] of Object.entries(current)) {
    if (!key.startsWith(prefix)) {
      next[key] = value
    }
  }
  return next
}

interface ReadingLogStoreState {
  revision: number
  activeChapterTitles: Record<string, string>
  sessionReadRanges: Record<string, ChapterLineRange[]>
  setActiveChapterTitle: (bookId: string, chapterIndex: number, title: string) => void
  getChapterTitle: (bookId: string, chapterIndex: number) => string
  updateReadRange: (bookId: string, chapterIndex: number, startLine: number, endLine?: number) => void
  recordEvent: (input: ReadingLogEventInput) => Promise<void>
  clearEvents: (bookId: string, scope: ReadingLogScope) => Promise<number>
  resetBookState: (bookId: string) => void
}

export const useReadingLogStore = create<ReadingLogStoreState>((set, get) => ({
  revision: 0,
  activeChapterTitles: {},
  sessionReadRanges: loadPersistedReadRanges(),

  setActiveChapterTitle: (bookId, chapterIndex, title) => {
    if (!bookId) return
    const key = `${bookId}:${chapterIndex}`
    if (get().activeChapterTitles[key] === title) return
    set(state => ({
      activeChapterTitles: {
        ...state.activeChapterTitles,
        [key]: title,
      },
    }))
  },

  getChapterTitle: (bookId, chapterIndex) => {
    return get().activeChapterTitles[`${bookId}:${chapterIndex}`] ?? ''
  },

  updateReadRange: (bookId, chapterIndex, rawStart, rawEnd) => {
    if (!bookId || !Number.isFinite(rawStart) || rawStart < 0) return
    const start = Math.floor(rawStart)
    const end = Math.max(start, Number.isFinite(rawEnd) ? Math.floor(rawEnd!) : start)
    const key = `${bookId}:${chapterIndex}`
    const current = get().sessionReadRanges[key] ?? []
    const merged = mergeLineRangeList([...current, { startLine: start, endLine: end }])

    if (rangesEqual(current, merged)) {
      return
    }

    const nextRanges: Record<string, ChapterLineRange[]> = {
      ...get().sessionReadRanges,
      [key]: merged,
    }
    savePersistedReadRanges(nextRanges)
    set({ sessionReadRanges: nextRanges })
  },

  recordEvent: async (input) => {
    try {
      const saved = await readingLogService.record(input)
      if (!saved) return
      set(state => ({
        revision: state.revision + 1,
      }))
    } catch (error) {
      console.error('Failed to record reading log event:', error)
    }
  },

  clearEvents: async (bookId, scope) => {
    if (!bookId) return 0
    const deleted = await readingLogService.clear(bookId, scope)
    const nextRanges = removeBookRanges(get().sessionReadRanges, bookId)
    savePersistedReadRanges(nextRanges)
    set(state => ({
      revision: state.revision + 1,
      sessionReadRanges: nextRanges,
    }))
    return deleted
  },

  resetBookState: (bookId) => {
    if (!bookId) return
    readingLogService.resetMemoryGuards(bookId)
    const nextRanges = removeBookRanges(get().sessionReadRanges, bookId)
    savePersistedReadRanges(nextRanges)
    set(state => {
      const nextTitles: Record<string, string> = {}
      const prefix = `${bookId}:`
      for (const [key, value] of Object.entries(state.activeChapterTitles)) {
        if (!key.startsWith(prefix)) {
          nextTitles[key] = value
        }
      }
      return {
        revision: state.revision + 1,
        activeChapterTitles: nextTitles,
        sessionReadRanges: nextRanges,
      }
    })
  },
}))
