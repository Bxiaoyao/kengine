#!/usr/bin/env bash
# Kengine 进程管理：start|stop|restart|status
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PID_FILE="$ROOT/kengine.pid"
LOG_FILE="$ROOT/kengine.log"
PORT="${PORT:-5022}"
HOST="${HOST:-127.0.0.1}"

cd "$ROOT"

is_running() {
  if [[ -f "$PID_FILE" ]]; then
    local pid
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "${pid:-}" ]] && kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

stop() {
  if is_running; then
    local pid
    pid="$(cat "$PID_FILE")"
    echo "停止 PID $pid"
    kill "$pid" 2>/dev/null || true
    sleep 1
    kill -9 "$pid" 2>/dev/null || true
  fi
  if command -v lsof >/dev/null 2>&1; then
    local pids
    pids="$(lsof -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "${pids:-}" ]]; then
      # shellcheck disable=SC2086
      kill $pids 2>/dev/null || true
      sleep 1
      # shellcheck disable=SC2086
      kill -9 $pids 2>/dev/null || true
    fi
  elif command -v ss >/dev/null 2>&1; then
    local pids
    pids="$(ss -lntp 2>/dev/null | awk -v port=":$PORT" '$4 ~ port {print}' | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | sort -u || true)"
    if [[ -n "${pids:-}" ]]; then
      # shellcheck disable=SC2086
      kill $pids 2>/dev/null || true
    fi
  fi
  rm -f "$PID_FILE"
  echo "已停止"
}

start() {
  if is_running; then
    echo "已在运行 PID $(cat "$PID_FILE")"
    return 0
  fi
  if [[ ! -f dist/cli.js ]]; then
    echo "缺少 dist/cli.js，请先完成部署打包"
    exit 1
  fi
  # shellcheck disable=SC1091
  source "$ROOT/scripts/ensure-node.sh"
  echo "启动 Kengine ${HOST}:${PORT}"
  nohup "$NODE_BIN" dist/cli.js serve --host "$HOST" --port "$PORT" --no-open >>"$LOG_FILE" 2>&1 &
  echo $! >"$PID_FILE"
  sleep 1
  if is_running; then
    echo "已启动 PID $(cat "$PID_FILE")"
  else
    echo "启动失败，查看日志: $LOG_FILE"
    tail -n 40 "$LOG_FILE" || true
    exit 1
  fi
}

status() {
  if is_running; then
    echo "running pid=$(cat "$PID_FILE") host=$HOST port=$PORT"
    curl -sS -m 5 -H "Host: 127.0.0.1" "http://127.0.0.1:${PORT}/api/topics" || true
    echo
  else
    echo "stopped"
  fi
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) status ;;
  *)
    echo "用法: $0 {start|stop|restart|status}"
    exit 1
    ;;
esac
