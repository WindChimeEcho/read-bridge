export interface ReadUnitSpan {
  lineIndex: number
  startOffset: number
  endOffset: number
  unitStartOffset: number
  unitEndOffset: number
}

export interface ReadUnit {
  id: string
  text: string
  primaryLineIndex: number
  lineIndices: number[]
  spans: ReadUnitSpan[]
}

export interface TextRange {
  start: number
  end: number
}

const DEFAULT_MIN_CHUNK_CHARS = 80
const DEFAULT_MAX_CHUNK_CHARS = 350

const ABBREVIATION_ENDINGS = new Set([
  'mr.',
  'mrs.',
  'ms.',
  'dr.',
  'prof.',
  'sr.',
  'jr.',
  'st.',
  'vs.',
  'etc.',
  'e.g.',
  'i.e.',
  'u.s.',
  'u.k.',
  'no.',
  'fig.',
  'inc.',
  'ltd.',
  'dept.',
  'est.',
  'vol.',
  'pp.',
  'ed.',
])

function endsWithAbbreviation(text: string): boolean {
  const trimmed = text.trimEnd()
  if (!trimmed) return false
  const tokens = trimmed.split(/\s+/)
  const lastToken = tokens[tokens.length - 1]?.toLowerCase() ?? ''
  if (!lastToken) return false
  if (ABBREVIATION_ENDINGS.has(lastToken)) return true
  if (/^(?:[a-z]\.){2,}$/i.test(lastToken)) return true
  if (/^[a-z]\.$/i.test(lastToken) && tokens.length >= 2) return true
  return false
}

function trimRange(source: string, start: number, end: number): TextRange | null {
  let s = start
  let e = end
  while (s < e && /\s/.test(source[s])) s += 1
  while (e > s && /\s/.test(source[e - 1])) e -= 1
  return e > s ? { start: s, end: e } : null
}

function rawSegmentSentenceRanges(text: string, locale = 'en'): TextRange[] {
  if (!text.trim()) return []

  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      const segmenter = new Intl.Segmenter(locale || 'en', { granularity: 'sentence' })
      const ranges: TextRange[] = []
      for (const item of segmenter.segment(text)) {
        const trimmed = trimRange(text, item.index, item.index + item.segment.length)
        if (trimmed) ranges.push(trimmed)
      }
      if (ranges.length > 0) return ranges
    } catch {
      // Fallback below when locale is invalid or unsupported
    }
  }

  const regex = /[^.!?。！？]+(?:[.!?。！？]+[”’"'\)\]]*|$)/g
  const ranges: TextRange[] = []
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const trimmed = trimRange(text, match.index, match.index + match[0].length)
    if (trimmed) ranges.push(trimmed)
  }
  if (ranges.length > 0) return ranges

  const fallback = trimRange(text, 0, text.length)
  return fallback ? [fallback] : []
}

function splitLongRange(source: string, range: TextRange, maxChars: number): TextRange[] {
  if (range.end - range.start <= maxChars) {
    return [range]
  }

  const chunks: TextRange[] = []
  let cursor = range.start

  while (cursor < range.end) {
    while (cursor < range.end && /\s/.test(source[cursor])) cursor += 1
    if (cursor >= range.end) break

    if (range.end - cursor <= maxChars) {
      const tail = trimRange(source, cursor, range.end)
      if (tail) chunks.push(tail)
      break
    }

    const windowEnd = cursor + maxChars
    const minSearch = cursor + Math.max(Math.floor(maxChars * 0.45), 40)
    let splitAt = -1

    // Prefer clause punctuation near the end of the allowed window
    for (let i = windowEnd; i >= minSearch; i -= 1) {
      const ch = source[i - 1]
      if (
        ch === ';' ||
        ch === ':' ||
        ch === ',' ||
        ch === '—' ||
        ch === '，' ||
        ch === '；' ||
        ch === '、' ||
        ch === '。' ||
        ch === '！' ||
        ch === '？'
      ) {
        splitAt = i
        break
      }
    }

    // Fallback to whitespace boundary
    if (splitAt === -1) {
      for (let i = windowEnd; i >= minSearch; i -= 1) {
        if (/\s/.test(source[i - 1])) {
          splitAt = i
          break
        }
      }
    }

    if (splitAt === -1) {
      splitAt = windowEnd
    }

    const piece = trimRange(source, cursor, splitAt)
    if (piece) chunks.push(piece)
    cursor = splitAt
  }

  return chunks
}

