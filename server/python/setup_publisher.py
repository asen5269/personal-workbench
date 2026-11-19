"""Install the reviewed SAU revision in the writable workbench data directory."""
import argparse
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import signal
import time
import urllib.request
import venv
import zipfile
from publisher_browser import find_browser

REVISION = "3847fff01f5434a8a32829833163cd6723cabc59"

state_path = None
lock_path = None

def run_step(arguments):
    child = subprocess.Popen(arguments)
    try:
        code = child.wait(timeout=900)
        if code:
            raise RuntimeError("依赖安装失败，请检查网络、Python 版本与包源")
    except BaseException:
        child.terminate()
        try:
            child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            child.kill()
        raise


def progress(status, message):
    payload = {"status": status, "message": message, "updated": int(time.time() * 1000)}
    if state_path:
        state_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print("WB_EVENT " + json.dumps({"type": "stage", **payload}, ensure_ascii=False), flush=True)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory")
    parser.add_argument("--index-url")
    args = parser.parse_args()
    root = Path(args.directory).resolve()
    root.mkdir(parents=True, exist_ok=True)
    global state_path, lock_path
    candidate = root / "install.lock"
    if candidate.exists():
        try:
            os.kill(int(candidate.read_text()), 0)
        except (ProcessLookupError, ValueError):
            candidate.unlink(missing_ok=True)
        else:
            raise RuntimeError("发布引擎已在安装，请等待完成")
    with candidate.open("x") as handle:
        handle.write(str(os.getpid()))
    lock_path = candidate
    state_path = root / "install-state.json"
    progress("running", "正在下载固定版本发布引擎")
    if not (3, 10) <= sys.version_info[:2] < (3, 13):
        raise RuntimeError("发布引擎需要 Python 3.10–3.12")
    source = root / "source"
    revision_file = source / ".revision"
    if not revision_file.exists() or revision_file.read_text().strip() != REVISION:
        print("下载固定版本 social-auto-upload", flush=True)
        request = urllib.request.Request(f"https://codeload.github.com/dreammis/social-auto-upload/zip/{REVISION}", headers={"User-Agent": "personal-workbench"})
        with urllib.request.urlopen(request, timeout=120) as response:
            archive = zipfile.ZipFile(io.BytesIO(response.read(80 * 1024 * 1024)))
        source.mkdir(exist_ok=True)
        for entry in archive.infolist():
            parts = Path(entry.filename).parts[1:]
            if not parts or entry.is_dir() or parts[0] not in {"uploader", "utils", "myUtils", "sau_commands", "pyproject.toml", "LICENSE", "README.md", "conf.example.py"}:
                continue
            target = source.joinpath(*parts).resolve()
            if not target.is_relative_to(source.resolve()):
                raise RuntimeError("引擎归档路径无效")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(entry))
        revision_file.write_text(REVISION, encoding="utf-8")
    python = root / "venv" / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
    if not python.exists():
        venv.EnvBuilder(with_pip=True).create(root / "venv")
    progress("running", "正在安装 Python 发布依赖")
    run_step([str(python), "-m", "pip", "install", "--disable-pip-version-check", "--timeout", "60", "--retries", "2", *(["--index-url", args.index_url] if args.index_url else []), "-r", str(Path(__file__).with_name("requirements-publisher.lock.txt"))])
    browser = find_browser()
    if not browser:
        progress("running", "正在下载发布专用 Chromium 浏览器")
        run_step([str(python), "-m", "patchright", "install", "chromium"])
    (root / "installed.json").write_text(json.dumps({"revision": REVISION, "python": str(python), "browser": browser}), encoding="utf-8")
    progress("complete", "发布引擎安装完成")

if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(SystemExit("安装已停止")))
    try:
        main()
    except BaseException as exc:
        progress("failed", str(exc))
        raise
    finally:
        if lock_path:
            lock_path.unlink(missing_ok=True)
