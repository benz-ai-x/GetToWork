#!/bin/zsh -f
set -eu
cd "${0:A:h}/.."
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ! -d node_modules/esbuild ]]; then
  print '请先在本仓库运行 npm ci，安装锁定的开发依赖。'
  exit 1
fi
exec npm run dev:desktop
