# الفهم الآلي على المعاينة (ADR 0127؛ ملحق ADR 0092 بتاريخ 2026-12-12): جزء من smoke-preview.sh يُقرأ منه بعد نسخ القالب (يستعمل
# دواله ومتغيراته: C وCA وHERE وwork وval وfail وff وgen وsql وfeed وrx وcgdir وJS_LIB وJS_RENDER وprobe وprobe_rw وMATERIAL وMARK
# وGPS وDOMAIN وSUP_EMAIL وSUP_PASSWORD وMEDIA_OUT)، ولا يُشغَّل وحده. بمواد اصطناعية وحدها، والنموذج الذي تشغّله المعاينة مثبّتًا بالبصمة.
#   - قبل ملف التشغيل ai: لا مجموعة ai، والموزّع لا يعطيه شيئًا ولا يحبس النسخ.
#   - ai-models بالبصمة على شبكة ai-fetch وحدها (الوحيدة بخروج)، والتحقق الثاني بلا شبكة؛ ai-worker بتحصين عامل الوسائط وحدوده
#     (2560 MB بلا swap، معالجان، cpu_shares 128، oom_score_adj 700، 128 عملية) وأعلامه، على الشبكة الداخلية بعنوانه وحده، بلا
#     خروج ولا اسم خارجي، والأوزان للقراءة فقط، ويصل /internal/media/files/ وحده؛ ومستخدمه في MinIO؛ وذاكرته خاملًا.
#   - الموزّع لا يجمع نسخة قالب وفهمًا: نسخة مطلوبة لا تُعطى والذكاء الاصطناعي في مهمة، وفهم لا يُعطى ونسخة تنتظر أو تجري.
#   - كل أصل فيديو له نسخته الخفيفة يُفهم (التفريغ واللقطات وقائمتها وتقرير الفهم، وai.draft_ready بالمعرّفات وحدها)، بذروة
#     ذاكرة ai-worker تحت حده.
#   - §9.1 في نموذج التهديد على المعاينة: كلمات التفريغ (كلام عربي اصطناعي من espeak-ng) ليست في القاعدة كلها (pg_dump) ولا في
#     سجل أي حاوية، والرابط الموقّع للتفريغ لا يمر من الحافة (المسار خارج قائمتها) وإصداره قراءة حساسة في التدقيق.
# shellcheck shell=bash

"${C[@]}" stop media-feeder >/dev/null 2>&1 || fail "could not stop media-feeder for the AI checks"
ai_field() { python3 -c 'import json, sys; print(json.loads(sys.argv[1])["ai"][sys.argv[2]])' "$1" "$2"; }

# 0. Before the profile (the server until the deploy step measures its memory): no group ai, nothing given, nothing held back.
if rx XINFO GROUPS media:events | grep -qx ai; then fail "a consumer group ai exists before the ai profile"; fi
pre="$(feed)" || fail "the feeder failed before the ai profile"
[ "$(ai_field "$pre" state)" = worker_not_ready ] && [ "$(ai_field "$pre" enqueued)" = 0 ] || fail "before the ai profile: $pre"
echo "before the ai profile: no AI group, the feeder gives it nothing: ok"

# A synthetic Arabic voice (espeak-ng on the runner; nobody's recording) over a test pattern, uploaded as a reporter's material, so
# the transcript has words to look for afterwards. Made before the AI comes up: its light copy is made in the feeder loop below.
# With diacritics: without them espeak-ng's Arabic voice drops the vowels (qmt[R'i:R for قمطرير), and no model hears words.
SPEECH="مُؤْتَمَرٌ صَحَفِيٌّ فِي الْمَدِينَةِ الْيَوْمَ حَوْلَ تَوْزِيعِ الْمُسَاعَدَاتِ الْغِذَائِيَّةِ عَلَى الْعَائِلَاتِ، وَقَالَ الْمُتَحَدِّثُ إِنَّ الشَّاحِنَاتِ وَصَلَتْ صَبَاحًا"
# Rare and invented names, said twice: whatever the model makes of them is in no seed, form, place or log before it ran, so the §9.1
# check below has words to look for that only the transcript could have brought.
NAMES="قَالَ خَنْفَشَارُ الزَّمْهَرِيرِيُّ إِنَّ قَمْطَرِيرَ السَّلْسَبِيلِيَّ وَصَلَ مَعَ عَنْقَاءَ الطَّرْطُوشِيِّ"
speech_mid=""
if command -v espeak-ng >/dev/null; then
  # Slow, and whole sentences (about 36 s), for the model to give words.
  espeak-ng -v ar -s 120 -w "$work/speech.wav" "$NAMES. $NAMES. $SPEECH" 2>/dev/null || fail "espeak-ng could not speak"
  gen -f lavfi -i "testsrc2=size=1280x720:rate=30:duration=37" -i /out/speech.wav -filter_complex "[1:a]apad=whole_dur=37[a]" \
    -map 0:v -map "[a]" -t 37 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 96k /out/speech.mp4 \
    || fail "could not make the speech clip"
  out="$(EMAIL="$(val PREVIEW_REPORTER_EMAIL)" PASSWORD="$(val PREVIEW_REPORTER_PASSWORD)" DOMAIN="$DOMAIN" probe <<<"$JS_LIB
