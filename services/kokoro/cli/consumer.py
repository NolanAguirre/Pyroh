#!/usr/bin/env python3
"""Separately supervised Kokoro filesystem queue consumer."""

import io
import json
import math
import os
from pathlib import Path
import sys
import signal
import threading
import time
import traceback
import wave

import fsqueue

KOKORO_DEVICE = os.environ.get("KOKORO_DEVICE", "cpu")
KOKORO_CPU_THREADS = int(os.environ.get("KOKORO_CPU_THREADS", "2"))
GPU_LOCK_PATH = os.environ.get("GPU_LOCK_PATH", "/tmp/gpu.lock")
QUEUE_DIR = os.path.abspath(os.environ.get("QUEUE_DIR", "/tmp/harness/queues/kokoro"))
KOKORO_STARTUP_TIMEOUT_MS = int(os.environ.get("KOKORO_STARTUP_TIMEOUT_MS", "300000"))
REPO_ID = "hexgrad/Kokoro-82M"
SAMPLE_RATE = 24000
MAX_AUDIO_BYTES = 32 * 1024 * 1024
def load():
    # Start the watchdog before importing ML libraries or fetching weights.
    global np, torch
    import numpy as np
    import torch
    from kokoro import KModel, KPipeline
    from loguru import logger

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
            except BaseException:
                # Do not release the GPU lock with live model weights in VRAM.
                traceback.print_exc(file=sys.stderr)
                os._exit(1)
            fsqueue.release_lock(lock)


def run_consumer():
    if not 1000 <= KOKORO_STARTUP_TIMEOUT_MS <= 900000:
        raise ValueError("KOKORO_STARTUP_TIMEOUT_MS must be from 1000 to 900000")
    fsqueue.ensure_dirs(QUEUE_DIR)
    # Prevent a second consumer from recovering a live consumer's jobs.
    owner = fsqueue.acquire_lock(os.path.join(QUEUE_DIR, "consumer.lock"), blocking=False)
    state = {"running": True, "ready": False, "job": None,
             "deadline": time.monotonic() + KOKORO_STARTUP_TIMEOUT_MS / 1000}
    guard = threading.RLock()
    finished = threading.Event()
    status_path = os.path.join(QUEUE_DIR, "consumer.json")

    def publish_status():
        fsqueue.write_json(QUEUE_DIR, status_path, {
            "ready": state["ready"] and state["running"],
            "busy": state["job"] is not None,
            "updated_at": int(time.time() * 1000),
        })

    def handle_signal(signum, frame):
        state["running"] = False

    def watch():
        last_status = 0
        while not finished.wait(0.1):
            try:
                with guard:
                    now = time.monotonic()
                    if state["deadline"] is not None and now >= state["deadline"]:
                        state["ready"] = False
                        publish_status()
                        if state["job"] is not None:
                            fsqueue.finish(QUEUE_DIR, state["job"], {
                                "error": "Kokoro synthesis timed out. Try shorter text", "status": 504,
                            })
                        print("Kokoro consumer deadline exceeded; restarting", file=sys.stderr, flush=True)
                        # Hard exit also stops hung native inference and releases GPU memory.
                        os._exit(1)
                    if now - last_status >= 1:
                        publish_status()
                        last_status = now
            except BaseException:
                traceback.print_exc(file=sys.stderr)
                os._exit(1)

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)
    fsqueue.sweep_stale(QUEUE_DIR)
    publish_status()
    watchdog = threading.Thread(target=watch, daemon=True)
    watchdog.start()
    try:
        model, pipelines, voice_ids = load()
        device = KOKORO_DEVICE
        if device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        if device == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("CUDA is unavailable. Install cu126 dependencies and driver, or set KOKORO_DEVICE=cpu")
        with guard:
            state["deadline"] = None
            state["ready"] = True
            publish_status()
        print("Kokoro consumer ready on " + device + ", watching " + QUEUE_DIR, file=sys.stderr, flush=True)
        while state["running"]:
            descriptor = fsqueue.claim(QUEUE_DIR)
            if descriptor is None:
                time.sleep(0.05)
                continue
            expires_at = descriptor.get("expires_at")
            if isinstance(expires_at, bool) or not isinstance(expires_at, (int, float)) or not math.isfinite(expires_at):
                fsqueue.finish(QUEUE_DIR, descriptor, {"error": "Invalid Kokoro job deadline", "status": 502})
                continue
            remaining = expires_at / 1000 - time.time()
            if remaining <= 0:
                fsqueue.finish(QUEUE_DIR, descriptor, {"error": "Kokoro synthesis timed out. Try shorter text", "status": 504})
                continue
            with guard:
                state["job"] = descriptor
                state["deadline"] = time.monotonic() + min(remaining, 300)
                publish_status()
            fatal = False
            try:
                audio = synthesize(model, pipelines, voice_ids, device, descriptor)
                fsqueue.write_atomic(QUEUE_DIR, os.path.join(QUEUE_DIR, "done", descriptor["_name"] + ".wav"), audio)
                result = {"audioBytes": len(audio)}
            except OverflowError as error:
                result = {"error": str(error), "status": 413}
            except Exception:
                traceback.print_exc(file=sys.stderr)
                result = {"error": "Kokoro inference failed. See the consumer log", "status": 502}
                fatal = True
            with guard:
                fsqueue.finish(QUEUE_DIR, descriptor, result)
                state["job"] = None
                state["deadline"] = None
                if fatal:
                    state["ready"] = False
                publish_status()
            if fatal:
                # Let s6 recover a potentially damaged CUDA context in a new process.
                raise RuntimeError("Restarting after Kokoro inference failure")
    finally:
        finished.set()
        watchdog.join()
        try:
            state["ready"] = False
            state["job"] = None
            publish_status()
        finally:
            fsqueue.release_lock(owner)


def main():
    if sys.argv[1:] == ["--download"]:
        load()
        print("Kokoro model and English voices are cached", file=sys.stderr)
        return
    if sys.argv[1:]:
        raise ValueError("Only --download is supported")
    run_consumer()


if __name__ == "__main__":
    main()
