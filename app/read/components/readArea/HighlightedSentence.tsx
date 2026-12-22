'use client'

import React from 'react'
import type { ActiveWordRange } from '@/services/tts'

interface HighlightedSentenceProps {
  sentence: string
  lineIndex: number
  activeWordRange: ActiveWordRange | null
}

const HighlightedSentence = React.memo(({
  sentence,
  lineIndex,
  activeWordRange,
}: HighlightedSentenceProps) => {
  if (
    !activeWordRange ||
    activeWordRange.lineIndex !== lineIndex ||
    activeWordRange.endOffset <= activeWordRange.startOffset
  ) {
    return <>{sentence}</>
  }

  const start = Math.max(0, Math.min(activeWordRange.startOffset, sentence.length))
  const end = Math.max(start, Math.min(activeWordRange.endOffset, sentence.length))
  if (end <= start) {
    return <>{sentence}</>
  }

  const before = sentence.slice(0, start)
  const word = sentence.slice(start, end)
  const after = sentence.slice(end)

  return (
    <>
      {before}
      <mark className="rb-tts-word-active">{word}</mark>
      {after}
    </>
  )
})

HighlightedSentence.displayName = 'HighlightedSentence'

export default HighlightedSentence
