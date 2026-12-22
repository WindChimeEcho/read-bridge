import { describe, expect, it } from 'vitest'
import {
  directTranslateInstructions,
  directTranslateMessages,
  simpleExplainInstructions,
  simpleExplainMessages,
} from '../constants/prompt'
import { mergeTTSState, useTTSStore } from '../store/useTTSStore'
import {
  clampFloatingPosition,
  extractWordAtOffset,
  isPointInRects,
  resolveContextMenuTarget,
} from '../utils/readerContextMenu'

describe('isPointInRects', () => {
  it('matches points inside rects within tolerance and skips zero-size rects', () => {
    const rects = [
      { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 },
      { left: 100, right: 200, top: 50, bottom: 72, width: 100, height: 22 },
    ]
    expect(isPointInRects({ x: 150, y: 60 }, rects, 4)).toBe(true)
    expect(isPointInRects({ x: 96, y: 46 }, rects, 4)).toBe(true)
    expect(isPointInRects({ x: 205, y: 60 }, rects, 4)).toBe(false)
    expect(isPointInRects({ x: 0, y: 0 }, rects, 4)).toBe(false)
  })
})

describe('extractWordAtOffset', () => {
  it('extracts standard English words, contractions, and hyphenated compounds', () => {
    const sentence = "He didn't cross the well-known bridge."
    expect(extractWordAtOffset(sentence, 5)).toBe("didn't")
    expect(extractWordAtOffset(sentence, 23)).toBe('well-known')
    expect(extractWordAtOffset(sentence, 33)).toBe('bridge')
  })

  it('trims surrounding quotes/hyphens and returns empty for spaces or punctuation', () => {
    const sentence = "Wait — 'hello', world!"
    expect(extractWordAtOffset(sentence, 9)).toBe('hello')
    expect(extractWordAtOffset(sentence, 4)).toBe('')
    expect(extractWordAtOffset(sentence, 5)).toBe('')
    expect(extractWordAtOffset(sentence, 21)).toBe('')
  })

  it('handles offset at end of text and out-of-bounds offsets', () => {
    expect(extractWordAtOffset('hello', 5)).toBe('hello')
    expect(extractWordAtOffset('hello', -1)).toBe('')
    expect(extractWordAtOffset('hello', 6)).toBe('')
    expect(extractWordAtOffset('', 0)).toBe('')
  })

  it('extracts accented Latin and CJK word segments', () => {
    expect(extractWordAtOffset('café au lait', 2)).toBe('café')
    const cjk = '他在桥边犹豫了一会儿'
    const extracted = extractWordAtOffset(cjk, 4)
    expect(extracted.length).toBeGreaterThan(0)
  })
})

describe('clampFloatingPosition', () => {
  it('keeps coordinates unchanged when box fits within viewport', () => {
    const pos = clampFloatingPosition(
      { x: 200, y: 150 },
      { width: 220, height: 180 },
      { width: 1280, height: 800 },
      12
    )
    expect(pos).toEqual({ left: 200, top: 150 })
  })

  it('clamps right edge and flips above anchor when overflowing bottom', () => {
    const pos = clampFloatingPosition(
      { x: 1200, y: 760 },
      { width: 220, height: 180 },
      { width: 1280, height: 800 },
      12
    )
    expect(pos.left).toBe(1280 - 220 - 12)
    expect(pos.top).toBe(760 - 180 - 8)
  })

  it('clamps to safe margin when viewport is smaller than desired offset', () => {
    const pos = clampFloatingPosition(
      { x: -20, y: 5 },
      { width: 300, height: 200 },
      { width: 400, height: 240 },
      12
    )
    expect(pos).toEqual({ left: 12, top: 12 })
  })
})

