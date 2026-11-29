import type { FirebaseApp } from 'firebase/app'
import type { AppCheck } from 'firebase/app-check'
import type { Schema as FirebaseSchema } from 'firebase/ai'
import type { CloudProvider } from './assistant'

const makeSchema = (Schema: typeof FirebaseSchema) => Schema.object({
  properties: {
    claims: Schema.array({
      minItems: 1, maxItems: 8,
      items: Schema.object({ properties: {
        template: Schema.enumString({ enum: ['INTERPRETATION', 'LIMITATION', 'COMPARE', 'QUESTION', 'HYPOTHESIS'] }),
        metricIds: Schema.array({ items: Schema.string(), maxItems: 4 }),
        suggestion: Schema.string()
      } })
    })
  }
})

function isCloudSummary(body: string): boolean {
  if (new TextEncoder().encode(body).length > 1536) return false
  try {
    const summary = JSON.parse(body)
    if (!summary || Array.isArray(summary) || Object.keys(summary).join(',') !== 'schema,session,revisions,metrics,comparison') return false
    return summary.schema === 'sonophase.assist.v1' &&
      typeof summary.session === 'string' && /^[a-f0-9-]{36}$/.test(summary.session) &&
      Array.isArray(summary.revisions) && summary.revisions.length >= 1 && summary.revisions.length <= 2 &&
      summary.revisions.every(Number.isSafeInteger) &&
      [null, 'SHIFT_DETECTED', 'NO_SIGNIFICANT_SHIFT', 'INCOMPARABLE'].includes(summary.comparison) &&
      Array.isArray(summary.metrics) && summary.metrics.every((entry: unknown) => {
        if (!Array.isArray(entry) || entry.length !== 3) return false
        return typeof entry[0] === 'string' && /^(?:d|t[12]m[1-9][0-9]?)$/.test(entry[0]) &&
          Number.isFinite(entry[1]) && ['Hz', 'deg', 'analysis-px', 'ratio'].includes(entry[2])
      })
  } catch {
    return false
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
  return Object.freeze({
    implementation: 'firebase' as const,
    model,
    async generate(canonicalEvidence: string) {
      if (!isAuthorized()) throw new Error('FIREBASE_NOT_AUTHORIZED')
      if (!isCloudSummary(canonicalEvidence)) throw new Error('INVALID_FIREBASE_EVIDENCE')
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
          generationConfig: { responseMimeType: 'application/json', responseSchema: makeSchema(Schema), maxOutputTokens: 600 },
          systemInstruction: 'Interpret only the structured evidence. Cite supplied metric IDs. Use an empty suggestion for interpretation, limitation and comparison templates. Mark context as a hypothesis or question. Use no numeric prose or physical directives.'
        }
      })
      const result = await cloud.generateContent(canonicalEvidence)
      return { source: result.response.inferenceSource, response: result.response.text() }
    }
  })
}
