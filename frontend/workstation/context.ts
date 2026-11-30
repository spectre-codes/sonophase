import type { FrontendSession, DownloadData } from '../index'
import type { AnalysisSettings, ColorFrame, EngineSnapshot, Point, Slot } from '../../src/index'

export const views = [
  ['media', 'Media Import'], ['inspect', 'Precision Inspection'], ['reveal', 'Motion Reveal'],
  ['science', 'Scientific Analysis'], ['acoustic', 'Acoustic Intelligence'],
  ['compare', 'Comparison'], ['evidence', 'AI Intelligence & Evidence']
] as const

export type View = typeof views[number][0]
export interface MonitorOptions {
  readonly kind?: 'source' | 'amplified' | 'difference'
  readonly label?: string
  readonly interactive?: boolean
  readonly gainReadout?: boolean
}
export type AnalysisOptions = Partial<Omit<AnalysisSettings, 'regions' | 'window'>>
export interface Workbench {
  readonly session: FrontendSession
  readonly slot: Slot
  readonly view: View
  readonly snapshot: EngineSnapshot
  readonly gain: number
  readonly region: string | undefined
  readonly offsetUs: number
  readonly zoom: number
  readonly pan: Point
  frame(slot: Slot): ColorFrame | null
  monitor(slot: Slot, options?: MonitorOptions): HTMLElement
  analyze(slot?: Slot, options?: AnalysisOptions): Promise<void>
  seek(index: number, slot?: Slot): Promise<void>
  seekTime(ptsUs: number, slot?: Slot): Promise<void>
  selectSlot(slot: Slot): void
  selectRegion(region: string | undefined): void
  restoreHistory(id: string): Promise<void>
  navigate(view: View): void
  report(error: unknown): void
  refresh(): void
  pickMedia(slot?: Slot): void
  loadDemo(kind?: 'demonstration' | 'calibration'): Promise<void>
  thumbnail(slot: Slot, index: number): Promise<string>
  download(data: DownloadData): void
}