$(cat <<'JS'
const id = await newMaterial();
const u = await upload(id, "/clip/speech.mp4", "speech.mp4", "video/mp4");
if (u.status !== 201) die(`speech upload: ${u.status}`);
say(`SPEECH_MATERIAL=${id}`);
JS
)")" || { echo "$out"; fail "the speech clip upload"; }
  speech_mid="$(sed -n 's/^SPEECH_MATERIAL=//p' <<<"$out")"
  [[ "$speech_mid" =~ ^[0-9a-f-]{36}$ ]] || fail "the speech upload printed no material"
  # Its light copy now (the media worker, through the feeder), so no media job is given in the exclusion check below.
  sp_proxy="SELECT count(*) FROM material_files p JOIN material_files o ON o.id = p.derived_from_id WHERE o.material_id = '$speech_mid' AND p.kind = 'proxy' AND p.state = 'verified'"
  for _ in $(seq 1 60); do [ "$(sql "$sp_proxy")" = 1 ] && break; feed >/dev/null || true; sleep 3; done
  [ "$(sql "$sp_proxy")" = 1 ] || fail "no light copy of the speech clip within 3 min"
  echo "synthetic Arabic speech clip (espeak-ng, 37 s) uploaded, verified and given its light copy: ok"
elif [ "${CI:-}" = true ]; then
  fail "espeak-ng is missing on the runner: the transcript leak checks below would prove nothing"
else
  echo "(no espeak-ng here: the transcript leak checks run on the 440 Hz tone alone, which may give no words)"
fi
# What the database and the logs hold before any understanding: a transcript word already there (a form label, a place name)
# proves nothing, so the §9.1 check below looks only for the words that were not.
"${C[@]}" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' > "$work/db-before.sql" || fail "pg_dump failed"
"${CA[@]}" logs --no-color > "$work/logs-before" 2>&1 || true

# 1. The profile comes up as the deploy step brings it up: the weights first (ai-models, one-shot), then the worker. While ai-models
# fetches, its cgroup is read every 0.2 s until it exits: memory.peak (with the page cache of what it writes) and anonymous memory.
echo "0 0" > "$work/models-mem"
( mcg=""
  for _ in $(seq 1 600); do
    mc_id="$("${CA[@]}" ps -aq ai-models 2>/dev/null || true)"
    if [ -n "$mc_id" ]; then
      mcg="$(cgdir "$mc_id" 2>/dev/null || true)"
      [ -z "$mcg" ] && [ "$(docker inspect -f '{{.State.Status}}' "$mc_id" 2>/dev/null || true)" = exited ] && break
    fi
    if [ -n "$mcg" ]; then break; fi
    sleep 0.2
  done
  pk=0 an=0
  while [ -n "$mcg" ] && [ -r "$mcg/memory.current" ]; do
    p="$(cat "$mcg/memory.peak" 2>/dev/null || true)" a="$(awk '$1 == "anon" { print $2 }' "$mcg/memory.stat" 2>/dev/null || true)"
    if [ "${p:-0}" -gt "$pk" ]; then pk="$p"; fi
    if [ "${a:-0}" -gt "$an" ]; then an="$a"; fi
    echo "$pk $an" > "$work/models-mem"
    sleep 0.2
  done ) &
models_sampler=$!
ai_up="$("${CA[@]}" up -d --wait --wait-timeout 600 ai-worker 2>&1)" \
  || { echo "$ai_up" | tail -5; "${CA[@]}" logs --no-color --tail 30 ai-models ai-worker >&2
       read -r mp ma < "$work/models-mem"; echo "ai-models sampled: memory.peak $((mp / 1048576)) MiB, anonymous $((ma / 1048576)) MiB, of 128" >&2
       fail "the ai profile did not come up"; }
wait "$models_sampler" 2>/dev/null || true
read -r models_peak models_anon < "$work/models-mem"
if [ "$models_peak" -gt 0 ]; then
  echo "ai-models while fetching $PREVIEW_AI_MODEL: memory.peak $((models_peak / 1048576)) MiB (with the page cache of what it writes), anonymous $((models_anon / 1048576)) MiB, of 128"
else
  echo "(ai-models' cgroup was not readable here: its memory while fetching was not measured)"
fi
mid_id="$("${CA[@]}" ps -aq ai-models)" aid="$("${CA[@]}" ps -q ai-worker)"
[ "$(docker inspect -f '{{.State.ExitCode}}' "$mid_id")" = 0 ] || fail "ai-models did not exit 0"
python3 - "$mid_id" <<'PY' || fail "ai-models is not the hardened one-shot on its own network"
import json, subprocess, sys
c = json.loads(subprocess.check_output(["docker", "inspect", sys.argv[1]]))[0]
h = c["HostConfig"]
nets = sorted(c["NetworkSettings"]["Networks"])
want = {"networks": (nets, ["post-history-preview_ai-fetch"]), "memory": (h["Memory"], 128 * 2**20), "no swap": (h["MemorySwap"], h["Memory"]),
        "cpus": (h["NanoCpus"], 250_000_000), "read-only": (h["ReadonlyRootfs"], True), "cap_drop": (h["CapDrop"], ["ALL"]),
        "restart": (h["RestartPolicy"]["Name"], "no"), "host ports": (h["PortBindings"] or {}, {})}
