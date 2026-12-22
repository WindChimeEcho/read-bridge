import dayjs from 'dayjs'
import type { Locale } from '@/i18n'
import { cleanLookupToken, stripReasoningTags } from '@/services/ReadingLogService'
import { paragraphsToLines } from '@/services/SentenceService'
import type { Book } from '@/types/book'
import {
  ALL_READING_LOG_ACTION_TYPES,
  type ChapterLineRange,
  type ChatAnchorScope,
  type ChatTurnStatus,
  type ReadingLogActionType,
  type ReadingLogContextMode,
  type ReadingLogEvent,
  type ReadingLogScope,
} from '@/types/readingLog'

export const SHORT_CHAPTER_VISIT_MS = 5_000
export const MEANINGFUL_CHAPTER_DWELL_MS = 25_000
export const SHORT_CHAPTER_MAX_NON_EMPTY_LINES = 35
const MAX_TAIL_IDLE_CAP_MS = 5 * 60_000
const MAX_SUB_TERM_LABEL_CHARS = 36

export interface ReadingLogExportInput {
  book: Pick<Book, 'id' | 'title' | 'author' | 'chapterList' | 'metadata'>
  events: ReadingLogEvent[]
  scope: ReadingLogScope
  contextMode?: ReadingLogContextMode
  includedTypes?: ReadingLogActionType[]
  chapterFilter?: number | 'all'
  sentenceChapters?: Record<number, string[]>
  readRangesByChapter?: Record<number, ChapterLineRange[]>
  currentLocation?: { chapterIndex: number; lineIndex: number } | null
  locale?: Locale
  exportedAt?: number
}

export interface FoldedLineAction {
  type: ReadingLogActionType
  count: number
  terms?: string[]
  hasFullLine?: boolean
}

export interface HighFrictionLineItem {
  chapterIndex: number
  chapterTitle: string
  lineIndex: number
  sentence: string
  actions: ReadingLogActionType[]
  foldedActions: FoldedLineAction[]
  frictionScore: number
}

export interface ReadingLogStats {
  totalActions: number
  wordLookups: number
  uniqueWords: number
  quickExplains: number
  quickTranslates: number
  subSentenceTranslates: number
  fullSentenceTranslates: number
  subSentenceExplains: number
  fullSentenceExplains: number
  sentenceAnalyses: number
  chatQuestions: number
  chatSessions: number
  bookmarks: number
  repeatedTerms: Array<{ term: string; count: number }>
  highFrictionLines: HighFrictionLineItem[]
}

export interface ReadingLogExportResult {
  markdown: string
  stats: ReadingLogStats
  filteredEventCount: number
  charCount: number
}

interface ChapterVisit {
  sessionId: string
  chapterIndex: number
  chapterTitle: string
  startTime: number
  dwellMs: number | null
  hasUnknownDwell: boolean
  events: ReadingLogEvent[]
  hasRawActions: boolean
}

function normalizeInlineText(text: string): string {
  return text.replace(/\r?\n+/g, ' / ').replace(/\s+/g, ' ').trim()
}

