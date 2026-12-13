# المسودات الآلية على المعاينة (ADR 0127؛ ملحق ADR 0092 بتاريخ 2026-12-12): جزء من smoke-preview.sh يُقرأ منه بعد
# smoke-ai-preview.sh (يستعمل دواله ومتغيراته: C وCA وHERE وwork وval وfail وff وgen وsql وrx وcgdir وJS_LIB وprobe وMARK وGPS
# وDOMAIN وSUP_EMAIL وSUP_PASSWORD وMEDIA_OUT وmc_image)، ولا يُشغَّل وحده. بمواد اصطناعية وحدها، والنموذج الذي تشغّله المعاينة مثبّتًا بالبصمة.
#   - الأعلام للمعاينة وحدها ثابتة في compose، وmedia-render يصل /internal/media/productions/ ويكتب productions/ وحده.
#   - طرفًا لطرف كما على المعاينة (الموزّع خدمةً، والكنس الآلي في الخادم): مقطع 60 ث 1080p بكلام عربي اصطناعي لمادة عاجلة، من
#     التحقق إلى مسودتين جاهزتين (تقرير إخباري 16:9 وقصة عمودية 9:16)، بزمن كل مرحلة. وطوال ذلك لا تجتمع مهمة فهم ونسخة في الطابورين.
#   - الناتجان يُقرآن عبر الحافة برابط موقّع: المقاس وH.264 yuv420p بنطاق tv وBT.709 وAAC 48 kHz، والمدة كما سجّلها الخادم، والجهارة
#     بقياس ffmpeg: ضمن 1 LU من هدف قائمة القص تحت سقف قمتها، أو أخفض منه وقمتها دون السقف بـ 1 dB على الأكثر (السقف حدّد المستوى؛
#     القمة لا تُرفع لبلوغ الهدف)، وبلا الوسوم المزروعة؛ والغلافان JPEG بمقاسهما بلا EXIF.
#   - التفريغ يمر من مستمع الحافة الداخلي للـBFF وحده (رابط موقّع لدور تعديل)، لا من المستمع العلني.
#   - ذروة media-render وai-worker تحت حديهما، والقياس طرفًا لطرف في --media-json.
# shellcheck shell=bash

# 0. Flags on for the preview alone, and media-render's reach and storage for drafts.
python3 - "$("${C[@]}" ps -q api)" "$("${C[@]}" ps -q media-render)" "$("${C[@]}" ps -q media-worker)" <<'PY' || fail "the draft flags are not as the addendum to ADR 0092 (2026-12-12) says"
import json, subprocess, sys
api, render, worker = (json.loads(subprocess.check_output(["docker", "inspect", i]))[0] for i in sys.argv[1:4])
env = lambda c: dict(e.split("=", 1) for e in c["Config"]["Env"])
a, r, w = env(api), env(render), env(worker)
want = {"PRODUCTION_DRAFTS_ENABLED": (a.get("PRODUCTION_DRAFTS_ENABLED"), "true"), "PRODUCTION_AUTO_ENABLED": (a.get("PRODUCTION_AUTO_ENABLED"), "true"),
        "PRODUCTION_AUTO_TEMPLATES": (a.get("PRODUCTION_AUTO_TEMPLATES"), "news_report,vertical_story"),
        "PRODUCTION_MAX_SOURCE_MS": (a.get("PRODUCTION_MAX_SOURCE_MS"), "600000"), "DEPLOY_STAGE": (a.get("DEPLOY_STAGE"), "trial"),
        "media-render MEDIA_ENABLE_PRODUCTIONS": (r.get("MEDIA_ENABLE_PRODUCTIONS"), "true"), "PRODUCTION_COLOR": (r.get("PRODUCTION_COLOR"), "off"),
        "not on the media worker": (w.get("MEDIA_ENABLE_PRODUCTIONS", "false"), "false")}
