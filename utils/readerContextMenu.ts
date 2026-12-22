export interface FloatingPoint {
  x: number
  y: number
}

export interface FloatingBoxSize {
  width: number
  height: number
}

export interface ViewportSize {
  width: number
  height: number
}

export interface RectLike {
  left: number
  right: number
  top: number
  bottom: number
  width?: number
  height?: number
}

export interface LineContextRange {
  startLineIndex: number
  endLineIndex: number
}

export interface ResolveContextTargetInput {
  selectedText: string
  selectionContainsPoint: boolean
  selectionLineRange?: LineContextRange | null
  lineIndex: number | null
  lineSentence: string
  wordAtPoint: string
}

export interface ReaderContextTarget {
  hasSelection: boolean
  translateText: string
  translateContext: string
  sentenceMode: 'line' | 'custom'
  sentenceText: string
  lineIndex: number | null
  contextRange: LineContextRange | null
  wordText: string
  wordContext: string
  copyText: string
}

const LATIN_WORD_CHAR_RE = /[A-Za-z0-9\u00C0-\u024F\u0400-\u04FF]/
const LATIN_WORD_INNER_RE = /[A-Za-z0-9\u00C0-\u024F\u0400-\u04FF'’-]/
const UNICODE_LETTER_OR_NUM_RE = /[\p{L}\p{N}]/u

function trimWordEdgePunctuation(token: string): string {
  return token.replace(/^['’-]+|['’-]+$/g, '')
}

/**
 * Checks whether a viewport point falls inside any non-empty rectangle (with optional pixel tolerance).
 */
export function isPointInRects(
  point: FloatingPoint,
  rects: Iterable<RectLike>,
  tolerance = 4
): boolean {
  for (const rect of rects) {
    const width = rect.width ?? (rect.right - rect.left)
    const height = rect.height ?? (rect.bottom - rect.top)
    if (width <= 0 || height <= 0) continue

    if (
      point.x >= rect.left - tolerance &&
      point.x <= rect.right + tolerance &&
      point.y >= rect.top - tolerance &&
      point.y <= rect.bottom + tolerance
    ) {
      return true
    }
  }
  return false
}

/**
 * Extracts the word around a character offset in a text node.
 * Supports Latin/Cyrillic words (preserving internal apostrophes & hyphens like `don't` / `well-known`)
 * and uses Intl.Segmenter when available for CJK/Japanese/Thai scripts.
 */
export function extractWordAtOffset(text: string, rawOffset: number): string {
  if (!text || rawOffset < 0 || rawOffset > text.length) return ''

  let offset = rawOffset
  if (offset === text.length) {
    offset = text.length - 1
  }
  if (offset < 0) return ''

  const ch = text[offset]
  if (!ch || !UNICODE_LETTER_OR_NUM_RE.test(ch)) {
    return ''
  }

  if (LATIN_WORD_CHAR_RE.test(ch)) {
    let start = offset
    let end = offset + 1

    while (start > 0 && LATIN_WORD_INNER_RE.test(text[start - 1])) {
      start -= 1
    }
    while (end < text.length && LATIN_WORD_INNER_RE.test(text[end])) {
      end += 1
    }

    return trimWordEdgePunctuation(text.slice(start, end))
  }

  // Non-Latin letters (CJK, Japanese kana, Korean Hangul, etc.)
  const IntlWithSegmenter = Intl as typeof Intl & {
    Segmenter?: new (
      locales?: string | string[],
      options?: { granularity?: 'grapheme' | 'word' | 'sentence' }
    ) => {
      segment: (input: string) => Iterable<{ segment: string; index: number; isWordLike?: boolean }>
    }
  }

  if (typeof IntlWithSegmenter.Segmenter === 'function') {
    const segmenter = new IntlWithSegmenter.Segmenter(undefined, { granularity: 'word' })
    for (const part of segmenter.segment(text)) {
      const partStart = part.index
      const partEnd = partStart + part.segment.length
      if (offset >= partStart && offset < partEnd) {
        return part.isWordLike ? part.segment.trim() : ''
      }
    }
  }

  return ch
}

/**
 * Clamps a floating menu or popover position inside the viewport with a safe margin.
 */
export function clampFloatingPosition(
  anchor: FloatingPoint,
  boxSize: FloatingBoxSize,
  viewport: ViewportSize,
  margin = 12
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewport.width - boxSize.width - margin)
  const maxTop = Math.max(margin, viewport.height - boxSize.height - margin)

  const left = Math.min(Math.max(anchor.x, margin), maxLeft)
  let top = anchor.y

  // If overflowing bottom, try flipping above the anchor first
  if (top + boxSize.height + margin > viewport.height) {
    const flippedTop = anchor.y - boxSize.height - 8
    top = flippedTop >= margin ? flippedTop : maxTop
  }

  top = Math.min(Math.max(top, margin), maxTop)

  return {
    left: Math.round(left),
    top: Math.round(top),
  }
}

