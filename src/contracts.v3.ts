/**
 * SONOPHASE v3.0 — Authoritative Core Interface & Headless Presentation Contracts.
 * Supersedes:
 *   - PhaseWitness/src/contracts.ts
 *   - FRONTIER_RESEARCH_OUTPUT/implementation-specifications/contracts.v2.ts
 *
 * UI/UX Boundary: OWNER_RESERVED_NOT_DESIGNED.
 * Zero layout coordinates, CSS tokens, colors, palettes, or visual styling belong in this file.
 */

export const UI_UX_STATUS = 'OWNER_RESERVED_NOT_DESIGNED' as const;

export type AnalysisProvenance =
  | 'DETERMINISTIC_SYNTHETIC_FIXTURE'
  | 'DETERMINISTIC_LOCAL_FILE'
  | 'DETERMINISTIC_LIVE_CAPTURE';

export type AiSdkMode =
  | 'only_on_device'
  | 'prefer_on_device'
  | 'prefer_in_cloud'
  | 'only_in_cloud';

/** Matches official @firebase/ai InferenceSource enum values exactly (lowercase snake_case). */
export type SdkInferenceSource = 'on_device' | 'in_cloud';

export type AiExecutionStatus =
  | 'NOT_REQUESTED'
  | 'VERIFIED_ON_DEVICE'
  | 'VERIFIED_IN_CLOUD'
  | 'FALLBACK_DETERMINISTIC'
  | 'REJECTED_BY_CLAIM_VERIFIER'
  | 'UNAVAILABLE_LOCAL_API'
  | 'CONSENT_DECLINED'
  | 'ERROR';

export interface AiInferenceProvenance {
  status: AiExecutionStatus;
  requestedMode: AiSdkMode | null;
  rawSdkInferenceSource: SdkInferenceSource | null;
  sdkVersion: string | null;
  modelId: string | null;
  networkBytesSent: number;
  rejectionCode: string | null;
  note: string | null;
}

export type AdmissionErrorCode =
  | 'FILE_EMPTY_OR_TOO_LARGE'
  | 'UNSUPPORTED_CONTAINER'
  | 'NO_VIDEO_TRACK'
  | 'UNSUPPORTED_VIDEO_CODEC'
  | 'CODED_DIMENSIONS_EXCEED_LIMIT'
  | 'DECODE_FAILED'
  | 'INSUFFICIENT_FRAMES'
  | 'INVALID_PTS_MONOTONICITY'
  | 'REPEATED_FRAMES_DETECTED';

export type OrientationDeg = '0' | '90' | '180' | '270';

export interface MediaAdmissionReport {
  admitted: boolean;
  errorCode: AdmissionErrorCode | null;
  errorDetail: string | null;
  containerFormat: string | null;
  videoCodec: string | null;
  videoDecoderSupported: boolean | null;
  audioCodec: string | null;
  audioDecoderSupported: boolean | null;
  audioFallbackUsed: 'NONE' | 'WEBAUDIO_DECODE' | 'NO_AUDIO';
  codedWidth: number;
  codedHeight: number;
  visibleRect: { x: number; y: number; width: number; height: number } | null;
  orientationDeg: OrientationDeg;
  isFlipped: boolean;
  editListStartOffsetUs: number | null;
  vfrDiagnostics: {
    nominalPeriodUs: number | null;
    durationUs: number | null;
    maxIntervalErrorFraction: number | null;
    maxGridDriftFrames: number | null;
    isUniformGrid: boolean;
    vfrModeReason: string | null;
  };
  frameCount: number;
  truncatedByFrameCap: boolean;
}

export type RollingShutterMode =
  | 'RS_NONE_BOUND_ONLY'
  | 'RS_SUPPLIED_PARAMETER'
  | 'RS_CALIBRATED_SINGLE_PHASE_STRIP';

export type ReadoutAxis = '+y' | '-y' | '+x' | '-x';

export interface SensorCalibrationMeta {
  rollingShutterMode: RollingShutterMode;
  readoutDurationMs: number | null;
  readoutStdMs: number | null;
  readoutAxis: ReadoutAxis | null;
  sensorCropSpanFraction: number | null;
  exposureDurationMs: number | null;
  maxAssumedReadoutMs: number;
  stripPatchBounds?: { xMin: number; xMax: number; yMin: number; yMax: number } | null;
  calibrationNote: string | null;
}