bad = [f"{k}: {v[0]!r} (want {v[1]!r})" for k, v in want.items() if v[0] != v[1]]
print("\n".join(bad)); sys.exit(1 if bad else 0)
PY
[ "$(docker network inspect -f '{{.Internal}}' post-history-preview_ai-fetch)" = false ] || fail "ai-fetch has no exit (the weights cannot be fetched)"
fetch_members="$(docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' post-history-preview_ai-fetch)"
[ -z "$fetch_members" ] || [ "$fetch_members" = "$(docker inspect -f '{{.Name}}' "$mid_id" | tr -d /) " ] \
  || fail "something else is on ai-fetch: $fetch_members"
on_fetch="$("${CA[@]}" config --format json | python3 -c 'import json, sys
print(" ".join(k for k, v in json.load(sys.stdin)["services"].items() if "ai-fetch" in (v.get("networks") or {})))')"
[ "$on_fetch" = ai-models ] || fail "on ai-fetch (the only network with an exit): $on_fetch (want ai-models alone)"
# The weights the worker reads are the pinned ones, and a second check needs no network at all.
py_image="$("${CA[@]}" config --format json | python3 -c 'import json, sys; print(json.load(sys.stdin)["services"]["ai-models"]["image"])')"
pinned="$(awk -v m="$PREVIEW_AI_MODEL" '$1 == m' "$HERE/../ai/models.lock" | wc -l)"
manifest="$(docker run --rm --network none --read-only -v post-history-preview_ai-models:/models:ro "$py_image" sh -c \
  'cat /models/MANIFEST && cd /models && for f in $(awk "{print \$2}" MANIFEST); do sha256sum "$f"; done')" || fail "could not read the weights volume"
python3 - "$manifest" "$HERE/../ai/models.lock" "$PREVIEW_AI_MODEL" <<'PY' || fail "the weights on the volume are not the pinned ones"
import sys
text, lock, model = sys.argv[1], sys.argv[2], sys.argv[3]
pins = {l.split()[1]: l.split()[3] for l in open(lock) if l.strip() and not l.startswith("#") and l.split()[0] == model}
lines = text.splitlines()
man = {l.split()[1]: l.split()[2] for l in lines if len(l.split()) == 3}
sums = {l.split()[1]: l.split()[0] for l in lines if len(l.split()) == 2}
assert pins and man == pins, (man, pins)
assert all(sums.get(f) == s for f, s in pins.items()), "a file on the volume does not hash to its pin"
PY
docker run --rm --network none --read-only -v post-history-preview_ai-models:/models:ro -v "$HERE/../ai:/ai:ro" "$py_image" \
  python3 /ai/fetch_models.py --lock /ai/models.lock --dest /models --models "$PREVIEW_AI_MODEL" --offline > "$work/ai-offline" 2>&1 \
  || { cat "$work/ai-offline" >&2; fail "the second weights check needs the network or finds a mismatch"; }
[ "$(grep -c "^present  $PREVIEW_AI_MODEL " "$work/ai-offline")" = "$pinned" ] || fail "the offline check did not find every pinned file"
grep -q "^manifest $pinned files listed as verified, nothing written$" "$work/ai-offline" \
  || fail "the offline check did not find MANIFEST listing exactly the verified files"
echo "ai-models: one-shot, exit 0, alone on ai-fetch (128 MB, 0.25 CPU, read-only), the weights pinned by sha256 and checked again with no network: ok"

# 2. ai-worker: hardened and limited as declared, its flags fixed in compose, on the internal network alone at its own address.
ai_ip="$(val PREVIEW_AI_IP)"
python3 - "$aid" "${ai_ip:-10.211.47.16}" <<'PY' || fail "ai-worker is not hardened and limited as the addendum to ADR 0092 says"
import json, subprocess, sys
c = json.loads(subprocess.check_output(["docker", "inspect", sys.argv[1]]))[0]
h, cfg = c["HostConfig"], c["Config"]
env = dict(e.split("=", 1) for e in cfg["Env"])
nets = c["NetworkSettings"]["Networks"]
want = {
    "user": (cfg["User"], "10002:10002"), "read-only root": (h["ReadonlyRootfs"], True), "cap_drop": (h["CapDrop"], ["ALL"]),
    "no-new-privileges": ("no-new-privileges:true" in (h["SecurityOpt"] or []), True),
    "memory": (h["Memory"], 2560 * 2**20), "no swap": (h["MemorySwap"], h["Memory"]), "cpus": (h["NanoCpus"], 2_000_000_000),
    "cpu shares": (h["CpuShares"], 128), "pids": (h["PidsLimit"], 128), "oom score": (h["OomScoreAdj"], 700),
    "host ports": (h["PortBindings"] or {}, {}), "networks": (sorted(nets), ["post-history-preview_internal"]),
    "address": (nets.get("post-history-preview_internal", {}).get("IPAddress"), sys.argv[2]),
    "log driver": (h["LogConfig"]["Type"], "json-file"), "log size": (h["LogConfig"]["Config"].get("max-size"), "10m"),
}
for k, v in {"AI_ENABLE_TRANSCRIPT": "true", "AI_ENABLE_SHOTS": "true", "AI_ENABLE_UNDERSTANDING_REPORT": "true",
             "AI_MODEL_RESIDENT": "false", "AI_CPU_THREADS": "2", "AI_API_URL": "http://ph-preview-api:3000",
             # from the image: allocations of 128 KB and more go back to the system when freed (the per-job model's peak)
             "MALLOC_MMAP_THRESHOLD_": "131072"}.items():
    want[k] = (env.get(k), v)
