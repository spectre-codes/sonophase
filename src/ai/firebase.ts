import type { FirebaseApp } from 'firebase/app'
import type { AppCheck } from 'firebase/app-check'
import type { Schema as FirebaseSchema } from 'firebase/ai'
import { claimTemplates, type CloudProvider } from './assistant'
import { consumeCloudRequest, isCanonicalCloudPayload, registerCloudProvider } from './context'
import { suggestionCodes } from './guidance'

const makeSchema = (Schema: typeof FirebaseSchema) => Schema.object({
  properties: {
    claims: Schema.array({
      minItems: 1, maxItems: 8,
      items: Schema.object({ properties: {
        template: Schema.enumString({ enum: [...claimTemplates] }),
        metricIds: Schema.array({ items: Schema.string(), maxItems: 4 }),
        suggestion: Schema.enumString({ enum: ['NONE', ...suggestionCodes] })
      } })
    })
  }
})

function normalizeNoSuggestion(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { claims?: Array<{ suggestion?: unknown }> }
    if (!parsed || !Array.isArray(parsed.claims)) return raw
    for (const claim of parsed.claims) {
      if (claim && typeof claim === 'object' && claim.suggestion === 'NONE') claim.suggestion = ''
    }
    return JSON.stringify(parsed)
  } catch {
    return raw
  }
}

export interface FirebaseCloudOptions {
  readonly app: FirebaseApp
  readonly appCheck: AppCheck
  readonly model: string
  /** The integrating app must enforce authentication and project quotas server-side. */
  readonly isAuthorized: () => boolean
}

export function createFirebaseCloudProvider(options: FirebaseCloudOptions): CloudProvider {
  const { app, appCheck, model, isAuthorized } = options
  if (!/^gemini-[a-z0-9.-]{1,60}$/.test(model)) throw new RangeError('INVALID_FIREBASE_MODEL_ID')
  if (appCheck.app !== app) throw new Error('APP_CHECK_APP_MISMATCH')
  const provider: CloudProvider = Object.freeze({
    implementation: 'firebase' as const,
    model,
    async generate(canonicalEvidence: string) {
      if (!isAuthorized()) throw new Error('FIREBASE_NOT_AUTHORIZED')
      if (!consumeCloudRequest(provider, canonicalEvidence) || !isCanonicalCloudPayload(canonicalEvidence)) throw new Error('INVALID_FIREBASE_EVIDENCE')
      // This is reached only after consent in EvidenceAssistant.
      const [{ getToken }, { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, Schema }] =
        await Promise.all([import('firebase/app-check'), import('firebase/ai')])
      if (!isAuthorized()) throw new Error('FIREBASE_NOT_AUTHORIZED')
      const attestation = await getToken(appCheck)
      if (!attestation.token || !isAuthorized()) throw new Error('FIREBASE_NOT_AUTHORIZED')
      const ai = getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true })
      const cloud = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model,
          generationConfig: { responseMimeType: 'application/json', responseSchema: makeSchema(Schema), maxOutputTokens: 1024 },
          systemInstruction: 'Return JSON with 1 to 6 grounded claims matching these exact rules: Metrics are tuples [id, value, unit, kind, interpretation, region, interval95, systematicDeg]. Takes are [revision, status, timing, qualityFlags, withholdingReasons]. (1) For INTERPRETATION, LIMITATION, and COMPARE, suggestion MUST be NONE. (2) COMPARE must cite metricIds: ["d"] ONLY (never add other IDs) and only when metric d exists. (3) INTERPRETATION must cite 1-4 supplied metric IDs excluding d. (4) LIMITATION may cite 0-4 supplied metric IDs with suggestion NONE. (5) For QUESTION, use ONLY a code whose condition holds: REVIEW_COMPARISON_ASSUMPTIONS (when comparison is non-null), REVIEW_FREQUENCY_INTERPRETATION (cite a metric with interpretation conditional-audio), REVIEW_PHASE_BOUNDS (cite a relative-phase metric with systematicDeg > 0), CHECK_ANALYSIS_TIMING (only if qualityFlags has TIMING_ASSUMED or withholdingReasons has TIMESTAMP_GAPS), REVIEW_REGION_SUPPORT (only if qualityFlags has MOTION_CONFIDENCE_LIMITED). (6) Use HYPOTHESIS with REVIEW_SHARED_EXCITATION only when citing a metric with kind association. Never duplicate a metricId within one claim.'
        }
      })
      const result = await cloud.generateContent(canonicalEvidence)
      return { source: result.response.inferenceSource, response: normalizeNoSuggestion(result.response.text()) }
    }
  })
  registerCloudProvider(provider)
  return provider
}
