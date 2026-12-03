"""离线中文转写：SeACo-Paraformer（ONNX 量化）+ FSMN 语音检测 + CT 标点 + 可选 CAM++ 说话人分离。

用法：python -I -X utf8 asr_transcribe.py <模型目录> <16k 单声道 16 位 WAV> [热词，空格分隔] [--diarize] [--speakers N]
- 进度逐行写到 stderr：PROGRESS <已完成段> <总段数>
- 结果以 JSON 写到 stdout：{"duration", "text", "lines": [{"start", "end", "text", "flag", "speaker"?}], "speakers"?: [...]}

模型目录结构：seaco/（model_quant.onnx + model_eb_quant.onnx）、vad/、punc/、speaker/campplus.onnx（可选）。
"""
import argparse
import json
import os
import re
import sys
import types
import wave

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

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


def _extract_fbank(pcm):
    import kaldi_native_fbank as knf

    opts = knf.FbankOptions()
    opts.frame_opts.samp_freq = SAMPLE_RATE
    opts.frame_opts.dither = 0.0
    opts.frame_opts.snip_edges = False
    opts.mel_opts.num_bins = 80
    opts.mel_opts.low_freq = 20.0
    fb = knf.OnlineFbank(opts)
    fb.accept_waveform(SAMPLE_RATE, pcm.tolist())
    fb.input_finished()
    n = fb.num_frames_ready
    if n < 10:
        return None
    feats = np.asarray([fb.get_frame(i) for i in range(n)], dtype=np.float32)
    feats -= feats.mean(axis=0, keepdims=True)
    return feats


