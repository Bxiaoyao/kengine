#!/usr/bin/env bash
# Kengine — 一键打包并上传到 xiwu.site 机器
# 用法：
#   ./scripts/deploy.sh              # 构建 + 打包 + scp 上传
#   ./scripts/deploy.sh --pack-only  # 只打包
#   ./scripts/deploy.sh --upload-only
#   ./scripts/deploy.sh --install    # 上传后在服务器解压并安装
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

REMOTE_HOST="${REMOTE_HOST:-root@124.222.156.43}"
REMOTE_DIR="${REMOTE_DIR:-/home}"
PKG_NAME="kengine-deploy.tar.gz"
PKG_PATH="$ROOT/$PKG_NAME"
REMOTE_APP_DIR="${REMOTE_APP_DIR:-kengine}"
PUBLIC_BASE="${PUBLIC_BASE:-/kengine/}"
PUBLIC_API_BASE="${PUBLIC_API_BASE:-/kengine/api}"

MODE="${1:-}"

build_app() {
  echo "==> 构建后端与 Web（页面 ${PUBLIC_BASE}，接口 ${PUBLIC_API_BASE}）"
  if ! command -v npm >/dev/null 2>&1; then
    echo "未找到 npm，无法构建"
    exit 1
  fi
  if [[ -f package-lock.json ]]; then
    npm ci
  else
    npm install
  fi
  VITE_API_BASE="$PUBLIC_API_BASE" npm run build --workspace kengine-web -- --base "$PUBLIC_BASE"
  npx tsc -p tsconfig.build.json
}

pack() {
  build_app
  echo "==> 打包 $PKG_NAME"
  rm -f "$PKG_PATH"
  COPYFILE_DISABLE=1 tar -czf "$PKG_PATH" --no-mac-metadata \
    --exclude='.DS_Store' \
    --exclude='._*' \
    --exclude='node_modules' \
    --exclude='web/node_modules' \
    --exclude='.env' \
    --exclude='data' \
    --exclude='output' \
    --exclude='*.sqlite' \
    --exclude='*.sqlite-shm' \
    --exclude='*.sqlite-wal' \
    --exclude='*-deploy.tar.gz' \
    dist/ \
    web/dist/ \
    web/package.json \
    deploy/ \
    scripts/ \
    docs/ \
    package.json \
    package-lock.json \
    tsconfig.json \
    tsconfig.build.json \
    .env.example \
    README.md
  ls -lh "$PKG_PATH"
  echo "==> 恢复本地默认 Web 构建"
  npm run build --workspace kengine-web
}

upload() {
  if [[ ! -f "$PKG_PATH" ]]; then
    echo "缺少 $PKG_PATH，请先打包"
    exit 1
  fi
  echo "==> 上传到 $REMOTE_HOST:$REMOTE_DIR/"
  scp "$PKG_PATH" "$REMOTE_HOST:$REMOTE_DIR/"
  echo "==> 上传完成: $REMOTE_HOST:$REMOTE_DIR/$PKG_NAME"
  echo
  echo "服务器安装："
  echo "  ssh $REMOTE_HOST 'cd $REMOTE_DIR && mkdir -p $REMOTE_APP_DIR && cd $REMOTE_APP_DIR && tar --warning=no-unknown-keyword -xzf $REMOTE_DIR/$PKG_NAME && bash scripts/remote_install.sh'"
}

install_remote() {
  echo "==> 在 $REMOTE_HOST 安装 /home/$REMOTE_APP_DIR"
  ssh "$REMOTE_HOST" "cd $REMOTE_DIR && mkdir -p $REMOTE_APP_DIR && cd $REMOTE_APP_DIR && tar --warning=no-unknown-keyword -xzf $REMOTE_DIR/$PKG_NAME && bash scripts/remote_install.sh"
}

case "$MODE" in
  --pack-only) pack ;;
  --upload-only) upload ;;
  --install) pack; upload; install_remote ;;
  *) pack; upload ;;
esac
