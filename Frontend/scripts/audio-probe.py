#!/usr/bin/env python3
"""Listen to the speakers through the Mac's mic and log how in tune the sound is.

For debugging "playback sounds out of tune" by ear is hard; this measures it.
Every analysis window it finds the strongest spectral peaks (works on chords,
not just single notes) and reports how far they sit from the equal-tempered
grid (A4 = 440 Hz), in cents. A healthy synth reads close to 0. A sample-rate
mismatch (44.1 kHz audio played at 48 kHz or back) shifts everything by
about 147 cents, which reads as roughly +47 or -53 here. A shift of a whole
semitone is invisible to this measure (it lands back on the grid).

Usage:
  python3 Frontend/scripts/audio-probe.py                 # record from the built-in mic
  python3 Frontend/scripts/audio-probe.py --device 0      # pick another input
  python3 Frontend/scripts/audio-probe.py --list          # list inputs
  python3 Frontend/scripts/audio-probe.py --analyze f.wav # re-analyze a recording
  python3 Frontend/scripts/audio-probe.py --seconds 120   # stop by itself after 2 min

While recording: press Enter to drop a marker, or type a label and press Enter
(for example "listen page" after navigating), and type q + Enter to stop.
Output goes to Frontend/scripts/audio-probe-out/ (gitignored): the WAV, a CSV
with one row per window, a .log with a summary per segment, and the website's
events (.events.json) merged with the tuning into .timeline.log.

Website session (logs every click, navigation, AudioContext, player and mic
event next to what the speakers played):
  1. cd Frontend && npm run dev
  2. python3 Frontend/scripts/audio-probe.py --seconds 120
  3. open https://localhost:5173/home?probe=1 (any page but the bare /, whose
     redirect drops the query; sticks for the tab, ?probe=0 = off)
  4. use the site; when it sounds off, type a label + Enter in the terminal
The page POSTs its events to http://127.0.0.1:8765/event (--port to change;
then the page's ENDPOINT in src/lib/audio/probeLog.ts must match). Segments in
the .log split only on major events (navigation, player create/destroy,
AudioContext created/closed/state change, mic start/stop, typed markers).
.timeline.log flags a second with |cents| > 15, or a jump of more than 10c
from the previous confident second. ctx.heartbeat "rate" is the AudioContext
clock's speed against the wall clock: anything off 1.0 is a big clue.
The page is HTTPS and the event server plain HTTP on loopback, which Chrome
allows; if no events show up in another browser, try Chrome.
"""

import argparse
import csv
import datetime as dt
import json
import math
import os
import subprocess
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np

RATE = 48000
WINDOW = 8192          # ~170 ms, 5.9 Hz bins before interpolation
HOP = RATE // 4        # one row every 250 ms
SILENCE_DBFS = -55.0
FMIN, FMAX = 70.0, 2500.0
MAX_PEAKS = 10
NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
# Event types (from src/lib/audio/probeLog.ts and its call sites) that start a
# new summary segment; everything else (clicks, keys, heartbeats) does not.
MAJOR_TYPES = {"nav", "player.create", "player.destroy", "ctx.create", "ctx.close",
               "ctx.closed", "ctx.state", "mic.start", "mic.stop", "gum.ok", "gum.track.ended",
               "gum.track.stop"}
MERGE_S = 0.5
TUNE_FLAG_CENTS = 15
JUMP_FLAG_CENTS = 10
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audio-probe-out")


def note_name(freq):
    midi = 69 + 12 * math.log2(freq / 440.0)
    n = int(round(midi))
    return f"{NOTE_NAMES[n % 12]}{n // 12 - 1}"