bad = [f"{k}: {v[0]!r} (want {v[1]!r})" for k, v in want.items() if v[0] != v[1]]
print("\n".join(bad)); sys.exit(1 if bad else 0)
PY
"${C[@]}" exec -T media-render python - <<'PY' || fail "media-render does not reach /internal/media/productions/ as its address should"
import os, urllib.error, urllib.request, uuid
def status(path, token=None):
    req = urllib.request.Request("http://ph-preview-api:3000" + path, headers={"Authorization": f"Bearer {token}"} if token else {})
    try:
        return urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=10).status
    except urllib.error.HTTPError as err:
        return err.code
t = os.environ["MEDIA_WORKER_TOKEN"]
got = {"production, its token": status(f"/internal/media/productions/{uuid.uuid4()}", t), "production, no token": status(f"/internal/media/productions/{uuid.uuid4()}")}
print(got)
assert got["production, its token"] not in (401, 403) and got["production, no token"] == 404, got
PY
"${CA[@]}" exec -T ai-worker python - <<'PY' || fail "the AI worker reaches /internal/media/productions/"
import os, urllib.error, urllib.request, uuid
req = urllib.request.Request(f"http://ph-preview-api:3000/internal/media/productions/{uuid.uuid4()}", headers={"Authorization": "Bearer " + os.environ["AI_WORKER_TOKEN"]})
try:
    code = urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=10).status
except urllib.error.HTTPError as err:
    code = err.code
assert code == 403, code
PY
proxy_key="$(sql "SELECT storage_key FROM material_files WHERE kind = 'proxy' AND state = 'verified' LIMIT 1")"
ppolicy="$(docker run --rm --network post-history-preview_internal --env-file "$HERE/.env" --entrypoint sh "$mc_image" -c \
  'export MC_HOST_r="http://$S3_RENDER_ACCESS_KEY:$S3_RENDER_SECRET_KEY@minio:9000"; proxy="$1"
mine="${proxy%/proxy-480p.mp4}/productions/00000000-0000-4000-8000-000000000000/news_report-horizontal.mp4"
t() { if echo z | mc --config-dir /tmp/mc "$@" >/dev/null 2>&1; then echo allow; else echo deny; fi; }
echo "write-draft $(t pipe "r/$S3_BUCKET_MEDIA/$mine")"
echo "read-draft $(t cat "r/$S3_BUCKET_MEDIA/$mine")"
echo "write-transcript $(t pipe "r/$S3_BUCKET_MEDIA/${proxy%/proxy-480p.mp4}/transcript.json")"
echo "delete-draft $(t rm "r/$S3_BUCKET_MEDIA/$mine")"' sh "$proxy_key" 2>&1)" || { echo "$ppolicy" | tail -3; fail "could not check media-render's MinIO user for drafts"; }
[ "$(grep -E '^(read|write|delete)-' <<<"$ppolicy" | tr '\n' ' ')" = "write-draft allow read-draft allow write-transcript deny delete-draft deny " ] \
  || { echo "$ppolicy" >&2; fail "media-render's MinIO user for drafts can do more or less than the addendum says"; }
echo "drafts on for the preview alone (API and media-render), media-render reaches /internal/media/productions/ and writes productions/ alone, the AI worker does not: ok"

# 1. End to end as on the preview: the feeder as a service, the API's sweep every 15 s. A 60 s 1080p clip with a synthetic Arabic
# voice for an urgent material (urgent needs no acceptance), from the verified upload to both drafts ready. Every second the two
# queues are read: a render job and an AI job are never in progress at the same moment.
"${C[@]}" up -d --no-deps media-feeder >/dev/null 2>&1 || fail "media-feeder does not start for the drafts"
command -v espeak-ng >/dev/null || [ "${CI:-}" != true ] || fail "espeak-ng is missing on the runner"
if command -v espeak-ng >/dev/null; then
  espeak-ng -v ar -s 140 -w "$work/e2e.wav" "$SPEECH. $SPEECH. $SPEECH" 2>/dev/null || fail "espeak-ng could not speak"
  audio=(-i /out/e2e.wav -filter_complex "[1:a]apad=whole_dur=60[a]" -map 0:v -map "[a]")
