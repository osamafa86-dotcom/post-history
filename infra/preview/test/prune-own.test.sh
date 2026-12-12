#!/usr/bin/env bash
# prune-own.sh على docker مزيّف (لا خادم Docker): يحذف ما للمعاينة وحده، والتجربة الجافة لا تحذف شيئًا، ولا prune أبدًا.
#   infra/preview/test/prune-own.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../prune-own.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
fail() { echo "!! $*" >&2; echo "--- output" >&2; cat "$T/out" >&2 2>/dev/null || true; echo "--- docker calls" >&2; cat "$T/fake/calls" >&2 2>/dev/null || true; exit 1; }

# ---- The fake docker: answers from fixtures, records every call, and fails on anything it does not know. ----
mkdir -p "$T/bin" "$T/fake" "$T/state"
cat > "$T/bin/docker" <<'SH'
#!/usr/bin/env bash
F="$FAKE"
{ printf '%s' "$*" | tr '\n' ' '; echo; } >> "$F/calls"
case "$1 $2" in
  "system df") echo "TYPE TOTAL ACTIVE SIZE RECLAIMABLE"; exit 0 ;;
  "image ls") cat "$F/image-ids"; exit 0 ;;
  "container ls") cat "$F/container-ids"; exit 0 ;;
  "container inspect") cat "$F/containers.json"; exit 0 ;;
  "image inspect")
    shift 2
    if [ "${1:-}" = -f ]; then exit 1; fi
    if [[ "${1:-}" == sha256:* ]]; then cat "$F/images.json"; exit 0; fi
    grep -qx "$1" "$F/tags" && exit 0 || exit 1 ;;
  "volume inspect") v="${*: -1}"; grep -qx "$v" "$F/volumes" && { echo post-history-preview; exit 0; } || exit 1 ;;
  "image rm"|"container rm") grep -qx "$3" "$F/fail" 2>/dev/null && exit 1; exit 0 ;;
  "run --rm")
    vol="$(printf '%s\n' "$@" | sed -n 's#^\(post-history-preview_[a-z-]*\):/s$#\1#p')"
    cat "$F/scratch-$vol" 2>/dev/null; exit 0 ;;
esac
echo "fake docker: unexpected call: $*" >&2
exit 99
SH
chmod +x "$T/bin/docker"
export PATH="$T/bin:$PATH" FAKE="$T/fake" PREVIEW_STATE_DIR="$T/state"

id() { printf 'sha256:%064d' "$1"; }
python3 - "$T/fake" <<'PY'
import json, sys
d = sys.argv[1]
def i(n): return "sha256:%064d" % n
api_cfg = {"WorkingDir": "/app/apps/api", "User": "node",
           "Cmd": ["sh", "-c", "node_modules/.bin/node-pg-migrate up -m migrations && exec node dist/main.js"]}
