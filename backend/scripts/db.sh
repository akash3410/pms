#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Start / stop the project's private PostgreSQL cluster (backend/pgdata).
#
# This cluster is user-space: it is NOT registered as a system service, so it
# does not come back after a reboot, logout or `pg_ctl stop`. When it is down,
# `manage.py runserver` fails with:
#   connection to server at "127.0.0.1", port 55432 failed: Connection refused
#
# Usage:
#   ./scripts/db.sh start | stop | restart | status | logs
# ---------------------------------------------------------------------------
set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGDATA_DIR="${PGDATA:-$BACKEND_DIR/pgdata}"
ENV_FILE="$BACKEND_DIR/.env"
LOGFILE="$PGDATA_DIR/logfile"

PORT="$(sed -n 's/^POSTGRES_PORT=//p' "$ENV_FILE" 2>/dev/null | tr -d '[:space:]')"
PORT="${PORT:-55432}"

find_pgbin() {
    local bin
    bin="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)"
    if [[ -n "$bin" && -x "$bin/pg_ctl" ]]; then
        printf '%s\n' "$bin"
        return
    fi
    if command -v pg_ctl >/dev/null 2>&1; then
        dirname "$(command -v pg_ctl)"
        return
    fi
    echo "ERROR: pg_ctl not found. Install the PostgreSQL server package or put it on PATH." >&2
    exit 1
}

PGBIN="$(find_pgbin)"
PG_CTL="$PGBIN/pg_ctl"
PG_ISREADY="$PGBIN/pg_isready"

is_running() { "$PG_CTL" -D "$PGDATA_DIR" status >/dev/null 2>&1; }

# Once db-service.sh has installed the systemd user unit, that unit owns the
# cluster; driving it with pg_ctl directly would fight systemd. Delegate.
UNIT_NAME="pms-postgres.service"
UNIT_PATH="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT_NAME"
managed_by_systemd() { [[ -f "$UNIT_PATH" ]]; }

start() {
    if managed_by_systemd; then
        systemctl --user start "$UNIT_NAME"
        "$PG_ISREADY" -h 127.0.0.1 -p "$PORT"
        return
    fi
    if is_running; then
        echo "PostgreSQL already running (port $PORT, data: $PGDATA_DIR)"
        return
    fi
    if [[ -f "$PGDATA_DIR/postmaster.pid" ]]; then
        echo "ERROR: $PGDATA_DIR/postmaster.pid exists but no server is running." >&2
        echo "       Check 'pgrep -a postgres' first; delete the file only if nothing uses this cluster." >&2
        exit 1
    fi
    mkdir -p "$PGDATA_DIR/socket"
    "$PG_CTL" -D "$PGDATA_DIR" -l "$LOGFILE" -o "-p $PORT" -w start
    "$PG_ISREADY" -h 127.0.0.1 -p "$PORT"
}

stop() {
    if managed_by_systemd; then
        systemctl --user stop "$UNIT_NAME"
        echo "PostgreSQL stopped (systemd will not restart it until started again)."
        return
    fi
    if ! is_running; then
        echo "PostgreSQL is not running."
        return
    fi
    "$PG_CTL" -D "$PGDATA_DIR" -m fast -w stop
}

status() {
    if managed_by_systemd; then
        systemctl --user --no-pager status "$UNIT_NAME" || true
        "$PG_ISREADY" -h 127.0.0.1 -p "$PORT"
        return
    fi
    if is_running; then
        echo "PostgreSQL running (port $PORT, data: $PGDATA_DIR)"
        "$PG_ISREADY" -h 127.0.0.1 -p "$PORT"
    else
        echo "PostgreSQL is NOT running — start it with: $0 start"
        "$PG_ISREADY" -h 127.0.0.1 -p "$PORT" || true
        exit 1
    fi
}

case "${1:-status}" in
    start) start ;;
    stop) stop ;;
    restart) stop; start ;;
    status) status ;;
    logs) tail -n "${2:-60}" "$LOGFILE" ;;
    *)
        echo "Usage: $0 {start|stop|restart|status|logs [lines]}" >&2
        exit 2
        ;;
esac
