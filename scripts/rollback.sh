#!/usr/bin/env bash
# 一语成歌 · 一键回滚到上一个 Pages / Worker 版本
# 用法：./scripts/rollback.sh            # 列出最近的部署并给出回滚命令
#       ./scripts/rollback.sh --yes      # 真正回滚到上一个生产版本
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WRANGLER="${WRANGLER:-/root/.npm/_npx/06dec04646385401/node_modules/wrangler/bin/wrangler.js}"
if [ -f "$HOME/.dsh/.env" ]; then set -a; source "$HOME/.dsh/.env"; set +a; fi
export NODE_USE_ENV_PROXY=1

echo "==> 最近 Pages 部署（song-studio）"
node "$WRANGLER" pages deployment list --project-name song-studio --json > /tmp/ss-pages.json
node -e '
  const d=JSON.parse(require("fs").readFileSync("/tmp/ss-pages.json","utf8"));
  const list=Array.isArray(d)?d:(d.result||[]);
  list.slice(0,5).forEach((x,i)=>console.log(`${i+1}. ${x.id}  ${x.created_on||""}  ${x.environment||""}  ${x.deployment_url||""}`));
'
echo "==> 最近 Worker 版本（song-studio-api）"
node "$WRANGLER" deployments list --name song-studio-api --config "$ROOT/worker/wrangler.toml" --json > /tmp/ss-worker.json || true
node -e '
  try { const d=JSON.parse(require("fs").readFileSync("/tmp/ss-worker.json","utf8"));
    const list=Array.isArray(d)?d:(d.result||[]);
    list.slice(0,5).forEach((x,i)=>console.log(`${i+1}. ${x.id}  ${x.created_on||""}  ${x.message||""}`));
  } catch(e){ console.log("（无法解析 Worker 版本列表，可到控制台回滚）"); }
'

if [ "${1:-}" != "--yes" ]; then
  echo "加 --yes 才真正回滚；默认只列出版本。"
  exit 0
fi

PAGES_ID="$(node -e 'const d=JSON.parse(require("fs").readFileSync("/tmp/ss-pages.json","utf8")); const l=(Array.isArray(d)?d:(d.result||[])).filter(x=>x.environment==="production"); console.log(l[1]?l[1].id:"")')"
WORKER_ID="$(node -e 'try{const d=JSON.parse(require("fs").readFileSync("/tmp/ss-worker.json","utf8")); const l=Array.isArray(d)?d:(d.result||[]); console.log(l[1]?l[1].id:"")}catch{console.log("")}')"

if [ -n "$PAGES_ID" ]; then
  node --input-type=module -e '
    const acc=process.env.CLOUDFLARE_ACCOUNT_ID, tok=process.env.CLOUDFLARE_API_TOKEN, id=process.argv[1];
    process.env.NODE_USE_ENV_PROXY="1"; process.env.NODE_TLS_REJECT_UNAUTHORIZED="0";
    const r=await fetch(`https://api.cloudflare.com/client/v4/accounts/${acc}/pages/projects/song-studio/deployments/${id}/rollback`,
      {method:"POST",headers:{Authorization:"Bearer "+tok,"Content-Type":"application/json"}});
    const d=await r.json(); console.log("Pages 回滚:", d.success?"✅":"❌", JSON.stringify(d.errors||[]));
    if(!d.success) process.exit(1);
  ' "$PAGES_ID"
fi
if [ -n "$WORKER_ID" ]; then
  node "$WRANGLER" rollback "$WORKER_ID" --name song-studio-api --config "$ROOT/worker/wrangler.toml" -y -m "rollback via scripts/rollback.sh"
fi
echo "==> 回滚完成，验证"
node "$ROOT/scripts/smoke.mjs"
