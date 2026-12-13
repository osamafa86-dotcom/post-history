import json

import pytest
from fakes import BUCKET, FILE, MATERIAL, FakeApi, FakeEngine, FakeStorage, verified_event

from ai_worker.jobs import Jobs, SourceNotReady, captions_key, proxy_key, transcript_key
from ai_worker.storage import S3Storage


def make(tmp_path, *, enabled=True, api=None, engine=None, with_proxy=True, **kw):
    storage = FakeStorage()
    if with_proxy:
        storage.objects[(BUCKET, proxy_key(MATERIAL, FILE))] = b"\x00" * 2048
    kw.setdefault("timing", lambda path: (12.5, 40000))  # the proxy here is not a real file
    jobs = Jobs(api or FakeApi(), storage, engine if engine is not None else FakeEngine(), BUCKET, tmp_path,
                enabled=enabled, weights={"model": "m", "weights_sha256": "ab" * 32}, **kw)
    return jobs, storage, None


@pytest.mark.parametrize("event", [
    {"type": "upload.original_received", "payload": {"material_id": MATERIAL, "file_id": FILE, "kind": "original"}},
    verified_event(kind="proxy"),
    verified_event(kind="export"),
    verified_event(file_id=None),
])
def test_ignores_everything_but_a_verified_original_or_voice_note(tmp_path, event):
    jobs, storage, _ = make(tmp_path)
    assert jobs.handle(event) == "ignored"
    assert storage.puts == [] and jobs.engine.calls == 0


def test_flag_off_does_nothing(tmp_path):
    jobs, storage, _ = make(tmp_path, enabled=False)
    assert jobs.handle(verified_event()) == "ignored:disabled"
    assert storage.puts == [] and storage.heads == 0


def test_transcribes_the_proxy_and_registers_two_drafts(tmp_path):
    api = FakeApi()
    jobs, storage, _ = make(tmp_path, api=api, engine=FakeEngine(start_pts_us=40000))
    assert jobs.handle(verified_event()) == "transcribed+transcript+captions"
    keys = [(k, mime) for _, k, mime in storage.puts]
    assert keys == [(captions_key(MATERIAL, FILE), "text/vtt"), (transcript_key(MATERIAL, FILE), "application/json")]
    t, c = api.derivatives[(FILE, "transcript")], api.derivatives[(FILE, "captions")]
    assert t["technical"] == {"duration_ms": 12500, "start_pts_us": 40000, "container": "json"}
    assert c["mime_type"] == "text/vtt" and c["technical"]["container"] == "webvtt"
    doc = json.loads(storage.objects[(BUCKET, transcript_key(MATERIAL, FILE))])
    assert doc["status"] == "draft" and doc["engine"]["weights_sha256"] == "ab" * 32
    assert doc["source"] == {"file_id": FILE, "from": "proxy-480p.mp4"}
    assert list(tmp_path.iterdir()) == []  # the job directory and its copy of the proxy are gone


def test_redelivery_reuses_uploaded_files_without_a_second_transcription(tmp_path):
    api = FakeApi()
    jobs, storage, _ = make(tmp_path, api=api)
    jobs.handle(verified_event())
    puts = list(storage.puts)
    assert jobs.handle(verified_event()) == "reused+transcript+captions"
    assert jobs.engine.calls == 1 and storage.puts == puts and api.calls == 4


def test_missing_proxy_is_reported_at_once_without_blocking(tmp_path):
    # a phone-sent proxy means the media worker never writes proxy-480p.mp4 (#110 review): no wait in the job,
    # the service parks the event in ai:retry instead
    jobs, storage, _ = make(tmp_path, with_proxy=False)
    with pytest.raises(SourceNotReady):
        jobs.handle(verified_event())
    assert jobs.engine.calls == 0 and storage.puts == [] and storage.heads == 2  # transcript.json, then the proxy


def test_proxy_uploaded_after_a_first_attempt_is_used(tmp_path):
    jobs, storage, _ = make(tmp_path, with_proxy=False)
    with pytest.raises(SourceNotReady):
        jobs.handle(verified_event())
    storage.objects[(BUCKET, proxy_key(MATERIAL, FILE))] = b"\x00"
    assert jobs.handle(verified_event()).startswith("transcribed")


