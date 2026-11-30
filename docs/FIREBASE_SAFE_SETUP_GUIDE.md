# Safe Firebase AI Logic Setup Guide (Owner Reference)

This guide explains how to connect **SONOPHASE** to Firebase AI Logic safely—without leaking credentials, accidentally turning on paid Blaze billing, or duplicating work being handled separately by Gemini Neon.

## 1. Public Web Config vs. Private Secrets (Crucial Distinction)

| Category | Examples | Where it belongs | Safe to bundle in frontend? |
| --- | --- | --- | --- |
| **Public Firebase Web App Config** | `apiKey` (Firebase Web API key), `authDomain`, `projectId`, `appId`, `measurementId` | `.env.local` (gitignored) or runtime bootstrap | **Yes** (standard public web app identifiers, still lock down via HTTP referrer & API restrictions) |
| **Private Credentials & Tokens** | Raw Gemini Developer API key (Google AI Studio key), Service Account JSON, App Check debug tokens, Firebase Auth refresh/ID tokens, `.p8`/`.pem` keys | **NEVER** in repo, ZIPs, `dist/`, or client code | **NO** — keep strictly server-side or ephemeral |

> **Never commit `.env`, `.env.local`, service-account JSONs, or debug tokens.** The repository `.gitignore` already ignores `.env` and `.env.*` while preserving `.env.example`.

## 2. Coordinate with Gemini Neon First (Zero Duplicate Projects)

Before creating any Firebase resource:
1. Confirm with Gemini Neon whether a Firebase project, Web App, AI Logic enablement, Auth provider, and App Check site key already exist.
2. Share only **non-secret metadata** when handing off: Project ID, Web App ID, Hosting site ID, enabled Gemini model name (for example `gemini-2.5-flash`), and enabled Auth/App Check providers.
3. Keep all provisioning under **Spark (no-cost) plan** unless the owner explicitly authorizes paid billing and sets a hard Google Cloud budget alert.

## 3. Safe Step-by-Step Console Checklist

1. **Create or select ONE Firebase project** in [Firebase Console](https://console.firebase.google.com/) on the **Spark (free)** plan. Do not upgrade to Blaze unless intentionally authorized.
2. **Register a Web App** inside Project Settings -> Your apps (`</>`). Copy the public `firebaseConfig` fields locally; never commit them into git.
3. **Enable Firebase AI Logic**:
   - Open **Build -> AI Logic** in Firebase Console.
   - Choose **Gemini Developer API** backend (works on Spark within free-tier quotas without Vertex AI billing).
   - Confirm the target model ID (matching `^gemini-[a-z0-9.-]{1,60}$` required by `src/ai/firebase.ts`).
4. **Enable Firebase Authentication**:
   - Open **Build -> Authentication** and enable **Anonymous** (for controlled demo testing) or **Google Sign-In**, plus reasonable per-user / IP rate limits.
   - Update `isAuthorized` passed to `createFirebaseCloudProvider()` so it checks `Boolean(auth.currentUser)` (and any required claim/session state).
5. **Enable Firebase App Check**:
   - Open **Build -> App Check** -> register your Web App with **reCAPTCHA v3** or **reCAPTCHA Enterprise** using the authorized HTTPS domain (and loopback only for local testing).
   - Store the **public reCAPTCHA site key** in `.env.local`; keep the reCAPTCHA **secret key** strictly inside Firebase Console (never in client code).
   - For local `127.0.0.1` testing, generate a temporary **App Check debug token** inside the browser console session (`self.FIREBASE_APPCHECK_DEBUG_TOKEN`) and revoke it after testing—never save debug tokens to disk or screenshots.
6. **Lock Down the Web API Key in Google Cloud Console**:
   - Open **APIs & Services -> Credentials** for the Firebase project and select the Browser Web API Key.
   - Set **Application restrictions -> Websites (HTTP referrers)** to ONLY your `https://<site>.web.app/*` / `https://<site>.firebaseapp.com/*` origin (temporarily adding `http://127.0.0.1:4181/*` only while testing locally).
   - Set **API restrictions -> Restrict key** to ONLY the required APIs:
     - Firebase Installations API
     - Firebase App Check API
     - Identity Toolkit / Firebase Authentication API
     - Firebase AI Logic API (`firebasevertexai.googleapis.com`)

## 4. Expected Wiring in SONOPHASE (`createFirebaseCloudProvider`)

Do **not** modify `src/ai/firebase.ts` or `src/ai/assistant.ts`—the security boundary is already implemented:
- `createFirebaseCloudProvider({ app, appCheck, model, isAuthorized })` fetches limited-use App Check tokens (`useLimitedUseAppCheckTokens: true`) and calls `InferenceMode.ONLY_IN_CLOUD`.
- `EvidenceAssistant` requires the user to click **Review cloud request**, inspect the exact ≤ 1,536-byte numeric JSON payload and its SHA-256 digest, and click **Allow this request**.
- Raw video frames, file paths, filenames, and free-text notes are rejected before reaching Firebase.

## 5. Local Verification Criteria After Wiring

Once wired in an owner-controlled `.env.local` + bootstrap check:
1. Run `npm run typecheck && npm run build`.
2. Scan staged build and repo with the redacted secret scanner (`findings: []`, or verify only expected public config if intentionally testing locally—never publish `.env.local`).
3. Open **AI Intelligence & Evidence** on an analyzed specimen, click **Review cloud request**, approve the SHA-256 payload, and verify the UI displays:
   - Status: **`VALIDATED`**
   - Implementation: **`firebase`**
   - Source: **`in_cloud`**
   - Grounded citations linked back to existing probes/revisions.
