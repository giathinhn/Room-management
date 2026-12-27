#!/usr/bin/env bash
# ==============================================================================
# RoomSync — Quick Start Script
# Usage:
#   ./start.sh          Start backend + frontend in dev mode (default)
#   ./start.sh dev      Same as above
#   ./start.sh setup    Install dependencies, setup .env, migrate & seed DB
#   ./start.sh db       Start only PostgreSQL via Docker Compose
#   ./start.sh docker   Build and run full stack via Docker Compose
#   ./start.sh stop     Stop Docker Compose services
#   ./start.sh help     Show this help message
# ==============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"

# Colors
BOLD="\033[1m"
DIM="\033[2m"
RED="\033[0;31m"
GREEN="\033[0;32m"
YELLOW="\033[0;33m"
BLUE="\033[0;34m"
CYAN="\033[0;36m"
RESET="\033[0m"

log_info()  { echo -e "${BLUE}[RoomSync]${RESET} $*"; }
log_ok()    { echo -e "${GREEN}[OK]${RESET} $*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${RESET} $*"; }
log_error() { echo -e "${RED}[ERROR]${RESET} $*" >&2; }

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    log_error "Khong tim thay '$1'. Vui long cai dat $1 truoc khi chay."
    exit 1
  fi
}

docker_compose_cmd() {
  if docker compose version >/dev/null 2>&1; then
    docker compose "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  else
    log_error "Khong tim thay 'docker compose' hoac 'docker-compose'."
    exit 1
  fi
}

ensure_env() {
  if [ ! -f "$BACKEND_DIR/.env" ]; then
    if [ -f "$BACKEND_DIR/.env.example" ]; then
      cp "$BACKEND_DIR/.env.example" "$BACKEND_DIR/.env"
      log_warn "Da tao backend/.env tu .env.example — hay kiem tra DATABASE_URL va GEMINI_API_KEY."
    else
      log_error "Thieu backend/.env va khong tim thay .env.example."
      exit 1
    fi
  fi
}

ensure_deps() {
  local force="${1:-false}"
  if [ "$force" = "true" ] || [ ! -d "$BACKEND_DIR/node_modules" ]; then
    log_info "Cai dat dependencies cho backend..."
    (cd "$BACKEND_DIR" && npm install)
  fi
  if [ "$force" = "true" ] || [ ! -d "$FRONTEND_DIR/node_modules" ]; then
    log_info "Cai dat dependencies cho frontend..."
    (cd "$FRONTEND_DIR" && npm install)
  fi
}

ensure_prisma_client() {
  if [ ! -d "$BACKEND_DIR/node_modules/.prisma/client" ]; then
    log_info "Dang generate Prisma Client..."
    (cd "$BACKEND_DIR" && npx prisma generate)
  fi
}

cmd_setup() {
  require_cmd node
  require_cmd npm

  log_info "Bat dau thiet lap du an RoomSync..."
  ensure_env
  ensure_deps true

  log_info "Generate Prisma Client & chay migration..."
  (cd "$BACKEND_DIR" && npx prisma generate && npx prisma migrate dev)

  log_info "Dang seed du lieu mau..."
  (cd "$BACKEND_DIR" && npm run db:seed)

  log_ok "Thiet lap hoan tat! Chay './start.sh' de khoi dong."
}

cmd_db() {
  require_cmd docker
  log_info "Khoi dong PostgreSQL (Docker)..."
  (cd "$ROOT_DIR" && docker_compose_cmd up -d db)
  log_ok "PostgreSQL dang chay tai localhost:5432."
}

cmd_docker() {
  require_cmd docker
  log_info "Build & khoi dong toan bo stack bang Docker Compose..."
  (cd "$ROOT_DIR" && docker_compose_cmd up --build)
}

cmd_stop() {
  require_cmd docker
  log_info "Dang dung cac container Docker..."
  (cd "$ROOT_DIR" && docker_compose_cmd down)
  log_ok "Da dung Docker services."
}

cmd_dev() {
  require_cmd node
  require_cmd npm

  ensure_env
  ensure_deps false
  ensure_prisma_client

  BACKEND_PID=""
  FRONTEND_PID=""

  cleanup() {
    echo ""
    log_info "Dang dung Backend & Frontend..."
    for pid in "$BACKEND_PID" "$FRONTEND_PID"; do
      if [ -n "$pid" ]; then
        pkill -P "$pid" 2>/dev/null || true
        kill "$pid" 2>/dev/null || true
      fi
    done
    wait 2>/dev/null || true
    log_ok "Da dung toan bo."
    exit 0
  }
  trap cleanup INT TERM

  echo -e "${BOLD}=========================================${RESET}"
  echo -e "${BOLD}  RoomSync — Local Development Server    ${RESET}"
  echo -e "${BOLD}=========================================${RESET}"
  echo -e "  Frontend : ${CYAN}http://localhost:5173${RESET}"
  echo -e "  Backend  : ${GREEN}http://localhost:5000${RESET}"
  echo -e "  API Docs : ${DIM}http://localhost:5000/api-docs${RESET}"
  echo -e "  Nhan ${BOLD}Ctrl+C${RESET} de dung ca hai server."
  echo ""

  (
    cd "$BACKEND_DIR"
    npm run dev 2>&1 | awk -v p="$(printf "${GREEN}[backend]${RESET}")" '{print p " " $0; fflush()}'
  ) &
  BACKEND_PID=$!

  (
    cd "$FRONTEND_DIR"
    npm run dev 2>&1 | awk -v p="$(printf "${CYAN}[frontend]${RESET}")" '{print p " " $0; fflush()}'
  ) &
  FRONTEND_PID=$!

  wait
}

cmd_help() {
  cat <<EOF
RoomSync — Quick Start Script

Cach dung:
  ./start.sh [command]

Commands:
  dev       Khoi dong Backend (:5000) + Frontend (:5173) cung luc (mac dinh)
  setup     Cai dependencies, tao .env, chay Prisma migrate va seed DB
  db        Chi khoi dong PostgreSQL qua Docker Compose
  docker    Build va chay toan bo he thong bang Docker Compose
  stop      Dung cac container Docker Compose
  help      Hien thi huong dan nay
EOF
}

COMMAND="${1:-dev}"

case "$COMMAND" in
  dev)    cmd_dev ;;
  setup)  cmd_setup ;;
  db)     cmd_db ;;
  docker) cmd_docker ;;
  stop)   cmd_stop ;;
  help|-h|--help) cmd_help ;;
  *)
    log_error "Lenh khong hop le: '$COMMAND'"
    cmd_help
    exit 1
    ;;
esac
