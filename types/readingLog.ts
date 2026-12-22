export type ReadingLogEventType =
  | 'chapter_enter'
  | 'sentence_analysis'
  | 'word_lookup'
  | 'quick_explain'
  | 'quick_translate'
  | 'chat_question'
  | 'bookmark_add'

export type ReadingLogActionType = Exclude<ReadingLogEventType, 'chapter_enter'>

export type ReadingLogEventSource =
  | 'navigation'
  | 'line_click'
  | 'context_menu'
  | 'sentence_word'
  | 'sentence_edit'
  | 'chat'
  | 'bookmark'

export type ReadingLogScope = 'session' | 'book'

export type ReadingLogContextMode = 'trigger_only' | 'surrounding' | 'read_passage'

export type ChatAnchorScope = 'quoted' | 'sentence' | 'chapter'

export type ChatTurnStatus = 'complete' | 'aborted' | 'error'

export interface ResolvedChatAnchor {
  anchorScope: ChatAnchorScope
  lineIndex: number | null
  contextSentence?: string
  quotedText?: string
  viewportLineHint?: number
}

export interface ChapterLineRange {
  startLine: number
  endLine: number
}

export interface ReadingLogEvent {
  id: string
  sessionId: string
  bookId: string
  chapterIndex: number
  chapterTitle: string
  lineIndex: number | null
  type: ReadingLogEventType
  source?: ReadingLogEventSource
  text: string
  contextSentence?: string
  detail?: string
  timestamp: number
  // Chat-specific metadata (optional for backward compatibility with legacy & non-chat events)
  chatSessionId?: string
  anchorScope?: ChatAnchorScope
  quotedText?: string
  viewportLineHint?: number
  answer?: string
  modelName?: string
  tags?: string[]
  status?: ChatTurnStatus
}

export type ReadingLogEventInput = Omit<ReadingLogEvent, 'id' | 'sessionId' | 'timestamp'> & {
  timestamp?: number
}

export const ALL_READING_LOG_ACTION_TYPES: ReadingLogActionType[] = [
  'word_lookup',
  'quick_explain',
  'quick_translate',
  'sentence_analysis',
  'chat_question',
  'bookmark_add',
]