function normalizeQuestionForDedup(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

function formatCodeSpan(text: string): string {
  const clean = normalizeInlineText(text)
  const matches = clean.match(/`+/g)
  const maxRun = matches ? Math.max(...matches.map(item => item.length)) : 0
  const fence = '`'.repeat(maxRun + 1)
  if (maxRun === 0) return `${fence}${clean}${fence}`
  const pad = clean.startsWith('`') || clean.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${clean}${pad}${fence}`
}

function isShortLookupTerm(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || /[\r\n]/.test(trimmed)) return false
  if (trimmed.length > 40) return false
  const words = trimmed.split(/\s+/).filter(Boolean)
  return words.length <= 4
}

export function getEffectiveAnchorScope(event: ReadingLogEvent): ChatAnchorScope {
  if (event.anchorScope) return event.anchorScope
  if (event.quotedText?.trim()) return 'quoted'
  if (event.lineIndex !== null && event.lineIndex >= 0) return 'sentence'
  return 'chapter'
}

export function getEffectiveLineIndex(event: ReadingLogEvent): number | null {
  if (event.type === 'chat_question' && getEffectiveAnchorScope(event) === 'chapter') {
    return null
  }
  if (event.lineIndex !== null && event.lineIndex >= 0) {
    return event.lineIndex
  }
  return null
}

function getChatAnchorKey(event: ReadingLogEvent): string {
  const scope = getEffectiveAnchorScope(event)
  const lineIndex = getEffectiveLineIndex(event)
  if (scope === 'chapter') return 'chapter'
  if (scope === 'quoted') {
    const quote = (event.quotedText ?? event.contextSentence ?? '').trim().toLowerCase()
    return `quoted:${lineIndex ?? 'none'}:${quote}`
  }
  return `sentence:${lineIndex ?? 'none'}`
}

function getEventTags(event: ReadingLogEvent): string[] {
  if (Array.isArray(event.tags) && event.tags.length > 0) {
    return event.tags.map(tag => tag.trim()).filter(Boolean)
  }
  if (event.detail) {
    return event.detail.split(',').map(item => item.trim()).filter(Boolean)
  }
  return []
}

export function deduplicateFailedChatRetries(events: ReadingLogEvent[]): ReadingLogEvent[] {
  const sorted = [...events].sort((a, b) => a.timestamp - b.timestamp)
  const seenLaterChatKeys = new Set<string>()
  const keptReversed: ReadingLogEvent[] = []

  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const current = sorted[i]
    if (current.type === 'chat_question') {
      const chatKey = `${current.sessionId}\0${current.chapterIndex}\0${getChatAnchorKey(current)}\0${normalizeQuestionForDedup(current.text)}`
      const isEmptyFailedChat =
        current.status !== undefined &&
        current.status !== 'complete' &&
        stripReasoningTags(current.answer ?? '').trim().length === 0

      if (isEmptyFailedChat && seenLaterChatKeys.has(chatKey)) {
        continue
      }
      seenLaterChatKeys.add(chatKey)
    }

    keptReversed.push(current)
  }

  return keptReversed.reverse()
}

function stripEdgeQuotesAndPunct(text: string): string {
  return text
    .trim()
    .replace(
      /^[\s"'“”‘’`.,!?;:()[\]。？！，；：、《》「」『』（）【】]+|[\s"'“”‘’`.,!?;:()[\]。？！，；：、《》「」『』（）【】]+$/g,
      ''
    )
    .toLowerCase()
}

function formatSubTermLabel(rawText: string): string {
  const clean = normalizeInlineText(rawText)
  if (!clean) return ''
  const unwrapped = clean.replace(/^"+|"+$/g, '').trim() || clean
  const chars = Array.from(unwrapped)
  if (chars.length <= MAX_SUB_TERM_LABEL_CHARS) return unwrapped
  return `${chars.slice(0, MAX_SUB_TERM_LABEL_CHARS - 1).join('').trimEnd()}…`
}

function appendUniqueTerm(terms: string[], candidate: string): void {
  if (!candidate) return
  const lower = candidate.toLowerCase()
  if (!terms.some(existing => existing.toLowerCase() === lower)) {
    terms.push(candidate)
  }
}

export function isSubSentenceEvent(
  event: ReadingLogEvent,
  resolvedLineText?: string
): boolean {
  if (event.type === 'word_lookup') return true
  if (event.type !== 'quick_translate' && event.type !== 'quick_explain') return false

  const tags = getEventTags(event)
  if (tags.includes('line')) return false

  const cleanTarget = normalizeInlineText(event.text)
  const rawHost = event.contextSentence || resolvedLineText || ''
  const cleanHost = normalizeInlineText(rawHost)

  if (!cleanTarget) return false
  if (!cleanHost) {
    return tags.includes('excerpt') || isShortLookupTerm(cleanTarget)
  }

  const normTarget = stripEdgeQuotesAndPunct(cleanTarget)
  const normHost = stripEdgeQuotesAndPunct(cleanHost)
  if (!normTarget || normTarget === normHost) return false

  return cleanTarget.length < cleanHost.length * 0.9
}

export function formatChatAnswerForMarkdown(
  rawAnswer: string | undefined,
  status: ChatTurnStatus | undefined,
  locale: Locale
): { meta: string; body: string } {
  const stripped = stripReasoningTags(rawAnswer ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  const meta =
    status === 'aborted'
      ? (locale === 'en' ? ' (aborted by user)' : '（已手动中断）')
      : status === 'error'
        ? (locale === 'en' ? ' (interrupted by error)' : '（生成异常中断）')
        : ''

  if (!stripped) {
    return {
      meta,
      body: locale === 'en' ? '_(no output)_' : '_（无输出）_',
    }
  }

  const quotedLines = stripped
    .split('\n')
    .map(line => line.trimEnd())
    .map(line => (line.length > 0 ? `    > ${line}` : '    >'))
  const body = `\n${quotedLines.join('\n')}`

  return { meta, body }
}

function resolveChapterTitle(
  book: ReadingLogExportInput['book'],
  chapterIndex: number,
  fallback?: string
): string {
  return (
    book.chapterList[chapterIndex]?.title?.trim() ||
    fallback?.trim() ||
    ''
  )
}

function formatChapterLabel(
  chapterIndex: number,
  chapterTitle: string,
  locale: Locale
): string {
  const num = chapterIndex + 1
  if (locale === 'en') {
    return chapterTitle ? `Ch.${num} ${chapterTitle}` : `Ch.${num}`
  }
  return chapterTitle ? `第 ${num} 章：${chapterTitle}` : `第 ${num} 章`
}

function formatLineLabel(lineIndex: number | null, locale: Locale): string {
  if (lineIndex === null || lineIndex < 0) return ''
  const num = lineIndex + 1
  return locale === 'en' ? `L${num}` : `第 ${num} 句`
}

function formatActionLabel(type: ReadingLogActionType, locale: Locale): string {
  if (locale === 'en') {
    switch (type) {
      case 'word_lookup':
        return 'Word Lookup'
      case 'quick_explain':
        return 'Simple Explain'
      case 'quick_translate':
        return 'Direct Translate'
      case 'sentence_analysis':
        return 'Sentence Analysis'
      case 'chat_question':
        return 'Question'
      case 'bookmark_add':
        return 'Bookmark'
    }
  }
  switch (type) {
    case 'word_lookup':
      return '查词'
    case 'quick_explain':
      return '英语解释'
    case 'quick_translate':
      return '直接翻译'
    case 'sentence_analysis':
      return '句子解析'
    case 'chat_question':
      return '提问'
    case 'bookmark_add':
      return '收藏书签'
  }
}

function formatActionWithTargets(
  type: ReadingLogActionType,
  locale: Locale,
  terms?: string[],
  hasFullLine?: boolean,
  count?: number
): string {
  const base = formatActionLabel(type, locale)
  if (type === 'chat_question' && count && count > 1) {
    return locale === 'en' ? `${base}(${count} turns)` : `${base}(${count}轮)`
  }
  if (type === 'word_lookup' || type === 'quick_translate' || type === 'quick_explain') {
    const quotedTerms = (terms ?? []).map(term => `"${term}"`)
    const fullLabel = locale === 'en' ? 'full' : '整句'
    if (hasFullLine && quotedTerms.length > 0) {
      return `${base}(${fullLabel} + ${quotedTerms.join(', ')})`
    }
    if (hasFullLine) {
      return `${base}(${fullLabel})`
    }
    if (quotedTerms.length > 0) {
      return `${base}: ${quotedTerms.join(', ')}`
    }
  }
  return base
}

function formatFoldedActionLabel(item: FoldedLineAction, locale: Locale): string {
  return formatActionWithTargets(item.type, locale, item.terms, item.hasFullLine, item.count)
}

function formatTagLabels(parts: string[], locale: Locale): string {
  const uniqueParts = Array.from(new Set(parts.map(item => item.trim()).filter(Boolean)))
  const labels = uniqueParts.map(part => {
    switch (part) {
      case 'line':
        return locale === 'en' ? 'full line' : '整句'
      case 'excerpt':
        return locale === 'en' ? 'selection' : '划选片段'
      case 'edited':
        return locale === 'en' ? 'edited' : '手动编辑'
      case 'base_context':
        return locale === 'en' ? 'with surrounding text' : '附周围文本'
      case 'current_chapter':
        return locale === 'en' ? 'with current chapter' : '附当前章节'
      default:
        return part
    }
  })
  if (labels.length === 0) return ''
  return locale === 'en' ? ` (${labels.join(', ')})` : `（${labels.join('、')}）`
}

function formatDetailTag(detail: string | undefined, locale: Locale): string {
  if (!detail) return ''
  return formatTagLabels(detail.split(','), locale)
}

function formatDuration(startMs: number, endMs: number, locale: Locale): string {
  const diffMin = Math.max(0, Math.round((endMs - startMs) / 60_000))
  if (diffMin < 1) {
    return locale === 'en' ? '<1 min' : '不足 1 分钟'
  }
  if (diffMin < 60) {
    return locale === 'en' ? `${diffMin} min` : `${diffMin} 分钟`
  }
  const hours = Math.floor(diffMin / 60)
  const mins = diffMin % 60
  if (locale === 'en') {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  }
  return mins > 0 ? `${hours} 小时 ${mins} 分钟` : `${hours} 小时`
}

function formatDwellDuration(dwellMs: number, locale: Locale): string {
  const secs = Math.max(1, Math.round(dwellMs / 1000))
  if (secs < 60) {
    return locale === 'en' ? `${secs}s` : `${secs} 秒`
  }
  return formatDuration(0, dwellMs, locale)
}

function buildChapterVisits(
  book: ReadingLogExportInput['book'],
  dedupedEvents: ReadingLogEvent[],
  chapterFilter: number | 'all' | undefined,
  allowedActionSet: Set<ReadingLogActionType>,
  scope: ReadingLogScope,
  exportedAt?: number
): ChapterVisit[] {
  // 1. Segment chronologically by (sessionId, chapterIndex)
  const rawVisits: ChapterVisit[] = []
  for (const event of dedupedEvents) {
    const prev = rawVisits[rawVisits.length - 1]
    if (prev && prev.sessionId === event.sessionId && prev.chapterIndex === event.chapterIndex) {
      prev.events.push(event)
      if (event.type !== 'chapter_enter') {
        prev.hasRawActions = true
      }
    } else {
      rawVisits.push({
        sessionId: event.sessionId,
        chapterIndex: event.chapterIndex,
        chapterTitle: resolveChapterTitle(book, event.chapterIndex, event.chapterTitle),
        startTime: event.timestamp,
        dwellMs: null,
        hasUnknownDwell: false,
        events: [event],
        hasRawActions: event.type !== 'chapter_enter',
      })
    }
  }

  // 2. Compute dwell time from next visit transition, intra-visit span, or bounded session export timestamp
  for (let i = 0; i < rawVisits.length; i += 1) {
    const current = rawVisits[i]
    const next = rawVisits[i + 1]
    const lastEventTs = current.events[current.events.length - 1]?.timestamp ?? current.startTime
    const intraVisitMs = Math.max(0, lastEventTs - current.startTime)

    if (next && next.sessionId === current.sessionId) {
      current.dwellMs = Math.max(intraVisitMs, next.startTime - current.startTime)
    } else if (
      i === rawVisits.length - 1 &&
      scope === 'session' &&
      typeof exportedAt === 'number' &&
      exportedAt >= lastEventTs &&
      exportedAt - lastEventTs <= MAX_TAIL_IDLE_CAP_MS
    ) {
      current.dwellMs = Math.max(intraVisitMs, exportedAt - current.startTime)
    } else {
      current.dwellMs = intraVisitMs > 0 ? intraVisitMs : null
    }
    current.hasUnknownDwell = current.dwellMs === null
  }

  // 3. Drop < 5s zero-interaction pass-through visits
  const nonPassThrough = rawVisits.filter(visit => {
    if (visit.hasRawActions) return true
    if (visit.dwellMs !== null && visit.dwellMs < SHORT_CHAPTER_VISIT_MS) {
      return false
    }
    return true
  })

  // 4. Collapse newly adjacent visits to the same chapter within the same reading session
  const collapsedVisits: ChapterVisit[] = []
  for (const visit of nonPassThrough) {
    const prev = collapsedVisits[collapsedVisits.length - 1]
    if (prev && prev.sessionId === visit.sessionId && prev.chapterIndex === visit.chapterIndex) {
      const mergedEvents = visit.events.filter((ev, idx) => !(idx === 0 && ev.type === 'chapter_enter'))
      prev.events.push(...mergedEvents)
      prev.hasRawActions = prev.hasRawActions || visit.hasRawActions
      prev.hasUnknownDwell = prev.hasUnknownDwell || visit.hasUnknownDwell
      if (prev.dwellMs !== null || visit.dwellMs !== null) {
        prev.dwellMs = (prev.dwellMs ?? 0) + (visit.dwellMs ?? 0)
      }
    } else {
      collapsedVisits.push({
        ...visit,
        events: [...visit.events],
      })
    }
  }

  // 5. Apply chapter filter and allowed action type filter
  const isTypeSubset = allowedActionSet.size < ALL_READING_LOG_ACTION_TYPES.length
  const filteredVisits: ChapterVisit[] = []

  for (const visit of collapsedVisits) {
    if (chapterFilter !== undefined && chapterFilter !== 'all' && visit.chapterIndex !== chapterFilter) {
      continue
    }

    const filteredEvents = visit.events.filter(event => {
      if (event.type === 'chapter_enter') return true
      return allowedActionSet.has(event.type)
    })

    const hasSurvivingActions = filteredEvents.some(event => event.type !== 'chapter_enter')
    if (isTypeSubset && !hasSurvivingActions) {
      continue
    }

    if (filteredEvents.length > 0) {
      filteredVisits.push({
        ...visit,
        events: filteredEvents,
      })
    }
  }

  return filteredVisits
}

function computeReadingLogStatsInternal(
  book: ReadingLogExportInput['book'],
  dedupedEvents: ReadingLogEvent[],
  resolveChapterLines: (chapterIndex: number) => string[]
): ReadingLogStats {
  let wordLookups = 0
  let quickExplains = 0
  let quickTranslates = 0
  let subSentenceTranslates = 0
  let fullSentenceTranslates = 0
  let subSentenceExplains = 0
  let fullSentenceExplains = 0
  let sentenceAnalyses = 0
  let chatQuestions = 0
  let bookmarks = 0

  const chatSessionKeySet = new Set<string>()
  const uniqueWordSet = new Set<string>()
  const termCounts = new Map<string, { display: string; count: number }>()
  const lineGroups = new Map<
    string,
    {
      chapterIndex: number
      chapterTitle: string
      lineIndex: number
      sentence: string
      entries: Array<{
        type: ReadingLogActionType
        chatSessionId?: string
        subTerm?: string
        hasFullLine?: boolean
      }>
    }
  >()

  const recordNormalizedTerm = (rawText: string, addToUniqueWords: boolean) => {
    const cleaned = cleanLookupToken(rawText)
    if (!cleaned) return
    const normalized = cleaned.toLowerCase()
    if (addToUniqueWords) {
      uniqueWordSet.add(normalized)
    }
    const existing = termCounts.get(normalized)
    if (existing) {
      existing.count += 1
      if (existing.display !== normalized && cleaned === normalized) {
        existing.display = cleaned
      }
    } else {
      termCounts.set(normalized, { display: cleaned, count: 1 })
    }
  }

  const recordShortTerm = (rawText: string) => {
    if (!isShortLookupTerm(rawText)) return
    recordNormalizedTerm(rawText, false)
  }

  for (const event of dedupedEvents) {
    if (event.type === 'chapter_enter') continue

    const effectiveLineIndex = getEffectiveLineIndex(event)
    const resolvedLineText =
      effectiveLineIndex !== null ? resolveChapterLines(event.chapterIndex)[effectiveLineIndex] : undefined
    const isSubSentence = isSubSentenceEvent(event, resolvedLineText)

    switch (event.type) {
      case 'word_lookup': {
        wordLookups += 1
        recordNormalizedTerm(event.text, true)
        break
      }
      case 'quick_explain': {
        quickExplains += 1
        if (isSubSentence) {
          subSentenceExplains += 1
        } else {
          fullSentenceExplains += 1
        }
        recordShortTerm(event.text)
        break
      }
      case 'quick_translate': {
        quickTranslates += 1
        if (isSubSentence) {
          subSentenceTranslates += 1
        } else {
          fullSentenceTranslates += 1
        }
        recordShortTerm(event.text)
        break
      }
      case 'sentence_analysis':
        sentenceAnalyses += 1
        break
      case 'chat_question': {
        chatQuestions += 1
        const chatKey = event.chatSessionId?.trim()
          ? `${event.sessionId}:${event.chatSessionId.trim()}`
          : `legacy:${event.id}`
        chatSessionKeySet.add(chatKey)
        break
      }
      case 'bookmark_add':
        bookmarks += 1
        break
    }

    if (effectiveLineIndex !== null) {
      const key = `${event.chapterIndex}:${effectiveLineIndex}`
      const hostSentence =
        event.quotedText ||
        event.contextSentence ||
        resolvedLineText ||
        (event.type === 'sentence_analysis' ||
          event.type === 'bookmark_add' ||
          ((event.type === 'quick_explain' || event.type === 'quick_translate') && !isSubSentence)
          ? event.text
          : '')
      const existing = lineGroups.get(key)
      const subTerm = isSubSentence ? formatSubTermLabel(event.text) : undefined
      const hasFullLine =
        (event.type === 'quick_translate' || event.type === 'quick_explain') && !isSubSentence
          ? true
          : undefined
      const entry = {
        type: event.type,
        ...(event.type === 'chat_question' && event.chatSessionId?.trim()
          ? { chatSessionId: event.chatSessionId.trim() }
          : {}),
        ...(subTerm ? { subTerm } : {}),
        ...(hasFullLine ? { hasFullLine } : {}),
      }
      if (existing) {
        existing.entries.push(entry)
        if (!existing.sentence && hostSentence) {
          existing.sentence = hostSentence
        }
      } else {
        lineGroups.set(key, {
          chapterIndex: event.chapterIndex,
          chapterTitle: resolveChapterTitle(book, event.chapterIndex, event.chapterTitle),
          lineIndex: effectiveLineIndex,
          sentence: hostSentence,
          entries: [entry],
        })
      }
    }
  }

  const repeatedTerms = Array.from(termCounts.values())
    .filter(item => item.count >= 2)
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
    .map(item => ({ term: item.display, count: item.count }))

  const highFrictionLines: HighFrictionLineItem[] = Array.from(lineGroups.values())
    .map(group => {
      const foldedActions: FoldedLineAction[] = []
      const seenChatSessions = new Set<string>()
      let frictionScore = 0
      let prevChatSessionId: string | undefined

      for (const entry of group.entries) {
        if (entry.type === 'chat_question' && entry.chatSessionId) {
          const last = foldedActions[foldedActions.length - 1]
          if (last && last.type === 'chat_question' && prevChatSessionId === entry.chatSessionId) {
            last.count += 1
          } else {
            foldedActions.push({ type: 'chat_question', count: 1 })
          }
          if (!seenChatSessions.has(entry.chatSessionId)) {
            seenChatSessions.add(entry.chatSessionId)
            frictionScore += 1
          }
          prevChatSessionId = entry.chatSessionId
        } else if (
          entry.type === 'word_lookup' ||
          entry.type === 'quick_translate' ||
          entry.type === 'quick_explain'
        ) {
          const last = foldedActions[foldedActions.length - 1]
          if (last && last.type === entry.type) {
            last.count += 1
            if (entry.subTerm) {
              if (!last.terms) last.terms = []
              appendUniqueTerm(last.terms, entry.subTerm)
            }
            if (entry.hasFullLine) {
              last.hasFullLine = true
            }
          } else {
            foldedActions.push({
              type: entry.type,
              count: 1,
              ...(entry.subTerm ? { terms: [entry.subTerm] } : {}),
              ...(entry.hasFullLine ? { hasFullLine: true } : {}),
            })
          }
          frictionScore += 1
          prevChatSessionId = undefined
        } else {
          foldedActions.push({ type: entry.type, count: 1 })
          frictionScore += 1
          prevChatSessionId = undefined
        }
      }

      return {
        chapterIndex: group.chapterIndex,
        chapterTitle: group.chapterTitle,
        lineIndex: group.lineIndex,
        sentence: group.sentence,
        actions: group.entries.map(item => item.type),
        foldedActions,
        frictionScore,
      }
    })
    .filter(group => group.frictionScore >= 2)
    .sort(
      (a, b) =>
        b.frictionScore - a.frictionScore ||
        a.chapterIndex - b.chapterIndex ||
        a.lineIndex - b.lineIndex
    )
    .slice(0, 15)

  return {
    totalActions: wordLookups + quickExplains + quickTranslates + sentenceAnalyses + chatQuestions + bookmarks,
    wordLookups,
    uniqueWords: uniqueWordSet.size,
    quickExplains,
    quickTranslates,
    subSentenceTranslates,
    fullSentenceTranslates,
    subSentenceExplains,
    fullSentenceExplains,
    sentenceAnalyses,
    chatQuestions,
    chatSessions: chatSessionKeySet.size,
    bookmarks,
    repeatedTerms,
    highFrictionLines,
  }
}

export function computeReadingLogStats(
  book: ReadingLogExportInput['book'],
  events: ReadingLogEvent[],
  sentenceChapters?: Record<number, string[]>
): ReadingLogStats {
  return computeReadingLogStatsInternal(
    book,
    deduplicateFailedChatRetries(events),
    getChapterLinesResolver(book, sentenceChapters)
  )
}

function getChapterLinesResolver(
  book: ReadingLogExportInput['book'],
  sentenceChapters?: Record<number, string[]>
): (chapterIndex: number) => string[] {
  const cache = new Map<number, string[]>()
  return (chapterIndex: number) => {
    const cached = cache.get(chapterIndex)
    if (cached) return cached

    const precomputed = sentenceChapters?.[chapterIndex]
    if (Array.isArray(precomputed) && precomputed.length > 0) {
      cache.set(chapterIndex, precomputed)
      return precomputed
    }

    const chapter = book.chapterList[chapterIndex]
    if (!chapter || !Array.isArray(chapter.paragraphs) || chapter.paragraphs.length === 0) {
      cache.set(chapterIndex, [])
      return []
    }

    const computed = paragraphsToLines(chapter.paragraphs, book.metadata?.language)
    cache.set(chapterIndex, computed)
    return computed
  }
}

function collectNonEmptyNeighbors(
  chapterLines: string[],
  lineIndex: number,
  windowSize = 2
): { before: string[]; after: string[] } {
  const before: string[] = []
  for (let i = lineIndex - 1; i >= 0 && before.length < windowSize; i -= 1) {
    const text = chapterLines[i]?.trim()
    if (text) before.unshift(normalizeInlineText(text))
  }

  const after: string[] = []
  for (let i = lineIndex + 1; i < chapterLines.length && after.length < windowSize; i += 1) {
    const text = chapterLines[i]?.trim()
    if (text) after.push(normalizeInlineText(text))
  }

  return { before, after }
}

function findNonEmptyNeighborWindow(
  chapterLines: string[],
  lineIndex: number,
  windowSize = 2
): ChapterLineRange {
  const maxIdx = Math.max(0, chapterLines.length - 1)
  const clamped = Math.max(0, Math.min(lineIndex, maxIdx))
  let startLine = clamped
  let foundBefore = 0
  for (let i = clamped - 1; i >= 0 && foundBefore < windowSize; i -= 1) {
    if (chapterLines[i]?.trim()) {
      startLine = i
      foundBefore += 1
    }
  }

  let endLine = clamped
  let foundAfter = 0
  for (let i = clamped + 1; i < chapterLines.length && foundAfter < windowSize; i += 1) {
    if (chapterLines[i]?.trim()) {
      endLine = i
      foundAfter += 1
    }
  }

  return { startLine, endLine }
}

function hasNonEmptyLineBetween(
  chapterLines: string[],
  endLine: number,
  nextStartLine: number
): boolean {
  for (let i = endLine + 1; i < nextStartLine; i += 1) {
    if (chapterLines[i]?.trim()) return true
  }
  return false
}

function mergeAdjacentNonEmptyWindows(
  intervals: ChapterLineRange[],
  chapterLines: string[]
): ChapterLineRange[] {
  const maxLineIndex = chapterLines.length - 1
  if (intervals.length === 0 || maxLineIndex < 0) return []

  const sorted = intervals
    .map(item => {
      const start = Math.max(0, Math.min(item.startLine, maxLineIndex))
      const end = Math.max(0, Math.min(item.endLine, maxLineIndex))
      return {
        startLine: Math.min(start, end),
        endLine: Math.max(start, end),
      }
    })
    .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine)

  const merged: ChapterLineRange[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1]
    const curr = sorted[i]
    if (curr.startLine <= prev.endLine + 1 || !hasNonEmptyLineBetween(chapterLines, prev.endLine, curr.startLine)) {
      prev.endLine = Math.max(prev.endLine, curr.endLine)
    } else {
      merged.push({ ...curr })
    }
  }
  return merged
}