def test_kind_not_yet_in_the_contract_leaves_files_unregistered(tmp_path):
    jobs, storage, _ = make(tmp_path, api=FakeApi(reject_kinds=("transcript", "captions")))
    assert jobs.handle(verified_event()) == "transcribed+transcript-unregistered+captions-unregistered"
    assert len(storage.puts) == 2


def test_storage_client_writes_only_transcript_files(tmp_path):
    s3 = S3Storage("http://minio:9000", "auto", "k", "s", "media")
    f = tmp_path / "x"
    f.write_bytes(b"x")
    for bucket, key in [("media", f"derived/{MATERIAL}/{FILE}/proxy-480p.mp4"), ("uploads", transcript_key(MATERIAL, FILE)),
                        ("media", f"derived/{MATERIAL}/{FILE}/../x/transcript.json"), ("media", "tus/abc")]:
        with pytest.raises(PermissionError):
            s3.put_file(bucket, key, f, "0" * 64, "application/json")


def _fake_detect(calls):
    from ai_worker.shots import Shot

    def detect(path, origin_s=None):
        calls.append(origin_s)
        return [Shot(0.0, 1.0), Shot(1.0, 12.5)], {"frames": 300}
    return detect


def test_shots_written_next_to_the_transcript_without_text(tmp_path):
    from ai_worker.jobs import shots_key

    calls = []
    jobs, storage, _ = make(tmp_path, engine=FakeEngine(start_pts_us=40000), shots_enabled=True,
                            detect=_fake_detect(calls))
    assert jobs.handle(verified_event()) == "transcribed+transcript+captions+shots"
    assert calls == [0.04]  # shots on the original timeline, from the video start
    doc = json.loads(storage.objects[(BUCKET, shots_key(MATERIAL, FILE))])
    assert doc["status"] == "draft" and [s["speech_segments"] for s in doc["shots"]] == [[], [0]]
    assert "غزة" not in json.dumps(doc, ensure_ascii=False)  # the text stays in transcript.json alone


def test_shot_list_carries_timing_and_the_overlapping_excerpt(tmp_path):
    from ai_worker.jobs import shot_list_key

    jobs, storage, _ = make(tmp_path, engine=FakeEngine(start_pts_us=40000), shots_enabled=True,
                            detect=_fake_detect([]))
    jobs.handle(verified_event())
    doc = json.loads(storage.objects[(BUCKET, shot_list_key(MATERIAL, FILE))])
    assert doc["status"] == "draft" and doc["route"] == "local"
    first, second = doc["shots"]
    assert (first["start_us"], first["end_us"], first["duration_ms"]) == (0, 1000000, 1000)
    assert first["excerpt"] is None and "غزة" in second["excerpt"]
    assert second["shot_type"] is None and second["excerpt_en"] is None  # not claimed before measured
    # registered now that the contract has both kinds (ADR 0127), on the original's timeline
    assert {k for _, k in jobs.api.derivatives} == {"transcript", "captions", "shots", "shot_list"}
    for kind in ("shots", "shot_list"):
        body = jobs.api.derivatives[(FILE, kind)]
        assert body["mime_type"] == "application/json"
        assert body["technical"] == {"duration_ms": 12500, "start_pts_us": 40000, "container": "json"}


def test_shot_detection_failure_does_not_fail_the_transcript(tmp_path):
    def broken(path, origin_s=None):
        raise RuntimeError("decoder")
    jobs, storage, _ = make(tmp_path, shots_enabled=True, detect=broken)
    assert jobs.handle(verified_event()) == "transcribed+transcript+captions+shots-failed"
    assert len(storage.puts) == 2  # neither shots.json nor shot_list.json


