"""مهمة الفهم الآلي لحدث `upload.verified` (ADR 0020، 0026، 0065، 0127).

1. حدث لأصل (`kind=original`) أو ملاحظة صوتية (`kind=voice_note`) متحقق منهما، وفيه `material_id` و`file_id`؛ غيره يُتجاهل.
   العلمان `AI_ENABLE_TRANSCRIPT` و`AI_ENABLE_SHOTS` مطفآن معًا ← يُتجاهل (وللملاحظة الصوتية التفريغ وحده).
2. المصدر ما صنعه عامل الوسائط من الملف نفسه: النسخة الخفيفة للأصل (`derived/<material_id>/<file_id>/proxy-480p.mp4`)،
   وصوت 16 kHz للملاحظة الصوتية (`audio-16k.m4a`، ولا لقطات لها).
   قد يصل الحدث قبلها، أو لا تُصنع أصلًا (مادة أرسل هاتفها نسخته). غيابها `SourceNotReady` بلا انتظار هنا: الخدمة
   تؤجل الحدث في `ai:retry` دون أن تحجب غيره، ثم تسجّل التعذّر في `ai:dead` بعد `AI_SOURCE_WAIT_S`.
3. **التفريغ** (`AI_ENABLE_TRANSCRIPT`): إن وُجد ملفاه من تسليم سابق فلا تفريغ ثانٍ: يُقرآن ويُسجَّلان كما هما، فيتساوى أثر
   التكرار ولا يتعارض ناتج نموذج غير حتمي مع ما سُجّل. وإلا يُفرَّغ ويُكتب `transcript.json` و`transcript.vtt` ويُسجَّلان.
   أصل بلا صوت (`NoAudioError`) لا يوقف المهمة: حالته `no_audio` واللقطات تُكشف. التفريغ مطفأ ← `disabled`.
4. **اللقطات وجودتها** (`AI_ENABLE_SHOTS`، للأصل وحده): `shots.json` v2 و`shot_list.json` يُكتبان ويُسجَّلان (`shots`
   و`shot_list`)، أو يُعاد استعمالهما إن كانا من تسليم سابق بالصيغة الحالية. فشل الكشف غير مانع: الحالة `failed`.
5. **البلاغ** (`AI_ENABLE_UNDERSTANDING_REPORT`، مطفأ افتراضيًا): `POST /internal/media/files/{file_id}/understanding`
   بالحالتين، فيكتب الخادم `ai.draft_ready` ويبني المسودة الآلية بشروطها. لا يُفعَّل قبل أن يقبل الخادم النقطة: الرد
   404 يعزل العامل بعد التراجع (`config_error`).

المادة لا تُعدَّل ولا يُنشر شيء: كل ما يكتبه العامل مسودة. السجل معرّفات ونتائج فقط، لا نص التفريغ.
النموذج مقيم في الذاكرة افتراضيًا (`AI_MODEL_RESIDENT`)؛ وغير المقيم يُحمَّل لكل مهمة تفريغ ويُحرَّر بعدها.
"""

from __future__ import annotations

import ctypes
import gc
import hashlib
import json
import logging
import shutil
import tempfile
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from .api import ApiConflict, ApiRejected
from . import quality as quality_mod
from . import shot_list as shot_list_mod
from . import shots as shots_mod
from .captions import Segment, build_cues, to_json, to_webvtt
from .storage import DERIVED_PREFIX, ObjectMissing
from .transcribe import NoAudioError, Transcript, video_timing

log = logging.getLogger("ai_worker.jobs")

EVENT = "upload.verified"
JSON_MIME = "application/json"
VTT_MIME = "text/vtt"


class SourceNotReady(RuntimeError):
    """لا مصدر للتفريغ بعد (النسخة الخفيفة لم تُرفع): يُؤجَّل الحدث ولا يُعاد فورًا."""


class Storage(Protocol):
    def head(self, bucket: str, key: str) -> int: ...
    def read(self, bucket: str, key: str) -> Iterable[bytes]: ...
    def put_file(self, bucket: str, key: str, path: Path, sha256_hex: str, content_type: str) -> None: ...


class Api(Protocol):
    def add_derivative(self, file_id: str, body: dict) -> dict: ...

    def report_understanding(self, file_id: str, body: dict) -> None: ...


class Engine(Protocol):
    describe: dict

    def transcribe(self, path: Path) -> Transcript: ...


def _prefix(material_id: str, file_id: str) -> str:
    return f"{DERIVED_PREFIX}{material_id}/{file_id}/"


