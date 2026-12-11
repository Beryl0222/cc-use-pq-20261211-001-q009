#!/usr/bin/env bash
# 端到端演示：生成题述场景 -> 签署来件报告 -> 绑定用途包 -> 双轨出具
# 公开领取凭据与库内档 -> 重算复核 -> 公开查询正反例 -> 渲染中文交接结论。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "== build =="
npm run build

echo "== generate scenario inputs =="
node scenario/make-demo.mjs

rm -rf scenario/out
mkdir -p scenario/out

echo "== issue signed handoff report =="
node dist/src/cli.js issue \
  --catalog scenario/data/catalog.json \
  --receipts scenario/data/receipts.json \
  --inventory scenario/data/inventory.json \
  --plan scenario/data/plan.json \
  --at 25 --width 256 \
  --report scenario/out/handoff.json > scenario/out/issue-handoff.json

echo "== bind purpose package to the signed handoff =="
node scenario/bind-purposes.mjs

echo "== preview purpose-based conclusions =="
node dist/src/cli.js purpose \
  --report scenario/out/handoff.json \
  --purposes scenario/data/purposes.json \
  --catalog scenario/data/catalog.json \
  --at 30 > scenario/out/purpose-preview.json

echo "== issue public voucher + internal archive (once-only files) =="
node dist/src/cli.js issue-purpose \
  --report scenario/out/handoff.json \
  --purposes scenario/data/purposes.json \
  --catalog scenario/data/catalog.json \
  --at 30 \
  --public scenario/out/public-pickup.json \
  --internal scenario/out/internal-handover.json > scenario/out/issue-purpose.json

echo "== verify both documents by replay =="
node dist/src/cli.js verify-purpose \
  --report scenario/out/handoff.json \
  --purposes scenario/data/purposes.json \
  --catalog scenario/data/catalog.json \
  --public scenario/out/public-pickup.json \
  --internal scenario/out/internal-handover.json > scenario/out/verify.json
cat scenario/out/verify.json

echo "== public lookup: approved component =="
node dist/src/cli.js public-lookup \
  --public scenario/out/public-pickup.json --object Similar02 \
  > scenario/out/lookup-similar02.json
cat scenario/out/lookup-similar02.json

echo "== public lookup: study-only and swapped components must be denied =="
for object in StudySample SupplementVase PairAlpha PairBeta; do
  set +e
  node dist/src/cli.js public-lookup \
    --public scenario/out/public-pickup.json --object "$object" \
    > "scenario/out/lookup-denied-${object}.txt" 2>&1
  status=$?
  set -e
  printf '%s exit=%s\n' "$object" "$status" | tee -a "scenario/out/lookup-denied-${object}.txt"
done

echo "== render on-site conclusion markdown =="
node scenario/render-conclusion.mjs

echo "== done: scenario/out/交接结论.md =="
