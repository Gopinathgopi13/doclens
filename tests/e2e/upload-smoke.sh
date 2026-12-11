#!/bin/sh
# End-to-end smoke test through the web proxy: signup → upload PDF → wait for ready →
# preview bytes match → replace → delete. Requires a running stack (see compose.e2e.yaml)
# and a PDF path as $1. Exits non-zero on any failure.
set -eu
PDF="$1"
BASE="${BASE_URL:-http://127.0.0.1:3000}/api/v1"
ORIGIN="${WEB_ORIGIN:-http://localhost:3000}"
JAR="$(mktemp)"
OUT="$(mktemp)"
trap 'rm -f "$JAR" "$OUT"' EXIT

curl -fsS -c "$JAR" -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \
  -d "{\"email\":\"e2e-$(date +%s)@example.test\",\"password\":\"correct horse battery staple\"}" "$BASE/auth/signup" >/dev/null

ID=$(curl -fsS -b "$JAR" -H "Origin: $ORIGIN" -F "file=@$PDF;type=application/pdf" "$BASE/documents" |
  sed -n 's/^{"document":{"id":"\([^"]*\)".*/\1/p')
[ -n "$ID" ] || { echo "upload failed"; exit 1; }
echo "uploaded $ID"

for _ in $(seq 1 60); do
  STATUS=$(curl -fsS -b "$JAR" "$BASE/documents/$ID" | sed -n 's/.*"status":"\([a-z_]*\)","activeVersion".*/\1/p')
  [ "$STATUS" = "ready" ] && break
  [ "$STATUS" = "failed" ] && { echo "ingestion failed"; exit 1; }
  sleep 1
done
[ "$STATUS" = "ready" ] || { echo "not ready in time (status: $STATUS)"; exit 1; }
echo "ready"

curl -fsS -b "$JAR" -o "$OUT" "$BASE/documents/$ID/preview"
cmp -s "$OUT" "$PDF" || { echo "preview bytes differ"; exit 1; }
echo "preview matches original"

curl -fsS -b "$JAR" -H "Origin: $ORIGIN" -F "file=@$PDF;type=application/pdf" "$BASE/documents/$ID/versions" >/dev/null
echo "replacement accepted"
for _ in $(seq 1 60); do
  STATUS=$(curl -fsS -b "$JAR" "$BASE/documents/$ID" | sed -n 's/.*"status":"\([a-z_]*\)","activeVersion".*/\1/p')
  [ "$STATUS" = "ready" ] && break
  sleep 1
done
[ "$STATUS" = "ready" ] || { echo "replacement not ready (status: $STATUS)"; exit 1; }
echo "replacement ready"

CODE=$(curl -sS -o /dev/null -w '%{http_code}' -b "$JAR" -H "Origin: $ORIGIN" -X DELETE "$BASE/documents/$ID")
[ "$CODE" = "204" ] || { echo "delete failed: $CODE"; exit 1; }
CODE=$(curl -sS -o /dev/null -w '%{http_code}' -b "$JAR" "$BASE/documents/$ID/preview")
[ "$CODE" = "404" ] || { echo "preview after delete: $CODE"; exit 1; }
echo "deleted"
