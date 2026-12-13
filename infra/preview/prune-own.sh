#!/usr/bin/env bash
# يحرّر القرص مما تملكه المعاينة وحدها على الخادم المشترك (قرار المنسّق 2026-12-12، البند 8؛ ملحق ADR 0092)، من هذا المجلد:
#   ./prune-own.sh                    # تجربة جافة (الافتراضي): ما سيُحذف وحجمه، ولا يُحذف شيء
#   ./prune-own.sh --apply            # يحذف ما تعدّه التجربة الجافة وحده
#   ./prune-own.sh --apply --ids A,B  # ومعه صور قديمة بلا وسم ولا سجل، يسمّيها المنسّق بمعرّفها من قائمة التجربة الجافة
# ما يُعدّ لنا ويُحذف:
# 1. صورة لا تستعملها حاوية (عاملة أو متوقفة)، ووسومها كلها post-history-preview-<الاسم>:<غير latest>، أو بلا وسم (dangling)
#    ومعرّفها في .state/previous-images (يكتبه fetch-images.sh قبل كل docker load) أو تحمل الوسم net.palpost.post-history.preview
#    (يضعه preview-images.yml عند البناء). صورة عليها وسم لمشروع آخر لا تُمس ولو حملت وسمنا.
# 2. حاوية تشغيل يدوي متوقفة لمشروعنا (compose run: الوسمان com.docker.compose.project=post-history-preview وoneoff=True).
# 3. مجلدات مهام (job-*) أقدم من --scratch-age-h ساعة (6 افتراضيًا، فوق أطول مهمة) في حجوم التخزين المؤقت لمشروعنا وحدها.
# وصورة قديمة بلا وسم ولا سجل تطابق بصمة إعداد صورنا (الخادم: WORKDIR /app/apps/api وnode-pg-migrate؛ الويب: next start
# على 3100 في /app؛ العاملان: python -m media_worker أو ai_worker) تُذكر بمعرّفها وبصمتها وحجمها، ولا تُحذف إلا إن سمّاها --ids
# وبقيت تطابق البصمة وبلا وسم وبلا حاوية عند الحذف.
# لا يستعمل أبدًا system/image/volume/container/builder prune ولا rmi -f ولا rm -f، ولا يمس صورة أو حجمًا أو حاوية لمشروع آخر.
# لا بناء على الخادم (الصور من CI)، فلا ذاكرة بناء لنا هنا. الحجم المطبوع للصورة حدّ أعلى (طبقات مشتركة لا تتحرر)، و
# docker system df قبل وبعد هو المقياس. يخرج 1 إن تعذّر حذف شيء مما عدّه.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="${PREVIEW_STATE_DIR:-$HERE/.state}"
PROJECT=post-history-preview
LABEL=net.palpost.post-history.preview
APPLY=0 IDS="" AGE_H=6
while [ $# -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --ids) IDS="${2:-}"; shift 2 ;;
    --scratch-age-h) AGE_H="${2:-}"; shift 2 ;;
    *) echo "usage: $0 [--apply] [--ids ID,ID...] [--scratch-age-h H]" >&2; exit 2 ;;
  esac
done
[[ "$AGE_H" =~ ^[1-9][0-9]*$ ]] || { echo "--scratch-age-h must be a whole number of hours >= 1" >&2; exit 2; }
[[ -z "$IDS" || "$IDS" =~ ^(sha256:)?[0-9a-f]{12,64}(,(sha256:)?[0-9a-f]{12,64})*$ ]] || { echo "--ids: image ids (12 to 64 hex), comma-separated" >&2; exit 2; }
[ -z "$IDS" ] || [ "$APPLY" = 1 ] || echo "(--ids without --apply: dry run, the named ids are checked and listed only)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

echo "== docker system df (before)"
docker system df
echo

