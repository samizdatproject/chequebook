#!/usr/bin/env bash
# End-to-end run on a local fork of Aevum: starts (or reuses) `make fork`, deploys a fresh Chequebook,
# starts the Next.js dev server with a throwaway relayer key, runs examples/src/e2e-fork.ts, and stops
# only the processes it started. Needs Foundry (anvil, cast, forge) and `pnpm install`.
#   make e2e            # FORK_PORT=8555 APP_PORT=3100 by default
set -euo pipefail
set -m # background jobs get their own process group, so cleanup can stop next's child processes too

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.foundry/bin:$PATH"
FORK_PORT="${FORK_PORT:-8555}"
APP_PORT="${APP_PORT:-3100}"
FORK_RPC="http://127.0.0.1:$FORK_PORT"
APP_URL="http://127.0.0.1:$APP_PORT"
LOGS="$(mktemp -d)"
PIDS=()

cleanup() {
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] && kill -TERM -- "-$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT

if chain=$(cast chain-id --rpc-url "$FORK_RPC" 2>/dev/null); then
  [ "$chain" = "440050" ] || { echo "Port $FORK_PORT is chain $chain, not the Aevum fork (440050)."; exit 1; }
  echo "Reusing the fork already running on $FORK_RPC"
else
  echo "Starting a fork of Aevum on $FORK_RPC (log: $LOGS/anvil.log)"
  anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --chain-id 440050 --port "$FORK_PORT" > "$LOGS/anvil.log" 2>&1 &
  PIDS+=($!)
  for _ in $(seq 1 60); do cast chain-id --rpc-url "$FORK_RPC" > /dev/null 2>&1 && break; sleep 0.5; done
fi

echo "Deploying Chequebook to the fork"
make -C "$ROOT" --no-print-directory deploy-fork FORK_PORT="$FORK_PORT" > "$LOGS/deploy.log" 2>&1 || { cat "$LOGS/deploy.log"; exit 1; }
BOOK=$(grep -Eo 'Chequebook 0x[0-9a-fA-F]{40}' "$LOGS/deploy.log" | awk '{print $2}' | tail -1)
[ -n "$BOOK" ] || { cat "$LOGS/deploy.log"; exit 1; }
echo "Chequebook: $BOOK"

# A throwaway relayer key that exists only for this run (the test funds it with fork gas).
RELAYER_KEY="0x$(openssl rand -hex 32)"
start_web() {
  (
    cd "$ROOT/web"
    NEXT_PUBLIC_NETWORKS=fork NEXT_PUBLIC_CHEQUEBOOK_FORK="$BOOK" RELAYER_PRIVATE_KEY="$RELAYER_KEY" \
      RELAYER_PER_IP_PER_MINUTE=120 NEXT_TELEMETRY_DISABLED=1 exec ./node_modules/.bin/next dev -p "$APP_PORT" -H 127.0.0.1
  ) >> "$LOGS/next.log" 2>&1 &
  WEB_PID=$!
  PIDS+=("$WEB_PID")
  for _ in $(seq 1 120); do curl -sf "$APP_URL/api/relay-status" > /dev/null 2>&1 && break; sleep 1; done
  sleep 3 # next dev may stop once right after its first request to print an upgrade notice; see below
  kill -0 "$WEB_PID" 2>/dev/null
}
echo "Starting the web app on $APP_URL (log: $LOGS/next.log)"
# Next.js 16 can stop `next dev` once to show an upgrade notice (a retry within 5 minutes continues),
# so one restart is allowed.
start_web || { echo "next dev stopped once (see log); starting it again"; start_web; } || { tail -50 "$LOGS/next.log"; exit 1; }

cd "$ROOT/examples"
CHEQUEBOOK_ADDRESS="$BOOK" FORK_RPC="$FORK_RPC" APP_URL="$APP_URL" ./node_modules/.bin/tsx src/e2e-fork.ts
