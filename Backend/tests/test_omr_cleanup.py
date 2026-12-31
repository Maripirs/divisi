"""Part linking and clef snapping on a finished OMR job's score: the
`clean_score` step itself, and how `run_omr_job` and the routes use it.
Scores are tiny made-up Audiveris-shaped MusicXML; the engine is mocked.
"""

import io
import json
from xml.etree import ElementTree as ET

from app.omr.cleanup import clean_score
from app.scoreimport.musicxml import serialize
from tests.scoreimport_audiveris import audiveris_score, line

S1, S2 = line("C5 D5 E5 F5"), line("G5 F5 E5 D5")
A1, A2 = line("F4 G4 A4 G4"), line("E4 F4 G4 A4")


def _relabelled_score() -> bytes:
    """Soprano and Alto, renamed on the second system: four parts that link into two."""
    labels = {"P1": "SOPRANO", "P2": "ALTO", "P3": "S.", "P4": "A."}
    clefs = {pid: "G2" for pid in labels}
    return serialize(audiveris_score(labels, clefs, [
        {"P1": [S1], "P2": [A1]},
        {"P3": [S2], "P4": [A2]},
    ]))


def _uncertain_score() -> bytes:
    """A second system with one unlabelled staff that could be either voice."""
    labels = {"P1": "SOPRANO", "P2": "ALTO", "P3": "2"}
    clefs = {pid: "G2" for pid in labels}
    return serialize(audiveris_score(labels, clefs, [
        {"P1": [S1], "P2": [A1]},
        {"P3": [line("A4 B4 C5 B4")]},
    ]))


def _parts(data: bytes) -> list[str]:
    return [sp.findtext("part-name") for sp in ET.fromstring(data).iter("score-part")]


def _write(tmp_path, data: bytes):
    xml, mid = tmp_path / "score.musicxml", tmp_path / "score.mid"
    xml.write_bytes(data)
    mid.write_bytes(b"old midi")
    return xml, mid


def test_clean_score_links_parts_rewrites_midi_and_keeps_the_raw_merge(tmp_path):
    raw = _relabelled_score()
    xml, mid = _write(tmp_path, raw)

    report = clean_score(xml, mid, tmp_path)

    assert report.ok and not report.needs_review
    assert _parts(xml.read_bytes()) == ["Soprano", "Alto"]
    assert (tmp_path / "score.raw.musicxml").read_bytes() == raw
    assert mid.read_bytes().startswith(b"MThd")
    stored = json.loads((tmp_path / "cleanup-report.json").read_text())
    assert stored["link"]["changed"] is True
    assert [p["source_parts"] for p in stored["link"]["parts"]] == [["P1", "P3"], ["P2", "P4"]]
    assert stored["low_confidence_systems"] == []


def test_clean_score_lists_low_confidence_systems(tmp_path):
    xml, mid = _write(tmp_path, _uncertain_score())

    report = clean_score(xml, mid, tmp_path)

    assert report.ok and report.needs_review
    assert report.low_confidence_systems == [
        {"system": 2, "first_measure": "2", "last_measure": "2", "staves": 1, "lanes": 2}
    ]


def test_clean_score_drops_staff_text_read_as_lyrics(tmp_path):
    labels = {"P1": "SOPRANO", "P2": "ALTO"}
    clefs = {pid: "G2" for pid in labels}
    xml, mid = _write(tmp_path, serialize(audiveris_score(labels, clefs, [
        {"P1": [line("C5 D5 E5 F5", "cresc.")], "P2": [A1]},
    ])))

    report = clean_score(xml, mid, tmp_path)

    assert report.ok
    texts = [t.text for t in ET.fromstring(xml.read_bytes()).iter("text")]
    assert texts == ["la"] * 4
    assert [d["text"] for d in report.staff_text] == ["cresc."] * 4
    stored = json.loads((tmp_path / "cleanup-report.json").read_text())
    assert stored["staff_text"][0] == {"part_id": "P1", "measure": "1", "text": "cresc.", "reason": "direction"}


def test_clean_score_failure_keeps_the_raw_score(tmp_path):
    xml, mid = _write(tmp_path, b"<score-partwise><part id='P1'>not a score")

    report = clean_score(xml, mid, tmp_path)

    assert not report.ok and report.needs_review and report.error
    assert xml.read_bytes() == b"<score-partwise><part id='P1'>not a score"
    assert mid.read_bytes() == b"old midi"
    stored = json.loads((tmp_path / "cleanup-report.json").read_text())
    assert stored["ok"] is False and stored["needs_review"] is True


# --- through the job runner and routes ---------------------------------


def _login(client, email):
    client.post("/auth/register", json={"email": email, "name": "Name", "password": "hunter22"})
    token = client.post("/auth/login", json={"email": email, "password": "hunter22"}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _fake_single_run(monkeypatch, data: bytes):
    from app.jobs import omr_jobs

    def fake_run_omr(source_path, output_dir):
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "score.musicxml").write_bytes(data)
        (output_dir / "score.mid").write_bytes(b"raw midi")
        return output_dir / "score.musicxml", output_dir / "score.mid"

    monkeypatch.setattr(omr_jobs, "run_omr", fake_run_omr)


