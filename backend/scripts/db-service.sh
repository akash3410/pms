#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Keep the project's private PostgreSQL cluster (backend/pgdata) running
# permanently by registering it as a systemd *user* service.
#
# Why: the cluster is not a system service, so after a reboot or logout it
# stays down and Django fails with:
#   connection to server at "127.0.0.1", port 55432 failed: Connection refused
# The unit starts the cluster at boot (via user lingering), restarts it if the
# postmaster dies, and stops it cleanly on `systemctl --user stop`.
#
# Usage:
#   ./scripts/db-service.sh install | uninstall | status
# ---------------------------------------------------------------------------
set -euo pipefail

BACKEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGDATA_DIR="${PGDATA:-$BACKEND_DIR/pgdata}"
ENV_FILE="$BACKEND_DIR/.env"
LOGFILE="$PGDATA_DIR/logfile"
UNIT_NAME="pms-postgres.service"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_PATH="$UNIT_DIR/$UNIT_NAME"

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

unit_installed() { [[ -f "$UNIT_PATH" ]]; }
cluster_running() { "$PG_CTL" -D "$PGDATA_DIR" status >/dev/null 2>&1; }

wait_ready() {
    local i
    for i in $(seq 1 30); do
        if "$PG_ISREADY" -h 127.0.0.1 -p "$PORT" >/dev/null 2>&1; then
            return 0
        fi
        sleep 1
    done
    return 1
}

write_unit() {
    cat >"$UNIT_PATH" <<EOF
[Unit]
Description=POMS private PostgreSQL cluster (backend/pgdata, port $PORT)
Documentation=file://$BACKEND_DIR/../docs/development-setup.md
After=network.target

[Service]
Type=forking
Environment=PGDATA=$PGDATA_DIR
ExecStart=$PG_CTL -D $PGDATA_DIR -l $LOGFILE -o "-p $PORT" -w start
ExecStop=$PG_CTL -D $PGDATA_DIR -m fast -w stop
ExecReload=/bin/kill -HUP \$MAINPID
PIDFile=$PGDATA_DIR/postmaster.pid
TimeoutStartSec=120
Restart=on-failure
RestartSec=5s
KillMode=mixed

[Install]
WantedBy=default.target
EOF
}

install() {
    if [[ ! -f "$PGDATA_DIR/PG_VERSION" ]]; then
        echo "ERROR: no cluster at $PGDATA_DIR (missing PG_VERSION)." >&2
        exit 1
    fi

    mkdir -p "$UNIT_DIR"
    write_unit
    systemctl --user daemon-reload

    # Survive logout and start at boot: the user manager must run without an
    # active login session.
    if ! loginctl enable-linger "$USER" 2>/dev/null; then
        echo "WARNING: could not enable lingering; the service will only run" >&2
        echo "         while you are logged in. Try: sudo loginctl enable-linger $USER" >&2
    fi

    # A cluster started by hand is not owned by systemd; stop it so the unit
    # can take over the same data directory and port.
    if cluster_running && ! systemctl --user is-active --quiet "$UNIT_NAME"; then
        echo "Stopping the manually started cluster so systemd can take over..."
        "$PG_CTL" -D "$PGDATA_DIR" -m fast -w stop >/dev/null
    fi

    systemctl --user enable --now "$UNIT_NAME"

    if wait_ready; then
        echo "Installed $UNIT_PATH"
        echo "PostgreSQL is running permanently on port $PORT (survives reboot/logout)."
        systemctl --user is-enabled "$UNIT_NAME"
    else
        echo "ERROR: service started but the database is not accepting connections." >&2
        systemctl --user --no-pager status "$UNIT_NAME" || true
        echo "Log: $LOGFILE" >&2
        exit 1
    fi
}

uninstall() {
    if unit_installed; then
        systemctl --user disable --now "$UNIT_NAME" || true
        rm -f "$UNIT_PATH"
        systemctl --user daemon-reload
        echo "Removed $UNIT_PATH (cluster data in $PGDATA_DIR was left untouched)."
    else
        echo "Service is not installed."
    fi
}

status() {
    if ! unit_installed; then
        echo "Service not installed. Install it with: $0 install"
        exit 1
    fi
    systemctl --user --no-pager status "$UNIT_NAME" || true
    "$PG_ISREADY" -h 127.0.0.1 -p "$PORT"
}

case "${1:-status}" in
    install) install ;;
    uninstall) uninstall ;;
    status) status ;;
    *)
        echo "Usage: $0 {install|uninstall|status}" >&2
        exit 2
        ;;
esac