web_cfg = {"WorkingDir": "/app", "User": "node", "Cmd": ["node_modules/.bin/next", "start", "--hostname", "0.0.0.0", "--port", "3100"]}
media_cfg = {"User": "media", "Env": ["PYTHONPATH=/app/src"], "Entrypoint": ["python", "-m", "media_worker"], "Cmd": ["serve"]}
ai_cfg = {"User": "10002:10002", "Env": ["PYTHONPATH=/app/src"], "Entrypoint": ["python", "-m", "ai_worker"]}
other_cfg = {"WorkingDir": "/srv", "User": "www-data", "Cmd": ["php-fpm"]}
M = 1 << 20
images = [
  # 1 current api, in use; 2 current media, in use
  {"Id": i(1), "RepoTags": ["post-history-preview-api:latest"], "Size": 400 * M, "Config": api_cfg},
  {"Id": i(2), "RepoTags": ["post-history-preview-media:latest"], "Size": 600 * M, "Config": media_cfg},
  # 3 an old tag of ours, unused -> removed
  {"Id": i(3), "RepoTags": ["post-history-preview-web:old"], "Size": 200 * M, "Config": web_cfg},
  # 4 dangling, recorded by fetch-images.sh -> removed
  {"Id": i(4), "RepoTags": [], "Size": 410 * M, "Config": api_cfg},
  # 5 dangling, our build label -> removed
  {"Id": i(5), "RepoTags": [], "Size": 900 * M, "Config": {**ai_cfg, "Labels": {"net.palpost.post-history.preview": "ai"}}},
  # 6 dangling, looks like ours, unrecorded -> candidate only
  {"Id": i(6), "RepoTags": ["<none>:<none>"], "Size": 610 * M, "Config": media_cfg, "Created": "2026-11-01T10:00:00.1Z"},
  # 7 dangling of another project -> untouched, even if named
  {"Id": i(7), "RepoTags": [], "Size": 300 * M, "Config": other_cfg},
  # 8 another project's tagged image -> untouched
  {"Id": i(8), "RepoTags": ["othersite:latest"], "Size": 100 * M, "Config": other_cfg},
  # 9 tagged both ours (old) and another name -> untouched
  {"Id": i(9), "RepoTags": ["post-history-preview-api:x", "someone/api:1"], "Size": 100 * M, "Config": api_cfg},
  # 10 dangling, recorded, but a stopped container of another project uses it -> kept
  {"Id": i(10), "RepoTags": [], "Size": 420 * M, "Config": api_cfg},
  # 11 dangling, recorded, used only by our stopped one-off container -> removed with it
  {"Id": i(11), "RepoTags": [], "Size": 430 * M, "Config": api_cfg},
  # 12 dangling, looks like ours, but a running container of another project uses it -> refused when named
  {"Id": i(12), "RepoTags": [], "Size": 50 * M, "Config": web_cfg},
]
containers = [
  {"Id": "c1", "Name": "/post-history-preview-api-1", "Image": i(1), "State": {"Status": "running"},
   "Config": {"Labels": {"com.docker.compose.project": "post-history-preview", "com.docker.compose.oneoff": "False"}}},
  {"Id": "c2", "Name": "/post-history-preview-media-worker-1", "Image": i(2), "State": {"Status": "running"},
   "Config": {"Labels": {"com.docker.compose.project": "post-history-preview", "com.docker.compose.oneoff": "False"}}},
  {"Id": "c3", "Name": "/othersite-old", "Image": i(10), "State": {"Status": "exited"},
   "Config": {"Labels": {"com.docker.compose.project": "othersite", "com.docker.compose.oneoff": "True"}}},
  {"Id": "c4", "Name": "/post-history-preview-media-feeder-run-1", "Image": i(11), "State": {"Status": "exited"},
   "Config": {"Labels": {"com.docker.compose.project": "post-history-preview", "com.docker.compose.oneoff": "True"}}},
  {"Id": "c5", "Name": "/othersite-web", "Image": i(12), "State": {"Status": "running"}, "Config": {"Labels": {}}},
  # A running one-off of ours is never removed.
  {"Id": "c6", "Name": "/post-history-preview-media-feeder-run-2", "Image": i(1), "State": {"Status": "running"},
   "Config": {"Labels": {"com.docker.compose.project": "post-history-preview", "com.docker.compose.oneoff": "True"}}},
]
json.dump(images, open(f"{d}/images.json", "w"))
json.dump(containers, open(f"{d}/containers.json", "w"))
open(f"{d}/image-ids", "w").write("".join(x["Id"] + "\n" for x in images))
open(f"{d}/container-ids", "w").write("".join(x["Id"] + "\n" for x in containers))
open(f"{d}/tags", "w").write("post-history-preview-media:latest\n")
open(f"{d}/volumes", "w").write("post-history-preview_media-scratch\npost-history-preview_ai-scratch\n")
# Two stale job directories in the media scratch volume (sizes in bytes), none in the AI one.
open(f"{d}/scratch-post-history-preview_media-scratch", "w").write("1048576\n2097152\n")
PY
printf '%s post-history-preview-api 2026-12-01T00:00:00Z\n' "$(id 4)" "$(id 10)" "$(id 11)" > "$T/state/previous-images"

removed() { grep -E '^(image|container) rm ' "$T/fake/calls" | awk '{print $3}' | sort; }

