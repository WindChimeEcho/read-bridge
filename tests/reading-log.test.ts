import { describe, expect, it } from 'vitest'
import { findFirstVisibleLine, findVisibleLineRange } from '../hooks/useReadArea'
import {
  computeReadingLogStats,
  deduplicateFailedChatRetries,
  formatChatAnswerForMarkdown,
  formatReadingLogMarkdown,
  isSubSentenceEvent,
} from '../services/ReadingLogExporter'
import {
  cleanLookupToken,
  createReadingLogService,
  resolveChatAnchor,
  resolveLatestReadingLocation,
  stripReasoningTags,
  type ReadingLogPersistence,
} from '../services/ReadingLogService'
import {
  extractBookReadRanges,
  mergeLineRangeList,
  parsePersistedReadRanges,
  useReadingLogStore,
} from '../store/useReadingLogStore'
import type { Book } from '../types/book'
import type { ReadingLogEvent } from '../types/readingLog'

function createMemoryPersistence(): {
  store: ReadingLogEvent[]
  persistence: ReadingLogPersistence
} {
  const store: ReadingLogEvent[] = []
  const persistence: ReadingLogPersistence = {
    async addReadingEvent(event) {
      store.push(event)
    },
    async getReadingEvents(bookId, options) {
      return store
        .filter(item => item.bookId === bookId)
        .filter(item => (!options?.sessionId ? true : item.sessionId === options.sessionId))
        .filter(item =>
          options?.chapterIndex === undefined ? true : item.chapterIndex === options.chapterIndex
        )
        .sort((a, b) => a.timestamp - b.timestamp)
    },
    async countReadingActions(bookId, sessionId) {
      return store.filter(
        item =>
          item.bookId === bookId &&
          (!sessionId || item.sessionId === sessionId) &&
          item.type !== 'chapter_enter'
      ).length
    },
    async clearReadingEvents(bookId, sessionId) {
      const before = store.length
      for (let i = store.length - 1; i >= 0; i -= 1) {
        const item = store[i]
        if (item.bookId === bookId && (!sessionId || item.sessionId === sessionId)) {
          store.splice(i, 1)
        }
      }
      return before - store.length
    },
  }
  return { store, persistence }
}

const sampleBook: Pick<Book, 'id' | 'title' | 'author' | 'chapterList' | 'metadata'> = {
  id: 'book-1',
  title: 'The Old Bridge',
  author: 'J. Doe',
  metadata: {
    title: 'The Old Bridge',
    author: 'J. Doe',
    language: 'en',
  },
  chapterList: [
    { title: 'Chapter One', paragraphs: [] },
    { title: 'Chapter Two', paragraphs: [] },
    { title: 'The Crossing', paragraphs: [] },
  ],
}

describe('ReadingLogService', () => {
  it('deduplicates rapid accidental duplicate actions but keeps later repeat lookups', async () => {
    const { store, persistence } = createMemoryPersistence()
    const service = createReadingLogService(persistence, () => 'session-a')

    const t0 = 1_700_000_000_000
    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 5,
      type: 'word_lookup',
      text: 'reluctant',
      contextSentence: 'He was reluctant to leave.',
      timestamp: t0,
    })

    // Accidental double click 1.5s later -> skipped
    const skipped = await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 5,
      type: 'word_lookup',
      text: 'reluctant',
      contextSentence: 'He was reluctant to leave.',
      timestamp: t0 + 1500,
    })
    expect(skipped).toBeNull()

    // Genuine repeat lookup 60s later -> kept!
    const kept = await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 5,
      type: 'word_lookup',
      text: 'reluctant',
      contextSentence: 'He was reluctant to leave.',
      timestamp: t0 + 60_000,
    })
    expect(kept).not.toBeNull()
    expect(store).toHaveLength(2)
  })

  it('records chapter transitions without repeating consecutive identical chapter_enter', async () => {
    const { store, persistence } = createMemoryPersistence()
    const service = createReadingLogService(persistence, () => 'session-a')

    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 0,
      type: 'chapter_enter',
      text: 'Chapter One',
      timestamp: 1000,
    })
    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 0,
      type: 'chapter_enter',
      text: 'Chapter One',
      timestamp: 2000,
    })
    await service.record({
      bookId: 'book-1',
      chapterIndex: 1,
      chapterTitle: 'Chapter Two',
      lineIndex: 0,
      type: 'chapter_enter',
      text: 'Chapter Two',
      timestamp: 3000,
    })
    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 10,
      type: 'chapter_enter',
      text: 'Chapter One',
      timestamp: 4000,
    })

    expect(store.map(e => e.chapterIndex)).toEqual([0, 1, 0])
  })

  it('isolates session scope vs book scope and clears cleanly', async () => {
    const { persistence } = createMemoryPersistence()
    let currentSession = 'session-1'
    const service = createReadingLogService(persistence, () => currentSession)

    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 1,
      type: 'word_lookup',
      text: 'scarcely',
      contextSentence: 'He could scarcely breathe.',
      timestamp: 1000,
    })

    currentSession = 'session-2'
    await service.record({
      bookId: 'book-1',
      chapterIndex: 1,
      chapterTitle: 'Chapter Two',
      lineIndex: 3,
      type: 'quick_translate',
      text: 'burned a bridge',
      contextSentence: 'He burned a bridge with his boss.',
      timestamp: 2000,
    })

    expect(await service.list('book-1', { scope: 'session' })).toHaveLength(1)
    expect(await service.list('book-1', { scope: 'book' })).toHaveLength(2)
    expect(await service.countSessionActions('book-1')).toBe(1)

    await service.clear('book-1', 'session')
    expect(await service.list('book-1', { scope: 'session' })).toHaveLength(0)
    expect(await service.list('book-1', { scope: 'book' })).toHaveLength(1)

    await service.clear('book-1', 'book')
    expect(await service.list('book-1', { scope: 'book' })).toHaveLength(0)
  })

  it('tracks chapter_enter per session and rolls back memory guards on persistence error', async () => {
    const { store, persistence } = createMemoryPersistence()
    let sessionId = 'session-1'
    let shouldFail = false
    const flakyPersistence: ReadingLogPersistence = {
      ...persistence,
      async addReadingEvent(event) {
        if (shouldFail) throw new Error('IndexedDB write failed')
        await persistence.addReadingEvent(event)
      },
    }

    const service = createReadingLogService(flakyPersistence, () => sessionId)

    // Session 1 enters chapter 0
    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 0,
      type: 'chapter_enter',
      text: 'Chapter One',
      timestamp: 1000,
    })

    // Session 2 enters same chapter 0 -> must NOT be suppressed by session 1 guard
    sessionId = 'session-2'
    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 0,
      type: 'chapter_enter',
      text: 'Chapter One',
      timestamp: 2000,
    })
    expect(store).toHaveLength(2)

    // Failed action write rolls back dedupe guard so retry within 5s succeeds
    shouldFail = true
    await expect(
      service.record({
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'word_lookup',
        text: 'vivid',
        timestamp: 3000,
      })
    ).rejects.toThrow('IndexedDB write failed')

    shouldFail = false
    const retried = await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 2,
      type: 'word_lookup',
      text: 'vivid',
      timestamp: 3500,
    })
    expect(retried).not.toBeNull()
    expect(store).toHaveLength(3)
  })
})

