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
        suggestion: Schema.enumString({ enum: ['', ...suggestionCodes] })
      } })
    })
  }
})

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
          generationConfig: { responseMimeType: 'application/json', responseSchema: makeSchema(Schema), maxOutputTokens: 600 },
          systemInstruction: 'Structured evidence metrics are [id, value, unit, kind, interpretation, anonymous region, nominal interval, phase systematic bound]. Takes are [revision, status, timing, quality flags, withholding reasons]. Cite supplied metric IDs. Use an empty suggestion for interpretation, limitation and comparison. For questions or hypotheses return only an applicable analytical suggestion code. The comparison metric d may appear only in the comparison template. Use no independent numerical or causal claims.'
        }
      })
      const result = await cloud.generateContent(canonicalEvidence)
      return { source: result.response.inferenceSource, response: result.response.text() }
    }
  })
  registerCloudProvider(provider)
  return provider
}
