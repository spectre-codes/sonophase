#!/usr/bin/env bash
set -euo pipefail
output_dir=${SONOPHASE_REFERENCE_DIR:-evidence/reference}
mkdir -p "$output_dir"
for source in reference/reference-tests/ref0[1-4]_*.py; do
  filename=$(basename "$source" .py)
  python3 -B "$source" --out-json "$output_dir/$filename.json"
done
node reference/reference-tests/ref05_encoded_container_claim_firewall_and_bench.mjs "$output_dir/ref05_encoded_container_claim_firewall_and_bench.json"
