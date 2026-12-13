"""قياس النموذج المقيم وغير المقيم (`AI_MODEL_RESIDENT`، ADR 0127): زمن التحميل البارد لكل مهمة، والذاكرة المقيمة في
الخمول بكل قيمة، وذروتها أثناء مهمة فهم كاملة (تفريغ ولقطات وجودة) على مقطع اصطناعي مدته دقيقتان. النتيجة بمخطط
measurement.json.

    python bench/model_memory_bench.py make-clip <out.mp4> [seconds]   # كلام عربي اصطناعي (espeak-ng) وصورة اختبار، كالنسخة الخفيفة
    AI_MODELS_DIR=… AI_CPU_THREADS=2 python bench/model_memory_bench.py run <clip.mp4> true|false > result.json

`run` يشغّل مسار المهمة نفسه (`Jobs.handle`) مرتين على تخزين في الذاكرة وخادم وهمي، بلا شبكة. الذاكرة من
`/proc/self/status` للعملية (VmRSS للحظة، وVmHWM للذروة منذ بدئها). لا نص تفريغ في الناتج.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import platform
import random
import subprocess
import sys
import tempfile
import time
from pathlib import Path

MATERIAL = "a0000000-0000-4000-8000-0000000000b1"
FILE = "f0000000-0000-4000-8000-0000000000b1"
BUCKET = "media"
READ_CHUNK = 1 << 20
# جمل عامة لا تشير إلى أحد
WORDS = ("وصل الوفد إلى المدينة صباح اليوم وقال المتحدث إن الاجتماع سيعقد غدا في القاعة الكبرى بحضور ممثلين عن "
         "الجهات المعنية وأكد أن العمل مستمر حتى نهاية الأسبوع المقبل").split()


def now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def status_mb(key: str) -> float:
    for line in Path("/proc/self/status").read_text().splitlines():
        if line.startswith(key + ":"):
            return round(int(line.split()[1]) / 1024, 1)
    raise KeyError(key)


def make_clip(out: str, seconds: str = "120") -> None:
    rng = random.Random(7)
    sentences = [" ".join(rng.choice(WORDS) for _ in range(rng.randint(5, 12))) for _ in range(80)]
    with tempfile.TemporaryDirectory() as d:
        wav = Path(d) / "speech.wav"
        # «.» بين الجمل وقفة، و-g فجوة بين الكلمات (بوحدة 10 ms)
        subprocess.run(["espeak-ng", "-v", "ar", "-s", "150", "-g", "4", "-w", str(wav), ". ".join(sentences)], check=True)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=854x480:rate=30", "-i", str(wav),
                        "-t", seconds, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", "veryfast",
                        "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "1", "-ar", "48000", "-map_metadata", "-1",
                        "-shortest", out], check=True)


class MemStorage:
    def __init__(self, proxy: bytes, key: str) -> None:
        self.objects = {(BUCKET, key): proxy}

    def head(self, bucket, name):
        from ai_worker.storage import ObjectMissing

        if (bucket, name) not in self.objects:
            raise ObjectMissing("missing")
        return len(self.objects[(bucket, name)])

    def read(self, bucket, name):
        data = self.objects[(bucket, name)]
        for i in range(0, len(data), READ_CHUNK):
            yield data[i:i + READ_CHUNK]

    def put_file(self, bucket, name, path, sha256_hex, content_type):
        data = Path(path).read_bytes()
        assert hashlib.sha256(data).hexdigest() == sha256_hex
        self.objects[(bucket, name)] = data


class Api:
    def add_derivative(self, file_id, body):
        return {}

    def report_understanding(self, file_id, body):
        self.last = body


def run(clip: str, resident: str) -> None:
    from ai_worker.jobs import Jobs, proxy_key
    from ai_worker.transcribe import FasterWhisperEngine

    started = now()
    model = os.environ.get("AI_MODEL", "faster-whisper-large-v3-turbo")
    threads = int(os.environ.get("AI_CPU_THREADS", 0))
    model_dir = Path(os.environ.get("AI_MODELS_DIR", "/models")) / model
    is_resident = resident == "true"
    proxy = Path(clip).read_bytes()
    event = {"type": "upload.verified", "payload": {"material_id": MATERIAL, "file_id": FILE, "kind": "original"}}

    def factory():
        return FasterWhisperEngine(model_dir, cpu_threads=threads)

    base_rss = status_mb("VmRSS")
    metrics: dict = {"rss_base_mb": base_rss}
    engine, load_at_start = None, 0.0
    if is_resident:
        t0 = time.perf_counter()
        engine = factory()
        load_at_start = time.perf_counter() - t0
        metrics.update({"load_at_start_s": round(load_at_start, 2), "rss_idle_loaded_mb": status_mb("VmRSS")})
    with tempfile.TemporaryDirectory() as scratch:
        api = Api()
        jobs = Jobs(api, MemStorage(proxy, proxy_key(MATERIAL, FILE)), engine, BUCKET, Path(scratch), enabled=True,
                    shots_enabled=True, report_enabled=True, engine_factory=factory, resident=is_resident)
        for n in (1, 2):
            # تخزين جديد في كل مهمة: لا إعادة استعمال، فيُفرَّغ المقطع ثانية
            jobs.storage = MemStorage(proxy, proxy_key(MATERIAL, FILE))
            t0 = time.perf_counter()
            outcome = jobs.handle(event)
            took = time.perf_counter() - t0
            assert outcome.endswith("+reported") and api.last == {"transcript": "ready", "shots": "ready"}, outcome
            metrics.update({f"job{n}_s": round(took, 2), f"job{n}_load_s": round(jobs.last_timing["load_s"], 2),
                            f"job{n}_transcribe_s": round(jobs.last_timing["transcribe_s"], 2),
                            f"rss_idle_after_job{n}_mb": status_mb("VmRSS")})
            time.sleep(1)
    metrics["rss_peak_mb"] = status_mb("VmHWM")
    threshold = os.environ.get("MALLOC_MMAP_THRESHOLD_")
    metrics.update({"audio_s": 120, "cpu_threads": threads or "auto", "model_resident": is_resident,
                    "malloc_mmap_threshold": threshold or "glibc default (dynamic)",
                    "within_2560_mb": metrics["rss_peak_mb"] <= 2560, "network": "none in the measured steps"})
    doc = {
        "schema_version": 1, "tool": "asr-bench", "role": "ai",
        "test_name": f"ai-worker-model-resident-{resident}-2min" + ("" if threshold else "-glibc-default"),
        "started_at": started, "ended_at": now(), "result": "info",
        "device": {"platform": "server", "model": f"{os.environ.get('BENCH_CPU_MODEL', platform.processor())}, "
                                                  f"{os.environ.get('BENCH_CPUS', '?')} CPU (taskset), CPU only",
                   "os_version": platform.platform()},
        "upload_path": "n/a",
        "file": {"duration_s": 120, "codec": "h264 854x480 30 fps + aac 48 kHz mono (synthetic, like proxy-480p)"},
        "provider": f"local: faster-whisper {model} (int8, vad silero) + shots and quality v2",
        "cost_usd": 0,
        "metrics": metrics,
        "notes": ("Two full understanding jobs (transcript, shots, quality v2, registration and report against in-memory "
                  "fakes) in one process on a 2-minute synthetic clip: espeak-ng Arabic speech from generic sentences "
                  "over an FFmpeg test pattern. With AI_MODEL_RESIDENT=false the model is built at the start of each job "
                  "and released after it (references dropped, gc, malloc_trim). MALLOC_MMAP_THRESHOLD_ as in the image, or the glibc "
                  "default when the test name says so. Memory is the process RSS (VmRSS) and its "
                  "peak since start (VmHWM), not a cgroup reading; the host page cache holds the weights after the first "
                  "read, so job 2's load is a warm-cache load. Not run in the hardened container on this host (no Docker)."),
    }
    print(json.dumps(doc, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    if sys.argv[1] == "make-clip":
        make_clip(sys.argv[2], *(sys.argv[3:4]))
    else:
        run(sys.argv[2], sys.argv[3])