bad = [f"{k}: {v[0]!r} (want {v[1]!r})" for k, v in want.items() if v[0] != v[1]]
for k in ("MEDIA_WORKER_TOKEN", "S3_MEDIA_SECRET_KEY", "S3_RENDER_SECRET_KEY", "OTEL_EXPORTER_OTLP_ENDPOINT"):
    if env.get(k):
        bad.append(f"{k} is set")
if not env.get("AI_WORKER_TOKEN"):
    bad.append("AI_WORKER_TOKEN is empty")
print("\n".join(bad)); sys.exit(1 if bad else 0)
PY
[ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$aid")" = healthy ] || fail "ai-worker is not healthy by its own check"
aipy() { "${CA[@]}" exec -T ai-worker python -c "$1" >/dev/null 2>&1; }
if aipy "import socket; socket.create_connection(('1.1.1.1', 443), 3)"; then fail "ai-worker reached the internet"; fi
if aipy "import socket; socket.getaddrinfo('huggingface.co', 443)"; then fail "ai-worker resolves external names"; fi
if aipy "open('/models/x', 'w')"; then fail "the weights volume is writable by the worker"; fi
"${CA[@]}" exec -T ai-worker test -s /models/MANIFEST || fail "ai-worker does not see the weights' MANIFEST"
# Its token reaches /internal/media/files/ alone from its address: the same answer the media worker's token gets for a
# transcript of a file that does not exist, and 404 for any other kind; every other internal path is closed to its address.
"${CA[@]}" exec -T ai-worker python - <<'PY' || fail "the AI worker reaches more than /internal/media/files/ on the API"
import json, os, urllib.error, urllib.request, uuid
def status(method, path, token=None, body=None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    data = None
    if body is not None:
        data, headers["content-type"] = json.dumps(body).encode(), "application/json"
    req = urllib.request.Request("http://ph-preview-api:3000" + path, data=data, headers=headers, method=method)
    try:
        return urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=10).status
    except urllib.error.HTTPError as err:
        return err.code
t = os.environ["AI_WORKER_TOKEN"]
f, m = uuid.uuid4(), uuid.uuid4()
body = lambda kind: {"kind": kind, "storage_key": f"derived/{m}/{f}/transcript.json", "sha256": "0" * 64, "size_bytes": 10,
                     "mime_type": "application/json", "technical": {"duration_ms": 1000, "start_pts_us": 0}}
got = {"transcript, its token": status("POST", f"/internal/media/files/{f}/derivatives", t, body("transcript")),
       "proxy, its token": status("POST", f"/internal/media/files/{f}/derivatives", t, body("proxy")),
       "no token": status("POST", f"/internal/media/files/{f}/derivatives", None, body("transcript")),
       "sessions": status("GET", f"/internal/media/sessions/{uuid.uuid4()}", t),
       "renders": status("GET", f"/internal/media/renders/{uuid.uuid4()}", t),
       "tusd hook": status("POST", "/internal/tusd-hooks/x", t, {}), "ingest": status("GET", "/internal/ingest/session-status?sid=x", t)}
ok = (got["transcript, its token"] not in (401, 403, 404) and got["proxy, its token"] == 404 and got["no token"] == 404
      and all(got[k] == 403 for k in ("sessions", "renders", "tusd hook", "ingest")))
print(got)
assert ok, got
PY
echo "ai-worker: user 10002, read-only, no capabilities, 2560 MB / 2 CPU / shares 128 / 128 pids / oom_score_adj 700, internal network only at its address, no egress, no external names, read-only weights, transcript/shots/report on, model not resident, /internal/media/files/ alone: ok"

# 3. Its MinIO user: the light copy (and 16 kHz audio), its own four draft names; not the original, not another derivative, no
# list, no delete. Writes go to a path of no material.
orig_id="$(sql "SELECT f.id FROM material_files f WHERE f.material_id = '$MATERIAL' AND f.kind = 'original' AND f.state = 'verified' LIMIT 1")"
orig_key="$(sql "SELECT storage_key FROM upload_sessions WHERE file_id = '$orig_id'")"
proxy_key="$(sql "SELECT storage_key FROM material_files WHERE derived_from_id = '$orig_id' AND kind = 'proxy' AND state = 'verified'")"
thumb_key="$(sql "SELECT storage_key FROM material_files WHERE derived_from_id = '$orig_id' AND kind = 'thumbnail' LIMIT 1")"
for k in "$orig_key" "$proxy_key" "$thumb_key"; do
  [[ "$k" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ && "$k" != *..* ]] || fail "no object keys to check the AI worker's MinIO user against"
