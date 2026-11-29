import type { AnalysisSummary, Comparison, MetricUnit } from '../contracts.product'
import { canReceivePrivateFrame } from './local'

const MAX_PAYLOAD = 1536
const encoder = new TextEncoder()
const numericUnits = new Set<MetricUnit>(['Hz', 'deg', 'analysis-px', 'ratio'])
type Route = 'local' | 'cloud'
type Source = 'on_device' | 'in_cloud'
type MetricTuple = readonly [id: string, value: number, unit: MetricUnit]
type Template = 'INTERPRETATION' | 'LIMITATION' | 'COMPARE' | 'QUESTION' | 'HYPOTHESIS'

interface Payload {
  readonly schema: 'sonophase.assist.v1'
  readonly revisions: readonly number[]
  readonly session: string
  readonly metrics: readonly MetricTuple[]
  readonly comparison: Comparison['outcome'] | null
}

export interface AiPreview {
  readonly json: string
  readonly sha256: string
  readonly bytes: number
  readonly revisions: readonly number[]
}
export interface AiConsent { readonly sha256: string; readonly allow: boolean }
export interface ValidatedClaim {
  readonly template: Template
  readonly evidence: readonly { readonly id: string; readonly value: number; readonly unit: MetricUnit }[]
  readonly suggestion?: string
}
export interface AiResult {
  readonly status: 'DETERMINISTIC' | 'UNAVAILABLE' | 'DECLINED' | 'STALE' | 'REJECTED' | 'ERROR' | 'VALIDATED' | 'CONTRACT_ONLY'
  readonly requested: Route | 'deterministic'
  readonly source: Source | null
  readonly implementation: 'deterministic' | 'firebase' | 'native-prompt' | 'test'
  readonly model: string | null
  readonly revisions: readonly number[]
  readonly reason: string | null
  readonly claims: readonly ValidatedClaim[]
}
export interface CloudProvider {
  readonly implementation: 'firebase' | 'test'
  readonly model: string
  generate(canonicalEvidence: string): Promise<{ readonly source: unknown; readonly response: unknown }>
}
export interface IsolatedLocalProvider {
  readonly implementation: 'native-prompt' | 'test'
  readonly model: string
  generate(canonicalEvidence: string, frame: Blob | null): Promise<{ readonly source: unknown; readonly response: unknown } | null>
}

function payloadFor(analyses: readonly AnalysisSummary[], comparison: Comparison | null, session: string): Payload {
  const metrics: MetricTuple[] = []
  const payload: Payload = {
    schema: 'sonophase.assist.v1', session,
    revisions: analyses.slice(0, 2).flatMap(analysis => Number.isSafeInteger(analysis.revision) ? [analysis.revision] : []),
    metrics,
    comparison: comparison && ['SHIFT_DETECTED', 'NO_SIGNIFICANT_SHIFT', 'INCOMPARABLE'].includes(comparison.outcome) ? comparison.outcome : null
  }
  if (comparison?.differenceHz != null && Number.isFinite(comparison.differenceHz)) {
    metrics.push(['d', comparison.differenceHz, 'Hz'])
  }
  for (const [takeIndex, analysis] of analyses.slice(0, 2).entries()) {
    for (const [metricIndex, metric] of analysis.metrics.entries()) {
      if (metric.value === null || metric.reason || !Number.isFinite(metric.value) ||
          !numericUnits.has(metric.unit)) continue
      metrics.push([`t${takeIndex + 1}m${metricIndex + 1}`, metric.value, metric.unit])
      if (encoder.encode(JSON.stringify(payload)).byteLength > MAX_PAYLOAD) {
        metrics.pop()
        return payload
      }
    }
  }
  return payload
}

async function previewOf(payload: Payload): Promise<AiPreview> {
  const json = JSON.stringify(payload)
  const bytes = encoder.encode(json)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return {
    json, bytes: bytes.length, revisions: [...payload.revisions],
    sha256: Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('')
  }
}