else
  audio=(-f lavfi -i "sine=frequency=440:sample_rate=48000:duration=60" -map 0:v -map 1:a)
fi
gen -f lavfi -i "testsrc2=size=1920x1080:rate=30:duration=20,format=yuv420p[a];smptehdbars=size=1920x1080:rate=30:duration=20[b];rgbtestsrc=size=1920x1080:rate=30:duration=20[c];[a][b][c]concat=n=3:v=1:a=0" \
  "${audio[@]}" -t 60 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -b:a 128k \
  -metadata "com.apple.quicktime.model=$MARK-device" -movflags +faststart+use_metadata_tags /out/e2e.mp4 || fail "could not make the end-to-end clip"
# The workers restart below for fresh memory counters, so first the work already queued must finish: the sweep has drafts to make for
# the smoke's earlier accepted materials, and a job cut by a restart stays pending under a gone consumer until media-render reclaims
# it (MEDIA_CLAIM_IDLE_MS, 15 min), holding the AI back all that time.
pend() { rx XINFO GROUPS "$1" 2>/dev/null | paste - - - - - - - - - - - - | awk -v g="$2" '$2 == g {print $6}'; }
settle_deadline=$((SECONDS + 1200)) t_settle=$SECONDS
until [ "$(sql "SELECT (SELECT count(*) FROM production_drafts WHERE state IN ('requested', 'rendering'))
                    + (SELECT count(*) FROM material_renders WHERE state IN ('requested', 'rendering'))")" = 0 ] \
      && [ "$(pend media:renders render)" = 0 ] && [ "$(pend media:events ai)" = 0 ]; do
  [ "$SECONDS" -lt "$settle_deadline" ] || fail "the drafts and renders queued before the end-to-end clip did not finish within 20 min"
  sleep 5
done
echo "queued work before the end-to-end clip done in $((SECONDS - t_settle)) s: $(sql "SELECT count(*) FROM production_drafts WHERE state = 'ready'") drafts ready, nothing pending"
docker restart "$("${C[@]}" ps -q media-render)" "$("${CA[@]}" ps -q ai-worker)" >/dev/null
for _ in $(seq 1 30); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$("${CA[@]}" ps -q ai-worker)")" = healthy ] \
    && [ "$(docker inspect -f '{{.State.Health.Status}}' "$("${C[@]}" ps -q media-render)")" = healthy ] && break
  sleep 2
done
rcg="$(cgdir "$("${C[@]}" ps -q media-render)")" acg="$(cgdir "$("${CA[@]}" ps -q ai-worker)")"
out="$(EMAIL="$(val PREVIEW_REPORTER_EMAIL)" PASSWORD="$(val PREVIEW_REPORTER_PASSWORD)" DOMAIN="$DOMAIN" probe <<<"$JS_LIB
$(cat <<'JS'
const version = JSON.parse((await pub("GET", "/forms/current", bearer)).body).version;
const mat = await pub("POST", "/materials", { ...bearer, "idempotency-key": randomUUID() }, { title: `${process.env.MARK} drafts`,
  material_types: ["report"], governorate: "غزة", city: "Test city", priority: "urgent", display_name: { mode: "network" }, form_version: version, dynamic_fields: {} });
if (mat.status !== 201) die(`an urgent material on public /v1: ${mat.status} ${mat.body.slice(0, 160)}`);
const id = JSON.parse(mat.body).id;
const u = await upload(id, "/clip/e2e.mp4", "e2e.mp4", "video/mp4");
if (u.status !== 201) die(`the end-to-end upload: ${u.status}`);
say(`E2E_MATERIAL=${id}`);
JS
)")" || { echo "$out"; fail "the end-to-end upload"; }
e2e_mid="$(sed -n 's/^E2E_MATERIAL=//p' <<<"$out")"
[[ "$e2e_mid" =~ ^[0-9a-f-]{36}$ ]] || fail "the end-to-end upload printed no material"
: > "$work/queues"
deadline=$((SECONDS + 1500)) ranon=0 aanon=0
# memory.peak counts page cache (the source, the weights), reclaimed at the limit: each worker's own memory is its anonymous memory.
anon_of() { { if [ -n "$1" ]; then cat "$1/memory.stat"; else docker exec "$2" cat /sys/fs/cgroup/memory.stat; fi; } 2>/dev/null \
  | awk '$1 == "anon" { print $2 }' || true; }
