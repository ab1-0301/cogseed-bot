#!/bin/sh
set -u
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ "$(uname -m)" != "arm64" ]; then
  printf '%s\n' '此安装包适用于 Apple Silicon（M1/M2/M3/M4 等），不适用于 Intel Mac。'
  printf '%s' '按回车关闭：'; read -r REPLY
  exit 1
fi
if ! /usr/bin/sw_vers -productVersion | /usr/bin/awk -F. '{ if ($1 > 13 || ($1 == 13 && $2 >= 5)) exit 0; exit 1 }'; then
  printf '%s\n' '此安装包需要 macOS 13.5 或更高版本。'
  printf '%s' '按回车关闭：'; read -r REPLY
  exit 1
fi
"$ROOT/runtime/node" "$ROOT/install.mjs"
RESULT=$?
if [ "$RESULT" -eq 0 ]; then
  open "$HOME/Library/Application Support/MeshSeed MCP/CogSeed配置说明.txt"
fi
printf '\n%s' '按回车关闭：'; read -r REPLY
exit "$RESULT"
