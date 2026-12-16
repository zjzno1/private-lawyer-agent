#!/bin/sh
# macOS 双击启动 Markdown 预览，并自动打开浏览器；关闭终端窗口即停止
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "未找到 node，请先安装 Node.js 24"
  exit 1
fi
exec node scripts/md-preview.mjs --open
