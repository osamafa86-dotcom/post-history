#!/usr/bin/env bash
# فحص دخاني لـ compose (محليًا وفي CI): كل الخدمات تقوم، tusd لا يُبلغ إلا عبر الوكيل،
# ورمز الخطّاف (SEC-06) لا يظهر في سجل tusd ولا في رد الخطأ للعميل حين يتعذّر الوصول إلى الخادم.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE=(docker compose -f "$DIR/docker-compose.yml")
# shellcheck disable=SC1091
set -a; . "$DIR/.env"; set +a
BASE="http://127.0.0.1:${TUSD_PORT}"

"${COMPOSE[@]}" up -d --wait

fail() { echo "!! $*" >&2; exit 1; }

# Healthchecks gate up --wait; still retry briefly so a slow first connection is not a failure.
for _ in $(seq 1 15); do
  curl -fsS -o /dev/null -X OPTIONS "$BASE/files/" && break
  sleep 1
done
curl -fsS -o /dev/null -X OPTIONS "$BASE/files/" || fail "tusd not reachable through tusd-proxy"
[ "$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/metrics")" = 404 ] || fail "/metrics exposed through proxy"
bindings="$(docker inspect -f '{{json .HostConfig.PortBindings}}' "$("${COMPOSE[@]}" ps -q tusd)")"
[ "$bindings" = "{}" ] || fail "tusd has a published port: $bindings"

# -disable-download: tusd registers no GET route, so 405 (404 here would mean downloads are on).
code="$(curl -sS -o /dev/null -w '%{http_code}' "$BASE/files/does-not-matter")"
[ "$code" = 405 ] || fail "GET on upload URL returned $code (expected 405: -disable-download)"

# No API on the hooks network yet: pre-create fails at transport level, the case where tusd echoes the hook URL.
body="$(curl -sS -X POST -H 'Tus-Resumable: 1.0.0' -H 'Upload-Length: 10' "$BASE/files/")"
case "$body" in *"$TUSD_HOOK_SECRET"*) fail "hook token in client response" ;; esac
# Logs are captured before grep: with pipefail, `logs | grep -q` fails when grep exits on the first
# match and logs dies of SIGPIPE (a false failure, or a hidden match for negative checks).
# tusd's log reaches docker through the redaction filter asynchronously: poll instead of reading once.
for _ in $(seq 1 30); do
  tusd_log="$("${COMPOSE[@]}" logs tusd)"
  grep -q 'tusd-hooks/\[REDACTED\]' <<<"$tusd_log" && break
  sleep 1
done
grep -q 'tusd-hooks/\[REDACTED\]' <<<"$tusd_log" || fail "redaction marker missing from tusd log after 30s"
if grep -qF "$TUSD_HOOK_SECRET" <<<"$tusd_log"; then fail "hook token in tusd log"; fi

# Incomplete multipart uploads expire after 8 days, one beyond the upload session's 7-day cap (MinIO reports the environment
# override it applies).
api_cfg="$("${COMPOSE[@]}" exec -T -e MC_HOST_smoke="http://$S3_ACCESS_KEY:$S3_SECRET_KEY@127.0.0.1:9000" minio mc admin config get smoke api 2>&1)" \
  || fail "could not read MinIO's api config"
grep -qx '# MINIO_API_STALE_UPLOADS_EXPIRY=192h' <<<"$api_cfg" || fail "incomplete multipart uploads do not expire after 8 days (192 h)"

echo "compose smoke: ok"
