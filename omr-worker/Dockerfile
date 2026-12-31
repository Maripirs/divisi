# Divisi OMR worker: Audiveris 5.11.0 behind a tiny HTTP API, for Cloud Run.
#
# Audiveris's official Linux artifact is a jpackage .deb that bundles its
# own Java 25 runtime and the Tesseract/Leptonica native libraries (via
# JavaCPP), so no JDK is needed. We only unpack it and install the shared
# libraries its launcher and AWT link against. The system tesseract CLI is
# only for the LSTM re-read of lyric lines (lyric_reread.py), which
# Audiveris's own Tesseract cannot do: it always runs the legacy engine.
#
# Cloud Run is linux/amd64, and the .deb is x86_64 only:
#   docker build --platform linux/amd64 -t divisi-omr-worker omr-worker/

ARG AUDIVERIS_VERSION=5.11.0

# ---- stage 1: fetch and unpack Audiveris + Tesseract language data ----
FROM debian:trixie-slim AS fetch
ARG AUDIVERIS_VERSION
# sha256 of Audiveris-5.11.0-ubuntu24.04-x86_64.deb from the GitHub release.
ARG AUDIVERIS_SHA256=f20113aaa33b3149ec8d6a09b2a7963360e65fafd92d69389987a85bbc3ec7a3
# Tesseract "main" models (not tessdata_fast: Audiveris uses the legacy
# engine, which the fast models lack; the main models hold the LSTM one
# too, for the lyric re-read). eng is required for lyrics; the rest
# cover what choirs usually sing in. Trim this list to shrink the image.
ARG TESSDATA_LANGS="eng deu fra spa lat ita"
ARG TESSDATA_REF=4.1.0

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl zstd \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build
RUN curl -fsSL -o audiveris.deb \
      "https://github.com/Audiveris/audiveris/releases/download/${AUDIVERIS_VERSION}/Audiveris-${AUDIVERIS_VERSION}-ubuntu24.04-x86_64.deb" \
 && echo "${AUDIVERIS_SHA256}  audiveris.deb" | sha256sum -c - \
 && dpkg-deb -x audiveris.deb /build/root \
 && rm audiveris.deb \
 # Drop the launcher's fixed -Xmx8G so the JVM sizes its heap from the
 # container's memory limit instead (8G on a 4Gi instance gets OOM-killed
 # by the kernel rather than failing cleanly inside Java).
 && sed -i 's/^java-options=-Xmx8G$/java-options=-XX:MaxRAMPercentage=75/' \
      /build/root/opt/audiveris/lib/app/Audiveris.cfg \
 && grep -q 'MaxRAMPercentage' /build/root/opt/audiveris/lib/app/Audiveris.cfg \
 # Headless, and a fixed UI scale: without sun.java2d.uiScale set, Audiveris
 # probes GTK 3 through JNA at startup on Linux and dies with
 # UnsatisfiedLinkError when libgtk-3 is absent (it is, on purpose).
 && printf 'java-options=-Djava.awt.headless=true\njava-options=-Dsun.java2d.uiScale=1\n' \
      >> /build/root/opt/audiveris/lib/app/Audiveris.cfg \
 # The arm64 native jars are dead weight on an amd64 image.
 && rm -f /build/root/opt/audiveris/lib/app/*-linux-arm64.jar \
 && sed -i '/-linux-arm64\.jar$/d' /build/root/opt/audiveris/lib/app/Audiveris.cfg

RUN mkdir -p /build/tessdata \
 && for lang in ${TESSDATA_LANGS}; do \
      curl -fsSL -o "/build/tessdata/${lang}.traineddata" \
        "https://github.com/tesseract-ocr/tessdata/raw/${TESSDATA_REF}/${lang}.traineddata" || exit 1; \
    done

# ---- stage 2: runtime ----
FROM python:3.13-slim-trixie

# Runtime libraries the Audiveris .deb declares (minus xdg-utils, which is
# only for the desktop GUI), plus fontconfig + one font family because the
# JDK's font code needs them even headless, plus the tesseract CLI for the
# lyric re-read. Its packaged eng/osd models go: TESSDATA_PREFIX points at
# /opt/tessdata.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libasound2t64 libbsd0 libmd0 libx11-6 libxau6 libxcb1 libxdmcp6 \
      libxext6 libxi6 libxrender1 libxtst6 zlib1g \
      fontconfig fonts-dejavu-core \
      tesseract-ocr \
 && rm -f /usr/share/tesseract-ocr/*/tessdata/*.traineddata \
 && rm -rf /var/lib/apt/lists/*

COPY --from=fetch /build/root/opt/audiveris /opt/audiveris
COPY --from=fetch /build/tessdata /opt/tessdata

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py lyric_reread.py ./

RUN useradd --create-home --uid 10001 omr
USER omr

ENV PYTHONUNBUFFERED=1 \
    TESSDATA_PREFIX=/opt/tessdata \
    AUDIVERIS_BIN=/opt/audiveris/bin/Audiveris \
    PORT=8080

EXPOSE 8080
# One uvicorn worker: the app itself only runs one Audiveris job at a time.
CMD ["sh", "-c", "exec uvicorn app:app --host 0.0.0.0 --port ${PORT} --workers 1 --timeout-graceful-shutdown 10"]