# Not rid: smoke-preview.sh's rx() runs redis-cli in the container named by rid.
render_cid="$("${C[@]}" ps -q media-render)" aid2="$("${CA[@]}" ps -q ai-worker)"
while :; do
  a="$(anon_of "$acg" "$aid2")" r="$(anon_of "$rcg" "$render_cid")"
  if [ "${a:-0}" -gt "$aanon" ]; then aanon="$a"; fi
  if [ "${r:-0}" -gt "$ranon" ]; then ranon="$r"; fi
  # pending per group on media:events (ai) and media:renders (render), one line per second
  printf '%s %s %s\n' "$(date +%s)" "$(pend media:events ai)" "$(pend media:renders render)" >> "$work/queues"
  done_n="$(sql "SELECT count(*) FROM production_drafts WHERE material_id = '$e2e_mid' AND trigger = 'auto' AND state IN ('ready', 'failed')")"
  [ "$done_n" = 2 ] && break
  if [ "$SECONDS" -ge "$deadline" ]; then
    sql "SELECT template, state, coalesce(failure_reason, '-') FROM production_drafts WHERE material_id = '$e2e_mid'" >&2
    "${CA[@]}" logs --no-color --tail 15 media-feeder ai-worker media-render >&2
    fail "the two automatic drafts were not done within 25 min of the upload"
  fi
  sleep 1
