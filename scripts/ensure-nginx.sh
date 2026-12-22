#!/usr/bin/env bash
# 在 xiwu.site 的 nginx 中挂上 /kengine/ → 127.0.0.1:5022
set -euo pipefail

PORT="${PORT:-5022}"
CONF="${NGINX_CONF:-}"

if [[ -z "$CONF" ]]; then
  for candidate in /etc/nginx/conf.d/xiwu.conf /etc/nginx/conf.d/www.xiwu.site.conf /etc/nginx/nginx.conf; do
    if [[ -f "$candidate" ]] && grep -q 'xiwu.site' "$candidate"; then
      CONF="$candidate"
      break
    fi
  done
fi

if [[ -z "$CONF" || ! -f "$CONF" ]]; then
  echo "未找到 xiwu.site 的 nginx 配置。请把 deploy/nginx-kengine-xiwu.conf 并入站点后 reload nginx。"
  exit 0
fi

if grep -q 'location /kengine/' "$CONF"; then
  echo "==> nginx 已有 /kengine/"
  exit 0
fi

if ! command -v nginx >/dev/null 2>&1; then
  echo "本机没有 nginx，未修改 $CONF"
  exit 0
fi

backup="${CONF}.bak.$(date +%Y%m%d%H%M%S)"
cp -a "$CONF" "$backup"

python3 - "$CONF" "$PORT" <<'PY'
import sys
from pathlib import Path

conf = Path(sys.argv[1])
port = sys.argv[2]
text = conf.read_text(encoding="utf-8")
block = f"""
    location = /kengine {{
        return 301 /kengine/;
    }}
    location /kengine/ {{
        proxy_pass http://127.0.0.1:{port}/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        client_max_body_size 8m;
    }}
"""

def find_server_blocks(src: str):
    blocks = []
    i = 0
    while True:
        start = src.find("server", i)
        if start < 0:
            break
        brace = src.find("{", start)
        if brace < 0:
            break
        if src[start:brace].strip() != "server":
            i = start + 6
            continue
        depth = 0
        for j in range(brace, len(src)):
            if src[j] == "{":
                depth += 1
            elif src[j] == "}":
                depth -= 1
                if depth == 0:
                    blocks.append((brace, j))
                    i = j + 1
                    break
        else:
            break
    return blocks

inserted = 0
pieces = []
last = 0
for open_brace, close_brace in find_server_blocks(text):
    body = text[open_brace:close_brace]
    if "xiwu.site" not in body:
        continue
    pieces.append(text[last:close_brace])
    pieces.append(block)
    last = close_brace
    inserted += 1

if not inserted:
    raise SystemExit(f"未在 {conf} 中找到包含 xiwu.site 的 server 块")

pieces.append(text[last:])
conf.write_text("".join(pieces), encoding="utf-8")
print(f"inserted /kengine/ into {inserted} server block(s)")
PY

if nginx -t; then
  if command -v systemctl >/dev/null 2>&1; then
    systemctl reload nginx
  else
    nginx -s reload
  fi
  echo "==> nginx 已重载，网页路径 /kengine/"
else
  cp -a "$backup" "$CONF"
  echo "nginx -t 失败，已恢复 $backup"
  exit 1
fi
