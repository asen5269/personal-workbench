"""Desktop QR support: users scan the visible browser; no terminal QR decoding."""
import base64
from datetime import datetime
from pathlib import Path

def build_login_qrcode_path(account_file, suffix="login_qrcode"):
    path = Path(account_file)
    return path.with_name(path.stem + "_" + suffix + "_" + datetime.now().strftime("%Y%m%d_%H%M%S") + ".png")

def save_data_url_image(data_url, output_path):
    header, content = data_url.split(",", 1)
    if not header.startswith("data:image/") or ";base64" not in header:
        raise ValueError("二维码图片格式无效")
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(base64.b64decode(content, validate=True))
    return output_path

def remove_qrcode_file(path):
    if path and Path(path).is_file():
        Path(path).unlink()
        return True
    return False

def decode_qrcode_from_path(path):
    return None

def print_terminal_qrcode(*args, **kwargs):
    return None
