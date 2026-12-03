#!/usr/bin/env bash
set -uo pipefail

# ============================================================================
# Aperture Scraper + Daemon Instant Launcher
# Starts FastAPI Scraper API (port 8000) + daemon.py with automatic setup.
# ============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRAPER_DIR="$ROOT_DIR/scraper"
VENV_DIR="$SCRAPER_DIR/venv"
LOG_DIR="$SCRAPER_DIR/logs"
API_PID_FILE="$SCRAPER_DIR/.api.pid"
DAEMON_LAUNCH_PID_FILE="$SCRAPER_DIR/.daemon.pid"
DAEMON_PID_FILE="$SCRAPER_DIR/daemon.pid"
SCRAPER_PORT="${SCRAPER_PORT:-8000}"

GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BOLD='\033[1m'
NC='\033[0m'

log_info()  { echo -e "${BLUE}[scraper]${NC} $*"; }
log_ok()    { echo -e "${GREEN}[scraper]${NC} $*"; }
log_warn()  { echo -e "${YELLOW}[scraper]${NC} $*"; }
log_err()   { echo -e "${RED}[scraper]${NC} $*" >&2; }

usage() {
  printf '%b' "${BOLD}Aperture Scraper + Daemon Launcher${NC}

Usage:
  ./run-scraper.sh              Run Scraper API + Daemon in foreground (Ctrl+C stops both)
  ./run-scraper.sh --bg | up    Run Scraper API + Daemon in background (logs in scraper/logs/)
  ./run-scraper.sh status       Show API /health, Daemon PID, and Redis connectivity
  ./run-scraper.sh logs         Tail background logs (api.log & daemon.log)
  ./run-scraper.sh stop         Stop running Scraper API & Daemon
  ./run-scraper.sh --help       Show this help

Environment overrides:
  SCRAPER_PORT=8000             Override FastAPI port (default: 8000)
"
}

is_pid_running() {
  local pid="${1:-}"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

read_pid_file() {
  local file="$1"
  if [ -f "$file" ]; then
    tr -d '[:space:]' < "$file"
  fi
}

check_health() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 "http://127.0.0.1:${SCRAPER_PORT}/health" 2>/dev/null
  else
    python3 -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:${SCRAPER_PORT}/health', timeout=2).read().decode())" 2>/dev/null
  fi
}

stop_services() {
  local quiet="${1:-false}"
  local api_pid daemon_pid daemon_launch_pid
  api_pid="$(read_pid_file "$API_PID_FILE")"
  daemon_pid="$(read_pid_file "$DAEMON_PID_FILE")"
  daemon_launch_pid="$(read_pid_file "$DAEMON_LAUNCH_PID_FILE")"

  if [ "$quiet" != "true" ]; then
    log_info "Stopping Scraper API and Daemon..."
  fi

  is_pid_running "$daemon_pid" && kill "$daemon_pid" 2>/dev/null || true
  is_pid_running "$daemon_launch_pid" && kill "$daemon_launch_pid" 2>/dev/null || true
  is_pid_running "$api_pid" && kill "$api_pid" 2>/dev/null || true
  pkill -f "uvicorn main:app" 2>/dev/null || true
  pkill -f "uvicorn app.main:app" 2>/dev/null || true
  pkill -f "daemon.py" 2>/dev/null || true

  # Wait up to 5s for graceful shutdown so stale finally blocks cannot unlink new PID files
  local i=0
  while [ "$i" -lt 25 ]; do
    if ! is_pid_running "$daemon_pid" \
       && ! is_pid_running "$daemon_launch_pid" \
       && ! is_pid_running "$api_pid" \
       && ! pgrep -f "daemon.py" >/dev/null 2>&1 \
       && ! pgrep -f "uvicorn main:app" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
    i=$((i + 1))
  done

  # Force kill stragglers if still exiting after 5s
  is_pid_running "$daemon_pid" && kill -9 "$daemon_pid" 2>/dev/null || true
  is_pid_running "$daemon_launch_pid" && kill -9 "$daemon_launch_pid" 2>/dev/null || true
  is_pid_running "$api_pid" && kill -9 "$api_pid" 2>/dev/null || true
  pkill -9 -f "daemon.py" 2>/dev/null || true
  pkill -9 -f "uvicorn main:app" 2>/dev/null || true
  pkill -9 -f "uvicorn app.main:app" 2>/dev/null || true

  rm -f "$API_PID_FILE" "$DAEMON_LAUNCH_PID_FILE" "$DAEMON_PID_FILE"

  if [ "$quiet" != "true" ]; then
    log_ok "Stopped Scraper API and Daemon."
  fi
}

