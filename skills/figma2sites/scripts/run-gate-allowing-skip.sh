#!/usr/bin/env bash
set +e

node "$@"
code=$?

set -e

if [ "$code" -eq 0 ]; then
  echo "门禁通过"
  exit 0
fi

if [ "$code" -eq 2 ]; then
  echo "门禁未执行任何比对（SKIP），不计入失败"
  exit 0
fi

echo "门禁失败（退出码 ${code}）"
exit "$code"
