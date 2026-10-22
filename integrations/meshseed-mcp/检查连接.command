#!/bin/sh
set -u
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -d "$ROOT/current" ]; then ROOT="$ROOT/current"; fi
"$ROOT/runtime/node" "$ROOT/check.mjs"
RESULT=$?
printf '\n%s' '按回车关闭：'; read -r REPLY
exit "$RESULT"