function formatChatAnchorHeader(event: ReadingLogEvent, locale: Locale): string {
  const scope = getEffectiveAnchorScope(event)
  const lineIndex = getEffectiveLineIndex(event)

  if (scope === 'chapter') {
    if (
      typeof event.viewportLineHint === 'number' &&
      Number.isInteger(event.viewportLineHint) &&
      event.viewportLineHint >= 0
    ) {
      return locale === 'en'
        ? `Chapter Chat · near L${event.viewportLineHint + 1}`
        : `整章对话 · 视口约第 ${event.viewportLineHint + 1} 句`
    }
    return locale === 'en' ? 'Chapter Chat' : '整章对话'
  }

  if (scope === 'quoted') {
    if (lineIndex !== null) {
      return formatLineLabel(lineIndex, locale)
    }
    return locale === 'en' ? 'Quoted Chat' : '引用对话'
  }

  return formatLineLabel(lineIndex, locale)
}

interface LinePassageAction {
  type: ReadingLogActionType
  terms: string[]
  hasFullLine: boolean
}

function isQuickRevisitInteractiveChapter(
  totalDwell: number | null,
  hasUnknownDwell: boolean,
  actionCount: number
): boolean {
  return (
    actionCount > 0 &&
    !hasUnknownDwell &&
    totalDwell !== null &&
    totalDwell < MEANINGFUL_CHAPTER_DWELL_MS &&
    actionCount < 3
  )
}