def _fake_paged_run(monkeypatch, data: bytes, *, needs_review: bool):
    from app.jobs import omr_jobs
    from app.omr.paged import PagedReport

    monkeypatch.setattr(omr_jobs, "_page_count", lambda path: 2)

    def fake(source_path, output_dir, engine=None, on_page_done=None, before_page=None):
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "score.musicxml").write_bytes(data)
        (output_dir / "score.mid").write_bytes(b"raw midi")
        (output_dir / "paged-report.json").write_text(json.dumps({"total": 2, "segments": []}))
        return output_dir / "score.musicxml", output_dir / "score.mid", PagedReport(
            needs_review=needs_review, output_dir=output_dir)

    monkeypatch.setattr(omr_jobs, "run_omr_paged", fake)


def _start_job(client, headers, piece_id=None):
    created = client.post(
        "/omr/jobs",
        files={"file": ("scan.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")},
        data={"piece_id": piece_id} if piece_id else {},
        headers=headers,
    )
    assert created.status_code == 201
    return client.get(f"/omr/jobs/{created.json()['id']}", headers=headers).json()


def test_single_run_job_cleans_the_score_before_the_draft(client, monkeypatch):
    headers = _login(client, "cleanup-single@example.com")
    _fake_single_run(monkeypatch, _relabelled_score())
    upload = client.post(
        "/library/pieces",
        data={"title": "Scan", "owner_type": "user"},
        files={"pdf_file": ("score.pdf", io.BytesIO(b"%PDF-1.4 fake"), "application/pdf")},
        headers=headers,
    )
    piece_id = upload.json()["piece"]["id"]

    job = _start_job(client, headers, piece_id)

    assert job["status"] == "done"
    assert job["needs_review"] is None
    assert job["cleanup_report_url"] == f"/omr/jobs/{job['id']}/cleanup-report"
    assert _parts(client.get(job["musicxml_url"], headers=headers).content) == ["Soprano", "Alto"]
    assert client.get(job["midi_url"], headers=headers).content.startswith(b"MThd")
    report = client.get(job["cleanup_report_url"], headers=headers).json()
    assert report["ok"] is True and report["raw_musicxml"] == "score.raw.musicxml"

    library = client.get("/library/pieces", headers=headers).json()
    entry = next(e for e in library if e["piece_id"] == piece_id)
    assert entry["pending_generated_version_id"] is not None


def test_low_confidence_systems_flag_a_single_run_for_review(client, monkeypatch):
    headers = _login(client, "cleanup-uncertain@example.com")
    _fake_single_run(monkeypatch, _uncertain_score())

    job = _start_job(client, headers)

    assert job["needs_review"] is True
    report = client.get(job["cleanup_report_url"], headers=headers).json()
    assert [s["system"] for s in report["low_confidence_systems"]] == [2]


def test_paged_job_cleans_the_final_merge(client, monkeypatch):
    headers = _login(client, "cleanup-paged@example.com")
    _fake_paged_run(monkeypatch, _relabelled_score(), needs_review=False)

    job = _start_job(client, headers)

    assert job["paged"] is True and job["needs_review"] is False
    assert _parts(client.get(job["musicxml_url"], headers=headers).content) == ["Soprano", "Alto"]
    assert client.get(job["cleanup_report_url"], headers=headers).json()["ok"] is True


def test_clean_cleanup_keeps_a_paged_review_flag(client, monkeypatch):
    headers = _login(client, "cleanup-paged-review@example.com")
    _fake_paged_run(monkeypatch, _relabelled_score(), needs_review=True)

    assert _start_job(client, headers)["needs_review"] is True


def test_cleanup_failure_still_imports_the_raw_draft(client, monkeypatch):
    from app.omr import cleanup

    def broken(root):
        raise RuntimeError("linking blew up")

    monkeypatch.setattr(cleanup, "link_parts", broken)
    headers = _login(client, "cleanup-broken@example.com")
    raw = _relabelled_score()
    _fake_single_run(monkeypatch, raw)
    upload = client.post(
        "/library/pieces",
        data={"title": "Scan", "owner_type": "user"},
        files={"pdf_file": ("score.pdf", io.BytesIO(b"%PDF-1.4 fake"), "application/pdf")},
        headers=headers,
    )
    piece_id = upload.json()["piece"]["id"]

    job = _start_job(client, headers, piece_id)

    assert job["status"] == "done" and job["needs_review"] is True
    assert client.get(job["musicxml_url"], headers=headers).content == raw
    assert client.get(job["midi_url"], headers=headers).content == b"raw midi"
    report = client.get(job["cleanup_report_url"], headers=headers).json()
    assert report["ok"] is False and report["error"] == "linking blew up"
    library = client.get("/library/pieces", headers=headers).json()
    assert next(e for e in library if e["piece_id"] == piece_id)["pending_generated_version_id"] is not None


def test_cleanup_report_404s_for_a_failed_job_and_someone_elses_job(client, monkeypatch):
    owner = _login(client, "cleanup-owner@example.com")
    other = _login(client, "cleanup-other@example.com")
    _fake_single_run(monkeypatch, _relabelled_score())
    job = _start_job(client, owner)
    assert client.get(f"/omr/jobs/{job['id']}/cleanup-report", headers=other).status_code == 404

    monkeypatch.setattr("shutil.which", lambda name: None)
    from app.jobs import omr_jobs
    from app.omr.pipeline import run_omr
    monkeypatch.setattr(omr_jobs, "run_omr", run_omr)
    failed = _start_job(client, owner)
    assert failed["status"] == "failed"
    assert failed["cleanup_report_url"] is None
    assert client.get(f"/omr/jobs/{failed['id']}/cleanup-report", headers=owner).status_code == 404
