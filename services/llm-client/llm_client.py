"""Small HTTP client for Harness text runs, shared by text model consumers."""

import json
import math
import os
import signal
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

LLM_REMOTE_ENABLED = os.environ.get("LLM_REMOTE_ENABLED", "false").strip().lower()
LLM_REMOTE_URL = os.environ.get("LLM_REMOTE_URL", "http://127.0.0.1:6000/api/run").strip()
LLM_REMOTE_PROVIDER = os.environ.get("LLM_REMOTE_PROVIDER", "").strip()
LLM_REMOTE_MODEL = os.environ.get("LLM_REMOTE_MODEL", "").strip()
ENABLED = LLM_REMOTE_ENABLED in ("1", "true", "yes", "on")
MAX_RESPONSE_BYTES = 4 * 1024 * 1024


def validate_config():
    if LLM_REMOTE_ENABLED not in ("", "0", "false", "no", "off", "1", "true", "yes", "on"):
        raise ValueError("LLM_REMOTE_ENABLED must be true or false")
    if not ENABLED:
        return
    url = urllib.parse.urlsplit(LLM_REMOTE_URL)
    if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password or url.fragment:
        raise ValueError("LLM_REMOTE_URL must be an HTTP endpoint URL without credentials or a fragment")
    if not LLM_REMOTE_PROVIDER or not LLM_REMOTE_MODEL:
        raise ValueError("Remote mode requires LLM_REMOTE_PROVIDER and LLM_REMOTE_MODEL")


def generate(messages, max_new_tokens, timeout_seconds=60):
    validate_config()
    if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
        raise TimeoutError("Generation exceeded its overall timeout")
    request = urllib.request.Request(
        LLM_REMOTE_URL,
        data=json.dumps({
            "provider": LLM_REMOTE_PROVIDER,
            "model": LLM_REMOTE_MODEL,
            "messages": messages,
            "max_new_tokens": max_new_tokens,
            "timeout_seconds": timeout_seconds,
        }).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as error:
        with error:
            detail = error.read(4096).decode("utf-8", errors="replace")
        try:
            detail = json.loads(detail).get("error", "")
        except (ValueError, AttributeError):
            detail = ""
        raise RuntimeError("Harness run HTTP " + str(error.code) + (": " + str(detail) if detail else "")) from error
    if len(raw) > MAX_RESPONSE_BYTES:
        raise RuntimeError("Harness run response exceeds the size limit")
    result = json.loads(raw)
    if not isinstance(result, dict) or not isinstance(result.get("text"), str) or not result["text"].strip():
        raise RuntimeError("Harness run returned no text")
    return result["text"]


def run_consumer(queue_dir, handler, queue, poll_seconds=0.05):
    # Remote mode shares the existing queue protocol without taking a GPU lock.
    validate_config()
    queue.ensure_dirs(queue_dir)
    queue.sweep_stale(queue_dir)
    state = {"running": True}

    def stop(signum, frame):
        state["running"] = False

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    sys.stderr.write("remote consumer ready, watching " + queue_dir + "\n")
    sys.stderr.flush()
    while state["running"]:
        descriptor = queue.claim(queue_dir)
        if descriptor is None:
            time.sleep(poll_seconds)
            continue
        try:
            handler.process(descriptor)
            queue._finish(queue_dir, descriptor, ok=True)
        except Exception as error:
            sys.stderr.write("job " + str(descriptor.get("_name")) + " failed: " + str(error) + "\n")
            queue._finish(queue_dir, descriptor, ok=False)
