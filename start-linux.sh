#!/usr/bin/env bash
set -euo pipefail

SOURCE="${BASH_SOURCE[0]}"
while [ -L "$SOURCE" ]; do
  DIR="$(cd -P -- "$(dirname -- "$SOURCE")" && pwd)"
  TARGET="$(readlink -- "$SOURCE")"
  if [[ "$TARGET" != /* ]]; then
    SOURCE="$DIR/$TARGET"
  else
    SOURCE="$TARGET"
  fi
done
SCRIPT_DIR="$(cd -P -- "$(dirname -- "$SOURCE")" && pwd)"
cd "$SCRIPT_DIR"

PORT="${PORT:-3000}"
HOST="${HOST:-0.0.0.0}"
NO_BROWSER=0
if [ "${CHGK_NO_BROWSER:-0}" = "1" ]; then
  NO_BROWSER=1
fi

print_usage() {
  cat <<'EOF'
Использование: ./start-linux.sh [--port 3000] [--host 0.0.0.0] [--no-browser]

Опции:
  --port <PORT>   Порт HTTP-сервера (1..65535, по умолчанию 3000 или $PORT)
  --host <HOST>   Адрес прослушивания (по умолчанию 0.0.0.0 или $HOST)
  --no-browser    Не открывать браузер автоматически после запуска
  -h, --help      Показать эту справку

Переменные окружения:
  PORT              Порт сервера (по умолчанию 3000)
  HOST              Хост сервера (по умолчанию 0.0.0.0)
  CHGK_NO_BROWSER=1 Отключить автоматическое открытие браузера
EOF
}

validate_port() {
  local val="$1"
  if ! [[ "$val" =~ ^[0-9]+$ ]] || (( val < 1 || val > 65535 )); then
    echo "[ОШИБКА] Некорректный порт '$val'. Укажите целое число от 1 до 65535." >&2
    exit 1
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      print_usage
      exit 0
      ;;
    --no-browser)
      NO_BROWSER=1
      shift
      ;;
    --port)
      if [ "$#" -lt 2 ] || [ -z "${2:-}" ]; then
        echo "[ОШИБКА] Для флага --port требуется значение." >&2
        exit 1
      fi
      PORT="$2"
      validate_port "$PORT"
      shift 2
      ;;
    --port=*)
      PORT="${1#*=}"
      if [ -z "$PORT" ]; then
        echo "[ОШИБКА] Для флага --port= требуется значение." >&2
        exit 1
      fi
      validate_port "$PORT"
      shift
      ;;
    --host)
      if [ "$#" -lt 2 ] || [ -z "${2:-}" ]; then
        echo "[ОШИБКА] Для флага --host требуется непустое значение." >&2
        exit 1
      fi
      HOST="$2"
      shift 2
      ;;
    --host=*)
      HOST="${1#*=}"
      if [ -z "$HOST" ]; then
        echo "[ОШИБКА] Для флага --host= требуется непустое значение." >&2
        exit 1
      fi
      shift
      ;;
    *)
      echo "[ОШИБКА] Неизвестный параметр: $1" >&2
      echo "Используйте --help для просмотра справки." >&2
      exit 1
      ;;
  esac
done

validate_port "$PORT"

if ! command -v node >/dev/null 2>&1; then
  echo "[ОШИБКА] Node.js не найден в системе!" >&2
  echo "Пожалуйста, установите Node.js версии 18 или выше:" >&2
  echo "https://nodejs.org/" >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if ! [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || (( NODE_MAJOR < 18 )); then
  echo "[ОШИБКА] Требуется Node.js версии >= 18 (обнаружена версия $(node -v))." >&2
  echo "Пожалуйста, обновите Node.js: https://nodejs.org/" >&2
  exit 1
fi

export PORT HOST

echo "Запуск пульта «Что? Где? Когда?» на ${HOST}:${PORT}..."
echo "Пульт оператора (локально): http://localhost:${PORT}"
echo "OBS Browser Source (локально): http://localhost:${PORT}/obs-audio.html"
echo "(Сетевой LAN-адрес для второго ПК с OBS будет выведен сервером ниже)"
echo "Памятка OBS Browser Source:"
echo "  - Control audio via OBS = ON"
echo "  - Shutdown source when not visible = OFF"
echo ""

if [ "$NO_BROWSER" -eq 0 ] && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
  (
    if node -e '
      const http = require("node:http");
      const port = Number(process.argv[1]);
      let attempts = 0;
      const maxAttempts = 25;
      function check() {
        attempts += 1;
        const req = http.get({ host: "127.0.0.1", port, path: "/api/network", timeout: 500 }, (res) => {
          res.resume();
          if (res.statusCode === 200) {
            process.exit(0);
          } else {
            retry();
          }
        });
        req.on("error", retry);
        req.on("timeout", () => {
          req.destroy();
          retry();
        });
      }
      function retry() {
        if (attempts >= maxAttempts) {
          process.exit(1);
        }
        setTimeout(check, 200);
      }
      check();
    ' "$PORT"; then
      for browser in google-chrome-stable google-chrome chromium chromium-browser brave-browser microsoft-edge xdg-open; do
        if command -v "$browser" >/dev/null 2>&1; then
          "$browser" "http://localhost:${PORT}" >/dev/null 2>&1 &
          break
        fi
      done
    fi
  ) &
fi

exec node server.mjs
