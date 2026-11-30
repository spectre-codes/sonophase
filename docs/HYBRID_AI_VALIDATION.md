# Hybrid AI Validation Report

**Verified:** 1 December 2026 (Live HTTPS production deployment at <https://sonophase-app-add4d.web.app> + local Vitest/Playwright suites)

## Summary Matrix

| Path | Observed Result | Status |
| --- | --- | --- |
| **Deterministic grounded evidence** | Passed across fresh simulated specimen analyses (Revisions 1 & 2, 120 decoded-PTS frames per take) and unit/browser suites. | **Verified** |
| **Assistant & consent contracts** | 27/27 tests in `test/assistant.test.ts` passed (single-use SHA-256 consent, current revision guard, metric ID grounding, zero media bytes to cloud, unverified provider rejection). | **Verified (unit)** |
| **Local iframe egress isolation** | `test/egress.browser.ts` passed inside Brave (`LOCAL_PROMPT_CSP` blocked hostile script egress before reaching receiving server). | **Verified (browser)** |
| **Firebase AI Logic + App Check + Auth (Live HTTPS)** | Verified live on <https://sonophase-app-add4d.web.app> (Brave `157.0.8103.79`, zero debug tokens): `exchangeRecaptchaEnterpriseToken` HTTP `200`, Anonymous Auth `signUp`/`lookup` HTTP `200`, `firebasevertexai.googleapis.com/.../gemini-3.1-flash-lite:generateContent` HTTP `200`. UI displayed **`Validated cloud response`** · **`Requested cloud · VALIDATED · firebase · gemini-3.1-flash-lite · in_cloud`** with `5` grounded claims and clickable revision-bound citations after explicit SHA-256 consent on the `1,526`-byte canonical numeric payload. | **Verified LIVE on HTTPS** |
| **Chrome on-device Prompt API (`LanguageModel`)** | Tested on Brave `157.0.8103.79` (7.2 GiB RAM Linux host): `LanguageModel` exposed, `availability()` returned `"unavailable"`. Clicking **Ask local model** executed the isolated provider, returned `UNAVAILABLE` / `PROVIDER_UNAVAILABLE`, and fell back cleanly to deterministic evidence with `0` external requests. Live on-device generation remains gated on an eligible Chrome profile/hardware with an installed model. | **Fallback verified; live model hardware-gated** |