/**
 * Resolves what each context menu action should target based on the current selection
 * and right-clicked line / cursor word.
 */
export function resolveContextMenuTarget(
  input: ResolveContextTargetInput
): ReaderContextTarget | null {
  const selectedText = input.selectedText.trim()
  const lineSentence = input.lineSentence.trim()
  const wordAtPoint = input.wordAtPoint.trim()

  const useSelection = Boolean(selectedText && input.selectionContainsPoint)

  if (useSelection) {
    const isMultiLine = Boolean(
      (input.selectionLineRange &&
        input.selectionLineRange.startLineIndex !== input.selectionLineRange.endLineIndex) ||
      /[\r\n]/.test(selectedText)
    )

    const contextRange: LineContextRange | null = input.selectionLineRange
      ? input.selectionLineRange
      : input.lineIndex !== null
        ? { startLineIndex: input.lineIndex, endLineIndex: input.lineIndex }
        : null

    return {
      hasSelection: true,
      translateText: selectedText,
      translateContext: !isMultiLine && lineSentence && selectedText !== lineSentence ? lineSentence : '',
      sentenceMode: 'custom',
      sentenceText: selectedText,
      lineIndex: input.lineIndex,
      contextRange,
      wordText: isMultiLine ? '' : selectedText,
      wordContext: isMultiLine ? selectedText : (lineSentence || selectedText),
      copyText: selectedText,
    }
  }

  if (lineSentence && input.lineIndex !== null) {
    return {
      hasSelection: false,
      translateText: lineSentence,
      translateContext: '',
      sentenceMode: 'line',
      sentenceText: lineSentence,
      lineIndex: input.lineIndex,
      contextRange: { startLineIndex: input.lineIndex, endLineIndex: input.lineIndex },
      wordText: wordAtPoint,
      wordContext: lineSentence,
      copyText: lineSentence,
    }
  }

  return null
}

/**
 * Reads the word directly under viewport coordinates (clientX, clientY) within an optional root element.
 * Verifies the click point actually hits the resolved character bounding box to avoid edge snapping.
 */
export function getWordAtViewportPoint(
  clientX: number,
  clientY: number,
  withinElement?: HTMLElement | null
): string {
  if (typeof document === 'undefined') return ''

  let node: Node | null = null
  let offset = 0

  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }

  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(clientX, clientY)
    if (range) {
      node = range.startContainer
      offset = range.startOffset
    }
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY)
    if (pos) {
      node = pos.offsetNode
      offset = pos.offset
    }
  }

  if (!node || node.nodeType !== Node.TEXT_NODE) return ''
  if (withinElement && !withinElement.contains(node)) return ''

  const text = node.textContent ?? ''
  if (!text) return ''

  const charIndex = offset >= text.length ? text.length - 1 : offset
  if (charIndex < 0 || charIndex >= text.length) return ''

  const charRange = document.createRange()
  charRange.setStart(node, charIndex)
  charRange.setEnd(node, charIndex + 1)
  const charRect = charRange.getBoundingClientRect()
  if (!isPointInRects({ x: clientX, y: clientY }, [charRect], 4)) {
    return ''
  }

  return extractWordAtOffset(text, charIndex)
}

/**
 * Copies text to the system clipboard with a textarea fallback for restricted webviews.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to legacy execCommand copy
  }

  if (typeof document === 'undefined') return false

  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  try {
    textarea.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    document.body.removeChild(textarea)
  }
}
