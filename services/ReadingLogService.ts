import db from '@/services/DB'
import { createThinkStreamParser } from '@/services/ai/think-parser'
import type {
  ReadingLogEvent,
  ReadingLogEventInput,
  ResolvedChatAnchor,
} from '@/types/readingLog'
import generateUUID from '@/utils/uuid'

const SESSION_STORAGE_KEY = 'readbridge-reading-session-id'
export const DUPLICATE_ACTION_WINDOW_MS = 5000

const LOOKUP_EDGE_PUNCT_RE = /^[^\p{L}\p{N}'-]+|[^\p{L}\p{N}'-]+$/gu

export function cleanLookupToken(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ')
  if (!trimmed) return ''
  const cleaned = trimmed.replace(LOOKUP_EDGE_PUNCT_RE, '')
  return cleaned || trimmed
}

export function stripReasoningTags(text: string): string {
  if (!text) return ''
  const parser = createThinkStreamParser()
  parser.addTextDelta(text)
  return parser.finish().content
}

export function resolveLatestReadingLocation(params: {
  persistedLocation?: { chapterIndex: number; lineIndex: number } | null
  storeLocation?: { chapterIndex: number; lineIndex: number } | null
  selectedLineIndex?: number | null
  activeBookMatches?: boolean
}): { chapterIndex: number; lineIndex: number } | null {
  const persisted = params.persistedLocation
  const fallback = params.storeLocation
  const base = persisted ?? fallback
  if (!base) return null

  const hasSelectedLine =
    params.activeBookMatches !== false &&
    typeof params.selectedLineIndex === 'number' &&
    Number.isInteger(params.selectedLineIndex) &&
    params.selectedLineIndex >= 0

  if (
    hasSelectedLine &&
    fallback &&
    base.chapterIndex === fallback.chapterIndex &&
    (!persisted || base.lineIndex === 0)
  ) {
    return {
      chapterIndex: base.chapterIndex,
      lineIndex: params.selectedLineIndex!,
    }
  }

  return base
}

export function resolveChatAnchor(params: {
  chatQuotedSentence: string | null | undefined
  selectedLineIndex: number | null | undefined
  selectedSentenceText?: string | null
  chapterLines?: string[]
  viewportLineHint?: number | null
}): ResolvedChatAnchor {
  const chapterLines = params.chapterLines ?? []
  const trimmedQuote = params.chatQuotedSentence?.trim() ?? ''

  if (trimmedQuote) {
    let matchedIndex = chapterLines.findIndex(line => line === params.chatQuotedSentence)
    if (matchedIndex === -1) {
      matchedIndex = chapterLines.findIndex(line => line.trim() === trimmedQuote)
    }
    return {
      anchorScope: 'quoted',
      lineIndex: matchedIndex >= 0 ? matchedIndex : null,
      quotedText: trimmedQuote,
      contextSentence: trimmedQuote,
    }
  }

  if (
    typeof params.selectedLineIndex === 'number' &&
    Number.isInteger(params.selectedLineIndex) &&
    params.selectedLineIndex >= 0
  ) {
    const sentenceText =
      params.selectedSentenceText?.trim() ||
      chapterLines[params.selectedLineIndex]?.trim() ||
      undefined
    return {
      anchorScope: 'sentence',
      lineIndex: params.selectedLineIndex,
      ...(sentenceText ? { contextSentence: sentenceText } : {}),
    }
  }

  const validHint =
    typeof params.viewportLineHint === 'number' &&
    Number.isInteger(params.viewportLineHint) &&
    params.viewportLineHint >= 0
      ? params.viewportLineHint
      : undefined

  return {
    anchorScope: 'chapter',
    lineIndex: null,
    ...(validHint !== undefined ? { viewportLineHint: validHint } : {}),
  }
}

let cachedSessionId: string | null = null

export interface ReadingLogPersistence {
  addReadingEvent: (event: ReadingLogEvent) => Promise<void>
  getReadingEvents: (
    bookId: string,
    options?: { sessionId?: string; chapterIndex?: number }
  ) => Promise<ReadingLogEvent[]>
  countReadingActions: (bookId: string, sessionId?: string) => Promise<number>
  clearReadingEvents: (bookId: string, sessionId?: string) => Promise<number>
}

export function getReadingSessionId(): string {
  if (cachedSessionId) return cachedSessionId

  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const existing = window.sessionStorage.getItem(SESSION_STORAGE_KEY)
      if (existing && existing.trim()) {
        cachedSessionId = existing.trim()
        return cachedSessionId
      }
      const created = generateUUID()
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, created)
      cachedSessionId = created
      return cachedSessionId
    }
  } catch {
    // Fallback to in-memory session id if sessionStorage is unavailable
  }

  cachedSessionId = generateUUID()
  return cachedSessionId
}

export function shouldSkipDuplicateAction(
  prev: ReadingLogEvent | null | undefined,
  next: ReadingLogEvent,
  windowMs = DUPLICATE_ACTION_WINDOW_MS
): boolean {
  if (!prev) return false
  if (prev.type === 'chapter_enter' || next.type === 'chapter_enter') return false

  if (prev.type === 'chat_question' && next.type === 'chat_question') {
    // New-format chat turns are recorded at runChat completion/abort/error;
    // rapid double-clicks abort the in-flight request rather than producing two complete turns,
    // and empty failed/aborted retries are deduplicated by ReadingLogExporter.
    if (prev.status !== undefined || next.status !== undefined) {
      return false
    }
    if (prev.chatSessionId !== next.chatSessionId || prev.anchorScope !== next.anchorScope) {
      return false
    }
  }

  return (
    prev.bookId === next.bookId &&
    prev.sessionId === next.sessionId &&
    prev.type === next.type &&
    prev.chapterIndex === next.chapterIndex &&
    prev.lineIndex === next.lineIndex &&
    prev.text === next.text &&
    next.timestamp - prev.timestamp >= 0 &&
    next.timestamp - prev.timestamp < windowMs
  )
}