def test_redelivery_adds_missing_shots_without_transcribing_again(tmp_path):
    from ai_worker.jobs import shots_key

    jobs, storage, _ = make(tmp_path)
    jobs.handle(verified_event())
    calls = []
    jobs.shots_enabled, jobs.detect = True, _fake_detect(calls)
    assert jobs.handle(verified_event()) == "reused+transcript+captions+shots"
    assert jobs.engine.calls == 1 and (BUCKET, shots_key(MATERIAL, FILE)) in storage.objects
    puts = list(storage.puts)
    # already there in the current format: registered again as they are, nothing detected or written
    assert jobs.handle(verified_event()) == "reused+transcript+captions+shots-reused"
    assert len(calls) == 1 and storage.puts == puts


def test_storage_client_accepts_shots_json_only_in_its_own_folder(tmp_path):
    s3 = S3Storage("http://minio:9000", "auto", "k", "s", "media")
    f = tmp_path / "x"
    f.write_bytes(b"x")
    for key in [f"derived/{MATERIAL}/{FILE}/shots.jsonx", f"derived/{MATERIAL}/shot_list.json", f"derived/{MATERIAL}/shots.json", f"derived/{MATERIAL}/{FILE}/poster.jpg"]:
        with pytest.raises(PermissionError):
            s3.put_file("media", key, f, "0" * 64, "application/json")


def test_transcript_text_never_reaches_the_log_or_the_server(tmp_path, caplog):
    # R11 (§9.1 البند 4): النص في transcript.json وtranscript.vtt وحدهما، لا في سجل ولا حمولة
    words = ("وصل", "الوفد", "غزة")
    with caplog.at_level("DEBUG"):
        jobs, _, _ = make(tmp_path, api=FakeApi(reject_kinds=("captions",)), shots_enabled=True,
                         detect=_fake_detect([]))
        jobs.handle(verified_event())
        jobs.handle(verified_event())  # redelivery: the reuse path logs too
    sent = json.dumps(list(jobs.api.derivatives.values()), ensure_ascii=False)
    assert caplog.records and not [w for w in words if w in caplog.text or w in sent]


def test_quality_flags_ride_in_shots_json_and_their_failure_does_not_block(tmp_path):
    from ai_worker.jobs import shots_key
    from ai_worker.quality import Signals

    times = [i / 10 for i in range(125)]
    sig = Signals(times, [(0.0, 0.0)] * 125, [0] * 125, [(0.5, 2.0)])
    jobs, storage, _ = make(tmp_path, shots_enabled=True, detect=_fake_detect([]), signals=lambda p: sig)
    jobs.handle(verified_event())
    doc = json.loads(storage.objects[(BUCKET, shots_key(MATERIAL, FILE))])
    assert doc["silences"] == [{"start": 0.5, "end": 2.0}]
    assert doc["shots"][0]["quality"] == {"shake_px": 0.0, "shaky": False, "silent_ratio": 0.5, "duplicate_of": None}
    assert doc["shots"][1]["quality"]["duplicate_of"] == 0  # same hash as the first shot

    def broken(path):
        raise RuntimeError("decoder")
    (tmp_path / "b").mkdir()
    jobs2, storage2, _ = make(tmp_path / "b", shots_enabled=True, detect=_fake_detect([]), signals=broken)
    assert jobs2.handle(verified_event()).endswith("+shots")
    assert "quality" not in json.dumps(json.loads(storage2.objects[(BUCKET, shots_key(MATERIAL, FILE))]))


def test_voice_note_is_transcribed_from_its_16k_audio_without_shots(tmp_path):
    from ai_worker.jobs import audio_key

    jobs, storage, _ = make(tmp_path, with_proxy=False, shots_enabled=True, detect=_fake_detect(calls := []))
    with pytest.raises(SourceNotReady):  # the media worker has not written the audio yet
        jobs.handle(verified_event(kind="voice_note"))
    storage.objects[(BUCKET, audio_key(MATERIAL, FILE))] = b"\x00" * 2048
    assert jobs.handle(verified_event(kind="voice_note")) == "transcribed+transcript+captions"
    doc = json.loads(storage.objects[(BUCKET, transcript_key(MATERIAL, FILE))])
    assert doc["source"]["from"] == "audio-16k.m4a" and calls == []
    assert {k for _, k in jobs.api.derivatives} == {"transcript", "captions"}


# ---------- understanding v2 (ADR 0127) ----------