done
mc_ai() { docker run --rm --network post-history-preview_internal --env-file "$HERE/.env" --entrypoint sh "$mc_image" -c \
  'export MC_HOST_a="http://$S3_AI_ACCESS_KEY:$S3_AI_SECRET_KEY@minio:9000"; '"$1"; }
apolicy="$(mc_ai "obj=$orig_key proxy=$proxy_key thumb=$thumb_key"'
fake="derived/00000000-0000-4000-8000-000000000000/00000000-0000-4000-8000-000000000001"
t() { if echo z | mc --config-dir /tmp/mc "$@" >/dev/null 2>&1; then echo allow; else echo deny; fi; }
echo "read-proxy $(t cat "a/$S3_BUCKET_MEDIA/$proxy")"
echo "read-original $(t cat "a/$S3_BUCKET_UPLOADS/$obj")"
echo "read-thumbnail $(t cat "a/$S3_BUCKET_MEDIA/$thumb")"
echo "write-proxy $(t pipe "a/$S3_BUCKET_MEDIA/$fake/proxy-480p.mp4")"
echo "write-transcript $(t pipe "a/$S3_BUCKET_MEDIA/$fake/transcript.json")"
echo "read-transcript $(t cat "a/$S3_BUCKET_MEDIA/$fake/transcript.json")"
echo "write-shots $(t pipe "a/$S3_BUCKET_MEDIA/$fake/shots.json")"
echo "write-elsewhere $(t pipe "a/$S3_BUCKET_MEDIA/$fake/notes.json")"
echo "write-uploads $(t pipe "a/$S3_BUCKET_UPLOADS/policy-check")"
echo "list-derived $(t ls "a/$S3_BUCKET_MEDIA/derived/")"
echo "delete-transcript $(t rm "a/$S3_BUCKET_MEDIA/$fake/transcript.json")"' 2>&1)" || { echo "$apolicy" | tail -3; fail "could not check the AI worker's MinIO user"; }
want_apolicy="read-proxy allow
read-original deny
read-thumbnail deny
write-proxy deny
write-transcript allow
read-transcript allow
write-shots allow
write-elsewhere deny
write-uploads deny
list-derived deny
delete-transcript deny"
[ "$(grep -E '^(read|list|write|delete)-' <<<"$apolicy")" = "$want_apolicy" ] || { echo "$apolicy" >&2; fail "the AI worker's MinIO user can do more or less than the addendum to ADR 0092 says"; }
echo "the AI worker's MinIO user reads the light copy, reads and writes its own draft names alone, not the original or another derivative, lists and deletes nothing: ok"

# 4. Idle memory with the model not resident: a fresh cgroup (restart), then memory.current after it settles on the queue.
docker restart "$aid" >/dev/null
for _ in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$aid")" = healthy ] && break; sleep 2; done
sleep 10
acg="$(cgdir "$aid")"
acat() { if [ -n "$acg" ]; then cat "$acg/$1"; else docker exec "$aid" cat "/sys/fs/cgroup/$1"; fi; }
ai_idle="$(acat memory.current)"
echo "ai-worker idle (model not resident): $((ai_idle / 1048576)) MiB of 2560"

# 5. The feeder never runs a render beside AI work, nor AI work beside a render. Both workers stopped, so nothing moves on its own;
# the AI's work is a probe consumer holding one event of group ai, the render's a real request waiting in media:renders.
"${CA[@]}" stop ai-worker media-render >/dev/null 2>&1 || fail "could not stop the workers for the exclusion check"
out="$(EMAIL="$SUP_EMAIL" PASSWORD="$SUP_PASSWORD" DOMAIN="$DOMAIN" MATERIAL="$MATERIAL" probe_rw <<<"$JS_RENDER
$(cat <<'JS'
say(`RENDER=${await requestRender(process.env.MATERIAL, TITLE)}`);
JS
)")" || { echo "$out"; fail "the render request for the exclusion check"; }
excl_render="$(sed -n 's/^RENDER=//p' <<<"$out")"
rx XADD media:events '*' event_id smoke-ai-probe event '{"id":"smoke-ai-probe","type":"smoke.noop","payload":{}}' >/dev/null
rx XREADGROUP GROUP ai smoke-probe COUNT 1 STREAMS media:events '>' > "$work/ai-probe"
probe_entry="$(awk 'NR == 2' "$work/ai-probe")"
[ -n "$probe_entry" ] || fail "the probe consumer read nothing from media:events"
rlen0="$(rx XLEN media:renders)"
s1="$(feed)" || fail "the feeder failed with AI work in progress"
[ "$(python3 -c 'import json, sys; r = json.loads(sys.argv[1])["renders"]; print(r["state"], r["enqueued"])' "$s1")" = "ai_running 0" ] \
  && [ "$(rx XLEN media:renders)" = "$rlen0" ] || fail "a render was given beside AI work: $s1"
rx XACK media:events ai "$probe_entry" >/dev/null
rx XGROUP DELCONSUMER media:events ai smoke-probe >/dev/null
uv_count() { rx XRANGE media:events - + | grep -c '"type":"upload.verified"' || true; }
uv0="$(uv_count)"
s2="$(feed)" || fail "the feeder failed once the AI was idle"
[ "$(python3 -c 'import json, sys; r = json.loads(sys.argv[1]); print(r["renders"]["enqueued"], r["ai"]["state"], r["ai"]["enqueued"])' "$s2")" = "1 render_running 0" ] \
  || fail "with the AI idle and a render requested, the feeder gave: $s2"
