#!/usr/bin/env bash
set -uo pipefail

# ============================================================================
# Aperture Node Pipeline + Webapp Launcher
# Starts Local Redis (:6379), producer.js, worker.js, and aperture-frontend.
# ============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INGEST_DIR="$ROOT_DIR/dataIngestion"
WEB_DIR="$ROOT_DIR/aperture-frontend"
LOG_DIR="$INGEST_DIR/logs"

PRODUCER_PID_FILE="$INGEST_DIR/.producer.pid"
WORKER_PID_FILE="$INGEST_DIR/.worker.pid"
WEB_PID_FILE="$INGEST_DIR/.web.pid"
CHAIN_PID_FILE="$INGEST_DIR/.blockchain-api.pid"

WEB_PORT="${WEB_PORT:-3000}"
CHAIN_PORT="${INTEGRITY_API_PORT:-5050}"

GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BOLD='\033[1m'
NC='\033[0m'

log_info() { echo -e "${BLUE}[node]${NC} $*"; }
log_ok()   { echo -e "${GREEN}[node]${NC} $*"; }
log_warn() { echo -e "${YELLOW}[node]${NC} $*"; }
log_err()  { echo -e "${RED}[node]${NC} $*" >&2; }

usage() {
  printf '%b' "${BOLD}Aperture Node Pipeline + Webapp Launcher${NC}

Usage:
  ./run-node.sh                       Run Redis + producer.js + worker.js + aperture-frontend (Ctrl+C stops all)
  ./run-node.sh --bg | up             Run all Node services in background (logs in dataIngestion/logs/)
  ./run-node.sh backend               Run only Redis + producer.js + worker.js (skip Next.js web)
  ./run-node.sh --bg --no-web         Run only Redis + producer.js + worker.js in background
  ./run-node.sh --with-blockchain     Also start dataIngestion/blockchain/api.js on port 5050 (combinable)
  ./run-node.sh status                Show Redis, producer, worker, and frontend status
  ./run-node.sh logs                  Tail background logs (producer.log, worker.log, web.log)
  ./run-node.sh stop                  Stop producer, worker, frontend, and blockchain API cleanly
  ./run-node.sh --help                Show this help

Environment overrides:
  WEB_PORT=3000                       Override Next.js frontend port (default: 3000)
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

check_web_health() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 "http://127.0.0.1:${WEB_PORT}/api/trends?limit=1" >/dev/null 2>&1 \
      || curl -fsS --max-time 2 "http://127.0.0.1:${WEB_PORT}/" >/dev/null 2>&1
  else
    node -e "fetch('http://127.0.0.1:${WEB_PORT}/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" 2>/dev/null
  fi
}

check_port_listening() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    lsof -i ":${port}" >/dev/null 2>&1
  else
    node -e "const s=require('net').connect(${port},'127.0.0.1');s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1));" 2>/dev/null
  fi
}

stop_services() {
  local quiet="${1:-false}"
  local p_pid w_pid web_pid c_pid
  p_pid="$(read_pid_file "$PRODUCER_PID_FILE")"
  w_pid="$(read_pid_file "$WORKER_PID_FILE")"
  web_pid="$(read_pid_file "$WEB_PID_FILE")"
  c_pid="$(read_pid_file "$CHAIN_PID_FILE")"

  if [ "$quiet" != "true" ]; then
    log_info "Stopping Node pipeline & frontend services..."
  fi

  is_pid_running "$p_pid" && kill "$p_pid" 2>/dev/null || true
  is_pid_running "$w_pid" && kill "$w_pid" 2>/dev/null || true
  is_pid_running "$web_pid" && kill "$web_pid" 2>/dev/null || true
  is_pid_running "$c_pid" && kill "$c_pid" 2>/dev/null || true

  pkill -f "node producer\.js" 2>/dev/null || true
  pkill -f "node worker\.js" 2>/dev/null || true
  pkill -f "blockchain/api\.js" 2>/dev/null || true
  pkill -f "next dev" 2>/dev/null || true
  pkill -f "next-server" 2>/dev/null || true

  if command -v lsof >/dev/null 2>&1; then
    local port_pids
    port_pids="$(lsof -tiTCP:"${WEB_PORT}" -sTCP:LISTEN 2>/dev/null || true)"
    if [ -n "$port_pids" ]; then
      kill $port_pids 2>/dev/null || true
    fi
  fi

  local i=0
  while [ "$i" -lt 25 ]; do
    if ! is_pid_running "$p_pid" \
       && ! is_pid_running "$w_pid" \
       && ! is_pid_running "$web_pid" \
       && ! is_pid_running "$c_pid" \
       && ! pgrep -f "node producer\.js" >/dev/null 2>&1 \
       && ! pgrep -f "node worker\.js" >/dev/null 2>&1 \
       && ! pgrep -f "next dev" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
    i=$((i + 1))
  done

  is_pid_running "$p_pid" && kill -9 "$p_pid" 2>/dev/null || true
  is_pid_running "$w_pid" && kill -9 "$w_pid" 2>/dev/null || true
  is_pid_running "$web_pid" && kill -9 "$web_pid" 2>/dev/null || true
  is_pid_running "$c_pid" && kill -9 "$c_pid" 2>/dev/null || true
  pkill -9 -f "node producer\.js" 2>/dev/null || true
  pkill -9 -f "node worker\.js" 2>/dev/null || true
  pkill -9 -f "blockchain/api\.js" 2>/dev/null || true
  pkill -9 -f "next dev" 2>/dev/null || true
  pkill -9 -f "next-server" 2>/dev/null || true

  rm -f "$PRODUCER_PID_FILE" "$WORKER_PID_FILE" "$WEB_PID_FILE" "$CHAIN_PID_FILE"
  rm -f "$WEB_DIR/.next/dev/lock" 2>/dev/null || true

  if [ "$quiet" != "true" ]; then
    log_ok "Stopped Node services."
  fi
}