def analyze_window(x, rate):
    """Returns (dBFS, offset cents, confidence 0..1, dominant note) or None if silent."""
    rms = float(np.sqrt(np.mean(x * x)))
    dbfs = 20 * math.log10(rms + 1e-12)
    if dbfs < SILENCE_DBFS:
        return dbfs, None, None, None
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x))))
    freqs = np.fft.rfftfreq(len(x), 1 / rate)
    lo, hi = np.searchsorted(freqs, FMIN), np.searchsorted(freqs, FMAX)
    s = spec[lo - 1:hi + 1]
    # local maxima within the band
    idx = np.where((s[1:-1] > s[:-2]) & (s[1:-1] >= s[2:]))[0] + 1
    if len(idx) == 0:
        return dbfs, None, None, None
    floor = s[idx].max() * 10 ** (-30 / 20)
    idx = idx[s[idx] > floor]
    idx = idx[np.argsort(s[idx])[::-1][:MAX_PEAKS]]
    angles, weights, peak_freqs = [], [], []
    bin_hz = freqs[1]
    for i in idx:
        a, b, c = np.log(s[i - 1] + 1e-12), np.log(s[i] + 1e-12), np.log(s[i + 1] + 1e-12)
        denom = a - 2 * b + c
        shift = 0.5 * (a - c) / denom if denom != 0 else 0.0
        f = (lo - 1 + i + shift) * bin_hz
        if f <= 0:
            continue
        cents = 1200 * math.log2(f / 440.0)
        dev = ((cents + 50) % 100) - 50
        angles.append(2 * math.pi * dev / 100)
        weights.append(s[i])
        peak_freqs.append(f)
    if not weights:
        return dbfs, None, None, None
    w = np.array(weights)
    z = np.sum(w * np.exp(1j * np.array(angles))) / np.sum(w)
    offset = 100 * math.atan2(z.imag, z.real) / (2 * math.pi)
    return dbfs, offset, float(abs(z)), note_name(peak_freqs[0])


def analyze(samples, rate, markers):
    rows = []
    for start in range(0, max(0, len(samples) - WINDOW), HOP):
        t = start / rate
        dbfs, off, conf, note = analyze_window(samples[start:start + WINDOW], rate)
        rows.append({"t": round(t, 2), "dbfs": round(dbfs, 1),
                     "cents": None if off is None else round(off, 1),
                     "conf": None if conf is None else round(conf, 2), "note": note})
    return rows


def circ_mean(values, weights):
    if not values:
        return None
    a = np.array(values) * 2 * math.pi / 100
    z = np.sum(np.array(weights) * np.exp(1j * a)) / np.sum(weights)
    return 100 * math.atan2(z.imag, z.real) / (2 * math.pi)


def summarize(rows, markers, total_s):
    """`markers`: segment boundaries, [{"t", "label"}] in time order."""
    bounds = [(0.0, "start")] + [(m["t"], m["label"]) for m in markers]
    lines = []
    baseline = None
    for k, (t0, label) in enumerate(bounds):
        t1 = bounds[k + 1][0] if k + 1 < len(bounds) else total_s
        seg = [r for r in rows if t0 <= r["t"] < t1 and r["cents"] is not None and r["conf"] >= 0.5]
        if not seg:
            lines.append(f"{t0:7.1f}-{t1:7.1f}s  {label:<24} no confident sound")
            continue
        m = circ_mean([r["cents"] for r in seg], [r["conf"] for r in seg])
        if baseline is None:
            baseline = m
        drift = ((m - baseline + 50) % 100) - 50
        flag = "  <-- OUT OF TUNE" if abs(m) > 15 or abs(drift) > 10 else ""
        lines.append(f"{t0:7.1f}-{t1:7.1f}s  {label:<24} offset {m:+6.1f}c  "
                     f"drift vs first {drift:+6.1f}c  ({len(seg)} windows){flag}")
    return lines


def short(value, limit=160):
    text = json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    return text if len(text) <= limit else text[:limit] + "..."


def event_label(e):
    """One-line description of an event, for segment labels and the timeline."""
    kind = e.get("type", "?")
    rest = {k: v for k, v in e.items() if k not in ("ts", "perf", "type", "t")}
    if kind == "ctx.heartbeat":
        parts = [f"#{c.get('id')} {c.get('state')} {c.get('sampleRate')}Hz t={c.get('currentTime')} "
                 f"rate={c.get('rate')}" for c in rest.get("contexts", [])]
        return f"{kind} live={rest.get('live')} " + "; ".join(parts)
    if kind == "nav":
        return f"nav {rest.get('from') or '-'} -> {rest.get('to') or '-'} ({rest.get('navType')})"
    if kind == "probe.start":
        return f"probe.start (page load) {rest.get('url')} {rest.get('userAgent')}"
    if kind == "marker":
        return f"MARKER {rest.get('label')}"
    return f"{kind} {short(rest)}" if rest else kind


