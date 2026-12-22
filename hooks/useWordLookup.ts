'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { assemblePrompt, INPUT_PROMPT, OUTPUT_PROMPT } from '@/constants/prompt'
import { generateAnalysis, getGenerationErrorMessage } from '@/services/ai/generate'
import { findModelProvider } from '@/services/analysis/sentenceController'
import { createTTSController } from '@/services/ttsService'
import { useLLMStore } from '@/store/useLLMStore'
import { useOutputOptions } from '@/store/useOutputOptions'
import { useReaderSessionStore } from '@/store/useReaderSessionStore'
import { useReadingLogStore } from '@/store/useReadingLogStore'
import { useReadingProgressStore } from '@/store/useReadingProgress'
import { useTTSStore } from '@/store/useTTSStore'

export function useWordLookup(sentenceOverride?: string) {
  const { wordOptions, selectedWordId } = useOutputOptions()
  const { parseModel, parseThinking, providers } = useLLMStore()
  const { ttsProvider, ttsConfig, ttsGlobalConfig } = useTTSStore()
  const selectedWord = useReaderSessionStore(state => state.selectedWord)
  const selectedWordContext = useReaderSessionStore(state => state.selectedWordContext)
  const selectedWordLineIndex = useReaderSessionStore(state => state.selectedWordLineIndex)
  const selectedWordSource = useReaderSessionStore(state => state.selectedWordSource)
  const selectedSentenceText = useReaderSessionStore(state => state.selectedSentenceText)
  const wordLookupSeq = useReaderSessionStore(state => state.wordLookupSeq)
  const selectWordInSentence = useReaderSessionStore(state => state.selectWordInSentence)
  const clearWordSelection = useReaderSessionStore(state => state.clearWordSelection)
  const readingProgress = useReadingProgressStore(state => state.readingProgress)

  const effectiveSentence = sentenceOverride ?? selectedSentenceText

  const [wordDetails, setWordDetails] = useState('')
  const [wordReasoning, setWordReasoning] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isPlayingTTS, setIsPlayingTTS] = useState(false)

  const wordControllerRef = useRef<AbortController | null>(null)
  const wordRequestIdRef = useRef(0)
  const currentLookupKeyRef = useRef('')
  const hasErrorRef = useRef(false)
  const lastHandledSeqRef = useRef(0)

  const parseProvider = useMemo(
    () => findModelProvider(providers, parseModel),
    [providers, parseModel]
  )

  const wordOption = useMemo(() => (
    wordOptions.find(option => option.id === selectedWordId) ?? wordOptions[0] ?? {
      id: 'default-word-details',
      name: 'default',
      rulePrompt: INPUT_PROMPT.WORD_QUICK_LOOK,
    }
  ), [wordOptions, selectedWordId])

  const ttsController = useMemo(
    () => createTTSController(ttsProvider, ttsConfig),
    [ttsProvider, ttsConfig]
  )

  useEffect(() => {
    setIsPlayingTTS(ttsController.getStatus().isSpeaking)
    return ttsController.subscribeStatus(status => {
      setIsPlayingTTS(status.isSpeaking)
    })
  }, [ttsController])

  const abortWordLookup = useCallback(() => {
    wordControllerRef.current?.abort()
    wordControllerRef.current = null
    wordRequestIdRef.current += 1
  }, [])

  useEffect(() => {
    return () => {
      abortWordLookup()
    }
  }, [abortWordLookup])

  useEffect(() => {
    if (!selectedWord) {
      abortWordLookup()
      currentLookupKeyRef.current = ''
      hasErrorRef.current = false
      if (wordLookupSeq === 0) {
        lastHandledSeqRef.current = 0
      }
      setWordDetails('')
      setWordReasoning('')
      setLoading(false)
      setError(null)
    }
  }, [selectedWord, wordLookupSeq, abortWordLookup])

  const executeLookup = useCallback(async (targetWord: string, contextSentence: string) => {
    const trimmed = targetWord.trim()
    if (!trimmed) return

    const trimmedContext = contextSentence.trim()
    const lookupKey = JSON.stringify([
      trimmed,
      trimmedContext,
      parseProvider?.id ?? '',
      parseModel?.id ?? '',
      wordOption.id,
      wordOption.rulePrompt,
    ])

    if (ttsGlobalConfig.autoWordTTS) {
      void ttsController.speak(trimmed)
    }

    if (currentLookupKeyRef.current === lookupKey && !hasErrorRef.current) {
      return
    }

    if (readingProgress.bookId) {
      const chapterIndex = readingProgress.currentLocation.chapterIndex
      void useReadingLogStore.getState().recordEvent({
        bookId: readingProgress.bookId,
        chapterIndex,
        chapterTitle: useReadingLogStore.getState().getChapterTitle(readingProgress.bookId, chapterIndex),
        lineIndex: selectedWordLineIndex ?? readingProgress.currentLocation.lineIndex ?? null,
        type: 'word_lookup',
        source: selectedWordSource,
        text: trimmed,
        contextSentence: trimmedContext,
      })
    }

    abortWordLookup()
    const controller = new AbortController()
    wordControllerRef.current = controller
    const requestId = wordRequestIdRef.current

    if (!parseModel || !parseProvider) {
      currentLookupKeyRef.current = ''
      setWordDetails('')
      setWordReasoning('')
      setError(null)
      setLoading(false)
      return
    }

    currentLookupKeyRef.current = lookupKey
    hasErrorRef.current = false
    setWordDetails('')
    setWordReasoning('')
    setError(null)

    setLoading(true)
    try {
      await generateAnalysis({
        provider: parseProvider,
        model: parseModel,
        outputType: 'MD',
        instructions: assemblePrompt(wordOption.rulePrompt, OUTPUT_PROMPT.MD_WORD),
        messages: [{ role: 'user', content: `word: ${trimmed}\nsentence: ${trimmedContext}` }],
        thinking: parseThinking,
        abortSignal: controller.signal,
        onResult: result => {
          if (wordRequestIdRef.current === requestId && result.type === 'MD') {
            setWordDetails(result.content)
          }
        },
        onReasoning: reasoning => {
          if (wordRequestIdRef.current === requestId) {
            setWordReasoning(reasoning)
          }
        },
      })
    } catch (err) {
      if (!controller.signal.aborted && wordRequestIdRef.current === requestId) {
        hasErrorRef.current = true
        setError(getGenerationErrorMessage(err))
        console.error('Word analysis failed:', err)
      }
    } finally {
      if (wordRequestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [
    abortWordLookup,
    parseModel,
    parseProvider,
    parseThinking,
    readingProgress.bookId,
    readingProgress.currentLocation.chapterIndex,
    readingProgress.currentLocation.lineIndex,
    selectedWordLineIndex,
    selectedWordSource,
    ttsController,
    ttsGlobalConfig.autoWordTTS,
    wordOption.id,
    wordOption.rulePrompt,
  ])

  useEffect(() => {
    if (wordLookupSeq === 0 || !selectedWord) return
    if (lastHandledSeqRef.current === wordLookupSeq) return
    lastHandledSeqRef.current = wordLookupSeq

    const contextSentence = selectedWordContext || effectiveSentence
    void executeLookup(selectedWord, contextSentence)
    // Intentionally react to explicit word lookup sequence updates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wordLookupSeq])

  const lookupWord = useCallback((targetWord: string, contextOverride?: string) => {
    const trimmed = targetWord.trim()
    if (!trimmed) return
    selectWordInSentence(trimmed, contextOverride ?? effectiveSentence)
  }, [effectiveSentence, selectWordInSentence])

  const speakWord = useCallback((wordOverride?: string) => {
    const target = wordOverride ?? selectedWord
    if (!target) return
    void ttsController.speak(target)
  }, [selectedWord, ttsController])

  const stopTTS = useCallback(() => {
    void ttsController.stop()
  }, [ttsController])

  const clearWord = useCallback(() => {
    clearWordSelection()
  }, [clearWordSelection])

  return {
    word: selectedWord,
    wordDetails,
    wordReasoning,
    loading,
    error,
    isPlayingTTS,
    canRun: Boolean(parseModel && parseProvider),
    lookupWord,
    speakWord,
    stopTTS,
    clearWord,
  }
}
