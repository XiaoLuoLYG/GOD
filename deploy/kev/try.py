"""Start an isolated Kev CPU process for one GOD experiment on a Linux host."""

import json
import os
import platform
import secrets
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / ".god" / "kev"
SCENE = ROOT / "agentsociety/quick_experiments/hypothesis_kev_reading_club/experiment_1"
CHECKPOINT = "jaredpalmer/kev-0.8b@v1.0"
REVISION = "8a7112ba714dabcf36c3ea76c31088f55c023ac6"


def prepare():
    if sys.platform != "linux" or platform.machine() != "x86_64":
        raise SystemExit("This launcher uses Linux x86-64 CPU wheels. Use the Colab notebook on other devices.")
    if not shutil.which("uv"):
        raise SystemExit("Install uv on the CPU host or open deploy/kev/club.ipynb in Colab.")
    print("Preparing GOD and Kev-0.8B on this Linux host…", flush=True)
    WORK.mkdir(exist_ok=True, parents=True)
    os.environ.update(OMP_NUM_THREADS="2", MKL_NUM_THREADS="2", TOKENIZERS_PARALLELISM="false",
                      UV_PROJECT_ENVIRONMENT=str(WORK / "god"), PYTHON_DOTENV_DISABLED="1",
                      OTEL_SDK_DISABLED="true", LITELLM_LOCAL_MODEL_COST_MAP="true")
    subprocess.run(["uv", "sync", "--locked", "--no-dev", "--python", "3.11"], cwd=ROOT / "agentsociety", check=True)
    python = WORK / "model/bin/python"
    if not python.exists():
        subprocess.run(["uv", "venv", "--python", "3.12", str(WORK / "model")], check=True)
    subprocess.run(["uv", "pip", "install", "--python", str(python), "--torch-backend", "cpu",
                    "torch==2.8.0+cpu", f"kev[serve] @ https://github.com/jaredpalmer/kev/archive/{REVISION}.tar.gz"],
                   check=True)
    return python


def run():
    # Validate inputs and handle --help before installing anything.
    if sys.argv[1:] in (["--label-notices"], ["--label-notices", "--include-training"]):
        task = [str(Path(__file__).with_name("notices.py")), "--score", *sys.argv[2:]]
    elif sys.argv[1:2] == ["--compare"]:
        from compare import parse_args
        parse_args(sys.argv[2:])
        task = [str(Path(__file__).with_name("compare.py")), *sys.argv[2:]]
    else:
        sys.path.insert(0, str(SCENE))
        from run import parse_args
        parse_args()
        task = [str(SCENE / "run.py"), *sys.argv[1:]]
    run_task(task)


def run_task(task):
    python = prepare()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    base = f"http://127.0.0.1:{port}/v1"
    key = secrets.token_urlsafe()
    probe = Request(base + "/models", headers={"Authorization": "Bearer " + key})
    command = [str(python), "-m", "kev.serve", "--run", CHECKPOINT, "--device", "cpu",
               "--host", "127.0.0.1", "--port", str(port)]
    print("Loading Kev-0.8B on CPU. The first run downloads its weights to the runtime.", flush=True)
    process = subprocess.Popen(command, env={**os.environ, "KEV_API_KEY": key})
    try:
        deadline = time.monotonic() + 600
        while time.monotonic() < deadline and process.poll() is None:
            try:
                with urlopen(probe, timeout=4) as response:
                    models = json.load(response)
                break
            except (URLError, TimeoutError):
                time.sleep(2)
        else:
            raise RuntimeError("Kev failed to start. Check the model download and available RAM.")
        if not any(m.get("run") == CHECKPOINT and m.get("device") == "cpu" for m in models["models"]):
            raise RuntimeError("Unexpected model or device")
        (WORK / "kev-model.json").write_text(json.dumps(models), encoding="utf-8")
        print(f"Running {CHECKPOINT} in GOD", flush=True)
        subprocess.run([str(WORK / "god/bin/python"), *task],
                       env={**os.environ, "GOD_KEV_URL": base + "/systemone", "GOD_KEV_KEY": key}, check=True)
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    run()