# ---- 1. Dry run (the default): lists, removes nothing. ----
: > "$T/fake/calls"
"$SCRIPT" > "$T/out" 2>&1 || fail "dry run exited non-zero"
[ -z "$(removed)" ] || fail "dry run removed: $(removed | tr '\n' ' ')"
grep -q -- '-scratch.*/s' "$T/fake/calls" || fail "dry run did not read the scratch volumes"
if grep -E '^run ' "$T/fake/calls" | grep -qE ' rm$'; then fail "dry run removed scratch directories"; fi
grep -q "dry run: nothing removed" "$T/out" || fail "dry run did not say so"
grep -q "post-history-preview-web:old" "$T/out" || fail "old tag not listed"
grep -q "  --ids 000000000000" "$T/out" || fail "candidate ids not printed ready for --ids"
grep -q "post-history-preview_media-scratch: 2 directories, 3 MiB" "$T/out" || fail "stale scratch not measured"
grep -q "post-history-preview_render-scratch: absent" "$T/out" || fail "an absent volume not reported"
grep -q "still holds (not removable while it exists): 1 that look like ours (50 MiB), 0 of others (0 MiB)" "$T/out" \
  || fail "untagged images held by containers not counted"
sed 's/^/    /' "$T/out"
echo "dry run: lists what it would remove with sizes, removes nothing: ok"

# ---- 2. --apply: exactly our unused images, our stopped one-off container, our stale job directories. ----
: > "$T/fake/calls"
"$SCRIPT" --apply > "$T/out" 2>&1 || fail "--apply exited non-zero"
want="$(printf '%s\n' c4 post-history-preview-web:old "$(id 4)" "$(id 5)" "$(id 11)" | sort)"
[ "$(removed)" = "$want" ] || fail "--apply removed: $(removed | tr '\n' ' ') (want: $(tr '\n' ' ' <<<"$want"))"
grep -E '^run ' "$T/fake/calls" | grep -q 'post-history-preview_media-scratch:/s.* rm$' || fail "stale media scratch not removed"
grep -E '^run ' "$T/fake/calls" | grep -q -- '--network none --read-only --cap-drop ALL' || fail "scratch container not locked down"
grep -q "docker system df (after)" "$T/out" || fail "no disk usage after"
echo "--apply: removes our unused images (old tag, recorded, labelled), our stopped one-off container and stale job directories, nothing else: ok"

# ---- 3. --ids: a named old image of ours goes; another project's, or one in use, is refused. ----
: > "$T/fake/calls"
"$SCRIPT" --apply --ids "$(id 6 | cut -c8-19),$(id 7 | cut -c8-19),$(id 12 | cut -c8-19),abcdefabcdef" > "$T/out" 2>&1 || fail "--ids exited non-zero"
removed | grep -qx "$(id 6)" || fail "the named candidate was not removed"
for n in 7 12 1 2 8 9 10; do removed | grep -qx "$(id "$n")" && fail "image $n removed"; done
grep -q "$(id 7 | cut -c1-19)  not our fingerprint" "$T/out" || fail "another project's image not refused as such"
grep -q "$(id 12 | cut -c1-19)  in use by a container" "$T/out" || fail "an image in use not refused as such"
grep -q "abcdefabcdef  no image with this id" "$T/out" || fail "an unknown id not reported"
echo "--ids: a named image of ours is removed; another project's, one in use, or an unknown id is refused: ok"

# ---- 4. A removal that fails is reported and the exit is 1. ----
echo "$(id 4)" > "$T/fake/fail"
: > "$T/fake/calls"
if "$SCRIPT" --apply > "$T/out" 2>&1; then fail "a failed removal exited 0"; fi
grep -q "not removed" "$T/out" || fail "a failed removal not reported"
rm -f "$T/fake/fail"
echo "a failed removal is reported and exits 1: ok"

# ---- 5. Never a prune, a forced removal, or another project's volume. ----
if grep -nE '^[^#]*\b(prune|rmi -f|rm -f|--force)\b' "$SCRIPT" | grep -vE 'rm -f[^ ]* "\$work"|rm -rf "\$work"|rm -rf "\$d"'; then
  fail "prune-own.sh has a prune or forced removal"
fi
if grep -qE ' prune|-f$| --force' "$T/fake/calls"; then fail "a prune or forced call was made"; fi
for bad in "--ids x" "--scratch-age-h 0" "--what"; do
  # shellcheck disable=SC2086
  if "$SCRIPT" $bad > /dev/null 2>&1; then fail "bad arguments accepted: $bad"; fi
done
echo "no prune, no forced removal, bad arguments refused: ok"
echo "prune-own tests: ok"