done
python3 - "$work/queues" <<'PY' || fail "a render job and an AI job were in progress at the same moment, or the queues were not read"
import sys
rows = [l.split() for l in open(sys.argv[1])]
read = [r for r in rows if len(r) == 3 and r[1].isdigit() and r[2].isdigit()]
both = [r for r in read if int(r[1]) > 0 and int(r[2]) > 0]
busy_ai, busy_render = sum(int(r[1]) > 0 for r in read), sum(int(r[2]) > 0 for r in read)
print(f"{len(both)} of {len(read)} one-second samples with both in progress ({len(rows) - len(read)} unread); AI busy in {busy_ai}, render busy in {busy_render}")
# A sample both queues answered is the only evidence: more than a few unread ones, or none busy at all, prove nothing.
sys.exit(1 if both or len(rows) - len(read) > max(2, len(rows) // 100) or not busy_ai or not busy_render else 0)
PY
states="$(sql "SELECT template || ':' || state FROM production_drafts WHERE material_id = '$e2e_mid' AND trigger = 'auto' ORDER BY template")"
[ "$(tr '\n' ' ' <<<"$states")" = "news_report:ready vertical_story:ready " ] \
  || { sql "SELECT template, state, coalesce(failure_reason, '-') FROM production_drafts WHERE material_id = '$e2e_mid'" >&2; fail "the automatic drafts: $states"; }
# The stage times, from the API's own records: verified, light copy, understanding, each draft requested, started, ready.
stages="$(sql "SELECT json_build_object(
  'verified', (SELECT extract(epoch FROM verified_at) FROM material_files WHERE material_id = '$e2e_mid' AND kind = 'original'),
  'proxy', (SELECT extract(epoch FROM p.verified_at) FROM material_files p JOIN material_files o ON o.id = p.derived_from_id WHERE o.material_id = '$e2e_mid' AND p.kind = 'proxy'),
  'understood', (SELECT extract(epoch FROM u.completed_at) FROM material_understandings u WHERE u.material_id = '$e2e_mid'),
  'drafts', (SELECT json_object_agg(template, json_build_object('requested', extract(epoch FROM requested_at), 'started', extract(epoch FROM started_at),
     'ready', extract(epoch FROM completed_at), 'output_ms', output_duration_ms, 'lufs', loudness_i_lufs, 'tp', loudness_tp_dbtp, 'normalized', loudness_normalized,
     'speech', edl->>'speech_source'))
     FROM production_drafts WHERE material_id = '$e2e_mid' AND trigger = 'auto'))")"
rpeak="$(cat "$rcg/memory.peak" 2>/dev/null || docker exec "$("${C[@]}" ps -q media-render)" cat /sys/fs/cgroup/memory.peak)"
apeak="$(cat "$acg/memory.peak" 2>/dev/null || docker exec "$("${CA[@]}" ps -q ai-worker)" cat /sys/fs/cgroup/memory.peak)"
oom_of() { { if [ -n "$1" ]; then cat "$1/memory.events"; else docker exec "$2" cat /sys/fs/cgroup/memory.events; fi; } | awk '$1 == "oom_kill" { print $2 }'; }
[ "$(oom_of "$rcg" "$render_cid")" = 0 ] && [ "$(oom_of "$acg" "$aid2")" = 0 ] || fail "a worker was OOM-killed during the drafts"
[ "$ranon" -gt 0 ] && [ "$aanon" -gt 0 ] || fail "no anonymous memory sample of the workers"
[ "$ranon" -lt $((4096 * 1048576)) ] && [ "$aanon" -lt $((2560 * 1048576)) ] \
  || fail "a worker's own (anonymous) memory reached its limit (media-render $((ranon / 1048576)) MiB, ai-worker $((aanon / 1048576)) MiB)"
python3 - "$stages" <<'PY'
import json, sys
s = json.loads(sys.argv[1]); v = s["verified"]
print(f"verified → light copy {s['proxy'] - v:.0f} s → understood {s['understood'] - v:.0f} s")
for t, d in sorted(s["drafts"].items()):
    print(f"  {t}: requested {d['requested'] - v:.0f} s, started {d['started'] - v:.0f} s, ready {d['ready'] - v:.0f} s after verified; {d['output_ms']} ms, {d['lufs']} LUFS / {d['tp']} dBTP, speech {d['speech']}")
PY
echo "end to end on the preview: both automatic drafts ready, never a render job and an AI job in progress together; anonymous peaks media-render $((ranon / 1048576)) MiB of 4096 and ai-worker $((aanon / 1048576)) MiB of 2560 (memory.peak with page cache $((rpeak / 1048576)) and $((apeak / 1048576)) MiB), no OOM: ok"

# 2. The drafts and covers read as the panel reads them: a signed link from the API (the supervisor, a review role), fetched through
# the edge; then probed here with the media image's ffmpeg, the loudness measured anew.
mkdir -p "$work/drafts" && chmod 777 "$work/drafts"
out="$(EMAIL="$SUP_EMAIL" PASSWORD="$SUP_PASSWORD" DOMAIN="$DOMAIN" MATERIAL="$e2e_mid" docker run --rm -i --network deploy_default \
  -v "$work/drafts:/drafts" -e DOMAIN -e EMAIL -e PASSWORD -e MATERIAL -e MARK --entrypoint node post-history-preview-api:latest --input-type=module - <<<"$JS_LIB
$(cat <<'JS'
import { writeFileSync } from "node:fs";
const list = await pub("GET", `/materials/${process.env.MATERIAL}/production-drafts`, bearer);
if (list.status !== 200) die(`the supervisor's draft list: ${list.status}`);
for (const d of JSON.parse(list.body).items.filter((x) => x.trigger === "auto")) {
  for (const [what, fid, ext] of [["draft", d.file_id, "mp4"], ["cover", d.cover_file_id, "jpg"]]) {
    const l = await pub("GET", `/materials/${process.env.MATERIAL}/files/${fid}/download-url`, bearer);
    if (l.status !== 200) die(`${d.template} ${what} link: ${l.status}`);
    const u = new URL(JSON.parse(l.body).url);
    if (u.host !== host) die(`the ${what} link is not for the preview's own origin`);
    const r = await req("GET", u.pathname + u.search);
    if (r.status !== 200 || !/no-store/.test(r.headers["cache-control"] ?? "")) die(`${d.template} ${what} through the edge: ${r.status} ${r.headers["cache-control"]}`);
    if (r.buf.includes(Buffer.from(process.env.MARK))) die(`${d.template} ${what} carries a planted string`);
    writeFileSync(`/drafts/${d.template}.${ext}`, r.buf);
  }
  const fin = JSON.parse((await pub("GET", `/materials/${process.env.MATERIAL}/production-drafts/${d.id}`, bearer)).body).edl?.finishing ?? {};
  say(`DRAFT ${d.template} ${d.aspect} ${d.output_duration_ms} ${d.loudness?.normalized} ${fin.loudness_target_lufs ?? "-"} ${fin.true_peak_max_dbtp ?? "-"}`);
}
JS
)")" || { echo "$out"; fail "the drafts through the edge"; }
echo "$out" | grep '^DRAFT' > "$work/drafts/list" || fail "no draft was read through the edge"
while read -r _ template aspect out_ms normalized target tp_max; do
  case "$aspect" in horizontal) w=1920 h=1080 ;; *) w=1080 h=1920 ;; esac
  info="$(ff ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,pix_fmt,color_range,color_space,color_primaries,color_transfer,sample_rate:format=duration:format_tags -of json "/out/drafts/$template.mp4")" \
    || fail "ffprobe could not read the $template draft"
  loud="$(ff ffmpeg -hide_banner -nostdin -i "/out/drafts/$template.mp4" -af ebur128=peak=true -f null - 2>&1 | tail -14)"
  python3 - "$info" "$loud" "$w" "$h" "$out_ms" "$normalized" "$MARK" "$target" "$tp_max" "$template" "$work/loudness-cases" <<'PY' || fail "the $template draft is not what ADR 0127 describes"
