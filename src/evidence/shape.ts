export type DataRecord = Record<string, unknown>

export function plainRecord(value: unknown): value is DataRecord {
  if (!value || typeof value !== 'object') return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function keys(value: unknown, required: readonly string[], optional: readonly string[] = []): value is DataRecord {
  if (!plainRecord(value)) return false
  const names = Reflect.ownKeys(value)
  if (names.length < required.length || names.length > required.length + optional.length) return false
  return required.every(name => Object.hasOwn(value, name)) && names.every(name =>
    typeof name === 'string' && (required.includes(name) || optional.includes(name)) &&
    'value' in Object.getOwnPropertyDescriptor(value, name)!)
}

export function items<T>(value: unknown, limit: number, check: (item: unknown, index: number) => item is T): value is T[] {
  if (!Array.isArray(value) || value.length > limit || Reflect.ownKeys(value).length !== value.length + 1) return false
  for (let i = 0; i < value.length; i++) {
    const entry = Object.getOwnPropertyDescriptor(value, String(i))
    if (!entry || !('value' in entry) || !check(entry.value, i)) return false
  }
  return true
}

export function finite(value: unknown, min = -Infinity, max = Infinity): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

export function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): value is number {
  return finite(value, min, max) && Number.isSafeInteger(value)
}

export function member<const T extends readonly (string | number | null)[]>(value: unknown, options: T): value is T[number] {
  return options.some(option => option === value)
}

export function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value)
}

export function isoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
}

export function pair(value: unknown, min = -Infinity, max = Infinity): value is [number, number] {
  return items(value, 2, (x): x is number => finite(x, min, max)) && value.length === 2 && value[0] <= value[1]
}

export function safeCheck<T>(value: unknown, check: (value: unknown) => value is T): value is T {
  try { return check(value) } catch { return false }
}

export const metricKinds = ['frequency', 'peak-component', 'relative-phase', 'association', 'frequency-shift'] as const
export const metricUnits = ['Hz', 'deg', 'analysis-px', 'ratio'] as const
export const interpretations = ['optical-baseband', 'conditional-audio', 'observed', 'comparative'] as const
export const outcomes = ['SHIFT_DETECTED', 'NO_SIGNIFICANT_SHIFT', 'INCOMPARABLE', 'DESCRIPTIVE_ONLY'] as const
export const timingOrigins = ['decoded-pts', 'explicit', 'assumed-period', 'static'] as const
export const analysisStatuses = ['ANALYZED', 'STATIC_ONLY', 'INSUFFICIENT_FRAMES'] as const
export const readoutModes = ['RS_NONE_BOUND_ONLY', 'RS_SUPPLIED_PARAMETER', 'RS_CALIBRATED_SINGLE_PHASE_STRIP'] as const
export const regionId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value)

export const trackingFailures = [
  'LOW_TEXTURE_CONTRAST', 'PATCH_OUTSIDE_BOUNDS', 'DISPLACEMENT_OUT_OF_RANGE', 'UNSTABLE_CONTRAST', 'HIGH_IMAGE_RESIDUAL'
] as const
export const spectralReasons = [
  'INVALID_TRACE_OR_TIMING', 'INSUFFICIENT_SAMPLES', 'TIMESTAMP_GAPS', 'EMPTY_BAND',
  'NO_RESOLVABLE_VARIATION', 'NULL_MODEL_UNSUPPORTED', 'GLOBAL_NULL_NOT_REJECTED'
] as const
export const secondaryReasons = [
  'INVALID_TIMING_OR_SUPPORT', 'NO_RESOLVABLE_PAIR', 'CARRIER_OR_SIDEBAND_AMBIGUITY',
  'JOINT_RESIDUAL_MODEL_UNSUPPORTED', 'NO_TONE_NULL_NOT_REJECTED',
  'PRIMARY_ONLY_NULL_NOT_REJECTED', 'JOINT_INTERVAL_UNSUPPORTED', 'REPEATED_FRAMES_DETECTED'
] as const
export const metricReasons = [
  ...trackingFailures, ...spectralReasons, 'REPEATED_FRAMES_DETECTED', 'OPTICAL_TONE_UNAVAILABLE',
  'UNAVAILABLE', 'PHASE_UNCERTAINTY_TOO_WIDE', 'INCOMPATIBLE_PROBE_AXES', 'INCOMPATIBLE_PROBE_FREQUENCIES',
  'MISSING_PHASE_PROBE', 'PHASE_CANDIDATE_UNAVAILABLE', 'PHASE_UNCERTAINTY_UNAVAILABLE', 'PHASE_CALIBRATION_UNAVAILABLE', 'INSUFFICIENT_PHASE_FRAMES'
] as const

export function metricSemantics(kind: typeof metricKinds[number], unit: typeof metricUnits[number],
  interpretation: typeof interpretations[number]): boolean {
  switch (kind) {
    case 'frequency': return unit === 'Hz' && (interpretation === 'optical-baseband' || interpretation === 'conditional-audio')
    case 'peak-component': return unit === 'analysis-px' && (interpretation === 'observed' || interpretation === 'conditional-audio')
    case 'relative-phase': return unit === 'deg' && (interpretation === 'observed' || interpretation === 'conditional-audio')
    case 'association': return unit === 'ratio' && interpretation === 'observed'
    case 'frequency-shift': return unit === 'Hz' && interpretation === 'comparative'
  }
}

export function metricValue(kind: typeof metricKinds[number], value: unknown): value is number {
  switch (kind) {
    case 'frequency': return finite(value, Number.MIN_VALUE, 1e6)
    case 'peak-component': return finite(value, 0)
    case 'relative-phase': return finite(value, -180, 180)
    case 'association': return finite(value, 0, 1)
    case 'frequency-shift': return finite(value, -1e6, 1e6)
  }
}