# What exists: every image (not the intermediate layers of a build: there is none here) and every container, as JSON.
mapfile -t image_ids < <(docker image ls -q --no-trunc | sort -u)
if [ ${#image_ids[@]} -gt 0 ]; then docker image inspect "${image_ids[@]}" > "$work/images.json"; else echo "[]" > "$work/images.json"; fi
mapfile -t container_ids < <(docker container ls -a -q --no-trunc)
if [ ${#container_ids[@]} -gt 0 ]; then docker container inspect "${container_ids[@]}" > "$work/containers.json"; else echo "[]" > "$work/containers.json"; fi
[ -f "$STATE/previous-images" ] && cp "$STATE/previous-images" "$work/previous" || : > "$work/previous"

# The plan: one tab-separated line per action (rm-container <id> <name>; rmi <ref> <id> <bytes> <reason>; candidate <id> <bytes>
# <fingerprint> <created>), and a summary line. Python reads the JSON; nothing here decides by name alone.
python3 - "$work" "$PROJECT" "$LABEL" "$IDS" > "$work/plan" <<'PY'
import json, re, sys
work, project, label, ids = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
images = json.load(open(f"{work}/images.json"))
containers = json.load(open(f"{work}/containers.json"))
previous = {l.split()[0] for l in open(f"{work}/previous") if l.strip()}
named = [i.removeprefix("sha256:") for i in ids.split(",") if i]
OURS = re.compile(r"^post-history-preview-(api|web|media|render|ai):(.+)$")

def lbl(o):
    return ((o.get("Config") or {}).get("Labels")) or {}

# One-off containers of our project that have stopped: compose run leftovers. Removed first, so their images count as unused.
gone = set()
for c in containers:
    l = lbl(c)
    if l.get("com.docker.compose.project") == project and l.get("com.docker.compose.oneoff") == "True" \
            and c["State"]["Status"] in ("exited", "created", "dead"):
        gone.add(c["Id"])
        print(f"rm-container\t{c['Id']}\t{c['Name'].lstrip('/')}")
used = {c["Image"] for c in containers if c["Id"] not in gone}

def fingerprint(img):
    cfg = img.get("Config") or {}
    cmd = " ".join((cfg.get("Entrypoint") or []) + (cfg.get("Cmd") or []))
    if cfg.get("WorkingDir") == "/app/apps/api" and "node-pg-migrate" in cmd and "dist/main.js" in cmd:
        return "api"
    if cfg.get("WorkingDir") == "/app" and cfg.get("User") == "node" and "next start" in cmd.replace("node_modules/.bin/next", "next") \
            and "3100" in cmd:
        return "web"
    env = cfg.get("Env") or []
    if "PYTHONPATH=/app/src" in env and cmd.startswith("python -m media_worker"):
        return "render" if "renders" in cmd else "media"
    if "PYTHONPATH=/app/src" in env and cmd.startswith("python -m ai_worker"):
        return "ai"
    return None

total = kept = 0
other_dangling = other_bytes = 0
# Untagged images a container still holds (any project, running or stopped): never removable here. Counted, split by whether
# they look like ours, so a large "dangling" total elsewhere is explained.
held_ours = held_ours_bytes = held_others = held_others_bytes = 0
seen_named = set()
for img in images:
    iid, size, tags = img["Id"], int(img.get("Size") or 0), [t for t in (img.get("RepoTags") or []) if t != "<none>:<none>"]
    ours = [t for t in tags if OURS.match(t)]
    match = [n for n in named if iid.removeprefix("sha256:").startswith(n)]
    seen_named.update(match)
    if iid in used:
        if ours or iid in previous or label in lbl(img):
            kept += 1
        elif not tags and fingerprint(img):
            held_ours += 1; held_ours_bytes += size
        elif not tags:
            held_others += 1; held_others_bytes += size
        continue
    if tags:
        # Tagged: ours only when every tag is ours and none is the running "latest".
        if ours and len(ours) == len(tags) and not any(t.endswith(":latest") for t in ours):
            for t in ours:
                print(f"rmi\t{t}\t{iid}\t{size}\told tag")
            total += size
        continue
    # Dangling (no tag at all).
    if iid in previous:
        print(f"rmi\t{iid}\t{iid}\t{size}\treplaced by a later load (fetch-images.sh record)"); total += size
    elif label in lbl(img):
        print(f"rmi\t{iid}\t{iid}\t{size}\tour build label ({lbl(img)[label]})"); total += size
    elif (fp := fingerprint(img)):
        if match:
            print(f"rmi\t{iid}\t{iid}\t{size}\tnamed by --ids, fingerprint {fp}"); total += size
        else:
            print(f"candidate\t{iid}\t{size}\t{fp}\t{img.get('Created', '')[:19]}")
    else:
        other_dangling += 1; other_bytes += size
for n in named:
    if n not in seen_named:
        print(f"refused\t{n}\tno image with this id")
for img in images:
    iid = img["Id"]
    if any(iid.removeprefix("sha256:").startswith(n) for n in named):
        tags = [t for t in (img.get("RepoTags") or []) if t != "<none>:<none>"]
        why = "in use by a container" if iid in used else "has a tag" if tags else None if fingerprint(img) else "not our fingerprint"
        if why:
            print(f"refused\t{iid}\t{why}")
print(f"summary\t{total}\t{kept}\t{other_dangling}\t{other_bytes}\t{held_ours}\t{held_ours_bytes}\t{held_others}\t{held_others_bytes}")
PY

mib() { echo $(( $1 / 1048576 )); }
echo "== Our containers to remove (stopped compose run leftovers)"
awk -F'\t' '$1 == "rm-container" { printf "  %s  %s\n", substr($2, 1, 12), $3; n++ } END { if (!n) print "  none" }' "$work/plan"
echo "== Our images to remove (unused)"
awk -F'\t' '$1 == "rmi" { printf "  %s  %d MiB  %s  (%s)\n", substr($3, 8, 12), $4 / 1048576, ($2 ~ /^sha256:/ ? "<none>" : $2), $5; n++ } END { if (!n) print "  none" }' "$work/plan"
echo "== Old untagged images that look like ours (listed only; pass their ids with --ids to remove them)"
awk -F'\t' '$1 == "candidate" { printf "  %s  %d MiB  %s  created %s\n", substr($2, 8, 12), $3 / 1048576, $4, $5; n++ } END { if (!n) print "  none" }' "$work/plan"
cands="$(awk -F'\t' '$1 == "candidate" { printf "%s%s", (n++ ? "," : ""), substr($2, 8, 12) }' "$work/plan")"
[ -z "$cands" ] || echo "  --ids $cands"
if grep -q '^refused' "$work/plan"; then
  echo "== Ids refused (not removed)"
  awk -F'\t' '$1 == "refused" { printf "  %s  %s\n", substr($2, 1, 19), $3 }' "$work/plan"
fi
read -r _ total kept others others_bytes held_ours held_ours_bytes held_others held_others_bytes < <(grep '^summary' "$work/plan")
echo "== Images: $(mib "$total") MiB at most to free; $kept of ours in use and kept; $others unused untagged images of others untouched ($(mib "$others_bytes") MiB)"
echo "   Untagged images a container still holds (not removable while it exists): $held_ours that look like ours ($(mib "$held_ours_bytes") MiB), $held_others of others ($(mib "$held_others_bytes") MiB)"

# Stale job directories in our scratch volumes, read and removed by a throwaway container of our own image (no network,
# read-only root, no capabilities, the volume's own user). Each volume must carry our compose project label.
scratch_img=""
for i in post-history-preview-media:latest post-history-preview-ai:latest; do
  docker image inspect "$i" >/dev/null 2>&1 && { scratch_img="$i"; break; }
done
echo "== Stale job directories (older than $AGE_H h) in our scratch volumes"
scratch_cmd() {
  local vol="$1" uid="$2" act="$3"
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true --user "$uid:$uid" \
    -v "$vol:/s" --entrypoint sh "$scratch_img" -c \
    'find /s -mindepth 1 -maxdepth 1 -type d -name "job-*" -mmin +"$1" | while read -r d; do
       b=$(du -sb "$d" | cut -f1); [ "$2" = rm ] && rm -rf "$d"; echo "$b"; done' sh "$((AGE_H * 60))" "$act"
}
scratch_bytes=0 scratch_dirs=0
for v in media-scratch:10001 render-scratch:10001 ai-scratch:10002; do
  vol="${PROJECT}_${v%%:*}" uid="${v#*:}"
  if ! docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$vol" 2>/dev/null | grep -qx "$PROJECT"; then
    echo "  $vol: absent"; continue
  fi
  [ -n "$scratch_img" ] || { echo "  $vol: no image of ours to read it with"; continue; }
  sizes="$(scratch_cmd "$vol" "$uid" list)" || { echo "  $vol: could not be read"; continue; }
  n=0 b=0
  for s in $sizes; do n=$((n + 1)); b=$((b + s)); done
  echo "  $vol: $n directories, $(mib "$b") MiB"
  scratch_dirs=$((scratch_dirs + n)) scratch_bytes=$((scratch_bytes + b))
done

if [ "$APPLY" != 1 ]; then
  echo
  echo "dry run: nothing removed (images up to $(mib "$total") MiB, $scratch_dirs stale job directories $(mib "$scratch_bytes") MiB). --apply removes exactly this."
  exit 0
fi

echo
echo "== Removing"
failed=0
while IFS=$'\t' read -r act a b c _; do
  case "$act" in
    rm-container) docker container rm "$a" >/dev/null && echo "  removed container ${b}" || { echo "  ✗ container ${b} not removed"; failed=1; } ;;
    rmi) ref="$a"; [[ "$a" != sha256:* ]] || ref="${a:7:12}"
         docker image rm "$a" >/dev/null && echo "  removed $ref ($(mib "$c") MiB)" || { echo "  ✗ $ref not removed"; failed=1; } ;;
  esac
done < <(grep -E '^(rm-container|rmi)'$'\t' "$work/plan")
for v in media-scratch:10001 render-scratch:10001 ai-scratch:10002; do
  vol="${PROJECT}_${v%%:*}" uid="${v#*:}"
  docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$vol" 2>/dev/null | grep -qx "$PROJECT" || continue
  [ -n "$scratch_img" ] || continue
  out="$(scratch_cmd "$vol" "$uid" rm)" || { echo "  ✗ $vol: stale job directories not removed"; failed=1; continue; }
  n="$(wc -w <<<"$out")"
  [ "$n" = 0 ] || echo "  $vol: $n stale job directories removed"
done
echo
echo "== docker system df (after)"
docker system df
exit "$failed"
