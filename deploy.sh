#!/usr/bin/env bash
# 一语成歌 · 一键发布（Worker + 前端构建戳 + GitHub → Cloudflare Pages）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

# wrangler 定位：$WRANGLER 覆盖 → PATH → 本项目 node_modules → 最后退回 npx --yes（会联网装）
if [ -n "${WRANGLER:-}" ]; then
  WRANGLER_CMD=("$WRANGLER")
elif command -v wrangler >/dev/null 2>&1; then
  WRANGLER_CMD=("$(command -v wrangler)")
elif [ -x "$ROOT/node_modules/.bin/wrangler" ]; then
  WRANGLER_CMD=("$ROOT/node_modules/.bin/wrangler")
else
  WRANGLER_CMD=(npx --yes wrangler)
  echo "==> 本机没有 wrangler，改用 npx --yes wrangler（首次会下载）"
fi
if [ -f "$HOME/.dsh/.env" ]; then set -a; source "$HOME/.dsh/.env"; set +a; fi
export NODE_USE_ENV_PROXY=1

BUILD="$(date -u +%Y%m%d%H%M%S)"
echo "==> 构建戳 $BUILD"

# 1) 统一构建戳：index.html 的本地脚本 + worker 版本（唯一实现，见 scripts/build.sh）
BUILD_VERSION="$BUILD" bash scripts/build.sh
grep -q "?v=$BUILD" index.html || { echo "版本号替换失败" >&2; exit 1; }

# 2) 部署音频 Worker（显式指定 config，避免误把目录当静态资源上传）
"${WRANGLER_CMD[@]}" deploy --config "$ROOT/worker/wrangler.toml" --name song-studio-api

# 3) 提交、推送，并直接部署静态站到 Cloudflare Pages（不依赖 GitHub webhook）
# 仓库根就是本项目，git add -A 只影响本项目；node_modules / .wrangler 已在 .gitignore 里
# 用 -A 而不是白名单：新加的目录（icons/、lib/、_headers）不会因为忘了列而漏提交
git add -A .
if ! git diff --cached --quiet; then
  git commit -m "chore: release v$(node -p "require('./package.json').version") ($BUILD)"
fi
git push origin HEAD
SHA="$(git rev-parse --short HEAD)"
for i in 1 2 3 4 5; do
  if "${WRANGLER_CMD[@]}" pages deploy . --project-name song-studio --branch main --commit-hash "$SHA"; then break; fi
  echo "Pages 部署重试 $i/5…"; sleep 3
done

# 4) 等待 Pages 站点带上新构建戳
SITE="${SITE:-https://mc.1211.cc.cd}"
echo "==> 等待站点更新并做冒烟测试"
node scripts/smoke.mjs --wait-build "$BUILD"