describe('ReadingLogExporter', () => {
  const baseTime = new Date(2026, 11, 16, 14, 30, 0).getTime()

  const events: ReadingLogEvent[] = [
    {
      id: 'e1',
      sessionId: 's1',
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 0,
      type: 'chapter_enter',
      text: 'Chapter One',
      timestamp: baseTime,
    },
    {
      id: 'e2',
      sessionId: 's1',
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 11,
      type: 'sentence_analysis',
      source: 'line_click',
      detail: 'line',
      text: 'He was reluctant to cross the bridge.',
      timestamp: baseTime + 2 * 60_000,
    },
    {
      id: 'e3',
      sessionId: 's1',
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 11,
      type: 'word_lookup',
      source: 'sentence_word',
      text: 'reluctant',
      contextSentence: 'He was reluctant to cross the bridge.',
      timestamp: baseTime + 3 * 60_000,
    },
    {
      id: 'e4',
      sessionId: 's1',
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 11,
      type: 'chat_question',
      source: 'chat',
      detail: 'base_context',
      text: 'Why reluctant instead of unwilling here?',
      contextSentence: 'He was reluctant to cross the bridge.',
      timestamp: baseTime + 4 * 60_000,
    },
    {
      id: 'e5',
      sessionId: 's1',
      bookId: 'book-1',
      chapterIndex: 2,
      chapterTitle: 'The Crossing',
      lineIndex: 4,
      type: 'quick_translate',
      source: 'context_menu',
      text: 'reluctant',
      contextSentence: 'She gave a reluctant nod.',
      timestamp: baseTime + 20 * 60_000,
    },
    {
      id: 'e6',
      sessionId: 's1',
      bookId: 'book-1',
      chapterIndex: 2,
      chapterTitle: 'The Crossing',
      lineIndex: 4,
      type: 'bookmark_add',
      source: 'bookmark',
      text: 'She gave a reluctant nod.',
      timestamp: baseTime + 21 * 60_000,
    },
  ]

  it('computes repeated lookups and multi-interaction high-friction sentences accurately', () => {
    const stats = computeReadingLogStats(sampleBook, events)
    expect(stats.totalActions).toBe(5)
    expect(stats.wordLookups).toBe(1)
    expect(stats.quickTranslates).toBe(1)
    expect(stats.sentenceAnalyses).toBe(1)
    expect(stats.chatQuestions).toBe(1)
    expect(stats.bookmarks).toBe(1)
    expect(stats.repeatedTerms).toEqual([{ term: 'reluctant', count: 2 }])
    expect(stats.highFrictionLines).toHaveLength(2)
    expect(stats.highFrictionLines[0]).toMatchObject({
      chapterIndex: 0,
      lineIndex: 11,
      actions: ['sentence_analysis', 'word_lookup', 'chat_question'],
    })
  })

  it('formats chronological Markdown with overview, factual high-friction signals, and context dedup', () => {
    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events,
      scope: 'session',
      currentLocation: { chapterIndex: 2, lineIndex: 4 },
      locale: 'zh',
    })

    expect(result.filteredEventCount).toBe(5)
    expect(result.markdown).toContain('# 阅读记录：《The Old Bridge》')
    expect(result.markdown).toContain('## 高频卡壳点（客观统计）')
    expect(result.markdown).toContain('`reluctant` (×2)')
    expect(result.markdown).toContain('句子解析 → 查词: "reluctant" → 提问')
    expect(result.markdown).toContain('直接翻译: "reluctant" → 收藏书签')
    expect(result.markdown).toContain('直接翻译 1 次（词/短语）')
    expect(result.markdown).toContain('## 访问时间线')
    expect(result.markdown).toContain('### 第 1 章：Chapter One')
    expect(result.markdown).toContain('### 第 3 章：The Crossing')
    // Context on e3 matches e2 (same line & sentence), so it should NOT be printed redundantly
    expect(result.markdown.match(/He was reluctant to cross the bridge\./g)?.length).toBe(2) // once in high-friction summary, once in timeline e2
  })

  it('filters by chapter and event types cleanly in English locale', () => {
    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events,
      scope: 'book',
      chapterFilter: 2,
      includedTypes: ['quick_translate'],
      locale: 'en',
    })

    expect(result.filteredEventCount).toBe(1)
    expect(result.markdown).toContain('# Reading Log: The Old Bridge')
    expect(result.markdown).toContain('Direct Translate')
    expect(result.markdown).toContain('Context: She gave a reluctant nod.')
    expect(result.markdown).not.toContain('Chapter One')
    expect(result.markdown).not.toContain('Bookmark')
  })

  it('returns clean empty message when no actions match filter', () => {
    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events: [events[0]],
      scope: 'session',
      locale: 'zh',
    })

    expect(result.filteredEventCount).toBe(0)
    expect(result.markdown).toContain('暂无互动记录')
  })

  it('captures whole-line quick_translate sentence in highFrictionLines when contextSentence is absent', () => {
    const wholeLineEvents: ReadingLogEvent[] = [
      {
        id: 'w1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 1,
        chapterTitle: 'Chapter Two',
        lineIndex: 6,
        type: 'quick_translate',
        text: 'The storm broke over the ridge.',
        timestamp: baseTime,
      },
      {
        id: 'w2',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 1,
        chapterTitle: 'Chapter Two',
        lineIndex: 6,
        type: 'chat_question',
        text: 'What does broke mean here?',
        timestamp: baseTime + 30_000,
      },
    ]

    const stats = computeReadingLogStats(sampleBook, wholeLineEvents)
    expect(stats.highFrictionLines).toHaveLength(1)
    expect(stats.highFrictionLines[0].sentence).toBe('The storm broke over the ridge.')
  })

  it('includes ±2 surrounding sentences in surrounding mode without repeating for same line', () => {
    const chapterLines = [
      'Rain drummed against the window.',
      'Nobody spoke for a full minute.',
      '',
      'He was reluctant to cross the bridge.',
      'The planks groaned beneath the wind.',
      'Far below, the river ran black.',
    ]

    const lineEvents: ReadingLogEvent[] = [
      {
        id: 's1',
        sessionId: 'sess-1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 3,
        type: 'sentence_analysis',
        text: chapterLines[3],
        timestamp: baseTime,
      },
      {
        id: 's2',
        sessionId: 'sess-1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 3,
        type: 'word_lookup',
        text: 'reluctant',
        contextSentence: chapterLines[3],
        timestamp: baseTime + 10_000,
      },
    ]

    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events: lineEvents,
      scope: 'session',
      contextMode: 'surrounding',
      sentenceChapters: { 0: chapterLines },
      locale: 'zh',
    })

    expect(result.markdown).toContain('前文：Rain drummed against the window. Nobody spoke for a full minute.')
    expect(result.markdown).toContain('后文：The planks groaned beneath the wind. Far below, the river ran black.')
    // Adjacent events on the same line should not duplicate Before/After lines
    expect(result.markdown.match(/前文：/g)?.length).toBe(1)
  })

  it('exports full text for short interactive chapters (<=35 non-empty lines) and trims long chapters (>35) to ★ ± 2 windows', () => {
    const shortChapter = Array.from({ length: 30 }, (_, idx) => `Sentence number ${idx + 1}.`)
    const longChapter = Array.from({ length: 60 }, (_, idx) => `Sentence number ${idx + 1}.`)

    const passageEvents: ReadingLogEvent[] = [
      {
        id: 'p1',
        sessionId: 'sess-1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'word_lookup',
        text: 'number',
        contextSentence: shortChapter[2],
        timestamp: baseTime,
      },
      {
        id: 'p2',
        sessionId: 'sess-1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 25,
        type: 'chat_question',
        text: 'What happens here?',
        contextSentence: shortChapter[25],
        timestamp: baseTime + 60_000,
      },
    ]

    // Short interactive chapter (30 <= 35 non-empty lines): keep all non-empty lines
    const shortResult = formatReadingLogMarkdown({
      book: sampleBook,
      events: passageEvents,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 0: shortChapter },
      locale: 'zh',
    })

    expect(shortResult.markdown).toContain('## 本次阅读原文参考')
    expect(shortResult.markdown).toContain('[第 1 句] Sentence number 1.')
    expect(shortResult.markdown).toContain('[第 3 句 ★ 查词: "number"] Sentence number 3.')
    expect(shortResult.markdown).toContain('[第 15 句] Sentence number 15.')
    expect(shortResult.markdown).toContain('[第 26 句 ★ 提问] Sentence number 26.')
    expect(shortResult.markdown).toContain('[第 30 句] Sentence number 30.')

    // Long interactive chapter (60 > 35 non-empty lines): only ★ lines ± 2 neighbors with `...` between non-adjacent windows
    const longEvents: ReadingLogEvent[] = [
      passageEvents[0],
      {
        ...passageEvents[1],
        lineIndex: 40,
        contextSentence: longChapter[40],
      },
    ]
    const longResult = formatReadingLogMarkdown({
      book: sampleBook,
      events: longEvents,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 0: longChapter },
      // Even if readRangesByChapter spans the whole chapter, >35-line chapters must NOT dump full text
      readRangesByChapter: { 0: [{ startLine: 0, endLine: 59 }] },
      locale: 'en',
    })

    expect(longResult.markdown).toContain('## Read Passage Reference')
    expect(longResult.markdown).toContain('[L1] Sentence number 1.')
    expect(longResult.markdown).toContain('[L3 ★ Word Lookup: "number"] Sentence number 3.')
    expect(longResult.markdown).toContain('[L5] Sentence number 5.')
    expect(longResult.markdown).not.toContain('[L6] Sentence number 6.')
    expect(longResult.markdown).not.toContain('Sentence number 20.')
    expect(longResult.markdown).toContain('... (omitted L6–L38) ...')
    expect(longResult.markdown).toContain('[L39] Sentence number 39.')
    expect(longResult.markdown).toContain('[L41 ★ Question] Sentence number 41.')
    expect(longResult.markdown).toContain('[L43] Sentence number 43.')
    expect(longResult.markdown).not.toContain('[L44] Sentence number 44.')
  })

  it('falls back to book.chapterList paragraphs when sentenceChapters is absent and handles chapter edges', () => {
    const bookWithParagraphs: Pick<Book, 'id' | 'title' | 'author' | 'chapterList' | 'metadata'> = {
      ...sampleBook,
      chapterList: [
        {
          title: 'Chapter One',
          paragraphs: [
            'First sentence here. Second sentence follows.',
            'Third sentence ends the chapter.',
          ],
        },
      ],
    }

    const edgeEvents: ReadingLogEvent[] = [
      {
        id: 'edge-1',
        sessionId: 'sess-1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 0,
        type: 'word_lookup',
        text: 'First',
        contextSentence: 'First sentence here.',
        timestamp: baseTime,
      },
    ]

    const result = formatReadingLogMarkdown({
      book: bookWithParagraphs,
      events: edgeEvents,
      scope: 'session',
      contextMode: 'surrounding',
      locale: 'en',
    })

    expect(result.markdown).not.toContain('Before:')
    expect(result.markdown).toContain('After: Second sentence follows. Third sentence ends the chapter.')
  })

  it('tracks quick_explain events in stats, repeatedTerms, highFrictionLines, and timeline', () => {
    const explainEvents: ReadingLogEvent[] = [
      {
        id: 'qe1',
        sessionId: 'sess-1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'quick_explain',
        source: 'context_menu',
        text: 'turn over',
        contextSentence: 'He kept turning it over in his mind.',
        timestamp: baseTime,
      },
      {
        id: 'qe2',
        sessionId: 'sess-1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'word_lookup',
        text: 'turn over',
        contextSentence: 'He kept turning it over in his mind.',
        timestamp: baseTime + 20_000,
      },
    ]

    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events: explainEvents,
      scope: 'session',
      locale: 'zh',
    })

    expect(result.stats.quickExplains).toBe(1)
    expect(result.stats.repeatedTerms).toEqual([{ term: 'turn over', count: 2 }])
    expect(result.stats.highFrictionLines).toHaveLength(1)
    expect(result.markdown).toContain('英语解释 1 次')
    expect(result.markdown).toContain('**英语解释**：turn over')
  })
})

