#!/bin/bash
# OpenRealm data-service env bootstrap.
#
# Run by deploy-remote.bat against /opt/openrealm-data/env. Idempotent and
# self-healing — recovers from any historical corruption modes that the
# previous inline-bash one-liner could leave behind:
#
#   - Windows CRLF line endings (silently break the `^KEY=` grep anchors)
#   - Missing trailing newline (next `echo X >> file` joins onto the last line)
#   - Repeated identical lines (the "grep -q" check fails when the previous
#     bug appended onto a non-anchored line, then keeps appending each deploy)
#
# Strategy:
#   1. Strip CR characters.
#   2. Dedupe lines while preserving order (so MONGO/PORT etc. stay put).
#   3. Force a trailing newline.
#   4. Upsert managed keys via "delete-then-append" so the file converges
#      to a single canonical line per key regardless of prior state.
#   5. Token (OPENREALM_RELOAD_TOKEN) is preserved across runs — only
#      generated the first time the file lacks one.
#
# Safe to re-run any number of times.

set -euo pipefail

F=/opt/openrealm-data/env

touch "$F"

# --- 1+2+3: heal historical corruption ------------------------------------
tmp="$(mktemp)"
tr -d '\r' < "$F" | awk '!seen[$0]++' > "$tmp"
mv "$tmp" "$F"

if [ -s "$F" ]; then
  last_byte=$(tail -c1 "$F" | od -An -tu1 | tr -d ' ')
  [ "$last_byte" != "10" ] && printf '\n' >> "$F"
fi

# --- 4: idempotent upsert of managed keys ---------------------------------
upsert() {
  local kv="$1"
  local key="${kv%%=*}"
  # Strip any prior line for this key (even if the file is otherwise sane,
  # this also rewrites a value if we ever change defaults).
  sed -i "\|^${key}=|d" "$F"
  printf '%s\n' "$kv" >> "$F"
}

upsert "OPENREALM_DATA_DIR=/opt/openrealm-data/data"
upsert "OPENREALM_SPRITES_DIR=/opt/openrealm-data/sprites"
upsert "OPENREALM_RATE_LIMIT_TRUST_XFF=true"

# --- 5: token — generate once, preserve forever ---------------------------
if ! grep -q '^OPENREALM_RELOAD_TOKEN=' "$F"; then
  printf 'OPENREALM_RELOAD_TOKEN=%s\n' "$(openssl rand -hex 32)" >> "$F"
fi

chmod 600 "$F"
echo "[env-bootstrap] /opt/openrealm-data/env converged:"
grep -E '^[A-Z_]+=' "$F" | sed -E 's/(RELOAD_TOKEN=)[^ ]+/\1***redacted***/'
