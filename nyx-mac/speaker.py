#!/usr/bin/env python3
"""nyx-speaker: "is this boss's voice?" for the Nyx voice listener.

Runs on 127.0.0.1:8791. Uses the open WeSpeaker ResNet34 speaker-embedding model (ONNX) with a numpy
re-implementation of its Kaldi fbank front end (no torch needed).
  GET  /status           -> {"enrolled": bool, "threshold": float, "samples": int}
  POST /verify  (WAV)    -> {"ok": bool, "score": float, "enrolled": bool}
  POST /enroll  {"dir"}  -> builds ~/.nyx/voiceprint.json from every .wav in dir
Audio must be 16 kHz mono 16-bit WAV (the listener writes exactly that).
"""
import io, json, os, sys, wave, glob, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np
import onnxruntime as ort

NYX = os.path.expanduser("~/.nyx")
MODEL = os.path.join(NYX, "models", "voxceleb_resnet34_LM.onnx")
PRINT = os.path.join(NYX, "voiceprint.json")
PORT = int(os.environ.get("NYX_SPEAKER_PORT", "8791"))
MIN_SECONDS = 0.5

so = ort.SessionOptions()
so.intra_op_num_threads = 2
sess = ort.InferenceSession(MODEL, so, providers=["CPUExecutionProvider"])
IN_NAME = sess.get_inputs()[0].name

# ---------- Kaldi-style 80-bin log-mel fbank (matches wespeaker's front end) ----------
SR, FRAME, SHIFT, NFFT, NMEL = 16000, 400, 160, 512, 80
_window = np.hamming(FRAME).astype(np.float32)


def _mel(f):
    return 1127.0 * np.log(1.0 + f / 700.0)


def _filterbank():
    nbins = NFFT // 2
    width = SR / NFFT
    lo, hi = _mel(20.0), _mel(SR / 2.0)
    delta = (hi - lo) / (NMEL + 1)
    mel_i = _mel(width * np.arange(nbins))
    fb = np.zeros((NMEL, nbins + 1), dtype=np.float32)
    for m in range(NMEL):
        left = lo + m * delta
        center = left + delta
        right = center + delta
        up = (mel_i - left) / (center - left)
        down = (right - mel_i) / (right - center)
        fb[m, :nbins] = np.maximum(0.0, np.minimum(up, down))
    return fb


_FB = _filterbank()


def fbank(wav):
    x = wav.astype(np.float32) * 32768.0
    n = 1 + (len(x) - FRAME) // SHIFT
    if n < 10:
        return None
    idx = np.arange(FRAME)[None, :] + SHIFT * np.arange(n)[:, None]
    fr = x[idx]
    fr = fr - fr.mean(axis=1, keepdims=True)
    pre = np.empty_like(fr)
    pre[:, 0] = fr[:, 0] - 0.97 * fr[:, 0]
    pre[:, 1:] = fr[:, 1:] - 0.97 * fr[:, :-1]
    pre *= _window
    spec = np.abs(np.fft.rfft(pre, n=NFFT, axis=1)) ** 2
    mel = np.log(np.maximum(spec @ _FB.T, 1.1920929e-07))
    return (mel - mel.mean(axis=0, keepdims=True)).astype(np.float32)


def read_wav(data):
    with wave.open(io.BytesIO(data)) as w:
        if w.getnchannels() != 1 or w.getsampwidth() != 2 or w.getframerate() != SR:
            raise ValueError("need 16 kHz mono 16-bit WAV")
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2")
    return pcm.astype(np.float32) / 32768.0


def embed(wav):
    if len(wav) < MIN_SECONDS * SR:
        return None
    f = fbank(wav)
    if f is None:
        return None
    e = sess.run(None, {IN_NAME: f[None, :, :]})[0][0].astype(np.float64)
    return e / (np.linalg.norm(e) + 1e-9)


# ---------- voiceprint ----------
_lock = threading.Lock()
_vp = None


def load_print():
    global _vp
    try:
        with open(PRINT) as fh:
            d = json.load(fh)
        d["centroid"] = np.array(d["centroid"])
        d["samples_emb"] = np.array(d["samples_emb"])
        _vp = d
    except Exception:
        _vp = None


def enroll(folder):
    embs = []
    for p in sorted(glob.glob(os.path.join(folder, "*.wav"))):
        try:
            with open(p, "rb") as fh:
                e = embed(read_wav(fh.read()))
            if e is not None:
                embs.append(e)
        except Exception as ex:
            print("skip", p, ex, file=sys.stderr)
    if len(embs) < 5:
        raise ValueError(f"need at least 5 usable samples, got {len(embs)}")
    E = np.array(embs)
    # leave-one-out scores tell us how much your own voice varies
    loo = []
    for i in range(len(E)):
        c = np.delete(E, i, axis=0).mean(axis=0)
        c /= np.linalg.norm(c)
        loo.append(float(E[i] @ c))
    loo = np.array(loo)
    thr = float(np.clip(np.percentile(loo, 10) - 0.08, 0.35, 0.62))
    centroid = E.mean(axis=0)
    centroid /= np.linalg.norm(centroid)
    out = {"centroid": centroid.tolist(), "samples_emb": E.tolist(), "threshold": thr,
           "loo_min": float(loo.min()), "loo_mean": float(loo.mean()), "n": len(E)}
    tmp = PRINT + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(out, fh)
    os.chmod(tmp, 0o600)
    os.replace(tmp, PRINT)
    load_print()
    return {"samples": len(E), "threshold": thr, "loo_min": out["loo_min"], "loo_mean": out["loo_mean"]}


def score(wav):
    if _vp is None:
        return {"ok": True, "score": None, "enrolled": False}
    e = embed(wav)
    if e is None:
        return {"ok": False, "score": 0.0, "enrolled": True, "why": "too short"}
    # compare to the centroid and to the closest single sample; take the better of the two
    s = float(max(e @ _vp["centroid"], 0.9 * float((_vp["samples_emb"] @ e).max())))
    return {"ok": s >= _vp["threshold"], "score": round(s, 3), "threshold": round(_vp["threshold"], 3), "enrolled": True}


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path == "/status":
            return self._send(200, {"enrolled": _vp is not None, "threshold": _vp["threshold"] if _vp else None,
                                    "samples": _vp["n"] if _vp else 0})
        self._send(404, {})

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(n) if n else b""
            with _lock:
                if self.path == "/verify":
                    return self._send(200, score(read_wav(body)))
                if self.path == "/enroll":
                    return self._send(200, enroll(json.loads(body)["dir"]))
            self._send(404, {})
        except Exception as ex:
            self._send(500, {"error": str(ex)})


if __name__ == "__main__":
    load_print()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    print(f"[nyx-speaker] listening on 127.0.0.1:{PORT}, enrolled={_vp is not None}", flush=True)
    srv.serve_forever()
