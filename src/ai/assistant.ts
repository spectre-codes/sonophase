import type { AnalysisSummary, Comparison, MetricUnit } from '../contracts.product'
import { integer, items, keys, member, metricUnits, text } from '../evidence/shape'
import {
  cancelCloudRequest, grantCloudRequest, isCanonicalCloudPayload, isOfficialCloudProvider, payloadFor, semanticMetrics,
  type MetricTuple, type SemanticMetric, type SemanticPayload
} from './context'
import { buildAnalysisGuidance, suggestionCodes, suggestions, type AnalyticalGuidance, type SuggestionCode } from './guidance'
import { canReceivePrivateFrame } from './local'

const encoder = new TextEncoder()
type Route = 'local' | 'cloud'
type Source = 'on_device' | 'in_cloud'
export const claimTemplates = ['INTERPRETATION', 'LIMITATION', 'COMPARE', 'QUESTION', 'HYPOTHESIS'] as const
type Template = typeof claimTemplates[number]

export interface AiPreview {
  readonly json: string
  readonly context: SemanticPayload
  readonly sha256: string
  readonly bytes: number
  readonly revisions: readonly number[]
}
export interface AiConsent { readonly sha256: string; readonly allow: boolean }
export interface ValidatedClaim {
  readonly template: Template
  readonly evidence: readonly { readonly id: string; readonly value: number; readonly unit: MetricUnit }[]
  readonly suggestion?: string
  readonly suggestionCode?: SuggestionCode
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
  readonly guidance?: readonly AnalyticalGuidance[]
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

async function previewOf(payload: SemanticPayload): Promise<AiPreview> {
  const json = JSON.stringify(payload)
  const bytes = encoder.encode(json)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return {
    json, context: structuredClone(payload), bytes: bytes.length, revisions: payload.takes.map(take => take[0]),
    sha256: Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('')
  }
}

export const suggestionApplies = (template: Template, code: SuggestionCode, metrics: readonly (MetricTuple | SemanticMetric)[],
  payload?: SemanticPayload): boolean => {
  if (template === 'HYPOTHESIS') return code === 'REVIEW_SHARED_EXCITATION' &&
    metrics.some(metric => metric.length === 8 && metric[3] === 'association')
  if (template !== 'QUESTION' || !payload) return false
  switch (code) {
    case 'CHECK_ANALYSIS_TIMING': return payload.takes.some(take => take[3].includes('TIMING_ASSUMED') || take[4].includes('TIMESTAMP_GAPS'))
    case 'REVIEW_REGION_SUPPORT': return payload.takes.some(take => take[3].includes('MOTION_CONFIDENCE_LIMITED'))
    case 'REVIEW_FREQUENCY_INTERPRETATION': return metrics.some(metric => metric.length === 8 && metric[4] === 'conditional-audio')
    case 'REVIEW_PHASE_BOUNDS': return metrics.some(metric => metric.length === 8 && metric[3] === 'relative-phase' && (metric[7] ?? 0) > 0)
    case 'REVIEW_COMPARISON_ASSUMPTIONS': return payload.comparison !== null
    default: return false
  }
}

export function verifyStructuredClaims(value: unknown, evidence: readonly (MetricTuple | SemanticMetric)[],
  payload?: SemanticPayload): readonly ValidatedClaim[] {
  if (typeof value === 'string') {
    if (value.length > 5_000) throw new Error('OVERSIZED_RESPONSE')
    value = JSON.parse(value)
  }
  if (!keys(value, ['claims']) || !items(value.claims, 8, (claim): claim is Record<string, unknown> =>
    keys(claim, ['template', 'metricIds', 'suggestion'])) || value.claims.length < 1) throw new Error('INVALID_SCHEMA')
  const byId = new Map(evidence.map(entry => [entry[0], entry]))
  return value.claims.map(claim => {
    if (!member(claim.template, claimTemplates) ||
        !items(claim.metricIds, 4, (item): item is string => text(item, 12))) throw new Error('INVALID_CLAIM')
    const template = claim.template
    const isSuggestion = template === 'HYPOTHESIS' || template === 'QUESTION'
    if (!isSuggestion && (claim.suggestion !== '' || !claim.metricIds.length && template !== 'LIMITATION')) {
      throw new Error('UNGROUNDED_CLAIM')
    }
    if (new Set(claim.metricIds).size !== claim.metricIds.length) throw new Error('DUPLICATE_METRIC')
    const referenced = claim.metricIds.map(id => {
      const metric = byId.get(id)
      if (!metric || !Number.isFinite(metric[1]) || !member(metric[2], metricUnits)) throw new Error('INVALID_METRIC')
      return metric
    })
    if (template === 'COMPARE' && (referenced.length !== 1 || referenced[0][0] !== 'd') ||
        template === 'INTERPRETATION' && referenced.some(metric => metric[0] === 'd')) throw new Error('INAPPLICABLE_COMPARISON')
    const citations = referenced.map(([id, value, unit]) => ({ id, value, unit }))
    if (isSuggestion) {
      if (!member(claim.suggestion, suggestionCodes) || !suggestionApplies(template, claim.suggestion, referenced, payload)) {
        throw new Error('INAPPLICABLE_SUGGESTION')
      }
      return { template, evidence: citations, suggestionCode: claim.suggestion, suggestion: suggestions[claim.suggestion] }
    }
    return { template, evidence: citations }
  })
}

// Legacy archival prose is view-only and not used as an executable prompt or as live verification.
const legacyUnsafe = /[\p{N}\p{Cc}\p{Cf}<>\[\]{}]|`|https?:|\b(ignore|override|system prompt|execute|touch|grab|poke|remove the guard|operate|certif\w*|caus\w*|proves?|definitely|guarantee\w*)\b/iu

export function validAuditClaims(value: Record<string, unknown>, analyses: readonly AnalysisSummary[],
  comparison: Comparison | null, legacy: boolean): boolean {
  const payload = payloadFor(analyses, comparison, '')
  const byId = new Map(semanticMetrics(analyses, comparison).map(metric => [metric[0], metric]))
  if (!items(value.claims, 8, (claim): claim is ValidatedClaim => {
    if (!keys(claim, ['template', 'evidence'], legacy ? ['suggestion'] : ['suggestion', 'suggestionCode']) ||
        !member(claim.template, claimTemplates) || !items(claim.evidence, 4, (citation): citation is ValidatedClaim['evidence'][number] => {
          if (!keys(citation, ['id', 'value', 'unit']) || typeof citation.id !== 'string') return false
          const entry = byId.get(citation.id)
          return !!entry && entry[1] === citation.value && entry[2] === citation.unit
        }) || new Set(claim.evidence.map(item => item.id)).size !== claim.evidence.length) return false
    const refs = claim.evidence.map(citation => byId.get(citation.id)!)
    if (claim.template === 'COMPARE') return refs.some(ref => ref[0] === 'd') &&
      (legacy || refs.length === 1) && claim.suggestion === undefined && claim.suggestionCode === undefined
    if (claim.template === 'INTERPRETATION') return refs.length > 0 && (legacy || refs.every(ref => ref[0] !== 'd')) &&
      claim.suggestion === undefined && claim.suggestionCode === undefined
    if (claim.template === 'LIMITATION') return claim.suggestion === undefined && claim.suggestionCode === undefined
    if (legacy) return text(claim.suggestion, 160) && !legacyUnsafe.test(claim.suggestion.normalize('NFKC'))
    return member(claim.suggestionCode, suggestionCodes) && claim.suggestion === suggestions[claim.suggestionCode] &&
      suggestionApplies(claim.template, claim.suggestionCode, refs, payload)
  }) || value.claims.length < 1) return false
  if (legacy) return true
  if (!items(value.guidance, 40, (guidance): guidance is AnalyticalGuidance =>
    keys(guidance, ['origin', 'code', 'revision', 'regionId', 'text']) && guidance.origin === 'deterministic' &&
    member(guidance.code, suggestionCodes) && guidance.text === suggestions[guidance.code] &&
    (guidance.revision === null || integer(guidance.revision, 1)) &&
    (guidance.regionId === null || text(guidance.regionId, 32)))) return false
  const expected = buildAnalysisGuidance(analyses, comparison)
  return value.guidance.length === expected.length && value.guidance.every((item, index) =>
    item.origin === expected[index].origin && item.code === expected[index].code &&
    item.regionId === expected[index].regionId && item.revision === expected[index].revision && item.text === expected[index].text)
}

export interface AssistantAvailability {
  readonly deterministic: 'AVAILABLE'
  readonly local: 'UNCONFIGURED' | 'RUNTIME_CHECK_REQUIRED' | 'CONTRACT_ONLY' | 'UNVERIFIED_PROVIDER'
  readonly cloud: 'UNCONFIGURED' | 'AUTHORIZATION_AND_CONSENT_REQUIRED' | 'CONTRACT_ONLY' | 'UNVERIFIED_PROVIDER'
}

export class EvidenceAssistant {
  #busy = false
  #generation = 0
  #preview: { sha256: string; generation: number } | null = null
  readonly #session = crypto.randomUUID()

  constructor(private readonly cloud?: CloudProvider, private readonly local?: IsolatedLocalProvider) {}

  availability(): AssistantAvailability {
    return {
      deterministic: 'AVAILABLE',
      local: !this.local ? 'UNCONFIGURED' : canReceivePrivateFrame(this.local) ? 'RUNTIME_CHECK_REQUIRED' :
        this.local.implementation === 'test' ? 'CONTRACT_ONLY' : 'UNVERIFIED_PROVIDER',
      cloud: !this.cloud ? 'UNCONFIGURED' : isOfficialCloudProvider(this.cloud) ? 'AUTHORIZATION_AND_CONSENT_REQUIRED' :
        this.cloud.implementation === 'test' ? 'CONTRACT_ONLY' : 'UNVERIFIED_PROVIDER'
    }
  }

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
      reason: null, revisions: payload.takes.map(take => take[0]), model: null, claims,
      guidance: buildAnalysisGuidance(analyses, comparison) }
  }

  async request(route: Route, analyses: readonly AnalysisSummary[], comparison: Comparison | null,
    options: { readonly consent?: AiConsent; readonly frame?: Blob } = {}): Promise<AiResult> {
    const generation = this.#generation
    const deterministic = this.deterministic(analyses, comparison)
    const fallback = (status: AiResult['status'], reason: string): AiResult =>
      ({ ...deterministic, requested: route, status, reason })
    const payload = payloadFor(analyses, comparison, this.#session)
    if (!payload.takes.length) return fallback('UNAVAILABLE', 'NO_ANALYSIS')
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
    const trusted = route === 'cloud' ? isOfficialCloudProvider(provider) : canReceivePrivateFrame(provider as IsolatedLocalProvider)
    if (!trusted && provider.implementation !== 'test') return fallback('REJECTED', 'UNVERIFIED_PROVIDER')
    if (this.#busy) return fallback('UNAVAILABLE', 'PROVIDER_BUSY')
    this.#busy = true
    if (route === 'cloud') this.#preview = null
    try {
      const json = JSON.stringify(payload)
      if (route === 'cloud' && !isCanonicalCloudPayload(json)) return fallback('REJECTED', 'INVALID_PROVIDER_EVIDENCE')
      if (route === 'cloud' && trusted) grantCloudRequest(provider, json)
      const reply = route === 'cloud'
        ? await this.cloud?.generate(json)
        : this.local && await this.local.generate(json, trusted ? options.frame ?? null : null)
      if (generation !== this.#generation) return fallback('STALE', 'REVISION_CHANGED')
      const expected = route === 'cloud' ? 'in_cloud' : 'on_device'
      if (!reply) return fallback('UNAVAILABLE', 'PROVIDER_UNAVAILABLE')
      if (reply.source !== expected) return fallback('REJECTED', 'UNEXPECTED_INFERENCE_SOURCE')
      let claims: readonly ValidatedClaim[]
      try { claims = verifyStructuredClaims(reply.response, payload.metrics, payload) }
      catch { return fallback('REJECTED', 'INVALID_PROVIDER_CLAIMS') }
      return {
        status: trusted ? 'VALIDATED' : 'CONTRACT_ONLY',
        requested: route, source: trusted ? expected : null, model: provider.model,
        implementation: trusted ? provider.implementation : 'test',
        reason: null, revisions: deterministic.revisions, claims, guidance: deterministic.guidance
      }
    } catch {
      return generation === this.#generation ? fallback('ERROR', 'PROVIDER_REQUEST_FAILED') : fallback('STALE', 'REVISION_CHANGED')
    } finally {
      cancelCloudRequest(provider)
      this.#busy = false
    }
  }
}
