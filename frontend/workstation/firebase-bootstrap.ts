import { getApp, getApps, initializeApp } from 'firebase/app'
import { ReCaptchaEnterpriseProvider, ReCaptchaV3Provider, initializeAppCheck } from 'firebase/app-check'
import { getAuth, signInAnonymously } from 'firebase/auth'
import { EvidenceAssistant, SonophaseEngine, createFirebaseCloudProvider, createNativeLocalProvider } from '../../src/index'
import { FrontendSession } from '../index'

function envValue(key: string): string {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {}
  return (env[key] ?? '').trim()
}

function isLoopback(): boolean {
  return typeof location !== 'undefined' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost')
}

export function createWorkstationSession(): FrontendSession {
  const apiKey = envValue('VITE_FIREBASE_API_KEY')
  const authDomain = envValue('VITE_FIREBASE_AUTH_DOMAIN')
  const projectId = envValue('VITE_FIREBASE_PROJECT_ID')
  const appId = envValue('VITE_FIREBASE_APP_ID')
  const siteKey = envValue('VITE_FIREBASE_APP_CHECK_SITE_KEY')
  const model = envValue('VITE_FIREBASE_MODEL') || 'gemini-3.1-flash-lite'
  const providerKind = envValue('VITE_FIREBASE_APP_CHECK_PROVIDER').toLowerCase()

  if (!apiKey || !authDomain || !projectId || !appId || !siteKey) {
    return new FrontendSession()
  }

  const debugToken = envValue('VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN')
  if (debugToken && isLoopback()) {
    (globalThis as typeof globalThis & { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken
  }

  const app = getApps().length ? getApp() : initializeApp({ apiKey, authDomain, projectId, appId })
  const provider = providerKind === 'v3'
    ? new ReCaptchaV3Provider(siteKey)
    : new ReCaptchaEnterpriseProvider(siteKey)
  const appCheck = initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true })
  const auth = getAuth(app)
  void signInAnonymously(auth).catch(() => {})

  const cloud = createFirebaseCloudProvider({
    app,
    appCheck,
    model,
    isAuthorized: () => Boolean(auth.currentUser)
  })
  return new FrontendSession(new SonophaseEngine({
    assistant: new EvidenceAssistant(cloud, createNativeLocalProvider())
  }))
}