export function createReadingLogService(
  persistence: ReadingLogPersistence,
  getSessionId: () => string = getReadingSessionId
) {
  const lastActionByBook = new Map<string, ReadingLogEvent>()
  const lastChapterByBook = new Map<string, { sessionId: string; chapterIndex: number }>()

  return {
    getSessionId,

    async record(input: ReadingLogEventInput): Promise<ReadingLogEvent | null> {
      const bookId = input.bookId.trim()
      if (!bookId) return null

      const trimmedText = input.text.trim()
      if (input.type !== 'chapter_enter' && !trimmedText) {
        return null
      }

      const sessionId = getSessionId()
      const timestamp = input.timestamp ?? Date.now()
      const isChapterAnchor = input.anchorScope === 'chapter'
      const normalizedLineIndex = isChapterAnchor ? null : input.lineIndex
      const trimmedContext = isChapterAnchor ? '' : (input.contextSentence?.trim() ?? '')
      const contextSentence =
        trimmedContext && trimmedContext !== trimmedText ? trimmedContext : undefined

      const prevChapter = lastChapterByBook.get(bookId)
      if (input.type === 'chapter_enter') {
        if (prevChapter && prevChapter.sessionId === sessionId && prevChapter.chapterIndex === input.chapterIndex) {
          return null
        }
      }

      const cleanedTags = Array.isArray(input.tags)
        ? input.tags.map(tag => tag.trim()).filter(Boolean)
        : undefined
      const cleanedAnswer =
        input.answer !== undefined ? stripReasoningTags(input.answer).trim() : undefined
      const validViewportHint =
        typeof input.viewportLineHint === 'number' &&
        Number.isInteger(input.viewportLineHint) &&
        input.viewportLineHint >= 0
          ? input.viewportLineHint
          : undefined

      const event: ReadingLogEvent = {
        id: generateUUID(),
        sessionId,
        bookId,
        chapterIndex: input.chapterIndex,
        chapterTitle: input.chapterTitle.trim(),
        lineIndex: normalizedLineIndex,
        type: input.type,
        ...(input.source ? { source: input.source } : {}),
        text: trimmedText,
        ...(contextSentence ? { contextSentence } : {}),
        ...(input.detail?.trim() ? { detail: input.detail.trim() } : {}),
        timestamp,
        ...(input.chatSessionId?.trim() ? { chatSessionId: input.chatSessionId.trim() } : {}),
        ...(input.anchorScope ? { anchorScope: input.anchorScope } : {}),
        ...(!isChapterAnchor && input.quotedText?.trim() ? { quotedText: input.quotedText.trim() } : {}),
        ...(validViewportHint !== undefined ? { viewportLineHint: validViewportHint } : {}),
        ...(cleanedAnswer !== undefined ? { answer: cleanedAnswer } : {}),
        ...(input.modelName?.trim() ? { modelName: input.modelName.trim() } : {}),
        ...(cleanedTags && cleanedTags.length > 0 ? { tags: cleanedTags } : {}),
        ...(input.status ? { status: input.status } : {}),
      }

      const prevAction = lastActionByBook.get(bookId)
      if (event.type !== 'chapter_enter') {
        if (shouldSkipDuplicateAction(prevAction, event)) {
          return null
        }
        lastActionByBook.set(bookId, event)
      } else {
        lastChapterByBook.set(bookId, { sessionId, chapterIndex: input.chapterIndex })
      }

      try {
        await persistence.addReadingEvent(event)
        return event
      } catch (error) {
        // Roll back optimistic memory guard if persistence fails
        if (event.type === 'chapter_enter') {
          if (prevChapter) {
            lastChapterByBook.set(bookId, prevChapter)
          } else {
            lastChapterByBook.delete(bookId)
          }
        } else {
          if (prevAction) {
            lastActionByBook.set(bookId, prevAction)
          } else {
            lastActionByBook.delete(bookId)
          }
        }
        throw error
      }
    },

    async list(
      bookId: string,
      options?: { scope?: 'session' | 'book'; chapterIndex?: number }
    ): Promise<ReadingLogEvent[]> {
      if (!bookId) return []
      const scope = options?.scope ?? 'session'
      return persistence.getReadingEvents(bookId, {
        ...(scope === 'session' ? { sessionId: getSessionId() } : {}),
        ...(options?.chapterIndex !== undefined ? { chapterIndex: options.chapterIndex } : {}),
      })
    },

    async countSessionActions(bookId: string): Promise<number> {
      if (!bookId) return 0
      return persistence.countReadingActions(bookId, getSessionId())
    },

    async clear(bookId: string, scope: 'session' | 'book'): Promise<number> {
      if (!bookId) return 0
      lastActionByBook.delete(bookId)
      lastChapterByBook.delete(bookId)
      return persistence.clearReadingEvents(
        bookId,
        scope === 'session' ? getSessionId() : undefined
      )
    },

    resetMemoryGuards(bookId?: string) {
      if (bookId) {
        lastActionByBook.delete(bookId)
        lastChapterByBook.delete(bookId)
      } else {
        lastActionByBook.clear()
        lastChapterByBook.clear()
      }
    },
  }
}

export const readingLogService = createReadingLogService({
  addReadingEvent: event => db.addReadingEvent(event),
  getReadingEvents: (bookId, options) => db.getReadingEvents(bookId, options),
  countReadingActions: (bookId, sessionId) => db.countReadingActions(bookId, sessionId),
  clearReadingEvents: (bookId, sessionId) => db.clearReadingEvents(bookId, sessionId),
})