describe('visible line search and read-range store helpers', () => {
  it('handles missing refs on blank lines without breaking binary search', () => {
    const lines = ['Line 0', '', 'Line 2', '', 'Line 4', '', 'Line 6', '', 'Line 8']
    const makeEl = (top: number, bottom: number) =>
      ({ getBoundingClientRect: () => ({ top, bottom }) }) as unknown as HTMLElement

    // Deliberately omit blank line indices (1, 3, 5, 7) from the map
    const elements = new Map<number, HTMLElement>([
      [0, makeEl(-200, -160)],
      [2, makeEl(-100, -60)],
      [4, makeEl(10, 50)],
      [6, makeEl(70, 110)],
      [8, makeEl(300, 340)],
    ])

    expect(findFirstVisibleLine(lines, elements, 0, 200)).toBe(4)
    expect(findVisibleLineRange(lines, elements, 0, 200)).toEqual({
      firstVisible: 4,
      lastVisible: 6,
    })
  })

  it('merges nearby intervals, preserves far jumps, and filters malformed persisted ranges', () => {
    expect(
      mergeLineRangeList([
        { startLine: 0, endLine: 5 },
        { startLine: 10, endLine: 15 },
        { startLine: 100, endLine: 110 },
      ])
    ).toEqual([
      { startLine: 0, endLine: 15 },
      { startLine: 100, endLine: 110 },
    ])

    const parsed = parsePersistedReadRanges({
      'book-a:0': [
        { startLine: 0, endLine: 8 },
        { startLine: -1, endLine: 5 },
        { startLine: 10, endLine: 4 },
        { startLine: 'bad', endLine: 20 },
      ],
      'book-a:1': { startLine: 3, endLine: 9 },
      invalidKey: [{ startLine: 0, endLine: 2 }],
    })

    expect(extractBookReadRanges(parsed, 'book-a')).toEqual({
      0: [{ startLine: 0, endLine: 8 }],
      1: [{ startLine: 3, endLine: 9 }],
    })
    expect(parsePersistedReadRanges(['not-an-object'])).toEqual({})

    const store = useReadingLogStore.getState()
    store.resetBookState('book-test-range')
    store.updateReadRange('book-test-range', 0, 2, 6)
    store.updateReadRange('book-test-range', 0, 120, 125)
    expect(extractBookReadRanges(useReadingLogStore.getState().sessionReadRanges, 'book-test-range')).toEqual({
      0: [
        { startLine: 2, endLine: 6 },
        { startLine: 120, endLine: 125 },
      ],
    })
    store.resetBookState('book-test-range')
    expect(extractBookReadRanges(useReadingLogStore.getState().sessionReadRanges, 'book-test-range')).toEqual({})
  })
})

