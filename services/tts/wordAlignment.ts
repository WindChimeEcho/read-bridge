import type { WordTimestamp } from '@/types/tts'
import type { ReadUnit } from './textChunker'

export interface AlignedWordTimestamp {
  word: string
  startTime: number
  endTime: number
  lineIndex: number
  startOffset: number
  endOffset: number
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

function mapUnitRangeToLineRange(
  unit: ReadUnit,
  unitStart: number,
  unitEnd: number
): { lineIndex: number; startOffset: number; endOffset: number } | null {
  for (const span of unit.spans) {
    if (unitStart >= span.unitStartOffset && unitStart < span.unitEndOffset) {
      const clampedEnd = Math.min(unitEnd, span.unitEndOffset)
      const localStart = span.startOffset + (unitStart - span.unitStartOffset)
      const localEnd = span.startOffset + (clampedEnd - span.unitStartOffset)
      return {
        lineIndex: span.lineIndex,
        startOffset: localStart,
        endOffset: Math.max(localStart, localEnd),
      }
    }
  }
  return null
}

export function alignTimestampsToUnit(
  unit: ReadUnit,
  timestamps: WordTimestamp[]
): AlignedWordTimestamp[] {
  if (!unit.text || timestamps.length === 0) return []

  const lowerText = unit.text.toLowerCase()
  const aligned: AlignedWordTimestamp[] = []
  let cursor = 0

  for (const ts of timestamps) {
    const rawWord = ts.word.trim()
    if (!rawWord) continue

    const candidates = [rawWord.toLowerCase()]
    const stripped = normalizeToken(rawWord)
    if (stripped && stripped !== candidates[0]) {
      candidates.push(stripped)
    }

    let matchStart = -1
    let matchLength = 0

    for (const candidate of candidates) {
      if (!candidate) continue
      let searchFrom = cursor
      while (searchFrom < lowerText.length) {
        const idx = lowerText.indexOf(candidate, searchFrom)
        if (idx === -1 || idx - cursor > 120) {
          break
        }
        // For short ASCII alphanumeric tokens (e.g. "a", "in"), avoid matching inside a larger word without skipping CJK text
        if (candidate.length <= 2 && /^[a-z0-9]+$/i.test(candidate)) {
          const prevChar = idx > 0 ? lowerText[idx - 1] : ''
          const nextChar = idx + candidate.length < lowerText.length ? lowerText[idx + candidate.length] : ''
          if ((prevChar && /[a-z0-9]/i.test(prevChar)) || (nextChar && /[a-z0-9]/i.test(nextChar))) {
            searchFrom = idx + 1
            continue
          }
        }
        matchStart = idx
        matchLength = candidate.length
        break
      }
      if (matchStart !== -1) break
    }

    if (matchStart === -1) {
      continue
    }

    const matchEnd = matchStart + matchLength
    cursor = matchEnd

    const mapped = mapUnitRangeToLineRange(unit, matchStart, matchEnd)
    if (!mapped) continue

    aligned.push({
      word: rawWord,
      startTime: ts.start_time,
      endTime: ts.end_time,
      lineIndex: mapped.lineIndex,
      startOffset: mapped.startOffset,
      endOffset: mapped.endOffset,
    })
  }

  return aligned
}

export function findActiveTimestampIndex(
  aligned: AlignedWordTimestamp[],
  currentTime: number,
  hintIndex = -1
): number {
  const len = aligned.length
  if (len === 0 || !Number.isFinite(currentTime)) return -1

  // Fast O(1) cursor check for sequential rAF playback ticks
  if (hintIndex >= 0 && hintIndex < len) {
    const current = aligned[hintIndex]
    if (currentTime >= current.startTime && currentTime <= current.endTime) {
      return hintIndex
    }
    const next = aligned[hintIndex + 1]
    if (next && currentTime >= next.startTime && currentTime <= next.endTime) {
      return hintIndex + 1
    }
    if (next && currentTime > current.endTime && currentTime < next.startTime) {
      return -1
    }
  }

  // O(log N) binary search fallback after seek or speed change
  let low = 0
  let high = len - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const item = aligned[mid]
    if (currentTime < item.startTime) {
      high = mid - 1
    } else if (currentTime > item.endTime) {
      low = mid + 1
    } else {
      return mid
    }
  }

  return -1
}