s3="$(feed)" || fail "the feeder failed with a render waiting"
[ "$(ai_field "$s3" enqueued)" = 0 ] && [ "$(ai_field "$s3" state)" = render_running ] || fail "AI work was given beside a waiting render: $s3"
[ "$(ai_field "$s3" eligible)" -ge 1 ] || fail "nothing was eligible for understanding, so the exclusion was not tested: $s3"
[ "$(uv_count)" = "$uv0" ] || fail "an understanding job reached media:events while a render waited"
echo "the feeder never gives a render beside AI work (ai_running) nor AI work beside a render (render_running): ok"

# 6. Both workers back; feeder cycles every 3 s until the render is done and every original with a light copy is understood. In
# every cycle: at most one heavy job given, and none while the other kind is running or waiting.
"${CA[@]}" start media-render ai-worker >/dev/null 2>&1 || fail "could not start the workers again"
for _ in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$aid")" = healthy ] && break; sleep 2; done
acg="$(cgdir "$aid")"
pending_q="SELECT count(*) FROM material_files f JOIN material_files p ON p.derived_from_id = f.id AND p.kind = 'proxy' AND p.state = 'verified'
  WHERE f.kind = 'original' AND f.state = 'verified' AND f.media_check IS NULL AND NOT EXISTS (SELECT 1 FROM material_understandings u WHERE u.file_id = f.id)"
all_done() {
  [ "$(sql "SELECT state FROM material_renders WHERE id = '$excl_render'")" = ready ] || return 1
  [ "$(sql "$pending_q")" = 0 ] || return 1
  [ -z "$speech_mid" ] && return 0
  [ "$(sql "SELECT count(*) FROM material_understandings u JOIN material_files f ON f.id = u.file_id WHERE f.material_id = '$speech_mid'")" = 1 ]
}
# memory.peak counts the page cache of the weights it reads (1.6 GB for the large model), reclaimed at the limit: the worker's own
# memory is its anonymous memory, sampled every 0.5 s.
echo 0 > "$work/ai-anon-max"; rm -f "$work/ai-sample-stop"
( max=0; while [ ! -e "$work/ai-sample-stop" ]; do
    a="$(acat memory.stat 2>/dev/null | awk '$1 == "anon" { print $2 }' || true)"
    if [ "${a:-0}" -gt "$max" ]; then max="$a"; echo "$max" > "$work/ai-anon-max"; fi
    sleep 0.5
  done ) &
ai_sampler=$!
t0=$SECONDS deadline=$((SECONDS + 900)) cycles=0
: > "$work/ai-cycles"
while :; do
  s="$(feed)" || fail "a feeder cycle failed"
  echo "$s" >> "$work/ai-cycles"
  cycles=$((cycles + 1))
  all_done && break
  if [ "$SECONDS" -ge "$deadline" ]; then
    tail -3 "$work/ai-cycles" >&2; "${CA[@]}" logs --no-color --tail 30 ai-worker >&2
    fail "the render and the understanding were not done within 15 min"
  fi
  sleep 3
done
ai_s=$((SECONDS - t0))
touch "$work/ai-sample-stop"; wait "$ai_sampler" 2>/dev/null || true
ai_anon="$(cat "$work/ai-anon-max")"
python3 - "$work/ai-cycles" <<'PY' || fail "a feeder cycle gave a heavy job beside the other kind"
import json, sys
bad = []
for n, line in enumerate(open(sys.argv[1]), 1):
    s = json.loads(line)
    r, a = s["renders"], s["ai"]
    if r["enqueued"] and a["enqueued"]:
        bad.append(f"cycle {n}: both given")
    if a["enqueued"] and (r["waiting"] or r["in_progress"]):
        bad.append(f"cycle {n}: AI given beside a render")
    if r["enqueued"] and (a["waiting"] or a["in_progress"] or a["retry"]):
        bad.append(f"cycle {n}: render given beside AI work")
print("\n".join(bad)); sys.exit(1 if bad else 0)
PY
ai_peak="$(acat memory.peak 2>/dev/null || echo 0)" ai_oom="$(acat memory.events | awk '$1 == "oom_kill" { print $2 }')"
[ "${ai_oom:-0}" = 0 ] || fail "ai-worker was OOM-killed"
[ "$ai_anon" -gt 0 ] || fail "no anonymous memory sample of ai-worker"
[ "$ai_anon" -lt $((2560 * 1048576)) ] || fail "ai-worker's own (anonymous) memory reached its limit"
understood="$(sql "SELECT count(*) FROM material_understandings")"
echo "the render and every original with a light copy ($understood) understood in ${ai_s} s over $cycles cycles, never a heavy job beside the other; ai-worker anonymous peak $((ai_anon / 1048576)) MiB of 2560 (memory.peak with page cache $((ai_peak / 1048576)) MiB), no OOM ($PREVIEW_AI_MODEL): ok"