show_status() {
  local p_pid w_pid web_pid c_pid
  p_pid="$(read_pid_file "$PRODUCER_PID_FILE")"
  w_pid="$(read_pid_file "$WORKER_PID_FILE")"
  web_pid="$(read_pid_file "$WEB_PID_FILE")"
  c_pid="$(read_pid_file "$CHAIN_PID_FILE")"

  echo -e "${BOLD}Aperture Node Pipeline & Webapp Status${NC}"

  if check_port_listening 6379; then
    echo -e "  Local Redis : ${GREEN}listening on :6379${NC}"
  else
    echo -e "  Local Redis : ${RED}stopped (required on :6379)${NC}"
  fi

  if is_pid_running "$p_pid"; then
    echo -e "  Producer    : ${GREEN}running${NC} (PID $p_pid)"
  elif pgrep -f "node producer\.js" >/dev/null 2>&1; then
    echo -e "  Producer    : ${GREEN}running${NC} (PID $(pgrep -f 'node producer\.js' | head -n1))"
  else
    echo -e "  Producer    : ${RED}stopped${NC}"
  fi

  if is_pid_running "$w_pid"; then
    echo -e "  Worker      : ${GREEN}running${NC} (PID $w_pid)"
  elif pgrep -f "node worker\.js" >/dev/null 2>&1; then
    echo -e "  Worker      : ${GREEN}running${NC} (PID $(pgrep -f 'node worker\.js' | head -n1))"
  else
    echo -e "  Worker      : ${RED}stopped${NC}"
  fi

  if check_web_health; then
    echo -e "  Frontend    : ${GREEN}running${NC} on http://localhost:${WEB_PORT}"
  elif is_pid_running "$web_pid" || check_port_listening "$WEB_PORT"; then
    echo -e "  Frontend    : ${YELLOW}starting / listening on :${WEB_PORT}${NC}"
  else
    echo -e "  Frontend    : ${RED}stopped${NC}"
  fi

  if is_pid_running "$c_pid" || pgrep -f "blockchain/api\.js" >/dev/null 2>&1; then
    echo -e "  Integrity   : ${GREEN}running${NC} on :${CHAIN_PORT}"
  fi
}

ensure_redis() {
  if check_port_listening 6379; then
    log_ok "Local Redis listening on :6379."
    return 0
  fi

  log_info "Starting Local Redis on :6379..."
  if command -v redis-server >/dev/null 2>&1; then
    redis-server --daemonize yes --appendonly yes --dir "$INGEST_DIR" >/dev/null 2>&1 || true
    sleep 1
  elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    docker compose -f "$INGEST_DIR/docker-compose.yml" up -d >/dev/null 2>&1 || true
    sleep 2
  fi

  if check_port_listening 6379; then
    log_ok "Started Local Redis on :6379."
  else
    log_err "Local Redis is NOT running on :6379 (required for BullMQ queues)."
    log_err "Install/start redis-server (e.g. 'brew services start redis') or start Docker Desktop and retry."
    exit 1
  fi
}

