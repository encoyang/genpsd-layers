#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

ROOT="$(pwd)"
if [[ -x "$ROOT/bin/php" ]]; then
  PHP="$ROOT/bin/php"
elif command -v php >/dev/null 2>&1; then
  PHP="$(command -v php)"
else
  echo "未找到 php。请安装 PHP 8+（需 curl、fileinfo），或保留本仓库 bin/php。"
  exit 1
fi

if [[ ! -f .env ]]; then
  cp .env.example .env
fi

PORT="${PORT:-3000}"
echo "Using: $PHP"
echo "Demo: http://127.0.0.1:${PORT}/"
exec "$PHP" -S "127.0.0.1:${PORT}" router.php
