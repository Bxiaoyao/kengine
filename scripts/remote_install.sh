#!/usr/bin/env bash
# 服务器端安装/更新（在解压后的项目目录执行）
# 例如：/home/kengine
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PORT="${PORT:-5022}"
HOST="${HOST:-127.0.0.1}"
PUBLIC_HOSTS="${PUBLIC_HOSTS:-www.xiwu.site,xiwu.site}"

echo "==> 项目目录: $ROOT"
echo "==> 端口: $PORT"

# shellcheck disable=SC1091
source "$ROOT/scripts/ensure-node.sh"

if [[ ! -f dist/cli.js || ! -f web/dist/index.html ]]; then
  echo "缺少 dist/cli.js 或 web/dist/index.html。请在本机用 ./scripts/deploy.sh 重新打包。"
  exit 1
fi

echo "==> 安装生产依赖"
if [[ -f package-lock.json ]]; then
  "$NPM_BIN" ci --omit=dev
else
  "$NPM_BIN" install --omit=dev
fi

mkdir -p data output

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "==> 已生成 .env，请按需填入模型与搜索密钥"
fi

if grep -q '^KENGINE_ALLOWED_HOSTS=' .env; then
  sed -i.bak "s|^KENGINE_ALLOWED_HOSTS=.*|KENGINE_ALLOWED_HOSTS=${PUBLIC_HOSTS}|" .env && rm -f .env.bak
else
  printf '\nKENGINE_ALLOWED_HOSTS=%s\n' "$PUBLIC_HOSTS" >> .env
fi

chmod +x scripts/*.sh 2>/dev/null || true

echo "==> 初始化数据库"
"$NODE_BIN" dist/cli.js db init

echo "==> 启动/重启服务"
PORT="$PORT" HOST="$HOST" ./scripts/manage.sh restart

echo "==> 健康检查"
sleep 1
curl -sS -m 5 -H "Host: 127.0.0.1" "http://127.0.0.1:${PORT}/api/topics" || true
echo

if [[ -x scripts/ensure-nginx.sh ]]; then
  echo "==> 检查 nginx 反代"
  bash scripts/ensure-nginx.sh || true
fi

echo
echo "完成。"
echo "  本机: http://127.0.0.1:${PORT}/"
echo "  网页: https://www.xiwu.site/kengine/"
echo "  运维: ./scripts/manage.sh status|start|stop|restart"
