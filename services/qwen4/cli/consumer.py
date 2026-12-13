import argparse
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

from fsqueue import Queue, acquire_lock, read_json

QUEUE_DIR = os.environ.get("QUEUE_DIR", "/var/lib/harness/queues/qwen4")
GPU_LOCK_PATH = os.environ.get("GPU_LOCK_PATH", "/tmp/gpu.lock")
MODEL_REVISION = os.environ.get("MODEL_REVISION", "c93e56b88723044caa5fb44d752795e41f7a0cc8")
MODEL = "Qwen/Qwen4-35B-A3B"


def process_job(queue, directory, worker_lock, state):
    request = read_json(directory / "request.json")
    gpu_lock = None
    child = None
    try:
        while state["running"] and time.time() < request["deadline"]:
            try:
                gpu_lock = acquire_lock(GPU_LOCK_PATH)
                break
            except BlockingIOError:
                time.sleep(0.25)
        if not state["running"]:
            raise InterruptedError("Worker stopped")
        if gpu_lock is None or time.time() >= request["deadline"]:
            raise TimeoutError("Response deadline exceeded")
        # Inherited locks outlive the supervisor if it dies during GPU work.
        # A fresh process per job releases all model memory before the GPU unlock.
        child = subprocess.Popen(
            [sys.executable, "-u", str(Path(__file__).with_name("inference.py")), str(directory)],
            pass_fds=(worker_lock.fileno(), gpu_lock.fileno()),
        )
        while child.poll() is None:
            if not state["running"]:
                raise InterruptedError("Worker stopped")
            remaining = request["deadline"] - time.time()
            if remaining <= 0:
                raise TimeoutError("Response deadline exceeded")
            try:
                child.wait(timeout=min(remaining, 0.25))
            except subprocess.TimeoutExpired:
                pass
        if time.time() >= request["deadline"]:
            raise TimeoutError("Response deadline exceeded")
        result_path = directory / "result.json"
        if child.returncode != 0 or not result_path.exists():
            raise RuntimeError("Inference process exited without a result")
        result = read_json(result_path)
        if result.get("error"):
            queue.fail(directory, result["error"]["message"], result["error"]["code"])
            return
        response = read_json(directory / "response.json")
        status = "incomplete" if result["exhausted"] else "completed"
        response.update(
            status=status,
            completed_at=int(time.time()) if status == "completed" else None,
            output=[{
                "id": "msg_" + request["id"][5:],
                "type": "message",
                "status": status,
                "role": "assistant",
                "content": [{"type": "output_text", "text": result["text"], "annotations": []}],
            }],
            usage=result["usage"],
            error=None,
            incomplete_details={"reason": "max_output_tokens"} if result["exhausted"] else None,
        )
        queue.finish(directory, response)
    except Exception as error:
        print("qwen4 job " + directory.name + ": " + str(error), file=sys.stderr, flush=True)
        queue.fail(directory, str(error)[:2048])
    finally:
        if child is not None and child.poll() is None:
            child.kill()
            child.wait()
        if gpu_lock is not None:
            gpu_lock.close()


def main():
    parser = argparse.ArgumentParser(description="Qwen4 generic text queue consumer")
    parser.add_argument("--download", action="store_true", help="Explicitly download model files on the inference host")
    arguments = parser.parse_args()
    os.umask(0o007)
    if arguments.download:
        from huggingface_hub import snapshot_download
        snapshot_download(MODEL, revision=MODEL_REVISION)
        return
    queue = Queue(QUEUE_DIR)
    try:
        worker_lock = acquire_lock(queue.root / "worker.lock")
    except BlockingIOError:
        sys.exit("Another qwen4 worker owns this queue")
    state = {"running": True}

    def stop(signum, frame):
        state["running"] = False

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    with worker_lock:
        queue.recover()
        last_sweep = 0
        while state["running"]:
            if time.monotonic() - last_sweep >= 5:
                queue.sweep()
                last_sweep = time.monotonic()
            directory = queue.claim()
            if directory is None:
                time.sleep(0.25)
                continue
            process_job(queue, directory, worker_lock, state)


if __name__ == "__main__":
    main()
