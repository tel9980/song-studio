#!/usr/bin/env bash
# 一语成歌 · 一键发布（Worker + 前端构建戳 + GitHub → Cloudflare Pages）
set -euo pipefail
cd "$(dirname "$0")"

WRANGLER="${WRANGLER:-/root/.npm/_npx/06dec04646385401/node_modules/wrangler/bin/wrangler.js}"
ROOT="$(cd "$(dirname "$0")" && pwd)"
if [ -f "$HOME/.dsh/.env" ]; then set -a; source "$HOME/.dsh/.env"; set +a; fi
export NODE_USE_ENV_PROXY=1

BUILD="$(date -u +%Y%m%d%H%M%S)"
echo "==> 构建戳 $BUILD"

# 1) 替换 index.html 里的 app.js / sw.js 缓存版本号（幂等）
sed -E -i "s/\?v=(__BUILD__|[0-9]{14})/?v=$BUILD/g" index.html
grep -q "?v=$BUILD" index.html || { echo "版本号替换失败" >&2; exit 1; }

# 2) 部署音频 Worker（显式指定 config，避免误把目录当静态资源上传）
node "$WRANGLER" deploy --config "$ROOT/worker/wrangler.toml" --name song-studio-api

# 3) 提交、推送，并直接部署静态站到 Cloudflare Pages（不依赖 GitHub webhook）
# 只暂存本项目文件，避免把工作区里其它项目的改动带进发布提交
git add index.html app.js sw.js worker/index.js worker/wrangler.toml README.md deploy.sh scripts/ vendor/ tests/ package.json
if ! git diff --cached --quiet; then
  git commit -m "chore: release v1.10 ($BUILD)"
fi
git push origin HEAD
SHA="$(git rev-parse --short HEAD)"
for i in 1 2 3 4 5; do
  if node "$WRANGLER" pages deploy . --project-name song-studio --branch main --commit-hash "$SHA"; then break; fi
  echo "Pages 部署重试 $i/5…"; sleep 3
done

# 4) 等待 Pages 站点带上新构建戳
SITE="${SITE:-https://mc.1211.cc.cd}"
echo "==> 等待站点更新并做冒烟测试"
node scripts/smoke.mjs --wait-build "$BUILD"