/**
 * Decoded, oriented, privacy-sanitized A/V batch.
 * Strictly NO ground-truth frequencies, phases, or sensor secrets may ever enter this type.
 */
export interface MediaAVBatchV3 {
  clipId: string;
  clipBasename: string;
  contentHashHex: string;
  provenance: AnalysisProvenance;
  admission: MediaAdmissionReport;
  sourceToAnalysis: {
    scaleX: number;
    scaleY: number;
    offsetX: number;
    offsetY: number;
  };
  analysisWidth: number;
  analysisHeight: number;
  frameCount: number;
  /** Strictly increasing integer microseconds (length = frameCount). */
  timestampsUs: Float64Array;
  /** Oriented 8-bit luma buffer (length = frameCount * analysisWidth * analysisHeight). */
  lumaPixels: Uint8Array;
  /** Native-rate mono float32 PCM, or null if silent / absent / unsupported audio codec. */
  audioPcm: Float32Array | null;
  audioSampleRateHz: number | null;
  audioStartPtsUs: number | null;
}

export interface ProbeAnchorSpecV3 {
  id: 'A' | 'B' | 'R';
  /** Normalized center [0, 1] in oriented analysis frame coordinates. */
  centerX: number;
  centerY: number;
  /** Integer half-extent in analysis pixels (>= 4). */
  radiusX: number;
  radiusY: number;
}

export type TrackingMode = '2D_FULL' | '1D_APERTURE_NORMAL' | 'INVALID';

export interface ProbeVectorTrace2D {
  id: 'A' | 'B';
  timestampsUs: Float64Array;
  /** Projected 2D displacement in analysis pixels (NaN when valid[k] === 0). */
  dxPx: Float64Array;
  dyPx: Float64Array;
  valid: Uint8Array;
  trackingMode: TrackingMode;
  principalAxisUnit: [number, number] | null;
  conditionRatio: number;
  meanResidualRmsPx: number;
  usableFrames: number;
  reasons: (string | null)[];
}

export interface StabilizationResultV3 {
  mode: 'OFF' | 'CORRECTED' | 'REJECTED';
  dxPx: Float64Array | null;
  dyPx: Float64Array | null;
  usableFrames: number;
  maxHalfDisagreementPx: number | null;
  rmsHalfDisagreementPx: number | null;
  rejectionReason: 'STATIC_ANCHOR_CONTAMINATED' | 'ANCHOR_OVERLAPS_PROBE' | 'LOW_TEXTURE_CONTRAST' | 'ANCHOR_TRACKING_FAILED' | null;
}

export type AliasResolutionStatus =
  | 'SUB_NYQUIST_RESOLVED'
  | 'AUDIO_GUIDED_SUPER_NYQUIST_LOCKED'
  | 'CONDITIONAL_STATIONARY_TONE_MATCH'
  | 'AMBIGUOUS_ALIAS_CANDIDATES'
  | 'OPTICAL_AUDIO_MISMATCH'
  | 'ABSTAINED';

export type AbstentionCodeV3 =
  | 'LOW_TEXTURE_CONTRAST'
  | 'INSUFFICIENT_USABLE_FRAMES'
  | 'EXPOSURE_NULL_PROXIMITY'
  | 'STROBOSCOPIC_DC_LOCK'
  | 'AMBIGUOUS_ALIAS_CANDIDATES'
  | 'OPTICAL_AUDIO_MISMATCH'
  | 'SURROGATE_NOISE_REJECTED'
  | 'PHASE_UNCERTAINTY_TOO_WIDE'
  | 'STATIC_ANCHOR_CONTAMINATED'
  | 'INSUFFICIENT_SPAN_FOR_RS_FIT'
  | 'RS_CALIBRATION_AMBIGUOUS_OR_NONLINEAR'
  | 'SINGULAR_TONE_BASIS';

export interface FrequencyCandidateV3 {
  candidateId: string;
  frequencyHz: number;
  source: 'OPTICAL_BASEBAND' | 'AUDIO_PSD' | 'ACTIVE_EXCITER';
  nyquistZoneIndex: number;
  carrierMultipleM: number;
  sidebandSignS: 1 | -1;
  foldedBasebandHz: number;
  audioSnrDb: number | null;
  opticalFitSnrDb: number | null;
  surrogateNullPValue: number | null;
  exposureMtfFactor: number | null;
  stroboscopicLocked: boolean;
  resolutionStatus: AliasResolutionStatus;
  abstentionReason: AbstentionCodeV3 | null;
}