def _understanding(tmp_path, **kw):
    kw.setdefault("shots_enabled", True)
    kw.setdefault("report_enabled", True)
    kw.setdefault("detect", _fake_detect([]))
    return make(tmp_path, **kw)


def test_reports_understanding_after_registering_shots_and_shot_list(tmp_path):
    jobs, storage, _ = _understanding(tmp_path)
    assert jobs.handle(verified_event()) == "transcribed+transcript+captions+shots+reported"
    assert jobs.api.reports == [(FILE, {"transcript": "ready", "shots": "ready"})]
    assert {k for _, k in jobs.api.derivatives} == {"transcript", "captions", "shots", "shot_list"}
    # redelivery reuses every file and reports again (the API upsert is idempotent)
    puts = list(storage.puts)
    assert jobs.handle(verified_event()) == "reused+transcript+captions+shots-reused+reported"
    assert storage.puts == puts and jobs.engine.calls == 1 and len(jobs.api.reports) == 2


def test_report_flag_off_by_default_reports_nothing(tmp_path):
    jobs, _, _ = make(tmp_path, shots_enabled=True, detect=_fake_detect([]))
    assert not jobs.report_enabled
    assert jobs.handle(verified_event()) == "transcribed+transcript+captions+shots"
    assert jobs.api.reports == []


def test_silent_original_still_gets_shots_and_reports_no_audio(tmp_path):
    from ai_worker.jobs import shots_key

    jobs, storage, _ = _understanding(tmp_path, engine=FakeEngine(no_audio=True))
    assert jobs.handle(verified_event()) == "no-audio+shots+reported"
    assert jobs.api.reports == [(FILE, {"transcript": "no_audio", "shots": "ready"})]
    assert (BUCKET, transcript_key(MATERIAL, FILE)) not in storage.objects
    doc = json.loads(storage.objects[(BUCKET, shots_key(MATERIAL, FILE))])
    assert "speech_segments" not in doc["shots"][0]  # nothing to link to
    # timing from the video itself: the original's timeline without audio
    assert jobs.api.derivatives[(FILE, "shots")]["technical"] == {"duration_ms": 12500, "start_pts_us": 40000,
                                                                  "container": "json"}


def test_silent_voice_note_is_still_skipped_by_the_service(tmp_path):
    from ai_worker.jobs import audio_key
    from ai_worker.transcribe import NoAudioError

    jobs, storage, _ = _understanding(tmp_path, with_proxy=False, engine=FakeEngine(no_audio=True))
    storage.objects[(BUCKET, audio_key(MATERIAL, FILE))] = b"\x00" * 16
    with pytest.raises(NoAudioError):
        jobs.handle(verified_event(kind="voice_note"))
    assert jobs.api.reports == []


def test_transcript_off_runs_shots_alone_and_reports_disabled(tmp_path):
    engine = FakeEngine()
    jobs, storage, _ = _understanding(tmp_path, enabled=False, engine=engine)
    assert jobs.handle(verified_event()) == "transcript-off+shots+reported"
    assert engine.calls == 0 and jobs.api.reports == [(FILE, {"transcript": "disabled", "shots": "ready"})]
    assert {k for _, k in jobs.api.derivatives} == {"shots", "shot_list"}
    # a voice note has nothing to do without the transcript
    assert jobs.handle(verified_event(kind="voice_note")) == "ignored:disabled"


def test_both_flags_off_ignores_the_event(tmp_path):
    jobs, storage, _ = make(tmp_path, enabled=False, shots_enabled=False, report_enabled=True)
    assert jobs.handle(verified_event()) == "ignored:disabled"
    assert storage.heads == 0 and jobs.api.reports == []


def test_failed_detection_is_reported_as_failed_shots(tmp_path):
    def broken(path, origin_s=None):
        raise RuntimeError("decoder")
    jobs, _, _ = _understanding(tmp_path, detect=broken)
    assert jobs.handle(verified_event()) == "transcribed+transcript+captions+shots-failed+reported"
    assert jobs.api.reports == [(FILE, {"transcript": "ready", "shots": "failed"})]


