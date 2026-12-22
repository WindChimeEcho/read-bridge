import { create } from 'zustand'
import type { ReaderTTSStatus } from '@/services/tts'

export interface ReaderTTSBridgeActions {
  togglePlayPause: () => void
  stop: () => void
  prevUnit: () => void
  nextUnit: () => void
  setSpeed: (rate: number) => void
  toggleAutoScrollFollow: () => void
}

export interface ReaderTTSBridgeState {
  ownerId: string | null
  mounted: boolean
  status: ReaderTTSStatus
  hasUnits: boolean
  currentUnitIndex: number
  totalUnits: number
  speedRatio: number
  autoScrollFollow: boolean
  errorMessage: string | null
  isLocalNetworkAccessHint: boolean
  actions: ReaderTTSBridgeActions | null
  sync: (
    ownerId: string,
    snapshot: Omit<ReaderTTSBridgeState, 'ownerId' | 'mounted' | 'sync' | 'reset'>
  ) => void
  reset: (ownerId?: string) => void
}

const INITIAL_SNAPSHOT = {
  ownerId: null as string | null,
  mounted: false,
  status: 'idle' as ReaderTTSStatus,
  hasUnits: false,
  currentUnitIndex: -1,
  totalUnits: 0,
  speedRatio: 1.0,
  autoScrollFollow: true,
  errorMessage: null as string | null,
  isLocalNetworkAccessHint: false,
  actions: null as ReaderTTSBridgeActions | null,
}

export const useReaderTTSBridgeStore = create<ReaderTTSBridgeState>((set, get) => ({
  ...INITIAL_SNAPSHOT,
  sync: (ownerId, snapshot) => set({ ownerId, mounted: true, ...snapshot }),
  reset: ownerId => {
    if (ownerId && get().ownerId !== ownerId) return
    set({ ...INITIAL_SNAPSHOT })
  },
}))