export function segmentTextWithRanges(
  text: string,
  locale = 'en',
  options: { minChars?: number; maxChars?: number } = {}
): TextRange[] {
  const minChars = options.minChars ?? DEFAULT_MIN_CHUNK_CHARS
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHUNK_CHARS

  const rawRanges = rawSegmentSentenceRanges(text, locale)
  if (rawRanges.length === 0) return []

  // Step 1: Merge false splits caused by abbreviations using original source bounds
  const mergedAbbr: TextRange[] = []
  for (const r of rawRanges) {
    if (
      mergedAbbr.length > 0 &&
      endsWithAbbreviation(text.slice(mergedAbbr[mergedAbbr.length - 1].start, mergedAbbr[mergedAbbr.length - 1].end))
    ) {
      mergedAbbr[mergedAbbr.length - 1] = {
        start: mergedAbbr[mergedAbbr.length - 1].start,
        end: r.end,
      }
    } else {
      mergedAbbr.push(r)
    }
  }

  // Step 2: Split any individual sentence range exceeding maxChars
  const bounded = mergedAbbr.flatMap(r => splitLongRange(text, r, maxChars))

  // Step 3: Merge overly short adjacent ranges within maxChars while preserving exact source slices
  const normalized: TextRange[] = []
  for (const r of bounded) {
    if (normalized.length === 0) {
      normalized.push(r)
      continue
    }

    const prev = normalized[normalized.length - 1]
    const prevLen = prev.end - prev.start
    const curLen = r.end - r.start
    const combinedLen = r.end - prev.start
    if ((prevLen < minChars || curLen < minChars) && combinedLen <= maxChars) {
      normalized[normalized.length - 1] = { start: prev.start, end: r.end }
    } else {
      normalized.push(r)
    }
  }

  // Tail pass: fold tiny trailing range into previous when within maxChars
  if (normalized.length >= 2) {
    const last = normalized[normalized.length - 1]
    const prev = normalized[normalized.length - 2]
    if (last.end - last.start < minChars && last.end - prev.start <= maxChars) {
      normalized[normalized.length - 2] = { start: prev.start, end: last.end }
      normalized.pop()
    }
  }

  return normalized
}

export function segmentTextWithIntl(
  text: string,
  locale = 'en',
  options: { minChars?: number; maxChars?: number } = {}
): string[] {
  return segmentTextWithRanges(text, locale, options).map(r => text.slice(r.start, r.end))
}

export function buildChapterReadUnits(
  lines: string[],
  locale = 'en',
  options: { minChars?: number; maxChars?: number } = {}
): ReadUnit[] {
  const minChars = options.minChars ?? DEFAULT_MIN_CHUNK_CHARS
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHUNK_CHARS
  const units: ReadUnit[] = []

  // Keep each rendered sentence line as its own unit(s) so active highlight
  // strictly illuminates only the single line currently being read.
  // Lines exceeding maxChars are split intra-line using exact source offsets.
  lines.forEach((rawLine, lineIndex) => {
    const trimmedBounds = trimRange(rawLine, 0, rawLine.length)
    if (!trimmedBounds) return

    const trimmedLength = trimmedBounds.end - trimmedBounds.start
    if (trimmedLength <= maxChars) {
      const unitIndex = units.length
      units.push({
        id: `unit-${unitIndex}`,
        text: rawLine.slice(trimmedBounds.start, trimmedBounds.end),
        primaryLineIndex: lineIndex,
        lineIndices: [lineIndex],
        spans: [
          {
            lineIndex,
            startOffset: trimmedBounds.start,
            endOffset: trimmedBounds.end,
            unitStartOffset: 0,
            unitEndOffset: trimmedLength,
          },
        ],
      })
      return
    }

    const subRanges = segmentTextWithRanges(rawLine, locale, { minChars, maxChars })
    for (const r of subRanges) {
      const chunk = rawLine.slice(r.start, r.end)
      const unitIndex = units.length
      units.push({
        id: `unit-${unitIndex}`,
        text: chunk,
        primaryLineIndex: lineIndex,
        lineIndices: [lineIndex],
        spans: [
          {
            lineIndex,
            startOffset: r.start,
            endOffset: r.end,
            unitStartOffset: 0,
            unitEndOffset: chunk.length,
          },
        ],
      })
    }
  })

  return units
}

export function findUnitIndexForLine(units: ReadUnit[], lineIndex: number): number {
  if (units.length === 0) return -1

  const exactIdx = units.findIndex(unit => unit.lineIndices.includes(lineIndex))
  if (exactIdx !== -1) return exactIdx

  // If clicked on an empty spacer line, jump to the next non-empty unit after it
  const nextIdx = units.findIndex(unit => unit.primaryLineIndex >= lineIndex)
  return nextIdx !== -1 ? nextIdx : units.length - 1
}
