'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ModelMessage } from 'ai'
import dayjs from 'dayjs'
import { useTranslation } from '@/i18n/useTranslation'
import { generateAnalysis } from '@/services/ai/generate'
import db from '@/services/DB'
import { notify } from '@/services/platform/notify'
import { resolveChatAnchor, stripReasoningTags } from '@/services/ReadingLogService'
import { useHistoryStore } from '@/store/useHistoryStore'
import { useLLMStore } from '@/store/useLLMStore'
import { getNewHistory, useOutputOptions } from '@/store/useOutputOptions'
import { useReaderSessionStore } from '@/store/useReaderSessionStore'
import { useReadingLogStore } from '@/store/useReadingLogStore'
import { useReadingProgressStore } from '@/store/useReadingProgress'
import type { LLMHistory } from '@/types/llm'
import type { ChatTurnStatus, ResolvedChatAnchor } from '@/types/readingLog'

interface ChatTurnLogContext {
  bookId: string
  chapterIndex: number
  chapterTitle: string
  question: string
  tags: string[]
  timestamp: number
  anchor: ResolvedChatAnchor
  viewportHintPromise?: Promise<number | undefined>
}

export function useChatSession() {
  const { t } = useTranslation()
  const { readingProgress } = useReadingProgressStore()
  const { selectedId, promptOptions, setSelectedId } = useOutputOptions()
  const {
    historys,
    setHistory: setStoreHistory,
    deleteHistory: deleteStoreHistory,
    updateHistory: updateStoreHistory,
    groupHistoryByTime,
  } = useHistoryStore()
  const { chatModel, chatThinking, providers } = useLLMStore()
  const chatQuotedSentence = useReaderSessionStore(state => state.chatQuotedSentence)
  const clearChatQuote = useReaderSessionStore(state => state.clearChatQuote)

  const effectiveSelectedPromptId = useMemo(() => (
    promptOptions.some(option => option.id === selectedId)
      ? selectedId
      : (promptOptions[0]?.id ?? '')
  ), [promptOptions, selectedId])

  const [history, setHistory] = useState<LLMHistory>(() => getNewHistory(promptOptions, effectiveSelectedPromptId))
  const [isGenerating, setIsGenerating] = useState(false)

  const historyRef = useRef(history)
  historyRef.current = history

  const abortControllerRef = useRef<AbortController | null>(null)
  const generationIdRef = useRef(0)

  const chatProvider = useMemo(() => (
    chatModel ? providers.find(provider => provider.id === chatModel.providerId) ?? null : null
  ), [chatModel, providers])

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort()
      generationIdRef.current += 1
    }
  }, [])

  const tagOptions = useMemo(() => [
    {
      label: t('sider.surroundingText'),
      value: 'base_context',
    },
    {
      label: t('sider.currentChapter'),
      value: 'current_chapter',
    },
  ], [t])

  const buildTagContext = useCallback((tags: string[]): ModelMessage[] => {
    const { sentenceChapters = [], currentLocation = { chapterIndex: 0, lineIndex: 0 } } = readingProgress
    const { chapterIndex = 0, lineIndex = 0 } = currentLocation
    const currentChapter = sentenceChapters[chapterIndex] || []
    const selectedLine = currentChapter[lineIndex]
    const finalContext: ModelMessage[] = []

    if (chatQuotedSentence) {
      finalContext.push({
        role: 'user',
        content: `I'm focusing on this quoted sentence:\n\n${chatQuotedSentence}`,
      })
      finalContext.push({
        role: 'assistant',
        content: 'I\'ve received the quoted sentence. Ready for your question.',
      })
    }

    if (currentChapter.length === 0) {
      return finalContext
    }

    const tagMessages = tags.map((tag): ModelMessage | null => {
      switch (tag) {
        case 'base_context': {
          if (tags.includes('current_chapter')) return null
          const bookContext = currentChapter
            .slice(Math.max(lineIndex - 20, 0), Math.min(lineIndex + 20, currentChapter.length))
            .join('\n\n')
          return {
            role: 'user',
            content: `I'm providing the following excerpt from a book as context:\n\n${bookContext}\n\nThe selected line is:\n\n${selectedLine}\n\nBased on this context, please answer: [user question]`,
          }
        }
        case 'current_chapter':
          return {
            role: 'user',
            content: `I'm providing the following excerpt from a book as context:\n\n${currentChapter.join('\n\n')}\n\nThe selected line is:\n\n${selectedLine}\n\nBased on this context, please answer: [user question]`,
          }
        default:
          return null
      }
    }).filter((item): item is ModelMessage => item !== null)

    tagMessages.forEach(ctx => {
      finalContext.push(ctx)
      finalContext.push({
        role: 'assistant',
        content: 'I\'ve received the context. Ready for your question.',
      })
    })

    return finalContext
  }, [chatQuotedSentence, readingProgress])

  const runChat = useCallback(async (
    nextHistory: LLMHistory,
    tags: string[],
    turnLogContext?: ChatTurnLogContext | null
  ) => {
    if (!chatModel || !chatProvider) throw new Error('Chat model is not configured')
    if (nextHistory.messages.length === 0) throw new Error('newHistory.messages is empty')

    setIsGenerating(true)

    abortControllerRef.current?.abort()
    const controller = new AbortController()
    abortControllerRef.current = controller
    const generationId = ++generationIdRef.current

    const tagContext = (tags.length > 0 || chatQuotedSentence) ? buildTagContext(tags) : []
    const messages: ModelMessage[] = [
      ...tagContext,
      ...nextHistory.messages.map((msg) => ({
        role: msg.role,
        content: msg.content,
      })),
    ]

    const assistantMessage = {
      role: 'assistant' as const,
      content: '',
      reasoningContent: '',
      timestamp: dayjs().unix(),
      name: chatModel.name,
    }
    let currentMessages = [...nextHistory.messages, assistantMessage]
    let content = ''
    let reasoning = ''
    let reasoningStartedAt: number | null = null
    let generationFinished = false
    let turnStatus: ChatTurnStatus = 'complete'

    const updateAssistantMessage = () => {
      if (generationIdRef.current !== generationId) return
      const thinkingTime = reasoningStartedAt && (content || generationFinished)
        ? Math.max(1, dayjs().unix() - reasoningStartedAt)
        : undefined
      currentMessages = [
        ...currentMessages.slice(0, -1),
        { ...assistantMessage, content, reasoningContent: reasoning, thinkingTime },
      ]
      setHistory(current => ({ ...current, messages: currentMessages }))
    }

    try {
      setHistory(current => ({ ...current, messages: currentMessages }))
      const response = await generateAnalysis({
        provider: chatProvider,
        model: chatModel,
        outputType: 'MD',
        instructions: nextHistory.prompt,
        messages,
        thinking: chatThinking,
        abortSignal: controller.signal,
        onResult: result => {
          if (result.type !== 'MD') return
          content = result.content
          updateAssistantMessage()
        },
        onReasoning: value => {
          if (reasoningStartedAt === null) reasoningStartedAt = dayjs().unix()
          reasoning = value
          updateAssistantMessage()
        },
      })
      if (response.result.type === 'MD' && response.result.content) {
        content = response.result.content
      }
    } catch (error) {
      if (controller.signal.aborted) {
        turnStatus = 'aborted'
      } else {
        turnStatus = 'error'
        console.error('Chat generation error:', error)
        notify.error('聊天生成出错')
      }
    } finally {
      if (controller.signal.aborted) {
        turnStatus = 'aborted'
      }

      if (turnLogContext && turnLogContext.bookId && turnLogContext.question) {
        const finalStatus = turnStatus
        const finalAnswer = stripReasoningTags(content).trim()
        const finalModelName = chatModel.name
        void (async () => {
          const viewportLineHint = turnLogContext.viewportHintPromise
            ? await turnLogContext.viewportHintPromise
            : undefined
          await useReadingLogStore.getState().recordEvent({
            bookId: turnLogContext.bookId,
            chapterIndex: turnLogContext.chapterIndex,
            chapterTitle: turnLogContext.chapterTitle,
            lineIndex: turnLogContext.anchor.lineIndex,
            type: 'chat_question',
            source: 'chat',
            text: turnLogContext.question,
            contextSentence: turnLogContext.anchor.contextSentence,
            detail: turnLogContext.tags.length > 0 ? turnLogContext.tags.join(',') : undefined,
            timestamp: turnLogContext.timestamp,
            chatSessionId: nextHistory.id,
            anchorScope: turnLogContext.anchor.anchorScope,
            quotedText: turnLogContext.anchor.quotedText,
            viewportLineHint,
            answer: finalAnswer,
            modelName: finalModelName,
            tags: turnLogContext.tags.length > 0 ? turnLogContext.tags : undefined,
            status: finalStatus,
          })
        })()
      }

      if (generationIdRef.current !== generationId) return
      generationFinished = true
      if (controller.signal.aborted) {
        notify.info('已中断聊天生成')
      }
      updateAssistantMessage()
      const completedHistory: LLMHistory = {
        ...nextHistory,
        messages: currentMessages,
      }
      setHistory(completedHistory)
      setStoreHistory(completedHistory)
      setIsGenerating(false)
      abortControllerRef.current = null
    }
  }, [buildTagContext, chatModel, chatProvider, chatQuotedSentence, chatThinking, setStoreHistory])

  const sendMessage = useCallback(async (input: string, tags: string[] = []) => {
    if (input.length === 0) return
    if (!chatModel || !chatProvider) {
      notify.warning('请在设置中选择聊天模型')
      return
    }

    const trimmedInput = input.trim()
    let turnLogContext: ChatTurnLogContext | null = null
    if (trimmedInput && readingProgress.bookId) {
      const chapterIndex = readingProgress.currentLocation.chapterIndex ?? 0
      const sessionState = useReaderSessionStore.getState()
      const chapterLines = readingProgress.sentenceChapters[chapterIndex] ?? []
      const anchor = resolveChatAnchor({
        chatQuotedSentence: sessionState.chatQuotedSentence,
        selectedLineIndex: sessionState.selectedLineIndex,
        selectedSentenceText: sessionState.selectedSentenceText,
        chapterLines,
      })

      const viewportHintPromise =
        anchor.anchorScope === 'chapter'
          ? db
              .getReadingProgress(readingProgress.bookId)
              .then(progress => {
                if (
                  progress &&
                  progress.currentLocation.chapterIndex === chapterIndex &&
                  Number.isInteger(progress.currentLocation.lineIndex) &&
                  progress.currentLocation.lineIndex >= 0
                ) {
                  return progress.currentLocation.lineIndex
                }
                return undefined
              })
              .catch(() => undefined)
          : undefined

      turnLogContext = {
        bookId: readingProgress.bookId,
        chapterIndex,
        chapterTitle: useReadingLogStore.getState().getChapterTitle(readingProgress.bookId, chapterIndex),
        question: trimmedInput,
        tags: [...tags],
        timestamp: Date.now(),
        anchor,
        viewportHintPromise,
      }
    }

    const baseHistory = historyRef.current
    const nextHistory: LLMHistory = {
      ...baseHistory,
      title: input.length > 10 ? `${input.slice(0, 10)}...` : input,
      messages: [
        ...baseHistory.messages,
        { role: 'user', content: input, timestamp: dayjs().unix() },
      ],
    }

    setHistory(nextHistory)
    await runChat(nextHistory, tags, turnLogContext)
  }, [chatModel, chatProvider, readingProgress, runChat])

  const stopGeneration = useCallback(() => {
    abortControllerRef.current?.abort()
  }, [])

  const newChat = useCallback(() => {
    abortControllerRef.current?.abort()
    generationIdRef.current += 1
    setIsGenerating(false)
    const fresh = getNewHistory(promptOptions, effectiveSelectedPromptId)
    setHistory(fresh)
    setStoreHistory(null)
  }, [promptOptions, effectiveSelectedPromptId, setStoreHistory])

  const selectHistory = useCallback((id: string) => {
    const selectedHistory = historys.find(item => item.id === id)
    if (!selectedHistory) return
    abortControllerRef.current?.abort()
    generationIdRef.current += 1
    setIsGenerating(false)
    setHistory(selectedHistory)
    setStoreHistory(selectedHistory)
  }, [historys, setStoreHistory])

  const deleteHistory = useCallback((item: LLMHistory) => {
    deleteStoreHistory(item)
    if (historyRef.current.id === item.id) {
      abortControllerRef.current?.abort()
      generationIdRef.current += 1
      setIsGenerating(false)
      const fresh = getNewHistory(promptOptions, effectiveSelectedPromptId)
      setHistory(fresh)
      setStoreHistory(null)
    }
  }, [deleteStoreHistory, promptOptions, effectiveSelectedPromptId, setStoreHistory])

  const renameHistory = useCallback((item: LLMHistory, title: string) => {
    const updated = { ...item, title }
    updateStoreHistory(updated)
    if (historyRef.current.id === item.id) {
      setHistory(updated)
    }
  }, [updateStoreHistory])

  const changePrompt = useCallback((id: string) => {
    const promptItem = promptOptions.find(option => option.id === id)
    if (!promptItem) return
    const prompt = promptItem.prompt || ''
    setSelectedId(id)
    setHistory(prev => (prev.prompt === prompt ? prev : { ...prev, prompt }))
  }, [promptOptions, setSelectedId])

  return {
    history,
    historyList: historys,
    groupedHistory: groupHistoryByTime(),
    isGenerating,
    selectedPromptId: effectiveSelectedPromptId,
    promptOptions,
    tagOptions,
    quotedSentence: chatQuotedSentence,
    canChat: Boolean(chatModel && chatProvider),
    sendMessage,
    stopGeneration,
    newChat,
    selectHistory,
    deleteHistory,
    renameHistory,
    changePrompt,
    clearQuote: clearChatQuote,
  }
}
