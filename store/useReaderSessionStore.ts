import { create } from 'zustand'

export type MobileSheetType = 'none' | 'analysis' | 'chat'
export type AnalysisSheetTab = 'sentence' | 'word'
export type SentenceSelectionMode = 'line' | 'custom'

export interface ContextLineRange {
  startLineIndex: number
  endLineIndex: number
}

const DEFAULT_FONT_PREVIEW_DURATION_MS = 2800

export interface ReaderSessionState {
  activeBookId: string | null
  selectedLineIndex: number | null
  selectedSentenceText: string
  selectionMode: SentenceSelectionMode
  customContextRange: ContextLineRange | null
  selectedWord: string
  selectedWordContext: string
  selectedWordLineIndex: number | null
  selectedWordSource: 'sentence_word' | 'context_menu'
  selectionSeq: number
  wordLookupSeq: number
  jumpSeq: number

  tocDrawerOpen: boolean
  tocDrawerTab: 'toc' | 'bookmark'
  readingLogOpen: boolean
  activeSheet: MobileSheetType
  analysisTab: AnalysisSheetTab

  chatQuotedSentence: string | null

  fontPreviewVisible: boolean
  fontPreviewTimerId: ReturnType<typeof setTimeout> | null

  setActiveBookId: (bookId: string | null) => void
  selectSentence: (lineIndex: number, text: string, openSheet?: boolean) => void
  analyzeCustomText: (
    text: string,
    contextRange?: ContextLineRange | null,
    openSheet?: boolean
  ) => void
  selectWordInSentence: (
    word: string,
    contextSentence?: string,
    meta?: { lineIndex?: number | null; source?: 'sentence_word' | 'context_menu' }
  ) => void
  clearWordSelection: () => void
  triggerChapterJump: () => void
  openTocDrawer: (tab?: 'toc' | 'bookmark') => void
  closeTocDrawer: () => void
  openReadingLog: () => void
  closeReadingLog: () => void
  openChatSheet: (quotedSentence?: string | null) => void
  clearChatQuote: () => void
  closeActiveSheet: () => void
  setAnalysisTab: (tab: AnalysisSheetTab) => void
  triggerFontPreview: (durationMs?: number) => void
  hideFontPreview: () => void
  resetSession: () => void
}

function clearPreviewTimer(timerId: ReturnType<typeof setTimeout> | null) {
  if (timerId !== null) {
    clearTimeout(timerId)
  }
}

