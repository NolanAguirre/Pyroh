import fcntl
import json
import os
import re
import shutil
import tempfile
import time
from pathlib import Path

RESPONSE_ID = re.compile(r"resp_[0-9a-f]{32}\Z")
TERMINAL = ("completed", "failed", "incomplete")


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def read_json(path):
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def atomic_json(path, value):
    path = Path(path)
    descriptor, temporary = tempfile.mkstemp(prefix=".write-", dir=path.parent)
    try:
        os.fchmod(descriptor, 0o660)
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=True, allow_nan=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        sync_directory(path.parent)
    finally:
        Path(temporary).unlink(missing_ok=True)


def acquire_lock(path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = open(path, "a+")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BaseException:
        handle.close()
        raise
    return handle


class Queue:
    def __init__(self, directory):
        self.root = Path(directory)
        if not self.root.is_absolute():
            raise ValueError("QUEUE_DIR must be absolute")
        self.jobs = self.root / "jobs"
        self.temporary = self.root / "tmp"
        self.jobs.mkdir(parents=True, exist_ok=True, mode=0o2770)
        self.temporary.mkdir(parents=True, exist_ok=True, mode=0o2770)

    def directories(self):
        return sorted(
            (entry for entry in self.jobs.iterdir() if RESPONSE_ID.fullmatch(entry.name) and entry.is_dir()),
            key=lambda entry: entry.stat().st_mtime_ns,
        )

    def finish(self, directory, response):
        # Never move the response between queue states: readers see old or new JSON.
        atomic_json(directory / "response.json", response)
        (directory / "pending").unlink(missing_ok=True)
        (directory / "processing").unlink(missing_ok=True)
        (directory / "result.json").unlink(missing_ok=True)
        sync_directory(directory)

    def fail(self, directory, message, code="server_error"):
        response = read_json(directory / "response.json")
        if response["status"] in TERMINAL:
            self.finish(directory, response)
            return
        response.update(status="failed", error={"code": code, "message": message}, incomplete_details=None)
        self.finish(directory, response)

    def recover(self):
        # The caller must own worker.lock before touching abandoned claims.
        for directory in self.directories():
            if (directory / "processing").exists():
                self.fail(directory, "Worker stopped before committing the response")

    def sweep(self):
        now = time.time()
        for directory in self.directories():
            request = read_json(directory / "request.json")
            if now >= request["retain_until"]:
                retired = self.temporary / ("retired-" + directory.name)
                os.replace(directory, retired)
                sync_directory(self.jobs)
                sync_directory(self.temporary)
                shutil.rmtree(retired)
            elif now >= request["deadline"] and read_json(directory / "response.json")["status"] not in TERMINAL:
                self.fail(directory, "Response deadline exceeded")
        # Unpublished API directories cannot represent acknowledged jobs.
        for entry in self.temporary.iterdir():
            try:
                expired = entry.stat().st_mtime < now - 3600
            except FileNotFoundError:
                continue
            if expired:
                if entry.is_dir():
                    shutil.rmtree(entry)
                else:
                    entry.unlink()

    def claim(self):
        for directory in self.directories():
            try:
                os.rename(directory / "pending", directory / "processing")
            except FileNotFoundError:
                continue
            sync_directory(directory)
            response = read_json(directory / "response.json")
            if response["status"] in TERMINAL:
                self.finish(directory, response)
                continue
            response["status"] = "in_progress"
            atomic_json(directory / "response.json", response)
            return directory
        return None
