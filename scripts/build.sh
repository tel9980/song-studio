#!/usr/bin/env bash
# 构建脚本：给 index.html 的所有静态资源打上新构建戳（幂等，跑几次都一样）
# 用法：bash scripts/build.sh        （可传 BUILD_VERSION=... 固定版本号）
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${BUILD_VERSION:-$(date -u +%Y%m%d%H%M%S)}"
GIT_HASH=$(git rev-parse --short HEAD 2>/dev/null || echo "dev")
# 版本号唯一来源：package.json（1.11.0 → 1.11），别再在本脚本里写死
MAJOR=$(node -p "require('./package.json').version.split('.').slice(0,2).join('.')")
echo "📦 构建版本: ${VERSION} (${GIT_HASH})"

# 1) 三个本地脚本统一换成同一构建戳；不管原来有没有 ?v= 都能覆盖（幂等）
for f in lib/song-utils.js app.js; do
  sed -E -i "s|(${f})(\\?v=[^\"']*)?([\"'])|${f}?v=${VERSION}\\3|g" index.html
done
grep -q "app.js?v=${VERSION}" index.html || { echo "版本号替换失败" >&2; exit 1; }

# 2) Worker 版本号：v${MAJOR} 后面跟上构建戳（每次都整段覆盖旧戳，不会越拼越长）
if [ -f worker/index.js ]; then
  sed -E -i "s/version: '[^']*'/version: '${MAJOR}+${VERSION}'/" worker/index.js
fi

# 3) 输出构建产物清单
echo "✅ 构建完成"
echo "   index.html 资源戳: ${VERSION}"
echo "   Worker 版本: ${MAJOR}+${VERSION}"
echo "   Git: ${GIT_HASH}"
