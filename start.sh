#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

# Prefer system Node.js, fall back to bundled local runtime
if ! command -v node >/dev/null 2>&1; then
  if [ -x "$ROOT_DIR/.runtime/node/bin/node" ]; then
    export PATH="$ROOT_DIR/.runtime/node/bin:$PATH"
  else
    echo "[KADR] Не найден Node.js. Установите Node.js 20+ или положите его в .runtime/node/bin"
    exit 1
  fi
fi

# Bootstrap Python venv if missing
if [ ! -x "$ROOT_DIR/backend/.venv/bin/python" ]; then
  echo "[KADR] Создание Python venv и установка зависимостей…"
  python3 -m venv "$ROOT_DIR/backend/.venv"
  "$ROOT_DIR/backend/.venv/bin/python" -m pip install --upgrade pip
  "$ROOT_DIR/backend/.venv/bin/pip" install -r "$ROOT_DIR/backend/requirements.txt"
fi

# Bootstrap npm modules if missing
if [ ! -d "$ROOT_DIR/node_modules" ]; then
  echo "[KADR] Установка зависимостей Electron и UI…"
  npm install
  [ -f "$ROOT_DIR/node_modules/electron/install.js" ] && node "$ROOT_DIR/node_modules/electron/install.js"
  [ -f "$ROOT_DIR/node_modules/esbuild/install.js" ] && node "$ROOT_DIR/node_modules/esbuild/install.js"
fi

if [ "${1:-}" = "--dev" ]; then
  echo "[KADR] Запуск в режиме разработки…"
  npm run dev
else
  if [ ! -f "$ROOT_DIR/dist/index.html" ] || [ ! -f "$ROOT_DIR/dist-electron/main.cjs" ]; then
    echo "[KADR] Сборка приложения…"
    npm run build
  fi
  echo "[KADR] Запуск KADR Studio…"
  npx electron .
fi
