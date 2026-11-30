# Production deployment

Sonophase builds into static origin-root assets in `dist/` and requires a secure context (`https://` in production or `http://127.0.0.1` / `localhost` locally) for WebCodecs, OffscreenCanvas, IndexedDB, App Check, and browser Prompt API checks.

## Local production build and preview

Run with **Node.js 22.12+** and **npm**:

```sh
npm ci
npm run typecheck
npm run build
npm exec vite -- preview --host 127.0.0.1 --port 4181 --strictPort
```

Verify the served routes at `http://127.0.0.1:4181/`:
- `/` (`text/html`) — Sonophase workstation
- `/harness/` (`text/html`) — Engineering verification harness
- `/engine.js` (`text/javascript`) — Importable Sonophase 0.3.0 engine module
- `/workstation.js` (`text/javascript`) — Workstation application bundle
- `/assets/*.webm` (`video/webm`) — Bundled simulated demonstration and calibration clips

Hash navigation (`#media`, `#inspect`, `#reveal`, `#science`, `#acoustic`, `#compare`, `#evidence`) requires no SPA rewrite rule, leaving `/harness/` directly reachable.

## Firebase Hosting template (`firebase.hosting.json`)

The root `firebase.hosting.json` configures static delivery from `dist/` without hardcoding any project ID, `.firebaserc` alias, or credentials:

- Sets `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin` on all responses.
- Applies `Cache-Control: public, max-age=31536000, immutable` to content-hashed `/assets/**`.
- Applies `Cache-Control: no-cache` to `/`, `/index.html`, `/harness/**`, `/engine.js`, and `/workstation.js`.

## Authorized remote deployment procedure (owner-gated)

Remote publication is **not** executed automatically. Before deploying externally:

1. Coordinate with Gemini Neon's Firebase setup so only one authorized Firebase project exists (no duplicate project creation or unapproved Blaze billing).
2. Complete Firebase Auth, App Check (reCAPTCHA for the production HTTPS origin), and AI Logic setup per [Safe Firebase setup guide](FIREBASE_SAFE_SETUP_GUIDE.md).
3. Run the redacted secret scan ([Secret scan](SECRET_SCAN.md)) on the target build and confirm zero findings.
4. Deploy explicitly using Firebase CLI with explicit project and site flags against the owner-approved Hosting target:

```sh
firebase deploy --config firebase.hosting.json --only hosting:<approved-site-id> --project <approved-project-id>
```

5. Re-run `Review cloud request` on the live `https://` origin and verify `VALIDATED`, `firebase`, `in_cloud` before announcing live cloud readiness.