import json, re, sys
info, loud, w, h, out_ms, normalized, mark = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]), sys.argv[6], sys.argv[7]
target, tp_max, template, cases = float(sys.argv[8]), float(sys.argv[9]), sys.argv[10], sys.argv[11]
d = json.loads(info)
v = [x for x in d["streams"] if x["codec_type"] == "video"]; a = [x for x in d["streams"] if x["codec_type"] == "audio"]
got = {"video": (v[0]["codec_name"], v[0]["width"], v[0]["height"], v[0]["pix_fmt"], v[0].get("color_range"), v[0].get("color_space"),
                 v[0].get("color_primaries"), v[0].get("color_transfer")) if len(v) == 1 else None,
       "audio": (a[0]["codec_name"], a[0]["sample_rate"]) if len(a) == 1 else None,
       "duration": abs(float(d["format"]["duration"]) * 1000 - out_ms) <= 100}
want = {"video": ("h264", w, h, "yuv420p", "tv", "bt709", "bt709", "bt709"), "audio": ("aac", "48000"), "duration": True}
bad = {k: got[k] for k in want if got[k] != want[k]}
if mark in json.dumps(d["format"].get("tags", {})):
    bad["tags"] = "a planted tag"
i = re.search(r"I:\s+(-?[\d.]+) LUFS", loud); tp = re.search(r"Peak:\s+(-?[\d.]+) dBFS", loud)
lufs, peak = float(i.group(1)), float(tp.group(1)) if tp else None
# The coordinator's rule: peaks are never raised to reach the target. Either the integrated loudness is within 1 LU of the EDL's
# target under its true-peak ceiling, or it is quieter because the ceiling set the level (true peak within 1 dB under it).
case = "not normalized (silence or too quiet to measure)"
if normalized == "true":
    if peak is not None and abs(lufs - target) <= 1 and peak <= tp_max:
        case = f"at target ({target} ± 1 LU, true peak ≤ {tp_max})"
    elif peak is not None and lufs < target - 1 and tp_max - 1 <= peak <= tp_max:
        case = f"true-peak limited (under {target} - 1 LU, true peak {tp_max - 1} to {tp_max})"
    else:
        bad["loudness"] = f"{lufs} LUFS, true peak {peak} dBTP (want {target} ± 1 under {tp_max}, or quieter with the true peak {tp_max - 1} to {tp_max})"
