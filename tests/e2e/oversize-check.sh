#!/bin/sh
# Regression check through the real web proxy: oversized uploads must always return 413,
# never 502 (a reset upstream connection used to race with the error response).
# Requires a running stack. Usage: tests/e2e/oversize-check.sh [iterations]
set -eu
RUNS="${1:-10}"
BASE="${BASE_URL:-http://127.0.0.1:3000}/api/v1"
ORIGIN="${WEB_ORIGIN:-http://localhost:3000}"
JAR="$(mktemp)"
BIG="$(mktemp)"
trap 'rm -f "$JAR" "$BIG"' EXIT
curl -fsS -c "$JAR" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -d "{\"email\":\"oversize-$(date +%s)@example.test\",\"password\":\"correct horse battery staple\"}" "$BASE/auth/signup" >/dev/null
{ printf '%%PDF-1.7\n'; head -c 27000000 /dev/zero; } > "$BIG"
for mode in content-length chunked; do
  for _ in $(seq 1 "$RUNS"); do
    if [ "$mode" = chunked ]; then extra='-H Transfer-Encoding:chunked'; else extra=''; fi
    # shellcheck disable=SC2086
    CODE=$(curl -s -o /dev/null -w '%{http_code}' $extra -b "$JAR" -H "Origin: $ORIGIN" \
      -F "file=@$BIG;type=application/pdf" "$BASE/documents")
    [ "$CODE" = "413" ] || { echo "$mode upload returned $CODE, expected 413"; exit 1; }
  done
  echo "$mode: $RUNS x 413"
done
