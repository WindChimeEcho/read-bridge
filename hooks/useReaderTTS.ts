'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReaderTTSEngine,
  type ReaderTTSState,
  buildChapterReadUnits,
  findUnitIndexForLine,
} from '@/services/tts'
import { registerExternalTTSStopper, stopAllSingleShotTTS } from '@/services/ttsService'
import { useTTSStore } from '@/store/useTTSStore'

interface UseReaderTTSOptions {
  bookId: string
  chapterIndex: number
  lines: string[]
  language?: string
  defaultStartLineIndex?: number | null
  scrollLineIntoSafeArea?: (
    lineIndex: number,
    bottomObstructionPx: number,
    topInsetPx?: number
  ) => void
  bottomObstructionPx?: number
  topInsetPx?: number
}

export function useReaderTTS({
  bookId,
  chapterIndex,
  lines,
  language,
  defaultStartLineIndex = null,
  scrollLineIntoSafeArea,
  bottomObstructionPx = 48,
  topInsetPx = 20,
}: UseReaderTTSOptions) {
  const ttsProvider = useTTSStore(state => state.ttsProvider)
  const ttsConfig = useTTSStore(state => state.ttsConfig)
  const autoScrollFollow = useTTSStore(state => state.ttsGlobalConfig.autoScrollFollow)
  const setActiveSpeedRatio = useTTSStore(state => state.setActiveSpeedRatio)
  const setTTSGlobalConfig = useTTSStore(state => state.setTTSGlobalConfig)

  const units = useMemo(
    () => buildChapterReadUnits(lines, language || 'en'),
    [lines, language]
  )

  const engineRef = useRef<ReaderTTSEngine | null>(null)
  if (!engineRef.current) {
    engineRef.current = new ReaderTTSEngine(ttsProvider, ttsConfig, {
      onBeforePlay: stopAllSingleShotTTS,
    })
  }

  const [engineState, setEngineState] = useState<ReaderTTSState>(() =>
    engineRef.current!.getState()
  )

  useEffect(() => {
    const engine = engineRef.current!
    engine.mount()
    const unsubState = engine.subscribe(setEngineState)
    const unsubStopper = registerExternalTTSStopper(() => {
      engine.stop()
    })

    return () => {
      unsubState()
      unsubStopper()
      engine.destroy()
      engineRef.current = null
    }
  }, [])

  useEffect(() => {
    engineRef.current?.setUnits(units)
  }, [units])

  useEffect(() => {
    engineRef.current?.updateConfig(ttsProvider, ttsConfig)
  }, [ttsProvider, ttsConfig])

  // Stop playback when switching books or chapters
  const prevChapterKeyRef = useRef(`${bookId}:${chapterIndex}`)
  useEffect(() => {
    const nextKey = `${bookId}:${chapterIndex}`
    if (prevChapterKeyRef.current !== nextKey) {
      prevChapterKeyRef.current = nextKey
      engineRef.current?.stop()
    }
  }, [bookId, chapterIndex])

  // Auto-scroll active sentence into safe viewport area
  const lastScrolledLineRef = useRef<number | null>(null)
  useEffect(() => {
    const lineIndex = engineState.activePrimaryLineIndex
    const isPlayingOrLoading =
      engineState.status === 'playing' || engineState.status === 'loading'

    if (!isPlayingOrLoading) {
      lastScrolledLineRef.current = null
      return
    }
    if (!autoScrollFollow || lineIndex === null || !scrollLineIntoSafeArea) {
      return
    }
    if (lastScrolledLineRef.current === lineIndex) {
      return
    }
    lastScrolledLineRef.current = lineIndex
    scrollLineIntoSafeArea(lineIndex, bottomObstructionPx, topInsetPx)
  }, [
    autoScrollFollow,
    bottomObstructionPx,
    engineState.activePrimaryLineIndex,
    engineState.status,
    scrollLineIntoSafeArea,
    topInsetPx,
  ])

  const activeLineSet = useMemo(
    () => new Set(engineState.activeLineIndices),
    [engineState.activeLineIndices]
  )

  const defaultStartLineRef = useRef(defaultStartLineIndex)
  defaultStartLineRef.current = defaultStartLineIndex

  const playFromLine = useCallback(async (lineIndex: number) => {
    const unitIndex = findUnitIndexForLine(units, lineIndex)
    if (unitIndex < 0) return
    await engineRef.current?.playFromUnit(unitIndex)
  }, [units])

  const togglePlayPause = useCallback(async () => {
    const engine = engineRef.current
    if (!engine) return
    const current = engine.getState()
    if (current.status === 'idle' || current.status === 'error') {
      const preferredLine = defaultStartLineRef.current
      if (preferredLine !== null && preferredLine >= 0) {
        const startUnit = findUnitIndexForLine(units, preferredLine)
        if (startUnit >= 0) {
          await engine.playFromUnit(startUnit)
          return
        }
      }
    }
    await engine.togglePlayPause()
  }, [units])

  const stop = useCallback(() => {
    engineRef.current?.stop()
  }, [])

  const prevUnit = useCallback(async () => {
    await engineRef.current?.prevUnit()
  }, [])

  const nextUnit = useCallback(async () => {
    await engineRef.current?.nextUnit()
  }, [])

  const setSpeed = useCallback((speedRatio: number) => {
    setActiveSpeedRatio(speedRatio)
    engineRef.current?.setSpeed(speedRatio)
  }, [setActiveSpeedRatio])

  const toggleAutoScrollFollow = useCallback(() => {
    setTTSGlobalConfig({ autoScrollFollow: !autoScrollFollow })
  }, [autoScrollFollow, setTTSGlobalConfig])

  return {
    ...engineState,
    autoScrollFollow,
    activeLineSet,
    hasUnits: units.length > 0,
    playFromLine,
    togglePlayPause,
    stop,
    prevUnit,
    nextUnit,
    setSpeed,
    toggleAutoScrollFollow,
  }
}