def _extract_window_embeddings(sess, pcm, segments, win_ms=1500, step_ms=750, batch_size=32):
    """在所有语音区间上按 1.5s 滑窗（步长 0.75s）批量提取 CAM++ 声纹向量。
    这样即使剪辑过的视频/直播连麦里说话人无缝切换（0 静音），也能在句级准确切分说话人。
    """
    windows = []  # (start_ms, end_ms, feats)
    for seg_start, seg_end in segments:
        dur = seg_end - seg_start
        if dur < 400:
            continue
        if dur <= win_ms:
            clip = pcm[seg_start * SAMPLE_RATE // 1000:seg_end * SAMPLE_RATE // 1000]
            f = _extract_fbank(clip)
            if f is not None:
                windows.append((seg_start, seg_end, f))
        else:
            pos = seg_start
            while pos < seg_end:
                end = min(pos + win_ms, seg_end)
                if end - pos < 600 and pos > seg_start:
                    # 尾部不足 0.6s 时向前对齐取完整窗口，避免短尾噪声
                    pos = max(seg_start, seg_end - win_ms)
                    end = seg_end
                clip = pcm[pos * SAMPLE_RATE // 1000:end * SAMPLE_RATE // 1000]
                f = _extract_fbank(clip)
                if f is not None:
                    windows.append((pos, end, f))
                if end >= seg_end:
                    break
                pos += step_ms

    if not windows:
        return [], np.zeros((0, 192), dtype=np.float32)

    input_name = sess.get_inputs()[0].name
    # 按帧数分组批量推理（完整 1.5s 窗口帧数完全一致，可 N=32 批量跑，14 分钟音频仅需约 6 秒）
    by_len = {}
    for idx, (_, _, f) in enumerate(windows):
        by_len.setdefault(f.shape[0], []).append(idx)

    embs = np.zeros((len(windows), 192), dtype=np.float32)
    for indices in by_len.values():
        for i in range(0, len(indices), batch_size):
            chunk = indices[i:i + batch_size]
            batch = np.stack([windows[k][2] for k in chunk])
            out = sess.run(None, {input_name: batch})[0]
            norms = np.linalg.norm(out, axis=1, keepdims=True)
            out = out / np.maximum(norms, 1e-8)
            for pos, k in enumerate(chunk):
                embs[k] = out[pos]

    spans = [(s, e) for s, e, _ in windows]
    return spans, embs


def _kmeans(X, k, restarts=8):
    """确定性 K-means++（固定种子、多次重启取最小簇内平方和）。"""
    n = X.shape[0]
    rng = np.random.RandomState(42)
    best_labels, best_inertia = np.zeros(n, dtype=np.int32), float("inf")
    for _ in range(restarts):
        centers = np.empty((k, X.shape[1]), dtype=np.float64)
        centers[0] = X[rng.randint(n)]
        dist2 = np.sum((X - centers[0]) ** 2, axis=1)
        for c in range(1, k):
            total = dist2.sum()
            if total <= 1e-12:
                centers[c] = X[rng.randint(n)]
            else:
                probs = dist2 / total
                centers[c] = X[rng.choice(n, p=probs)]
            dist2 = np.minimum(dist2, np.sum((X - centers[c]) ** 2, axis=1))
        labels = np.zeros(n, dtype=np.int32)
        for _ in range(40):
            d = np.sum((X[:, None, :] - centers[None, :, :]) ** 2, axis=2)
            new_labels = np.argmin(d, axis=1)
            if np.array_equal(new_labels, labels):
                break
            labels = new_labels
            for c in range(k):
                mask = labels == c
                if np.any(mask):
                    centers[c] = X[mask].mean(axis=0)
        inertia = float(np.sum((X - centers[labels]) ** 2))
        if inertia < best_inertia:
            best_inertia = inertia
            best_labels = labels
    return best_labels


def _spectral_cluster(embs, num_speakers=0, max_auto=8):
    """3D-Speaker 风格的归一化谱聚类（余弦相似度 + 行剪枝 + 特征间隙自动估人数）。
    相比普通层次聚类，不会被 1–2 个噪点/笑声片段带偏导致 97%:3% 的失衡切分。
    """
    n = embs.shape[0]
    if n <= 1:
        return np.zeros(n, dtype=np.int32)

    sim = np.clip(embs @ embs.T, -1.0, 1.0)

    # 自动模式下先判断是否为单人音频：若任意两窗余弦相似度的 10% 分位仍 >= 0.72，说明整段几乎是同一人
    if num_speakers == 0 and float(np.percentile(sim, 10)) >= 0.72:
        return np.zeros(n, dtype=np.int32)

    # 构造亲和矩阵并按行保留最相近的 top-p 邻居（削弱噪点与跨说话人弱连接）
    aff = (sim + 1.0) * 0.5
    np.fill_diagonal(aff, 0.0)
    k_keep = max(min(5, n - 1), min(int(round(n * 0.15)), 40))
    pruned = np.zeros_like(aff)
    if k_keep < n - 1:
        top_idx = np.argpartition(aff, -k_keep, axis=1)[:, -k_keep:]
        rows = np.arange(n)[:, None]
        pruned[rows, top_idx] = aff[rows, top_idx]
    else:
        pruned = aff
    W = 0.5 * (pruned + pruned.T)
    np.fill_diagonal(W, 1.0)

    deg = W.sum(axis=1)
    inv_sqrt_deg = 1.0 / np.sqrt(np.maximum(deg, 1e-8))
    L_sym = (W * inv_sqrt_deg[:, None]) * inv_sqrt_deg[None, :]
    vals, vecs = np.linalg.eigh(L_sym)
    # 按特征值降序排列（最大为 1.0）
    order = np.argsort(vals)[::-1]
    vals, vecs = vals[order], vecs[:, order]

    if num_speakers > 0:
        k = min(max(num_speakers, 1), n)
    else:
        max_k = min(max_auto, n - 1)
        if max_k < 2:
            k = 1
        else:
            gaps = [float(vals[c - 1] - vals[c]) for c in range(2, max_k + 1)]
            best_gap = max(gaps)
            k = 1 if best_gap < 0.04 else (2 + gaps.index(best_gap))

    if k <= 1:
        return np.zeros(n, dtype=np.int32)

    U = vecs[:, :k].astype(np.float64)
    U /= np.maximum(np.linalg.norm(U, axis=1, keepdims=True), 1e-8)
    return _kmeans(U, k)


def assign_line_speakers(lines, spans, labels):
    """用滑窗聚类结果给每行字幕投票分配说话人（含 3 窗时序平滑，按首次出现编号 S1, S2, ...）。"""
    if not lines or not spans:
        return []
    # 3 窗平滑：去掉单个 0.75s 边界抖动（A-B-A 且前后间隔 < 2s 时平滑为 A）
    smooth = list(labels)
    for i in range(1, len(smooth) - 1):
        if smooth[i - 1] == smooth[i + 1] and smooth[i] != smooth[i - 1]:
            if spans[i + 1][0] - spans[i - 1][1] <= 2500:
                smooth[i] = smooth[i - 1]

    raw_line_labels = []
    for line in lines:
        ls, le = line["start"], line["end"]
        votes = {}
        for (ws, we), cid in zip(spans, smooth):
            ov = min(le, we) - max(ls, ws)
            if ov > 0:
                votes[cid] = votes.get(cid, 0) + ov
        if votes:
            raw_line_labels.append(max(votes.items(), key=lambda x: x[1])[0])
        else:
            mid = (ls + le) * 0.5
            nearest = min(range(len(spans)), key=lambda idx: abs((spans[idx][0] + spans[idx][1]) * 0.5 - mid))
            raw_line_labels.append(smooth[nearest])

    remap = {}
    speakers = []
    for line, cid in zip(lines, raw_line_labels):
        if cid not in remap:
            sid = f"S{len(remap) + 1}"
            remap[cid] = sid
            speakers.append({"id": sid, "name": f"说话人 {len(remap)}"})
        line["speaker"] = remap[cid]
    return speakers


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("models")
    parser.add_argument("wav")
    parser.add_argument("hotwords", nargs="?", default="")
    parser.add_argument("--diarize", action="store_true")
    parser.add_argument("--speakers", type=int, default=0)
    args = parser.parse_args()

    models, wav_path = args.models, args.wav
    hotwords = " ".join(args.hotwords.split()) if args.hotwords else ""
    pcm = read_wav(wav_path)
    duration = len(pcm) / SAMPLE_RATE

    spk_sess = None
    if args.diarize:
        spk_model = os.path.join(models, "speaker", "campplus.onnx")
        if not os.path.exists(spk_model):
            raise SystemExit("未找到说话人分离模型（speaker/campplus.onnx），请更新语音转文字引擎包")
        import onnxruntime as ort
        spk_sess = ort.InferenceSession(spk_model, providers=["CPUExecutionProvider"])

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

    speakers = []
    if spk_sess is not None and lines:
        spans, embs = _extract_window_embeddings(spk_sess, pcm, segments)
        if len(spans):
            labels = _spectral_cluster(embs, num_speakers=args.speakers)
            speakers = assign_line_speakers(lines, spans, labels)

    payload = {"duration": duration, "text": "".join(texts), "lines": lines, "hotwords": hotwords}
    if speakers:
        payload["speakers"] = speakers
    json.dump(payload, sys.stdout, ensure_ascii=True)


if __name__ == "__main__":
    main()