def test_unregistered_shots_are_reported_as_failed(tmp_path):
    jobs, _, _ = _understanding(tmp_path, api=FakeApi(reject_kinds=("shots",)))
    assert jobs.handle(verified_event()).endswith("+shots+shots-unregistered+reported")
    assert jobs.api.reports[-1][1]["shots"] == "failed"


def test_a_first_format_shots_file_is_detected_again(tmp_path):
    from ai_worker.jobs import shot_list_key, shots_key

    calls = []
    jobs, storage, _ = _understanding(tmp_path, detect=_fake_detect(calls))
    storage.objects[(BUCKET, shots_key(MATERIAL, FILE))] = json.dumps({"format_version": 1, "shots": []}).encode()
    storage.objects[(BUCKET, shot_list_key(MATERIAL, FILE))] = b"{}"
    assert jobs.handle(verified_event()).endswith("+shots+reported")
    assert len(calls) == 1 and json.loads(storage.objects[(BUCKET, shots_key(MATERIAL, FILE))])["format_version"] == 2


def test_report_refused_is_final_and_report_auth_failure_is_raised(tmp_path):
    from ai_worker.api import ApiAuthError, ApiConflict

    jobs, _, _ = _understanding(tmp_path, api=FakeApi(report_error=ApiConflict("POST understanding: HTTP 409")))
    assert jobs.handle(verified_event()).endswith("+report-refused")
    (tmp_path / "b").mkdir()
    jobs2, _, _ = _understanding(tmp_path / "b", api=FakeApi(report_error=ApiAuthError("HTTP 404")))
    with pytest.raises(ApiAuthError):  # the service backs off, then isolates as config_error
        jobs2.handle(verified_event())


def test_shots_json_v2_carries_quality_v2_and_activity_without_text(tmp_path):
    from ai_worker.jobs import shots_key
    from ai_worker.quality import Signals

    n = 125
    sig = Signals([i / 10 for i in range(n)], [(0.0, 0.0)] * n, [i for i in range(n)], [(0.5, 2.0)],
                  sharpness=[200.0] * 10 + [20.0] * (n - 10), luma=[120.0] * n, clip_low=[0.01] * n,
                  clip_high=[0.0] * n, levels=[-60.0] * 40 + [-20.0] * 160 + [-60.0] * 50,
                  peaks=[-50.0] * 40 + [-3.0] * 160 + [-50.0] * 50, audio_start=0.0, has_audio=True)
    jobs, storage, _ = _understanding(tmp_path, signals=lambda p: sig)
    jobs.handle(verified_event())
    doc = json.loads(storage.objects[(BUCKET, shots_key(MATERIAL, FILE))])
    assert doc["format_version"] == 2
    first, second = (s["quality"] for s in doc["shots"])
    assert first["blurry"] is False and second["blurry"] is True and second["exposure"] == "ok"
    assert first["audio_peak_dbfs"] == -50.0 and second["audio_peak_dbfs"] == -3.0
    assert doc["activity"] == [{"start": 2.0, "end": 10.0, "rms_dbfs": -20.0}]
    assert "غزة" not in json.dumps(doc, ensure_ascii=False)


def test_model_not_resident_is_loaded_per_job_and_released(tmp_path):
    import weakref

    built: list = []

    def factory():
        e = FakeEngine()
        built.append(weakref.ref(e))
        return e
    storage_jobs, storage, _ = make(tmp_path, engine=None, engine_factory=factory, resident=False)
    storage_jobs.engine = None
    assert storage_jobs.handle(verified_event()) == "transcribed+transcript+captions"
    assert storage_jobs.engine is None and len(built) == 1
    assert built[0]() is None  # no reference left: the model's memory can go back to the system
    assert storage_jobs.last_timing["load_s"] >= 0
    # redelivery reuses the files: no load at all
    assert storage_jobs.handle(verified_event()) == "reused+transcript+captions" and len(built) == 1


def test_resident_model_stays_loaded(tmp_path):
    jobs, _, _ = make(tmp_path)
    engine = jobs.engine
    jobs.handle(verified_event())
    assert jobs.engine is engine and jobs.last_timing["load_s"] == 0.0
