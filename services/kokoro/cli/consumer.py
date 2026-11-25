#!/usr/bin/env python3
"""Persistent Kokoro worker owned by the Node API, with framed stdout audio."""

import io
import json
import math
import os
from pathlib import Path
import sys
import traceback
import wave

# Keep library progress/log output out of the binary protocol.
PROTOCOL = sys.stdout.buffer
sys.stdout = sys.stderr

import numpy as np
import torch
from kokoro import KModel, KPipeline
from loguru import logger

import fsqueue

KOKORO_DEVICE = os.environ.get("KOKORO_DEVICE", "cpu")
KOKORO_CPU_THREADS = int(os.environ.get("KOKORO_CPU_THREADS", "2"))
GPU_LOCK_PATH = os.environ.get("GPU_LOCK_PATH", "/tmp/gpu.lock")
REPO_ID = "hexgrad/Kokoro-82M"
SAMPLE_RATE = 24000
MAX_AUDIO_BYTES = 32 * 1024 * 1024
MAX_REQUEST_BYTES = 32 * 1024


def send(message, audio=None):
    PROTOCOL.write(json.dumps(message).encode("utf-8") + b"\n")
    if audio is not None:
        PROTOCOL.write(audio)
    PROTOCOL.flush()


def load():
    if not 1 <= KOKORO_CPU_THREADS <= 64:
        raise ValueError("KOKORO_CPU_THREADS must be from 1 to 64")
    if KOKORO_DEVICE not in ("cpu", "cuda", "auto"):
        raise ValueError("KOKORO_DEVICE must be cpu, cuda or auto")
    torch.set_num_threads(KOKORO_CPU_THREADS)
    logger.remove()
    logger.add(sys.stderr, level="WARNING")
    model = KModel(repo_id=REPO_ID).to("cpu").eval()
    catalog = json.loads((Path(__file__).resolve().parent.parent / "voices.json").read_text())
    pipelines = {}
    for voice in catalog:
        language = voice["id"][0]
        if language not in pipelines:
            pipelines[language] = KPipeline(lang_code=language, repo_id=REPO_ID, model=model)
        pipelines[language].load_voice(voice["id"])
    return model, pipelines, {voice["id"] for voice in catalog}


def synthesize(model, pipelines, voice_ids, device, request):
    if not isinstance(request, dict):
        raise ValueError("Expected a JSON object")
    text = request.get("text")
    voice = request.get("voice")
    speed = request.get("speed", 1)
    if not isinstance(text, str) or not text.strip():
        raise ValueError("text must be a nonempty string")
    if len(text.encode("utf-16-le")) > 8000 or len(text.encode("utf-8")) > 16000:
        raise ValueError("text exceeds the request limit")
    if not isinstance(voice, str) or voice not in voice_ids:
        raise ValueError("Unknown Kokoro voice")
    if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not math.isfinite(speed) or not 0.5 <= speed <= 2:
        raise ValueError("speed must be from 0.5 to 2")

    lock = None
    output = io.BytesIO()
    try:
        if device == "cuda":
            # Share the generated GPU lock with the other ML services. The model
            # stays loaded in RAM between requests and only occupies VRAM while
            # this worker owns the lock.
            lock = fsqueue.acquire_lock(GPU_LOCK_PATH)
            model.to("cuda")
        with wave.open(output, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(SAMPLE_RATE)
            total = 44
            with torch.inference_mode():
                for _, _, audio in pipelines[voice[0]](text, voice=voice, speed=speed):
                    if audio is None:
                        continue
                    samples = audio.detach().cpu().numpy().reshape(-1)
                    if not np.isfinite(samples).all():
                        raise RuntimeError("Kokoro produced nonfinite audio")
                    total += samples.size * 2
                    if total > MAX_AUDIO_BYTES:
                        raise OverflowError("Kokoro audio exceeds 32 MiB. Use shorter text")
                    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
                    wav.writeframesraw(pcm)
            if total == 44:
                raise RuntimeError("Kokoro produced no audio")
        return output.getvalue()
    finally:
        if lock is not None:
            try:
                model.to("cpu")
                torch.cuda.empty_cache()
            finally:
                fsqueue.release_lock(lock)


def main():
    model, pipelines, voice_ids = load()
    if sys.argv[1:] == ["--download"]:
        print("Kokoro model and English voices are cached", file=sys.stderr)
        return
    if sys.argv[1:]:
        raise ValueError("Only --download is supported")
    device = KOKORO_DEVICE
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA is unavailable. Install the cu126 dependencies and driver, or set KOKORO_DEVICE=cpu")
    print("Kokoro worker ready on " + device, file=sys.stderr)
    send({"ready": True})
    while True:
        line = sys.stdin.buffer.readline(MAX_REQUEST_BYTES + 1)
        if not line:
            return
        if len(line) > MAX_REQUEST_BYTES or not line.endswith(b"\n"):
            raise ValueError("Worker request exceeds the protocol limit")
        try:
            request = json.loads(line)
            audio = synthesize(model, pipelines, voice_ids, device, request)
            send({"audioBytes": len(audio)}, audio)
        except OverflowError as error:
            send({"error": str(error), "status": 413})
        except Exception:
            traceback.print_exc(file=sys.stderr)
            # An inference failure can leave a CUDA context unusable. Exit after
            # the error so the Node owner recovers with a fresh worker.
            send({"error": "Kokoro inference failed. See the service log", "status": 502})
            return


if __name__ == "__main__":
    main()