ensure_node_env() {
  local with_web="$1"
  if ! command -v node >/dev/null 2>&1; then
    log_err "Node.js 18+ is required. Install Node.js and retry."
    exit 1
  fi

  local pkg_mgr="npm"
  if command -v pnpm >/dev/null 2>&1; then
    pkg_mgr="pnpm"
  fi

  if [ ! -d "$INGEST_DIR/node_modules" ]; then
    log_info "First-time setup: installing dataIngestion dependencies ($pkg_mgr install)..."
    (cd "$INGEST_DIR" && "$pkg_mgr" install) || {
      log_err "Dependency install failed in dataIngestion/."
      exit 1
    }
  fi

  if [ "$with_web" = "true" ] && [ -d "$WEB_DIR" ] && [ ! -d "$WEB_DIR/node_modules" ]; then
    log_info "First-time setup: installing aperture-frontend dependencies ($pkg_mgr install)..."
    (cd "$WEB_DIR" && "$pkg_mgr" install) || {
      log_err "Dependency install failed in aperture-frontend/."
      exit 1
    }
  fi

  if [ ! -f "$INGEST_DIR/.env" ]; then
    if [ -f "$INGEST_DIR/.env.example" ]; then
      cp "$INGEST_DIR/.env.example" "$INGEST_DIR/.env"
      log_warn "Created dataIngestion/.env from dataIngestion/.env.example."
      log_warn "Fill in DATABASE_URL, UPSTASH_REDIS_URL, and API keys in dataIngestion/.env, then retry."
      exit 1
    else
      log_err "Missing dataIngestion/.env."
      exit 1
    fi
  fi

  local missing_vars=()
  for req_key in DATABASE_URL UPSTASH_REDIS_URL LOCAL_REDIS_URL; do
    local val
    val="$(grep -E "^${req_key}=" "$INGEST_DIR/.env" | head -n1 | cut -d'=' -f2- | tr -d '"' | tr -d "'" | tr -d '[:space:]')"
    if [ -z "$val" ] || [[ "$val" == *"<your-"* ]]; then
      missing_vars+=("$req_key")
    fi
  done
  if [ "${#missing_vars[@]}" -gt 0 ]; then
    log_err "Missing/placeholder env vars in dataIngestion/.env: ${missing_vars[*]}"
    exit 1
  fi

  if [ "$with_web" = "true" ] && [ -d "$WEB_DIR" ] && [ ! -f "$WEB_DIR/.env.local" ] && [ ! -f "$WEB_DIR/.env" ]; then
    local db_line
    db_line="$(grep -E '^DATABASE_URL=' "$INGEST_DIR/.env" | head -n1 || true)"
    if [ -n "$db_line" ]; then
      printf '%s\n' "$db_line" > "$WEB_DIR/.env.local"
      log_ok "Synced DATABASE_URL to aperture-frontend/.env.local from dataIngestion/.env."
    elif [ -f "$WEB_DIR/.env.example" ]; then
      cp "$WEB_DIR/.env.example" "$WEB_DIR/.env.local"
      log_warn "Created aperture-frontend/.env.local from .env.example — fill in DATABASE_URL."
      exit 1
    fi
  fi
}

wait_for_web() {
  local tries=0
  while [ "$tries" -lt 60 ]; do
    if check_web_health; then
      return 0
    fi
    sleep 0.5
    tries=$((tries + 1))
  done
  return 1
}