def proxy_key(material_id: str, file_id: str) -> str:
    return _prefix(material_id, file_id) + "proxy-480p.mp4"


def audio_key(material_id: str, file_id: str) -> str:
    """صوت الملاحظة الصوتية 16 kHz من عامل الوسائط: مصدر تفريغها، فلا نسخة خفيفة لها."""
    return _prefix(material_id, file_id) + "audio-16k.m4a"


def transcript_key(material_id: str, file_id: str) -> str:
    return _prefix(material_id, file_id) + "transcript.json"


def captions_key(material_id: str, file_id: str) -> str:
    return _prefix(material_id, file_id) + "transcript.vtt"


def shots_key(material_id: str, file_id: str) -> str:
    return _prefix(material_id, file_id) + "shots.json"


def shot_list_key(material_id: str, file_id: str) -> str:
    return _prefix(material_id, file_id) + "shot_list.json"


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def _download(storage: Storage, bucket: str, key: str, dst: Path) -> None:
    with open(dst, "wb") as fh:
        for chunk in storage.read(bucket, key):
            fh.write(chunk)


def release_memory() -> None:
    """بعد تحرير النموذج: جمع المهملات ثم إعادة ما حرّرته glibc إلى النظام، فتنزل الذاكرة المقيمة فعلًا (أفضل جهد)."""
    gc.collect()
    try:
        ctypes.CDLL(None).malloc_trim(0)  # رموز العملية نفسها، ومنها مكتبة C
    except (OSError, AttributeError):
        pass