def segment_bounds(markers, events):
    """Manual markers plus major events, in time order, for `summarize`."""
    bounds = [{"t": m["t"], "label": "marker: " + m["label"]} for m in markers]
    for e in events:
        if e.get("type") in MAJOR_TYPES and e.get("t") is not None:
            bounds.append({"t": max(0.0, e["t"]), "label": event_label(e)[:60]})
    merged = []
    for b in sorted(bounds, key=lambda b: b["t"]):
        # A burst (page load: nav + ctx.create + player.create) is one segment.
        if merged and b["t"] - merged[-1]["t"] < MERGE_S:
            merged[-1]["label"] += " + " + b["label"].split(" ", 1)[0]
        else:
            merged.append(dict(b))
    return merged


def per_second(rows, total_s):
    """One tuning reading per second: circular mean of the confident windows."""
    out = []
    for sec in range(int(math.ceil(total_s))):
        win = [r for r in rows if sec <= r["t"] < sec + 1]
        if not win:
            continue
        dbfs = max(r["dbfs"] for r in win)
        conf_rows = [r for r in win if r["cents"] is not None and r["conf"] >= 0.5]
        if not conf_rows:
            out.append({"t": float(sec), "dbfs": dbfs, "cents": None, "conf": None, "note": None})
            continue
        cents = circ_mean([r["cents"] for r in conf_rows], [r["conf"] for r in conf_rows])
        conf = sum(r["conf"] for r in conf_rows) / len(conf_rows)
        notes = [r["note"] for r in conf_rows]
        out.append({"t": float(sec), "dbfs": dbfs, "cents": cents, "conf": conf,
                    "note": max(set(notes), key=notes.count)})
    return out


def write_timeline(base, rows, markers, events, total_s, wav_path):
    items = []
    prev = None
    for sec in per_second(rows, total_s):
        if sec["cents"] is None:
            line = f"{sec['dbfs']:6.1f} dBFS  (quiet)"
        else:
            line = (f"{sec['dbfs']:6.1f} dBFS  {sec['cents']:+6.1f}c  conf {sec['conf']:.2f}  "
                    f"{sec['note']}")
            flags = []
            if abs(sec["cents"]) > TUNE_FLAG_CENTS:
                flags.append("OUT OF TUNE")
            if prev is not None:
                jump = ((sec["cents"] - prev + 50) % 100) - 50
                if abs(jump) > JUMP_FLAG_CENTS:
                    flags.append(f"JUMP {jump:+.1f}c")
            prev = sec["cents"]
            if flags:
                line += "   <-- " + ", ".join(flags)
        items.append((sec["t"], 1, "  ~ " + line))
    for m in markers:
        items.append((m["t"], 0, f"  > MARKER {m['label']}"))
    for e in events:
        if e.get("t") is None:
            continue
        mark = "  * " if e.get("type") in MAJOR_TYPES else "    "
        items.append((e["t"], 0, mark + event_label(e)))
    items.sort(key=lambda it: (it[0], it[1]))
    with open(base + ".timeline.log", "w") as f:
        f.write(f"audio-probe timeline {dt.datetime.now().isoformat(timespec='seconds')}\n")
        f.write(f"recording: {wav_path} ({total_s:.1f}s), {len(events)} events\n")
        f.write("~ = tuning for the second starting at t (cents off the A440 grid), "
                "* = major event, > = typed marker\n\n")
        for t, _, text in items:
            f.write(f"{t:8.2f}s{text}\n")