describe('ReadingLog v2 refinements: chat anchors, multi-turn Q&A, retries, pass-through chapters, and normalization', () => {
  const baseTime = new Date(2026, 11, 17, 10, 30, 0).getTime()

  it('resolves quoted, sentence, and chapter chat anchors without falling back to line 0', () => {
    const chapterLines = [
      'Why is Tim finding this trip exciting?',
      'I have just received a letter from my brother, Tim.',
      'From there, he will fly to Perth.',
    ]

    // 1. Quoted sentence matched in chapter lines
    expect(
      resolveChatAnchor({
        chatQuotedSentence: 'From there, he will fly to Perth.',
        selectedLineIndex: 0,
        selectedSentenceText: chapterLines[0],
        chapterLines,
      })
    ).toEqual({
      anchorScope: 'quoted',
      lineIndex: 2,
      quotedText: 'From there, he will fly to Perth.',
      contextSentence: 'From there, he will fly to Perth.',
    })

    // 1b. Quoted sentence not matching any single line -> lineIndex: null, keeps quotedText
    expect(
      resolveChatAnchor({
        chatQuotedSentence: 'a custom multi-sentence excerpt',
        selectedLineIndex: 1,
        selectedSentenceText: chapterLines[1],
        chapterLines,
      })
    ).toEqual({
      anchorScope: 'quoted',
      lineIndex: null,
      quotedText: 'a custom multi-sentence excerpt',
      contextSentence: 'a custom multi-sentence excerpt',
    })

    // 2. Selected line without quote -> sentence scope
    expect(
      resolveChatAnchor({
        chatQuotedSentence: null,
        selectedLineIndex: 1,
        selectedSentenceText: chapterLines[1],
        chapterLines,
      })
    ).toEqual({
      anchorScope: 'sentence',
      lineIndex: 1,
      contextSentence: chapterLines[1],
    })

    // 3. Neither quoted nor selected -> chapter scope with lineIndex: null and optional viewportLineHint
    expect(
      resolveChatAnchor({
        chatQuotedSentence: null,
        selectedLineIndex: null,
        selectedSentenceText: '',
        chapterLines,
        viewportLineHint: 2,
      })
    ).toEqual({
      anchorScope: 'chapter',
      lineIndex: null,
      viewportLineHint: 2,
    })
  })

  it('keeps chapter-level chats free from line-1 pollution across timeline, high-friction stats, and passage stars', () => {
    const chapterLines = [
      'Why is Tim finding this trip exciting?',
      'He is in Australia.',
      'From there, he will fly to Perth.',
    ]

    const chatEvents: ReadingLogEvent[] = [
      {
        id: 't1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 0,
        type: 'quick_translate',
        text: 'trip',
        contextSentence: chapterLines[0],
        timestamp: baseTime,
      },
      {
        id: 'c1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: null,
        type: 'chat_question',
        source: 'chat',
        anchorScope: 'chapter',
        chatSessionId: 'chat-free-1',
        tags: ['base_context'],
        detail: 'base_context',
        text: 'Why is Tim buy a car, but he will fly to perth?',
        answer: 'Australia is a very large country, so flying between distant cities is common.',
        status: 'complete',
        timestamp: baseTime + 60_000,
      },
      {
        id: 'c2',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: null,
        type: 'chat_question',
        source: 'chat',
        anchorScope: 'chapter',
        chatSessionId: 'chat-free-1',
        tags: ['base_context'],
        detail: 'base_context',
        text: '用中文复述一下吧 现在看这么多英文压力有点点大',
        answer: '简单来说，澳大利亚面积非常大，城市之间坐飞机更常见。',
        status: 'complete',
        timestamp: baseTime + 90_000,
      },
    ]

    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events: chatEvents,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 0: chapterLines },
      locale: 'zh',
    })

    // 1. Timeline renders as 整章对话 with tags, multi-turn Q&A, NO 关联句 for line 1
    expect(result.markdown).toContain('[10:31 · 整章对话（附周围文本）] **一对一问答（2 轮）**')
    expect(result.markdown).not.toContain('关联句：Why is Tim finding this trip exciting?')
    // 2. High-friction lines must NOT include line 1 (only had 1 quick_translate, chats are chapter-level)
    expect(result.stats.highFrictionLines).toHaveLength(0)
    // 3. Passage reference line 1 must ONLY have `★ 直接翻译: "trip"`, NOT `★ 直接翻译/提问`
    expect(result.markdown).toContain('[第 1 句 ★ 直接翻译: "trip"] Why is Tim finding this trip exciting?')
    expect(result.markdown).not.toContain('直接翻译: "trip" / 提问')
    // Overview splits turns & sessions
    expect(result.markdown).toContain('提问 2 轮（1 组对话）')

    // Optional viewportLineHint shows `整章对话 · 视口约第 X 句` without polluting lineIndex
    const withHint = formatReadingLogMarkdown({
      book: sampleBook,
      events: [{ ...chatEvents[1], viewportLineHint: 2 }],
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 0: chapterLines },
      locale: 'zh',
    })
    expect(withHint.markdown).toContain('[10:31 · 整章对话 · 视口约第 3 句（附周围文本）]')
    expect(withHint.markdown).not.toContain('★ 提问')
  })

  it('aggregates multi-turn chat by LLMHistory.id, strips <think> tags, preserves full answers in blockquotes, and folds high-friction chat weight', async () => {
    // Verify ReadingLogService strips <think> tags on persistence too
    const { store, persistence } = createMemoryPersistence()
    const service = createReadingLogService(persistence, () => 's1')
    const saved = await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 2,
      type: 'chat_question',
      source: 'chat',
      chatSessionId: 'hist-1',
      anchorScope: 'sentence',
      text: 'Explain this',
      answer: '<think>Internal chain of thought that must never leak</think>Actual answer.',
      status: 'complete',
      timestamp: baseTime,
    })
    expect(saved?.answer).toBe('Actual answer.')
    expect(store[0].answer).toBe('Actual answer.')

    // Verify direct think stripping (including unclosed <think> on aborted streams)
    expect(stripReasoningTags('<thought>secret</thought>Visible')).toBe('Visible')
    expect(stripReasoningTags('<think>unclosed reasoning only')).toBe('')

    // Verify short and >600 char answers stay 100% intact in indented blockquotes without char-count metadata
    const shortAnswer = '这是一段简短的中文回答。'.repeat(10)
    const shortFormatted = formatChatAnswerForMarkdown(shortAnswer, 'complete', 'zh')
    expect(shortFormatted.body).toBe(`\n    > ${shortAnswer}`)
    expect(shortFormatted.meta).toBe('')

    const longBody = `开篇第一段说明。\n\n${'A'.repeat(355)}\n${'中'.repeat(200)}\n${'Z'.repeat(155)}\n结尾总结。`
    const longFormatted = formatChatAnswerForMarkdown(`<think>hidden</think>${longBody}`, 'complete', 'zh')
    expect(longFormatted.meta).toBe('')
    expect(longFormatted.body).not.toContain('hidden')
    expect(longFormatted.body).not.toContain('…[中间省略')
    expect(longFormatted.body).toContain('    > 开篇第一段说明。')
    expect(longFormatted.body).toContain('\n    >\n')
    expect(longFormatted.body).toContain(`    > ${'中'.repeat(200)}`)
    expect(longFormatted.body).toContain('    > 结尾总结。')

    // Multi-turn chat folding & anti-inflation weighting in highFrictionLines
    const foldingEvents: ReadingLogEvent[] = [
      // Sentence 2: 1 quick_translate + 4 turns in SAME chatSessionId -> folded as 2 interactions (直接翻译 → 提问(4轮))
      {
        id: 'f1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'quick_translate',
        text: 'bought',
        contextSentence: 'He has just bought an Australian car.',
        timestamp: baseTime,
      },
      ...[0, 1, 2, 3].map(idx => ({
        id: `fc-${idx}`,
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'chat_question' as const,
        chatSessionId: 'chat-spell',
        anchorScope: 'sentence' as const,
        text: `Follow-up question ${idx + 1}`,
        answer: `中文回答第 ${idx + 1} 轮内容`,
        status: 'complete' as const,
        timestamp: baseTime + (idx + 1) * 30_000,
      })),
      // Sentence 5: 3 distinct lookup/analysis actions -> frictionScore 3 (must rank ABOVE sentence 2!)
      {
        id: 'h1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 5,
        type: 'quick_translate',
        text: 'every',
        contextSentence: 'Every day I thought about postcards.',
        timestamp: baseTime + 200_000,
      },
      {
        id: 'h2',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 5,
        type: 'sentence_analysis',
        text: 'Every day I thought about postcards.',
        timestamp: baseTime + 210_000,
      },
      {
        id: 'h3',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 5,
        type: 'word_lookup',
        text: 'thought',
        contextSentence: 'Every day I thought about postcards.',
        timestamp: baseTime + 220_000,
      },
    ]

    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events: foldingEvents,
      scope: 'session',
      locale: 'zh',
    })

    expect(result.stats.chatQuestions).toBe(4)
    expect(result.stats.chatSessions).toBe(1)
    expect(result.stats.highFrictionLines).toHaveLength(2)
    // Sentence 5 (score 3) ranks above Sentence 2 (score 2, folded from 5 raw events)
    expect(result.stats.highFrictionLines[0].lineIndex).toBe(5)
    expect(result.stats.highFrictionLines[0].frictionScore).toBe(3)
    expect(result.stats.highFrictionLines[1].lineIndex).toBe(2)
    expect(result.stats.highFrictionLines[1].frictionScore).toBe(2)
    expect(result.markdown).toContain('[第 1 章 第 3 句] 2 次（直接翻译: "bought" → 提问(4轮)）')
    expect(result.markdown).toContain('**一对一问答（4 轮）**')
  })

  it('deduplicates empty failed/aborted retries while keeping non-empty aborted replies and valid complete retries', async () => {
    const { store, persistence } = createMemoryPersistence()
    const service = createReadingLogService(persistence, () => 's1')

    // Rapid retry within 5s after an errored empty chat MUST NOT be suppressed by ReadingLogService
    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 6,
      type: 'chat_question',
      chatSessionId: 'c-retry',
      anchorScope: 'sentence',
      text: '这句的great number 不是很理解',
      answer: '',
      status: 'error',
      timestamp: baseTime,
    })
    await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 6,
      type: 'chat_question',
      chatSessionId: 'c-retry',
      anchorScope: 'sentence',
      text: '这句的great number 不是很理解',
      answer: 'a great number of 表示“许多、大量”，修饰可数名词复数。',
      status: 'complete',
      timestamp: baseTime + 2000,
    })
    expect(store).toHaveLength(2)

    const eventsForDedup: ReadingLogEvent[] = [
      ...store,
      // Aborted WITH partial content + follow-up identical question -> BOTH kept, first marked 已手动中断
      {
        id: 'ab-partial',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 8,
        type: 'chat_question',
        chatSessionId: 'c-aborted',
        anchorScope: 'sentence',
        text: 'Explain Alice Springs',
        answer: 'Alice Springs is a famous town in the Northern Territory of Australia...',
        status: 'aborted',
        timestamp: baseTime + 60_000,
      },
      {
        id: 'ab-retry',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 8,
        type: 'chat_question',
        chatSessionId: 'c-aborted',
        anchorScope: 'sentence',
        text: 'Explain Alice Springs',
        answer: '爱丽丝泉是澳大利亚中部的一个著名小镇。',
        status: 'complete',
        timestamp: baseTime + 90_000,
      },
      // Two complete identical questions -> BOTH kept
      {
        id: 'cmp-1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 9,
        type: 'chat_question',
        chatSessionId: 'c-twice',
        anchorScope: 'sentence',
        text: 'What does firm mean?',
        answer: 'Here firm means a business company.',
        status: 'complete',
        timestamp: baseTime + 120_000,
      },
      {
        id: 'cmp-2',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 9,
        type: 'chat_question',
        chatSessionId: 'c-twice',
        anchorScope: 'sentence',
        text: 'What does firm mean?',
        answer: '在这里 firm 是名词，意思是“公司、商行”。',
        status: 'complete',
        timestamp: baseTime + 150_000,
      },
    ]

    const deduped = deduplicateFailedChatRetries(eventsForDedup)
    expect(deduped).toHaveLength(5)
    expect(deduped.some(e => e.status === 'error' && e.answer === '')).toBe(false)

    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events: eventsForDedup,
      scope: 'session',
      locale: 'zh',
    })

    expect(result.stats.chatQuestions).toBe(5)
    expect(result.stats.chatSessions).toBe(3)
    expect(result.markdown.match(/这句的great number 不是很理解/g)?.length).toBe(1)
    expect(result.markdown).toContain('已手动中断')
    expect(result.markdown.match(/What does firm mean\?/g)?.length).toBe(2)
  })

  it('drops <5s pass-through chapter visits and omits full passage text for >=5s zero-interaction browse chapters', () => {
    const ch0Lines = ['First line.', 'Second line.', 'Third line.']
    const ch1Lines = Array.from({ length: 49 }, (_, idx) => `Bilingual line ${idx + 1}.`)
    const ch2Lines = Array.from({ length: 41 }, (_, idx) => `Second bilingual line ${idx + 1}.`)

    const navEvents: ReadingLogEvent[] = [
      {
        id: 'n1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Chapter One',
        timestamp: baseTime,
      },
      {
        id: 'n2',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 1,
        type: 'word_lookup',
        text: 'Second',
        contextSentence: ch0Lines[1],
        timestamp: baseTime + 10_000,
      },
      // Pass-through chapter 1: stayed only 3s (<5s), 0 interactions -> completely dropped
      {
        id: 'n3',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 1,
        chapterTitle: 'Chapter Two',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Chapter Two',
        timestamp: baseTime + 20_000,
      },
      // Return to chapter 0 -> redundant chapter_enter collapsed seamlessly into chapter 0
      {
        id: 'n4',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Chapter One',
        timestamp: baseTime + 23_000,
      },
      {
        id: 'n5',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'quick_translate',
        text: 'Third',
        contextSentence: ch0Lines[2],
        timestamp: baseTime + 30_000,
      },
      // Browse-only chapter 2: stayed 20s (>=5s), 0 interactions -> kept as (浏览 · 无互动), passage omitted
      {
        id: 'n6',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 2,
        chapterTitle: 'The Crossing',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'The Crossing',
        timestamp: baseTime + 40_000,
      },
      {
        id: 'n7',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Chapter One',
        timestamp: baseTime + 60_000,
      },
    ]

    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events: navEvents,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 0: ch0Lines, 1: ch1Lines, 2: ch2Lines },
      readRangesByChapter: {
        0: [{ startLine: 0, endLine: 2 }],
        1: [{ startLine: 0, endLine: 48 }],
        2: [{ startLine: 0, endLine: 40 }],
      },
      locale: 'zh',
    })

    // Chapter 1 (<5s pass-through) must NOT appear anywhere
    expect(result.markdown).not.toContain('Chapter Two')
    expect(result.markdown).not.toContain('Bilingual line 1.')

    // Chapter 2 (>=5s, 0 interactions) appears with dwell time in path/timeline and is silently skipped in passage reference
    expect(result.markdown).toContain('第 3 章：The Crossing (浏览 20 秒 · 无互动)')
    expect(result.markdown).not.toContain('第 1–41 句')
    expect(result.markdown).not.toContain('_本章仅浏览无互动，略去原文_')
    expect(result.markdown).not.toContain('Second bilingual line 1.')

    // Chapter 0 (interactive, 3 <= 35 lines) still exports its full text with specific lookup targets
    expect(result.markdown).toContain('[第 1 句] First line.')
    expect(result.markdown).toContain('[第 2 句 ★ 查词: "Second"] Second line.')
    expect(result.markdown).toContain('[第 3 句 ★ 直接翻译: "Third"] Third line.')
  })

  it('normalizes lookup punctuation and casing for repeatedTerms and resolves latest reading location accurately', () => {
    expect(cleanLookupToken('bought.')).toBe('bought')
    expect(cleanLookupToken('"Bought!"')).toBe('Bought')
    expect(cleanLookupToken("  don't,  ")).toBe("don't")
    expect(cleanLookupToken('well-known?')).toBe('well-known')

    const punctEvents: ReadingLogEvent[] = [
      {
        id: 'l1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 1,
        type: 'word_lookup',
        text: 'Bought.',
        timestamp: baseTime,
      },
      {
        id: 'l2',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 3,
        type: 'word_lookup',
        text: 'bought',
        timestamp: baseTime + 10_000,
      },
      {
        id: 'l3',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 5,
        type: 'quick_translate',
        text: 'BOUGHT,',
        timestamp: baseTime + 20_000,
      },
    ]

    const stats = computeReadingLogStats(sampleBook, punctEvents)
    expect(stats.uniqueWords).toBe(1)
    expect(stats.repeatedTerms).toEqual([{ term: 'bought', count: 3 }])

    // Latest reading location prefers persisted DB scroll location over stale store line 0
    expect(
      resolveLatestReadingLocation({
        persistedLocation: { chapterIndex: 7, lineIndex: 10 },
        storeLocation: { chapterIndex: 7, lineIndex: 0 },
        selectedLineIndex: null,
        activeBookMatches: true,
      })
    ).toEqual({ chapterIndex: 7, lineIndex: 10 })

    // When persisted is still at line 0 of the same chapter but user selected line 8, prefer selectedLineIndex
    expect(
      resolveLatestReadingLocation({
        persistedLocation: { chapterIndex: 7, lineIndex: 0 },
        storeLocation: { chapterIndex: 7, lineIndex: 0 },
        selectedLineIndex: 8,
        activeBookMatches: true,
      })
    ).toEqual({ chapterIndex: 7, lineIndex: 8 })

    // When persisted DB has scrolled further than selected line, keep persisted scroll position
    expect(
      resolveLatestReadingLocation({
        persistedLocation: { chapterIndex: 7, lineIndex: 22 },
        storeLocation: { chapterIndex: 7, lineIndex: 8 },
        selectedLineIndex: 8,
        activeBookMatches: true,
      })
    ).toEqual({ chapterIndex: 7, lineIndex: 22 })
  })

  it('preserves rapid (<5s) back-to-back complete identical chat turns, marks sentence->chapter shifts, and balances truncated code fences', async () => {
    const { store, persistence } = createMemoryPersistence()
    const service = createReadingLogService(persistence, () => 's1')

    // Two complete identical chat turns only 2s apart via service.record() -> BOTH must be kept
    const firstComplete = await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 5,
      type: 'chat_question',
      source: 'chat',
      chatSessionId: 'fast-session',
      anchorScope: 'sentence',
      text: '再举个例子',
      contextSentence: 'He has been there for six months.',
      answer: 'Example 1: She has lived in Paris for three years.',
      status: 'complete',
      timestamp: baseTime,
    })
    const secondComplete = await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: 5,
      type: 'chat_question',
      source: 'chat',
      chatSessionId: 'fast-session',
      anchorScope: 'sentence',
      text: '再举个例子',
      contextSentence: 'He has been there for six months.',
      answer: 'Example 2: They have worked here since 2020.',
      status: 'complete',
      timestamp: baseTime + 2000,
    })
    // Third turn in same session shifts from sentence -> chapter
    const shiftedChapter = await service.record({
      bookId: 'book-1',
      chapterIndex: 0,
      chapterTitle: 'Chapter One',
      lineIndex: null,
      type: 'chat_question',
      source: 'chat',
      chatSessionId: 'fast-session',
      anchorScope: 'chapter',
      quotedText: 'should be stripped for chapter scope',
      text: '总结一下这一章的时态重点',
      answer: '本章核心围绕现在完成时与一般过去时的对比。',
      status: 'complete',
      timestamp: baseTime + 15_000,
    })

    expect(firstComplete).not.toBeNull()
    expect(secondComplete).not.toBeNull()
    expect(shiftedChapter?.quotedText).toBeUndefined()
    expect(store).toHaveLength(3)

    const result = formatReadingLogMarkdown({
      book: sampleBook,
      events: store,
      scope: 'session',
      locale: 'zh',
    })
    expect(result.stats.chatQuestions).toBe(3)
    expect(result.markdown).toContain('**一对一问答（3 轮）**')
    expect(result.markdown.match(/再举个例子/g)?.length).toBe(2)
    expect(result.markdown).toContain('**用户**（整章对话）：总结一下这一章的时态重点')

    // Long >600-char answer with a fenced code block is preserved intact inside blockquote without truncation
    const fencedLongAnswer = `说明：\n\`\`\`ts\n${'const x = 1;\n'.repeat(60)}\`\`\`\n总结完毕。`
    const formattedFenced = formatChatAnswerForMarkdown(fencedLongAnswer, 'complete', 'zh')
    const fenceCount = (formattedFenced.body.match(/```/g) ?? []).length
    expect(fenceCount).toBe(2)
    expect(formattedFenced.body).not.toContain('…[中间省略')
    expect(formattedFenced.body).toContain('    > ```ts')
    expect(formattedFenced.body).toContain('    > 总结完毕。')
  })
})

