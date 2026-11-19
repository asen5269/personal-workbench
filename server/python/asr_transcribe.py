"""离线中文转写：SeACo-Paraformer（ONNX 量化）+ FSMN 语音检测 + CT 标点。

用法：python -I asr_transcribe.py <模型目录> <16k 单声道 16 位 WAV> [热词，空格分隔]
- 进度逐行写到 stderr：PROGRESS <已完成段> <总段数>
- 结果以 JSON 写到 stdout：{"duration", "text", "lines": [{"start", "end", "text", "flag"}]}

模型目录结构：seaco/（model_quant.onnx + model_eb_quant.onnx）、vad/、punc/。
"""
import json
import os
import re
import sys
import types
import wave

import numpy as np

# funasr_onnx 只在读取音频文件路径时才用 librosa；这里始终传入数组，用占位模块省掉 librosa 及其依赖（约 200MB）
sys.modules.setdefault("librosa", types.ModuleType("librosa"))
from funasr_onnx import CT_Transformer, Fsmn_vad, SeacoParaformer  # noqa: E402

SAMPLE_RATE = 16000
PUNCT = "，。？！；、：,.?!;:"


def read_wav(path):
    with wave.open(path, "rb") as f:
        if f.getframerate() != SAMPLE_RATE or f.getnchannels() != 1 or f.getsampwidth() != 2:
            raise SystemExit("需要 16kHz 单声道 16 位 WAV")
        return np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0


def speech_prob(vad, pcm):
    """FSMN 每 10ms 一帧的语音概率。funasr_onnx 自带的后处理在背景音乐下找不到停顿，只会按时长硬切，所以只取模型分数，切分自己做。"""
    feats, feats_len = vad.extract_feat([pcm])
    cache = vad.prepare_cache([])
    probs = []
    for offset in range(0, int(feats_len[0]), 6000):
        scores, cache = vad.infer([feats[:, offset:offset + 6000, :], *cache])
        probs.append(1.0 - scores[0][:, 0])  # 第 0 类是静音
    return np.concatenate(probs) if probs else np.zeros(0)


def segment(prob, threshold=0.5, min_silence=80, min_speech=30, max_frames=6000, soft_min=3000):
    """在 ≥800ms 的停顿处切分；仍超过 60 秒的段，在 30–60 秒内最长的停顿处再切，避免切在字中间。返回毫秒区间。"""
    speech = prob > threshold
    n = len(speech)
    silences, i = [], 0
    while i < n:
        if speech[i]:
            i += 1
            continue
        j = i
        while j < n and not speech[j]:
            j += 1
        silences.append((i, j))
        i = j
    pieces, position = [], 0
    for a, b in silences:
        if b - a >= min_silence or a == 0 or b == n:
            if a - position >= min_speech:
                pieces.append([position, a])
            position = b
    if n - position >= min_speech:
        pieces.append([position, n])
    result = []
    for start, end in pieces:
        while end - start > max_frames:
            inner = [(a, b) for a, b in silences if start + soft_min <= a and b <= start + max_frames]
            if inner:
                a, b = max(inner, key=lambda x: x[1] - x[0])
                cut = (a + b) // 2
            else:
                cut = start + soft_min + int(np.argmin(prob[start + soft_min:start + max_frames]))
            result.append([start, cut])
            start = cut
        result.append([start, end])
    return [[a * 10, b * 10] for a, b in result]


def restore_punctuation(punc, texts):
    """整篇加标点（上下文更完整），再按字数拆回各段。"""
    raw = "".join(texts)
    if not raw:
        return texts
    marked = punc(raw)[0]
    out, k = [], 0
    for text in texts:
        piece, need = "", len(text)
        while k < len(marked) and need:
            piece += marked[k]
            if marked[k] not in PUNCT:
                need -= 1
            k += 1
        while k < len(marked) and marked[k] in PUNCT:
            piece += marked[k]
            k += 1
        out.append(piece)
    return out


def split_lines(start, end, text, max_chars=22):
    """把一段拆成字幕行：在标点处断开，太短的并到下一行；时间按字数比例估算。"""
    parts = [p for p in re.split(r"(?<=[，。？！；、,.?!;])", text) if p]
    lines, buffer = [], ""
    for part in parts:
        if buffer and len(buffer) + len(part) > max_chars:
            lines.append(buffer)
            buffer = ""
        buffer += part
        if re.search(r"[。？！?!]$", buffer):
            lines.append(buffer)
            buffer = ""
    if buffer:
        lines.append(buffer)
    total = sum(len(re.sub(f"[{PUNCT}]", "", line)) for line in lines) or 1
    result, cursor = [], start
    for line in lines:
        share = len(re.sub(f"[{PUNCT}]", "", line)) / total
        line_end = end if line is lines[-1] else round(cursor + (end - start) * share)
        result.append({"start": cursor, "end": line_end, "text": line})
        cursor = line_end
    return result


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    models, wav_path = sys.argv[1], sys.argv[2]
    hotwords = " ".join(sys.argv[3].split()) if len(sys.argv) > 3 else ""
    pcm = read_wav(wav_path)
    duration = len(pcm) / SAMPLE_RATE
    vad = Fsmn_vad(f"{models}/vad", quantize=True)
    segments = [s for s in segment(speech_prob(vad, pcm)) if s[1] - s[0] > 100]
    # seaco 目录里有未量化的 model.onnx + model_eb.onnx 时优先用（略准，约 960MB、慢一成）；
    # 离线引擎包只带 int8 量化版，会自动用量化版。WORKBENCH_ASR_FULL=0 可强制用量化版，=1 强制用未量化版。
    seaco = f"{models}/seaco"
    full = os.path.exists(f"{seaco}/model.onnx") and os.path.exists(f"{seaco}/model_eb.onnx")
    asr = SeacoParaformer(seaco, batch_size=1, quantize=os.environ.get("WORKBENCH_ASR_FULL", "1" if full else "0") != "1")
    texts = []
    for index, (start, end) in enumerate(segments):
        clip = pcm[start * SAMPLE_RATE // 1000:end * SAMPLE_RATE // 1000]
        preds = asr(clip, hotwords)[0]["preds"]
        texts.append((preds if isinstance(preds, str) else preds[0]).replace(" ", ""))
        print(f"PROGRESS {index + 1} {len(segments)}", file=sys.stderr, flush=True)
    texts = restore_punctuation(CT_Transformer(f"{models}/punc", quantize=True), texts)
    lines = []
    for (start, end), text in zip(segments, texts):
        if not text:
            continue
        chars = len(re.sub(f"[{PUNCT}]", "", text))
        # 很长却字很少：多半是背景音乐或音效被识别成了字，提示人工确认
        flag = "sparse" if (end - start) > 8000 and chars / ((end - start) / 1000) < 1.2 else ""
        for line in split_lines(start, end, text):
            lines.append({**line, "flag": flag})
    json.dump({"duration": duration, "text": "".join(texts), "lines": lines, "hotwords": hotwords}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
