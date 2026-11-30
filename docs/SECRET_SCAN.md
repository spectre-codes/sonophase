# Redacted Secret and Credential Scan

A local deterministic secret-indicator scan was performed across the Sonophase source/documentation working tree, compiled `dist/` bundle, all 7 git history commit archives (`cbbc42e` through `d3d091f`), and the staged final delivery package.

## Rules Checked

- Private key headers (`-----BEGIN ... PRIVATE KEY-----`)
- AWS access key IDs (`AKIA...` / `ASIA...`)
- GitHub, OpenAI, Google API (`AIza...`), and Slack token patterns
- Literal Bearer token strings
- Credential-like variable assignments (emitting paths, rule names, classifications, and counts only—never printing matched text)
- Recursive inspection of ZIP and TAR archives up to depth 3 (128 MiB per-entry cap; excluding `.git`, `node_modules`, `.vite-cache`, `test-results`, and `playwright-report`)

## Observed Results

- **Git history (`7` commit tarballs, `954` entries / `55,513,579` bytes):** `0` findings, `0` skipped entries (`verification/secret-scan-history.json`).
- **Source & documentation tree (excluding compiled `dist/`):** `0` findings, `0` skipped entries (`verification/secret-scan-source.json`).
- **Full repository including compiled `dist/` (`verification/secret-scan-repo.json`):** `0` real secret `indicator` findings and `0` skipped entries. The `credential-assignment` regex matched `3` minified JS expressions inside Vite's compiled bundle of upstream `@firebase/ai@3.1.0` (`dist/assets/index.esm-CiHQ8ziw.js`: `placeholder-like: 1` for error constant `NO_API_KEY`, `review: 2` for `apiKey:` property lookup and `getAuthToken=` SDK function binding). Verified non-secret upstream SDK code.
- **Staged final delivery (`verification/secret-scan-delivery.json`):** `0` real secret `indicator` findings and `0` skipped entries; only the same `3` verified non-secret `@firebase/ai@3.1.0` bindings inside `deployment/dist/assets/index.esm-CiHQ8ziw.js` and `SONOPHASE_LATEST_WORKING_FALLBACK.tar.gz` had `0` findings.

## Reproduce Locally

```sh
python3 verification/scan-secret-indicators.py /path/to/target > /tmp/secret-scan-out.json
```

The scanner emits only file paths, rule names, classifications, and counts—never secret values. Re-run before any public push or external Hosting deployment, especially if `.env.local` or temporary App Check configuration is tested locally.
