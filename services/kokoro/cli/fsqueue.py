#!/usr/bin/env python3
"""Host-local atomic job files and the shared GPU lock."""

import fcntl
import json
import os
import re
import tempfile

QUEUE_SUBDIRS = ("tmp", "pending", "processing", "done", "failed")
JOB_NAME = re.compile(r"\d+-[0-9a-f-]{36}\.json\Z")


def ensure_dirs(queue_dir):
    for name in QUEUE_SUBDIRS:
        os.makedirs(os.path.join(queue_dir, name), exist_ok=True)


def write_atomic(queue_dir, destination, data):
    fd, temporary = tempfile.mkstemp(prefix="kokoro-", dir=os.path.join(queue_dir, "tmp"))
    try:
        with os.fdopen(fd, "wb") as handle:
            os.fchmod(handle.fileno(), 0o660)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, destination)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def write_json(queue_dir, destination, value):
    write_atomic(queue_dir, destination, json.dumps(value).encode("utf-8"))


def sweep_stale(queue_dir):
    # The caller holds consumer.lock, so processing files belong to a dead run.
    for name in os.listdir(os.path.join(queue_dir, "processing")):
        if not JOB_NAME.fullmatch(name):
            continue
        source = os.path.join(queue_dir, "processing", name)
        if any(os.path.exists(os.path.join(queue_dir, state, name)) for state in ("done", "failed")):
            os.unlink(source)
        else:
            os.replace(source, os.path.join(queue_dir, "pending", name))
    # Only the locked consumer uses these temporary files.
    for name in os.listdir(os.path.join(queue_dir, "tmp")):
        if name.startswith("kokoro-"):
            os.unlink(os.path.join(queue_dir, "tmp", name))


def claim(queue_dir):
    for name in sorted(os.listdir(os.path.join(queue_dir, "pending"))):
        if not JOB_NAME.fullmatch(name):
            continue
        source = os.path.join(queue_dir, "pending", name)
        destination = os.path.join(queue_dir, "processing", name)
        try:
            os.rename(source, destination)
        except FileNotFoundError:
            continue
        try:
            with open(destination, "r") as handle:
                raw = handle.read(64 * 1024 + 1)
            if len(raw) > 64 * 1024:
                raise ValueError("Oversized queue request")
            descriptor = json.loads(raw)
            if not isinstance(descriptor, dict):
                raise ValueError("Expected an object")
        except (ValueError, UnicodeError):
            finish(queue_dir, {"_name": name}, {"error": "Invalid Kokoro queue request", "status": 502})
            continue
        descriptor["_name"] = name
        return descriptor
    return None


def finish(queue_dir, descriptor, result):
    name = descriptor["_name"]
    state = "failed" if "error" in result else "done"
    # Publish the complete result only after its WAV has been atomically written.
    write_json(queue_dir, os.path.join(queue_dir, state, name), {"result": result})
    try:
        os.unlink(os.path.join(queue_dir, "processing", name))
    except FileNotFoundError:
        pass


def acquire_lock(lock_path, blocking=True):
    os.makedirs(os.path.dirname(os.path.abspath(lock_path)), exist_ok=True)
    handle = open(lock_path, "a")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
    except BaseException:
        handle.close()
        raise
    return handle


def release_lock(handle):
    if handle is not None:
        try:
            fcntl.flock(handle, fcntl.LOCK_UN)
        finally:
            handle.close()