# 7. What the understanding left for the first upload: the four AI derivatives verified, the report, its event (ids only) and audit.
got="$(sql "SELECT string_agg(kind, ',' ORDER BY kind) FROM material_files WHERE derived_from_id = '$orig_id' AND kind IN ('transcript','captions','shots','shot_list') AND state = 'verified'")"
[ "$got" = "captions,shot_list,shots,transcript" ] || [ "$got" = "shot_list,shots" ] \
  || fail "the AI derivatives of the first upload: ${got:-none} (want transcript, captions, shots and shot_list; or shots and shot_list with no audio)"
report="$(sql "SELECT transcript_state, shots_state FROM material_understandings WHERE file_id = '$orig_id'")"
case "$report" in "ready ready"|"no_audio ready") ;; *) fail "understanding report of the first upload: ${report:-none}" ;; esac
python3 - "$(sql "SELECT payload::text FROM outbox_events WHERE type = 'ai.draft_ready' AND payload->>'job_id' = '$orig_id'")" <<'PY' \
  || fail "ai.draft_ready for the first upload is missing or carries more than ids"
import json, sys
rows = [json.loads(l) for l in sys.argv[1].splitlines() if l.strip()]
assert len(rows) >= 1 and all(set(r) <= {"material_id", "job_id", "route"} and r.get("route") == "local" for r in rows), rows
PY
[ "$(sql "SELECT count(*) FROM audit_log WHERE action = 'material.understanding_completed' AND target_id = '$MATERIAL'")" -ge 1 ] \
  || fail "no audit row for the understanding of the first upload"
[ "$(rx XLEN ai:dead)" = 0 ] || fail "the AI worker dead-lettered an event"
echo "first upload understood: ${got//,/, } verified, report '$report', ai.draft_ready with ids alone, audited, nothing dead-lettered: ok"

# 8. Threat-model §9.1 on the preview. The transcript's words (the synthetic speech's, read from storage as root) are nowhere in
# the database (events, notifications, audit, any table or index: pg_dump of it all) nor in any container's log; the signed link
# an edit role gets for it is audited as a sensitive read and does not pass the edge (its path is not on the edge's list).
if [ -n "$speech_mid" ]; then
  sp_id="$(sql "SELECT id FROM material_files WHERE material_id = '$speech_mid' AND kind = 'original' AND state = 'verified'")"
  sp_tr="$(sql "SELECT storage_key FROM material_files WHERE derived_from_id = '$sp_id' AND kind = 'transcript' AND state = 'verified'")"
  [[ "$sp_tr" =~ ^derived/[0-9a-f-]{36}/[0-9a-f-]{36}/transcript\.json$ ]] || fail "the speech clip has no verified transcript (report: $(sql "SELECT transcript_state FROM material_understandings WHERE file_id = '$sp_id'"))"
  docker run --rm --network post-history-preview_internal --env-file "$HERE/.env" --entrypoint sh "$mc_image" -c \
    'export MC_HOST_local="http://$S3_ACCESS_KEY:$S3_SECRET_KEY@minio:9000"; mc --config-dir /tmp/mc cat "local/$S3_BUCKET_MEDIA/$1"' sh "$sp_tr" \
    > "$work/speech-transcript.json" || fail "could not read the speech transcript as root"
  python3 - "$work/speech-transcript.json" > "$work/speech-words" <<'PY' || fail "the speech transcript has fewer than 3 words to look for"
import json, re, sys
doc = json.load(open(sys.argv[1]))
# The words of each segment and its text: whatever the model heard.
tokens = [w["text"] for s in doc["segments"] for w in s.get("words", [])] + [t for s in doc["segments"] for t in s["text"].split()]
words = sorted({re.sub(r"[^\w]", "", t) for t in tokens} - {""})
words = [w for w in words if len(w) >= 4]
print("\n".join(words))
print(f"transcript: {len(doc['segments'])} segments, {len(words)} distinct words of 4 letters or more", file=sys.stderr)
sys.exit(0 if len(words) >= 3 else 1)
PY
  "${C[@]}" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' > "$work/db.sql" || fail "pg_dump failed"
  [ "$(wc -c < "$work/db.sql")" -gt 100000 ] || fail "the database dump is too small to mean anything"
  all_logs="$("${CA[@]}" logs --no-color 2>&1)"
  while read -r w; do grep -qF -- "$w" "$work/db-before.sql" "$work/logs-before" || echo "$w"; done < "$work/speech-words" > "$work/speech-words-new"
  words_n="$(wc -l < "$work/speech-words-new")" words_all="$(wc -l < "$work/speech-words")"
  echo "transcript words to look for: $words_n of $words_all (the others were in the database or the logs before the understanding)"
  [ "$words_n" -ge 3 ] || fail "only $words_n of the transcript's $words_all words were absent before the understanding: too few to look for"
  # if, not &&: a last grep that finds nothing would end the substitution with 1, and set -e the whole smoke with no message.
  leaked="$(while read -r w; do
    if grep -qF -- "$w" "$work/db.sql"; then echo "db:$w"; fi
    if grep -qF -- "$w" <<<"$all_logs"; then echo "log:$w"; fi
  done < "$work/speech-words-new")"
  [ -z "$leaked" ] || { echo "$leaked" | head -5 >&2; fail "a transcript word is in the database or a container log (threat-model §9.1)"; }
  # The reporter owns the material (an edit role): the API gives a link and audits it; the edge does not pass it, signed or not.
  out="$(EMAIL="$(val PREVIEW_REPORTER_EMAIL)" PASSWORD="$(val PREVIEW_REPORTER_PASSWORD)" DOMAIN="$DOMAIN" MATERIAL="$speech_mid" probe <<<"$JS_LIB
