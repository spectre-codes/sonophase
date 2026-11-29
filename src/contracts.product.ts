import type { SecondaryReason } from './dsp/spectral/secondary'
import type { ReadoutAxis } from './contracts.v3'
import type { Region, Size, TimingOrigin, WindowSelection } from './types'

export const PRODUCT_CONTRACT = 'sonophase.product.v1' as const
export const ENGINE_VERSION = '0.3.0' as const
export type EngineVersion = '0.1.0' | '0.2.0' | typeof ENGINE_VERSION
export type UncertaintyMethod = 'CIRCULAR_BLOCK' | 'EXACT_TIME_OU' | 'NESTED_JOINT'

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
  readonly uncertaintyMethod?: UncertaintyMethod
  readonly systematicDeg: number | null
  readonly reason: string | null
}

export type Calibration =
  | { readonly mode: 'RS_NONE_BOUND_ONLY'; readonly maxReadoutMs?: number; readonly axis?: ReadoutAxis }
  | { readonly mode: 'RS_SUPPLIED_PARAMETER'; readonly readoutMs: number; readonly axis: ReadoutAxis;
      readonly cropSpanFraction?: number; readonly readoutStdMs?: number }
  | { readonly mode: 'RS_CALIBRATED_SINGLE_PHASE_STRIP'; readonly regionId: string;
      readonly axis: ReadoutAxis; readonly assumedConstantPhase: true }

export type PhaseMode = 'optical-baseband' | 'conditional-audio'

export interface PhasePair {
  readonly referenceRegionId: string
  readonly targetRegionId: string
  readonly mode?: PhaseMode
}

export type PhaseReason =
  | 'MISSING_PHASE_PROBE' | 'PHASE_CANDIDATE_UNAVAILABLE' | 'INCOMPATIBLE_PROBE_FREQUENCIES'
  | 'INCOMPATIBLE_PROBE_AXES' | 'PHASE_UNCERTAINTY_UNAVAILABLE' | 'PHASE_CALIBRATION_UNAVAILABLE'
  | 'INSUFFICIENT_PHASE_FRAMES'

export interface PhaseMeasurement {
  readonly pair: PhasePair
  readonly mode: PhaseMode
  readonly selection: 'explicit' | 'legacy-ab'
  readonly status: 'AVAILABLE' | 'WITHHELD'
  readonly reason: PhaseReason | null
  readonly referenceCandidateId: string | null
  readonly targetCandidateId: string | null
  readonly fittedFrequencyHz: number | null
  readonly sharedAxis: readonly [number, number] | null
  readonly aperture: boolean | null
  readonly exposureMs: number | null
  readonly readout: {
    readonly mode: Calibration['mode']
    readonly axis: 'x' | 'y'
    readonly applied: boolean
    readonly correctionDeg: number
    readonly systematicDeg: number | null
  } | null
}

export interface SecondaryOpticalSummary {
  readonly regionId: string
  readonly status: 'SUPPORTED' | 'DISCOVERY_ONLY'
  readonly reason: SecondaryReason | 'REPEATED_FRAMES_DETECTED' | null
  readonly originPtsUs: number | null
  readonly observedCount: number
  readonly discoveredHz: readonly [number, number] | null
  readonly noToneP: number | null
  readonly primaryOnlyP: number | null
  readonly jointBootstrapRetained: number
  readonly metricIds: readonly [string, string] | null
}

export interface AnalysisSettings {
  readonly window: WindowSelection
  readonly regions: readonly Region[]
  readonly spatialRegionId?: string
  readonly spatialCandidateId?: string
  /** Explicitly runs the slower, joint two-tone optical check for this probe. */
  readonly secondaryOpticalRegionId?: string
  /** null disables pair estimation. Omission retains legacy A/B compatibility. */
  readonly phasePair?: PhasePair | null
  readonly candidateFrequencyHz?: number
  readonly exposureMs?: number
  readonly audioChannel?: number
  readonly calibration?: Calibration
}

export interface AnalysisSummary {
  readonly contract: typeof PRODUCT_CONTRACT
  readonly version: EngineVersion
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
  readonly phase?: PhaseMeasurement | null
  readonly secondaryOptical?: SecondaryOpticalSummary
}

export interface ComparisonOptions {
  readonly acquisition?: 'independent' | 'unknown' | 'shared'
  readonly phaseReference?: 'common-oriented-axes' | 'unverified'
}

export type ComparisonFrequencyStatus = 'INFERENTIAL' | 'DESCRIPTIVE_ONLY' | 'UNAVAILABLE'
export type ComparisonPhaseStatus =
  | 'AVAILABLE' | 'PAIR_NOT_SELECTED' | 'PAIR_NOT_MATCHED' | 'PHASE_REFERENCE_UNVERIFIED'
  | 'ACQUISITION_UNVERIFIED' | 'INCOMPATIBLE_PHASE_CONVENTIONS' | 'PHASE_UNCERTAINTY_UNAVAILABLE'
  | 'SYSTEMATIC_BOUND_DOMINATES'

export type ComparisonReason =
  | 'SAME_SOURCE' | 'REGION_UNAVAILABLE' | 'TIMING_PROVENANCE_MISMATCH' | 'SAMPLING_ENVELOPE_MISMATCH'
  | 'ACQUISITION_UNVERIFIED' | 'UNCERTAINTY_UNAVAILABLE' | 'INCOMPATIBLE_FREQUENCY_INTERPRETATION'

export interface Comparison {
  readonly outcome: 'SHIFT_DETECTED' | 'NO_SIGNIFICANT_SHIFT' | 'INCOMPARABLE' | 'DESCRIPTIVE_ONLY'
  readonly differenceHz: number | null
  readonly interval95Hz: readonly [number, number] | null
  readonly phaseDifferenceDeg: number | null
  readonly phaseIntervalOffsets95Deg: readonly [number, number] | null
  readonly phaseSystematicDeg: number | null
  readonly beforeRevision: number
  readonly afterRevision: number
  readonly reasons: readonly string[]
  readonly regionId?: string
  readonly frequencyStatus?: ComparisonFrequencyStatus
  readonly phaseStatus?: ComparisonPhaseStatus
  readonly phasePair?: PhasePair | null
  readonly reasonCodes?: readonly ComparisonReason[]
  readonly acquisition?: NonNullable<ComparisonOptions['acquisition']>
  readonly phaseReference?: NonNullable<ComparisonOptions['phaseReference']>
}