print(f"{w}x{h} H.264 BT.709 tv, AAC 48 kHz, {float(d['format']['duration']):.2f} s (API {out_ms} ms), {lufs} LUFS, true peak {peak} dBTP: {case}" if not bad else f"wrong: {bad}")
if not bad:
    with open(cases, "a") as fh:
        fh.write(json.dumps({"template": template, "measured_lufs": lufs, "measured_true_peak_dbtp": peak, "case": case.split(" (")[0]}) + "\n")
sys.exit(1 if bad else 0)
PY
  csize="$(ff ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0:s=x "/out/drafts/$template.jpg")"
  [ "$csize" = "${w}x${h}" ] || fail "the $template cover is $csize (want ${w}x${h})"
  if grep -qa 'Exif' "$work/drafts/$template.jpg"; then fail "the $template cover carries EXIF"; fi
  echo "the $template draft and its ${w}x${h} cover read through the edge: as described, no planted string, no EXIF: ok"
done < "$work/drafts/list"
[ "$(wc -l < "$work/drafts/list")" = 2 ] || fail "not both drafts were read through the edge"

# 3. The transcript reaches the BFF through the edge's internal listener alone (the panel's soundbite words, edit roles only): an
# edit role's signed link answers there; unsigned it is MinIO's refusal; the public listener never passes it (smoke-ai-preview.sh).
tr_file="$(sql "SELECT f.id FROM material_files f JOIN material_files o ON o.id = f.derived_from_id WHERE o.material_id = '$e2e_mid' AND f.kind = 'transcript' AND f.state = 'verified'")"
if [ -n "$tr_file" ]; then
  link="$(EMAIL="$(val PREVIEW_REPORTER_EMAIL)" PASSWORD="$(val PREVIEW_REPORTER_PASSWORD)" DOMAIN="$DOMAIN" MATERIAL="$e2e_mid" CLIP="$tr_file" probe <<<"$JS_LIB
$(cat <<'JS'
const l = await pub("GET", `/materials/${process.env.MATERIAL}/files/${process.env.CLIP}/download-url`, bearer);
if (l.status !== 200) die(`the owner's transcript link: ${l.status}`);
say(`LINK=${JSON.parse(l.body).url}`);
JS
)" | sed -n 's/^LINK=//p')"
  [ -n "$link" ] || fail "no transcript link for its owner"
  out="$(docker run --rm --network post-history-preview_internal -v "$HERE/tls/ca.crt:/ca.crt:ro" -e NODE_EXTRA_CA_CERTS=/ca.crt -e LINK="$link" \
    --entrypoint node post-history-preview-api:latest --input-type=module -e '
const u = new URL(process.env.LINK);
const signed = await fetch(u, { signal: AbortSignal.timeout(5000), redirect: "error" });
const unsigned = await fetch(new URL(u.pathname, u.origin), { signal: AbortSignal.timeout(5000), redirect: "error" });
const body = await signed.text();
const ok = signed.status === 200 && /application\/json/.test(signed.headers.get("content-type") ?? "") && /"start_pts_us"/.test(body)
  && /no-store/.test(signed.headers.get("cache-control") ?? "") && unsigned.status === 403;
