'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  directTranslateInstructions,
  directTranslateMessages,
  simpleExplainInstructions,
  simpleExplainMessages,
} from '@/constants/prompt'
import { useTranslation } from '@/i18n/useTranslation'
import { generateAnalysis, getGenerationErrorMessage } from '@/services/ai/generate'
import { useLLMStore } from '@/store/useLLMStore'
import { useReadingLogStore } from '@/store/useReadingLogStore'
import { useStyleStore } from '@/store/useStyleStore'
import { resolveTranslateConfig } from '@/utils/llm'
import type { FloatingPoint } from '@/utils/readerContextMenu'

export type QuickPopupMode = 'translate' | 'explain'

export interface QuickTranslateParams {
  text: string
  contextSentence?: string
  anchor: FloatingPoint
  bookId?: string
  chapterIndex?: number
  chapterTitle?: string
  lineIndex?: number | null
}

interface ActiveRunParams extends QuickTranslateParams {
  mode: QuickPopupMode
}

export function useQuickTranslate() {
  const { t } = useTranslation()
  const {
    parseModel,
    parseThinking,
    translateModel,
    translateThinking,
    providers,
  } = useLLMStore()
  const language = useStyleStore(state => state.language)

  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<QuickPopupMode>('translate')
  const [sourceText, setSourceText] = useState('')
  const [contextSentence, setContextSentence] = useState('')
  const [anchor, setAnchor] = useState<FloatingPoint | null>(null)
  const [content, setContent] = useState('')
  const [reasoning, setReasoning] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const abortControllerRef = useRef<AbortController | null>(null)
  const requestIdRef = useRef(0)
  const lastParamsRef = useRef<ActiveRunParams | null>(null)

  const resolvedConfig = useMemo(
    () =>
      resolveTranslateConfig({
        providers,
        translateModel,
        translateThinking,
        parseModel,
        parseThinking,
      }),
    [providers, translateModel, translateThinking, parseModel, parseThinking]
  )

  const canRun = Boolean(resolvedConfig.model && resolvedConfig.provider)
  const activeModelName = resolvedConfig.model?.name ?? ''

  const abortCurrent = useCallback(() => {
    abortControllerRef.current?.abort()
    abortControllerRef.current = null
    requestIdRef.current += 1
  }, [])

  useEffect(() => {
    return () => {
      abortCurrent()
    }
  }, [abortCurrent])

  const runAction = useCallback(async (params: ActiveRunParams, isRetry = false) => {
    const trimmed = params.text.trim()
    if (!trimmed) return

    const trimmedContext = params.contextSentence?.trim() ?? ''
    lastParamsRef.current = {
      ...params,
      text: trimmed,
      contextSentence: trimmedContext,
    }

    if (!isRetry && params.bookId) {
      const chIndex = params.chapterIndex ?? 0
      void useReadingLogStore.getState().recordEvent({
        bookId: params.bookId,
        chapterIndex: chIndex,
        chapterTitle:
          params.chapterTitle ??
          useReadingLogStore.getState().getChapterTitle(params.bookId, chIndex),
        lineIndex: params.lineIndex ?? null,
        type: params.mode === 'explain' ? 'quick_explain' : 'quick_translate',
        source: 'context_menu',
        text: trimmed,
        contextSentence: trimmedContext,
      })
    }

    abortCurrent()
    const controller = new AbortController()
    abortControllerRef.current = controller
    const requestId = requestIdRef.current

    setOpen(true)
    setMode(params.mode)
    setSourceText(trimmed)
    setContextSentence(trimmedContext)
    setAnchor(params.anchor)
    setContent('')
    setReasoning('')
    setError(null)

    if (!resolvedConfig.model || !resolvedConfig.provider) {
      setLoading(false)
      setError(t('sider.noAnalysisModelSelected'))
      return
    }

    const locale = language === 'en' ? 'en' : 'zh'
    const isExplain = params.mode === 'explain'
    const outputType = isExplain ? 'MD' : 'TEXT'
    const instructions = isExplain
      ? simpleExplainInstructions(locale)
      : directTranslateInstructions(locale)
    const messages = isExplain
      ? simpleExplainMessages(trimmed, trimmedContext)
      : directTranslateMessages(trimmed, trimmedContext)

    setLoading(true)
    try {
      const response = await generateAnalysis({
        provider: resolvedConfig.provider,
        model: resolvedConfig.model,
        outputType,
        instructions,
        messages,
        thinking: resolvedConfig.thinking,
        abortSignal: controller.signal,
        onResult: result => {
          if (requestIdRef.current === requestId && (result.type === 'TEXT' || result.type === 'MD')) {
            setContent(result.content)
          }
        },
        onReasoning: nextReasoning => {
          if (requestIdRef.current === requestId) {
            setReasoning(nextReasoning)
          }
        },
      })

      if (
        requestIdRef.current === requestId &&
        !controller.signal.aborted &&
        (response.result.type === 'TEXT' || response.result.type === 'MD')
      ) {
        setContent(response.result.content)
        setReasoning(response.reasoning)
      }
    } catch (err) {
      if (!controller.signal.aborted && requestIdRef.current === requestId) {
        setError(getGenerationErrorMessage(err))
        console.error(isExplain ? 'Quick explanation failed:' : 'Quick translation failed:', err)
      }
    } finally {
      if (requestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [abortCurrent, language, resolvedConfig, t])

  const translate = useCallback((params: QuickTranslateParams) => {
    return runAction({ ...params, mode: 'translate' }, false)
  }, [runAction])

  const explain = useCallback((params: QuickTranslateParams) => {
    return runAction({ ...params, mode: 'explain' }, false)
  }, [runAction])

  const retry = useCallback(() => {
    if (!lastParamsRef.current) return
    void runAction(lastParamsRef.current, true)
  }, [runAction])

  const close = useCallback(() => {
    abortCurrent()
    setOpen(false)
    setLoading(false)
  }, [abortCurrent])

  return {
    open,
    mode,
    sourceText,
    contextSentence,
    anchor,
    content,
    translation: content,
    reasoning,
    loading,
    error,
    canRun,
    activeModelName,
    translate,
    explain,
    retry,
    close,
  }
}