export type CoherenceRegime =
  | 'MODULATED_WELCH_MSC'
  | 'STATIONARY_TONE_FREQUENCY_MATCH_ONLY'
  | 'NO_AUDIO';

export interface NodalContourSegmentV3 {
  pointsNorm: Array<{ xNorm: number; yNorm: number }>;
  flankingLobePhaseDiffDeg: number;
  minFlankingAmplitudePx: number;
}

export interface SpatialLockInFieldV3 {
  candidateId: string;
  frequencyHz: number;
  width: number;
  height: number;
  /** 2D complex displacement phasor field in analysis-px (length = width * height). */
  uxRealPx: Float32Array;
  uxImagPx: Float32Array;
  uyRealPx: Float32Array;
  uyImagPx: Float32Array;
  /** Dominant eigenvector unit direction at each pixel (2 interleaved floats per px) or scalar projection amplitude. */
  projectedAmpPx: Float32Array;
  projectedPhaseRad: Float32Array;
  coherenceRegime: CoherenceRegime;
  /** Narrowband Welch MSC in [0, 1], or null if STATIONARY_TONE_FREQUENCY_MATCH_ONLY or NO_AUDIO. */
  coherenceMap: Float32Array | null;
  /** Theoretical finite-segment Goodman 99% null threshold 1 - 0.01^(1/(K-1)). */
  coherenceNullThreshold99: number | null;
  coherenceSegmentCountK: number | null;
  validMask: Uint8Array;
  nodalContours: NodalContourSegmentV3[];
  rollingShutterDeskewApplied: boolean;
  rollingShutterPhaseBoundDeg: number | null;
  maxSafeMagnificationGain: number;
}

export interface InterProbePhaseMeasurementV3 {
  relativePhaseDeg: number | null;
  bootstrapCi95HalfWidthDeg: number | null;
  circularConcentrationR: number | null;
  bootstrapReplicates: number;
  bootstrapBlockLen: number;
  rollingShutterSystematicBoundDeg: number | null;
  combinedUncertaintyNote: string;
  abstentionCode: AbstentionCodeV3 | null;
}

export interface TakeAnalysisResultV3 {
  revision: number;
  clipId: string;
  clipBasename: string;
  provenance: AnalysisProvenance;
  sensorCalibration: SensorCalibrationMeta;
  stabilization: StabilizationResultV3;
  probes: ProbeVectorTrace2D[];
  candidates: FrequencyCandidateV3[];
  activeCandidateId: string | null;
  spatialField: SpatialLockInFieldV3 | null;
  interProbePhase: InterProbePhaseMeasurementV3;
  solveDurationMs: number;
}

export interface TwoTakeComparisonV3 {
  takeBeforeId: string;
  takeAfterId: string;
  compatible: boolean;
  incompatibilityReasons: string[];
  candidateBeforeHz: number | null;
  candidateAfterHz: number | null;
  deltaFrequencyHz: number | null;
  deltaCi95Hz: number | null;
  outcome: 'SHIFT_DETECTED' | 'NO_SIGNIFICANT_SHIFT' | 'INCOMPARABLE';
  hypothesisConsistency: {
    resonanceConsistent: 'CONSISTENT_WITH' | 'INCONSISTENT_WITH' | 'AMBIGUOUS';
    fixedForcingOrFlickerConsistent: 'CONSISTENT_WITH' | 'INCONSISTENT_WITH' | 'AMBIGUOUS';
    basisNote: string;
  };
}

export type MetricUnitV3 = 'Hz' | 'deg' | 'analysis-px' | 'ms' | 'us' | 'dB' | 'unitless' | 'ratio';

export interface MetricEntryV3 {
  metricId: string;
  label: string;
  value: number | null;
  unit: MetricUnitV3;
  uncertaintyHalfWidth: number | null;
  valid: boolean;
  abstentionCode: AbstentionCodeV3 | null;
}

/**
 * Zero-image, <= 1536 byte summary eligible for optional Cloud AI inspection after user consent.
 */