def write_outputs(base, rows, markers, total_s, wav_path, events=None, t0_wall_ms=None):
    events = events or []
    if t0_wall_ms is not None:
        with open(base + ".events.json", "w") as f:
            json.dump({"t0_wall_ms": t0_wall_ms, "events": events}, f, indent=1)
    write_timeline(base, rows, markers, events, total_s, wav_path)
    markers_for_csv = markers
    markers = segment_bounds(markers, events)
    with open(base + ".csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["t", "dbfs", "cents", "conf", "note", "marker"])
        w.writeheader()
        mi = 0
        for r in rows:
            marker = ""
            while mi < len(markers) and markers[mi]["t"] <= r["t"]:
                marker = (marker + " | " if marker else "") + markers[mi]["label"]
                mi += 1
            w.writerow({**r, "marker": marker})
    with open(base + ".markers.json", "w") as f:
        json.dump(markers_for_csv, f, indent=1)
    summary = summarize(rows, markers, total_s)
    with open(base + ".log", "w") as f:
        f.write(f"audio-probe {dt.datetime.now().isoformat(timespec='seconds')}\n")
        f.write(f"recording: {wav_path} ({total_s:.1f}s)\n")
        f.write("offset = mean distance of spectral peaks from the A440 grid; "
                "44.1k/48k mismatch reads about +47 or -53\n\n")
        f.write("\n".join(summary) + "\n")
    print("\n".join(summary))
    print(f"\nwrote {base}.log, .timeline.log, .csv, .markers.json"
          + (", .events.json" if t0_wall_ms is not None else ""))


def read_wav(path):
    with wave.open(path) as w:
        rate, ch, width = w.getframerate(), w.getnchannels(), w.getsampwidth()
        data = np.frombuffer(w.readframes(w.getnframes()), dtype={2: np.int16, 4: np.int32}[width])
    x = data.reshape(-1, ch).mean(axis=1).astype(np.float64) / (2 ** (8 * width - 1))
    return x, rate


class EventLog:
    """Events POSTed by the page (src/lib/audio/probeLog.ts), timed against the
    recording. `t0_wall_ms` is the wall-clock time of the first recorded
    sample, set by the audio reader once the first bytes arrive."""

    def __init__(self):
        self.lock = threading.Lock()
        self.events = []
        self.t0_wall_ms = None

    def rel(self, ts):
        if self.t0_wall_ms is None or not isinstance(ts, (int, float)):
            return None
        return round((ts - self.t0_wall_ms) / 1000, 3)

    def add(self, items):
        with self.lock:
            for e in items:
                if not isinstance(e, dict):
                    continue
                self.events.append(e)
                t = self.rel(e.get("ts"))
                when = f"{t:6.1f}s" if t is not None else "   pre"
                print(f"  {when}  [{e.get('type', '?')}] {event_label(e)[:150]}", file=sys.stderr)

    def finished(self):
        """All events in time order, each with its recording-relative `t`."""
        with self.lock:
            out = [{**e, "t": self.rel(e.get("ts"))} for e in self.events]
        return sorted(out, key=lambda e: (e["t"] is None, e["t"] or 0))


def start_event_server(port, log):
    class Handler(BaseHTTPRequestHandler):
        def cors(self):
            self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin") or "*")
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            # Chrome's Private Network Access preflight, page on localhost.
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Access-Control-Max-Age", "600")

        def do_OPTIONS(self):
            self.send_response(204)
            self.cors()
            self.end_headers()

        def do_POST(self):
            if self.path.split("?")[0] != "/event":
                self.send_response(404)
                self.cors()
                self.end_headers()
                return
            try:
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                data = json.loads(body or b"null")
                log.add(data if isinstance(data, list) else [data])
                code = 204
            except (ValueError, UnicodeDecodeError):
                code = 400
            self.send_response(code)
            self.cors()
            self.end_headers()

        def log_message(self, *args):
            pass

    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    except OSError as e:
        print(f"event server not started on 127.0.0.1:{port}: {e}", file=sys.stderr)
        return None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print(f"event server on http://127.0.0.1:{port}/event", file=sys.stderr)
    return server


def record(device, seconds=None, port=8765):
    os.makedirs(OUT_DIR, exist_ok=True)
    base = os.path.join(OUT_DIR, "probe-" + dt.datetime.now().strftime("%Y%m%d-%H%M%S"))
    wav_path = base + ".wav"
    log = EventLog()
    server = start_event_server(port, log)
    proc = subprocess.Popen(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "avfoundation", "-i", f":{device}",
         "-ac", "1", "-ar", str(RATE), "-f", "s16le", "-"],
        stdout=subprocess.PIPE)
    chunks, markers = [], []
    n_read = [0]
    stop = threading.Event()
    done = threading.Event()

    def reader():
        pending = np.zeros(0)
        next_print = RATE
        while not stop.is_set():
            buf = proc.stdout.read(RATE // 10 * 2)
            if not buf:
                break
            x = np.frombuffer(buf, dtype=np.int16).astype(np.float64) / 32768
            if log.t0_wall_ms is None:
                # The read returns once this chunk is complete, so its first
                # sample was heard one chunk's length ago.
                log.t0_wall_ms = time.time() * 1000 - len(x) / RATE * 1000
            chunks.append(x)
            n_read[0] += len(x)
            pending = np.concatenate([pending, x])[-WINDOW:]
            if n_read[0] >= next_print and len(pending) == WINDOW:
                next_print += RATE
                dbfs, off, conf, note = analyze_window(pending, RATE)
                t = n_read[0] / RATE
                if off is None:
                    print(f"  {t:6.1f}s  {dbfs:6.1f} dBFS  (quiet)", file=sys.stderr)
                else:
                    print(f"  {t:6.1f}s  {dbfs:6.1f} dBFS  {off:+6.1f}c  conf {conf:.2f}  {note}",
                          file=sys.stderr)
            if seconds is not None and n_read[0] >= seconds * RATE:
                break
        done.set()

    def keyboard():
        for line in sys.stdin:
            label = line.strip()
            if label.lower() == "q":
                break
            t = round(n_read[0] / RATE, 2)
            markers.append({"t": t, "label": label or f"marker {len(markers) + 1}"})
            print(f"  -- marker at {t:.1f}s: {markers[-1]['label']}", file=sys.stderr)
        else:
            # stdin closed (not a terminal): with --seconds keep recording.
            if seconds is not None:
                return
        done.set()

    th = threading.Thread(target=reader, daemon=True)
    th.start()
    threading.Thread(target=keyboard, daemon=True).start()
    limit = f", stops after {seconds:g}s" if seconds is not None else ""
    print(f"recording from input {device}. Enter = marker, text + Enter = labeled marker, q = stop"
          + limit, file=sys.stderr)
    try:
        while not done.wait(0.2):
            pass
    except KeyboardInterrupt:
        pass
    proc.terminate()
    proc.wait()
    stop.set()
    th.join(timeout=2)
    if server is not None:
        server.shutdown()
    samples = np.concatenate(chunks) if chunks else np.zeros(0)
    with wave.open(wav_path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes((np.clip(samples, -1, 1) * 32767).astype(np.int16).tobytes())
    total_s = len(samples) / RATE
    t0 = log.t0_wall_ms if log.t0_wall_ms is not None else time.time() * 1000
    log.t0_wall_ms = t0
    write_outputs(base, analyze(samples, RATE, markers), markers, total_s, wav_path,
                  log.finished(), t0)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--device", default="1", help="avfoundation audio input index (see --list)")
    p.add_argument("--list", action="store_true", help="list audio inputs")
    p.add_argument("--analyze", metavar="WAV", help="analyze an existing recording")
    p.add_argument("--seconds", type=float, help="stop recording after this many seconds")
    p.add_argument("--port", type=int, default=8765, help="port for the page's events (127.0.0.1)")
    args = p.parse_args()
    if args.list:
        out = subprocess.run(["ffmpeg", "-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""],
                             capture_output=True, text=True).stderr
        print("\n".join(l.split("] ", 1)[-1] for l in out.splitlines() if "AVFoundation" in l))
        return
    if args.analyze:
        x, rate = read_wav(args.analyze)
        base = os.path.splitext(args.analyze)[0]
        mpath = base + ".markers.json"
        markers = json.load(open(mpath)) if os.path.exists(mpath) else []
        epath = base + ".events.json"
        events, t0 = [], None
        if os.path.exists(epath):
            saved = json.load(open(epath))
            events, t0 = saved.get("events", []), saved.get("t0_wall_ms")
        write_outputs(base, analyze(x, rate, markers), markers, len(x) / rate, args.analyze,
                      events, t0)
        return
    record(args.device, args.seconds, args.port)


if __name__ == "__main__":
    main()
