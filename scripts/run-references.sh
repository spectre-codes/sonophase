#!/usr/bin/env bash
set -euo pipefail
mkdir -p evidence/reference
for source in reference/reference-tests/ref0[1-4]_*.py; do
  filename=$(basename "$source" .py)
  python3 -B "$source" --out-json "evidence/reference/$filename.json"
done
node reference/reference-tests/ref05_encoded_container_claim_firewall_and_bench.mjs evidence/reference/ref05_encoded_container_claim_firewall_and_bench.json