describe('ReadingLog v3 export refinements (P1–P4)', () => {
  const baseTime = new Date(2026, 11, 18, 10, 37, 0).getTime()

  it('P1: distinguishes sub-sentence word/phrase quick_translate & quick_explain from full-line actions across stats, high-friction, and ★ markers', () => {
    const chLines = [
      "What does 'No wrong numbers' mean?",
      '',
      'Mr. James Scott has a garage in Silbury and now he has just bought another garage in Pinhurst.',
      'Pinhurst is only five miles from Silbury, but Mr. Scott cannot get a telephone for his new garage.',
    ]

    const p1Events: ReadingLogEvent[] = [
      {
        id: 'p1-1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 0,
        type: 'quick_explain',
        source: 'context_menu',
        text: "What does 'No wrong numbers' mean?",
        timestamp: baseTime,
      },
      {
        id: 'p1-2',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'Scott',
        contextSentence: chLines[2],
        timestamp: baseTime + 10_000,
      },
      {
        id: 'p1-3',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'garage',
        contextSentence: chLines[2],
        timestamp: baseTime + 20_000,
      },
      {
        id: 'p1-4',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'Silbury',
        contextSentence: chLines[2],
        timestamp: baseTime + 30_000,
      },
      // Mix full-line + sub-sentence quick_translate + sentence_analysis on line 3
      {
        id: 'p1-5',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 3,
        type: 'quick_translate',
        source: 'context_menu',
        text: chLines[3],
        contextSentence: chLines[3],
        timestamp: baseTime + 40_000,
      },
      {
        id: 'p1-6',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 3,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'miles',
        contextSentence: chLines[3],
        timestamp: baseTime + 50_000,
      },
      {
        id: 'p1-7',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 3,
        type: 'sentence_analysis',
        source: 'line_click',
        detail: 'line',
        text: chLines[3],
        timestamp: baseTime + 60_000,
      },
    ]

    expect(isSubSentenceEvent(p1Events[0], chLines[0])).toBe(false)
    expect(isSubSentenceEvent(p1Events[1], chLines[2])).toBe(true)
    expect(isSubSentenceEvent(p1Events[4], chLines[3])).toBe(false)

    const zhResult = formatReadingLogMarkdown({
      book: sampleBook,
      events: p1Events,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 0: chLines },
      locale: 'zh',
    })

    expect(zhResult.stats.fullSentenceExplains).toBe(1)
    expect(zhResult.stats.subSentenceExplains).toBe(0)
    expect(zhResult.stats.subSentenceTranslates).toBe(4)
    expect(zhResult.stats.fullSentenceTranslates).toBe(1)

    expect(zhResult.markdown).toContain('英语解释 1 次（整句）')
    expect(zhResult.markdown).toContain('直接翻译 5 次（词/短语 4 次、整句 1 次）')
    // High-friction folded actions preserve count=3 and list exact terms
    expect(zhResult.markdown).toContain(
      '[第 1 章 第 3 句] 3 次（直接翻译: "Scott", "garage", "Silbury"）：Mr. James Scott has a garage in Silbury'
    )
    expect(zhResult.markdown).toContain(
      '[第 1 章 第 4 句] 3 次（直接翻译(整句 + "miles") → 句子解析）：Pinhurst is only five miles'
    )
    // Passage ★ markers
    expect(zhResult.markdown).toContain("[第 1 句 ★ 英语解释(整句)] What does 'No wrong numbers' mean?")
    expect(zhResult.markdown).toContain(
      '[第 3 句 ★ 直接翻译: "Scott", "garage", "Silbury"] Mr. James Scott has a garage in Silbury'
    )
    expect(zhResult.markdown).toContain(
      '[第 4 句 ★ 直接翻译(整句 + "miles") / 句子解析] Pinhurst is only five miles'
    )

    const enResult = formatReadingLogMarkdown({
      book: sampleBook,
      events: p1Events,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 0: chLines },
      locale: 'en',
    })

    expect(enResult.markdown).toContain('1 simple explanations (full lines)')
    expect(enResult.markdown).toContain('5 direct translations (4 words/phrases, 1 full line)')
    expect(enResult.markdown).toContain(
      '[Ch.1 L3] 3 actions (Direct Translate: "Scott", "garage", "Silbury"): Mr. James Scott has a garage'
    )
    expect(enResult.markdown).toContain('[L1 ★ Simple Explain(full)]')
    expect(enResult.markdown).toContain('[L4 ★ Direct Translate(full + "miles") / Sentence Analysis]')
  })

  it('P2: preserves >800-char multi-turn chat answers verbatim inside indented blockquotes with lists, blank lines, code fences, and error/abort badges', () => {
    const richAnswer1 = [
      '你会觉得“意义不明”很正常：这篇短文本身很简略，而且标题 “No wrong numbers” 不是字面意思，而是一个幽默双关。',
      '',
      '故事脉络如下：',
      '1. James Scott 先生在 Silbury 有一家汽车修理厂，又在 Pinhurst 新买了一家。',
      '2. 两个小镇之间相距五英里，但新修理厂装不上电话。',
      '',
      '- 他干脆买了十二只鸽子充当“私人电话”。',
      '- 截至目前，他已经靠鸽子发了很多备件请求。',
      '',
      '```text',
      'Silbury  <--- 5 miles (pigeon mail) --->  Pinhurst',
      '```',
      '',
      '补充细节：'.repeat(120) + '完整结尾句绝不截断。',
    ].join('\n')

    expect(Array.from(richAnswer1).length).toBeGreaterThan(800)

    const chatEvents: ReadingLogEvent[] = [
      {
        id: 'chat-1',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: null,
        type: 'chat_question',
        source: 'chat',
        anchorScope: 'chapter',
        viewportLineHint: 0,
        chatSessionId: 'conv-1',
        tags: ['base_context'],
        text: '这篇文章怎么感觉意义不明？',
        answer: `<think>hidden chain</think>${richAnswer1}`,
        status: 'complete',
        timestamp: baseTime,
      },
      {
        id: 'chat-2',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: null,
        type: 'chat_question',
        source: 'chat',
        anchorScope: 'chapter',
        viewportLineHint: 0,
        chatSessionId: 'conv-1',
        tags: ['base_context'],
        text: '这文章想教会我什么',
        answer: '第一点：现在完成时。\n\n第二点：一般过去时。',
        status: 'aborted',
        timestamp: baseTime + 30_000,
      },
      {
        id: 'chat-3',
        sessionId: 's1',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: null,
        type: 'chat_question',
        source: 'chat',
        anchorScope: 'chapter',
        viewportLineHint: 0,
        chatSessionId: 'conv-1',
        tags: ['base_context'],
        text: '再举两个例句',
        answer: '',
        status: 'error',
        timestamp: baseTime + 60_000,
      },
    ]

    const zhResult = formatReadingLogMarkdown({
      book: sampleBook,
      events: chatEvents,
      scope: 'session',
      locale: 'zh',
    })

    expect(zhResult.markdown).toContain('  - **AI 回复**：\n    > 你会觉得“意义不明”很正常')
    expect(zhResult.markdown).toContain('\n    >\n    > 故事脉络如下：')
    expect(zhResult.markdown).toContain('\n    > 1. James Scott 先生在 Silbury 有一家汽车修理厂')
    expect(zhResult.markdown).toContain('\n    > - 他干脆买了十二只鸽子充当“私人电话”。')
    expect(zhResult.markdown).toContain('\n    > ```text')
    expect(zhResult.markdown).toContain('完整结尾句绝不截断。')
    expect(zhResult.markdown).not.toContain('hidden chain')
    expect(zhResult.markdown).not.toContain('中文 ·')
    expect(zhResult.markdown).not.toContain('…[中间省略')
    expect(zhResult.markdown).toContain('  - **AI 回复**（已手动中断）：\n    > 第一点：现在完成时。\n    >\n    > 第二点：一般过去时。')
    expect(zhResult.markdown).toContain('  - **AI 回复**（生成异常中断）：_（无输出）_')

    const enResult = formatReadingLogMarkdown({
      book: sampleBook,
      events: chatEvents,
      scope: 'session',
      locale: 'en',
    })

    // Ensure no trailing space after colon before newline in English locale
    expect(enResult.markdown).toContain('  - **AI Reply**:\n    > 你会觉得“意义不明”很正常')
    expect(enResult.markdown).toContain('  - **AI Reply** (aborted by user):\n    > 第一点：现在完成时。')
    expect(enResult.markdown).toContain('  - **AI Reply** (interrupted by error): _(no output)_')
  })

  it('P3 & P4: reproduces NEC2 revisit trajectory, tail dwellMs, 25s quick-revisit ±2 excerpt guard, silent 0-action skip, and lineIndex 0 fallback', () => {
    const nec2Book: Pick<Book, 'id' | 'title' | 'author' | 'chapterList' | 'metadata'> = {
      id: 'nec-2',
      title: 'nec 2',
      author: 'L. G. Alexander',
      metadata: {
        title: 'nec 2',
        author: 'L. G. Alexander',
        language: 'en',
      },
      chapterList: Array.from({ length: 12 }, (_, idx) => {
        if (idx === 7) return { title: 'Lesson 4 · An Exciting Trip', paragraphs: [] }
        if (idx === 9) return { title: 'Lesson 5 · No Wrong Numbers', paragraphs: [] }
        if (idx === 10) return { title: 'Lesson 5 · No Wrong Numbers', paragraphs: [] }
        return { title: `Chapter ${idx + 1}`, paragraphs: [] }
      }),
    }

    const ch8Lines = [
      'Why is Tim finding this trip exciting?',
      '',
      'I have just received a letter from my brother, Tim.',
      'He is in Australia.',
      'He has been there for six months.',
      'Tim is an engineer.',
      'He is working for a big firm and he has already visited a great number of different places in Australia.',
      'He has just bought an Australian car and has gone to Alice Springs, a small town in the centre of Australia.',
      'He will soon visit Darwin.',
      'From there, he will fly to Perth.',
      'My brother has never been abroad before, so he is finding this trip very exciting.',
    ]

    const ch10Lines = [
      "What does 'No wrong numbers' mean?",
      '',
      'Mr. James Scott has a garage in Silbury and now he has just bought another garage in Pinhurst.',
      'Pinhurst is only five miles from Silbury, but Mr. Scott cannot get a telephone for his new garage, so he has just bought twelve pigeons.',
      '',
      'Yesterday, a pigeon carried the first message from Pinhurst to Silbury.',
      'The bird covered the distance in three minutes.',
      '',
      'Up to now, Mr. Scott has sent a great many requests for spare parts and other urgent messages from one garage to the other.',
      "In this way, he has begun his own private 'telephone' service.",
    ]

    const ch11Lines = ['Bilingual notes line 1.', 'Bilingual notes line 2.']

    const t0 = baseTime // 10:37:00
    const nec2Events: ReadingLogEvent[] = [
      // Ch.8 (index 7): stayed 18s, 1 action on line 2
      {
        id: 'nec-1',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 7,
        chapterTitle: 'Lesson 4 · An Exciting Trip',
        lineIndex: 2,
        type: 'chapter_enter',
        text: 'Lesson 4 · An Exciting Trip',
        timestamp: t0,
      },
      {
        id: 'nec-2',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 7,
        chapterTitle: 'Lesson 4 · An Exciting Trip',
        lineIndex: 2,
        type: 'sentence_analysis',
        source: 'line_click',
        detail: 'line',
        text: ch8Lines[2],
        timestamp: t0 + 5_000,
      },
      // Ch.10 (index 9) visit 1: stayed 3 min (t0+18s to t0+198s)
      {
        id: 'nec-3',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Lesson 5 · No Wrong Numbers',
        timestamp: t0 + 18_000,
      },
      {
        id: 'nec-4',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 0,
        type: 'quick_explain',
        source: 'context_menu',
        text: ch10Lines[0],
        timestamp: t0 + 60_000,
      },
      {
        id: 'nec-5',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 2,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'Scott',
        contextSentence: ch10Lines[2],
        timestamp: t0 + 120_000,
      },
      {
        id: 'nec-6',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 2,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'garage',
        contextSentence: ch10Lines[2],
        timestamp: t0 + 130_000,
      },
      {
        id: 'nec-7',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 2,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'Silbury',
        contextSentence: ch10Lines[2],
        timestamp: t0 + 140_000,
      },
      // Ch.11 (index 10): browsed 19s (t0+198s to t0+217s), 0 actions
      {
        id: 'nec-8',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 10,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Lesson 5 · No Wrong Numbers',
        timestamp: t0 + 198_000,
      },
      // Ch.10 (index 9) visit 2: t0+217s to exportedAt (t0+697s = 8 min)
      {
        id: 'nec-9',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Lesson 5 · No Wrong Numbers',
        timestamp: t0 + 217_000,
      },
      {
        id: 'nec-10',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: null,
        type: 'chat_question',
        source: 'chat',
        anchorScope: 'chapter',
        viewportLineHint: 0,
        chatSessionId: 'nec-chat',
        tags: ['base_context'],
        text: '这篇文章怎么感觉意义不明？',
        answer: '你会觉得“意义不明”很正常。',
        status: 'complete',
        timestamp: t0 + 230_000,
      },
      {
        id: 'nec-11',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: null,
        type: 'chat_question',
        source: 'chat',
        anchorScope: 'chapter',
        viewportLineHint: 0,
        chatSessionId: 'nec-chat',
        tags: ['base_context'],
        text: '这文章想教会我什么',
        answer: '这篇课文用小幽默承载语言点。',
        status: 'complete',
        timestamp: t0 + 260_000,
      },
      {
        id: 'nec-12',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 3,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'miles',
        contextSentence: ch10Lines[3],
        timestamp: t0 + 320_000,
      },
      {
        id: 'nec-13',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 6,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'distance',
        contextSentence: ch10Lines[6],
        timestamp: t0 + 620_000,
      },
      {
        id: 'nec-14',
        sessionId: 's-nec',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 6,
        type: 'quick_translate',
        source: 'context_menu',
        text: 'covered',
        contextSentence: ch10Lines[6],
        timestamp: t0 + 670_000,
      },
    ]

    const result = formatReadingLogMarkdown({
      book: nec2Book,
      events: nec2Events,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: {
        7: ch8Lines,
        9: ch10Lines,
        10: ch11Lines,
      },
      readRangesByChapter: {
        7: [{ startLine: 0, endLine: 10 }], // Whole Ch.8 viewport range must be ignored (<25s, 1 action)
        9: [{ startLine: 0, endLine: 9 }],
        10: [{ startLine: 0, endLine: 1 }],
      },
      // Simulate right-click-only reading where currentLocation.lineIndex stayed at 0
      currentLocation: { chapterIndex: 9, lineIndex: 0 },
      exportedAt: t0 + 697_000, // 27s after last event, total tail visit = 480s (8 min)
      locale: 'zh',
    })

    // Overview: full chronological revisit path with durations and guarded readRanges
    expect(result.markdown).toContain(
      '- 阅读轨迹：第 8 章：Lesson 4 · An Exciting Trip (18 秒 · 第 3 句) → 第 10 章：Lesson 5 · No Wrong Numbers (3 分钟 · 第 1–3 句) → 第 11 章：Lesson 5 · No Wrong Numbers (浏览 19 秒 · 无互动) → 第 10 章：Lesson 5 · No Wrong Numbers (8 分钟 · 第 1–10 句)'
    )
    // P4: currentLocation.lineIndex === 0 falls back to last action lineIndex 6 (第 7 句)
    expect(result.markdown).toContain(
      '- 当前停留在：第 10 章：Lesson 5 · No Wrong Numbers · 第 7 句'
    )
    // P1: interaction granularity summary
    expect(result.markdown).toContain(
      '- 互动统计：英语解释 1 次（整句） · 直接翻译 6 次（词/短语） · 句子解析 1 次 · 提问 2 轮（1 组对话）'
    )
    // High-friction folded terms
    expect(result.markdown).toContain(
      '  - [第 10 章 第 3 句] 3 次（直接翻译: "Scott", "garage", "Silbury"）：Mr. James Scott has a garage in Silbury'
    )
    expect(result.markdown).toContain(
      '  - [第 10 章 第 7 句] 2 次（直接翻译: "distance", "covered"）：The bird covered the distance in three minutes.'
    )
    // Timeline section dwell headers
    expect(result.markdown).toContain('### 第 8 章：Lesson 4 · An Exciting Trip（停留 18 秒）')
    expect(result.markdown).toContain('### 第 10 章：Lesson 5 · No Wrong Numbers（停留 3 分钟）')
    expect(result.markdown).toContain('### 第 11 章：Lesson 5 · No Wrong Numbers\n- [10:40] **进入章节**（停留 19 秒 · 无互动）')
    expect(result.markdown).toContain('### 第 10 章：Lesson 5 · No Wrong Numbers（停留 8 分钟）')

    // Passage reference:
    // Ch.8 (<25s, 1 action) -> excerpt ±2 around line 2 ONLY, omitting line 5+
    const passagePart = result.markdown.split('## 本次阅读原文参考')[1] ?? ''
    expect(passagePart).toContain('### 第 8 章：Lesson 4 · An Exciting Trip（停留 18 秒 · 互动 1 次 · 节选上下文）')
    expect(passagePart).toContain('[第 1 句] Why is Tim finding this trip exciting?')
    expect(passagePart).toContain('[第 3 句 ★ 句子解析] I have just received a letter from my brother, Tim.')
    expect(passagePart).toContain('[第 4 句] He is in Australia.')
    expect(passagePart).toContain('[第 5 句] He has been there for six months.')
    expect(passagePart).not.toContain('Tim is an engineer.')
    expect(passagePart).not.toContain('Alice Springs')

    // Ch.11 (0 interactions) -> silently skipped from passage reference
    expect(passagePart).not.toContain('第 11 章')
    expect(passagePart).not.toContain('Bilingual notes')

    // Ch.10 (11 min total dwell, 9 actions) -> full chapter with exact ★ markers and preserved lineIndex+1 numbering
    expect(passagePart).toContain('### 第 10 章：Lesson 5 · No Wrong Numbers（停留 11 分钟 · 互动 9 次）')
    expect(passagePart).toContain("[第 1 句 ★ 英语解释(整句)] What does 'No wrong numbers' mean?")
    expect(passagePart).toContain('[第 3 句 ★ 直接翻译: "Scott", "garage", "Silbury"]')
    expect(passagePart).toContain('[第 4 句 ★ 直接翻译: "miles"]')
    expect(passagePart).toContain('[第 6 句] Yesterday, a pigeon carried the first message from Pinhurst to Silbury.')
    expect(passagePart).toContain('[第 7 句 ★ 直接翻译: "distance", "covered"]')
    expect(passagePart).toContain('[第 9 句] Up to now, Mr. Scott has sent')
    expect(passagePart).toContain('[第 10 句] In this way, he has begun')

    // Verify >5 min idle exportedAt does NOT inflate tail dwellMs
    const idleResult = formatReadingLogMarkdown({
      book: nec2Book,
      events: nec2Events,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 7: ch8Lines, 9: ch10Lines, 10: ch11Lines },
      currentLocation: { chapterIndex: 9, lineIndex: 5 }, // > 0 must NOT be overwritten
      exportedAt: t0 + 670_000 + 20 * 60_000, // 20 min idle after last event -> capped to intraVisitMs (453s = 8 min)
      locale: 'zh',
    })
    expect(idleResult.markdown).toContain('### 第 10 章：Lesson 5 · No Wrong Numbers（停留 8 分钟）')
    expect(idleResult.markdown).toContain('- 当前停留在：第 10 章：Lesson 5 · No Wrong Numbers · 第 6 句')

    // Verify quick-revisit chapter with chapter-level Q&A only & missing currentLocation fallback
    const quickChapterChatEvents: ReadingLogEvent[] = [
      {
        id: 'qc-1',
        sessionId: 's-qc',
        bookId: 'nec-2',
        chapterIndex: 7,
        chapterTitle: 'Lesson 4 · An Exciting Trip',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Lesson 4 · An Exciting Trip',
        timestamp: t0,
      },
      {
        id: 'qc-2',
        sessionId: 's-qc',
        bookId: 'nec-2',
        chapterIndex: 7,
        chapterTitle: 'Lesson 4 · An Exciting Trip',
        lineIndex: null,
        type: 'chat_question',
        anchorScope: 'chapter',
        viewportLineHint: 2,
        text: '这课主要讲什么？',
        answer: '主要讲去澳大利亚旅行。',
        status: 'complete',
        timestamp: t0 + 5_000,
      },
      {
        id: 'qc-3',
        sessionId: 's-qc',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Lesson 5 · No Wrong Numbers',
        timestamp: t0 + 15_000,
      },
      {
        id: 'qc-4',
        sessionId: 's-qc',
        bookId: 'nec-2',
        chapterIndex: 9,
        chapterTitle: 'Lesson 5 · No Wrong Numbers',
        lineIndex: 3,
        type: 'quick_translate',
        text: 'Pinhurst is only five miles from Silbury, but Mr. Scott cannot get a telephone',
        contextSentence: ch10Lines[3],
        timestamp: t0 + 50_000,
      },
    ]

    const qcResult = formatReadingLogMarkdown({
      book: nec2Book,
      events: quickChapterChatEvents,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 7: ch8Lines, 9: ch10Lines },
      currentLocation: null,
      locale: 'zh',
    })
    expect(qcResult.markdown).toContain('_本章仅快速回看并进行整章对话，略去原文_')
    expect(qcResult.markdown).toContain('- 当前停留在：第 10 章：Lesson 5 · No Wrong Numbers · 第 4 句')
    // Long sub-sentence excerpt (>36 chars) truncated safely with ellipsis in ★ marker
    expect(qcResult.markdown).toContain('[第 4 句 ★ 直接翻译: "Pinhurst is only five miles from Si…"]')
    // Quick-revisit with chapter-level Q&A only should not append 节选上下文 to the header
    expect(qcResult.markdown).not.toContain('节选上下文')
  })

  it('handles cold-review edge cases: P4 viewportLineHint:0 & browse-tail fallback, collapsed unknown dwell guard, 59.6s rounding, and sub-sentence hostSentence safety', () => {
    const t0 = baseTime

    // 1. P4: lineIndex 6 lookup followed by chapter-level chat (viewportLineHint: 0) -> must still resolve to 第 7 句
    const hintZeroEvents: ReadingLogEvent[] = [
      {
        id: 'hz-1',
        sessionId: 's-hz',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 6,
        type: 'quick_translate',
        text: 'distance',
        contextSentence: 'The bird covered the distance in three minutes.',
        timestamp: t0,
      },
      {
        id: 'hz-2',
        sessionId: 's-hz',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: null,
        type: 'chat_question',
        anchorScope: 'chapter',
        viewportLineHint: 0,
        text: '总结一下',
        answer: '讲的是用鸽子送信。',
        status: 'complete',
        timestamp: t0 + 30_000,
      },
    ]

    const hzResult = formatReadingLogMarkdown({
      book: sampleBook,
      events: hintZeroEvents,
      scope: 'session',
      currentLocation: { chapterIndex: 0, lineIndex: 0 },
      locale: 'zh',
    })
    expect(hzResult.markdown).toContain('- 当前停留在：第 1 章：Chapter One · 第 7 句')

    // 1b. P4: interact on Ch.0 line 6 -> browse Ch.1 10s -> return to Ch.0 without new actions
    const browseTailEvents: ReadingLogEvent[] = [
      hintZeroEvents[0],
      {
        id: 'bt-2',
        sessionId: 's-hz',
        bookId: 'book-1',
        chapterIndex: 1,
        chapterTitle: 'Chapter Two',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Chapter Two',
        timestamp: t0 + 59_600, // Also tests 59.6s dwell on Ch.0 -> must format as 1 分钟, NOT 60 秒
      },
      {
        id: 'bt-3',
        sessionId: 's-hz',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Chapter One',
        timestamp: t0 + 69_600,
      },
    ]

    const btWithZeroLoc = formatReadingLogMarkdown({
      book: sampleBook,
      events: browseTailEvents,
      scope: 'session',
      currentLocation: { chapterIndex: 0, lineIndex: 0 },
      locale: 'zh',
    })
    expect(btWithZeroLoc.markdown).toContain('- 当前停留在：第 1 章：Chapter One · 第 7 句')
    // 59.6s dwell must round to 1 分钟, never 60 秒
    expect(btWithZeroLoc.markdown).toContain('第 1 章：Chapter One (1 分钟 · 第 7 句)')
    expect(btWithZeroLoc.markdown).not.toContain('60 秒')

    const btWithoutLoc = formatReadingLogMarkdown({
      book: sampleBook,
      events: browseTailEvents,
      scope: 'session',
      currentLocation: null,
      locale: 'en',
    })
    expect(btWithoutLoc.markdown).toContain('- Latest Position: Ch.1 Chapter One · L7')
    expect(btWithoutLoc.markdown).toContain('Ch.1 Chapter One (1 min · L7)')
    expect(btWithoutLoc.markdown).not.toContain('60s')

    // 2. P3: Collapsed same-chapter visit where tail segment has unknown dwell (null) must NOT be misclassified as <25s quick revisit
    const ch0Lines = Array.from({ length: 10 }, (_, idx) => `Short chapter line ${idx + 1}.`)
    const collapsedUnknownEvents: ReadingLogEvent[] = [
      {
        id: 'cu-1',
        sessionId: 's-cu',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Chapter One',
        timestamp: t0,
      },
      {
        id: 'cu-2',
        sessionId: 's-cu',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 1,
        type: 'word_lookup',
        text: 'Short',
        contextSentence: ch0Lines[1],
        timestamp: t0 + 5_000,
      },
      // Pass-through Ch.1 for 2s (<5s -> dropped)
      {
        id: 'cu-3',
        sessionId: 's-cu',
        bookId: 'book-1',
        chapterIndex: 1,
        chapterTitle: 'Chapter Two',
        lineIndex: 0,
        type: 'chapter_enter',
        text: 'Chapter Two',
        timestamp: t0 + 10_000,
      },
      // Return to Ch.0 with a single action at exact same timestamp (intraVisitMs = 0 -> dwellMs = null)
      {
        id: 'cu-4',
        sessionId: 's-cu',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 2,
        type: 'word_lookup',
        text: 'line',
        contextSentence: ch0Lines[2],
        timestamp: t0 + 12_000,
      },
    ]

    const cuResult = formatReadingLogMarkdown({
      book: sampleBook,
      events: collapsedUnknownEvents,
      scope: 'session',
      contextMode: 'read_passage',
      sentenceChapters: { 0: ch0Lines },
      readRangesByChapter: { 0: [{ startLine: 0, endLine: 9 }] },
      locale: 'zh',
    })
    // Must keep full chapter (including line 10) and readRanges (第 1–10 句), NOT truncate to ±2 excerpt
    expect(cuResult.markdown).toContain('第 1–10 句')
    expect(cuResult.markdown).toContain('[第 10 句] Short chapter line 10.')
    expect(cuResult.markdown).not.toContain('节选上下文')

    // 3. P1: Sub-sentence quick_translate without contextSentence/sentenceChapters must NOT pollute hostSentence
    const subNoCtxEvents: ReadingLogEvent[] = [
      {
        id: 'sn-1',
        sessionId: 's-sn',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 4,
        type: 'quick_translate',
        text: 'garage',
        timestamp: t0,
      },
      {
        id: 'sn-2',
        sessionId: 's-sn',
        bookId: 'book-1',
        chapterIndex: 0,
        chapterTitle: 'Chapter One',
        lineIndex: 4,
        type: 'sentence_analysis',
        detail: 'line',
        text: 'Mr. James Scott has a garage in Silbury.',
        timestamp: t0 + 10_000,
      },
    ]

    const snStats = computeReadingLogStats(sampleBook, subNoCtxEvents)
    expect(snStats.highFrictionLines).toHaveLength(1)
    expect(snStats.highFrictionLines[0].sentence).toBe('Mr. James Scott has a garage in Silbury.')
  })
})