@dataclass
class Jobs:
    api: Api
    storage: Storage
    engine: Engine | None
    bucket: str
    scratch: Path
    enabled: bool = False
    weights: dict = field(default_factory=dict)
    # كشف اللقطات وجودتها (AI_ENABLE_SHOTS): shots.json وshot_list.json يُكتبان ويُسجَّلان. غير مانع: فشله لا يُفشل التفريغ.
    shots_enabled: bool = False
    detect: Callable[..., tuple[list, dict]] = shots_mod.detect_shots
    # تقييم الجودة يُضاف إلى shots.json، وفشله لا يمنع اللقطات
    signals: Callable[[Path], quality_mod.Signals] = quality_mod.read_signals
    # بلاغ اكتمال الفهم إلى الخادم (AI_ENABLE_UNDERSTANDING_REPORT): مطفأ حتى يقبل الخادم النقطة
    report_enabled: bool = False
    # النموذج غير المقيم (AI_MODEL_RESIDENT=false): يُبنى بهذا لكل مهمة تفريغ ويُحرَّر بعدها
    engine_factory: Callable[[], Engine] | None = None
    resident: bool = True
    timing: Callable[[Path], tuple[float, int]] = video_timing
    # آخر مهمة أُنجزت: أزمنة للقياس (bench/transcribe_bench.py)، لا تُسجَّل
    last_timing: dict = field(default_factory=dict)

    def handle(self, event: dict) -> str:
        if event.get("type") != EVENT:
            return "ignored"
        p = event.get("payload") or {}
        material_id, file_id = p.get("material_id"), p.get("file_id")
        kind = p.get("kind")
        if kind not in ("original", "voice_note") or not material_id or not file_id:
            return "ignored"
        if not self.enabled and not (self.shots_enabled and kind == "original"):
            return "ignored:disabled"
        job = Path(tempfile.mkdtemp(prefix="job-", dir=self.scratch))
        try:
            return self._run(job, material_id, file_id, kind)
        finally:
            shutil.rmtree(job, ignore_errors=True)
            self._release()

    def _run(self, job: Path, material_id: str, file_id: str, kind: str) -> str:
        original = kind == "original"
        jkey, vkey = transcript_key(material_id, file_id), captions_key(material_id, file_id)
        src: Path | None = None
        segments: list[Segment] | None = None
        start_pts_us: int | None = None
        duration_ms: int | None = None
        if not self.enabled:
            transcript, out = "disabled", "transcript-off"
        elif self._exists(jkey) and self._exists(vkey):
            json_path, vtt_path = job / "transcript.json", job / "transcript.vtt"
            _download(self.storage, self.bucket, jkey, json_path)
            _download(self.storage, self.bucket, vkey, vtt_path)
            duration_ms, start_pts_us = self._timing_from_json(json_path)
            segments = _segments_from_json(json_path)
            transcript = "ready"
            out = "reused" + self._register_all(file_id, jkey, json_path, vkey, vtt_path, duration_ms, start_pts_us)
        else:
            # الأصل المرئي يُفرَّغ من نسخته الخفيفة، والملاحظة الصوتية من صوتها 16 kHz
            skey = proxy_key(material_id, file_id) if original else audio_key(material_id, file_id)
            if not self._exists(skey):
                raise SourceNotReady(f"no {'proxy' if original else '16k audio'} to transcribe yet")
            src = job / skey.rsplit("/", 1)[1]
            _download(self.storage, self.bucket, skey, src)
            try:
                result = self._transcribe(src)
            except NoAudioError:
                if not original:
                    raise  # ملاحظة صوتية بلا صوت: لا شيء غير التفريغ فيها (الخدمة: skip:no-audio)
                transcript, out = "no_audio", "no-audio"
            else:
                json_path, vtt_path = job / "transcript.json", job / "transcript.vtt"
                source = {"file_id": file_id, "from": src.name}
                json_path.write_text(to_json(result.segments, duration_s=result.timing.duration_s,
                                             start_pts_us=result.timing.start_pts_us,
                                             engine={**self.engine_describe, **self.weights}, source=source),
                                     encoding="utf-8")
                vtt_path.write_text(to_webvtt(build_cues(result.segments)), encoding="utf-8")
                # الترجمة أولًا ثم المسودة: وجود transcript.json يعني أن الملفين رُفعا (الخطوة 3 تشترطهما معًا)
                self.storage.put_file(self.bucket, vkey, vtt_path, _sha256(vtt_path), VTT_MIME)
                self.storage.put_file(self.bucket, jkey, json_path, _sha256(json_path), JSON_MIME)
                duration_ms = max(1, round(result.timing.duration_s * 1000))
                start_pts_us = result.timing.start_pts_us
                segments = result.segments
                transcript = "ready"
                out = "transcribed" + self._register_all(file_id, jkey, json_path, vkey, vtt_path, duration_ms,
                                                         start_pts_us)
        if not original or not self.shots_enabled:
            return out
        shots_state, shots_out = self._understand_shots(job, material_id, file_id, src, segments, start_pts_us,
                                                        duration_ms)
        out += shots_out
        if self.report_enabled:
            out += self._report(file_id, transcript, shots_state)
        return out

    @property
    def engine_describe(self) -> dict:
        return dict(self.engine.describe) if self.engine is not None else {}

    def _transcribe(self, src: Path) -> Transcript:
        load_s = 0.0
        if self.engine is None:
            if self.engine_factory is None:
                raise RuntimeError("no transcription engine")
            t0 = time.perf_counter()
            self.engine = self.engine_factory()
            load_s = time.perf_counter() - t0
        t0 = time.perf_counter()
        result = self.engine.transcribe(src)
        self.last_timing = {"load_s": load_s, "decode_s": result.decode_s, "transcribe_s": result.transcribe_s,
                            "duration_s": result.timing.duration_s, "job_s": time.perf_counter() - t0}
        return result

    def _release(self) -> None:
        """النموذج غير المقيم يُحرَّر بعد كل مهمة: تُسقط المراجع إليه ثم تُعاد ذاكرته."""
        if not self.resident and self.engine is not None:
            self.engine = None
            release_memory()

    def _understand_shots(self, job: Path, material_id: str, file_id: str, src: Path | None,
                          segments: list[Segment] | None, start_pts_us: int | None,
                          duration_ms: int | None) -> tuple[str, str]:
        skey, lkey = shots_key(material_id, file_id), shot_list_key(material_id, file_id)
        spath, lpath = job / "shots.json", job / "shot_list.json"
        reused = False
        if self._exists(skey) and self._exists(lkey):
            _download(self.storage, self.bucket, skey, spath)
            reused = _format_version(spath) == shots_mod.FORMAT_VERSION
        if reused:
            _download(self.storage, self.bucket, lkey, lpath)
        if src is None and not (reused and start_pts_us is not None):
            # النسخة الخفيفة للكشف، أو لتوقيت الأصل حين لا تفريغ يحمله
            pkey = proxy_key(material_id, file_id)
            if not self._exists(pkey):
                raise SourceNotReady("no proxy for shot detection yet")
            src = job / "proxy-480p.mp4"
            _download(self.storage, self.bucket, pkey, src)
        if start_pts_us is None or duration_ms is None:
            assert src is not None
            duration_s, start_pts_us = self.timing(src)
            duration_ms = max(1, round(duration_s * 1000))
        if not reused:
            assert src is not None
            try:
                found, stats = self.detect(src, origin_s=start_pts_us / 1e6)
                quality = self._quality(file_id, src, found, start_pts_us)
                source = {"file_id": file_id, "from": "proxy-480p.mp4"}
                spath.write_text(shots_mod.to_json(found, segments, source=source, stats=stats, quality=quality),
                                 encoding="utf-8")
                # قائمة اللقطات (ADR 0026): مقتطف الكلام من التفريغ إن وُجد
                lpath.write_text(shot_list_mod.to_json(found, segments, source=source), encoding="utf-8")
                self.storage.put_file(self.bucket, skey, spath, _sha256(spath), JSON_MIME)
                self.storage.put_file(self.bucket, lkey, lpath, _sha256(lpath), JSON_MIME)
            except Exception as err:  # noqa: BLE001 (خطوة غير مانعة)
                log.warning("shot detection skipped file=%s error=%s", file_id, type(err).__name__)
                return "failed", "+shots-failed"
        out = "+shots-reused" if reused else "+shots"
        ok = True
        for kind, key, path in (("shots", skey, spath), ("shot_list", lkey, lpath)):
            registered = self._register(file_id, kind, key, path, JSON_MIME, "json", duration_ms, start_pts_us)
            ok = ok and (registered or kind != "shots")
            out += "" if registered else f"+{kind}-unregistered"
        return ("ready" if ok else "failed"), out

    def _report(self, file_id: str, transcript: str, shots: str) -> str:
        try:
            self.api.report_understanding(file_id, {"transcript": transcript, "shots": shots})
        except (ApiRejected, ApiConflict) as err:
            # 409: الملف ليس أصلًا متحققًا؛ 422: جسم لم يقبله العقد. نهائي، والملفات في مكانها
            log.warning("understanding not reported file=%s error=%s", file_id, type(err).__name__)
            return "+report-refused"
        return "+reported"

    def _quality(self, file_id: str, src: Path, found: list, start_pts_us: int):
        try:
            sig = self.signals(src)
            return quality_mod.assess(found, sig, origin_s=start_pts_us / 1e6) if sig.times else None
        except Exception as err:  # noqa: BLE001 (خطوة غير مانعة)
            log.warning("quality assessment skipped file=%s error=%s", file_id, type(err).__name__)
            return None

    def _exists(self, key: str) -> bool:
        try:
            self.storage.head(self.bucket, key)
            return True
        except ObjectMissing:
            return False

    @staticmethod
    def _timing_from_json(path: Path) -> tuple[int, int]:
        doc = json.loads(path.read_text(encoding="utf-8"))
        return max(1, round(float(doc["duration_s"]) * 1000)), int(doc["start_pts_us"])

    def _register(self, file_id: str, kind: str, key: str, path: Path, mime: str, container: str,
                  duration_ms: int, start_pts_us: int) -> bool:
        body = {"kind": kind, "storage_key": key, "sha256": _sha256(path), "size_bytes": path.stat().st_size,
                "mime_type": mime,
                "technical": {"duration_ms": duration_ms, "start_pts_us": start_pts_us, "container": container}}
        try:
            self.api.add_derivative(file_id, body)
            return True
        except (ApiRejected, ApiConflict) as err:
            # 422 قبل أن يقبل العقد النوع، أو 409 لمشتق مختلف: الملفات في مكانها، ولا إعادة تلقائية
            log.warning("derivative not registered kind=%s file=%s error=%s", kind, file_id, type(err).__name__)
            return False

    def _register_all(self, file_id: str, jkey: str, json_path: Path, vkey: str, vtt_path: Path,
                      duration_ms: int, start_pts_us: int) -> str:
        out = ""
        for kind, key, path, mime, container in (("transcript", jkey, json_path, JSON_MIME, "json"),
                                                 ("captions", vkey, vtt_path, VTT_MIME, "webvtt")):
            ok = self._register(file_id, kind, key, path, mime, container, duration_ms, start_pts_us)
            out += f"+{kind}" if ok else f"+{kind}-unregistered"
        return out


def _format_version(path: Path) -> int | None:
    try:
        return int(json.loads(path.read_text(encoding="utf-8")).get("format_version"))
    except (ValueError, TypeError, AttributeError):
        return None


def _segments_from_json(path: Path) -> list[Segment]:
    """مقاطع transcript.json (بعد حذف الفارغة عند الكتابة) لربط اللقطات بها عند إعادة الاستعمال."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    return [Segment(float(s["start"]), float(s["end"]), s["text"], ()) for s in doc["segments"]]
