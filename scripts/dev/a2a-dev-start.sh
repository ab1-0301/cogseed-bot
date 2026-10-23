#!/usr/bin/env bash
# 手动验收用的双端启动（dev only）：B=本仓库/9223（接收方），A=CogSeed-2/9224（发起方）。
# 前置：Hub 已在 127.0.0.1:4202 运行，~/.cogseed/a2a-dev/fixture.json 里有账号 token。
set -euo pipefail

HERE="$(cd "$(dirname "$0")/../.." && pwd)"
# 对端是 messaging variant 的独立 checkout（本仓库的 variant 被锁成 cogseed，
# 同仓开不出第二个 variant）。改了跨方协议时记得把 src/main、src/renderer 同步过去。
PEER="${A2A_PEER_DIR:-$HOME/Documents/CogSeed-2}"
FIXTURE="$HOME/.cogseed/a2a-dev/fixture.json"
LOGS="$HOME/.cogseed/a2a-dev/logs"
mkdir -p "$LOGS"

# Hub 会撤销旧会话（重启、再次登录都会），导致注入的 token 401、relay 轮询失效。
# 每次启动前用保存的手机号重登同一对账号，token 保持新鲜，联系人关系不变。
if [ -f "$FIXTURE" ] && [ "${A2A_SKIP_RELOGIN:-0}" != "1" ]; then
  ( cd "$HERE" && node scripts/dev/a2a-reception-fixture.mjs --relogin >/dev/null ) || {
    echo "relogin failed (hub down?); falling back to saved tokens" >&2
  }
fi

token() { node -e "process.stdout.write(require('$FIXTURE')['$1'].token)"; }
A_TOKEN="$(token A)"
B_TOKEN="$(token B)"

stop_port() {
  local pid
  # lsof 在没有进程占用端口时返回 1；set -e 下必须兜住，否则脚本会静默退出。
  pid="$(lsof -nP -i ":$1" 2>/dev/null | tail -1 | awk '{print $2}' || true)"
  if [ -n "${pid:-}" ]; then kill -9 "$pid" 2>/dev/null || true; fi
}

if [ "${1:-}" = "stop" ]; then
  stop_port 9223; stop_port 9224
  echo "stopped 9223/9224"
  exit 0
fi

stop_port 9223; stop_port 9224
sleep 4

( cd "$HERE" && COGSEED_A2A_HUB_URL=http://127.0.0.1:4202 COGSEED_A2A_HUB_TOKEN="$B_TOKEN" \
  nohup npm run start:electron -- --cogseed-runtime-variant=cogseed --remote-debugging-port=9223 \
  > "$LOGS/b.log" 2>&1 & )
( cd "$PEER" && COGSEED_A2A_HUB_URL=http://127.0.0.1:4202 COGSEED_A2A_HUB_TOKEN="$A_TOKEN" \
  nohup npm run start:electron -- --cogseed-runtime-variant=messaging --remote-debugging-port=9224 \
  > "$LOGS/a.log" 2>&1 & )

echo "starting B(9223) + A(9224); logs: $LOGS"