export const useReaderSessionStore = create<ReaderSessionState>((set, get) => ({
  activeBookId: null,
  selectedLineIndex: null,
  selectedSentenceText: '',
  selectionMode: 'line',
  customContextRange: null,
  selectedWord: '',
  selectedWordContext: '',
  selectedWordLineIndex: null,
  selectedWordSource: 'sentence_word',
  selectionSeq: 0,
  wordLookupSeq: 0,
  jumpSeq: 0,

  tocDrawerOpen: false,
  tocDrawerTab: 'toc',
  readingLogOpen: false,
  activeSheet: 'none',
  analysisTab: 'sentence',

  chatQuotedSentence: null,

  fontPreviewVisible: false,
  fontPreviewTimerId: null,

  setActiveBookId: (bookId) => set({
    activeBookId: bookId,
  }),

  selectSentence: (lineIndex, text, openSheet = false) => set((state) => ({
    selectedLineIndex: lineIndex,
    selectedSentenceText: text,
    selectionMode: 'line',
    customContextRange: null,
    selectedWord: '',
    selectedWordContext: '',
    selectedWordLineIndex: null,
    selectedWordSource: 'sentence_word',
    selectionSeq: state.selectionSeq + 1,
    activeSheet: openSheet ? 'analysis' : state.activeSheet,
    analysisTab: 'sentence',
  })),

  analyzeCustomText: (text, contextRange = null, openSheet = false) => set((state) => {
    const trimmed = text.trim()
    if (!trimmed) return state
    return {
      selectedLineIndex: contextRange ? contextRange.startLineIndex : null,
      selectedSentenceText: trimmed,
      selectionMode: 'custom',
      customContextRange: contextRange,
      selectedWord: '',
      selectedWordContext: '',
      selectedWordLineIndex: null,
      selectedWordSource: 'sentence_word',
      selectionSeq: state.selectionSeq + 1,
      activeSheet: openSheet ? 'analysis' : state.activeSheet,
      analysisTab: 'sentence',
    }
  }),

  selectWordInSentence: (word, contextSentence, meta) => set((state) => {
    const trimmed = word.trim()
    if (!trimmed) return state
    return {
      selectedWord: trimmed,
      selectedWordContext: contextSentence !== undefined ? contextSentence : state.selectedSentenceText,
      selectedWordLineIndex: meta?.lineIndex !== undefined ? meta.lineIndex : state.selectedLineIndex,
      selectedWordSource: meta?.source ?? 'sentence_word',
      wordLookupSeq: state.wordLookupSeq + 1,
      analysisTab: 'word',
    }
  }),

  clearWordSelection: () => set({
    selectedWord: '',
    selectedWordContext: '',
    selectedWordLineIndex: null,
    selectedWordSource: 'sentence_word',
    analysisTab: 'sentence',
  }),

  triggerChapterJump: () => set((state) => ({
    jumpSeq: state.jumpSeq + 1,
    selectedLineIndex: null,
    selectedSentenceText: '',
    selectionMode: 'line',
    customContextRange: null,
    selectedWord: '',
    selectedWordContext: '',
    selectedWordLineIndex: null,
    selectedWordSource: 'sentence_word',
    analysisTab: 'sentence',
  })),

  openTocDrawer: (tab) => set((state) => ({
    tocDrawerOpen: true,
    tocDrawerTab: tab ?? state.tocDrawerTab,
  })),

  closeTocDrawer: () => {
    clearPreviewTimer(get().fontPreviewTimerId)
    set({
      tocDrawerOpen: false,
      fontPreviewVisible: false,
      fontPreviewTimerId: null,
    })
  },

  openReadingLog: () => {
    clearPreviewTimer(get().fontPreviewTimerId)
    set({
      readingLogOpen: true,
      tocDrawerOpen: false,
      activeSheet: 'none',
      fontPreviewVisible: false,
      fontPreviewTimerId: null,
    })
  },

  closeReadingLog: () => set({
    readingLogOpen: false,
  }),

  openChatSheet: (quotedSentence) => set({
    activeSheet: 'chat',
    chatQuotedSentence: quotedSentence ?? null,
  }),

  clearChatQuote: () => set({
    chatQuotedSentence: null,
  }),

  closeActiveSheet: () => set({
    activeSheet: 'none',
  }),

  setAnalysisTab: (tab) => set({
    analysisTab: tab,
  }),

  triggerFontPreview: (durationMs = DEFAULT_FONT_PREVIEW_DURATION_MS) => {
    clearPreviewTimer(get().fontPreviewTimerId)
    const timerId = setTimeout(() => {
      set({
        fontPreviewVisible: false,
        fontPreviewTimerId: null,
      })
    }, durationMs)
    set({
      fontPreviewVisible: true,
      fontPreviewTimerId: timerId,
    })
  },

  hideFontPreview: () => {
    clearPreviewTimer(get().fontPreviewTimerId)
    set({
      fontPreviewVisible: false,
      fontPreviewTimerId: null,
    })
  },

  resetSession: () => {
    clearPreviewTimer(get().fontPreviewTimerId)
    set({
      activeBookId: null,
      selectedLineIndex: null,
      selectedSentenceText: '',
      selectionMode: 'line',
      customContextRange: null,
      selectedWord: '',
      selectedWordContext: '',
      selectedWordLineIndex: null,
      selectedWordSource: 'sentence_word',
      selectionSeq: 0,
      wordLookupSeq: 0,
      jumpSeq: 0,
      tocDrawerOpen: false,
      tocDrawerTab: 'toc',
      readingLogOpen: false,
      activeSheet: 'none',
      analysisTab: 'sentence',
      chatQuotedSentence: null,
      fontPreviewVisible: false,
      fontPreviewTimerId: null,
    })
  },
}))