show_status() {
  local api_pid daemon_pid daemon_launch_pid health_json
  api_pid="$(read_pid_file "$API_PID_FILE")"
  daemon_pid="$(read_pid_file "$DAEMON_PID_FILE")"
  daemon_launch_pid="$(read_pid_file "$DAEMON_LAUNCH_PID_FILE")"
  health_json="$(check_health || true)"

  echo -e "${BOLD}Aperture Scraper Status${NC}"
  if [ -n "$health_json" ]; then
    echo -e "  API    : ${GREEN}running${NC} on http://127.0.0.1:${SCRAPER_PORT} ($health_json)"
  elif is_pid_running "$api_pid"; then
    echo -e "  API    : ${YELLOW}starting${NC} (PID $api_pid)"
  else
    echo -e "  API    : ${RED}stopped${NC}"
  fi

  if is_pid_running "$daemon_pid"; then
    echo -e "  Daemon : ${GREEN}running${NC} (PID $daemon_pid)"
  elif is_pid_running "$daemon_launch_pid"; then
    echo -e "  Daemon : ${GREEN}running${NC} (PID $daemon_launch_pid)"
  elif pgrep -f "daemon.py" >/dev/null 2>&1; then
    echo -e "  Daemon : ${GREEN}running${NC} (PID $(pgrep -f 'daemon.py' | head -n1))"
  else
    echo -e "  Daemon : ${RED}stopped${NC}"
  fi

  if lsof -i :6379 >/dev/null 2>&1; then
    echo -e "  Local Redis : ${GREEN}listening on :6379${NC}"
  else
    echo -e "  Local Redis : ${YELLOW}not detected on :6379 (ok if using Upstash only)${NC}"
  fi
}

find_python() {
  local candidate ver major minor
  for candidate in python3.12 python3.11 python3.10 python3; do
    if command -v "$candidate" >/dev/null 2>&1; then
      ver="$("$candidate" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null || true)"
      major="${ver%%.*}"
      minor="${ver##*.}"
      if [ -n "$major" ] && [ -n "$minor" ] && { [ "$major" -gt 3 ] || { [ "$major" -eq 3 ] && [ "$minor" -ge 10 ]; }; }; then
        command -v "$candidate"
        return 0
      fi
    fi
  done
  return 1
}

repair_venv_shebangs() {
  local venv_py="$VENV_DIR/bin/python3"
  local first_line=""
  if [ -f "$VENV_DIR/bin/uvicorn" ]; then
    first_line="$(head -n 1 "$VENV_DIR/bin/uvicorn" 2>/dev/null | sed 's|^#!||')"
  fi
  if [ -n "$first_line" ] && [ ! -x "$first_line" ]; then
    log_warn "Fixing moved virtualenv shebangs..."
    local file
    while IFS= read -r file; do
      if [ "$(uname -s)" = "Darwin" ]; then
        sed -i '' "s|$first_line|$venv_py|g" "$file" 2>/dev/null || true
      else
        sed -i "s|$first_line|$venv_py|g" "$file" 2>/dev/null || true
      fi
    done < <(grep -rl "$first_line" "$VENV_DIR/bin/" 2>/dev/null || true)
    log_ok "Virtualenv shebangs repaired."
  fi
}

ensure_environment() {
  local sys_py
  sys_py="$(find_python || true)"
  if [ -z "$sys_py" ] && [ ! -x "$VENV_DIR/bin/python3" ]; then
    log_err "Python 3.10+ is required (see scraper/requirements.txt). Install Python 3.11+ and retry."
    exit 1
  fi

  if [ ! -x "$VENV_DIR/bin/python3" ]; then
    log_info "First-time setup: creating Python venv at scraper/venv using $sys_py..."
    "$sys_py" -m venv "$VENV_DIR" || { log_err "Failed to create venv."; exit 1; }
    log_info "Installing scraper dependencies from scraper/requirements.txt..."
    "$VENV_DIR/bin/pip" install --upgrade pip >/dev/null 2>&1 || true
    "$VENV_DIR/bin/pip" install -r "$SCRAPER_DIR/requirements.txt" || {
      log_err "pip install failed. Check network / Python headers and retry."
      exit 1
    }
    log_ok "Python environment ready."
  else
    repair_venv_shebangs
    if ! "$VENV_DIR/bin/python3" -c "import fastapi, uvicorn, redis, requests, dotenv, twikit, telethon, langdetect" 2>/dev/null; then
      log_info "Installing missing Python packages from scraper/requirements.txt..."
      "$VENV_DIR/bin/pip" install -r "$SCRAPER_DIR/requirements.txt" || {
        log_err "pip install failed."
        exit 1
      }
    fi
  fi

  if [ ! -f "$SCRAPER_DIR/.env" ]; then
    if [ -f "$SCRAPER_DIR/.env.example" ]; then
      cp "$SCRAPER_DIR/.env.example" "$SCRAPER_DIR/.env"
      log_warn "Created scraper/.env from scraper/.env.example."
      log_warn "Fill in your tokens/URLs (UPSTASH_REDIS_URL, X_AUTH_TOKEN, X_CT0, etc.) in scraper/.env and re-run ./run-scraper.sh."
      exit 1
    else
      log_err "Missing scraper/.env. Create it before running the scraper."
      exit 1
    fi
  fi

  # Check critical Redis URL cleanly without printing secret values
  local upstash_val
  upstash_val="$(grep -E '^UPSTASH_REDIS_URL=' "$SCRAPER_DIR/.env" | head -n1 | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d '[:space:]')"
  if [ -z "$upstash_val" ] || [[ "$upstash_val" == *"<your-"* ]]; then
    log_err "UPSTASH_REDIS_URL is missing or placeholder in scraper/.env."
    log_err "Set UPSTASH_REDIS_URL (and X/Reddit/Telegram credentials) in scraper/.env, then retry."
    exit 1
  fi
}

