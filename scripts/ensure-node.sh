#!/usr/bin/env bash
# 为 kengine 准备 Node.js 20+。系统若仍是 Node 18，则安装到项目内 .runtime，不替换系统 Node。
# 用法：source scripts/ensure-node.sh

KENGINE_NODE_VERSION="${KENGINE_NODE_VERSION:-22.24.0}"
KENGINE_ROOT="${KENGINE_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
KENGINE_RUNTIME_DIR="${KENGINE_RUNTIME_DIR:-$KENGINE_ROOT/.runtime}"

kengine_node_major() {
  local bin="$1"
  "$bin" -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0
}

kengine_use_node() {
  local bin="$1"
  NODE_BIN="$bin"
  NPM_BIN="$(dirname "$bin")/npm"
  export NODE_BIN NPM_BIN
  export PATH="$(dirname "$bin"):$PATH"
}

kengine_linux_node_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo "linux-x64" ;;
    aarch64|arm64) echo "linux-arm64" ;;
    *)
      echo "不支持的 CPU 架构: $(uname -m)" >&2
      return 1
      ;;
  esac
}

kengine_download() {
  local url="$1" dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    echo "需要 curl 或 wget 以下载 Node.js" >&2
    return 1
  fi
}

ensure_kengine_node() {
  local candidate major runtime_node arch dist_name base_url tmpdir archive shasums expected actual

  if [[ -n "${NODE_BIN:-}" && -x "${NODE_BIN}" ]]; then
    major="$(kengine_node_major "$NODE_BIN")"
    if [[ "$major" -ge 20 ]]; then
      kengine_use_node "$NODE_BIN"
      return 0
    fi
  fi

  runtime_node="$KENGINE_RUNTIME_DIR/node/bin/node"
  if [[ -x "$runtime_node" ]]; then
    major="$(kengine_node_major "$runtime_node")"
    if [[ "$major" -ge 20 ]]; then
      kengine_use_node "$runtime_node"
      return 0
    fi
  fi

  if command -v node >/dev/null 2>&1; then
    candidate="$(command -v node)"
    major="$(kengine_node_major "$candidate")"
    if [[ "$major" -ge 20 ]]; then
      kengine_use_node "$candidate"
      return 0
    fi
    echo "==> 系统 Node 为 $("$candidate" -v)，低于 20，改为安装项目内 Node v${KENGINE_NODE_VERSION}"
  else
    echo "==> 未找到系统 Node，安装项目内 Node v${KENGINE_NODE_VERSION}"
  fi

  arch="$(kengine_linux_node_arch)"
  dist_name="node-v${KENGINE_NODE_VERSION}-${arch}"
  base_url="https://nodejs.org/dist/v${KENGINE_NODE_VERSION}"
  tmpdir="$(mktemp -d)"
  archive="$tmpdir/${dist_name}.tar.gz"
  shasums="$tmpdir/SHASUMS256.txt"

  echo "==> 下载 ${base_url}/${dist_name}.tar.gz"
  kengine_download "${base_url}/${dist_name}.tar.gz" "$archive"
  kengine_download "${base_url}/SHASUMS256.txt" "$shasums"
  expected="$(awk -v name="${dist_name}.tar.gz" '$2 == name { print $1 }' "$shasums")"
  if [[ -z "$expected" ]]; then
    echo "未在 SHASUMS256.txt 中找到 ${dist_name}.tar.gz" >&2
    rm -rf "$tmpdir"
    return 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$archive" | awk '{print $1}')"
  else
    actual="$(shasum -a 256 "$archive" | awk '{print $1}')"
  fi
  if [[ "$actual" != "$expected" ]]; then
    echo "Node.js 安装包校验失败" >&2
    rm -rf "$tmpdir"
    return 1
  fi

  mkdir -p "$KENGINE_RUNTIME_DIR"
  rm -rf "$KENGINE_RUNTIME_DIR/node" "$KENGINE_RUNTIME_DIR/$dist_name"
  tar -xzf "$archive" -C "$KENGINE_RUNTIME_DIR"
  mv "$KENGINE_RUNTIME_DIR/$dist_name" "$KENGINE_RUNTIME_DIR/node"
  rm -rf "$tmpdir"

  if [[ ! -x "$runtime_node" ]]; then
    echo "Node.js 安装失败: $runtime_node" >&2
    return 1
  fi
  kengine_use_node "$runtime_node"
}

ensure_kengine_node
echo "==> Node: $("$NODE_BIN" -v) ($NODE_BIN)"