function formatLineRangeSpan(minLine: number, maxLine: number, locale: Locale): string {
  if (minLine === maxLine) return formatLineLabel(minLine, locale)
  return locale === 'en' ? `L${minLine + 1}–L${maxLine + 1}` : `第 ${minLine + 1}–${maxLine + 1} 句`
}

function mergeTrackedReadRanges(
  trackedList: ChapterLineRange[] | undefined,
  chapterLen: number,
  currentMin: number | null,
  currentMax: number | null
): { minLine: number | null; maxLine: number | null } {
  let minLine = currentMin
  let maxLine = currentMax
  if (!trackedList || trackedList.length === 0) return { minLine, maxLine }
  const maxValidLine = chapterLen > 0 ? chapterLen - 1 : Infinity
  for (const item of trackedList) {
    const clampedStart = Math.max(0, Math.min(item.startLine, maxValidLine))
    const clampedEnd = Math.max(clampedStart, Math.min(item.endLine, maxValidLine))
    minLine = minLine === null ? clampedStart : Math.min(minLine, clampedStart)
    maxLine = maxLine === null ? clampedEnd : Math.max(maxLine, clampedEnd)
  }
  return { minLine, maxLine }
}

function formatGranularitySuffix(subCount: number, fullCount: number, locale: Locale): string {
  if (subCount > 0 && fullCount === 0) {
    return locale === 'en' ? ' (words/phrases)' : '（词/短语）'
  }
  if (fullCount > 0 && subCount === 0) {
    return locale === 'en' ? ' (full lines)' : '（整句）'
  }
  if (subCount > 0 && fullCount > 0) {
    return locale === 'en'
      ? ` (${subCount} ${subCount === 1 ? 'word/phrase' : 'words/phrases'}, ${fullCount} ${fullCount === 1 ? 'full line' : 'full lines'})`
      : `（词/短语 ${subCount} 次、整句 ${fullCount} 次）`
  }
  return ''
}

function appendWindowedPassageLines(
  passageSectionLines: string[],
  chapterIndex: number,
  chapterLines: string[],
  starredSet: Set<number>,
  actionsByLine: Map<string, LinePassageAction[]>,
  locale: Locale
): void {
  const rawWindows = Array.from(starredSet)
    .sort((a, b) => a - b)
    .map(lineIdx => findNonEmptyNeighborWindow(chapterLines, lineIdx, 2))
  const mergedWindows = mergeAdjacentNonEmptyWindows(rawWindows, chapterLines)

  mergedWindows.forEach((windowRange, windowIdx) => {
    if (windowIdx > 0) {
      const prevEnd = mergedWindows[windowIdx - 1].endLine
      if (windowRange.startLine > prevEnd + 1) {
        const omitStart = prevEnd + 2
        const omitEnd = windowRange.startLine
        if (omitStart === omitEnd) {
          passageSectionLines.push(
            locale === 'en'
              ? `... (omitted L${omitStart}) ...`
              : `...（省略第 ${omitStart} 句）...`
          )
        } else {
          passageSectionLines.push(
            locale === 'en'
              ? `... (omitted L${omitStart}–L${omitEnd}) ...`
              : `...（省略第 ${omitStart}–${omitEnd} 句）...`
          )
        }
      }
    }

    for (let lineIdx = windowRange.startLine; lineIdx <= windowRange.endLine; lineIdx += 1) {
      const rawLine = chapterLines[lineIdx]?.trim()
      if (!rawLine) continue
      const lineTag = formatLineLabel(lineIdx, locale)
      const lineActions = actionsByLine.get(`${chapterIndex}:${lineIdx}`)
      if (lineActions && lineActions.length > 0) {
        const marker = lineActions
          .map(a => formatActionWithTargets(a.type, locale, a.terms, a.hasFullLine))
          .join(' / ')
        passageSectionLines.push(`[${lineTag} ★ ${marker}] ${normalizeInlineText(rawLine)}`)
      } else {
        passageSectionLines.push(`[${lineTag}] ${normalizeInlineText(rawLine)}`)
      }
    }
  })
}

