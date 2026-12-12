#!/bin/sh
# End-to-end smoke test through the web proxy: signup → upload → ready → conversation →
# grounded answer with a server-resolved citation → idempotent replay → delete document →
# dependent conversation removed. Requires a stack started with compose.e2e.yaml.
set -eu
PDF="$1"
BASE="${BASE_URL:-http://127.0.0.1:3000}/api/v1"
ORIGIN="${WEB_ORIGIN:-http://localhost:3000}"
JAR="$(mktemp)"
trap 'rm -f "$JAR"' EXIT
H_ORIGIN="Origin: $ORIGIN"
H_JSON='Content-Type: application/json'

curl -fsS -c "$JAR" -H "$H_ORIGIN" -H "$H_JSON" \
  -d "{\"email\":\"ask-$(date +%s)@example.test\",\"password\":\"correct horse battery staple\"}" "$BASE/auth/signup" >/dev/null
DOC=$(curl -fsS -b "$JAR" -H "$H_ORIGIN" -F "file=@$PDF;type=application/pdf" "$BASE/documents" |
  sed -n 's/^{"document":{"id":"\([^"]*\)".*/\1/p')
for _ in $(seq 1 60); do
  curl -fsS -b "$JAR" "$BASE/documents/$DOC" | grep -q '"status":"ready","activeVersion"' && break
  sleep 1
done
CONV=$(curl -fsS -b "$JAR" -H "$H_ORIGIN" -H "$H_JSON" -d '{}' "$BASE/conversations" |
  sed -n 's/^{"conversation":{"id":"\([^"]*\)".*/\1/p')
KEY=$(cat /proc/sys/kernel/random/uuid)
ASK="{\"question\":\"What is the annual limit for inpatient expenses?\",\"documentIds\":[\"$DOC\"]}"
ANSWER=$(curl -fsS -b "$JAR" -H "$H_ORIGIN" -H "$H_JSON" -H "Idempotency-Key: $KEY" -d "$ASK" "$BASE/conversations/$CONV/messages")
echo "$ANSWER" | grep -q '"status":"answered"' || { echo "not answered: $ANSWER"; exit 1; }
echo "$ANSWER" | grep -q '"filename":"policy.pdf","page":2' || { echo "citation not resolved to page 2: $ANSWER"; exit 1; }
echo "answered with a citation to page 2"
AGAIN=$(curl -fsS -b "$JAR" -H "$H_ORIGIN" -H "$H_JSON" -H "Idempotency-Key: $KEY" -d "$ASK" "$BASE/conversations/$CONV/messages")
[ "$(echo "$ANSWER" | sed -n 's/.*"assistantMessage":{"id":"\([^"]*\)".*/\1/p')" = \
  "$(echo "$AGAIN" | sed -n 's/.*"assistantMessage":{"id":"\([^"]*\)".*/\1/p')" ] || { echo "idempotent replay differs"; exit 1; }
echo "idempotent replay returned the stored answer"
curl -fsS -b "$JAR" -H "$H_ORIGIN" -X DELETE "$BASE/documents/$DOC" >/dev/null
CODE=$(curl -sS -o /dev/null -w '%{http_code}' -b "$JAR" "$BASE/conversations/$CONV")
[ "$CODE" = "404" ] || { echo "conversation survived document deletion: $CODE"; exit 1; }
echo "deleting the document removed the dependent conversation"
