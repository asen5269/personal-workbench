import os
from pathlib import Path
import shutil
import sys

def find_browser():
    candidates = [os.environ.get("WORKBENCH_PUBLISHER_CHROME", "")]
    if sys.platform == "darwin":
        candidates += ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
    elif sys.platform == "win32":
        for name in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
            base = Path(os.environ.get(name, ""))
            candidates += [str(base / "Google/Chrome/Application/chrome.exe"), str(base / "Microsoft/Edge/Application/msedge.exe")]
    else:
        candidates += [shutil.which(name) for name in ("google-chrome", "chromium", "chromium-browser")]
    return next((str(Path(p).resolve()) for p in candidates if p and Path(p).is_file()), "")