run_pipeline() {
  local mode="$1"
  local with_web="$2"
  local with_blockchain="$3"

  ensure_node_env "$with_web"
  ensure_redis
  mkdir -p "$LOG_DIR"
  stop_services true

  local pkg_mgr="npm"
  if command -v pnpm >/dev/null 2>&1; then
    pkg_mgr="pnpm"
  fi

  if [ "$mode" = "bg" ]; then
    log_info "Starting dataIngestion/producer.js (background)..."
    (
      cd "$INGEST_DIR"
      nohup node producer.js > "$LOG_DIR/producer.log" 2>&1 < /dev/null &
      echo $! > "$PRODUCER_PID_FILE"
    )

    log_info "Starting dataIngestion/worker.js (background)..."
    (
      cd "$INGEST_DIR"
      nohup node worker.js > "$LOG_DIR/worker.log" 2>&1 < /dev/null &
      echo $! > "$WORKER_PID_FILE"
    )

    if [ "$with_blockchain" = "true" ]; then
      log_info "Starting dataIngestion/blockchain/api.js on :${CHAIN_PORT} (background)..."
      (
        cd "$INGEST_DIR"
        nohup node blockchain/api.js > "$LOG_DIR/blockchain-api.log" 2>&1 < /dev/null &
        echo $! > "$CHAIN_PID_FILE"
      )
    fi

    sleep 2
    local p_pid w_pid
    p_pid="$(read_pid_file "$PRODUCER_PID_FILE")"
    w_pid="$(read_pid_file "$WORKER_PID_FILE")"
    if ! is_pid_running "$p_pid"; then
      log_err "producer.js exited unexpectedly. Last log lines:"
      tail -n 20 "$LOG_DIR/producer.log" >&2 || true
      exit 1
    fi
    if ! is_pid_running "$w_pid"; then
      log_err "worker.js exited unexpectedly. Last log lines:"
      tail -n 20 "$LOG_DIR/worker.log" >&2 || true
      exit 1
    fi
    log_ok "Producer running (PID $p_pid) & Worker running (PID $w_pid)."

    if [ "$with_web" = "true" ] && [ -d "$WEB_DIR" ]; then
      log_info "Starting aperture-frontend on http://localhost:${WEB_PORT} (background)..."
      (
        cd "$WEB_DIR"
        nohup "$pkg_mgr" dev -p "$WEB_PORT" > "$LOG_DIR/web.log" 2>&1 < /dev/null &
        echo $! > "$WEB_PID_FILE"
      )
      if wait_for_web; then
        log_ok "Frontend ready at http://localhost:${WEB_PORT}"
      else
        log_warn "Frontend process started (PID $(read_pid_file "$WEB_PID_FILE")); still compiling initial bundle (check ./run-node.sh logs)."
      fi
    fi

    echo ""
    echo -e "${GREEN}Node pipeline is running in the background.${NC}"
    echo -e "  Logs   : ${BOLD}./run-node.sh logs${NC}"
    echo -e "  Status : ${BOLD}./run-node.sh status${NC}"
    echo -e "  Stop   : ${BOLD}./run-node.sh stop${NC}"
    return 0
  fi

  # Foreground mode with clean Ctrl+C teardown
  local p_pid="" w_pid="" web_pid="" c_pid=""
  cleanup_fg() {
    echo ""
    log_warn "Stopping Node services..."
    for pid in "$p_pid" "$w_pid" "$web_pid" "$c_pid"; do
      is_pid_running "$pid" && kill "$pid" 2>/dev/null || true
    done
    wait 2>/dev/null || true
    rm -f "$PRODUCER_PID_FILE" "$WORKER_PID_FILE" "$WEB_PID_FILE" "$CHAIN_PID_FILE"
    log_ok "Stopped cleanly."
    exit 0
  }
  trap cleanup_fg INT TERM

  log_info "Starting dataIngestion/producer.js..."
  (cd "$INGEST_DIR" && exec node producer.js) &
  p_pid=$!
  echo "$p_pid" > "$PRODUCER_PID_FILE"

  log_info "Starting dataIngestion/worker.js..."
  (cd "$INGEST_DIR" && exec node worker.js) &
  w_pid=$!
  echo "$w_pid" > "$WORKER_PID_FILE"

  if [ "$with_blockchain" = "true" ]; then
    log_info "Starting dataIngestion/blockchain/api.js on :${CHAIN_PORT}..."
    (cd "$INGEST_DIR" && exec node blockchain/api.js) &
    c_pid=$!
    echo "$c_pid" > "$CHAIN_PID_FILE"
  fi

  if [ "$with_web" = "true" ] && [ -d "$WEB_DIR" ]; then
    log_info "Starting aperture-frontend on http://localhost:${WEB_PORT}..."
    (cd "$WEB_DIR" && exec "$pkg_mgr" dev -p "$WEB_PORT") &
    web_pid=$!
    echo "$web_pid" > "$WEB_PID_FILE"
  fi

  echo -e "\n${GREEN}✨ Node services running! Press Ctrl+C to stop everything.${NC}\n"
  wait
}

MODE="fg"
WITH_WEB="true"
WITH_BLOCKCHAIN="false"
ACTION=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help|help)
      usage
      exit 0
      ;;
    stop|status|logs)
      ACTION="$1"
      ;;
    --bg|bg|up)
      MODE="bg"
      ;;
    fg|start)
      MODE="fg"
      ;;
    --no-web|backend|ingestion)
      WITH_WEB="false"
      ;;
    --with-blockchain|blockchain)
      WITH_BLOCKCHAIN="true"
      ;;
    *)
      log_err "Unknown option: $1"
      usage
      exit 1
      ;;
  esac
  shift
done

case "$ACTION" in
  stop)
    stop_services false
    ;;
  status)
    show_status
    ;;
  logs)
    mkdir -p "$LOG_DIR"
    touch "$LOG_DIR/producer.log" "$LOG_DIR/worker.log" "$LOG_DIR/web.log"
    tail -n 40 -f "$LOG_DIR/producer.log" "$LOG_DIR/worker.log" "$LOG_DIR/web.log"
    ;;
  *)
    run_pipeline "$MODE" "$WITH_WEB" "$WITH_BLOCKCHAIN"
    ;;
esac