console.log(ok ? "ok" : `FAIL signed ${signed.status} ${signed.headers.get("content-type")}, unsigned ${unsigned.status}`);
process.exit(ok ? 0 : 1);')" || { echo "$out"; fail "the transcript through the edge's internal listener"; }
  echo "the transcript reaches the BFF through the edge's internal listener (signed, no-store; unsigned refused by MinIO), never the public one: ok"
else
  echo "(the end-to-end clip has no transcript: the internal listener's transcript path was not exercised here)"
fi

# 4. What media-render logged for the drafts: no title, caption or location text, no planted string.
render_logs="$("${C[@]}" logs --no-color media-render 2>&1)"
for planted in "$MARK" "$GPS" "${GPS:1:7}" "مادة" "Test city" "drafts" "e2e.mp4"; do
  if grep -qF -- "$planted" <<<"$render_logs"; then fail "the media-render log carries a title, file name, location or device"; fi
done
if [ -s "$work/speech-words" ]; then
  while read -r w; do grep -qF -- "$w" <<<"$render_logs" && fail "a transcript word is in the media-render log"; done < "$work/speech-words"
fi
echo "media-render log after the drafts: no title, caption, location or planted string: ok"

if [ -n "$MEDIA_OUT" ]; then
  python3 - "$MEDIA_OUT/preview-autoprod-e2e.json" "$stages" "$rpeak" "$apeak" "$PREVIEW_AI_MODEL" "$total" "$ranon" "$aanon" "$work/loudness-cases" <<'PY'
import datetime, json, os, sys
out, stages, rpeak, apeak, model, limits, ranon, aanon, cases = sys.argv[1:10]
s = json.loads(stages); v = s["verified"]
now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
mib = lambda b: round(int(b) / 2**20, 1)
m = {"clip": "synthetic 60 s 1920x1080 30 fps, espeak-ng Arabic voice", "ai_model": model, "verified_to_proxy_s": round(s["proxy"] - v, 1),
     "verified_to_understood_s": round(s["understood"] - v, 1), "render_memory_peak_mib": mib(rpeak), "ai_memory_peak_mib": mib(apeak),
     "memory_peak_source": "cgroup memory.peak (with page cache)", "render_anon_peak_mib_sampled": mib(ranon), "ai_anon_peak_mib_sampled": mib(aanon),
     "preview_memory_limits_mb": int(limits)}
for t, d in s["drafts"].items():
    m.update({f"{t}__requested_s": round(d["requested"] - v, 1), f"{t}__started_s": round(d["started"] - v, 1),
              f"{t}__ready_s": round(d["ready"] - v, 1), f"{t}__render_s": round(d["ready"] - d["started"], 1),
              f"{t}__output_ms": d["output_ms"], f"{t}__integrated_lufs": d["lufs"], f"{t}__true_peak_dbtp": d["tp"], f"{t}__speech_source": d["speech"]})
if os.path.exists(cases):
    for line in open(cases):
        c = json.loads(line)
        m[f"{c['template']}__loudness_case"] = c["case"]
        m[f"{c['template']}__measured_lufs"] = c["measured_lufs"]
        m[f"{c['template']}__measured_true_peak_dbtp"] = c["measured_true_peak_dbtp"]
json.dump({"schema_version": 1, "tool": "other", "role": "infra", "test_name": "preview-autoprod-e2e", "decision_ref": "ADR 0127; addendum to ADR 0092 (2026-12-12)",
           "started_at": now, "ended_at": now, "result": "pass", "device": {"platform": "server", "model": os.environ.get("MEASURE_HOST", "local docker compose")},
           "metrics": m, "notes": "infra/preview/smoke-autoprod.sh: a verified synthetic upload of an urgent material to both automatic drafts ready, on the preview compose as deployed (the feeder as a service, the API sweep every 15 s, media-render and the AI worker under their limits and never together), on a CI runner with the model the preview runs (pinned by sha256). Not the shared server."},
          open(out, "w"), indent=2)
PY
fi
echo "automatic drafts on the preview: ok"