export interface EvidenceSummaryV3 {
  schemaVersion: 'sonophase.evidence.v3';
  clipBasename: string;
  provenance: AnalysisProvenance;
  nominalFps: number;
  frameCount: number;
  resolutionStatus: AliasResolutionStatus;
  coherenceRegime: CoherenceRegime;
  rollingShutterMode: RollingShutterMode;
  metrics: Record<string, MetricEntryV3>;
  activeAbstentions: AbstentionCodeV3[];
  comparisonOutcome: TwoTakeComparisonV3['outcome'] | null;
}

export interface SessionEvidenceExportV3 {
  schemaVersion: 'sonophase.evidence.v3';
  exportedAtIso: string;
  engineVersions: {
    media: string;
    tracking: string;
    lockin: string;
    coherence: string;
    uq: string;
    claimVerifier: string;
  };
  units: {
    frequency: 'Hz';
    phase: 'deg';
    displacement: 'analysis-px';
    timestamp: 'us';
    readout: 'ms';
  };
  takes: {
    before: Omit<TakeAnalysisResultV3, 'spatialField' | 'probes'> & {
      spatialSummary: {
        width: number;
        height: number;
        validPixelCount: number;
        coherenceRegime: CoherenceRegime;
        nodalContourCount: number;
      } | null;
      probeSummaries: Array<{
        id: 'A' | 'B';
        trackingMode: TrackingMode;
        conditionRatio: number;
        usableFrames: number;
      }>;
    } | null;
    after: unknown | null;
  };
  comparison: TwoTakeComparisonV3 | null;
  aiProvenance: AiInferenceProvenance;
  limitations: string[];
}

export interface MagnifiedFrameOutputV3 {
  frameIndex: number;
  timestampUs: number;
  width: number;
  height: number;
  requestedGain: number;
  effectiveGain: number;
  rawLuma: Uint8Array;
  magnifiedLuma: Uint8Array;
  supportedMask: Uint8Array;
}

export interface AccessibilityStateAnnouncements {
  analysisStatusText: string;
  abstentionAlertText: string | null;
  aiProvenanceText: string;
  playbackStatusText: string;
}

export type HeadlessEngineEvent =
  | { type: 'STATE_CHANGED'; state: HeadlessEngineSnapshotV3 }
  | { type: 'JOB_PROGRESS'; jobId: number; stage: string; progress01: number }
  | { type: 'FRAME_READY'; frame: MagnifiedFrameOutputV3 }
  | { type: 'ERROR'; code: string; message: string };

export interface HeadlessEngineSnapshotV3 {
  uiUxStatus: typeof UI_UX_STATUS;
  activeJobId: number;
  takesLoaded: { beforeClipId: string | null; afterClipId: string | null };
  beforeAnalysis: TakeAnalysisResultV3 | null;
  afterAnalysis: TakeAnalysisResultV3 | null;
  comparison: TwoTakeComparisonV3 | null;
  evidenceSummary: EvidenceSummaryV3 | null;
  aiProvenance: AiInferenceProvenance;
  announcements: AccessibilityStateAnnouncements;
}

/**
 * Pure presentation-agnostic integration seam for future owner-designed UI.
 */
export interface HeadlessFrontendSeamV3 {
  subscribe(listener: (event: HeadlessEngineEvent) => void): () => void;
  getSnapshot(): HeadlessEngineSnapshotV3;
  loadFile(slot: 'before' | 'after', file: Blob): Promise<MediaAdmissionReport>;
  loadSyntheticPreset(slot: 'before' | 'after', presetId: string): Promise<void>;
  setProbes(slot: 'before' | 'after', probes: ProbeAnchorSpecV3[]): Promise<void>;
  selectCandidateFrequency(slot: 'before' | 'after', candidateId: string): Promise<void>;
  setRollingShutterCalibration(slot: 'before' | 'after', calibration: SensorCalibrationMeta): Promise<void>;
  requestMagnifiedFrame(slot: 'before' | 'after', frameIndex: number, gain: number): Promise<MagnifiedFrameOutputV3>;
  compareTakes(): Promise<TwoTakeComparisonV3>;
  requestLocalAiContext(mode: 'only_on_device' | 'prefer_on_device'): Promise<AiInferenceProvenance>;
  previewCloudPayload(): { bytes: number; payloadJson: string } | null;
  confirmCloudAiSynthesis(userConsented: boolean): Promise<AiInferenceProvenance>;
  exportEvidence(): SessionEvidenceExportV3;
  cancelActiveJob(): void;
  dispose(): void;
}