describe('resolveContextMenuTarget', () => {
  it('resolves partial selection inside a line as custom sentence + word with line context', () => {
    const target = resolveContextMenuTarget({
      selectedText: 'burned a bridge',
      selectionContainsPoint: true,
      selectionLineRange: { startLineIndex: 4, endLineIndex: 4 },
      lineIndex: 4,
      lineSentence: 'He burned a bridge with his former boss.',
      wordAtPoint: 'burned',
    })

    expect(target).toEqual({
      hasSelection: true,
      translateText: 'burned a bridge',
      translateContext: 'He burned a bridge with his former boss.',
      sentenceMode: 'custom',
      sentenceText: 'burned a bridge',
      lineIndex: 4,
      contextRange: { startLineIndex: 4, endLineIndex: 4 },
      wordText: 'burned a bridge',
      wordContext: 'He burned a bridge with his former boss.',
      copyText: 'burned a bridge',
    })
  })

  it('keeps explicit full-line selection in custom mode without redundant translate context', () => {
    const line = 'He burned a bridge with his former boss.'
    const target = resolveContextMenuTarget({
      selectedText: line,
      selectionContainsPoint: true,
      selectionLineRange: { startLineIndex: 4, endLineIndex: 4 },
      lineIndex: 4,
      lineSentence: line,
      wordAtPoint: '',
    })

    expect(target?.sentenceMode).toBe('custom')
    expect(target?.translateContext).toBe('')
    expect(target?.wordText).toBe(line)
  })

  it('handles multi-line selection without inverted context or word lookup', () => {
    const selected = 'First sentence.\nSecond sentence.'
    const target = resolveContextMenuTarget({
      selectedText: selected,
      selectionContainsPoint: true,
      selectionLineRange: { startLineIndex: 2, endLineIndex: 3 },
      lineIndex: 3,
      lineSentence: 'Second sentence.',
      wordAtPoint: '',
    })

    expect(target).toEqual({
      hasSelection: true,
      translateText: selected,
      translateContext: '',
      sentenceMode: 'custom',
      sentenceText: selected,
      lineIndex: 3,
      contextRange: { startLineIndex: 2, endLineIndex: 3 },
      wordText: '',
      wordContext: selected,
      copyText: selected,
    })
  })

  it('ignores stale selection when right-clicking an unrelated line', () => {
    const target = resolveContextMenuTarget({
      selectedText: 'stale selection from line 1',
      selectionContainsPoint: false,
      selectionLineRange: { startLineIndex: 1, endLineIndex: 1 },
      lineIndex: 10,
      lineSentence: 'Fresh sentence on line ten.',
      wordAtPoint: 'Fresh',
    })

    expect(target).toEqual({
      hasSelection: false,
      translateText: 'Fresh sentence on line ten.',
      translateContext: '',
      sentenceMode: 'line',
      sentenceText: 'Fresh sentence on line ten.',
      lineIndex: 10,
      contextRange: { startLineIndex: 10, endLineIndex: 10 },
      wordText: 'Fresh',
      wordContext: 'Fresh sentence on line ten.',
      copyText: 'Fresh sentence on line ten.',
    })
  })

  it('returns null when right-clicking blank space with a stale selection elsewhere', () => {
    const target = resolveContextMenuTarget({
      selectedText: 'stale selection from line 1',
      selectionContainsPoint: false,
      selectionLineRange: { startLineIndex: 1, endLineIndex: 1 },
      lineIndex: null,
      lineSentence: '',
      wordAtPoint: '',
    })

    expect(target).toBeNull()
  })

  it('targets selected title text when right-clicking directly on that selection', () => {
    const target = resolveContextMenuTarget({
      selectedText: 'Chapter One',
      selectionContainsPoint: true,
      selectionLineRange: null,
      lineIndex: null,
      lineSentence: '',
      wordAtPoint: '',
    })

    expect(target).toEqual({
      hasSelection: true,
      translateText: 'Chapter One',
      translateContext: '',
      sentenceMode: 'custom',
      sentenceText: 'Chapter One',
      lineIndex: null,
      contextRange: null,
      wordText: 'Chapter One',
      wordContext: 'Chapter One',
      copyText: 'Chapter One',
    })
  })

  it('returns empty wordText when right-clicking whitespace on a line without selection', () => {
    const target = resolveContextMenuTarget({
      selectedText: '',
      selectionContainsPoint: false,
      lineIndex: 0,
      lineSentence: 'Hello world.',
      wordAtPoint: '',
    })

    expect(target?.hasSelection).toBe(false)
    expect(target?.translateText).toBe('Hello world.')
    expect(target?.wordText).toBe('')
  })

  it('returns null when right-clicking empty space outside any line with no selection', () => {
    const target = resolveContextMenuTarget({
      selectedText: '',
      selectionContainsPoint: false,
      lineIndex: null,
      lineSentence: '',
      wordAtPoint: '',
    })

    expect(target).toBeNull()
  })
})

describe('direct translation prompt helpers', () => {
  it('builds locale-aware translation instructions', () => {
    expect(directTranslateInstructions('zh')).toContain('Simplified Chinese')
    expect(directTranslateInstructions('en')).toContain('accurate English')
  })

  it('includes <<CONTEXT>> only when distinct from <<INPUT>>', () => {
    const withCtx = directTranslateMessages('reluctant', 'He was reluctant to leave.')
    expect(withCtx).toHaveLength(2)
    expect(String(withCtx[0].content)).toContain('<<CONTEXT>>')
    expect(String(withCtx[1].content)).toContain('<<INPUT>>\nreluctant')

    const sameCtx = directTranslateMessages('He was reluctant.', 'He was reluctant.')
    expect(sameCtx).toHaveLength(1)
    expect(String(sameCtx[0].content)).toBe('<<INPUT>>\nHe was reluctant.')
  })

  it('builds concise same-language explain instructions and context messages', () => {
    const zhFallback = simpleExplainInstructions('zh')
    expect(zhFallback).toContain('EXACT SAME LANGUAGE')
    expect(zhFallback).toContain('<fold>')
    expect(zhFallback).toContain('ZERO Simplified Chinese words')

    const enFallback = simpleExplainInstructions('en')
    expect(enFallback).toContain('ZERO Simple English words')
    expect(enFallback).not.toContain('Chinese')

    const withCtx = simpleExplainMessages('burned a bridge', 'He burned a bridge with his boss.')
    expect(withCtx).toHaveLength(2)
    expect(String(withCtx[0].content)).toBe('<<CONTEXT>>\nHe burned a bridge with his boss.')
    expect(String(withCtx[1].content)).toBe('<<INPUT>>\nburned a bridge')

    const sameCtx = simpleExplainMessages('Fair enough.', 'Fair enough.')
    expect(sameCtx).toHaveLength(1)
  })
})

describe('useTTSStore mergeTTSState', () => {
  it('fills default autoSelectionTTS=false for legacy persisted TTS state and preserves explicit true', () => {
    const current = useTTSStore.getState()
    const legacyMerged = mergeTTSState(
      {
        ttsGlobalConfig: {
          autoSentenceTTS: false,
          autoWordTTS: true,
        },
      },
      current
    )
    expect(legacyMerged.ttsGlobalConfig).toEqual({
      autoSentenceTTS: false,
      autoWordTTS: true,
      autoSelectionTTS: false,
      autoScrollFollow: true,
    })

    const enabledMerged = mergeTTSState(
      {
        ttsGlobalConfig: {
          autoSentenceTTS: true,
          autoWordTTS: false,
          autoSelectionTTS: true,
        },
      },
      current
    )
    expect(enabledMerged.ttsGlobalConfig.autoSelectionTTS).toBe(true)
  })
})
