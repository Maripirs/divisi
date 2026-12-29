#!/usr/bin/env python3
"""Record the same chord from two devices through the Mac's mic and compare them.

Built to settle "the first chord of Lacrymosa bar 3 sounds like it has a major
third on the Mac, not on the phone": it prompts you to play the chord on the
phone, records only that, then the same on the Mac, and prints how much energy
each recording has per note name (C, C#, D...) and its strongest notes, side by
side. A D minor chord should show D, F and A well above F#.

Usage:
  python3 Frontend/scripts/chord-compare.py               # 4 s takes, built-in mic
  python3 Frontend/scripts/chord-compare.py --seconds 6 --device 0

Start the chord right after pressing Enter. Recordings land in
Frontend/scripts/audio-probe-out/ (gitignored) as chord-<time>-phone.wav and
chord-<time>-mac.wav.
"""

import argparse
import datetime as dt
import math
import os
import subprocess
import sys
import wave

import numpy as np

RATE = 48000
FMIN, FMAX = 60.0, 4000.0
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "audio-probe-out")


def record(path, seconds, device):
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "avfoundation", "-i", f":{device}",
         "-t", str(seconds), "-ac", "1", "-ar", str(RATE), path],
        check=True)


def read(path):
    with wave.open(path) as w:
        x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32768
    return x


def loudest_second(x):
    """The 1 s stretch with the most energy: the chord, not the silence around it."""
    win = RATE
    if len(x) <= win:
        return x
    energy = np.convolve(x * x, np.ones(RATE // 10), mode="valid")[::RATE // 20]
    start = int(np.argmax(energy)) * (RATE // 20)
    start = max(0, min(start - RATE // 10, len(x) - win))
    return x[start:start + win]


def analyze(x):
    seg = loudest_second(x)
    dbfs = 20 * math.log10(float(np.sqrt(np.mean(seg * seg))) + 1e-12)
    spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    freqs = np.fft.rfftfreq(len(seg), 1 / RATE)
    by_class = np.zeros(12)
    by_note = {}
    for f, e in zip(freqs, spec):
        if not FMIN < f < FMAX:
            continue
        n = int(round(69 + 12 * math.log2(f / 440)))
        by_class[n % 12] += e
        by_note[n] = by_note.get(n, 0) + e
    rel = 10 * np.log10(by_class / by_class.max() + 1e-12)
    top_e = max(by_note.values())
    top = sorted(by_note.items(), key=lambda kv: -kv[1])[:8]
    return dbfs, rel, [(f"{NAMES[n % 12]}{n // 12 - 1}", 10 * math.log10(e / top_e)) for n, e in top]


def take(label, seconds, device, path):
    input(f"\n{label}: get the chord ready, press Enter, then play it right away... ")
    print(f"  recording {seconds} s", flush=True)
    record(path, seconds, device)
    print("  done")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--seconds", type=float, default=4.0)
    p.add_argument("--device", default="1", help="avfoundation audio input index")
    args = p.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    takes = [("Phone", os.path.join(OUT_DIR, f"chord-{stamp}-phone.wav")),
             ("Mac", os.path.join(OUT_DIR, f"chord-{stamp}-mac.wav"))]
    print("Hold the phone near the Mac's mic. Same piece, bar, voice and Mix setting on both.")
    for label, path in takes:
        take(label, args.seconds, args.device, path)

    results = [(label, analyze(read(path))) for label, path in takes]
    print("\nEnergy per note name, dB below the strongest (0 = strongest):")
    print("       " + "".join(f"{n:>6}" for n in NAMES))
    for label, (dbfs, rel, _) in results:
        print(f"{label:<7}" + "".join(f"{v:6.0f}" for v in rel) + f"    (level {dbfs:.0f} dBFS)")
    print("\nStrongest notes:")
    for label, (_, _, top) in results:
        print(f"  {label:<6} " + ", ".join(f"{n} ({db:.0f})" for n, db in top))
    fs = {label: rel[6] - rel[5] for label, (_, rel, _) in results}
    print("\nF# relative to F (closer to 0 or above means a louder major-third color):")
    for label, v in fs.items():
        print(f"  {label:<6} {v:+.0f} dB")
    print(f"\nrecordings: {takes[0][1]}\n            {takes[1][1]}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(1)
