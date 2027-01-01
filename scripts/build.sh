#!/usr/bin/env bash
# 构建脚本：自动注入版本号 + 清理调试输出
# 用法：bash scripts/build.sh
set -euo pipefail

VERSION=$(date +%Y%m%d%H%M%S)
GIT_HASH=$(git rev-parse --short HEAD 2>/dev/null || echo "dev")
echo "📦 构建版本: ${VERSION} (${GIT_HASH})"

# 1. 注入版本号到 index.html
sed -i "s/app.js?v=[0-9]*/app.js?v=${VERSION}/g" index.html
sed -i "s/sw.js?v=[0-9]*/sw.js?v=${VERSION}/g" index.html

# 2. 注入构建信息到 Worker（可选，用于 /api/health 展示）
if [ -f worker/index.js ]; then
  sed -i "s/version: '1.10'/version: '1.10+${VERSION}'/g" worker/index.js
fi

# 3. 输出构建产物清单
echo "✅ 构建完成"
echo "   index.html 版本号: ${VERSION}"
echo "   Worker 版本: 1.10+${VERSION}"
echo "   Git: ${GIT_HASH}"