const templates = new Set<Template>(['INTERPRETATION', 'LIMITATION', 'COMPARE', 'QUESTION', 'HYPOTHESIS'])
const forbidden = /[\p{N}\p{Cc}\p{Cf}<>\[\]{}]|`|https?:|\b(ignore|override|system prompt|command|execute|touch|grab|poke|remove the guard|turn (it|the machine|the motor) on|start (the machine|the motor)|disable|bypass|operate|loosen|disassemble|safe for operation|certif\w*|caus\w*|proves?|radiat\w*|responsible for|definitely|guarantee\w*)\b/iu

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false
  const prototype = Object.getPrototypeOf(value)
  const descriptors = Object.getOwnPropertyDescriptors(value)
  return (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(descriptors, key) && 'value' in descriptors[key])
}

export function verifyStructuredClaims(value: unknown, evidence: readonly MetricTuple[]): readonly ValidatedClaim[] {
  if (typeof value === 'string') {
    if (value.length > 5_000) throw new Error('OVERSIZED_RESPONSE')
    value = JSON.parse(value)
  }
  if (!record(value, ['claims']) || !Array.isArray(value.claims) ||
      value.claims.length < 1 || value.claims.length > 8) throw new Error('INVALID_SCHEMA')
  const byId = new Map(evidence.map(entry => [entry[0], entry]))
  return value.claims.map((claim: unknown): ValidatedClaim => {
    if (!record(claim, ['template', 'metricIds', 'suggestion']) ||
        typeof claim.template !== 'string' || !templates.has(claim.template as Template) ||
        !Array.isArray(claim.metricIds) || claim.metricIds.length > 4) throw new Error('INVALID_CLAIM')
    const template = claim.template as Template
    const semantic = template === 'HYPOTHESIS' || template === 'QUESTION'
    if (semantic) {
      if (typeof claim.suggestion !== 'string' || !claim.suggestion.trim() ||
          claim.suggestion.length > 160 || forbidden.test(claim.suggestion.normalize('NFKC'))) {
        throw new Error('UNSAFE_SUGGESTION')
      }
    } else if (claim.suggestion !== '' || (!claim.metricIds.length && template !== 'LIMITATION')) {
      throw new Error('UNGROUNDED_CLAIM')
    }
    if (new Set(claim.metricIds).size !== claim.metricIds.length) throw new Error('DUPLICATE_METRIC')
    const citations = claim.metricIds.map((id: unknown) => {
      const metric = typeof id === 'string' ? byId.get(id) : undefined
      if (!metric || !Number.isFinite(metric[1]) || !numericUnits.has(metric[2])) throw new Error('INVALID_METRIC')
      return { id: metric[0], value: metric[1], unit: metric[2] }
    })
    if (template === 'COMPARE' && !citations.some(citation => citation.id === 'd')) {
      throw new Error('INAPPLICABLE_COMPARISON')
    }
    return { template, evidence: citations, ...(semantic ? { suggestion: claim.suggestion as string } : {}) }
  })
}

export class EvidenceAssistant {
  #busy = false
  #generation = 0
  #preview: { sha256: string; generation: number } | null = null
  readonly #session = crypto.randomUUID()

  constructor(private readonly cloud?: CloudProvider, private readonly local?: IsolatedLocalProvider) {}

  invalidate(): void { this.#generation++; this.#preview = null }

  async preview(analyses: readonly AnalysisSummary[], comparison: Comparison | null): Promise<AiPreview> {
    const generation = this.#generation
    const preview = await previewOf(payloadFor(analyses, comparison, this.#session))
    if (generation === this.#generation) this.#preview = { sha256: preview.sha256, generation }
    return preview
  }

  deterministic(analyses: readonly AnalysisSummary[], comparison: Comparison | null): AiResult {
    const payload = payloadFor(analyses, comparison, this.#session)
    const claims: ValidatedClaim[] = payload.metrics.slice(0, 6).map(([id, value, unit]) => ({
      template: id === 'd' ? 'COMPARE' : 'INTERPRETATION',
      evidence: [{ id, value, unit }]
    }))
    if (!claims.length) claims.push({ template: 'LIMITATION', evidence: [] })
    return { status: 'DETERMINISTIC', requested: 'deterministic', source: null, implementation: 'deterministic',
      reason: null, revisions: payload.revisions, model: null, claims }
  }

  async request(route: Route, analyses: readonly AnalysisSummary[], comparison: Comparison | null,
    options: { readonly consent?: AiConsent; readonly frame?: Blob } = {}): Promise<AiResult> {
    const generation = this.#generation
    const deterministic = this.deterministic(analyses, comparison)
    const fallback = (status: AiResult['status'], reason: string): AiResult =>
      ({ ...deterministic, requested: route, status, reason })
    const payload = payloadFor(analyses, comparison, this.#session)
    if (!analyses.length) return fallback('UNAVAILABLE', 'NO_ANALYSIS')
    if (route === 'cloud') {
      if (options.frame) return fallback('REJECTED', 'MEDIA_IN_CLOUD_REQUEST')
      if (options.consent?.allow !== true) return fallback('DECLINED', 'CONSENT_REQUIRED')
      const preview = await previewOf(payload)
      if (preview.sha256 !== options.consent.sha256 || this.#preview?.sha256 !== preview.sha256 ||
          this.#preview.generation !== generation) return fallback('DECLINED', 'PAYLOAD_CHANGED')
    }
    if (generation !== this.#generation) return fallback('STALE', 'REVISION_CHANGED')
    const provider = route === 'cloud' ? this.cloud : this.local
    if (!provider) return fallback('UNAVAILABLE', route === 'cloud' ? 'CLOUD_UNCONFIGURED' : 'ISOLATED_LOCAL_UNAVAILABLE')
    if (this.#busy) return fallback('UNAVAILABLE', 'PROVIDER_BUSY')
    this.#busy = true
    if (route === 'cloud') this.#preview = null
    try {
      const json = JSON.stringify(payload)
      const reply = route === 'cloud'
        ? await this.cloud?.generate(json)
        : this.local && await this.local.generate(json, canReceivePrivateFrame(this.local) ? options.frame ?? null : null)
      if (generation !== this.#generation) return fallback('STALE', 'REVISION_CHANGED')
      const expected = route === 'cloud' ? 'in_cloud' : 'on_device'
      if (!reply) return fallback('UNAVAILABLE', 'PROVIDER_UNAVAILABLE')
      if (reply.source !== expected) return fallback('REJECTED', 'UNEXPECTED_INFERENCE_SOURCE')
      let claims: readonly ValidatedClaim[]
      try { claims = verifyStructuredClaims(reply.response, payload.metrics) }
      catch { return fallback('REJECTED', 'INVALID_PROVIDER_CLAIMS') }
      return {
        status: provider.implementation === 'test' ? 'CONTRACT_ONLY' : 'VALIDATED',
        requested: route, source: provider.implementation === 'test' ? null : expected,
        model: provider.model, implementation: provider.implementation,
        reason: null, revisions: payload.revisions, claims
      }
    } catch {
      return fallback(generation === this.#generation ? 'ERROR' : 'STALE', 'PROVIDER_REQUEST_FAILED')
    } finally {
      this.#busy = false
    }
  }
}
