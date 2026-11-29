import type { ReadoutAxis } from './contracts.v3'
import type { Region, Size, TimingOrigin, WindowSelection } from './types'

export const PRODUCT_CONTRACT = 'sonophase.product.v1' as const
export const ENGINE_VERSION = '0.1.0' as const

export type Slot = 'before' | 'after'
export type MetricUnit = 'Hz' | 'deg' | 'analysis-px' | 'ratio'
export type MetricInterpretation = 'optical-baseband' | 'conditional-audio' | 'observed' | 'comparative'
export interface Metric {
  readonly id: string
  readonly kind: 'frequency' | 'peak-component' | 'relative-phase' | 'association' | 'frequency-shift'
  readonly region: string | null
  readonly value: number | null
  readonly unit: MetricUnit
  readonly interpretation: MetricInterpretation
  readonly interval95: readonly [number, number] | null
  readonly systematicDeg: number | null
  readonly reason: string | null
}

export type Calibration =
  | { readonly mode: 'RS_NONE_BOUND_ONLY'; readonly maxReadoutMs?: number; readonly axis?: ReadoutAxis }
  | { readonly mode: 'RS_SUPPLIED_PARAMETER'; readonly readoutMs: number; readonly axis: ReadoutAxis;
      readonly cropSpanFraction?: number; readonly readoutStdMs?: number }
  | { readonly mode: 'RS_CALIBRATED_SINGLE_PHASE_STRIP'; readonly regionId: string;
      readonly axis: ReadoutAxis; readonly assumedConstantPhase: true }

export interface AnalysisSettings {
  readonly window: WindowSelection
  readonly regions: readonly Region[]
  readonly spatialRegionId?: string
  readonly candidateFrequencyHz?: number
  readonly exposureMs?: number
  readonly audioChannel?: number
  readonly calibration?: Calibration
}

export interface AnalysisSummary {
  readonly contract: typeof PRODUCT_CONTRACT
  readonly version: typeof ENGINE_VERSION
  readonly mediaId: string
  readonly revision: number
  readonly status: 'ANALYZED' | 'STATIC_ONLY' | 'INSUFFICIENT_FRAMES'
  readonly settings: AnalysisSettings
  readonly size: Size
  readonly sourceSize?: Size
  /** Exact source PTS observed in this analysis window. */
  readonly timestampsUs?: readonly number[]
  readonly timing: TimingOrigin
  readonly frameCount: number
  readonly intervalUs: readonly [number, number]
  readonly metrics: readonly Metric[]
  readonly limitations: readonly string[]
  readonly stageMs: Readonly<Record<string, number>>
}

export interface Comparison {
  readonly outcome: 'SHIFT_DETECTED' | 'NO_SIGNIFICANT_SHIFT' | 'INCOMPARABLE'
  readonly differenceHz: number | null
  readonly interval95Hz: readonly [number, number] | null
  readonly phaseDifferenceDeg: number | null
  readonly phaseIntervalOffsets95Deg: readonly [number, number] | null
  readonly phaseSystematicDeg: number | null
  readonly beforeRevision: number
  readonly afterRevision: number
  readonly reasons: readonly string[]
}