export function formatReadingLogMarkdown(input: ReadingLogExportInput): ReadingLogExportResult {
  const locale: Locale = input.locale === 'en' ? 'en' : 'zh'
  const contextMode: ReadingLogContextMode = input.contextMode ?? 'trigger_only'
  const resolveChapterLines = getChapterLinesResolver(input.book, input.sentenceChapters)
  const allowedActionSet = new Set<ReadingLogActionType>(
    input.includedTypes && input.includedTypes.length > 0
      ? input.includedTypes
      : ALL_READING_LOG_ACTION_TYPES
  )

  const dedupedEvents = deduplicateFailedChatRetries(input.events)
  const visits = buildChapterVisits(
    input.book,
    dedupedEvents,
    input.chapterFilter,
    allowedActionSet,
    input.scope,
    input.exportedAt
  )
  const filteredEvents = visits.flatMap(visit => visit.events)

  const stats = computeReadingLogStatsInternal(input.book, filteredEvents, resolveChapterLines)
  const actionEvents = filteredEvents.filter(event => event.type !== 'chapter_enter')

  if (actionEvents.length === 0) {
    const emptyMsg =
      locale === 'en'
        ? `# Reading Log: ${input.book.title}\n\nNo recorded reading interactions in the selected scope.`
        : `# 阅读记录：《${input.book.title}》\n\n当前筛选范围内暂无互动记录。`
    return {
      markdown: emptyMsg,
      stats,
      filteredEventCount: 0,
      charCount: emptyMsg.length,
    }
  }

  const lines: string[] = []
  const author = (input.book.author || input.book.metadata?.author || '').trim()
  const language = (input.book.metadata?.language || '').trim()

  // Title
  lines.push(
    locale === 'en'
      ? `# Reading Log: ${input.book.title}`
      : `# 阅读记录：《${input.book.title}》`
  )
  lines.push('')

  // Metadata
  lines.push(locale === 'en' ? '## Overview' : '## 基础信息')
  const metaParts: string[] = [input.book.title]
  if (author) metaParts.push(locale === 'en' ? `Author: ${author}` : `作者：${author}`)
  if (language) metaParts.push(locale === 'en' ? `Language: ${language}` : `语言：${language}`)
  lines.push(
    locale === 'en'
      ? `- Book: ${metaParts.join(' · ')}`
      : `- 书籍：${metaParts.join(' · ')}`
  )

  const firstTs = filteredEvents[0].timestamp
  const lastEventTs = filteredEvents[filteredEvents.length - 1].timestamp
  const lastTs =
    input.scope === 'session' &&
    typeof input.exportedAt === 'number' &&
    input.exportedAt >= lastEventTs &&
    input.exportedAt - lastEventTs <= MAX_TAIL_IDLE_CAP_MS
      ? input.exportedAt
      : lastEventTs
  const sameDay = dayjs(firstTs).format('YYYY-MM-DD') === dayjs(lastTs).format('YYYY-MM-DD')
  const timeSpan = sameDay
    ? `${dayjs(firstTs).format('YYYY-MM-DD HH:mm')} ~ ${dayjs(lastTs).format('HH:mm')} (${formatDuration(firstTs, lastTs, locale)})`
    : `${dayjs(firstTs).format('YYYY-MM-DD HH:mm')} ~ ${dayjs(lastTs).format('YYYY-MM-DD HH:mm')}`

  const scopeLabel =
    input.scope === 'session'
      ? (locale === 'en' ? 'Current Session' : '本次阅读')
      : (locale === 'en' ? 'All Sessions for Book' : '本书累计')
  const chapterFilterLabel =
    input.chapterFilter !== undefined && input.chapterFilter !== 'all'
      ? ` · ${formatChapterLabel(input.chapterFilter, resolveChapterTitle(input.book, input.chapterFilter), locale)}`
      : ''
  lines.push(
    locale === 'en'
      ? `- Scope: ${scopeLabel}${chapterFilterLabel} | ${timeSpan}`
      : `- 范围：${scopeLabel}${chapterFilterLabel} | ${timeSpan}`
  )

  // Determine interactive chapters, cumulative dwell time, and action counts per chapter
  const interactiveChapterSet = new Set<number>()
  for (const event of actionEvents) {
    interactiveChapterSet.add(event.chapterIndex)
  }

  const uniqueChapterOrder: number[] = []
  const chapterTotalDwellMap = new Map<number, number | null>()
  const chapterHasUnknownDwellSet = new Set<number>()
  const chapterActionCountMap = new Map<number, number>()
  const chapterTitleMap = new Map<number, string>()
  const lastInteractiveVisitIndexByChapter = new Map<number, number>()

  visits.forEach((visit, visitIdx) => {
    const chIdx = visit.chapterIndex
    if (!chapterActionCountMap.has(chIdx)) {
      uniqueChapterOrder.push(chIdx)
      chapterActionCountMap.set(chIdx, 0)
      chapterTotalDwellMap.set(chIdx, null)
      chapterTitleMap.set(chIdx, resolveChapterTitle(input.book, chIdx, visit.chapterTitle))
    }

    const visitActions = visit.events.filter(ev => ev.type !== 'chapter_enter').length
    chapterActionCountMap.set(chIdx, (chapterActionCountMap.get(chIdx) ?? 0) + visitActions)
    if (visitActions > 0) {
      lastInteractiveVisitIndexByChapter.set(chIdx, visitIdx)
    }

    if (visit.dwellMs !== null) {
      const prevDwell = chapterTotalDwellMap.get(chIdx)
      chapterTotalDwellMap.set(chIdx, (prevDwell ?? 0) + visit.dwellMs)
    }
    if (visit.dwellMs === null || visit.hasUnknownDwell) {
      chapterHasUnknownDwellSet.add(chIdx)
    }
  })

  // Reading Path: preserve chronological revisit sequence for session scope or <= 10 visits
  if (visits.length > 0) {
    let pathNodes: string[]
    if (input.scope === 'session' || visits.length <= 10) {
      pathNodes = visits.map((visit, visitIdx) => {
        const chIdx = visit.chapterIndex
        const title = resolveChapterTitle(input.book, chIdx, visit.chapterTitle)
        const chLabel = formatChapterLabel(chIdx, title, locale)
        const visitActions = visit.events.filter(ev => ev.type !== 'chapter_enter')

        if (visitActions.length === 0) {
          if (visit.dwellMs !== null && visit.dwellMs >= 1_000) {
            const dwellStr = formatDwellDuration(visit.dwellMs, locale)
            return locale === 'en'
              ? `${chLabel} (browsed ${dwellStr} · no interactions)`
              : `${chLabel} (浏览 ${dwellStr} · 无互动)`
          }
          return locale === 'en'
            ? `${chLabel} (browsed · no interactions)`
            : `${chLabel} (浏览 · 无互动)`
        }

        let minLine: number | null = null
        let maxLine: number | null = null
        for (const event of visitActions) {
          const effLine = getEffectiveLineIndex(event)
          if (effLine !== null) {
            minLine = minLine === null ? effLine : Math.min(minLine, effLine)
            maxLine = maxLine === null ? effLine : Math.max(maxLine, effLine)
          }
        }

        const totalDwell = chapterTotalDwellMap.get(chIdx) ?? null
        const hasUnknownDwell = chapterHasUnknownDwellSet.has(chIdx)
        const totalActions = chapterActionCountMap.get(chIdx) ?? 0
        const isQuickRevisit = isQuickRevisitInteractiveChapter(totalDwell, hasUnknownDwell, totalActions)
        const isLastInteractiveForChapter = lastInteractiveVisitIndexByChapter.get(chIdx) === visitIdx

        if (input.scope === 'session' && !isQuickRevisit && isLastInteractiveForChapter) {
          const merged = mergeTrackedReadRanges(
            input.readRangesByChapter?.[chIdx],
            resolveChapterLines(chIdx).length,
            minLine,
            maxLine
          )
          minLine = merged.minLine
          maxLine = merged.maxLine
        }

        const parts: string[] = []
        if (visit.dwellMs !== null && visit.dwellMs >= 1_000) {
          parts.push(formatDwellDuration(visit.dwellMs, locale))
        }
        if (minLine !== null && maxLine !== null) {
          parts.push(formatLineRangeSpan(minLine, maxLine, locale))
        }

        return parts.length > 0 ? `${chLabel} (${parts.join(' · ')})` : chLabel
      })
    } else {
      pathNodes = uniqueChapterOrder.map(chIdx => {
        const title = chapterTitleMap.get(chIdx) ?? resolveChapterTitle(input.book, chIdx)
        const chLabel = formatChapterLabel(chIdx, title, locale)
        const totalDwell = chapterTotalDwellMap.get(chIdx) ?? null
        const isInteractive = interactiveChapterSet.has(chIdx)

        if (!isInteractive) {
          if (totalDwell !== null && totalDwell >= 1_000) {
            const dwellStr = formatDwellDuration(totalDwell, locale)
            return locale === 'en'
              ? `${chLabel} (browsed ${dwellStr} · no interactions)`
              : `${chLabel} (浏览 ${dwellStr} · 无互动)`
          }
          return locale === 'en'
            ? `${chLabel} (browsed · no interactions)`
            : `${chLabel} (浏览 · 无互动)`
        }

        let minLine: number | null = null
        let maxLine: number | null = null
        for (const event of actionEvents) {
          if (event.chapterIndex !== chIdx) continue
          const effLine = getEffectiveLineIndex(event)
          if (effLine !== null) {
            minLine = minLine === null ? effLine : Math.min(minLine, effLine)
            maxLine = maxLine === null ? effLine : Math.max(maxLine, effLine)
          }
        }

        const parts: string[] = []
        if (totalDwell !== null && totalDwell >= 1_000) {
          parts.push(formatDwellDuration(totalDwell, locale))
        }
        if (minLine !== null && maxLine !== null) {
          parts.push(formatLineRangeSpan(minLine, maxLine, locale))
        }

        return parts.length > 0 ? `${chLabel} (${parts.join(' · ')})` : chLabel
      })
    }

    lines.push(
      locale === 'en'
        ? `- Reading Path: ${pathNodes.join(' → ')}`
        : `- 阅读轨迹：${pathNodes.join(' → ')}`
    )
  }

  // Latest Position with fallback when right-click interactions progressed beyond line 0
  const findLatestInteractiveLineForChapter = (chapterIndex: number): number | null => {
    let fallbackZeroHint = false
    for (let i = actionEvents.length - 1; i >= 0; i -= 1) {
      const ev = actionEvents[i]
      if (ev.chapterIndex !== chapterIndex) continue
      const effLine = getEffectiveLineIndex(ev)
      if (effLine !== null) {
        return effLine
      }
      if (
        typeof ev.viewportLineHint === 'number' &&
        Number.isInteger(ev.viewportLineHint) &&
        ev.viewportLineHint >= 0
      ) {
        if (ev.viewportLineHint > 0) {
          return ev.viewportLineHint
        }
        fallbackZeroHint = true
      }
    }
    return fallbackZeroHint ? 0 : null
  }

  const lastVisit = visits[visits.length - 1]
  let resolvedLocation: { chapterIndex: number; lineIndex: number | null } | null = null

  if (input.currentLocation) {
    const chapterLatestLine =
      lastVisit !== undefined && input.currentLocation.chapterIndex === lastVisit.chapterIndex
        ? findLatestInteractiveLineForChapter(input.currentLocation.chapterIndex)
        : null
    const shouldFallbackToLastAction =
      input.currentLocation.lineIndex === 0 &&
      chapterLatestLine !== null &&
      chapterLatestLine > 0

    resolvedLocation = {
      chapterIndex: input.currentLocation.chapterIndex,
      lineIndex: shouldFallbackToLastAction ? chapterLatestLine : input.currentLocation.lineIndex,
    }
  } else {
    const lastActionEvent = actionEvents[actionEvents.length - 1]
    if (lastActionEvent) {
      const resolvedLine = findLatestInteractiveLineForChapter(lastActionEvent.chapterIndex)
      if (resolvedLine !== null) {
        resolvedLocation = {
          chapterIndex: lastActionEvent.chapterIndex,
          lineIndex: resolvedLine,
        }
      }
    }
  }

  if (resolvedLocation) {
    const locCh = formatChapterLabel(
      resolvedLocation.chapterIndex,
      resolveChapterTitle(input.book, resolvedLocation.chapterIndex),
      locale
    )
    const locLine = formatLineLabel(resolvedLocation.lineIndex, locale)
    lines.push(
      locale === 'en'
        ? `- Latest Position: ${locCh}${locLine ? ` · ${locLine}` : ''}`
        : `- 当前停留在：${locCh}${locLine ? ` · ${locLine}` : ''}`
    )
  }

  // Activity counts
  const countSegments: string[] = []
  if (stats.wordLookups > 0) {
    countSegments.push(
      locale === 'en'
        ? `${stats.wordLookups} word lookups (${stats.uniqueWords} unique)`
        : `查词 ${stats.wordLookups} 次（去重 ${stats.uniqueWords} 个）`
    )
  }
  if (stats.quickExplains > 0) {
    const suffix = formatGranularitySuffix(stats.subSentenceExplains, stats.fullSentenceExplains, locale)
    countSegments.push(
      locale === 'en'
        ? `${stats.quickExplains} simple explanations${suffix}`
        : `英语解释 ${stats.quickExplains} 次${suffix}`
    )
  }
  if (stats.quickTranslates > 0) {
    const suffix = formatGranularitySuffix(stats.subSentenceTranslates, stats.fullSentenceTranslates, locale)
    countSegments.push(
      locale === 'en'
        ? `${stats.quickTranslates} direct translations${suffix}`
        : `直接翻译 ${stats.quickTranslates} 次${suffix}`
    )
  }
  if (stats.sentenceAnalyses > 0) {
    countSegments.push(
      locale === 'en'
        ? `${stats.sentenceAnalyses} sentence analyses`
        : `句子解析 ${stats.sentenceAnalyses} 次`
    )
  }
  if (stats.chatQuestions > 0) {
    countSegments.push(
      locale === 'en'
        ? `${stats.chatQuestions} Q&A turns (${stats.chatSessions} conversations)`
        : `提问 ${stats.chatQuestions} 轮（${stats.chatSessions} 组对话）`
    )
  }
  if (stats.bookmarks > 0) {
    countSegments.push(
      locale === 'en'
        ? `${stats.bookmarks} bookmarks`
        : `书签 ${stats.bookmarks} 条`
    )
  }
  if (countSegments.length > 0) {
    lines.push(
      locale === 'en'
        ? `- Interactions: ${countSegments.join(' · ')}`
        : `- 互动统计：${countSegments.join(' · ')}`
    )
  }

  // High-friction factual signals (only rendered when present)
  if (stats.repeatedTerms.length > 0 || stats.highFrictionLines.length > 0) {
    lines.push('')
    lines.push(
      locale === 'en'
        ? '## High-Friction Signals (Factual)'
        : '## 高频卡壳点（客观统计）'
    )

    if (stats.repeatedTerms.length > 0) {
      const termList = stats.repeatedTerms
        .map(item => `${formatCodeSpan(item.term)} (×${item.count})`)
        .join(locale === 'en' ? ', ' : '、')
      lines.push(
        locale === 'en'
          ? `- Repeated Lookups: ${termList}`
          : `- 重复查询：${termList}`
      )
    }

    if (stats.highFrictionLines.length > 0) {
      lines.push(
        locale === 'en'
          ? '- Multi-Interaction Sentences:'
          : '- 多次互动句：'
      )
      for (const item of stats.highFrictionLines) {
        const chPrefix = locale === 'en'
          ? `Ch.${item.chapterIndex + 1} L${item.lineIndex + 1}`
          : `第 ${item.chapterIndex + 1} 章 第 ${item.lineIndex + 1} 句`
        const chain = item.foldedActions
          .map(action => formatFoldedActionLabel(action, locale))
          .join(' → ')
        const sentenceSuffix = item.sentence ? `：${normalizeInlineText(item.sentence)}` : ''
        lines.push(
          locale === 'en'
            ? `  - [${chPrefix}] ${item.frictionScore} actions (${chain})${item.sentence ? `: ${normalizeInlineText(item.sentence)}` : ''}`
            : `  - [${chPrefix}] ${item.frictionScore} 次（${chain}）${sentenceSuffix}`
        )
      }
    }
  }

  // Chronological timeline
  lines.push('')
  lines.push(locale === 'en' ? '## Chronological Timeline' : '## 访问时间线')

  const showDateInTimestamp = !sameDay
  const colon = locale === 'en' ? ': ' : '：'
  let lastSessionId: string | null = null

  for (const visit of visits) {
    if (input.scope === 'book' && lastSessionId && lastSessionId !== visit.sessionId) {
      lines.push('')
      lines.push('---')
    }
    lastSessionId = visit.sessionId

    const chapterTitle = resolveChapterTitle(input.book, visit.chapterIndex, visit.chapterTitle)
    const visitHasActions = visit.events.some(ev => ev.type !== 'chapter_enter')
    const visitDwellSuffix =
      visitHasActions && visit.dwellMs !== null && visit.dwellMs >= 1_000
        ? (locale === 'en'
            ? ` (${formatDwellDuration(visit.dwellMs, locale)})`
            : `（停留 ${formatDwellDuration(visit.dwellMs, locale)}）`)
        : ''
    lines.push('')
    lines.push(`### ${formatChapterLabel(visit.chapterIndex, chapterTitle, locale)}${visitDwellSuffix}`)

    let lastPrintedLineKey: string | null = null
    let lastPrintedContext = ''
    let lastSurroundingLineKey: string | null = null

    for (let i = 0; i < visit.events.length; i += 1) {
      const event = visit.events[i]
      const timeStr = dayjs(event.timestamp).format(showDateInTimestamp ? 'MM-DD HH:mm' : 'HH:mm')

      if (event.type === 'chapter_enter') {
        const linePart = formatLineLabel(event.lineIndex, locale)
        const prefix = linePart ? `[${timeStr} · ${linePart}]` : `[${timeStr}]`
        if (!visitHasActions) {
          const dwellHint =
            visit.dwellMs !== null
              ? (locale === 'en'
                  ? ` (browsed ${formatDwellDuration(visit.dwellMs, locale)} · no interactions)`
                  : `（停留 ${formatDwellDuration(visit.dwellMs, locale)} · 无互动）`)
              : (locale === 'en' ? ' (browsed · no interactions)' : '（浏览 · 无互动）')
          lines.push(
            locale === 'en'
              ? `- [${timeStr}] **Entered Chapter**${dwellHint}`
              : `- [${timeStr}] **进入章节**${dwellHint}`
          )
        } else {
          lines.push(
            locale === 'en'
              ? `- ${prefix} **Entered Chapter**`
              : `- ${prefix} **进入章节**`
          )
        }
        continue
      }

      // Multi-turn & single-turn chat_question rendering
      if (event.type === 'chat_question') {
        const group: ReadingLogEvent[] = [event]
        const chatSessionId = event.chatSessionId?.trim()
        if (chatSessionId) {
          while (i + 1 < visit.events.length) {
            const nextEvent = visit.events[i + 1]
            if (
              nextEvent.type === 'chat_question' &&
              nextEvent.chatSessionId?.trim() === chatSessionId
            ) {
              group.push(nextEvent)
              i += 1
            } else {
              break
            }
          }
        }

        const first = group[0]
        const anchorScope = getEffectiveAnchorScope(first)
        const effLine = getEffectiveLineIndex(first)
        const currentLineKey = effLine !== null ? `${first.chapterIndex}:${effLine}` : null
        const allTags = group.flatMap(turn => getEventTags(turn))
        const tagsSuffix = formatTagLabels(allTags, locale)
        const anchorLabel = formatChatAnchorHeader(first, locale)
        const bracketParts = [timeStr, anchorLabel].filter(Boolean).join(' · ')
        const headerBracket = `[${bracketParts}${tagsSuffix}]`

        const rawFocusSentence =
          anchorScope === 'chapter'
            ? ''
            : (first.quotedText || first.contextSentence || '')
        const cleanFocusSentence = rawFocusSentence ? normalizeInlineText(rawFocusSentence) : ''

        const emitFocusIfNeeded = (questionText: string) => {
          if (anchorScope === 'chapter') return
          if (!cleanFocusSentence || cleanFocusSentence === questionText) return
          const sameAsPrevious =
            currentLineKey !== null &&
            currentLineKey === lastPrintedLineKey &&
            cleanFocusSentence === lastPrintedContext
          if (!sameAsPrevious) {
            const ctxLabel =
              anchorScope === 'quoted'
                ? (locale === 'en' ? 'Quoted sentence' : '引用句')
                : (locale === 'en' ? 'Focus sentence' : '关联句')
            lines.push(`  - ${ctxLabel}${colon}${cleanFocusSentence}`)
          }
          lastPrintedLineKey = currentLineKey
          lastPrintedContext = cleanFocusSentence
        }

        const userLabel = locale === 'en' ? 'User' : '用户'
        const aiReplyLabel = locale === 'en' ? 'AI Reply' : 'AI 回复'

        if (group.length >= 2) {
          const title =
            locale === 'en'
              ? `**Q&A (${group.length} turns)**`
              : `**一对一问答（${group.length} 轮）**`
          lines.push(`- ${headerBracket} ${title}`)
          emitFocusIfNeeded('')

          const baseAnchorKey = getChatAnchorKey(first)
          for (const turn of group) {
            const turnQuestion = normalizeInlineText(turn.text)
            const turnAnchorKey = getChatAnchorKey(turn)
            let anchorShiftTag = ''
            if (turnAnchorKey !== baseAnchorKey) {
              const shifted = formatChatAnchorHeader(turn, locale)
              if (shifted) {
                anchorShiftTag = locale === 'en' ? ` (${shifted})` : `（${shifted}）`
              }
            }
            lines.push(`  - **${userLabel}**${anchorShiftTag}${colon}${turnQuestion}`)
            if (turn.answer !== undefined || turn.status !== undefined) {
              const { meta, body } = formatChatAnswerForMarkdown(turn.answer, turn.status, locale)
              const replyColon = body.startsWith('\n') ? (locale === 'en' ? ':' : '：') : colon
              lines.push(`  - **${aiReplyLabel}**${meta}${replyColon}${body}`)
            }
          }
        } else {
          const cleanQuestion = normalizeInlineText(first.text)
          const actionLabel = formatActionLabel('chat_question', locale)
          const hasReplyOrStatus = first.answer !== undefined || first.status !== undefined

          if (hasReplyOrStatus || anchorScope === 'chapter') {
            lines.push(`- ${headerBracket} **${actionLabel}**${colon}${cleanQuestion}`)
          } else {
            const legacyBracket = anchorLabel ? `[${timeStr} · ${anchorLabel}]` : `[${timeStr}]`
            lines.push(`- ${legacyBracket} **${actionLabel}**${tagsSuffix}${colon}${cleanQuestion}`)
          }

          emitFocusIfNeeded(cleanQuestion)

          if (hasReplyOrStatus) {
            const { meta, body } = formatChatAnswerForMarkdown(first.answer, first.status, locale)
            const replyColon = body.startsWith('\n') ? (locale === 'en' ? ':' : '：') : colon
            lines.push(`  - **${aiReplyLabel}**${meta}${replyColon}${body}`)
          }
        }

        if (
          contextMode === 'surrounding' &&
          anchorScope !== 'chapter' &&
          effLine !== null &&
          currentLineKey !== lastSurroundingLineKey
        ) {
          const chapterLines = resolveChapterLines(first.chapterIndex)
          if (chapterLines.length > 0 && effLine < chapterLines.length) {
            const { before, after } = collectNonEmptyNeighbors(chapterLines, effLine, 2)
            if (before.length > 0) {
              lines.push(`  - ${locale === 'en' ? 'Before' : '前文'}${colon}${before.join(' ')}`)
            }
            if (after.length > 0) {
              lines.push(`  - ${locale === 'en' ? 'After' : '后文'}${colon}${after.join(' ')}`)
            }
            lastSurroundingLineKey = currentLineKey
          }
        }
        continue
      }

      // Non-chat action events
      const linePart = formatLineLabel(event.lineIndex, locale)
      const prefix = linePart ? `[${timeStr} · ${linePart}]` : `[${timeStr}]`
      const actionLabel = formatActionLabel(event.type, locale)
      const detailTag = formatDetailTag(event.detail, locale)
      const cleanText = normalizeInlineText(event.text)
      const cleanContext = event.contextSentence ? normalizeInlineText(event.contextSentence) : ''
      const currentLineKey =
        event.lineIndex !== null ? `${event.chapterIndex}:${event.lineIndex}` : null

      const bodyText =
        event.type === 'word_lookup' ? formatCodeSpan(cleanText) : cleanText

      lines.push(`- ${prefix} **${actionLabel}**${detailTag}${colon}${bodyText}`)

      if (cleanContext && cleanContext !== cleanText) {
        const sameAsPrevious =
          currentLineKey !== null &&
          currentLineKey === lastPrintedLineKey &&
          cleanContext === lastPrintedContext

        if (!sameAsPrevious) {
          const ctxLabel = locale === 'en' ? 'Context' : '原句'
          lines.push(`  - ${ctxLabel}${colon}${cleanContext}`)
        }
        lastPrintedLineKey = currentLineKey
        lastPrintedContext = cleanContext
      } else if (
        (event.type === 'sentence_analysis' ||
          event.type === 'bookmark_add' ||
          event.type === 'quick_explain' ||
          event.type === 'quick_translate') &&
        currentLineKey !== null
      ) {
        lastPrintedLineKey = currentLineKey
        lastPrintedContext = cleanText
      }

      if (
        contextMode === 'surrounding' &&
        event.lineIndex !== null &&
        event.lineIndex >= 0 &&
        currentLineKey !== lastSurroundingLineKey
      ) {
        const chapterLines = resolveChapterLines(event.chapterIndex)
        if (chapterLines.length > 0 && event.lineIndex < chapterLines.length) {
          const { before, after } = collectNonEmptyNeighbors(chapterLines, event.lineIndex, 2)
          if (before.length > 0) {
            lines.push(`  - ${locale === 'en' ? 'Before' : '前文'}${colon}${before.join(' ')}`)
          }
          if (after.length > 0) {
            lines.push(`  - ${locale === 'en' ? 'After' : '后文'}${colon}${after.join(' ')}`)
          }
          lastSurroundingLineKey = currentLineKey
        }
      }
    }
  }

  // Optional passage reference aligned by exact line numbers
  if (contextMode === 'read_passage' && uniqueChapterOrder.length > 0) {
    const actionsByLine = new Map<string, LinePassageAction[]>()
    const interactiveLinesByChapter = new Map<number, Set<number>>()

    for (const event of actionEvents) {
      if (event.type === 'chapter_enter') continue
      const effLine = getEffectiveLineIndex(event)
      if (effLine === null) continue
      const key = `${event.chapterIndex}:${effLine}`
      const chapterLines = resolveChapterLines(event.chapterIndex)
      const isSub = isSubSentenceEvent(event, chapterLines[effLine])
      const subTerm = isSub ? formatSubTermLabel(event.text) : ''
      const isFullLine =
        (event.type === 'quick_translate' || event.type === 'quick_explain') && !isSub

      let list = actionsByLine.get(key)
      if (!list) {
        list = []
        actionsByLine.set(key, list)
      }
      let actionEntry = list.find(item => item.type === event.type)
      if (!actionEntry) {
        actionEntry = { type: event.type, terms: [], hasFullLine: false }
        list.push(actionEntry)
      }
      if (subTerm) {
        appendUniqueTerm(actionEntry.terms, subTerm)
      }
      if (isFullLine) {
        actionEntry.hasFullLine = true
      }

      let lineSet = interactiveLinesByChapter.get(event.chapterIndex)
      if (!lineSet) {
        lineSet = new Set<number>()
        interactiveLinesByChapter.set(event.chapterIndex, lineSet)
      }
      lineSet.add(effLine)
    }

    const passageSectionLines: string[] = []
    for (const chapterIndex of uniqueChapterOrder) {
      // Situation A: Zero-interaction browse-only chapter -> silently skip
      if (!interactiveChapterSet.has(chapterIndex)) {
        continue
      }

      const chapterLines = resolveChapterLines(chapterIndex)
      if (chapterLines.length === 0) continue

      const nonEmptyIndices: number[] = []
      for (let lineIdx = 0; lineIdx < chapterLines.length; lineIdx += 1) {
        if (chapterLines[lineIdx]?.trim()) {
          nonEmptyIndices.push(lineIdx)
        }
      }
      if (nonEmptyIndices.length === 0) continue

      const chapterTitle = resolveChapterTitle(input.book, chapterIndex)
      const totalDwell = chapterTotalDwellMap.get(chapterIndex) ?? null
      const hasUnknownDwell = chapterHasUnknownDwellSet.has(chapterIndex)
      const chapterActions = chapterActionCountMap.get(chapterIndex) ?? 0
      const isQuickRevisit = isQuickRevisitInteractiveChapter(
        totalDwell,
        hasUnknownDwell,
        chapterActions
      )

      const starredSet = interactiveLinesByChapter.get(chapterIndex)
      const hasAnchoredLines = Boolean(starredSet && starredSet.size > 0)

      const headerMetaParts: string[] = []
      if (totalDwell !== null && totalDwell >= 1_000) {
        headerMetaParts.push(
          locale === 'en'
            ? formatDwellDuration(totalDwell, locale)
            : `停留 ${formatDwellDuration(totalDwell, locale)}`
        )
      }
      headerMetaParts.push(
        locale === 'en'
          ? `${chapterActions} ${chapterActions === 1 ? 'interaction' : 'interactions'}`
          : `互动 ${chapterActions} 次`
      )
      if (isQuickRevisit && hasAnchoredLines) {
        headerMetaParts.push(locale === 'en' ? 'context excerpt' : '节选上下文')
      }
      const headerMeta =
        locale === 'en'
          ? ` (${headerMetaParts.join(' · ')})`
          : `（${headerMetaParts.join(' · ')}）`

      passageSectionLines.push('')
      passageSectionLines.push(
        `### ${formatChapterLabel(chapterIndex, chapterTitle, locale)}${headerMeta}`
      )

      if (isQuickRevisit) {
        // Situation B: Quick revisit interactive chapter (<25s & <3 actions) -> excerpt ±2 context only
        if (!starredSet || starredSet.size === 0) {
          passageSectionLines.push(
            locale === 'en'
              ? '_Quickly revisited with chapter-level Q&A only; passage omitted._'
              : '_本章仅快速回看并进行整章对话，略去原文_'
          )
          continue
        }
        appendWindowedPassageLines(
          passageSectionLines,
          chapterIndex,
          chapterLines,
          starredSet,
          actionsByLine,
          locale
        )
      } else if (nonEmptyIndices.length <= SHORT_CHAPTER_MAX_NON_EMPTY_LINES) {
        // Situation C (short <= 35 non-empty lines): export all non-empty lines
        for (const lineIdx of nonEmptyIndices) {
          const rawLine = chapterLines[lineIdx]!.trim()
          const lineTag = formatLineLabel(lineIdx, locale)
          const lineActions = actionsByLine.get(`${chapterIndex}:${lineIdx}`)
          if (lineActions && lineActions.length > 0) {
            const marker = lineActions
              .map(a => formatActionWithTargets(a.type, locale, a.terms, a.hasFullLine))
              .join(' / ')
            passageSectionLines.push(`[${lineTag} ★ ${marker}] ${normalizeInlineText(rawLine)}`)
          } else {
            passageSectionLines.push(`[${lineTag}] ${normalizeInlineText(rawLine)}`)
          }
        }
      } else {
        // Situation C (long > 35 non-empty lines): only starred lines ± 2 non-empty context window
        if (!starredSet || starredSet.size === 0) {
          passageSectionLines.push(
            locale === 'en'
              ? '_Chapter-level Q&A only without anchored sentences; passage omitted._'
              : '_本章仅有整章对话，无具体锚定句，略去原文_'
          )
          continue
        }
        appendWindowedPassageLines(
          passageSectionLines,
          chapterIndex,
          chapterLines,
          starredSet,
          actionsByLine,
          locale
        )
      }
    }

    if (passageSectionLines.length > 0) {
      lines.push('')
      lines.push(
        locale === 'en'
          ? (input.scope === 'session' ? '## Read Passage Reference' : '## Relevant Passage Reference')
          : (input.scope === 'session' ? '## 本次阅读原文参考' : '## 相关原文参考')
      )
      lines.push(...passageSectionLines)
    }
  }

  const markdown = lines.join('\n')
  return {
    markdown,
    stats,
    filteredEventCount: actionEvents.length,
    charCount: markdown.length,
  }
}