wait_for_api() {
  local max_tries=50
  local i=0
  while [ "$i" -lt "$max_tries" ]; do
    if check_health >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
    i=$((i + 1))
  done
  return 1
}

run_pipeline() {
  local mode="${1:-fg}"
  ensure_environment
  mkdir -p "$LOG_DIR"
  stop_services true

  export SCRAPER_API_URL="${SCRAPER_API_URL:-http://127.0.0.1:${SCRAPER_PORT}}"

  if [ "$mode" = "bg" ]; then
    log_info "Starting Scraper API on port ${SCRAPER_PORT} (background)..."
    (
      cd "$SCRAPER_DIR"
      nohup ./venv/bin/python3 -m uvicorn main:app --host 0.0.0.0 --port "$SCRAPER_PORT" > "$LOG_DIR/api.log" 2>&1 < /dev/null &
      echo $! > "$API_PID_FILE"
    )
    if ! wait_for_api; then
      log_err "Scraper API failed to become healthy within 25s. Last log lines:"
      tail -n 20 "$LOG_DIR/api.log" >&2 || true
      exit 1
    fi
    log_ok "Scraper API healthy on http://127.0.0.1:${SCRAPER_PORT}"

    log_info "Starting Scraper Daemon (background)..."
    local daemon_bg_pid=""
    (
      cd "$SCRAPER_DIR"
      nohup ./venv/bin/python3 daemon.py > "$LOG_DIR/daemon.log" 2>&1 < /dev/null &
      echo $! > "$DAEMON_LAUNCH_PID_FILE"
    )
    sleep 1
    daemon_bg_pid="$(read_pid_file "$DAEMON_LAUNCH_PID_FILE")"
    if ! is_pid_running "$daemon_bg_pid"; then
      sleep 1
      daemon_bg_pid="$(read_pid_file "$DAEMON_LAUNCH_PID_FILE")"
    fi
    if ! is_pid_running "$daemon_bg_pid"; then
      log_err "Scraper Daemon exited unexpectedly. Last log lines:"
      tail -n 20 "$LOG_DIR/daemon.log" >&2 || true
      exit 1
    fi
    log_ok "Scraper Daemon running (PID $daemon_bg_pid)"
    echo ""
    echo -e "${GREEN}Scraper + Daemon are running in the background.${NC}"
    echo -e "  Logs   : ${BOLD}./run-scraper.sh logs${NC} (scraper/logs/api.log & daemon.log)"
    echo -e "  Status : ${BOLD}./run-scraper.sh status${NC}"
    echo -e "  Stop   : ${BOLD}./run-scraper.sh stop${NC}"
    return 0
  fi

  # Foreground mode with clean Ctrl+C teardown
  local api_pid="" daemon_pid=""
  cleanup_fg() {
    echo ""
    log_warn "Stopping Scraper API & Daemon..."
    is_pid_running "$daemon_pid" && kill "$daemon_pid" 2>/dev/null || true
    is_pid_running "$api_pid" && kill "$api_pid" 2>/dev/null || true
    wait "$daemon_pid" "$api_pid" 2>/dev/null || true
    rm -f "$API_PID_FILE" "$DAEMON_PID_FILE"
    log_ok "Stopped cleanly."
    exit 0
  }
  trap cleanup_fg INT TERM

  log_info "Starting Scraper API on http://127.0.0.1:${SCRAPER_PORT}..."
  (cd "$SCRAPER_DIR" && exec ./venv/bin/python3 -m uvicorn main:app --host 0.0.0.0 --port "$SCRAPER_PORT") &
  api_pid=$!
  echo "$api_pid" > "$API_PID_FILE"

  if ! wait_for_api; then
    log_err "Scraper API did not respond on /health within 25s."
    cleanup_fg
  fi
  log_ok "Scraper API healthy. Starting Daemon..."

  (cd "$SCRAPER_DIR" && exec ./venv/bin/python3 daemon.py) &
  daemon_pid=$!

  echo -e "\n${GREEN}✨ Scraper API + Daemon running! Press Ctrl+C to stop both.${NC}\n"
  wait "$api_pid" "$daemon_pid"
}

CMD="${1:-fg}"
case "$CMD" in
  -h|--help|help)
    usage
    ;;
  --bg|bg|up)
    run_pipeline bg
    ;;
  fg|start|"")
    run_pipeline fg
    ;;
  stop)
    stop_services false
    ;;
  status)
    show_status
    ;;
  logs)
    mkdir -p "$LOG_DIR"
    touch "$LOG_DIR/api.log" "$LOG_DIR/daemon.log"
    tail -n 40 -f "$LOG_DIR/api.log" "$LOG_DIR/daemon.log"
    ;;
  *)
    log_err "Unknown option: $CMD"
    usage
    exit 1
    ;;
esac