$(cat <<'JS'
const g = await pub("GET", `/materials/${process.env.MATERIAL}`, bearer);
const m = JSON.parse(g.body);
for (const kind of ["transcript", "captions"]) {
  const f = m.files.find((x) => x.kind === kind && x.state === "verified");
  if (!f) die(`the owner does not see the ${kind} in the material's files`);
  const l = await pub("GET", `/materials/${m.id}/files/${f.id}/download-url`, bearer);
  if (l.status !== 200) die(`the owner's ${kind} link: ${l.status}`);
  const u = new URL(JSON.parse(l.body).url);
  if (u.host !== host) die(`the ${kind} link is not for the preview's own origin`);
  // Not passed to MinIO at all: no answer from it (its request id header), and no transcript or WebVTT bytes, signed or not.
  for (const [name, r] of [["signed", await req("GET", u.pathname + u.search)], ["unsigned", await req("GET", u.pathname)]]) {
    if (r.status === 200 || r.headers["x-amz-request-id"] || /"start_pts_us"|WEBVTT/.test(r.body)) {
      die(`the ${kind} link through the edge (${name}): ${r.status}${r.headers["x-amz-request-id"] ? " from MinIO" : ""}; want it not passed`);
    }
  }
  say(`FILE=${f.id}`);
}
JS
)")" || { echo "$out"; fail "the transcript link through the edge"; }
  for f in $(sed -n 's/^FILE=//p' <<<"$out"); do
    [ "$(sql "SELECT count(*) FROM audit_log WHERE action = 'material.sensitive_read' AND details->>'file_id' = '$f'")" -ge 1 ] \
      || fail "issuing a transcript or captions link was not audited as a sensitive read"
  done
  echo "threat-model §9.1 on the preview: none of the transcript's words ($words_n of $words_all, the others there before it) in the database (pg_dump) or any log; the owner's transcript and captions links are audited as sensitive reads and do not pass the edge, signed or not: ok"
fi

# 9. What the AI worker and the feeder log: no title, file name, location or device; event lines with ids and outcomes alone.
ai_logs="$("${CA[@]}" logs --no-color ai-worker ai-models media-feeder 2>&1)"
for planted in "$MARK" "$GPS" "${GPS:1:7}" "مادة" "Test city" "measurement" "speech.mp4"; do
  if grep -qF -- "$planted" <<<"$ai_logs"; then fail "the AI worker, ai-models or the feeder log carries a title, file name, location or device"; fi
done
grep -q 'event done' <<<"$("${CA[@]}" logs --no-color ai-worker 2>&1)" || fail "nothing in the AI worker's log (cannot check it)"
echo "AI worker, ai-models and feeder logs: no title, file name, location or device: ok"

if [ -n "$MEDIA_OUT" ]; then
  python3 - "$MEDIA_OUT/preview-ai-worker.json" "$ai_idle" "$ai_peak" "$ai_s" "$understood" "$PREVIEW_AI_MODEL" "$ai_anon" "$models_peak" "$models_anon" <<'PY'
import datetime, json, os, sys
out, idle, peak, secs, n, model, anon, mpeak, manon = sys.argv[1:10]
now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
mib = lambda b: round(int(b) / 2**20, 1)
json.dump({"schema_version": 1, "tool": "other", "role": "infra", "test_name": "preview-ai-worker", "decision_ref": "ADR 0127; addendum to ADR 0092 (2026-12-12)",
           "started_at": now, "ended_at": now, "result": "pass",
           "device": {"platform": "server", "model": os.environ.get("MEASURE_HOST", "local docker compose")},
           "metrics": {"model": model, "ai_mem_limit_mib": 2560, "ai_cpus": 2, "ai_cpu_shares": 128, "model_resident": False,
                       "ai_idle_mib": mib(idle), "ai_memory_peak_mib": mib(peak), "ai_memory_peak_source": "cgroup memory.peak (with page cache)",
                       "ai_anon_peak_mib_sampled": mib(anon), "originals_understood": int(n),
                       "models_mem_limit_mib": 128, "models_memory_peak_mib_fetching": mib(mpeak), "models_anon_peak_mib_sampled": mib(manon),
                       "feed_to_all_understood_s": int(secs)},
           "notes": "infra/preview/smoke-ai-preview.sh: the AI worker under the preview's limits on a CI runner, on the smoke's synthetic clips (a 6 s tone, a 37 s espeak-ng Arabic voice and, with --media-json, the 60 s measurement clips), with the model the preview runs (pinned by sha256). Not the shared server."},
          open(out, "w"), indent=2)
PY
fi

started="$("${C[@]}" up -d --no-deps media-feeder 2>&1)" || { echo "$started" | tail -5; fail "media-feeder does not start again after the AI checks"; }
echo "AI understanding on the preview: ok"
