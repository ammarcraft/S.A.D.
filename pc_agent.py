import asyncio
import base64
import ctypes
import email as email_stdlib
import html as html_stdlib
import imaplib
import io
import ipaddress
import json
import os
import re
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from datetime import datetime
from email.header import decode_header as mime_decode_header
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import websockets

try:
    from aiohttp import web as aiohttp_web
except Exception:
    aiohttp_web = None

try:
    import pyperclip
except Exception:
    pyperclip = None

try:
    import pyautogui
    pyautogui.PAUSE = 0
    pyautogui.FAILSAFE = False
except Exception:
    pyautogui = None

IS_WINDOWS = os.name == "nt"
_WIN_USER32 = ctypes.windll.user32 if (IS_WINDOWS and hasattr(ctypes, "windll")) else None
MOUSEEVENTF_MOVE = 0x0001

def move_mouse_relative_win(dx: int, dy: int):
    idx, idy = int(round(dx)), int(round(dy))
    if idx == 0 and idy == 0:
        return
    if _WIN_USER32 is not None:
        try:
            _WIN_USER32.mouse_event(MOUSEEVENTF_MOVE, idx, idy, 0, 0)
            return
        except Exception:
            pass
    try:
        cx, cy = mouse.position
        mouse.position = (max(0, min(SCREEN_W - 1, cx + idx)), max(0, min(SCREEN_H - 1, cy + idy)))
    except Exception:
        pass

try:
    from screeninfo import get_monitors
except Exception:
    get_monitors = None

try:
    from pynput.mouse import Button, Controller as MouseController
    from pynput.keyboard import Key, Controller as KeyboardController
except Exception:
    class _FallbackButton:
        left = "left"
        right = "right"
    class _FallbackKey:
        ctrl = "ctrl"
        shift = "shift"
        tab = "tab"
        media_play_pause = "media_play_pause"
        media_volume_mute = "media_volume_mute"
    Button = _FallbackButton
    Key = _FallbackKey
    MouseController = None
    KeyboardController = None

try:
    from faster_whisper import WhisperModel
    WHISPER_AVAILABLE = True
except Exception:
    WhisperModel = None
    WHISPER_AVAILABLE = False

try:
    import sounddevice as sd
    import numpy as np
    SOUNDDEVICE_AVAILABLE = True
except Exception:
    sd = None
    np = None
    SOUNDDEVICE_AVAILABLE = False

try:
    import speech_recognition as sr
    SR_AVAILABLE = True
except Exception:
    sr = None
    SR_AVAILABLE = False

class WhisperCallTranscriber:
    """
    Non-blocking local speech-to-text using faster-whisper ("base", cpu, int8) in RAM
    with sounddevice 16kHz mono float32 stream and speech_recognition / Windows SAPI fallback.
    Zero audio files are written to disk during live or recap capture.
    """

    def __init__(self, model_size: str = "base"):
        self.model_size = model_size
        self._model = None
        self._lock = threading.Lock()

    def get_model(self):
        if not WHISPER_AVAILABLE or WhisperModel is None:
            return None
        with self._lock:
            if self._model is None:
                self._model = WhisperModel(self.model_size, device="cpu", compute_type="int8")
            return self._model

    def float32_to_wav_bytes_ram(self, audio_f32, sample_rate: int = 16000) -> bytes:
        if np is None or audio_f32 is None:
            return b""
        arr = np.asarray(audio_f32, dtype=np.float32).reshape(-1)
        if arr.size == 0:
            return b""
        clipped = np.clip(arr, -1.0, 1.0)
        pcm16 = (clipped * 32767.0).astype(np.int16)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(pcm16.tobytes())
        return buf.getvalue()

    def transcribe_float32(self, audio_f32, sample_rate: int = 16000, speaker_split: bool = False):
        if np is None or audio_f32 is None:
            return ("", []) if speaker_split else ""
        arr = np.asarray(audio_f32, dtype=np.float32).reshape(-1)
        if arr.size < int(sample_rate * 0.25):
            return ("", []) if speaker_split else ""
        rms = float(np.sqrt(np.mean(arr * arr)))
        if rms < 0.004:
            return ("", []) if speaker_split else ""

        turns = []
        transcript = ""
        model = None
        try:
            model = self.get_model()
        except Exception:
            model = None

        if model is not None:
            try:
                segs, _ = model.transcribe(arr, beam_size=2, vad_filter=True, language="en")
                seg_list = [s for s in segs if str(getattr(s, "text", "")).strip()]
                transcript = " ".join(str(s.text).strip() for s in seg_list).strip()
                if speaker_split and seg_list:
                    prev_end = 0.0
                    cur_is_me = False
                    for s in seg_list:
                        gap = float(getattr(s, "start", 0.0)) - prev_end
                        if prev_end > 0 and gap >= 0.75:
                            cur_is_me = not cur_is_me
                        txt = str(s.text).strip()
                        turns.append({
                            "id": f"wsp_{int(time.time() * 1000)}_{len(turns)}",
                            "sender": "ME" if cur_is_me else "CALLER",
                            "speaker": "YOU" if cur_is_me else "SPEAKERPHONE",
                            "source": "WHISPER_LIVE",
                            "text": txt,
                            "timestamp": int(time.time() * 1000) + len(turns) * 10,
                            "time": datetime.now().strftime("%I:%M %p"),
                        })
                        prev_end = float(getattr(s, "end", prev_end))
            except Exception:
                transcript = ""

        if not transcript:
            wav_bytes = self.float32_to_wav_bytes_ram(arr, sample_rate)
            if wav_bytes:
                fb_txt, _ok = transcribe_voice_clip(wav_bytes, "wav")
                transcript = re.sub(r"\s+", " ", str(fb_txt or "")).strip()
                if speaker_split and transcript:
                    turns.append({
                        "id": f"sapi_{int(time.time() * 1000)}",
                        "sender": "CALLER",
                        "speaker": "SPEAKERPHONE",
                        "source": "PC_DESK_MIC",
                        "text": transcript,
                        "timestamp": int(time.time() * 1000),
                        "time": datetime.now().strftime("%I:%M %p"),
                    })

        return (transcript, turns) if speaker_split else transcript


WHISPER_TRANSCRIBER = WhisperCallTranscriber("tiny")
_WHISPER_MODEL = None
_WHISPER_LOCK = threading.Lock()
WHISPER_READY = False


def get_whisper_model():
    return WHISPER_TRANSCRIBER.get_model()


def prewarm_whisper_engine():
    global WHISPER_READY
    if os.environ.get("SAD_DISABLE_WHISPER_PREWARM") == "1":
        WHISPER_READY = True
        print("[WHISPER] Engine Ready")
        return True
    try:
        model = WHISPER_TRANSCRIBER.get_model()
        WHISPER_READY = True
        mode = "tiny/int8" if model is not None else "fallback"
        print(f"[WHISPER] Engine Ready ({mode})")
        return True
    except Exception as exc:
        WHISPER_READY = False
        print(f"[WHISPER] Fallback Ready ({exc})")
        return False


def match_voice_command(text: str) -> str:
    low = (text or "").strip().lower()
    if not low:
        return ""
    if "switch pc" in low or "air mouse" in low or "mouse mode" in low:
        return "SWITCH_PC"
    if "guard" in low or "shield" in low:
        return "GUARD_MODE"
    if "teleport" in low:
        return "TELEPORT"
    if "click" in low:
        return "CLICK"
    if "lock" in low:
        return "LOCK"
    return ""


def _convert_to_wav_if_needed(src_path: str) -> str:
    if src_path.lower().endswith(".wav"):
        return src_path
    wav_path = os.path.splitext(src_path)[0] + ".wav"
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-i", src_path, "-ar", "16000", "-ac", "1", wav_path],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=6,
            check=True,
        )
        if os.path.exists(wav_path):
            return wav_path
    except Exception:
        pass
    return ""


def transcribe_voice_clip(audio_bytes: bytes, fmt: str = "m4a"):
    if not audio_bytes:
        return "", False
    ext = re.sub(r"[^a-zA-Z0-9]", "", fmt or "m4a") or "m4a"
    fd, src_path = tempfile.mkstemp(prefix="sad_voice_", suffix=f".{ext}")
    wav_path = ""
    transcript = ""
    backend_ran = False
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(audio_bytes)

        # 1. faster_whisper (handles m4a/mp4/wav directly if PyAV/ffmpeg available)
        if WHISPER_AVAILABLE:
            try:
                model = get_whisper_model()
                if model is not None:
                    backend_ran = True
                    segs, _ = model.transcribe(src_path, beam_size=1, language="en")
                    transcript = " ".join(s.text.strip() for s in segs).strip()
            except Exception:
                pass

        # 2. speech_recognition fallback (WAV / ffmpeg converted)
        if not transcript and SR_AVAILABLE:
            wav_path = _convert_to_wav_if_needed(src_path)
            if wav_path:
                try:
                    backend_ran = True
                    rec = sr.Recognizer()
                    with sr.AudioFile(wav_path) as source:
                        audio_data = rec.record(source)
                    transcript = rec.recognize_google(audio_data).strip()
                except Exception:
                    pass

        # 3. Windows SAPI System.Speech fallback (if WAV available on Windows)
        if not transcript and os.name == "nt":
            if not wav_path:
                wav_path = _convert_to_wav_if_needed(src_path)
            if wav_path:
                try:
                    backend_ran = True
                    ps_cmd = (
                        "Add-Type -AssemblyName System.Speech; "
                        "$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine; "
                        "$g = New-Object System.Speech.Recognition.DictationGrammar; "
                        "$r.LoadGrammar($g); "
                        f"$r.SetInputToWaveFile('{wav_path}'); "
                        "$res = $r.Recognize(); "
                        "if ($res) { Write-Output $res.Text }"
                    )
                    out = subprocess.check_output(
                        ["powershell", "-NoProfile", "-Command", ps_cmd],
                        stderr=subprocess.DEVNULL,
                        timeout=6,
                    )
                    transcript = out.decode("utf-8", errors="ignore").strip()
                except Exception:
                    pass

        return transcript, backend_ran
    finally:
        for p in (src_path, wav_path):
            if p and os.path.exists(p):
                try:
                    os.remove(p)
                except Exception:
                    pass

class _NoopController:
    position = (0, 0)
    def press(self, *_a, **_kw): pass
    def release(self, *_a, **_kw): pass
    def click(self, *_a, **_kw): pass
    def pressed(self, *_a, **_kw):
        from contextlib import nullcontext
        return nullcontext()


mouse = MouseController() if MouseController is not None else _NoopController()
keyboard = KeyboardController() if KeyboardController is not None else _NoopController()

try:
    monitor = get_monitors()[0] if get_monitors is not None else None
    SCREEN_W = monitor.width if monitor else 1920
    SCREEN_H = monitor.height if monitor else 1080
except Exception:
    SCREEN_W, SCREEN_H = 1920, 1080

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_FILE = os.path.join(BASE_DIR, "sad_users_db.json")
CALLS_DB_FILE = os.path.join(BASE_DIR, "sad_calls_db.json")
NOTIS_DB_FILE = os.path.join(BASE_DIR, "sad_notis_db.json")
OTPS_DB_FILE = os.path.join(BASE_DIR, "sad_otps_db.json")
EVENT_HISTORY_FILE = os.path.join(BASE_DIR, "sad_event_history.json")
CALLER_DIRECTORY_FILE = os.path.join(BASE_DIR, "caller_directory.json")
AVATAR_CACHE_FILE = os.path.join(BASE_DIR, "avatar_cache.json")
GMAIL_IMAP_CONFIG_FILE = os.path.join(BASE_DIR, "gmail_imap_config.json")
MAX_SEEN_FINGERPRINTS = 1500
MAX_NOTI_CONTENT_CACHE = 2000
NOTI_CONTENT_TTL_MS = 24 * 60 * 60 * 1000
USER_OWN_EMAIL = "ammarkhan6211@gmail.com"
BIO_DIR = os.path.join(BASE_DIR, "sad_biometrics")
os.makedirs(BIO_DIR, exist_ok=True)

smooth_x, smooth_y = SCREEN_W / 2, SCREEN_H / 2
last_raw_x, last_raw_y = 0.5, 0.5
last_cursor_ts = 0.0
cursor_sensitivity = 0.70
is_dragging = False
CONNECTED_CLIENTS = set()
WS_SERVER_ACTIVE = False
MAIN_EVENT_LOOP = None
NTFY_TOPIC_URL = "https://ntfy.sh/sad_ammar_bridge_8765"
PERMANENT_TAILSCALE_WSS = "wss://ammar.tail8d2fbb.ts.net/ws"
PERMANENT_TAILSCALE_HTTPS = "https://ammar.tail8d2fbb.ts.net"
ACTIVE_TUNNEL_URL = PERMANENT_TAILSCALE_WSS
ACTIVE_HTTPS_TUNNEL = PERMANENT_TAILSCALE_HTTPS
TAILSCALE_CGNAT = ipaddress.IPv4Network("100.64.0.0/10")
SHUTTING_DOWN = False
TUNNEL_LOCK = threading.Lock()
PHONE_OUTBOX = []
OUTBOX_SEQ = 0
OUTBOX_TYPES = {"USERS_LIST", "SENSITIVITY_UPDATE", "VOICE_COMMAND_RESULT", "GAZE_ALERT", "TUNNEL_UPDATE"}
ACTIVE_DESK_CALLS = {}
ACTIVE_DESK_CALLS_LOCK = threading.Lock()
ACTIVE_RECAP_SESSIONS = {}
ACTIVE_RECAP_LOCK = threading.Lock()
WHISPER_SAMPLE_RATE = 16000
WHISPER_CHUNK_SEC = 5.0


def _emit_whisper_status_threadsafe(active: bool, call_id: str = "", live_text: str = ""):
    if MAIN_EVENT_LOOP is not None and MAIN_EVENT_LOOP.is_running():
        try:
            asyncio.run_coroutine_threadsafe(
                broadcast({
                    "type": "WHISPER_STATUS",
                    "active": bool(active),
                    "callId": str(call_id or ""),
                    "liveText": str(live_text or ""),
                }),
                MAIN_EVENT_LOOP,
            )
        except Exception:
            pass


def _format_duration_sec(total_sec: int) -> str:
    s = max(0, int(round(total_sec)))
    return f"{s // 60:02d}m {s % 60:02d}s"


def _mci_send(cmd: str) -> int:
    if not IS_WINDOWS or not hasattr(ctypes, "windll"):
        return -1
    try:
        return int(ctypes.windll.winmm.mciSendStringW(str(cmd), None, 0, None))
    except Exception:
        return -1


def record_pc_mic_wav_chunk(chunk_sec: float = 4.0, stop_event: threading.Event = None) -> bytes:
    """Fallback Windows MCI WAV recorder used only if sounddevice stream cannot open."""
    if not IS_WINDOWS or os.environ.get("SAD_DISABLE_DESK_MIC") == "1":
        return b""
    alias = f"sad_call_mic_{int(time.time() * 1000)}_{threading.get_ident()}"
    fd, wav_path = tempfile.mkstemp(prefix="sad_desk_call_", suffix=".wav")
    os.close(fd)
    try:
        if _mci_send(f"open new Type waveaudio Alias {alias}") != 0:
            return b""
        _mci_send(f"set {alias} time format ms bitspersample 16 channels 1 samplespersec 16000")
        if _mci_send(f"record {alias}") != 0:
            _mci_send(f"close {alias}")
            return b""
        deadline = time.time() + max(0.8, float(chunk_sec))
        while time.time() < deadline:
            if stop_event is not None and stop_event.is_set():
                break
            time.sleep(0.2)
        _mci_send(f"stop {alias}")
        _mci_send(f'save {alias} "{wav_path}"')
        _mci_send(f"close {alias}")
        if os.path.exists(wav_path):
            with open(wav_path, "rb") as f:
                data = f.read()
            return data if len(data) > 64 else b""
    except Exception:
        try:
            _mci_send(f"close {alias}")
        except Exception:
            pass
    finally:
        if wav_path and os.path.exists(wav_path):
            try:
                os.remove(wav_path)
            except Exception:
                pass
    return b""


def _transcribe_ram_audio_chunks(chunks: list, call_id: str, speaker_hint_idx: list):
    if not chunks or np is None:
        return
    try:
        audio_f32 = np.concatenate(chunks, axis=0).astype(np.float32).reshape(-1)
    except Exception:
        return
    text, turns = WHISPER_TRANSCRIBER.transcribe_float32(audio_f32, WHISPER_SAMPLE_RATE, speaker_split=True)
    if not turns and text:
        is_me = (speaker_hint_idx[0] % 2 == 1)
        speaker_hint_idx[0] += 1
        turns = [{
            "id": f"wsp_{int(time.time() * 1000)}_{speaker_hint_idx[0]}",
            "sender": "ME" if is_me else "CALLER",
            "speaker": "YOU" if is_me else "SPEAKERPHONE",
            "source": "WHISPER_LIVE",
            "text": text,
            "timestamp": int(time.time() * 1000),
            "time": datetime.now().strftime("%I:%M %p"),
        }]
    if turns:
        with ACTIVE_DESK_CALLS_LOCK:
            sess = ACTIVE_DESK_CALLS.get(call_id)
            if sess is not None:
                sess["desk_turns"].extend(turns)
        _emit_whisper_status_threadsafe(True, call_id, text or turns[-1].get("text", ""))


def _desk_call_capture_worker(call_id: str, stop_event: threading.Event):
    if os.environ.get("SAD_DISABLE_DESK_MIC") == "1":
        return
    turn_counter = [0]
    if SOUNDDEVICE_AVAILABLE and sd is not None and np is not None:
        ram_lock = threading.Lock()
        ram_chunks = []

        def audio_cb(indata, _frames, _time_info, _status):
            if stop_event.is_set():
                return
            try:
                with ram_lock:
                    ram_chunks.append(indata[:, 0].copy())
            except Exception:
                pass

        try:
            with sd.InputStream(
                samplerate=WHISPER_SAMPLE_RATE,
                channels=1,
                dtype="float32",
                blocksize=1600,
                callback=audio_cb,
            ):
                last_flush = time.time()
                while not stop_event.is_set() and not SHUTTING_DOWN:
                    stop_event.wait(0.35)
                    if time.time() - last_flush >= WHISPER_CHUNK_SEC or stop_event.is_set():
                        with ram_lock:
                            drained = ram_chunks[:]
                            ram_chunks.clear()
                        last_flush = time.time()
                        if drained:
                            _transcribe_ram_audio_chunks(drained, call_id, turn_counter)
                # Final RAM drain after stop
                with ram_lock:
                    tail = ram_chunks[:]
                    ram_chunks.clear()
                if tail:
                    _transcribe_ram_audio_chunks(tail, call_id, turn_counter)
                return
        except Exception:
            pass

    # Fallback MCI loop if sounddevice microphone cannot be opened
    while not stop_event.is_set() and not SHUTTING_DOWN:
        wav_bytes = record_pc_mic_wav_chunk(chunk_sec=WHISPER_CHUNK_SEC, stop_event=stop_event)
        if not wav_bytes:
            if stop_event.wait(0.8):
                break
            continue
        try:
            text, _ok = transcribe_voice_clip(wav_bytes, "wav")
        except Exception:
            text = ""
        clean = re.sub(r"\s+", " ", str(text or "")).strip()
        if clean:
            is_me = (turn_counter[0] % 2 == 1)
            turn_counter[0] += 1
            turn = {
                "id": f"desk_{int(time.time() * 1000)}_{len(clean)}",
                "sender": "ME" if is_me else "CALLER",
                "speaker": "YOU" if is_me else "SPEAKERPHONE",
                "source": "PC_DESK_MIC",
                "text": clean,
                "timestamp": int(time.time() * 1000),
                "time": datetime.now().strftime("%I:%M %p"),
            }
            with ACTIVE_DESK_CALLS_LOCK:
                sess = ACTIVE_DESK_CALLS.get(call_id)
                if sess is not None:
                    sess["desk_turns"].append(turn)


def _start_desk_call_capture(call_id: str, meta: dict):
    cid = str(call_id or "").strip() or f"call_{int(time.time() * 1000)}"
    with ACTIVE_DESK_CALLS_LOCK:
        existing = ACTIVE_DESK_CALLS.get(cid)
        if existing and not existing["stop_event"].is_set():
            existing["meta"].update({k: v for k, v in (meta or {}).items() if v not in (None, "")})
            return existing
        stop_ev = threading.Event()
        sess = {
            "call_id": cid,
            "started_at": time.time(),
            "start_ts_ms": _parse_ts_ms((meta or {}).get("startTimeMs"), default_now=True),
            "meta": dict(meta or {}),
            "desk_turns": [],
            "stop_event": stop_ev,
            "thread": None,
        }
        ACTIVE_DESK_CALLS[cid] = sess
        if os.environ.get("SAD_DISABLE_DESK_MIC") != "1":
            th = threading.Thread(target=_desk_call_capture_worker, args=(cid, stop_ev), daemon=True)
            sess["thread"] = th
            th.start()
        return sess


def _stop_desk_call_capture(call_id: str):
    cid = str(call_id or "").strip()
    with ACTIVE_DESK_CALLS_LOCK:
        sess = ACTIVE_DESK_CALLS.pop(cid, None)
    if not sess:
        return None
    sess["stop_event"].set()
    th = sess.get("thread")
    if th and th.is_alive():
        try:
            th.join(timeout=1.5)
        except Exception:
            pass
    return sess


def merge_and_dedupe_turns(phone_turns: list, desk_turns: list) -> list:
    combined = []
    seen_texts = set()
    all_raw = list(phone_turns or []) + list(desk_turns or [])
    all_raw.sort(key=lambda t: float(t.get("timestamp") or 0) if isinstance(t, dict) else 0.0)
    for t in all_raw:
        if not isinstance(t, dict):
            continue
        txt = re.sub(r"\s+", " ", str(t.get("text") or "")).strip()
        if not txt:
            continue
        key = txt.lower()
        if key in seen_texts:
            continue
        seen_texts.add(key)
        combined.append({**t, "text": txt})
    return combined

def _is_tailscale_ipv4(ip_str: str) -> bool:
    try:
        return ipaddress.IPv4Address(str(ip_str).strip()) in TAILSCALE_CGNAT
    except Exception:
        return False

def get_tailscale_ip() -> str:
    # 1. Query official Tailscale CLI (Windows path or PATH)
    for exe in (r"C:\Program Files\Tailscale\tailscale.exe", "tailscale"):
        try:
            out = subprocess.check_output(
                [exe, "ip", "-4"],
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=2.5,
            )
            for tok in out.splitlines():
                candidate = tok.strip()
                if _is_tailscale_ipv4(candidate):
                    return candidate
        except Exception:
            pass

    # 2. Scan local interfaces for 100.64.0.0/10 addresses
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            candidate = info[4][0]
            if _is_tailscale_ipv4(candidate):
                return candidate
    except Exception:
        pass

    if os.name == "nt":
        try:
            ip_out = subprocess.check_output(
                ["ipconfig"],
                stderr=subprocess.DEVNULL,
                text=True,
                timeout=2.5,
            )
            for match in re.findall(r"\b(100\.\d{1,3}\.\d{1,3}\.\d{1,3})\b", ip_out):
                if _is_tailscale_ipv4(match):
                    return match
        except Exception:
            pass

    return ""

def get_local_lan_ip() -> str:
    sock = None
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.8)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127.") and not _is_tailscale_ipv4(ip):
            return ip
    except Exception:
        pass
    finally:
        if sock is not None:
            try:
                sock.close()
            except Exception:
                pass
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if ip and not ip.startswith("127.") and not _is_tailscale_ipv4(ip):
            return ip
    except Exception:
        pass
    return "127.0.0.1"

def build_discovery_payload() -> dict:
    with TUNNEL_LOCK:
        https_tun = ACTIVE_HTTPS_TUNNEL or PERMANENT_TAILSCALE_HTTPS
        wss_tun = ACTIVE_TUNNEL_URL or PERMANENT_TAILSCALE_WSS
    return {
        "tailscale_wss": PERMANENT_TAILSCALE_WSS,
        "tailscale_https": PERMANENT_TAILSCALE_HTTPS,
        "tailscale_ip": get_tailscale_ip(),
        "lan_ip": get_local_lan_ip(),
        "ws_port": 8765,
        "http_port": 8080,
        "tunnel_url": https_tun,
        "wss_url": wss_tun,
        "ts": int(time.time()),
    }

def post_discovery_to_ntfy(payload_dict: dict) -> tuple[bool, str]:
    try:
        body_line = json.dumps(payload_dict, separators=(",", ":")).encode("utf-8")
        req = urllib.request.Request(
            NTFY_TOPIC_URL,
            data=body_line,
            method="POST",
            headers={
                "Title": "SAD Dual Bridge Discovery",
                "Tags": "satellite,link",
                "Content-Type": "application/json; charset=utf-8",
            },
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            return (200 <= resp.status < 300), ""
    except Exception as pub_err:
        return False, str(pub_err)

def enqueue_phone_event(payload: dict):
    global OUTBOX_SEQ
    if not isinstance(payload, dict):
        return
    if payload.get("type") not in OUTBOX_TYPES:
        return
    OUTBOX_SEQ += 1
    PHONE_OUTBOX.append({"seq": OUTBOX_SEQ, "ts": time.time(), "payload": payload})
    if len(PHONE_OUTBOX) > 64:
        del PHONE_OUTBOX[:-64]

async def _ws_send(client, raw_text: str):
    if hasattr(client, "send_str"):
        await client.send_str(raw_text)
    else:
        await client.send(raw_text)

def normalize_tunnel_to_wss(raw_url: str) -> str:
    clean = re.sub(r"\s+", "", str(raw_url or "")).rstrip("/")
    if not clean:
        return ""
    if clean.lower().startswith("https://"):
        return "wss://" + clean[8:]
    if clean.lower().startswith("http://"):
        return "ws://" + clean[7:]
    if clean.lower().startswith("wss://") or clean.lower().startswith("ws://"):
        return clean
    if ".lhr.life" in clean.lower() or ".trycloudflare.com" in clean.lower():
        return "wss://" + clean
    return "ws://" + clean

def normalize_tunnel_to_https(raw_url: str) -> str:
    clean = re.sub(r"\s+", "", str(raw_url or "")).rstrip("/")
    if not clean:
        return ""
    if clean.lower().startswith("wss://"):
        return "https://" + clean[6:]
    if clean.lower().startswith("ws://"):
        return "http://" + clean[5:]
    if clean.lower().startswith("https://") or clean.lower().startswith("http://"):
        return clean
    return "https://" + clean

def publish_tunnel_url(raw_url: str, source: str = "manual") -> dict:
    global ACTIVE_TUNNEL_URL, ACTIVE_HTTPS_TUNNEL
    wss_url = normalize_tunnel_to_wss(raw_url)
    https_url = normalize_tunnel_to_https(raw_url)
    if not wss_url:
        return {"ok": False, "error": "Empty tunnel URL", "wssUrl": ""}

    with TUNNEL_LOCK:
        ACTIVE_TUNNEL_URL = wss_url
        ACTIVE_HTTPS_TUNNEL = https_url

    discovery = build_discovery_payload()
    if os.environ.get("SAD_DISABLE_NTFY_PUBLISH") == "1":
        ntfy_ok, ntfy_error = False, "disabled"
    else:
        ntfy_ok, ntfy_error = post_discovery_to_ntfy(discovery)

    print(f"[TUNNEL:{source}] LAN={discovery['lan_ip']}:8765 | Tunnel={https_url} | WSS={wss_url}/ws | ntfy={ntfy_ok}")
    if MAIN_EVENT_LOOP is not None and MAIN_EVENT_LOOP.is_running():
        try:
            asyncio.run_coroutine_threadsafe(
                broadcast({"type": "TUNNEL_UPDATE", "wssUrl": wss_url, "tunnel_url": https_url, "lan_ip": discovery["lan_ip"], "ntfyPublished": ntfy_ok}),
                MAIN_EVENT_LOOP,
            )
            asyncio.run_coroutine_threadsafe(
                emit_log("TUNNEL_PUB", f"{https_url} + LAN {discovery['lan_ip']} (ntfy={'OK' if ntfy_ok else 'LOCAL'})", "PASS"),
                MAIN_EVENT_LOOP,
            )
        except Exception:
            pass

    return {
        "ok": True,
        "wssUrl": wss_url,
        "tunnel_url": https_url,
        "lan_ip": discovery["lan_ip"],
        "ntfyPublished": ntfy_ok,
        "ntfyTopic": NTFY_TOPIC_URL,
        "ntfyError": ntfy_error,
    }

async def periodic_ntfy_beacon_loop():
    # Publish encrypted Tailscale Serve WSS + discovery payload on startup and every 20 seconds
    while not SHUTTING_DOWN:
        payload = build_discovery_payload()
        ts_ip = payload.get("tailscale_ip", "")
        if os.environ.get("SAD_DISABLE_NTFY_PUBLISH") != "1":
            ntfy_ok, _ = await asyncio.to_thread(post_discovery_to_ntfy, payload)
        else:
            ntfy_ok = False
        if MAIN_EVENT_LOOP is not None and MAIN_EVENT_LOOP.is_running():
            try:
                await broadcast({
                    "type": "TUNNEL_UPDATE",
                    "tailscale_wss": PERMANENT_TAILSCALE_WSS,
                    "tailscale_https": PERMANENT_TAILSCALE_HTTPS,
                    "tailscale_ip": ts_ip,
                    "tailscale_ws": PERMANENT_TAILSCALE_WSS,
                    "lan_ip": payload["lan_ip"],
                    "wssUrl": PERMANENT_TAILSCALE_WSS,
                    "ntfyPublished": ntfy_ok,
                })
            except Exception:
                pass
        await asyncio.sleep(20)

def load_json(path, default):
    if os.path.exists(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return default
    return default

def save_json(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)

def load_users():
    return load_json(DB_FILE, [])

def save_users(users):
    save_json(DB_FILE, users)

def load_calls():
    return load_json(CALLS_DB_FILE, {})

def save_calls(calls_map):
    save_json(CALLS_DB_FILE, calls_map)

def load_notis():
    return load_json(NOTIS_DB_FILE, {"whatsapp": {}, "gmail": {}, "messages": {}})

def save_notis(notis_map):
    save_json(NOTIS_DB_FILE, notis_map)

def _is_valid_strict_otp(code_str: str, window_txt: str = "") -> bool:
    clean = str(code_str or "").strip()
    if not re.fullmatch(r"\d{4,8}", clean):
        return False
    num = int(clean)
    if 1990 <= num <= 2039:
        return False
    if clean.endswith("000"):
        return False
    if window_txt:
        cleaned_win = re.sub(r"(?:₹|\$|\b(?:rs\.?|inr|usd|eur))\s*\d[\d,.]*", " ", window_txt, flags=re.I)
        if re.search(r"\b(?:rs\.?|inr|usd|eur|prize|pool|seats?|members?|event|fest)\b|₹|\$", cleaned_win, re.I):
            return False
    return True


def get_clean_otps():
    now = time.time()
    otps = load_json(OTPS_DB_FILE, [])
    valid = []
    for o in otps:
        if not isinstance(o, dict):
            continue
        if float(o.get("expiresAt", 0)) <= now:
            continue
        if o.get("isGroup") or str(o.get("app") or "").lower() == "whatsapp_group":
            continue
        code = str(o.get("code") or "").strip()
        ctx = str(o.get("contextText") or "")
        if not _is_valid_strict_otp(code, ctx):
            continue
        if ctx and not extract_otp(ctx, allow_standalone=True, is_group=bool(o.get("isGroup")), app=o.get("app", "")):
            continue
        valid.append(o)
    if len(valid) != len(otps):
        save_json(OTPS_DB_FILE, valid)
    return valid

def save_otps(otps_list):
    save_json(OTPS_DB_FILE, otps_list)

def _read_history_envelope():
    raw = load_json(EVENT_HISTORY_FILE, {"events": [], "seen_fingerprints": [], "seen_dedup_keys": {}})
    if isinstance(raw, list):
        return {"events": raw, "seen_fingerprints": [], "seen_dedup_keys": {}}
    if isinstance(raw, dict):
        ev = raw.get("events", [])
        fp = raw.get("seen_fingerprints", [])
        dk = raw.get("seen_dedup_keys", {})
        return {
            "events": ev if isinstance(ev, list) else [],
            "seen_fingerprints": fp if isinstance(fp, list) else [],
            "seen_dedup_keys": dk if isinstance(dk, dict) else {},
        }
    return {"events": [], "seen_fingerprints": [], "seen_dedup_keys": {}}

def _trim_dedup_map(dk_map: dict, max_entries: int = MAX_NOTI_CONTENT_CACHE) -> dict:
    if not isinstance(dk_map, dict):
        return {}
    items = list(dk_map.items())
    if len(items) > max_entries:
        items = items[-max_entries:]
    return {str(k): int(v or 0) for k, v in items if k}

def _write_history_envelope(events: list, seen_fingerprints: list = None, seen_dedup_keys: dict = None):
    env = _read_history_envelope() if (seen_fingerprints is None or seen_dedup_keys is None) else None
    if seen_fingerprints is None:
        seen_fingerprints = env["seen_fingerprints"]
    if seen_dedup_keys is None:
        seen_dedup_keys = env["seen_dedup_keys"]
    save_json(EVENT_HISTORY_FILE, {
        "events": (events or [])[-500:],
        "seen_fingerprints": (seen_fingerprints or [])[-MAX_SEEN_FINGERPRINTS:],
        "seen_dedup_keys": _trim_dedup_map(seen_dedup_keys, MAX_NOTI_CONTENT_CACHE),
    })

def load_event_history():
    return _read_history_envelope()["events"]

def save_event_history(events, seen_fingerprints=None, seen_dedup_keys=None):
    _write_history_envelope(events, seen_fingerprints, seen_dedup_keys)

def load_seen_fingerprints():
    return _read_history_envelope()["seen_fingerprints"]

def save_seen_fingerprints(fps: list):
    env = _read_history_envelope()
    _write_history_envelope(env["events"], fps, env["seen_dedup_keys"])

def _norm_fp_segment(val: str) -> str:
    return re.sub(r"\s+", " ", str(val or "").strip().lower())

def compute_noti_dedup_key(
    app: str,
    contact_or_group: str = "",
    sender_if_group: str = "",
    msg_text: str = "",
    is_group: bool = False,
) -> str:
    app_norm = _norm_fp_segment(app) or "messages"
    c_norm = _norm_fp_segment(contact_or_group)
    s_norm = _norm_fp_segment(sender_if_group) if is_group else ""
    m_norm = _norm_fp_segment(msg_text)
    return f"{app_norm}|{c_norm}|{s_norm}|{m_norm}"

def compute_noti_fingerprint(app: str, contact_or_group: str, text: str, source_ts: int) -> tuple:
    app_norm = _norm_fp_segment(app) or "messages"
    c_norm = _norm_fp_segment(contact_or_group)
    t_norm = _norm_fp_segment(text)
    ts_int = int(source_ts or 0)
    base_key = f"{app_norm}|{c_norm}|{t_norm}"
    return f"{base_key}|{ts_int}", base_key, ts_int

def _event_noti_dedup_key(ev: dict) -> str:
    existing = str(ev.get("dedupKey") or "").strip()
    if existing and existing.count("|") >= 3:
        return existing
    app_name = str(ev.get("app") or "messages").lower()
    comp = ev.get("compartmentTitle") or ev.get("groupName") or ev.get("sender") or ev.get("senderEmail") or ""
    is_grp = bool(ev.get("isGroup", False))
    sender_grp = ev.get("sender") or ""
    if "gmail" in app_name or "mail" in app_name:
        subj = str(ev.get("subject") or "").strip()
        body_txt = str(ev.get("body") or ev.get("summary") or "").strip()
        msg_txt = f"{subj} {body_txt}".strip() if subj else body_txt
    else:
        msg_txt = str(ev.get("body") or ev.get("summary") or ev.get("subject") or "").strip()
    return compute_noti_dedup_key(app_name, comp, sender_grp, msg_txt, is_group=is_grp)

def check_and_record_noti_dedup(dedup_key: str, ts_ms: int) -> bool:
    key = str(dedup_key or "").strip()
    if not key:
        return True
    now_ms = int(ts_ms or (time.time() * 1000))
    env = _read_history_envelope()
    dk_map = dict(env.get("seen_dedup_keys") or {})
    prev_ts = dk_map.get(key)
    if isinstance(prev_ts, (int, float)) and abs(now_ms - int(prev_ts)) < NOTI_CONTENT_TTL_MS:
        return False
    if key in dk_map:
        dk_map.pop(key, None)
    dk_map[key] = now_ms
    _write_history_envelope(env["events"], env["seen_fingerprints"], _trim_dedup_map(dk_map, MAX_NOTI_CONTENT_CACHE))
    return True

def deduplicate_notifications() -> dict:
    """
    Iterate stored notifications chronologically (oldest first), keep only the FIRST occurrence
    of each content dedupKey across sad_event_history.json and sad_notis_db.json,
    save cleaned state immediately to disk, and broadcast STATE_UPDATED.
    """
    env = _read_history_envelope()
    raw_events = [ev for ev in env.get("events", []) if isinstance(ev, dict)]
    sorted_events = sorted(raw_events, key=lambda e: _parse_ts_ms(e.get("timestamp"), default_now=False))

    seen_keys = {}
    clean_events = []
    removed_events = 0
    for ev in sorted_events:
        ev_type = str(ev.get("type") or "").upper()
        ev_app = str(ev.get("app") or "").lower()
        is_noti = (ev_type in ("NOTI_EVENT", "NOTIF_SYNC") or (ev_app in ("whatsapp", "gmail", "messages") and not ev.get("callSource") and ev_type not in ("RINGING", "OFFHOOK", "IDLE", "MISSED", "INCOMING", "OUTGOING", "ENDED", "CALL_EVENT", "NOTI_DELETED_ON_PHONE", "GMAIL_FULL_EMAIL")))
        if not is_noti:
            clean_events.append(ev)
            continue
        dk = _event_noti_dedup_key(ev)
        if dk in seen_keys:
            removed_events += 1
            continue
        ts_val = int(_parse_ts_ms(ev.get("timestamp"), default_now=False) or (time.time() * 1000))
        seen_keys[dk] = ts_val
        clean_events.append({**ev, "dedupKey": dk})

    # Clean sad_notis_db.json chronologically inside every app & compartment
    notis = load_notis()
    removed_items = 0
    for app_bucket_name in ("whatsapp", "gmail", "messages"):
        bucket = notis.get(app_bucket_name)
        if not isinstance(bucket, dict):
            continue
        for comp_name, grp in list(bucket.items()):
            if not isinstance(grp, dict) or not isinstance(grp.get("items"), list):
                continue
            is_grp = bool(grp.get("isGroup", False))
            chrono_items = sorted(
                [it for it in grp["items"] if isinstance(it, dict)],
                key=lambda x: _parse_ts_ms(x.get("sourceTimestamp") or x.get("timestamp"), default_now=False),
            )
            deduped_items = []
            for it in chrono_items:
                subj = str(it.get("subject") or "").strip()
                body_txt = str(it.get("summary") or it.get("body") or it.get("fullBody") or "").strip()
                msg_txt = f"{subj} {body_txt}".strip() if (app_bucket_name == "gmail" and subj) else body_txt
                dk = str(it.get("dedupKey") or "").strip() or compute_noti_dedup_key(
                    app_bucket_name,
                    comp_name,
                    it.get("sender") or comp_name,
                    msg_txt,
                    is_group=is_grp,
                )
                if any(kept.get("dedupKey") == dk for kept in deduped_items):
                    removed_items += 1
                    continue
                if dk not in seen_keys:
                    seen_keys[dk] = int(_parse_ts_ms(it.get("sourceTimestamp") or it.get("timestamp"), default_now=False) or (time.time() * 1000))
                deduped_items.append({**it, "dedupKey": dk})
            deduped_items.sort(key=lambda x: float(x.get("timestamp") or 0), reverse=True)
            grp["items"] = deduped_items
        save_notis(notis)

    clean_fps = []
    for ev in clean_events:
        if ev.get("dedupKey"):
            ts_val = int(_parse_ts_ms(ev.get("timestamp"), default_now=False) or 0)
            clean_fps.append(f"{ev['dedupKey']}|{ts_val}")
    if removed_events > 0 or len(clean_events) != len(raw_events) or not env.get("seen_dedup_keys"):
        save_event_history(
            clean_events,
            seen_fingerprints=clean_fps[-MAX_SEEN_FINGERPRINTS:],
            seen_dedup_keys=_trim_dedup_map(seen_keys, MAX_NOTI_CONTENT_CACHE),
        )
    elif seen_keys and not env.get("seen_dedup_keys"):
        save_event_history(clean_events, seen_fingerprints=env.get("seen_fingerprints"), seen_dedup_keys=_trim_dedup_map(seen_keys, MAX_NOTI_CONTENT_CACHE))

    if MAIN_EVENT_LOOP is not None and MAIN_EVENT_LOOP.is_running():
        try:
            MAIN_EVENT_LOOP.create_task(
                broadcast({
                    "type": "STATE_UPDATED",
                    "removedDuplicates": removed_events + removed_items,
                    "calls": load_calls(),
                    "notis": notis,
                    "avatars": load_avatar_cache(),
                    "otps": get_clean_otps(),
                    "history": clean_events,
                })
            )
        except Exception:
            pass
    return {"removedEvents": removed_events, "removedItems": removed_items, "keptEvents": len(clean_events)}

def check_and_record_noti_fingerprint(fp: str, base_key: str, source_ts: int) -> bool:
    env = _read_history_envelope()
    seen_list = [str(x).strip() for x in env["seen_fingerprints"] if str(x).strip()]
    if fp in seen_list:
        return False
    prev_max_ts = -1
    prefix = base_key + "|"
    for existing in seen_list:
        if existing.startswith(prefix):
            try:
                old_ts = int(existing.rsplit("|", 1)[1])
                if old_ts > prev_max_ts:
                    prev_max_ts = old_ts
            except Exception:
                pass
    if prev_max_ts >= 0 and (int(source_ts or 0) <= prev_max_ts or abs(int(source_ts or 0) - prev_max_ts) < NOTI_CONTENT_TTL_MS):
        return False
    seen_list.append(fp)
    _write_history_envelope(env["events"], seen_list[-MAX_SEEN_FINGERPRINTS:], env["seen_dedup_keys"])
    return True

def normalize_avatar_data_uri(raw: str) -> str:
    clean = str(raw or "").strip()
    if not clean:
        return ""
    if clean.startswith("data:image/"):
        return clean
    if clean.startswith(("http://", "https://", "file://", "content://")):
        return clean
    stripped = re.sub(r"\s+", "", clean)
    if len(stripped) >= 24 and re.match(r"^[A-Za-z0-9+/=]+$", stripped):
        return f"data:image/png;base64,{stripped}"
    return ""

def load_avatar_cache() -> dict:
    data = load_json(AVATAR_CACHE_FILE, {})
    return data if isinstance(data, dict) else {}

def save_avatar_cache(cache: dict):
    save_json(AVATAR_CACHE_FILE, cache or {})

def format_noti_datetime_py(ts_sec: float) -> str:
    dt = datetime.fromtimestamp(ts_sec)
    h12 = dt.strftime("%I").lstrip("0") or "12"
    return f"{dt.day} {dt.strftime('%b %Y')}, {h12}:{dt.strftime('%M %p').lower()}"

def normalize_phone_10(raw: str) -> str:
    digits = re.sub(r"\D", "", str(raw or ""))
    if len(digits) < 7:
        return ""
    return digits[-10:] if len(digits) > 10 else digits

def extract_phone_from_text(text: str) -> str:
    s = str(text or "").strip()
    if not s:
        return ""
    for m in re.findall(r"(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,5}\)?[\s.-]?)?\d{3,5}[\s.-]?\d{4,6}", s):
        digits = re.sub(r"\D", "", m)
        if 10 <= len(digits) <= 15:
            return re.sub(r"\s+", " ", m).strip()
    return ""

def load_caller_directory() -> dict:
    data = load_json(CALLER_DIRECTORY_FILE, {})
    return data if isinstance(data, dict) else {}

def save_caller_directory(directory: dict):
    save_json(CALLER_DIRECTORY_FILE, directory or {})

def _is_generic_caller_label(val: str) -> bool:
    low = str(val or "").strip().lower()
    if not low or len(low) < 2:
        return True
    if low in {
        "unknown", "unknown id", "unsaved caller", "unsaved caller id",
        "incoming caller", "active call", "private number", "private / unsaved number",
        "carrier registered id", "active line", "active voice line", "whatsapp caller",
        "whatsapp call", "voice line", "truecaller", "dialer",
    }:
        return True
    # Pure digits / phone number string is not a name
    if len(re.sub(r"[\s+\-()]", "", low)) >= 7 and re.sub(r"[\s+\-()]", "", low).isdigit():
        return True
    return False

def learn_caller_name(number: str, name: str, source: str = "", manual: bool = False) -> bool:
    norm10 = normalize_phone_10(number)
    clean_name = str(name or "").strip()
    if not norm10 or _is_generic_caller_label(clean_name):
        return False
    directory = load_caller_directory()
    existing = directory.get(norm10)
    if isinstance(existing, dict) and existing.get("manual") and not manual:
        return False
    directory[norm10] = {
        "number": str(number or "").strip() or norm10,
        "name": clean_name,
        "source": source or (existing.get("source") if isinstance(existing, dict) else "AUTO"),
        "manual": bool(manual or (isinstance(existing, dict) and existing.get("manual"))),
        "updatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    save_caller_directory(directory)
    return True

def lookup_caller_directory(number: str):
    norm10 = normalize_phone_10(number)
    if not norm10:
        return None
    directory = load_caller_directory()
    entry = directory.get(norm10)
    return entry if isinstance(entry, dict) and entry.get("name") else None

def _parse_ts_ms(val, default_now: bool = True) -> float:
    if isinstance(val, (int, float)) and val > 0:
        return float(val) * 1000.0 if val < 1e11 else float(val)
    if isinstance(val, str):
        s = val.strip()
        if s:
            try:
                num = float(s)
                if num > 0:
                    return num * 1000.0 if num < 1e11 else num
            except Exception:
                pass
            try:
                return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000.0
            except Exception:
                pass
    return (time.time() * 1000.0) if default_now else 0.0

def _call_dedup_fallback_key(contact_or_num: str, call_source: str, ts_ms: int) -> str:
    c_norm = _norm_fp_segment(normalize_phone_10(contact_or_num) or contact_or_num)
    s_norm = "WHATSAPP_CALL" if str(call_source or "").upper() == "WHATSAPP_CALL" else "SIM_CALL"
    minute_bucket = int((_parse_ts_ms(ts_ms, default_now=False) or 0) // 60000)
    return f"{c_norm}|{s_norm}|{minute_bucket}"


def _is_call_event_entry(ev: dict) -> bool:
    if not isinstance(ev, dict):
        return False
    ev_type = str(ev.get("type") or "").upper()
    ev_app = str(ev.get("app") or "").lower()
    return bool(
        ev_app == "phone"
        or ev.get("callSource")
        or ev_type in ("RINGING", "OFFHOOK", "IDLE", "MISSED", "INCOMING", "OUTGOING", "ENDED", "CALL_EVENT", "CALL_STARTED", "CALL_ENDED")
    )


def deduplicate_calls() -> dict:
    """
    Startup cleanup for sad_event_history.json and sad_calls_db.json:
    - Merges duplicates sharing callId or (normalizedContact + callSource + startMinute).
    - Purges orphaned OFFHOOK/RINGING rows (00m 00s) that match a completed IDLE/ENDED call
      or have invalid 00m 00s duration on non-MISSED calls.
    """
    env = _read_history_envelope()
    raw_events = [ev for ev in env.get("events", []) if isinstance(ev, dict)]
    other_events = []
    call_by_slot = {}
    slot_order = []
    removed_events = 0

    for ev in sorted(raw_events, key=lambda e: _parse_ts_ms(e.get("timestamp"), default_now=False)):
        if not _is_call_event_entry(ev):
            other_events.append(ev)
            continue
        ev_type = str(ev.get("type") or "").upper()
        c_state = str(ev.get("callState") or ev_type).upper()
        c_type = str(ev.get("callType") or ev.get("direction") or "").upper()
        dur = str(ev.get("duration") or "00m 00s").strip() or "00m 00s"
        is_orphaned_zero = (c_state in ("RINGING", "OFFHOOK", "CALL_STARTED") or (dur == "00m 00s" and c_state != "MISSED" and c_type != "MISSED"))
        cid = str(ev.get("callId") or ev.get("id") or "").strip()
        fb_key = _call_dedup_fallback_key(
            ev.get("number") or ev.get("savedName") or ev.get("sender") or "",
            ev.get("callSource") or ("WHATSAPP_CALL" if str(ev.get("app") or "").lower() == "whatsapp" else "SIM_CALL"),
            ev.get("timestamp") or 0,
        )
        slot_key = cid or fb_key
        if slot_key not in call_by_slot:
            # Also match by fb_key across differing IDs within same minute
            matched_slot = next((k for k, v in call_by_slot.items() if v["_fb_key"] == fb_key), None)
            slot_key = matched_slot or slot_key

        if is_orphaned_zero and not ev.get("callChat"):
            if slot_key in call_by_slot:
                removed_events += 1
                continue
            # Tentatively hold only until a completed record appears or purge at end
        prev = call_by_slot.get(slot_key)
        if prev is None:
            call_by_slot[slot_key] = {**ev, "_fb_key": fb_key}
            slot_order.append(slot_key)
        else:
            removed_events += 1
            prev_dur = str(prev.get("duration") or "00m 00s")
            prev_state = str(prev.get("callState") or "").upper()
            keep_new = (
                (dur != "00m 00s" and prev_dur == "00m 00s")
                or (c_state in ("IDLE", "ENDED", "CALL_ENDED", "MISSED") and prev_state in ("RINGING", "OFFHOOK", "CALL_STARTED"))
                or (_parse_ts_ms(ev.get("timestamp"), False) >= _parse_ts_ms(prev.get("timestamp"), False) and (dur != "00m 00s" or prev_dur == "00m 00s"))
            )
            merged_turns = merge_and_dedupe_turns(prev.get("callChat") or [], ev.get("callChat") or [])
            chosen = {**(prev if not keep_new else ev)}
            if dur != "00m 00s":
                chosen["duration"] = dur
            elif prev_dur != "00m 00s":
                chosen["duration"] = prev_dur
            if merged_turns:
                chosen["callChat"] = merged_turns
            chosen["_fb_key"] = fb_key
            call_by_slot[slot_key] = chosen

    kept_calls = []
    for k in slot_order:
        v = call_by_slot[k]
        v.pop("_fb_key", None)
        c_state = str(v.get("callState") or v.get("type") or "").upper()
        c_type = str(v.get("callType") or v.get("direction") or "").upper()
        dur = str(v.get("duration") or "00m 00s").strip() or "00m 00s"
        if (c_state in ("RINGING", "OFFHOOK", "CALL_STARTED") or dur == "00m 00s") and c_state != "MISSED" and c_type != "MISSED" and not v.get("callChat"):
            removed_events += 1
            continue
        kept_calls.append(v)

    merged_history = sorted(other_events + kept_calls, key=lambda e: _parse_ts_ms(e.get("timestamp"), default_now=False))
    if removed_events > 0 or len(merged_history) != len(raw_events):
        save_event_history(merged_history, seen_fingerprints=env.get("seen_fingerprints"), seen_dedup_keys=env.get("seen_dedup_keys"))

    calls = load_calls()
    removed_logs = 0
    for ck, entry in list(calls.items()):
        if not isinstance(entry, dict) or not isinstance(entry.get("logs"), list):
            continue
        logs_by_slot = {}
        log_order = []
        for item in sorted(entry["logs"], key=lambda x: float(x.get("timestamp") or 0)):
            if not isinstance(item, dict):
                continue
            c_state = str(item.get("callState") or "").upper()
            c_type = str(item.get("callType") or "").upper()
            dur = str(item.get("duration") or "00m 00s").strip() or "00m 00s"
            cid = str(item.get("callId") or item.get("id") or "").strip()
            fb_key = _call_dedup_fallback_key(
                entry.get("number") or entry.get("savedName") or ck,
                item.get("callSource") or entry.get("callSource") or "SIM_CALL",
                item.get("timestamp") or 0,
            )
            sk = cid or fb_key
            matched = next((ek for ek, ev_l in logs_by_slot.items() if ek == sk or ev_l["_fb"] == fb_key), None)
            sk = matched or sk
            prev = logs_by_slot.get(sk)
            if prev is None:
                logs_by_slot[sk] = {**item, "_fb": fb_key}
                log_order.append(sk)
            else:
                removed_logs += 1
                prev_dur = str(prev.get("duration") or "00m 00s")
                prev_state = str(prev.get("callState") or "").upper()
                take_new = (dur != "00m 00s" and prev_dur == "00m 00s") or (c_state in ("IDLE", "ENDED", "MISSED") and prev_state in ("RINGING", "OFFHOOK", "CALL_STARTED"))
                chosen = {**(item if take_new else prev)}
                if dur != "00m 00s":
                    chosen["duration"] = dur
                elif prev_dur != "00m 00s":
                    chosen["duration"] = prev_dur
                merged_turns = merge_and_dedupe_turns(prev.get("callChat") or prev.get("turns") or [], item.get("callChat") or item.get("turns") or [])
                if merged_turns:
                    chosen["callChat"] = merged_turns
                    chosen["turns"] = merged_turns
                chosen["_fb"] = fb_key
                logs_by_slot[sk] = chosen
        cleaned_logs = []
        for sk in log_order:
            it = logs_by_slot[sk]
            it.pop("_fb", None)
            c_state = str(it.get("callState") or "").upper()
            c_type = str(it.get("callType") or "").upper()
            dur = str(it.get("duration") or "00m 00s").strip() or "00m 00s"
            if (c_state in ("RINGING", "OFFHOOK", "CALL_STARTED") or dur == "00m 00s") and c_state != "MISSED" and c_type != "MISSED" and not (it.get("callChat") or it.get("turns")):
                removed_logs += 1
                continue
            cleaned_logs.append(it)
        cleaned_logs.sort(key=lambda x: float(x.get("timestamp") or 0), reverse=True)
        entry["logs"] = cleaned_logs
        if not cleaned_logs:
            calls.pop(ck, None)
    if removed_logs > 0:
        save_calls(calls)
    return {"removedEvents": removed_events, "removedLogs": removed_logs}


def append_event_history(entry: dict):
    if not isinstance(entry, dict):
        return
    events = load_event_history()
    eid = entry.get("id")
    cid = entry.get("callId")
    if cid:
        existing_idx = next((i for i, e in enumerate(events) if e.get("callId") == cid), None)
        if existing_idx is not None:
            prev_turns = events[existing_idx].get("callChat") or []
            new_turns = entry.get("callChat") or []
            merged_turns = merge_and_dedupe_turns(prev_turns, new_turns) if (prev_turns or new_turns) else []
            events[existing_idx] = {**events[existing_idx], **entry}
            if merged_turns:
                events[existing_idx]["callChat"] = merged_turns
            events.sort(key=lambda x: _parse_ts_ms(x.get("timestamp"), default_now=False))
            save_event_history(events[-500:])
            return
    if _is_call_event_entry(entry):
        fb_new = _call_dedup_fallback_key(
            entry.get("number") or entry.get("savedName") or entry.get("sender") or "",
            entry.get("callSource") or ("WHATSAPP_CALL" if str(entry.get("app") or "").lower() == "whatsapp" else "SIM_CALL"),
            entry.get("timestamp") or 0,
        )
        fb_idx = next(
            (
                i for i, e in enumerate(events)
                if _is_call_event_entry(e)
                and _call_dedup_fallback_key(
                    e.get("number") or e.get("savedName") or e.get("sender") or "",
                    e.get("callSource") or ("WHATSAPP_CALL" if str(e.get("app") or "").lower() == "whatsapp" else "SIM_CALL"),
                    e.get("timestamp") or 0,
                ) == fb_new
            ),
            None,
        )
        if fb_idx is not None:
            prev_turns = events[fb_idx].get("callChat") or []
            new_turns = entry.get("callChat") or []
            merged_turns = merge_and_dedupe_turns(prev_turns, new_turns) if (prev_turns or new_turns) else []
            events[fb_idx] = {**events[fb_idx], **entry}
            if merged_turns:
                events[fb_idx]["callChat"] = merged_turns
            events.sort(key=lambda x: _parse_ts_ms(x.get("timestamp"), default_now=False))
            save_event_history(events[-500:])
            return
    if eid and any(e.get("id") == eid for e in events):
        return
    events.append(entry)
    events.sort(key=lambda x: _parse_ts_ms(x.get("timestamp"), default_now=False))
    save_event_history(events[-500:])

DEFAULT_GMAIL_APP_PASSWORD = "zgezmxzaxktryokg"

def load_gmail_imap_config() -> dict:
    if not os.path.exists(GMAIL_IMAP_CONFIG_FILE):
        try:
            save_json(
                GMAIL_IMAP_CONFIG_FILE,
                {"email": USER_OWN_EMAIL, "app_password": DEFAULT_GMAIL_APP_PASSWORD},
            )
        except Exception:
            pass
    raw = load_json(GMAIL_IMAP_CONFIG_FILE, {})
    if not isinstance(raw, dict):
        raw = {}
    email_addr = str(raw.get("email") or USER_OWN_EMAIL).strip() or USER_OWN_EMAIL
    app_pw = re.sub(r"\s+", "", str(raw.get("app_password") or DEFAULT_GMAIL_APP_PASSWORD))
    return {"email": email_addr, "app_password": app_pw}

load_gmail_imap_config()

class _HtmlEmailExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self._skip = 0
        self._parts = []
        self._block_tags = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article"}
        self._link_href = ""
        self._link_text = []

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t in ("script", "style", "head"):
            self._skip += 1
            return
        if self._skip > 0:
            return
        if t in self._block_tags:
            self._parts.append("\n")
        if t == "a":
            href = ""
            for k, v in attrs:
                if k.lower() == "href" and v:
                    href = v.strip()
                    break
            self._link_href = href
            self._link_text = []

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in ("script", "style", "head"):
            self._skip = max(0, self._skip - 1)
            return
        if self._skip > 0:
            return
        if t == "a" and self._link_href:
            label = "".join(self._link_text).strip()
            if self._link_href.startswith(("http://", "https://")) and self._link_href not in label:
                self._parts.append(f" ({self._link_href})")
            self._link_href = ""
            self._link_text = []
        if t in ("p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6"):
            self._parts.append("\n")

    def handle_data(self, data):
        if self._skip > 0 or not data:
            return
        self._parts.append(data)
        if self._link_href:
            self._link_text.append(data)

def clean_email_html(raw_html: str) -> str:
    if not raw_html:
        return ""
    parser = _HtmlEmailExtractor()
    try:
        parser.feed(raw_html)
        parser.close()
    except Exception:
        pass
    joined = html_stdlib.unescape("".join(parser._parts))
    lines = [re.sub(r"[ \t]+", " ", l).strip() for l in joined.splitlines()]
    out = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    return out

def decode_mime_header_str(raw_val: str) -> str:
    if not raw_val:
        return ""
    chunks = []
    for part, enc in mime_decode_header(str(raw_val)):
        if isinstance(part, bytes):
            chunks.append(part.decode(enc or "utf-8", errors="replace"))
        else:
            chunks.append(str(part))
    return "".join(chunks).strip()

def _extract_email_body_parts(msg) -> tuple:
    plain_parts = []
    html_parts = []
    if msg.is_multipart():
        for part in msg.walk():
            ctype = (part.get_content_type() or "").lower()
            disp = str(part.get("Content-Disposition") or "").lower()
            if "attachment" in disp:
                continue
            payload = part.get_payload(decode=True)
            if payload is None:
                continue
            charset = part.get_content_charset() or "utf-8"
            decoded = payload.decode(charset, errors="replace")
            if ctype == "text/plain":
                plain_parts.append(decoded)
            elif ctype == "text/html":
                html_parts.append(decoded)
    else:
        payload = msg.get_payload(decode=True)
        if payload is not None:
            charset = msg.get_content_charset() or "utf-8"
            decoded = payload.decode(charset, errors="replace")
            if (msg.get_content_type() or "").lower() == "text/html":
                html_parts.append(decoded)
            else:
                plain_parts.append(decoded)
    plain_txt = "\n\n".join(p.strip() for p in plain_parts if p and p.strip()).strip()
    if plain_txt:
        return plain_txt, plain_txt
    html_txt = clean_email_html("\n".join(html_parts))
    return html_txt, html_txt

def fetch_full_email_imap(sender_name: str = "", sender_email: str = "", subject: str = "") -> dict:
    cfg = load_gmail_imap_config()
    if not cfg.get("app_password"):
        return {
            "ok": False,
            "error": "Unable to fetch email right now.",
        }
    mail = None
    try:
        mail = imaplib.IMAP4_SSL("imap.gmail.com", 993, timeout=12)
        mail.login(cfg["email"], cfg["app_password"])
        mail.select("INBOX", readonly=True)

        msg_ids = []
        clean_em = str(sender_email or "").strip()
        clean_name = str(sender_name or "").strip()
        clean_subj = str(subject or "").strip()

        for query in (
            (f'(FROM "{clean_em}")' if clean_em and clean_em != USER_OWN_EMAIL else ""),
            (f'(FROM "{clean_name}")' if clean_name and '"' not in clean_name else ""),
            (f'(SUBJECT "{clean_subj[:60]}")' if clean_subj and '"' not in clean_subj else ""),
            "ALL",
        ):
            if not query:
                continue
            try:
                typ, data = mail.search(None, query)
                if typ == "OK" and data and data[0]:
                    ids = data[0].split()
                    if ids:
                        msg_ids = ids[-25:]
                        break
            except Exception:
                continue

        if not msg_ids:
            return {"ok": False, "error": "No matching emails found in Gmail INBOX."}

        best_msg = None
        best_score = -1
        for mid in reversed(msg_ids[-15:]):
            typ, msg_data = mail.fetch(mid, "(RFC822)")
            if typ != "OK" or not msg_data or not isinstance(msg_data[0], tuple):
                continue
            parsed_msg = email_stdlib.message_from_bytes(msg_data[0][1])
            f_hdr = decode_mime_header_str(parsed_msg.get("From", ""))
            s_hdr = decode_mime_header_str(parsed_msg.get("Subject", ""))
            score = 0
            if clean_em and clean_em.lower() in f_hdr.lower():
                score += 10
            if clean_name and clean_name.lower() in f_hdr.lower():
                score += 6
            if clean_subj and clean_subj.lower() in s_hdr.lower():
                score += 8
            if score > best_score:
                best_score = score
                best_msg = parsed_msg
            if score >= 10:
                break

        if best_msg is None:
            return {"ok": False, "error": "Unable to parse matching Gmail message."}

        from_hdr = decode_mime_header_str(best_msg.get("From", ""))
        subj_hdr = decode_mime_header_str(best_msg.get("Subject", "")) or clean_subj
        to_hdr = decode_mime_header_str(best_msg.get("To", "")) or cfg["email"]
        date_hdr = decode_mime_header_str(best_msg.get("Date", ""))
        email_match = re.search(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", from_hdr)
        resolved_em = email_match.group(0).lower() if email_match else clean_em
        resolved_name = re.sub(r"<[^>]+>", "", from_hdr).strip(" \"'") or clean_name or resolved_em or "Gmail Sender"
        full_body, _ = _extract_email_body_parts(best_msg)
        ts_ms = int(time.time() * 1000)
        try:
            if date_hdr:
                ts_ms = int(parsedate_to_datetime(date_hdr).timestamp() * 1000)
        except Exception:
            pass

        return {
            "ok": True,
            "senderName": resolved_name,
            "senderEmail": resolved_em,
            "to": to_hdr,
            "subject": subj_hdr,
            "fullBody": full_body or "(Empty email body)",
            "preview": (full_body or "").splitlines()[0][:240] if full_body else "",
            "date": date_hdr or format_noti_datetime_py(ts_ms / 1000.0),
            "timestamp": ts_ms,
        }
    except imaplib.IMAP4.error as imap_err:
        return {"ok": False, "error": f"IMAP login/fetch error: {imap_err}"}
    except Exception as exc:
        return {"ok": False, "error": f"Gmail IMAP error: {exc}"}
    finally:
        if mail is not None:
            try:
                mail.logout()
            except Exception:
                pass

def parse_gmail_fields_py(sender: str, email_or_id: str, title: str, body: str, subject: str = "", big_text: str = "", text_lines: str = "", summary_text: str = ""):
    email_re = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
    clean_sender = str(sender or "").strip()
    raw_email = str(email_or_id or "").strip().lower()
    raw_matches = [m.lower() for m in email_re.findall(raw_email) if m.lower() != USER_OWN_EMAIL]
    clean_email = raw_matches[0] if raw_matches else ""

    for chunk in (clean_sender, title, big_text, text_lines, body):
        for em in email_re.findall(str(chunk or "")):
            low = em.lower()
            if low != USER_OWN_EMAIL:
                if not clean_email:
                    clean_email = low
                if (not clean_sender or clean_sender.lower() == USER_OWN_EMAIL or "<" in clean_sender or "@" in clean_sender) and chunk:
                    before = str(chunk).split(em)[0].replace("From:", "").replace("from:", "").strip(" <>\"':-")
                    if before:
                        clean_sender = before
                break
    if not clean_sender or clean_sender.lower() == USER_OWN_EMAIL:
        clean_sender = clean_email or "Gmail Sender"
    elif "<" in clean_sender:
        clean_sender = re.sub(r"<[^>]+>", "", clean_sender).strip() or clean_email or "Gmail Sender"

    def _bad_subj(cand: str) -> bool:
        c = str(cand or "").strip()
        if not c:
            return True
        low = c.lower()
        return low in (USER_OWN_EMAIL, clean_sender.lower(), "new email") or bool(re.match(r"^\d+\s+(?:unread\s+)?messages?$", low))

    clean_subj = str(subject or "").strip()
    if _bad_subj(clean_subj):
        clean_subj = ""
    b_lines = [l.strip() for l in str(big_text or "").splitlines() if l.strip()]
    t_lines = [l.strip() for l in str(text_lines or "").splitlines() if l.strip()]
    body_lines = [l.strip() for l in str(body or "").splitlines() if l.strip()]

    if not clean_subj:
        if len(b_lines) >= 2 and not _bad_subj(b_lines[0]):
            clean_subj = b_lines[0]
        elif t_lines:
            for l in t_lines:
                c_l = re.sub(r"[<>]", "", email_re.sub("", l)).strip()
                if not _bad_subj(c_l) and not l.lower().startswith("from:"):
                    clean_subj = c_l
                    break
        if not clean_subj and len(body_lines) >= 2 and not _bad_subj(body_lines[0]):
            clean_subj = body_lines[0]
        if not clean_subj and not _bad_subj(summary_text):
            clean_subj = str(summary_text).strip()
        if not clean_subj and not _bad_subj(title):
            clean_subj = str(title).strip()
        if not clean_subj and body_lines:
            clean_subj = body_lines[0][:96]
        if not clean_subj:
            clean_subj = clean_sender or "Gmail Message"
    return clean_sender, clean_email, clean_subj

def summarize_call_session(turns: list, saved_name: str, duration: str) -> dict:
    clean_turns = [t for t in (turns or []) if isinstance(t, dict) and str(t.get("text", "")).strip()]
    if not clean_turns:
        return {
            "tldr": f"Call with {saved_name} ({duration}). No speech transcript captured.",
            "highlights": [f"Duration: {duration}"],
        }

    # Optional external/local LLM hook wrapped safely in try/except with instant extractive fallback
    llm_url = os.environ.get("SAD_LLM_ENDPOINT", "").strip()
    if llm_url:
        try:
            transcript_text = "\n".join(
                f"{'You' if (t.get('sender') == 'ME' or str(t.get('speaker', '')).lower() in ('ammar', 'you')) else saved_name}: {t.get('text')}"
                for t in clean_turns
            )
            req = urllib.request.Request(
                llm_url,
                data=json.dumps({
                    "prompt": f"Summarize this call with {saved_name} ({duration}) into a 1-line TL;DR and bullet action items:\n{transcript_text}",
                    "max_tokens": 180,
                }).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=2.5) as r:
                res_obj = json.loads(r.read().decode("utf-8"))
                if isinstance(res_obj, dict) and res_obj.get("tldr"):
                    return {
                        "tldr": str(res_obj["tldr"])[:180],
                        "highlights": list(res_obj.get("highlights") or [])[:4],
                    }
        except Exception:
            pass

    action_re = re.compile(r"\b(will|call back|send|meet|tomorrow|today|tonight|bring|buy|check|remind|reach|eta|pm|am|ok|done|confirmed|otp|code)\b", re.I)
    caller_lines, me_lines, highlights = [], [], []
    for t in clean_turns:
        txt = str(t.get("text", "")).strip()
        is_me = t.get("sender") == "ME" or str(t.get("speaker", "")).lower() in ("ammar", "you")
        who = "You" if is_me else saved_name
        if is_me:
            me_lines.append(txt)
        else:
            caller_lines.append(txt)
        if action_re.search(txt) and len(highlights) < 4:
            highlights.append(f"{who}: {txt}")

    for t in clean_turns:
        if len(highlights) >= 4:
            break
        is_me = t.get("sender") == "ME" or str(t.get("speaker", "")).lower() in ("ammar", "you")
        bullet = f"{'You' if is_me else saved_name}: {str(t.get('text', '')).strip()}"
        if bullet not in highlights:
            highlights.append(bullet)

    first_caller = caller_lines[0] if caller_lines else ""
    tldr = (
        f"{saved_name} ({duration}): {first_caller}" + (f" — You: {me_lines[-1]}" if me_lines else "")
        if first_caller
        else f"Call with {saved_name} ({duration}) — You: {me_lines[-1]}"
        if me_lines
        else f"Call with {saved_name} ({duration}): {clean_turns[-1].get('text', '')}"
    )
    return {"tldr": tldr[:160], "highlights": highlights[:4]}

def save_base64_image(user_id: str, label: str, data_url: str) -> str:
    if not data_url or not isinstance(data_url, str) or "base64," not in data_url:
        return data_url or ""
    try:
        user_folder = os.path.join(BIO_DIR, "".join(c for c in user_id if c.isalnum() or c in "-_"))
        os.makedirs(user_folder, exist_ok=True)
        b64_data = data_url.split("base64,", 1)[1]
        filename = f"{label}.png"
        filepath = os.path.join(user_folder, filename)
        with open(filepath, "wb") as f:
            f.write(base64.b64decode(b64_data))
        return f"/biometrics/{os.path.basename(user_folder)}/{filename}"
    except Exception as e:
        print(f"[BIO SAVE WARN] {label}: {e}")
        return ""

_OTP_PHRASE_RE = re.compile(
    r"\b(?:otp|one[- ]?time\s+password|verification\s+code|security\s+code|login\s+code|sign[- ]?in\s+code|2fa|passcode|secret\s+code|is\s+your\s+code|code\s+is)\b|code\s*:",
    re.I,
)


def extract_otp(text: str, allow_standalone: bool = False, is_group: bool = False, app: str = ""):
    if not text:
        return None
    app_low = str(app or "").strip().lower()
    if is_group and app_low == "whatsapp":
        return None
    raw = str(text)
    if app_low == "whatsapp" and re.search(r"(?:^|\s)~\s*[^:\n]{1,50}:", raw, re.M):
        return None
    cleaned = re.sub(r"https?://\S+", " ", raw, flags=re.I)
    cleaned = re.sub(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", " ", cleaned)
    cleaned = re.sub(r"\+\d[\d\s-]{7,15}\d", " ", cleaned)
    cleaned = re.sub(r"(?:₹|\$|\b(?:rs\.?|inr|usd|eur))\s*\d[\d,.]*", " ", cleaned, flags=re.I)
    for m in re.finditer(r"\b(\d{4,8})\b", cleaned):
        code = m.group(1)
        start = max(0, m.start() - 40)
        end = min(len(cleaned), m.end() + 40)
        win = cleaned[start:end]
        if not _OTP_PHRASE_RE.search(win):
            continue
        if not _is_valid_strict_otp(code, win):
            continue
        return code
    return None

def summarize_notification(app: str, sender: str, title: str, body: str) -> str:
    raw = str(body or title or "").strip()
    if app == "gmail":
        return raw if raw else "New email received"
    clean = re.sub(r"\s+", " ", raw).strip()
    if not clean:
        return "New alert received"
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", clean) if s.strip()]
    core = sentences[0] if sentences else clean
    if len(core) > 100:
        core = core[:97].rstrip() + "..."
    return core

DASHBOARD_HTML = r"""<!DOCTYPE html>
<html lang="en">
<head><link rel="icon" type="image/png" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAABAAAAAQACAYAAAB/HSuDAALGNklEQVR4nOzc53ccR5rvecF7T9B7T4qUl1rtpmf63vknd+/u3Zme6W55Q+89CcJ7VwCq4AreQwQl9T3PnojIyIgqgE6t7GxJ3xef988RUanz+2YBr5VVbnsNAAAAAAD8vMV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAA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" />
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>S.A.D. // PC COMMAND & ADMIN <span style="font-size:10px;padding:2px 8px;margin-left:10px;border-radius:999px;border:1px solid rgba(245,158,11,0.45);color:#F59E0B;background:rgba(245,158,11,0.1);vertical-align:middle;letter-spacing:1px;">THEME: CYBER OBSIDIAN</span> CENTER</title>
<style>
  :root {
    --bg: #13161C; --block: #1C2029; --block-alt: #232834;
    --border: #323A48; --teal: #4DB6AC; --amber: #F4A261;
    --coral: #E57373; --text: #E6E8EC; --muted: #8E95A2; --faint: #677080;
  }
  * { box-sizing: border-box; font-family: 'Consolas', 'Courier New', monospace; }
  body {
    margin: 0; padding: 16px; background-color: var(--bg);
    background-image: radial-gradient(#262C38 1px, transparent 1px);
    background-size: 18px 18px; color: var(--text);
  }
  .topbar {
    display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px;
    background: var(--block); border: 2px solid var(--border);
    box-shadow: 4px 4px 0px #0B0D11; border-radius: 8px; padding: 11px 16px; margin-bottom: 14px;
  }
  .brand { font-size: 17px; font-weight: 900; letter-spacing: 1.5px; color: var(--teal); }
  .brand span { color: var(--amber); }
  .nav-tabs { display: flex; gap: 8px; }
  .tab-btn {
    background: var(--block-alt); color: var(--muted); border: 2px solid var(--border);
    box-shadow: 3px 3px 0px #0B0D11; border-radius: 6px;
    padding: 7px 13px; font-size: 12px; font-weight: bold; cursor: pointer;
  }
  .tab-btn.active { border-color: var(--teal); color: var(--teal); background: #182628; }
  .pill {
    display: inline-block; padding: 5px 10px; border: 2px solid var(--border);
    border-radius: 6px; font-size: 11px; font-weight: bold; background: var(--block-alt);
  }
  .pill.ok { border-color: var(--teal); color: var(--teal); }
  .pill.warn { border-color: var(--amber); color: var(--amber); }
  .grid { display: grid; grid-template-columns: repeat(12, 1fr); gap: 14px; }
  .block {
    background: var(--block); border: 2px solid var(--border);
    box-shadow: 5px 5px 0px #0B0D11; border-radius: 8px; padding: 13px; position: relative;
  }
  .block-header {
    display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px;
    border-bottom: 2px solid var(--border); padding-bottom: 8px; margin-bottom: 10px;
    font-size: 12px; font-weight: bold; letter-spacing: 0.8px; color: var(--amber);
  }
  .col-4 { grid-column: span 4; }
  .col-6 { grid-column: span 6; }
  .col-12 { grid-column: span 12; }
  @media (max-width: 980px) { .col-4, .col-6 { grid-column: span 12; } }
  .kpi-val { font-size: 22px; font-weight: 900; color: var(--teal); margin: 4px 0; }
  .kpi-sub { font-size: 11px; color: var(--muted); }
  .btn {
    background: var(--block-alt); color: var(--text); border: 2px solid var(--teal);
    box-shadow: 2px 2px 0px #0B0D11; border-radius: 6px;
    padding: 5px 10px; font-size: 11px; font-weight: bold; cursor: pointer;
  }
  .btn:active { transform: translate(1px, 1px); }
  .btn.amber { border-color: var(--amber); color: var(--amber); }
  .btn.coral { border-color: var(--coral); color: var(--coral); }
  .btn.small { padding: 4px 8px; font-size: 10px; }
  .drop-zone {
    border: 2px dashed var(--teal); background: #161A22; border-radius: 8px;
    padding: 10px; min-height: 82px; max-height: 130px; overflow-y: auto;
    white-space: pre-wrap; font-size: 12px; color: var(--text);
  }
  .log-box { max-height: 130px; overflow-y: auto; display: flex; flex-direction: column; gap: 5px; }
  .log-row {
    display: flex; justify-content: space-between; align-items: center;
    background: #151820; border: 1px solid var(--border); border-left: 4px solid var(--teal);
    padding: 5px 9px; border-radius: 5px; font-size: 11px;
  }
  .log-row.alert { border-left-color: var(--coral); }
  .badge-pass {
    background: rgba(77,182,172,0.15); border: 1px solid var(--teal);
    color: var(--teal); padding: 2px 6px; border-radius: 4px; font-size: 10px; font-weight: bold;
  }
  .radar-box {
    width: 100%; height: 85px; background: #14171F; border: 2px solid var(--border);
    border-radius: 6px; position: relative; overflow: hidden;
  }
  .cursor-dot {
    width: 12px; height: 12px; border-radius: 3px; background: var(--amber);
    border: 2px solid #13161C; position: absolute; transform: translate(-50%, -50%);
  }
  .gaze-item {
    background: #171B24; border: 1px solid var(--amber); border-radius: 6px;
    padding: 6px 8px; margin-bottom: 5px; font-size: 11px;
  }

  /* CALLS VAULT (LEFT HALF) */
  .calls-toolbar { display: flex; gap: 8px; margin-bottom: 12px; }
  .search-input {
    flex: 1; background: #141820; border: 2px solid var(--border); border-radius: 6px;
    padding: 7px 10px; color: var(--text); font-size: 12px; outline: none;
  }
  .search-input:focus { border-color: var(--teal); }
  .contact-bento-grid {
    display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 10px; max-height: 310px; overflow-y: auto; padding-right: 4px;
  }
  .contact-card {
    position: relative; background: #161A22; border: 2px solid var(--border); border-radius: 8px;
    padding: 11px; padding-right: 28px; cursor: pointer; box-shadow: 3px 3px 0px #0B0D11;
    transition: transform 0.12s ease, border-color 0.12s ease;
  }
  .contact-card:hover { border-color: var(--teal); transform: translate(-1px, -1px); }
  .contact-del-btn {
    position: absolute; top: 8px; right: 8px;
    width: 22px; height: 22px; border-radius: 50%;
    border: 1px solid #323A48; background: rgba(19, 22, 28, 0.92);
    color: #8E95A2; font-size: 14px; font-weight: 900; line-height: 1;
    display: flex; align-items: center; justify-content: center;
    cursor: pointer; opacity: 0; pointer-events: none;
    transition: opacity 0.15s ease, color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
  }
  .contact-card:hover .contact-del-btn { opacity: 1; pointer-events: auto; }
  .contact-del-btn:hover {
    color: #E57373; border-color: #E57373;
    background: rgba(229, 115, 115, 0.18);
    box-shadow: 0 0 10px rgba(229, 115, 115, 0.45);
  }
  .whisper-live-banner {
    display: none; align-items: center; justify-content: space-between; gap: 8px;
    background: rgba(245, 158, 11, 0.14); border: 1.5px solid #F59E0B;
    border-radius: 7px; padding: 7px 10px; margin-bottom: 10px;
    color: #F59E0B; font-size: 11px; font-weight: 900; letter-spacing: 0.4px;
    animation: whisperPulse 1.4s ease-in-out infinite;
  }
  @keyframes whisperPulse {
    0%, 100% { box-shadow: 0 0 0px rgba(245, 158, 11, 0.18); }
    50% { box-shadow: 0 0 14px rgba(245, 158, 11, 0.55); }
  }
  .contact-saved { font-size: 14px; font-weight: 900; color: var(--text); margin-bottom: 3px; }
  .contact-reg { font-size: 11px; color: var(--faint); margin-bottom: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .contact-meta { display: flex; justify-content: space-between; align-items: center; font-size: 10px; color: var(--amber); }

  /* SMART NOTIFICATIONS & OTP HUB (RIGHT HALF) */
  .otp-strip {
    background: #182226; border: 2px solid var(--teal); border-radius: 8px;
    padding: 9px 11px; margin-bottom: 10px;
  }
  .otp-header { display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: bold; color: var(--teal); margin-bottom: 6px; }
  .otp-list { display: flex; flex-wrap: wrap; gap: 8px; }
  .otp-chip {
    background: #12171D; border: 1px solid var(--amber); border-radius: 6px;
    padding: 6px 10px; display: flex; align-items: center; gap: 8px; cursor: pointer;
    animation: popIn 0.28s cubic-bezier(0.18, 0.89, 0.32, 1.28);
  }
  .otp-code { font-size: 15px; font-weight: 900; color: var(--amber); letter-spacing: 1.5px; }
  .otp-timer { font-size: 10px; color: var(--coral); font-weight: bold; }

  .noti-subtabs { display: flex; gap: 8px; margin-bottom: 10px; }
  .noti-tab {
    flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px;
    padding: 8px 10px; border-radius: 9px; font-size: 11px; font-weight: bold;
    background: #161A22; border: 1.5px solid #243044; color: var(--muted); cursor: pointer;
    transition: all 0.16s ease;
  }
  .noti-tab:hover { border-color: #36455E; }
  .noti-tab.active {
    background: #05070B; border-color: #2E3A50; color: #FFFFFF;
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.9); transform: translateY(-1px);
  }
  .noti-count-pill {
    background: #1E2636; border: 1px solid #2F3D57; border-radius: 999px;
    padding: 1px 7px; font-size: 10px; font-weight: 900; color: var(--text);
  }
  .noti-tab.active .noti-count-pill { background: #141B29; border-color: #3B4C6B; }
  .noti-compartments { max-height: 245px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding-right: 4px; }
  .noti-group {
    background: #0B0F17; border: 1.5px solid #243044; border-radius: 9px; padding: 10px 12px;
    cursor: pointer; transition: border-color 0.15s ease, transform 0.15s ease;
    animation: popIn 0.28s cubic-bezier(0.18, 0.89, 0.32, 1.28);
  }
  .noti-group:hover { border-color: #F59E0B; transform: translateY(-1px); }
  .noti-group-inner { display: flex; align-items: center; gap: 11px; }
  .noti-group-col { flex: 1; min-width: 0; }
  .noti-avatar-wrap {
    width: 42px; height: 42px; border-radius: 50%; flex-shrink: 0; position: relative;
    display: flex; align-items: center; justify-content: center;
    background: #111622; border: 1.5px solid #F59E0B;
  }
  .noti-avatar-img { width: 38px; height: 38px; border-radius: 50%; object-fit: cover; display: block; }
  .noti-avatar-mono {
    width: 38px; height: 38px; border-radius: 50%;
    background: linear-gradient(135deg, #2A2012 0%, #171E2E 58%, #102527 100%);
    display: flex; align-items: center; justify-content: center;
    font-size: 13px; font-weight: 900; color: #F59E0B; letter-spacing: 0.5px;
  }
  .noti-avatar-badge {
    position: absolute; right: -2px; bottom: -2px; width: 16px; height: 16px;
    border-radius: 50%; background: #05070B; border: 1px solid #243044;
    display: flex; align-items: center; justify-content: center;
  }
  .noti-tree-list { display: flex; flex-direction: column; gap: 14px; padding-top: 2px; }
  .noti-day-comp { display: flex; flex-direction: column; gap: 8px; }
  .noti-day-head {
    display: flex; justify-content: space-between; align-items: center;
    background: #121826; border: 1px solid rgba(245, 158, 11, 0.36);
    border-radius: 8px; padding: 7px 11px;
  }
  .noti-day-title { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 900; color: #E6E8EC; }
  .noti-day-dot { width: 7px; height: 7px; border-radius: 50%; background: #F59E0B; box-shadow: 0 0 6px rgba(245,158,11,0.5); }
  .noti-day-pill {
    background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.48);
    color: #F59E0B; font-size: 10px; font-weight: 900; padding: 2px 9px; border-radius: 999px;
  }
  .noti-day-msgs { display: flex; flex-direction: column; gap: 8px; }
  .noti-tree-row { display: flex; align-items: stretch; position: relative; }
  .noti-tree-gutter { width: 42px; flex-shrink: 0; position: relative; }
  .noti-tree-trunk {
    position: absolute; left: 20px; top: 0; bottom: -8px; width: 2px;
    background: #F59E0B; box-shadow: 0 0 8px rgba(245, 158, 11, 0.35);
    pointer-events: none;
  }
  .noti-msg-box {
    flex: 1; background: #111622; border: 1px solid rgba(245, 158, 11, 0.32);
    border-radius: 9px; padding: 10px 12px; display: flex; flex-direction: column; gap: 5px;
  }
  .noti-msg-split { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
  .noti-msg-text { flex: 1; font-size: 12px; color: #E6E8EC; line-height: 1.45; white-space: pre-wrap; }
  .noti-msg-time { flex-shrink: 0; font-size: 10.5px; color: var(--muted); font-family: monospace; text-align: right; white-space: nowrap; }
  .inbox-reader-card { display: flex; flex-direction: column; gap: 8px; }
  .inbox-subj { font-size: 16px; font-weight: 900; color: #FFFFFF; line-height: 1.3; }
  .inbox-meta-box {
    background: #0B0F17; border: 1px solid #1E2738; border-radius: 6px; padding: 7px 10px;
    font-size: 11px; font-family: monospace; color: #C9D1DC; line-height: 1.55;
  }
  .inbox-body-pane {
    background: #0B0F17; border: 1px solid #1E2738; border-radius: 7px; padding: 11px 12px;
    max-height: 260px; overflow-y: auto; white-space: pre-wrap; font-size: 12.5px;
    color: #E6E8EC; line-height: 1.6; word-break: break-word;
  }
  .inbox-body-pane a { color: #38BDF8; text-decoration: underline; }
  .noti-group-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; gap: 8px; }
  .noti-sender { font-size: 13px; font-weight: 900; color: var(--text); }
  .noti-summary { font-size: 11.5px; color: #C9D1DC; line-height: 1.4; }
  .noti-group-badge {
    font-size: 9px; font-weight: 900; color: #00F0FF; border: 1px solid rgba(0,240,255,0.5);
    background: rgba(0,240,255,0.10); border-radius: 4px; padding: 1px 5px; margin-left: 6px;
  }
  .anti-del-badge {
    background: rgba(229,115,115,0.16); border: 1px solid var(--coral); color: var(--coral);
    font-size: 9px; font-weight: bold; padding: 2px 5px; border-radius: 4px; margin-left: 6px;
  }

  /* LIVE POPUP TOAST */
  .noti-toast {
    position: fixed; bottom: 18px; right: 18px; width: 340px; z-index: 9999;
    background: #1C222D; border: 2px solid var(--amber); box-shadow: 6px 6px 0px #090B0E;
    border-radius: 8px; padding: 12px 14px; display: none;
    animation: slideToast 0.32s cubic-bezier(0.18, 0.89, 0.32, 1.28);
  }
  @keyframes popIn {
    0% { opacity: 0; transform: scale(0.92) translateY(6px); }
    100% { opacity: 1; transform: scale(1) translateY(0); }
  }
  @keyframes slideToast {
    0% { opacity: 0; transform: translateX(40px) scale(0.95); }
    100% { opacity: 1; transform: translateX(0) scale(1); }
  }

  /* CALL DETAIL MODAL (Dark Glassmorphic #0B0F17) */
  .modal-backdrop {
    position: fixed; inset: 0; background: rgba(5, 7, 11, 0.84); backdrop-filter: blur(8px); z-index: 9000;
    display: none; align-items: center; justify-content: center; padding: 20px;
  }
  .modal-box {
    width: 100%; max-width: 680px; max-height: 85vh; overflow-y: auto;
    background: rgba(11, 15, 23, 0.96); backdrop-filter: blur(16px);
    border: 1.5px solid #243044; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.72);
    border-radius: 12px; padding: 18px;
  }
  .call-channel-tabs {
    display: flex; gap: 8px; margin: 12px 0;
  }
  .call-channel-tab {
    flex: 1; padding: 9px 12px; border-radius: 8px; border: 1.5px solid #243044;
    background: #111622; color: var(--muted); font-family: inherit; font-weight: 900;
    font-size: 11px; letter-spacing: 0.5px; cursor: pointer; text-align: center;
  }
  .call-channel-tab.sim-active {
    border-color: #00F0FF; color: #00F0FF; background: rgba(0, 240, 255, 0.12);
  }
  .call-channel-tab.wa-active {
    border-color: #25D366; color: #25D366; background: rgba(37, 211, 102, 0.12);
  }
  .date-divider {
    display: inline-block; background: #232834; border: 1px solid var(--amber); color: var(--amber);
    font-size: 11px; font-weight: bold; padding: 4px 10px; border-radius: 5px; margin: 12px 0 8px 0;
  }
  .call-session-card {
    background: #151820; border: 1px solid var(--border); border-radius: 8px;
    padding: 12px; margin-bottom: 10px;
  }
  .call-tree-card {
    flex: 1; background: #111622; border: 1px solid rgba(245, 158, 11, 0.34);
    border-radius: 9px; overflow: hidden; transition: border-color 0.15s ease;
  }
  .call-tree-card:hover { border-color: #F59E0B; }
  .call-tree-row-btn {
    width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 10px;
    padding: 10px 12px; background: transparent; border: none; color: var(--text);
    cursor: pointer; text-align: left; font-family: inherit;
  }
  .call-dir-badge {
    display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 900;
    padding: 2px 8px; border-radius: 5px; letter-spacing: 0.3px;
  }
  .call-dir-in { color: #00F0FF; border: 1px solid rgba(0,240,255,0.45); background: rgba(0,240,255,0.10); }
  .call-dir-out { color: #F59E0B; border: 1px solid rgba(245,158,11,0.5); background: rgba(245,158,11,0.12); }
  .call-dir-miss { color: #E57373; border: 1px solid rgba(229,115,115,0.5); background: rgba(229,115,115,0.12); }
  .call-drawer {
    border-top: 1px solid #243044; background: #0B0F17; padding: 11px 12px;
    display: flex; flex-direction: column; gap: 9px;
  }
  .gmail-count-pair { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
  .gmail-pill-unread {
    border-radius: 999px; padding: 2px 8px; font-size: 9.5px; font-weight: 900; letter-spacing: 0.3px;
    background: rgba(245, 158, 11, 0.16); border: 1px solid #F59E0B; color: #F59E0B;
  }
  .gmail-pill-unread.zero {
    background: #141923; border-color: #2A3447; color: var(--muted);
  }
  .gmail-pill-read {
    border-radius: 999px; padding: 2px 8px; font-size: 9.5px; font-weight: bold;
    background: #141923; border: 1px solid #2A3447; color: var(--muted);
  }
  .gmail-subj-card {
    flex: 1; background: #111622; border: 1px solid rgba(245, 158, 11, 0.34);
    border-radius: 9px; overflow: hidden; transition: border-color 0.15s ease;
  }
  .gmail-subj-card:hover { border-color: #F59E0B; }
  .gmail-subj-row {
    width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 10px;
    padding: 10px 12px; background: transparent; border: none; color: var(--text);
    cursor: pointer; text-align: left; font-family: inherit;
  }
  .gmail-unread-dot {
    width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0;
    background: #00F0FF; box-shadow: 0 0 8px rgba(0, 240, 255, 0.85);
  }
  .gmail-status-tag {
    font-size: 9px; font-weight: 900; padding: 1px 6px; border-radius: 4px; letter-spacing: 0.3px;
  }
  .gmail-status-tag.unread {
    color: #00F0FF; border: 1px solid rgba(0,240,255,0.45); background: rgba(0,240,255,0.12);
  }
  .gmail-status-tag.read {
    color: var(--muted); border: 1px solid #2A3447; background: #141923;
  }
  .gmail-reader-drawer {
    border-top: 1px solid #243044; background: #0B0F17; padding: 11px 12px;
  }
  .session-head {
    display: flex; justify-content: space-between; align-items: center;
    border-bottom: 1px solid var(--border); padding-bottom: 6px; margin-bottom: 10px;
    font-size: 11px; color: var(--muted);
  }
  .chat-stream { display: flex; flex-direction: column; gap: 7px; }
  .bubble-row { display: flex; width: 100%; }
  .bubble-row.right { justify-content: flex-end; }
  .bubble-row.left { justify-content: flex-start; }
  .bubble {
    max-width: 82%; padding: 8px 11px; border-radius: 8px; font-size: 12px; line-height: 1.4;
  }
  .bubble.ammar {
    background: rgba(77, 182, 172, 0.16); border: 1px solid var(--teal); color: var(--text);
    border-bottom-right-radius: 2px;
  }
  .bubble.caller {
    background: #222733; border: 1px solid var(--amber); color: var(--text);
    border-bottom-left-radius: 2px;
  }

  /* ADMIN VIEW */
  .user-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 16px; }
  .user-card { background: #171B23; border: 2px solid var(--border); border-radius: 8px; padding: 14px; box-shadow: 4px 4px 0px #0B0D11; }
  .user-top { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
  .avatar-box {
    width: 50px; height: 50px; border-radius: 8px; border: 2px solid var(--teal);
    background: #232834; display: flex; align-items: center; justify-content: center;
    font-size: 18px; font-weight: 900; color: var(--amber); overflow: hidden;
  }
  .avatar-box img { width: 100%; height: 100%; object-fit: cover; }
  .bio-thumbs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 10px 0; }
  .thumb-slot { background: #12151B; border: 1px solid var(--border); border-radius: 6px; padding: 4px; text-align: center; font-size: 9px; color: var(--muted); }
  .thumb-slot img { width: 100%; height: 50px; object-fit: cover; border-radius: 4px; display: block; margin-bottom: 3px; }
  .perm-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .perm-chip { padding: 4px 8px; border-radius: 5px; font-size: 11px; font-weight: bold; cursor: pointer; border: 1px solid var(--border); background: #212631; color: var(--muted); }
  .perm-chip.on { border-color: var(--teal); color: var(--teal); background: rgba(77,182,172,0.12); }
  select { background: #212631; color: var(--amber); border: 1px solid var(--amber); border-radius: 5px; padding: 4px 8px; font-size: 11px; font-weight: bold; }
  input[type=range] { accent-color: var(--teal); width: 120px; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand"><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAABAAAAAQACAYAAAB/HSuDAALGNklEQVR4nOzc53ccR5rvecF7T9B7T4qUl1rtpmf63vknd+/u3Zme6W55Q+89CcJ7VwCq4AreQwQl9T3PnojIyIgqgE6t7GxJ3xef988RUanz+2YBr5VVbnsNAAAAAAD8vMV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAAAAAAgOjFfgAAAAAAAIhe7AcAAAAAAIDoxX4AAAAAAACIXuwHAAAAAACA6MV+AAAAAAAAiF7sBwAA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" alt="S.A.D." style="width:30px;height:30px;border-radius:8px;object-fit:cover;vertical-align:middle;margin-right:10px;border:1px solid rgba(0,240,255,0.45);box-shadow:0 0 10px rgba(0,240,255,0.25);" />S.A.D. <span>// PC COMMAND & ADMIN</span></div>
    <div class="nav-tabs">
      <button id="tabBtnTelemetry" class="tab-btn active" onclick="switchTab('telemetry')">[01] COMMAND & COMMS HUB</button>
      <button id="tabBtnAdmin" class="tab-btn" onclick="switchTab('admin')">[02] ADMIN & BIOMETRIC VAULT</button>
    </div>
    <div style="display:flex; gap:8px; align-items:center;">
      <span id="wsStatus" class="pill warn">BRIDGE: CONNECTING...</span>
      <button class="btn amber" onclick="runTests()">RUN SELF-TESTS</button>
      <button id="clearAllBtn" class="btn coral" onclick="promptClearAllComms()">[CLEAR ALL]</button>
    </div>
  </div>

  <div class="block" style="margin-bottom:12px; padding:10px 14px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
    <div style="display:flex; align-items:center; gap:10px; flex:1; min-width:260px; flex-wrap:wrap;">
      <span style="color:var(--teal); font-weight:900; font-size:11px; white-space:nowrap;">[TAILSCALE SERVE WSS]</span>
      <span id="tailscalePrimaryBadge" class="pill ok" style="font-size:12px; letter-spacing:0.4px;">wss://ammar.tail8d2fbb.ts.net/ws</span>
      <input id="tunnelUrlInput" class="search-input" style="max-width:340px;" placeholder="Optional manual IP/URL override..." />
      <button class="btn" onclick="publishTunnel()">PUBLISH IP</button>
    </div>
    <span id="tunnelStatusBadge" class="pill warn">LAN / P2P SYNCING...</span>
  </div>

  <div id="viewTelemetry" class="grid">
    <div class="block col-4">
      <div class="block-header"><span>[01 // BACKEND SELF-TESTS]</span><span id="testBadge">READY</span></div>
      <div class="kpi-val" id="testScore">0 / 6 PASS</div>
      <div class="kpi-sub" id="testDetail">Verify OS mouse, keyboard, biometric vault & bridge</div>
    </div>

    <div class="block col-4">
      <div class="block-header">
        <span>[02 // AIR MOUSE & SENSITIVITY]</span>
        <span id="sensLabel">0.70x</span>
      </div>
      <div class="radar-box">
        <div id="cursorDot" class="cursor-dot" style="left:50%; top:50%;"></div>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; margin-top:6px;">
        <span class="kpi-sub" id="coordText">X: 50% | Y: 50%</span>
        <label class="kpi-sub">SPEED: <input id="sensSlider" type="range" min="0.25" max="1.60" step="0.05" value="0.70" oninput="updateSensitivity(this.value)" /></label>
      </div>
    </div>

    <div class="block col-4">
      <div class="block-header"><span>[03 // GAZE & KNOCK RADAR]</span><span>LIVE</span></div>
      <div id="gazeFeed" style="max-height:110px; overflow-y:auto;">
        <div class="kpi-sub">Listening for Knock! Knock! alerts or desk taps...</div>
      </div>
    </div>

    <div class="block col-6">
      <div class="block-header">
        <span>[04 // OCR & DRAG-DROP TELEPORT VAULT]</span>
        <div style="display:flex; gap:6px;">
          <button class="btn small" onclick="copyVault()">COPY</button>
          <button class="btn amber small" onclick="clearVault()">CLEAR</button>
        </div>
      </div>
      <div id="ocrVault" class="drop-zone" contenteditable="true" ondrop="handleDrop(event)" ondragover="event.preventDefault()">Scanned OCR text, flicked clipboard payloads, or dropped items appear here...</div>
    </div>

    <div class="block col-6">
      <div class="block-header">
        <span>[05 // LIVE BACKEND AUDIT LOGS]</span>
        <span id="packetCount">0 EVENTS</span>
      </div>
      <div id="logBox" class="log-box"></div>
    </div>

    <!-- BOTTOM LEFT HALF: REAL CALLS VAULT -->
    <div class="block col-6">
      <div class="block-header">
        <span>[06 // CALLS & TWO-SIDED SUMMARIES]</span>
        <span id="callsCountBadge" class="kpi-sub">0 CONTACTS STORED</span>
      </div>
      <div id="whisperLiveBanner" class="whisper-live-banner">
        <span>[🎙️ WHISPER LISTENING — SPEAKERPHONE]</span>
        <span id="whisperLivePreview" style="color:var(--text); font-weight:normal; font-size:10.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:52%;"></span>
      </div>
      <div class="calls-toolbar">
        <input id="callSearch" class="search-input" placeholder="Search saved or registered caller..." oninput="renderCallsGrid()" />
        <button id="sortBtn" class="btn" onclick="toggleCallSort()">SORT: A-Z</button>
      </div>
      <div id="callsGrid" class="contact-bento-grid">
        <div class="kpi-sub">Waiting for incoming/outgoing phone calls. New contacts appear here automatically.</div>
      </div>
    </div>

    <!-- BOTTOM RIGHT HALF: REAL SMART NOTIFICATIONS & 10-MIN OTP HUB -->
    <div class="block col-6">
      <div class="block-header">
        <span>[07 // SMART NOTIFICATIONS & 10-MIN OTP HUB]</span>
        <span class="kpi-sub">AUTO-STORED ON PC</span>
      </div>

      <div class="otp-strip">
        <div class="otp-header">
          <span>[OTP VAULT — AUTO-WIPES IN 10:00]</span>
          <span id="otpCount">0 ACTIVE</span>
        </div>
        <div id="otpList" class="otp-list">
          <span class="kpi-sub">No active OTPs from WhatsApp, Gmail, or Messages.</span>
        </div>
      </div>

      <div class="noti-subtabs">
        <div id="ntab-whatsapp" class="noti-tab active" onclick="switchNotiTab('whatsapp')" title="WhatsApp" aria-label="WhatsApp">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M12 2C6.48 2 2 6.32 2 11.65c0 2.04.66 3.94 1.79 5.5L2.5 22l5.02-1.26A10.17 10.17 0 0 0 12 21.3c5.52 0 10-4.32 10-9.65C22 6.32 17.52 2 12 2Z" fill="#25D366"/>
            <path d="M16.58 14.37c-.24-.12-1.42-.7-1.64-.78-.22-.08-.38-.12-.54.12-.16.24-.62.78-.76.94-.14.16-.28.18-.52.06-.24-.12-1.01-.37-1.93-1.18-.71-.63-1.2-1.42-1.34-1.66-.14-.24-.02-.37.1-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.54-1.3-.74-1.78-.2-.47-.4-.4-.54-.41h-.46c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2 0 1.18.86 2.32.98 2.48.12.16 1.69 2.58 4.1 3.62.57.25 1.02.4 1.37.51.58.18 1.1.16 1.52.1.46-.07 1.42-.58 1.62-1.14.2-.56.2-1.04.14-1.14-.06-.1-.22-.16-.46-.28Z" fill="#FFFFFF"/>
          </svg>
          <span id="nbadge-whatsapp" class="noti-count-pill">0</span>
        </div>
        <div id="ntab-gmail" class="noti-tab" onclick="switchNotiTab('gmail')" title="Gmail" aria-label="Gmail">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M2 7.5V18a2 2 0 0 0 2 2h3v-8.8L2 7.5Z" fill="#4285F4"/>
            <path d="M22 7.5V18a2 2 0 0 1-2 2h-3v-8.8L22 7.5Z" fill="#34A853"/>
            <path d="M17 11.2V20h0V7.2l5-3.2a2 2 0 0 1 0 3.5l-5 3.7Z" fill="#FBBC05"/>
            <path d="M2 7.5A2 2 0 0 1 4.9 4l7.1 5.3L19.1 4A2 2 0 0 1 22 7.5l-10 7.4L2 7.5Z" fill="#EA4335"/>
          </svg>
          <span id="nbadge-gmail" class="noti-count-pill">0</span>
        </div>
        <div id="ntab-messages" class="noti-tab" onclick="switchNotiTab('messages')" title="Google Messages" aria-label="Google Messages">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M5 4h11a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H9l-4 3.2V7a3 3 0 0 1 3-3Z" fill="#1A73E8"/>
            <path d="M8.5 8.5h11a2.5 2.5 0 0 1 2.5 2.5v5.8a2.5 2.5 0 0 1-2.5 2.5H13l-3.5 2.7v-2.7H8.5A2.5 2.5 0 0 1 6 16.8V11a2.5 2.5 0 0 1 2.5-2.5Z" fill="#4A9AF5"/>
            <path d="M9.5 12.2h8v1.3h-8v-1.3Zm0 2.6h5.5v1.3H9.5v-1.3Z" fill="#FFFFFF"/>
          </svg>
          <span id="nbadge-messages" class="noti-count-pill">0</span>
        </div>
      </div>

      <div id="notiCompartments" class="noti-compartments">
        <div class="kpi-sub">Instant notification summaries appear here (preserved even if deleted on phone).</div>
      </div>
    </div>
  </div>

  <!-- ADMIN & BIOMETRIC VAULT VIEW -->
  <div id="viewAdmin" class="grid" style="display:none;">
    <div class="block col-12">
      <div class="block-header">
        <span>[ADMIN // ENROLLED OPERATORS, BIOMETRIC PHOTOS & AUTHORITY CONTROL]</span>
        <span class="kpi-sub">LOCAL STORAGE: sad-prototype/sad_biometrics/</span>
      </div>
      <div id="userDirectory" class="user-grid"></div>
    </div>
  </div>

  <!-- CALL LOG MODAL -->
  <div id="callModal" class="modal-backdrop" onclick="if(event.target===this) closeCallModal()">
    <div class="modal-box">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:1px solid #1E2738; padding-bottom:10px; gap:10px;">
        <div style="flex:1;">
          <div id="modalSavedName" style="font-size:18px; font-weight:900; color:#E6E8EC;">Caller</div>
          <div id="modalRegName" style="font-size:12px; color:var(--faint); margin-top:2px;"></div>
          <div id="modalSaveBar" style="display:none; margin-top:8px; gap:6px; align-items:center;">
            <input id="modalSaveInput" placeholder="Save custom caller name..." style="background:#111622; border:1px solid #29354B; color:var(--text); border-radius:6px; padding:5px 8px; font-size:11px; font-family:monospace; width:220px;" />
            <button id="modalSaveBtn" class="btn small">[SAVE NAME]</button>
          </div>
        </div>
        <button class="btn coral" onclick="closeCallModal()">CLOSE [X]</button>
      </div>
      <div class="call-channel-tabs">
        <button id="tabChannelSim" class="call-channel-tab" onclick="switchCallChannelTab('SIM')">SIM (0)</button>
        <button id="tabChannelWa" class="call-channel-tab" onclick="switchCallChannelTab('WHATSAPP')">WHATSAPP (0)</button>
      </div>
      <div id="modalSessionsBody"></div>
    </div>
  </div>

  <!-- NOTIFICATION DRILL-DOWN MODAL -->
  <div id="notiModal" class="modal-backdrop" onclick="if(event.target===this) closeNotiModal()">
    <div class="modal-box">
      <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #1E2738; padding-bottom:10px; margin-bottom:12px; gap:11px;">
        <div id="notiModalAvatar" style="flex-shrink:0;"></div>
        <div style="flex:1; min-width:0;">
          <div id="notiModalTitle" style="font-size:18px; font-weight:900; color:#E6E8EC;">Contact</div>
          <div id="notiModalSub" style="font-size:12px; color:var(--faint); margin-top:2px;">Thread History</div>
        </div>
        <button class="btn coral" onclick="closeNotiModal()">CLOSE [X]</button>
      </div>
      <div id="notiModalBody" class="noti-tree-list"></div>
    </div>
  </div>

  <!-- CLEAR ALL CONFIRMATION MODAL -->
  <div id="clearConfirmModal" class="modal-backdrop" onclick="if(event.target===this) closeClearConfirmModal()">
    <div class="modal-box" style="max-width:440px;">
      <div style="font-size:16px; font-weight:900; color:#E57373; margin-bottom:8px;">[CONFIRM CLEAR ALL]</div>
      <div style="font-size:13px; color:#E6E8EC; line-height:1.5; margin-bottom:16px;">Are you sure you want to clear all calls and notifications?</div>
      <div style="display:flex; justify-content:flex-end; gap:10px;">
        <button id="confirmClearNoBtn" class="btn" onclick="closeClearConfirmModal()">NO, CANCEL</button>
        <button id="confirmClearYesBtn" class="btn coral" style="background:rgba(229,115,115,0.2);" onclick="executeClearAllComms()">YES, CLEAR ALL</button>
      </div>
    </div>
  </div>

  <!-- ANIMATED LIVE POPUP TOAST -->
  <div id="notiToast" class="noti-toast">
    <div style="display:flex; justify-content:space-between; font-size:11px; font-weight:bold; color:var(--amber); margin-bottom:4px;">
      <span id="toastApp">LIVE ALERT</span>
      <span id="toastTime">NOW</span>
    </div>
    <div id="toastSender" style="font-size:13px; font-weight:bold; color:var(--teal); margin-bottom:3px;">Sender</div>
    <div id="toastSummary" style="font-size:12px; color:var(--text);">Summary text</div>
  </div>

<script>
  let ws;
  let totalEvents = 0;
  let callsData = {};
  let callSortAsc = true;
  let notisData = { whatsapp: {}, gmail: {}, messages: {} };
  let avatarsData = {};
  let gmailFetchingId = "";
  let activeNotiApp = "whatsapp";
  let activeOtps = [];
  let historyData = [];
  let toastTimer = null;

  fetch("/api/comms").then(r => r.json()).then(state => {
    callsData = state.calls || {};
    notisData = state.notis || { whatsapp: {}, gmail: {}, messages: {} };
    avatarsData = state.avatars || {};
    activeOtps = state.otps || [];
    renderCallsGrid();
    renderNotiCompartments();
    renderOtps();
  }).catch(() => {});

  function switchTab(tab) {
    document.getElementById("viewTelemetry").style.display = tab === "telemetry" ? "grid" : "none";
    document.getElementById("viewAdmin").style.display = tab === "admin" ? "grid" : "none";
    document.getElementById("tabBtnTelemetry").className = "tab-btn" + (tab === "telemetry" ? " active" : "");
    document.getElementById("tabBtnAdmin").className = "tab-btn" + (tab === "admin" ? " active" : "");
    if (tab === "admin" && ws && ws.readyState === 1) ws.send(JSON.stringify({ action: "GET_USERS" }));
  }

  function switchNotiTab(app) {
    activeNotiApp = app;
    ["whatsapp", "gmail", "messages"].forEach(k => {
      document.getElementById("ntab-" + k).className = "noti-tab" + (k === app ? " active" : "");
    });
    activeModalNotiKey = null;
    closeNotiModal();
    renderNotiCompartments();
  }

  function promptClearAllComms() {
    const m = document.getElementById("clearConfirmModal");
    if (m) m.style.display = "flex";
  }

  function closeClearConfirmModal() {
    const m = document.getElementById("clearConfirmModal");
    if (m) m.style.display = "none";
  }

  function executeClearAllComms() {
    closeClearConfirmModal();
    const btn = document.getElementById("clearAllBtn");
    const prev = btn ? btn.textContent : "[CLEAR ALL]";
    if (btn) btn.textContent = "CLEARING...";
    fetch("/api/clear", { method: "POST" })
      .then(r => r.json())
      .then(() => {
        applyClearedUiState();
        if (btn) btn.textContent = "CLEARED";
        setTimeout(() => { if (btn) btn.textContent = prev; }, 1200);
      })
      .catch(() => {
        if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "CLEAR_ALL" }));
        applyClearedUiState();
        if (btn) btn.textContent = prev;
      });
  }

  function applyClearedUiState() {
    callsData = {};
    notisData = { whatsapp: {}, gmail: {}, messages: {} };
    activeOtps = [];
    historyData = [];
    activeModalContactKey = null;
    activeModalNotiKey = null;
    closeCallModal();
    closeNotiModal();
    renderCallsGrid();
    renderNotiCompartments();
    renderOtps();
  }

  function toggleCallSort() {
    callSortAsc = !callSortAsc;
    document.getElementById("sortBtn").textContent = callSortAsc ? "SORT: A-Z" : "SORT: Z-A";
    renderCallsGrid();
  }

  function showNotiPopup(app, sender, summary) {
    const t = document.getElementById("notiToast");
    document.getElementById("toastApp").textContent = app.toUpperCase() + " // LIVE CAPTURE";
    document.getElementById("toastTime").textContent = new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', second:'2-digit'});
    document.getElementById("toastSender").textContent = sender;
    document.getElementById("toastSummary").textContent = summary;
    t.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.style.display = "none"; }, 4500);
  }

  function copyOtpCode(code, btnEl) {
    if (!code) return;
    navigator.clipboard.writeText(String(code)).then(() => {
      if (btnEl) {
        const prev = btnEl.textContent;
        btnEl.textContent = "COPIED!";
        setTimeout(() => { btnEl.textContent = prev; }, 1400);
      }
    }).catch(() => {});
  }

  function escHtml(val) {
    return String(val == null ? "" : val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let activeModalContactKey = null;
  let activeCallChannelTab = "SIM";
  let expandedCallId = "";
  let whisperRecapCallId = "";

  function toggleCallDrawer(encodedCid) {
    const cid = decodeURIComponent(encodedCid || "");
    expandedCallId = expandedCallId === cid ? "" : cid;
    renderCallModalBody();
  }

  async function toggleWhisperRecap(encodedCid, btnEl) {
    const cid = decodeURIComponent(encodedCid || "");
    if (!cid) return;
    const isRecordingThis = whisperRecapCallId === cid;
    const action = isRecordingThis ? "stop" : "start";
    if (!isRecordingThis) {
      whisperRecapCallId = cid;
      if (btnEl) {
        btnEl.textContent = "[⏹ STOP & SUMMARIZE]";
        btnEl.className = "btn coral small";
      }
    } else {
      whisperRecapCallId = "";
      if (btnEl) btnEl.textContent = "[TRANSCRIBING WHISPER...]";
    }
    try {
      const res = await fetch("/api/whisper-recap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId: cid, action })
      });
      const json = await res.json();
      if (action === "stop") {
        fetch("/api/comms").then(r => r.json()).then(state => {
          callsData = state.calls || callsData;
          renderCallsGrid();
          renderCallModalBody();
        }).catch(() => {});
      } else if (json && !json.ok) {
        whisperRecapCallId = "";
        renderCallModalBody();
      }
    } catch (_e) {
      whisperRecapCallId = "";
      renderCallModalBody();
    }
  }

  async function saveCallerName(encodedNumber, encodedKey, inputId, btnEl) {
    const inp = document.getElementById(inputId);
    const cleanName = inp ? inp.value.trim() : "";
    if (!cleanName) return;
    const prev = btnEl ? btnEl.textContent : "";
    if (btnEl) btnEl.textContent = "SAVING...";
    try {
      const res = await fetch("/api/caller-name", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          number: decodeURIComponent(encodedNumber || ""),
          callKey: decodeURIComponent(encodedKey || ""),
          name: cleanName
        })
      });
      const json = await res.json();
      if (json && json.ok) {
        if (btnEl) btnEl.textContent = "SAVED";
        fetch("/api/comms").then(r => r.json()).then(state => {
          callsData = state.calls || {};
          renderCallsGrid();
          const modal = document.getElementById("callModal");
          if (modal && modal.style.display === "flex") {
            const k = decodeURIComponent(encodedKey || "");
            if (callsData[k]) openCallModal(encodeURIComponent(k), activeCallChannelTab);
          }
        }).catch(() => {});
      } else if (btnEl) {
        btnEl.textContent = prev || "[SAVE NAME]";
      }
    } catch (_e) {
      if (btnEl) btnEl.textContent = prev || "[SAVE NAME]";
    }
  }

  async function deleteCallContact(encodedKey, btnEl) {
    const contactKey = decodeURIComponent(encodedKey || "");
    if (!contactKey) return;
    if (btnEl) btnEl.disabled = true;
    delete callsData[contactKey];
    if (activeModalContactKey === contactKey) {
      activeModalContactKey = null;
      closeCallModal();
    }
    renderCallsGrid();
    try {
      const res = await fetch("/api/delete-call-contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactKey })
      });
      if (!res || !res.ok) throw new Error("HTTP delete failed");
    } catch (_e) {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify({ type: "DELETE_CALL_CONTACT", contactKey }));
      }
    }
  }

  function formatCallerDisplay(c) {
    if (!c) return { title: "Private Number", subtitle: "" };
    const num = String(c.number || "").trim();
    const saved = String(c.savedName || c.callerName || "").trim();
    const reg = String(c.registeredName || "").trim();
    if (!c.isUnsaved && saved) {
      return {
        title: saved,
        subtitle: num && num !== saved ? num : (reg && reg !== saved ? "Registered: " + reg : "")
      };
    }
    const primary = num || saved || "Private Number";
    return {
      title: primary,
      subtitle: reg && reg !== primary ? "Registered: " + reg : ""
    };
  }

  function renderCallsGrid() {
    const grid = document.getElementById("callsGrid");
    const allKeys = Object.keys(callsData);
    document.getElementById("callsCountBadge").textContent = allKeys.length + " CONTACTS STORED";
    const q = (document.getElementById("callSearch").value || "").toLowerCase();
    let list = Object.values(callsData).filter(c =>
      (c.savedName || "").toLowerCase().includes(q) ||
      (c.callerName || "").toLowerCase().includes(q) ||
      (c.registeredName || "").toLowerCase().includes(q) ||
      (c.number || "").toLowerCase().includes(q)
    );
    list.sort((a, b) => {
      const cmp = (a.savedName || a.number || "").localeCompare(b.savedName || b.number || "");
      return callSortAsc ? cmp : -cmp;
    });
    if (!list.length) {
      grid.innerHTML = `<div class="kpi-sub">Waiting for incoming/outgoing phone calls. Contacts appear here automatically.</div>`;
      return;
    }
    grid.innerHTML = list.map((c, idx) => {
      const logs = Array.isArray(c.logs) ? c.logs : [];
      const last = logs[0] || {};
      const isUnsaved = Boolean(c.isUnsaved);
      const disp = formatCallerDisplay(c);
      const lastTs = c.lastCallTime || last.time || "--:--";
      const totalCount = logs.length;
      const encKey = encodeURIComponent(c.key || c.savedName || "");
      const encNum = encodeURIComponent(c.number || c.key || "");
      const inputId = "saveCallerInp_" + idx;
      const subHtml = disp.subtitle ? `<div style="font-size:10px; color:var(--muted); font-family:monospace; margin-top:2px;">${escHtml(disp.subtitle)}</div>` : "";
      const saveRow = isUnsaved ? `
        <div style="display:flex; gap:4px; margin:7px 0;" onclick="event.stopPropagation()">
          <input id="${inputId}" placeholder="Name this number..." style="flex:1; min-width:85px; background:#0F1218; border:1px solid var(--border); color:var(--text); border-radius:4px; padding:4px 6px; font-size:10px; font-family:monospace;" onclick="event.stopPropagation()" />
          <button class="btn small" style="padding:4px 7px; font-size:9px;" onclick="event.stopPropagation(); saveCallerName('${encNum}', '${encKey}', '${inputId}', this)">[SAVE NAME]</button>
        </div>
      ` : "";
      return `
        <div class="contact-card" style="background:rgba(11,15,23,0.92); border-color:#243044;" onclick="openCallModal('${encKey}')">
          <button class="contact-del-btn" title="Delete Contact Calls" aria-label="Delete Contact Calls" onclick="event.stopPropagation(); deleteCallContact('${encKey}', this)">×</button>
          <div class="contact-saved">${escHtml(disp.title)}</div>
          ${subHtml}
          ${saveRow}
          <div class="contact-meta" style="margin-top:6px;">
            <span>${escHtml(lastTs)}</span>
            <span>${totalCount} ${totalCount === 1 ? 'CALL' : 'CALLS'}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  function switchCallChannelTab(tabName) {
    activeCallChannelTab = tabName === "WHATSAPP" ? "WHATSAPP" : "SIM";
    renderCallModalBody();
  }

  function renderCallModalBody() {
    if (!activeModalContactKey || !callsData[activeModalContactKey]) return;
    const contact = callsData[activeModalContactKey];
    const allLogs = Array.isArray(contact.logs) ? contact.logs : [];
    const simLogs = allLogs.filter(l => l.callSource !== "WHATSAPP_CALL");
    const waLogs = allLogs.filter(l => l.callSource === "WHATSAPP_CALL");

    const simBtn = document.getElementById("tabChannelSim");
    const waBtn = document.getElementById("tabChannelWa");
    if (simBtn) {
      simBtn.textContent = `SIM (${simLogs.length})`;
      simBtn.className = "call-channel-tab" + (activeCallChannelTab === "SIM" ? " sim-active" : "");
    }
    if (waBtn) {
      waBtn.textContent = `WHATSAPP (${waLogs.length})`;
      waBtn.className = "call-channel-tab" + (activeCallChannelTab === "WHATSAPP" ? " wa-active" : "");
    }

    const filteredLogs = activeCallChannelTab === "WHATSAPP" ? waLogs : simLogs;
    if (!filteredLogs.length) {
      document.getElementById("modalSessionsBody").innerHTML = `
        <div class="kpi-sub" style="padding:22px; text-align:center;">
          No ${activeCallChannelTab} calls recorded for ${escHtml(contact.savedName || contact.number || "this contact")}.
        </div>
      `;
      return;
    }

    const grouped = {};
    const orderedLogs = [...filteredLogs].sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    orderedLogs.forEach(log => {
      const dayLbl = log.dateLabel || formatNotiDayLabel(log.timestamp || Date.now());
      if (!grouped[dayLbl]) grouped[dayLbl] = [];
      grouped[dayLbl].push(log);
    });

    const accentColor = activeCallChannelTab === "WHATSAPP" ? "#25D366" : "#00F0FF";
    const html = Object.keys(grouped).map(dayLabel => {
      const dayItems = grouped[dayLabel] || [];
      const countLbl = `${dayItems.length} ${dayItems.length === 1 ? "Call" : "Calls"}`;
      const rowsHtml = dayItems.map((sess, idx) => {
        const isLast = idx === dayItems.length - 1;
        const cid = String(sess.callId || sess.id || `call_${idx}`);
        const encCid = encodeURIComponent(cid);
        const isExpanded = expandedCallId === cid;
        const trunkDiv = !isLast ? `<div class="noti-tree-trunk"></div>` : "";
        const curveSvg = `
          <svg width="42" height="36" viewBox="0 0 42 36" style="position:absolute; left:0; top:0; overflow:visible;">
            <path d="M 21 0 L 21 12 Q 21 24 33 24 L 41 24" stroke="rgba(245,158,11,0.35)" stroke-width="5" stroke-linecap="round" fill="none" />
            <path d="M 21 0 L 21 12 Q 21 24 33 24 L 41 24" stroke="#F59E0B" stroke-width="1.8" stroke-linecap="round" fill="none" />
            <circle cx="41" cy="24" r="5" fill="rgba(245,158,11,0.35)" />
            <circle cx="41" cy="24" r="2.8" fill="#F59E0B" />
          </svg>
        `;

        const dirRaw = String(sess.callType || "").toUpperCase();
        const isMiss = dirRaw === "MISSED" || String(sess.callState || "").toUpperCase() === "MISSED";
        const isOut = dirRaw === "OUTGOING";
        const dirClass = isMiss ? "call-dir-miss" : isOut ? "call-dir-out" : "call-dir-in";
        const dirText = isMiss ? "Missed ✕" : isOut ? "Outgoing ↗" : "Incoming ↙";
        const callTimeStr = String(sess.time || "--:--").toLowerCase();
        const turnsList = sess.callChat || sess.turns || [];
        const hasDetails = turnsList.length > 0 || Boolean(sess.callSummary && sess.callSummary.tldr);
        const transcriptDot = hasDetails
          ? `<span style="color:#F59E0B; font-size:10px; font-weight:bold; border:1px solid rgba(245,158,11,0.45); background:rgba(245,158,11,0.12); padding:1px 6px; border-radius:4px;">TRANSCRIPT</span>`
          : "";

        let drawerHtml = "";
        if (isExpanded) {
          const bubbles = turnsList.map(t => {
            const isMe = t.sender === "ME" || ["ammar", "you"].includes((t.speaker || "").toLowerCase());
            return `
              <div class="bubble-row ${isMe ? 'right' : 'left'}">
                <div class="bubble ${isMe ? 'ammar' : 'caller'}">
                  <strong>${isMe ? 'YOU' : escHtml(formatCallerDisplay(contact).title || "Caller")}:</strong> ${escHtml(t.text)}
                </div>
              </div>
            `;
          }).join("");
          const sum = sess.callSummary;
          const bullets = sum && Array.isArray(sum.highlights) ? sum.highlights.map(h => `<li>${escHtml(h)}</li>`).join("") : "";
          const sumHtml = sum ? `
            <div style="padding:8px 10px; border-radius:6px; background:rgba(0,240,255,0.08); border:1px solid rgba(0,240,255,0.4); font-size:11px;">
              <div style="color:#00F0FF; font-weight:bold; margin-bottom:3px;">CALL SUMMARY // TL;DR</div>
              <div style="color:var(--text); margin-bottom:4px;">${escHtml(sum.tldr || "")}</div>
              ${bullets ? `<ul style="margin:0; padding-left:16px; color:var(--muted);">${bullets}</ul>` : ""}
            </div>
          ` : "";
          const isRecThis = whisperRecapCallId === cid;
          drawerHtml = `
            <div class="call-drawer" id="callDrawer_${escHtml(cid)}">
              <div class="chat-stream">${bubbles || '<span class="kpi-sub">No live transcript captured for this call yet. Use Whisper Recap below to record a quick spoken summary.</span>'}</div>
              ${sumHtml}
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-top:2px;">
                <button class="btn ${isRecThis ? 'coral' : 'amber'} small" onclick="event.stopPropagation(); toggleWhisperRecap('${encCid}', this)">
                  ${isRecThis ? '[⏹ STOP & SUMMARIZE]' : '[🎙️ WHISPER VOICE SUMMARY]'}
                </button>
                ${sess.offlineSynced ? '<span style="font-size:9px; color:var(--amber); border:1px solid rgba(244,162,97,0.5); padding:2px 6px; border-radius:4px;">OFFLINE SYNCED</span>' : ''}
              </div>
            </div>
          `;
        }

        return `
          <div class="noti-tree-row">
            <div class="noti-tree-gutter">
              ${trunkDiv}
              ${curveSvg}
            </div>
            <div class="call-tree-card">
              <button class="call-tree-row-btn" onclick="toggleCallDrawer('${encCid}')">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                  <span class="call-dir-badge ${dirClass}">${dirText}</span>
                  <span style="font-size:12px; color:#E6E8EC; font-weight:bold;">${escHtml(callTimeStr)}</span>
                </div>
                <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
                  ${transcriptDot}
                  <span style="color:${accentColor}; font-size:11.5px; font-weight:bold;">Duration: ${escHtml(sess.duration || "00m 00s")}</span>
                  <span style="color:var(--muted); font-size:12px;">${isExpanded ? '▾' : '▸'}</span>
                </div>
              </button>
              ${drawerHtml}
            </div>
          </div>
        `;
      }).join("");

      return `
        <div class="noti-day-comp" style="margin-bottom:12px;">
          <div class="noti-day-head">
            <div class="noti-day-title"><span class="noti-day-dot"></span><span>${escHtml(dayLabel)}</span></div>
            <span class="noti-day-pill">${escHtml(countLbl)}</span>
          </div>
          <div class="noti-day-msgs">${rowsHtml}</div>
        </div>
      `;
    }).join("");

    document.getElementById("modalSessionsBody").innerHTML = `<div class="noti-tree-list">${html}</div>`;
  }

  function openCallModal(encodedKey, preserveTab) {
    const key = decodeURIComponent(encodedKey);
    const contact = callsData[key];
    if (!contact) return;
    activeModalContactKey = key;
    expandedCallId = "";
    const last = (contact.logs && contact.logs[0]) || {};
    if (!preserveTab) {
      activeCallChannelTab = last.callSource === "WHATSAPP_CALL" ? "WHATSAPP" : "SIM";
    } else {
      activeCallChannelTab = preserveTab === "WHATSAPP" ? "WHATSAPP" : "SIM";
    }

    const disp = formatCallerDisplay(contact);
    document.getElementById("modalSavedName").textContent = disp.title;
    const regEl = document.getElementById("modalRegName");
    if (regEl) {
      regEl.textContent = disp.subtitle;
      regEl.style.display = disp.subtitle ? "block" : "none";
    }

    const saveBar = document.getElementById("modalSaveBar");
    const saveInp = document.getElementById("modalSaveInput");
    const saveBtn = document.getElementById("modalSaveBtn");
    if (saveBar && saveInp && saveBtn) {
      if (contact.isUnsaved) {
        saveBar.style.display = "flex";
        saveInp.value = "";
        saveBtn.textContent = "[SAVE NAME]";
        saveBtn.onclick = () => saveCallerName(
          encodeURIComponent(contact.number || contact.key || ""),
          encodeURIComponent(contact.key || ""),
          "modalSaveInput",
          saveBtn
        );
      } else {
        saveBar.style.display = "none";
      }
    }

    renderCallModalBody();
    document.getElementById("callModal").style.display = "flex";
  }

  function closeCallModal() {
    document.getElementById("callModal").style.display = "none";
  }

  let activeModalNotiKey = null;
  let expandedGmailId = "";

  function formatEmailShortTime(it) {
    const dtStr = String((it && (it.dateTime || it.time)) || "").trim();
    const m = dtStr.match(/(\d{1,2}:\d{2}\s*(?:am|pm))/i);
    if (m) return m[1].toLowerCase();
    const ts = Number(it && (it.sourceTimestamp || it.timestamp)) || 0;
    if (ts > 0) {
      return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).toLowerCase();
    }
    return "--:--";
  }

  function markEmailReadOnPc(emailId) {
    if (!emailId) return;
    fetch("/api/mark-email-read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emailId })
    }).catch(() => {});
  }

  function toggleGmailSubjectRow(encEmailId, encComp, encSender, encEmail, encSubj, shouldFetchImap) {
    const emailId = decodeURIComponent(encEmailId || "");
    if (!emailId) return;
    if (expandedGmailId === emailId) {
      expandedGmailId = "";
      if (activeModalNotiKey) openNotiModal(encodeURIComponent(activeModalNotiKey), true);
      return;
    }
    expandedGmailId = emailId;
    const compTitle = decodeURIComponent(encComp || "");
    const gmBucket = notisData.gmail || {};
    const grp = gmBucket[compTitle];
    if (grp && Array.isArray(grp.items)) {
      const target = grp.items.find(x => x && (x.id === emailId || x.dedupKey === emailId));
      if (target && !target.isRead) {
        target.isRead = true;
        renderNotiCompartments();
        markEmailReadOnPc(emailId);
      }
    }
    if (activeModalNotiKey) {
      openNotiModal(encodeURIComponent(activeModalNotiKey), true);
    }
    if (shouldFetchImap) {
      fetchFullEmailFromPc(encComp, encEmailId, encSender, encEmail, encSubj);
    }
  }

  function getAvatarInitials(name) {
    const words = String(name || "").replace(/[<>"'()]/g, " ").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "?";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  function getMiniAppSvg(appId) {
    if (appId === "gmail") {
      return `<svg width="10" height="10" viewBox="0 0 24 24" fill="none"><path d="M2 7.5V18a2 2 0 0 0 2 2h3v-8.8L2 7.5Z" fill="#4285F4"/><path d="M22 7.5V18a2 2 0 0 1-2 2h-3v-8.8L22 7.5Z" fill="#34A853"/><path d="M17 11.2V20V7.2l5-3.2a2 2 0 0 1 0 3.5l-5 3.7Z" fill="#FBBC05"/><path d="M2 7.5A2 2 0 0 1 4.9 4l7.1 5.3L19.1 4A2 2 0 0 1 22 7.5l-10 7.4L2 7.5Z" fill="#EA4335"/></svg>`;
    }
    if (appId === "messages") {
      return `<svg width="10" height="10" viewBox="0 0 24 24" fill="none"><path d="M5 4h11a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H9l-4 3.2V7a3 3 0 0 1 3-3Z" fill="#1A73E8"/><path d="M8.5 8.5h11a2.5 2.5 0 0 1 2.5 2.5v5.8a2.5 2.5 0 0 1-2.5 2.5H13l-3.5 2.7v-2.7H8.5A2.5 2.5 0 0 1 6 16.8V11a2.5 2.5 0 0 1 2.5-2.5Z" fill="#4A9AF5"/></svg>`;
    }
    return `<svg width="10" height="10" viewBox="0 0 24 24" fill="none"><path d="M12 2C6.48 2 2 6.32 2 11.65c0 2.04.66 3.94 1.79 5.5L2.5 22l5.02-1.26A10.17 10.17 0 0 0 12 21.3c5.52 0 10-4.32 10-9.65C22 6.32 17.52 2 12 2Z" fill="#25D366"/><path d="M16.58 14.37c-.24-.12-1.42-.7-1.64-.78-.22-.08-.38-.12-.54.12-.16.24-.62.78-.76.94-.14.16-.28.18-.52.06-.24-.12-1.01-.37-1.93-1.18-.71-.63-1.2-1.42-1.34-1.66-.14-.24-.02-.37.1-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.54-1.3-.74-1.78-.2-.47-.4-.4-.54-.41h-.46c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2 0 1.18.86 2.32.98 2.48.12.16 1.69 2.58 4.1 3.62.57.25 1.02.4 1.37.51.58.18 1.1.16 1.52.1.46-.07 1.42-.58 1.62-1.14.2-.56.2-1.04.14-1.14-.06-.1-.22-.16-.46-.28Z" fill="#FFFFFF"/></svg>`;
  }

  function renderAvatarHtml(appId, compTitle, groupObj) {
    const cacheKey = String(appId || "messages").toLowerCase() + "|" + String(compTitle || "").trim().toLowerCase();
    const avatarUri = (groupObj && groupObj.avatarUri) || avatarsData[cacheKey] || "";
    const ringColor = appId === "gmail" ? "#EA4335" : (appId === "messages" ? "#1A73E8" : "#25D366");
    const ringGlow = appId === "gmail" ? "rgba(234,67,53,0.32)" : (appId === "messages" ? "rgba(26,115,232,0.32)" : "rgba(37,211,102,0.32)");
    const inner = avatarUri
      ? `<img class="noti-avatar-img" src="${escHtml(avatarUri)}" alt="" />`
      : `<div class="noti-avatar-mono">${escHtml(getAvatarInitials(compTitle))}</div>`;
    return `
      <div class="noti-avatar-wrap" style="border-color:${ringColor}; box-shadow:0 0 10px ${ringGlow};">
        ${inner}
        <div class="noti-avatar-badge">${getMiniAppSvg(appId)}</div>
      </div>
    `;
  }

  const NOTI_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

  function formatNotiDayLabel(tsMs) {
    const d = new Date(Number(tsMs) || Date.now());
    const now = new Date();
    const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const itemMid = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((todayMid - itemMid) / 86400000);
    const base = `${d.getDate()} ${NOTI_MONTHS[d.getMonth()] || "Jan"} ${d.getFullYear()}`;
    if (diffDays === 0) return `Today • ${base}`;
    if (diffDays === 1) return `Yesterday • ${base}`;
    return base;
  }

  function groupNotiItemsByDayChronological(rawItems) {
    const sorted = [...(Array.isArray(rawItems) ? rawItems : [])].sort((a, b) => {
      const tA = Number(a && (a.sourceTimestamp || a.timestamp)) || 0;
      const tB = Number(b && (b.sourceTimestamp || b.timestamp)) || 0;
      return tA - tB;
    });
    const byDay = [];
    const lookup = {};
    sorted.forEach(it => {
      const ts = Number(it && (it.sourceTimestamp || it.timestamp)) || Date.now();
      const d = new Date(ts);
      const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      if (!lookup[dayKey]) {
        lookup[dayKey] = { dayKey, dayLabel: formatNotiDayLabel(ts), items: [] };
        byDay.push(lookup[dayKey]);
      }
      lookup[dayKey].items.push(it);
    });
    return byDay;
  }

  function linkifySafeText(raw) {
    const escaped = escHtml(raw || "");
    return escaped.replace(/(https?:\/\/[^\s<>"')]+)/gi, (u) => {
      if (u.length > 60) {
        return `<a class="btn small" style="display:inline-flex; padding:2px 8px; margin:0 2px; font-size:10px; text-decoration:none; vertical-align:middle;" href="${u}" target="_blank" rel="noopener noreferrer">[Open Link]</a>`;
      }
      return `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`;
    });
  }

  function fetchFullEmailFromPc(encComp, encItemId, encSender, encEmail, encSubj) {
    const compTitle = decodeURIComponent(encComp || "");
    const itemId = decodeURIComponent(encItemId || "");
    const senderName = decodeURIComponent(encSender || "");
    const senderEmail = decodeURIComponent(encEmail || "");
    const subj = decodeURIComponent(encSubj || "");
    gmailFetchingId = itemId || compTitle;
    if (activeModalNotiKey && document.getElementById("notiModal")?.style.display === "flex") {
      openNotiModal(encodeURIComponent(activeModalNotiKey), true);
    }
    fetch("/api/gmail-fetch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        compartmentTitle: compTitle,
        itemId: itemId,
        sender: senderName,
        senderEmail: senderEmail,
        subject: subj
      })
    }).then(r => r.json()).then(res => {
      gmailFetchingId = "";
      if (res && !res.ok) {
        const errBox = document.getElementById("notiModalGmailErr");
        if (errBox) {
          errBox.textContent = res.error || "Unable to fetch full email.";
          errBox.style.display = "block";
        }
        return;
      }
      fetch("/api/comms").then(r => r.json()).then(state => {
        notisData = state.notis || notisData;
        if (state.avatars) avatarsData = state.avatars;
        renderNotiCompartments();
        if (activeModalNotiKey && document.getElementById("notiModal")?.style.display === "flex") {
          openNotiModal(encodeURIComponent(activeModalNotiKey), true);
        }
      }).catch(() => {});
    }).catch(() => {
      gmailFetchingId = "";
    });
  }

  function openNotiModal(encodedCompTitle, skipAutoFetch) {
    const key = decodeURIComponent(encodedCompTitle);
    const bucket = notisData[activeNotiApp] || {};
    const group = bucket[key];
    if (!group) return;
    if (activeModalNotiKey !== key) {
      expandedGmailId = "";
    }
    activeModalNotiKey = key;
    const isGroup = Boolean(group.isGroup);
    const compName = group.compartmentTitle || key;
    const avBox = document.getElementById("notiModalAvatar");
    if (avBox) avBox.innerHTML = renderAvatarHtml(activeNotiApp, compName, group);
    document.getElementById("notiModalTitle").textContent = compName;
    if (activeNotiApp === "gmail") {
      const gmItems = Array.isArray(group.items) ? group.items : [];
      const uCnt = gmItems.filter(x => !x.isRead).length;
      const rCnt = gmItems.length - uCnt;
      document.getElementById("notiModalSub").textContent =
        (group.senderEmail ? `${group.senderEmail} • ` : "") + `${uCnt} UNREAD • ${rCnt} READ`;
    } else {
      document.getElementById("notiModalSub").textContent = isGroup
        ? `GROUP CHAT THREAD • ${(group.items || []).length} MESSAGES`
        : (group.senderEmail ? `${group.senderEmail} • ` : "") + `${(group.items || []).length} MESSAGES`;
    }

    const dayGroups = groupNotiItemsByDayChronological(group.items || []);
    const errBannerHtml = activeNotiApp === "gmail"
      ? `<div id="notiModalGmailErr" style="display:none; padding:7px 10px; border-radius:6px; border:1px solid rgba(245,158,11,0.5); background:rgba(245,158,11,0.12); color:#F59E0B; font-size:11px; margin-bottom:4px;"></div>`
      : "";
    const html = errBannerHtml + dayGroups.map(dayGrp => {
      const countLbl = activeNotiApp === "gmail"
        ? `${dayGrp.items.length} ${dayGrp.items.length === 1 ? "Email" : "Emails"}`
        : `${dayGrp.items.length} ${dayGrp.items.length === 1 ? "Message" : "Messages"}`;
      const rowsHtml = dayGrp.items.map((it, idx) => {
        const isLast = idx === dayGrp.items.length - 1;
        const otpBtn = it.otp
          ? `<button class="btn small" style="padding:2px 7px; font-size:9px;" onclick="copyOtpCode('${escHtml(it.otp)}', this)">[COPY OTP: ${escHtml(it.otp)}]</button>`
          : "";
        const antiDel = it.deletedOnPhone
          ? `<span class="anti-del-badge">DELETED ON PHONE • SAVED</span>`
          : "";
        const trunkDiv = !isLast
          ? `<div class="noti-tree-trunk"></div>`
          : "";
        const curveSvg = `
          <svg width="42" height="36" viewBox="0 0 42 36" style="position:absolute; left:0; top:0; overflow:visible;">
            <path d="M 21 0 L 21 12 Q 21 24 33 24 L 41 24" stroke="rgba(245,158,11,0.35)" stroke-width="5" stroke-linecap="round" fill="none" />
            <path d="M 21 0 L 21 12 Q 21 24 33 24 L 41 24" stroke="#F59E0B" stroke-width="1.8" stroke-linecap="round" fill="none" />
            <circle cx="41" cy="24" r="5" fill="rgba(245,158,11,0.35)" />
            <circle cx="41" cy="24" r="2.8" fill="#F59E0B" />
          </svg>
        `;
        if (activeNotiApp === "gmail") {
          const emailId = String(it.id || it.dedupKey || `gm_${idx}`);
          const encEmailId = encodeURIComponent(emailId);
          const emailSender = it.sender || compName;
          const emailAddr = it.senderEmail || group.senderEmail || "";
          const fromText = emailAddr && emailAddr !== emailSender ? `${emailSender} <${emailAddr}>` : emailSender;
          const toText = it.to || "ammarkhan6211@gmail.com";
          const subjLine = it.subject || compName;
          const bodyFull = it.fullBody || it.summary || it.body || "";
          const gmUrl = "https://mail.google.com/mail/u/0/#search/" + encodeURIComponent(subjLine || emailAddr || emailSender);
          const isRead = Boolean(it.isRead);
          const isExpanded = expandedGmailId === emailId;
          const isFetchingThis = gmailFetchingId && (gmailFetchingId === it.id || gmailFetchingId === compName);
          const shortTime = formatEmailShortTime(it);
          const dotHtml = !isRead ? `<span class="gmail-unread-dot" title="Unread"></span>` : "";
          const statusTag = `<span class="gmail-status-tag ${isRead ? 'read' : 'unread'}">${isRead ? 'READ' : 'UNREAD'}</span>`;
          const drawerHtml = isExpanded ? `
            <div class="gmail-reader-drawer" id="gmailDrawer_${escHtml(emailId)}">
              <div class="inbox-reader-card">
                <div class="inbox-meta-box">
                  <div><strong style="color:#F59E0B;">From:</strong> ${escHtml(fromText)}</div>
                  <div><strong style="color:#F59E0B;">To:</strong> ${escHtml(toText)}</div>
                  <div style="color:var(--muted); margin-top:2px;">${escHtml(it.dateTime || it.time || "--:--")}</div>
                </div>
                <div class="inbox-body-pane">${isFetchingThis && !it.imapSynced ? 'Loading full email via IMAP...\n\n' : ''}${linkifySafeText(bodyFull)}</div>
                <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
                  <a class="btn coral small" style="text-decoration:none;" href="${gmUrl}" target="_blank" rel="noopener noreferrer">[OPEN IN GMAIL]</a>
                  ${otpBtn}${antiDel}
                </div>
              </div>
            </div>
          ` : "";
          return `
            <div class="noti-tree-row">
              <div class="noti-tree-gutter">
                ${trunkDiv}
                ${curveSvg}
              </div>
              <div class="gmail-subj-card">
                <button class="gmail-subj-row" onclick="toggleGmailSubjectRow('${encEmailId}','${encodeURIComponent(compName)}','${encodeURIComponent(emailSender)}','${encodeURIComponent(emailAddr)}','${encodeURIComponent(subjLine)}', ${!it.imapSynced})">
                  <div style="display:flex; align-items:center; gap:8px; min-width:0; flex:1;">
                    ${dotHtml}
                    <span style="font-size:12.5px; font-weight:${isRead ? 'bold' : '900'}; color:${isRead ? '#C9D1DC' : '#FFFFFF'}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escHtml(subjLine)}</span>
                  </div>
                  <div style="display:flex; align-items:center; gap:7px; flex-shrink:0;">
                    <span style="font-size:11px; color:var(--muted);">${escHtml(shortTime)}</span>
                    ${statusTag}
                    <span style="color:var(--muted); font-size:12px;">${isExpanded ? '▾' : '▸'}</span>
                  </div>
                </button>
                ${drawerHtml}
              </div>
            </div>
          `;
        }
        const textBody = isGroup
          ? `<strong style="color:#F59E0B;">${escHtml(it.sender || "Member")}:</strong> ${escHtml(it.summary || it.body || "")}`
          : escHtml(it.summary || it.body || "");
        const cardInner = `
          <div class="noti-msg-split">
            <div class="noti-msg-text">${textBody}</div>
            <div class="noti-msg-time">${escHtml(it.dateTime || it.time || "--:--")}</div>
          </div>
          ${(otpBtn || antiDel) ? `<div style="display:flex; align-items:center; gap:8px; margin-top:2px;">${otpBtn}${antiDel}</div>` : ""}
        `;
        return `
          <div class="noti-tree-row">
            <div class="noti-tree-gutter">
              ${trunkDiv}
              ${curveSvg}
            </div>
            <div class="noti-msg-box">
              ${cardInner}
            </div>
          </div>
        `;
      }).join("");
      return `
        <div class="noti-day-comp">
          <div class="noti-day-head">
            <div class="noti-day-title"><span class="noti-day-dot"></span><span>${escHtml(dayGrp.dayLabel)}</span></div>
            <span class="noti-day-pill">${escHtml(countLbl)}</span>
          </div>
          <div class="noti-day-msgs">${rowsHtml}</div>
        </div>
      `;
    }).join("");

    document.getElementById("notiModalBody").innerHTML = html || `<div class="kpi-sub">No notifications inside this thread.</div>`;
    const modalEl = document.getElementById("notiModal");
    modalEl.style.display = "flex";
    const modalBox = modalEl.querySelector(".modal-box");
    if (modalBox) {
      requestAnimationFrame(() => { modalBox.scrollTop = modalBox.scrollHeight; });
    }
  }

  function closeNotiModal() {
    const el = document.getElementById("notiModal");
    if (el) el.style.display = "none";
  }

  function renderNotiCompartments() {
    ["whatsapp", "gmail", "messages"].forEach(appId => {
      const b = notisData[appId] || {};
      const cnt = Object.values(b).reduce((acc, g) => acc + ((g && g.items) ? g.items.length : 0), 0);
      const badgeEl = document.getElementById("nbadge-" + appId);
      if (badgeEl) badgeEl.textContent = String(cnt);
    });

    const box = document.getElementById("notiCompartments");
    const bucket = notisData[activeNotiApp] || {};
    const groups = Object.values(bucket).sort((a, b) => {
      const tA = (a && a.items && a.items[0] && Number(a.items[0].timestamp)) || 0;
      const tB = (b && b.items && b.items[0] && Number(b.items[0].timestamp)) || 0;
      return tB - tA;
    });
    if (!groups.length) {
      box.innerHTML = `<div class="kpi-sub">No ${activeNotiApp.toUpperCase()} notifications stored yet.</div>`;
      return;
    }
    box.innerHTML = groups.map(g => {
      const items = Array.isArray(g.items) ? g.items : [];
      const latest = items[0] || {};
      const isGroup = Boolean(g.isGroup);
      const groupTag = isGroup ? `<span class="noti-group-badge">GROUP</span>` : "";
      const isGmail = activeNotiApp === "gmail";
      const rawPreview = latest.summary || latest.body || "";
      const snippet = isGroup && latest.sender
        ? `${latest.sender}: ${rawPreview}`
        : rawPreview;
      const encTitle = encodeURIComponent(g.compartmentTitle || "");
      const avHtml = renderAvatarHtml(activeNotiApp, g.compartmentTitle || "Contact", g);
      let countBadgeHtml = `<span class="noti-count-pill">${items.length}</span>`;
      if (isGmail) {
        const unreadCnt = items.filter(it => !it.isRead).length;
        const readCnt = items.length - unreadCnt;
        countBadgeHtml = `
          <div class="gmail-count-pair">
            <span class="gmail-pill-unread ${unreadCnt === 0 ? 'zero' : ''}">${unreadCnt} UNREAD</span>
            <span class="gmail-pill-read">${readCnt} READ</span>
          </div>
        `;
      }
      return `
        <div class="noti-group" onclick="openNotiModal('${encTitle}')">
          <div class="noti-group-inner">
            ${avHtml}
            <div class="noti-group-col">
              <div class="noti-group-head">
                <div style="display:flex; align-items:center; flex-wrap:wrap; min-width:0;">
                  <span class="noti-sender">${escHtml(g.compartmentTitle || "Contact")}</span>
                  ${groupTag}
                </div>
                ${countBadgeHtml}
              </div>
              ${g.senderEmail ? `<div style="font-size:10px; color:var(--muted); margin-bottom:2px;">${escHtml(g.senderEmail)}</div>` : ""}
              ${isGmail ? "" : `<div class="noti-summary" style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escHtml(snippet)}</div>`}
              <div style="font-size:10px; color:var(--amber); margin-top:3px; font-weight:bold;">${escHtml(latest.dateTime || latest.time || "NOW")}</div>
            </div>
          </div>
        </div>
      `;
    }).join("");
  }

  function renderOtps() {
    const now = Date.now() / 1000;
    activeOtps = activeOtps.filter(o => o.expiresAt > now);
    document.getElementById("otpCount").textContent = activeOtps.length + " ACTIVE";
    const list = document.getElementById("otpList");
    if (!activeOtps.length) {
      list.innerHTML = `<span class="kpi-sub">No active OTPs from WhatsApp, Gmail, or Messages.</span>`;
      return;
    }
    list.innerHTML = activeOtps.map(o => {
      const rem = Math.max(0, Math.floor(o.expiresAt - now));
      const mm = String(Math.floor(rem / 60)).padStart(2, "0");
      const ss = String(rem % 60).padStart(2, "0");
      return `
        <div class="otp-chip">
          <div>
            <div style="font-size:9px; color:var(--muted);">${o.app.toUpperCase()} • ${o.sender}</div>
            <div class="otp-code">${o.code}</div>
          </div>
          <span class="otp-timer">${mm}:${ss}</span>
          <button class="btn small" onclick="copyOtpCode('${o.code}', this)">[COPY OTP]</button>
        </div>
      `;
    }).join("");
  }
  setInterval(renderOtps, 1000);

  function connect() {
    ws = new WebSocket("ws://" + window.location.hostname + ":8765");
    ws.onopen = () => {
      const el = document.getElementById("wsStatus");
      el.textContent = "BRIDGE: ONLINE (8765)";
      el.className = "pill ok";
      ws.send(JSON.stringify({ action: "GET_USERS" }));
      ws.send(JSON.stringify({ action: "GET_COMMS_STATE" }));
    };
    ws.onclose = () => {
      const el = document.getElementById("wsStatus");
      el.textContent = "BRIDGE: RECONNECTING...";
      el.className = "pill warn";
      setTimeout(connect, 1500);
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === "CURSOR_PREVIEW") {
        const dot = document.getElementById("cursorDot");
        dot.style.left = (msg.nx * 100).toFixed(1) + "%";
        dot.style.top = (msg.ny * 100).toFixed(1) + "%";
        document.getElementById("coordText").textContent = `X: ${(msg.nx*100).toFixed(0)}% | Y: ${(msg.ny*100).toFixed(0)}% (${msg.px},${msg.py})`;
      }
      if (msg.type === "SENSITIVITY_UPDATE") {
        document.getElementById("sensSlider").value = msg.value;
        document.getElementById("sensLabel").textContent = Number(msg.value).toFixed(2) + "x";
      }
      if (msg.type === "OCR_TEXT") {
        document.getElementById("ocrVault").textContent = `[${msg.ts}] ${msg.source || "TELEPORT"}:\n` + msg.text;
      }
      if (msg.type === "GAZE_ALERT") {
        const feed = document.getElementById("gazeFeed");
        const item = document.createElement("div");
        item.className = "gaze-item";
        item.innerHTML = `<strong>[${msg.ts}] ${msg.title}</strong><br/>${msg.body}`;
        feed.prepend(item);
        showNotiPopup("SOUND RADAR", msg.title, msg.body);
      }
      if (msg.type === "STATE_CLEARED") {
        applyClearedUiState();
      }
      if (msg.type === "WHISPER_STATUS") {
        const banner = document.getElementById("whisperLiveBanner");
        const preview = document.getElementById("whisperLivePreview");
        if (banner) {
          banner.style.display = msg.active ? "flex" : "none";
        }
        if (preview) {
          preview.textContent = msg.active && msg.liveText ? String(msg.liveText) : "";
        }
      }
      if (msg.type === "COMMS_STATE" || msg.type === "STATE_UPDATED") {
        callsData = msg.calls || {};
        notisData = msg.notis || { whatsapp: {}, gmail: {}, messages: {} };
        if (msg.avatars) avatarsData = msg.avatars;
        activeOtps = msg.otps || [];
        renderCallsGrid();
        renderNotiCompartments();
        renderOtps();
        if (activeModalNotiKey && document.getElementById("notiModal")?.style.display === "flex") {
          openNotiModal(encodeURIComponent(activeModalNotiKey));
        }
        if (msg.popup) showNotiPopup(msg.popup.app, msg.popup.sender, msg.popup.summary);
      }
      if (msg.type === "TEST_REPORT") {
        document.getElementById("testScore").textContent = `${msg.passed} / ${msg.total} PASS`;
        document.getElementById("testBadge").textContent = msg.passed === msg.total ? "ALL GREEN" : "CHECK";
        document.getElementById("testDetail").textContent = msg.summary;
      }
      if (msg.type === "USERS_LIST") renderUsers(msg.users || []);
      if (msg.type === "TUNNEL_UPDATE") {
        const tsEl = document.getElementById("tailscalePrimaryBadge");
        if (tsEl) {
          tsEl.textContent = "SERVE: " + (msg.tailscale_wss || "wss://ammar.tail8d2fbb.ts.net/ws");
          tsEl.className = "pill ok";
        }
        const badge = document.getElementById("tunnelStatusBadge");
        if (badge && msg.wssUrl) {
          badge.textContent = "HTTPS/WSS: " + msg.wssUrl + (msg.ntfyPublished ? " (NTFY LIVE)" : "");
          badge.className = "pill ok";
        }
      }
      if (msg.type === "LOG") {
        totalEvents++;
        document.getElementById("packetCount").textContent = totalEvents + " EVENTS";
        const box = document.getElementById("logBox");
        const row = document.createElement("div");
        row.className = "log-row" + (msg.alert ? " alert" : "");
        row.innerHTML = `<div><strong>[${msg.ts}] ${msg.action}</strong> — <span style="color:#8E95A2">${msg.detail}</span></div><span class="badge-pass">${msg.status}</span>`;
        box.prepend(row);
        if (box.children.length > 50) box.removeChild(box.lastChild);
      }
    };
  }

  function renderUsers(users) {
    const dir = document.getElementById("userDirectory");
    if (!users.length) {
      dir.innerHTML = `<div class="kpi-sub">No operators enrolled yet.</div>`;
      return;
    }
    dir.innerHTML = users.map(u => {
      const p = u.permissions || { airMouse: true, teleport: true, deskMute: true };
      const avatarHtml = u.avatarUrl ? `<img src="${u.avatarUrl}?t=${Date.now()}"/>` : `<span>${u.avatarIcon || "OP"}</span>`;
      const thumb = (url, label) => url ? `<div class="thumb-slot"><img src="${url}?t=${Date.now()}"/>${label}</div>` : `<div class="thumb-slot"><div style="height:50px;display:flex;align-items:center;justify-content:center;">N/A</div>${label}</div>`;
      return `
        <div class="user-card">
          <div class="user-top">
            <div class="avatar-box">${avatarHtml}</div>
            <div style="flex:1;">
              <div style="font-size:15px;font-weight:bold;">${u.name}</div>
              <div class="kpi-sub">ID: ${u.id}</div>
            </div>
            <select onchange="updateRole('${u.id}', this.value)">
              <option value="SUPER_ADMIN" ${u.role==="SUPER_ADMIN"?"selected":""}>SUPER_ADMIN</option>
              <option value="OPERATOR" ${u.role==="OPERATOR"?"selected":""}>OPERATOR</option>
              <option value="RESTRICTED" ${u.role==="RESTRICTED"?"selected":""}>RESTRICTED</option>
            </select>
          </div>
          <div class="bio-thumbs">
            ${thumb(u.faceGlassesUrl, "FACE+GLASSES")}
            ${thumb(u.faceBareUrl, "FACE BARE")}
            ${thumb(u.leftIndexUrl, "LEFT INDEX")}
            ${thumb(u.rightIndexUrl, "RIGHT INDEX")}
          </div>
          <div class="perm-row">
            <span class="perm-chip ${p.airMouse?'on':''}" onclick="togglePerm('${u.id}','airMouse')">AIR MOUSE: ${p.airMouse?'ON':'OFF'}</span>
            <span class="perm-chip ${p.teleport?'on':''}" onclick="togglePerm('${u.id}','teleport')">TELEPORT: ${p.teleport?'ON':'OFF'}</span>
            <span class="perm-chip ${p.deskMute?'on':''}" onclick="togglePerm('${u.id}','deskMute')">DESK MUTE: ${p.deskMute?'ON':'OFF'}</span>
            <button class="btn coral" style="margin-left:auto;" onclick="deleteUser('${u.id}')">REVOKE</button>
          </div>
        </div>
      `;
    }).join("");
  }

  function updateRole(userId, role) { ws.send(JSON.stringify({ action: "UPDATE_AUTHORITY", userId, role })); }
  function togglePerm(userId, key) { ws.send(JSON.stringify({ action: "TOGGLE_PERM", userId, key })); }
  function deleteUser(userId) { ws.send(JSON.stringify({ action: "DELETE_USER", userId })); }
  function updateSensitivity(val) {
    document.getElementById("sensLabel").textContent = Number(val).toFixed(2) + "x";
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ action: "SET_SENSITIVITY", value: parseFloat(val) }));
  }
  function runTests() { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ action: "RUN_SELF_TEST" })); }
  function copyVault() { navigator.clipboard.writeText(document.getElementById("ocrVault").textContent); }
  function clearVault() { document.getElementById("ocrVault").textContent = ""; }
  async function publishTunnel() {
    const inp = document.getElementById("tunnelUrlInput");
    const badge = document.getElementById("tunnelStatusBadge");
    const url = (inp && inp.value || "").trim();
    if (!url) return;
    if (badge) { badge.textContent = "PUBLISHING..."; badge.className = "pill warn"; }
    try {
      const res = await fetch("/api/set-tunnel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      const data = await res.json();
      if (data && data.ok) {
        if (inp) inp.value = data.wssUrl;
        if (badge) {
          badge.textContent = "WSS: " + data.wssUrl + (data.ntfyPublished ? " (NTFY LIVE)" : " (LOCAL ONLY)");
          badge.className = "pill ok";
        }
      } else if (badge) {
        badge.textContent = "PUBLISH FAILED";
        badge.className = "pill warn";
      }
    } catch (_e) {
      if (badge) { badge.textContent = "PUBLISH ERROR"; badge.className = "pill warn"; }
    }
  }
  fetch("/api/tunnel").then(r => r.json()).then(d => {
    const tsEl = document.getElementById("tailscalePrimaryBadge");
    if (tsEl && d) {
      tsEl.textContent = "SERVE: " + (d.tailscale_wss || "wss://ammar.tail8d2fbb.ts.net/ws");
      tsEl.className = "pill ok";
    }
    if (d && (d.tailscale_wss || d.wssUrl)) {
      const inp = document.getElementById("tunnelUrlInput");
      const badge = document.getElementById("tunnelStatusBadge");
      const activeAddr = d.tailscale_wss || d.wssUrl;
      if (inp && !inp.value) inp.value = activeAddr;
      if (badge) { badge.textContent = "READY: " + activeAddr; badge.className = "pill ok"; }
    }
  }).catch(() => {});
  function handleDrop(e) {
    e.preventDefault();
    const txt = e.dataTransfer.getData("text");
    if (txt) document.getElementById("ocrVault").textContent = "[PC DRAG-DROP]:\n" + txt;
  }
  connect();
</script>
</body>
</html>
"""

class DashboardHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        clean_path = self.path.split("?", 1)[0]
        if clean_path == "/sad-discover":
            payload = json.dumps({"service": "SAD_PC_BRIDGE", "ws_port": 8765}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(payload)
            return

        if clean_path == "/api/self-test":
            payload = json.dumps(build_self_test_report()).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(payload)
            return

        if clean_path == "/api/tunnel":
            ts_ip = get_tailscale_ip()
            payload = json.dumps({
                "ok": True,
                "tailscale_wss": PERMANENT_TAILSCALE_WSS,
                "tailscale_https": PERMANENT_TAILSCALE_HTTPS,
                "tailscale_ip": ts_ip,
                "tailscale_ws": PERMANENT_TAILSCALE_WSS,
                "lan_ip": get_local_lan_ip(),
                "wssUrl": ACTIVE_TUNNEL_URL or PERMANENT_TAILSCALE_WSS,
                "ntfyTopic": NTFY_TOPIC_URL,
            }).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(payload)
            return

        if clean_path == "/api/comms":
            payload = json.dumps({
                "calls": load_calls(),
                "notis": load_notis(),
                "otps": get_clean_otps(),
                "history": load_event_history(),
            }).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(payload)
            return

        if clean_path.startswith("/biometrics/"):
            rel = clean_path[len("/biometrics/"):].replace("/", os.sep)
            target = os.path.normpath(os.path.join(BIO_DIR, rel))
            if target.startswith(BIO_DIR) and os.path.isfile(target):
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.end_headers()
                with open(target, "rb") as f:
                    self.wfile.write(f.read())
                return
            self.send_response(404)
            self.end_headers()
            return

        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(DASHBOARD_HTML.encode("utf-8"))

    def do_POST(self):
        clean_path = self.path.split("?", 1)[0]
        if clean_path == "/api/set-tunnel":
            length = int(self.headers.get("Content-Length", 0) or 0)
            raw_body = self.rfile.read(length).decode("utf-8", errors="ignore") if length > 0 else ""
            raw_url = ""
            try:
                body_json = json.loads(raw_body) if raw_body.strip().startswith("{") else {}
                raw_url = body_json.get("url") or body_json.get("tunnelUrl") or raw_body
            except Exception:
                raw_url = raw_body
            res = publish_tunnel_url(raw_url, source="http_post")
            payload = json.dumps(res).encode("utf-8")
            self.send_response(200 if res.get("ok") else 400)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(payload)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):
        pass

class _ReusableHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True

def start_http_server():
    server = _ReusableHTTPServer(("0.0.0.0", 8080), DashboardHandler)
    server.serve_forever()

def release_stale_ports(ports=(8765, 8080)):
    if os.name != "nt":
        return
    port_set = {str(p) for p in ports}
    pids = set()
    try:
        out = subprocess.check_output(
            ["netstat", "-ano", "-p", "tcp"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=4,
        )
        for line in out.splitlines():
            parts = line.split()
            if len(parts) >= 5 and parts[3].upper() == "LISTENING":
                local_addr = parts[1]
                port_str = local_addr.rsplit(":", 1)[-1]
                if port_str in port_set:
                    try:
                        pid = int(parts[4])
                        if pid > 4 and pid != os.getpid():
                            pids.add(pid)
                    except ValueError:
                        pass
    except Exception:
        pass
    if pids:
        for pid in pids:
            try:
                subprocess.run(
                    ["taskkill", "/F", "/PID", str(pid)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=4,
                )
            except Exception:
                pass
        time.sleep(0.25)

async def start_aiohttp_site():
    cors_headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
    }

    @aiohttp_web.middleware
    async def cors_middleware(request, handler):
        if request.method == "OPTIONS":
            return aiohttp_web.Response(status=204, headers=cors_headers)
        resp = await handler(request)
        if not isinstance(resp, aiohttp_web.WebSocketResponse):
            for k, v in cors_headers.items():
                resp.headers.setdefault(k, v)
        return resp

    app = aiohttp_web.Application(middlewares=[cors_middleware])

    async def handle_discover(_request):
        return aiohttp_web.json_response(
            {"service": "SAD_PC_BRIDGE", "ws_port": 8765},
            headers={"Access-Control-Allow-Origin": "*"},
        )

    async def handle_self_test(_request):
        return aiohttp_web.json_response(
            build_self_test_report(),
            headers={"Access-Control-Allow-Origin": "*"},
        )

    async def handle_comms(_request):
        return aiohttp_web.json_response({
            "calls": load_calls(),
            "notis": load_notis(),
            "avatars": load_avatar_cache(),
            "otps": get_clean_otps(),
            "history": load_event_history(),
            "callerDirectory": load_caller_directory(),
        })

    async def handle_gmail_fetch(request):
        try:
            data = await request.json()
        except Exception:
            data = {}
        res = await fetch_and_store_full_email(
            compartment_title=data.get("compartmentTitle", ""),
            sender_name=data.get("sender", ""),
            sender_email=data.get("senderEmail", ""),
            subject=data.get("subject", ""),
            item_id=data.get("itemId", ""),
        )
        return aiohttp_web.json_response(res)

    async def handle_caller_name(request):
        try:
            data = await request.json()
        except Exception:
            try:
                raw_txt = await request.text()
                data = json.loads(raw_txt) if raw_txt.strip() else {}
            except Exception:
                data = {}
        clean_name = str(data.get("name") or "").strip()
        raw_num = str(data.get("number") or "").strip()
        call_key = str(data.get("callKey") or "").strip()
        norm10 = normalize_phone_10(raw_num) or normalize_phone_10(call_key)
        if not clean_name:
            return aiohttp_web.json_response({"ok": False, "error": "Missing name"}, status=400)

        target_num = raw_num or call_key or norm10
        if norm10:
            learn_caller_name(target_num, clean_name, source="MANUAL_SAVE", manual=True)

        calls = load_calls()
        updated_keys = []
        for k, entry in list(calls.items()):
            entry_norm = normalize_phone_10(entry.get("number") or entry.get("registeredName") or k)
            if (call_key and k == call_key) or (norm10 and entry_norm == norm10):
                entry["savedName"] = clean_name
                entry["isUnsaved"] = False
                if norm10 and not entry.get("number"):
                    entry["number"] = target_num
                updated_keys.append(k)
        if updated_keys:
            save_calls(calls)

        events = load_event_history()
        ev_changed = False
        for ev in events:
            ev_norm = normalize_phone_10(ev.get("number") or ev.get("senderEmail") or ev.get("sender"))
            if (call_key and ev.get("savedName") == call_key) or (norm10 and ev_norm == norm10):
                ev["sender"] = clean_name
                ev["savedName"] = clean_name
                ev["isUnsaved"] = False
                ev_changed = True
        if ev_changed:
            save_event_history(events)

        await push_comms_state()
        await emit_log("CALLER_SAVED", f"Saved caller '{clean_name}' for {target_num or call_key}", "PASS")
        return aiohttp_web.json_response({
            "ok": True,
            "number": norm10 or target_num,
            "name": clean_name,
            "updatedKeys": updated_keys,
            "callerDirectory": load_caller_directory(),
        })

    async def handle_history(_request):
        return aiohttp_web.json_response({
            "ok": True,
            "events": load_event_history(),
        })

    async def handle_get_tunnel(_request):
        ts_ip = get_tailscale_ip()
        return aiohttp_web.json_response(
            {
                "ok": True,
                "tailscale_wss": PERMANENT_TAILSCALE_WSS,
                "tailscale_https": PERMANENT_TAILSCALE_HTTPS,
                "tailscale_ip": ts_ip,
                "tailscale_ws": PERMANENT_TAILSCALE_WSS,
                "lan_ip": get_local_lan_ip(),
                "wssUrl": ACTIVE_TUNNEL_URL or PERMANENT_TAILSCALE_WSS,
                "ntfyTopic": NTFY_TOPIC_URL,
            },
            headers={"Access-Control-Allow-Origin": "*"},
        )

    async def handle_set_tunnel(request):
        raw_url = ""
        try:
            body_text = await request.text()
            if body_text.strip().startswith("{"):
                parsed = json.loads(body_text)
                raw_url = parsed.get("url") or parsed.get("tunnelUrl") or ""
            else:
                raw_url = body_text.strip()
        except Exception:
            raw_url = ""
        res = await asyncio.to_thread(publish_tunnel_url, raw_url, "http_post")
        return aiohttp_web.json_response(
            res,
            status=200 if res.get("ok") else 400,
            headers={"Access-Control-Allow-Origin": "*"},
        )

    async def handle_biometrics(request):
        rel = request.match_info.get("tail", "").replace("/", os.sep)
        target = os.path.normpath(os.path.join(BIO_DIR, rel))
        if target.startswith(BIO_DIR) and os.path.isfile(target):
            with open(target, "rb") as f:
                return aiohttp_web.Response(body=f.read(), content_type="image/png")
        return aiohttp_web.Response(status=404)

    async def handle_dashboard(_request):
        return aiohttp_web.Response(text=DASHBOARD_HTML, content_type="text/html", charset="utf-8")

    async def handle_aiohttp_ws(request):
        ws = aiohttp_web.WebSocketResponse(heartbeat=None)
        await ws.prepare(request)
        CONNECTED_CLIENTS.add(ws)
        peer_ip = request.remote or "tunnel"

        async def send_reply(obj):
            await ws.send_str(json.dumps(obj))

        try:
            await emit_log("BRIDGE_LINK", f"WSS /ws connected ({peer_ip})", "PASS")
            await send_reply({"type": "USERS_LIST", "users": load_users()})
            await send_reply({"type": "SENSITIVITY_UPDATE", "value": cursor_sensitivity})
            await push_comms_state()

            async for msg in ws:
                if msg.type == aiohttp_web.WSMsgType.TEXT:
                    try:
                        data = json.loads(msg.data)
                        if isinstance(data, dict):
                            await process_command(data, send_reply)
                    except Exception as msg_err:
                        try:
                            await send_reply({"type": "ACK", "status": "ERROR", "detail": str(msg_err)})
                        except Exception:
                            pass
                elif msg.type == aiohttp_web.WSMsgType.ERROR:
                    break
        finally:
            CONNECTED_CLIENTS.discard(ws)
        return ws

    async def handle_http_cmd(request):
        replies = []

        async def collect_reply(obj):
            replies.append(obj)

        try:
            data = await request.json()
        except Exception:
            try:
                raw_txt = await request.text()
                data = json.loads(raw_txt) if raw_txt.strip() else {}
            except Exception:
                data = {}

        if isinstance(data, dict) and data:
            await process_command(data, collect_reply)
        return aiohttp_web.json_response(
            {
                "ok": True,
                "ts": int(time.time() * 1000),
                "replies": replies,
                "seq": OUTBOX_SEQ,
            },
            headers=cors_headers,
        )

    async def handle_http_state(request):
        try:
            since = int(request.rel_url.query.get("since", "0"))
        except Exception:
            since = 0
        pending = [item for item in PHONE_OUTBOX if item["seq"] > since]
        return aiohttp_web.json_response(
            {
                "ok": True,
                "status": "ONLINE",
                "ts": int(time.time() * 1000),
                "seq": OUTBOX_SEQ,
                "lan_ip": get_local_lan_ip(),
                "tailscale_ip": get_tailscale_ip(),
                "cursorSensitivity": cursor_sensitivity,
                "tunnelUrl": ACTIVE_TUNNEL_URL,
                "tunnel_url": ACTIVE_HTTPS_TUNNEL,
                "clients": len(CONNECTED_CLIENTS),
                "events": pending,
            },
            headers=cors_headers,
        )

    async def handle_clear(_request):
        await perform_clear_all()
        return aiohttp_web.json_response({"ok": True, "cleared": True})

    async def handle_whisper_recap(request):
        try:
            data = await request.json()
        except Exception:
            try:
                raw_txt = await request.text()
                data = json.loads(raw_txt) if raw_txt.strip() else {}
            except Exception:
                data = {}
        cid = str(data.get("callId") or "").strip()
        act = str(data.get("action") or "start").strip().lower()
        if not cid:
            return aiohttp_web.json_response({"ok": False, "error": "Missing callId"}, status=400)

        if act == "start":
            if os.environ.get("SAD_DISABLE_DESK_MIC") == "1" or not SOUNDDEVICE_AVAILABLE or sd is None or np is None:
                with ACTIVE_RECAP_LOCK:
                    ACTIVE_RECAP_SESSIONS[cid] = {
                        "started_at": time.time(),
                        "chunks": [],
                        "stream": None,
                        "mock": True,
                    }
                return aiohttp_web.json_response({"ok": True, "recording": True, "callId": cid, "mode": "RAM"})

            chunks = []
            lock = threading.Lock()
            def recap_cb(indata, _frames, _time_info, _status):
                try:
                    with lock:
                        chunks.append(indata[:, 0].copy())
                except Exception:
                    pass
            try:
                stream = sd.InputStream(
                    samplerate=WHISPER_SAMPLE_RATE,
                    channels=1,
                    dtype="float32",
                    blocksize=1600,
                    callback=recap_cb,
                )
                stream.start()
                with ACTIVE_RECAP_LOCK:
                    prev = ACTIVE_RECAP_SESSIONS.pop(cid, None)
                    if prev and prev.get("stream") is not None:
                        try:
                            prev["stream"].stop()
                            prev["stream"].close()
                        except Exception:
                            pass
                    ACTIVE_RECAP_SESSIONS[cid] = {
                        "started_at": time.time(),
                        "chunks": chunks,
                        "lock": lock,
                        "stream": stream,
                    }
                return aiohttp_web.json_response({"ok": True, "recording": True, "callId": cid})
            except Exception as err:
                return aiohttp_web.json_response({"ok": False, "error": str(err)}, status=500)

        # STOP -> transcribe RAM audio via WhisperCallTranscriber (or recapText if supplied) and attach to callId
        with ACTIVE_RECAP_LOCK:
            sess = ACTIVE_RECAP_SESSIONS.pop(cid, None)
        stream = (sess or {}).get("stream")
        if stream is not None:
            try:
                stream.stop()
                stream.close()
            except Exception:
                pass
        transcript = re.sub(r"\s+", " ", str(data.get("recapText") or "")).strip()
        if not transcript and sess and np is not None:
            lock = sess.get("lock")
            raw_chunks = []
            if lock:
                with lock:
                    raw_chunks = list(sess.get("chunks") or [])
            else:
                raw_chunks = list(sess.get("chunks") or [])
            if raw_chunks:
                try:
                    audio_arr = np.concatenate(raw_chunks, axis=0).astype(np.float32).reshape(-1)
                    transcript = await asyncio.to_thread(WHISPER_TRANSCRIBER.transcribe_float32, audio_arr, WHISPER_SAMPLE_RATE, False)
                except Exception:
                    transcript = ""

        if not transcript:
            return aiohttp_web.json_response({"ok": True, "callId": cid, "transcript": "", "updated": False})

        new_turn = {
            "id": f"recap_{int(time.time() * 1000)}",
            "sender": "ME",
            "speaker": "YOU",
            "source": "WHISPER_RECAP",
            "text": transcript,
            "timestamp": int(time.time() * 1000),
            "time": datetime.now().strftime("%I:%M %p"),
        }
        calls = load_calls()
        updated_summary = None
        updated_turns = None
        for entry in calls.values():
            if not isinstance(entry, dict):
                continue
            for item in (entry.get("logs") or []):
                if item.get("callId") == cid or item.get("id") == cid:
                    merged = merge_and_dedupe_turns(item.get("callChat") or item.get("turns") or [], [new_turn])
                    updated_turns = merged
                    updated_summary = summarize_call_session(merged, entry.get("savedName") or entry.get("number") or "Caller", item.get("duration") or "00m 00s")
                    item["turns"] = merged
                    item["callChat"] = merged
                    item["callSummary"] = updated_summary
                    break
        if updated_turns is not None:
            save_calls(calls)

        events = load_event_history()
        ev_changed = False
        for ev in events:
            if ev.get("callId") == cid or ev.get("id") == cid:
                merged = updated_turns or merge_and_dedupe_turns(ev.get("callChat") or [], [new_turn])
                ev["callChat"] = merged
                if updated_summary is None:
                    updated_summary = summarize_call_session(merged, ev.get("savedName") or ev.get("sender") or "Caller", ev.get("duration") or "00m 00s")
                ev["callSummary"] = updated_summary
                ev["body"] = updated_summary.get("tldr", transcript)
                ev_changed = True
        if ev_changed:
            save_event_history(events)

        await push_comms_state()
        await broadcast({
            "type": "STATE_UPDATED",
            "calls": load_calls(),
            "notis": load_notis(),
            "avatars": load_avatar_cache(),
            "otps": get_clean_otps(),
            "history": load_event_history(),
        })
        await emit_log("WHISPER_RECAP", f"Saved spoken recap to {cid}: {transcript[:45]}", "PASS")
        return aiohttp_web.json_response({
            "ok": True,
            "callId": cid,
            "transcript": transcript,
            "turns": updated_turns or [new_turn],
            "callSummary": updated_summary,
            "updated": True,
        })

    async def handle_delete_call_contact(request):
        try:
            data = await request.json()
        except Exception:
            try:
                raw_txt = await request.text()
                data = json.loads(raw_txt) if raw_txt.strip() else {}
            except Exception:
                data = {}
        contact_key = str(data.get("contactKey") or data.get("key") or "").strip()
        if not contact_key:
            return aiohttp_web.json_response({"ok": False, "error": "Missing contactKey"}, status=400)
        res = await perform_delete_call_contact(contact_key)
        return aiohttp_web.json_response(res)

    async def handle_mark_email_read(request):
        try:
            data = await request.json()
        except Exception:
            try:
                raw_txt = await request.text()
                data = json.loads(raw_txt) if raw_txt.strip() else {}
            except Exception:
                data = {}
        email_id = str(data.get("emailId") or data.get("id") or "").strip()
        if not email_id:
            return aiohttp_web.json_response({"ok": False, "error": "Missing emailId"}, status=400)
        res = await mark_email_read_on_server(email_id)
        return aiohttp_web.json_response(res)

    app.router.add_get("/ws", handle_aiohttp_ws)
    app.router.add_post("/api/cmd", handle_http_cmd)
    app.router.add_get("/api/state", handle_http_state)
    app.router.add_post("/api/clear", handle_clear)
    app.router.add_post("/api/delete-call-contact", handle_delete_call_contact)
    app.router.add_post("/api/mark-email-read", handle_mark_email_read)
    app.router.add_post("/api/whisper-recap", handle_whisper_recap)
    app.router.add_get("/sad-discover", handle_discover)
    app.router.add_get("/api/self-test", handle_self_test)
    app.router.add_get("/api/comms", handle_comms)
    app.router.add_post("/api/gmail-fetch", handle_gmail_fetch)
    app.router.add_post("/api/caller-name", handle_caller_name)
    app.router.add_get("/api/history", handle_history)
    app.router.add_get("/api/tunnel", handle_get_tunnel)
    app.router.add_post("/api/set-tunnel", handle_set_tunnel)
    app.router.add_get("/biometrics/{tail:.*}", handle_biometrics)
    app.router.add_get("/{tail:.*}", handle_dashboard)

    runner = aiohttp_web.AppRunner(app)
    await runner.setup()
    site = aiohttp_web.TCPSite(runner, "0.0.0.0", 8080, reuse_address=True)
    await site.start()
    return runner

async def broadcast(payload: dict):
    enqueue_phone_event(payload)
    if not CONNECTED_CLIENTS:
        return
    msg = json.dumps(payload)
    stale = []
    for client in list(CONNECTED_CLIENTS):
        try:
            await _ws_send(client, msg)
        except Exception:
            stale.append(client)
    for s in stale:
        CONNECTED_CLIENTS.discard(s)

async def emit_log(action: str, detail: str, status: str = "PASS", alert: bool = False):
    ts = datetime.now().strftime("%H:%M:%S")
    await broadcast({"type": "LOG", "ts": ts, "action": action, "detail": detail, "status": status, "alert": alert})

async def push_comms_state(popup=None):
    await broadcast({
        "type": "COMMS_STATE",
        "calls": load_calls(),
        "notis": load_notis(),
        "avatars": load_avatar_cache(),
        "otps": get_clean_otps(),
        "history": load_event_history(),
        "popup": popup
    })

def apply_fetched_email_to_store(res: dict, compartment_title: str = "", item_id: str = "") -> dict:
    if not res or not res.get("ok"):
        return res
    notis = load_notis()
    gmail_bucket = notis.setdefault("gmail", {})
    s_name = res.get("senderName") or compartment_title or "Gmail Sender"
    s_email = res.get("senderEmail") or ""
    target_key = compartment_title if compartment_title in gmail_bucket else s_name
    if target_key not in gmail_bucket and s_email:
        for k, g in gmail_bucket.items():
            if str(g.get("senderEmail") or "").lower() == s_email.lower():
                target_key = k
                break
    group = gmail_bucket.setdefault(
        target_key,
        {
            "compartmentTitle": target_key,
            "isGroup": False,
            "groupName": "",
            "senderEmail": s_email,
            "avatarUri": load_avatar_cache().get(f"gmail|{target_key.lower()}", ""),
            "items": [],
        },
    )
    if s_email:
        group["senderEmail"] = s_email
    items = group.setdefault("items", [])
    matched_idx = None
    if item_id:
        matched_idx = next((i for i, it in enumerate(items) if it.get("id") == item_id), None)
    if matched_idx is None and res.get("subject"):
        subj_low = res["subject"].lower()
        matched_idx = next((i for i, it in enumerate(items) if str(it.get("subject") or "").lower() == subj_low), None)
    if matched_idx is None and items:
        matched_idx = 0

    ts_ms = int(res.get("timestamp") or time.time() * 1000)
    fmt_dt = format_noti_datetime_py(ts_ms / 1000.0)
    if matched_idx is not None:
        it = items[matched_idx]
        it["sender"] = s_name
        it["senderEmail"] = s_email
        it["to"] = res.get("to") or USER_OWN_EMAIL
        it["subject"] = res.get("subject") or it.get("subject") or ""
        it["fullBody"] = res.get("fullBody") or it.get("fullBody") or it.get("summary") or ""
        if not it.get("summary"):
            it["summary"] = res.get("preview") or it["fullBody"]
        it["imapSynced"] = True
        it["isRead"] = bool(it.get("isRead", False))
        eid = it.get("id") or f"mail_{ts_ms}"
    else:
        eid = item_id or f"mail_{ts_ms}"
        items.insert(0, {
            "id": eid,
            "sender": s_name,
            "senderEmail": s_email,
            "to": res.get("to") or USER_OWN_EMAIL,
            "time": datetime.fromtimestamp(ts_ms / 1000.0).strftime("%I:%M %p"),
            "dateTime": fmt_dt,
            "timestamp": ts_ms,
            "sourceTimestamp": ts_ms,
            "subject": res.get("subject") or "",
            "summary": res.get("preview") or res.get("fullBody") or "",
            "fullBody": res.get("fullBody") or "",
            "imapSynced": True,
            "isRead": False,
            "otp": extract_otp(f"{res.get('subject', '')} {res.get('fullBody', '')}", allow_standalone=False) or "",
            "offlineSynced": False,
            "deletedOnPhone": False,
        })
    save_notis(notis)

    append_event_history({
        "id": eid,
        "type": "GMAIL_FULL_EMAIL",
        "app": "gmail",
        "senderName": s_name,
        "sender": s_name,
        "senderEmail": s_email,
        "to": res.get("to") or USER_OWN_EMAIL,
        "compartmentTitle": target_key,
        "subject": res.get("subject") or "",
        "fullBody": res.get("fullBody") or "",
        "body": res.get("fullBody") or "",
        "date": res.get("date") or fmt_dt,
        "dateTime": fmt_dt,
        "timestamp": ts_ms,
        "imapSynced": True,
    })
    return {**res, "compartmentTitle": target_key, "itemId": eid}

async def fetch_and_store_full_email(compartment_title: str = "", sender_name: str = "", sender_email: str = "", subject: str = "", item_id: str = "") -> dict:
    res = await asyncio.to_thread(fetch_full_email_imap, sender_name or compartment_title, sender_email, subject)
    if res.get("ok"):
        enriched = apply_fetched_email_to_store(res, compartment_title=compartment_title, item_id=item_id)
        await push_comms_state()
        await broadcast({"type": "FULL_EMAIL_RESULT", **enriched})
        await emit_log("GMAIL_IMAP", f"Fetched full email: {enriched.get('subject', '')[:42]}", "PASS")
        return enriched
    return res

async def _auto_enrich_gmail_item(compartment_title: str, item_id: str, sender_name: str, sender_email: str, subject: str):
    try:
        await fetch_and_store_full_email(compartment_title, sender_name, sender_email, subject, item_id)
    except Exception:
        pass

async def ingest_call_record(
    saved_name: str,
    registered_name: str,
    duration: str,
    turns: list,
    date_label: str = None,
    call_time: str = None,
    call_summary: dict = None,
    call_state: str = "IDLE",
    call_type: str = "INCOMING",
    call_source: str = "SIM_CALL",
    call_media: str = "VOICE",
    number: str = "",
    is_unsaved: bool = None,
    call_id: str = None,
    offline_synced: bool = False,
    event_id: str = None,
    timestamp_ms: int = None,
    silent: bool = False,
):
    calls = load_calls()
    phone_num = str(number or "").strip() or extract_phone_from_text(registered_name) or extract_phone_from_text(saved_name)
    norm10 = normalize_phone_10(phone_num)

    # Auto-learn registered Caller ID / WhatsApp display name into persistent caller_directory.json
    clean_reg = str(registered_name or "").strip()
    clean_saved = str(saved_name or "").strip()
    if phone_num:
        if not _is_generic_caller_label(clean_saved) and normalize_phone_10(clean_saved) != norm10:
            learn_caller_name(phone_num, clean_saved, source=call_source or "CALL", manual=(is_unsaved is False))
        if not _is_generic_caller_label(clean_reg):
            learn_caller_name(phone_num, clean_reg, source=f"{call_source}_ID", manual=False)

    # Enrich from persistent caller_directory.json if number is known
    known = lookup_caller_directory(phone_num) if phone_num else None
    resolved_saved = clean_saved
    resolved_unsaved = bool(is_unsaved) if is_unsaved is not None else _is_generic_caller_label(resolved_saved)
    if known:
        if known.get("manual"):
            resolved_saved = known["name"]
            resolved_unsaved = False
        elif _is_generic_caller_label(resolved_saved) or normalize_phone_10(resolved_saved) == norm10:
            resolved_saved = known["name"]
        if not clean_reg or _is_generic_caller_label(clean_reg):
            clean_reg = known["name"]

    if not resolved_saved:
        resolved_saved = phone_num or clean_reg or "Private Number"
    src_norm = "WHATSAPP_CALL" if str(call_source or "").upper() == "WHATSAPP_CALL" else "SIM_CALL"
    media_norm = "VIDEO" if str(call_media or "").upper() == "VIDEO" else "VOICE"

    # Merge by normalized 10-digit number OR exact non-generic savedName so SIM & WhatsApp calls group under one contact
    matched_key = None
    if norm10:
        for ek, ev_entry in calls.items():
            if isinstance(ev_entry, dict) and normalize_phone_10(ev_entry.get("number") or ek) == norm10:
                matched_key = ek
                break
    if not matched_key and resolved_saved and not _is_generic_caller_label(resolved_saved):
        low_saved = resolved_saved.lower()
        for ek, ev_entry in calls.items():
            if isinstance(ev_entry, dict):
                cand = str(ev_entry.get("savedName") or ek).strip()
                if not _is_generic_caller_label(cand) and cand.lower() == low_saved:
                    matched_key = ek
                    break

    key = matched_key or ((phone_num or norm10) if (resolved_unsaved and norm10) else resolved_saved) or phone_num or clean_reg or f"Caller_{int(time.time())}"

    ts_sec = (_parse_ts_ms(timestamp_ms) / 1000.0) if timestamp_ms else time.time()
    now = datetime.fromtimestamp(ts_sec)
    d_label = date_label or f"TODAY • {now.strftime('%d %b %Y').upper()}"
    t_label = call_time or now.strftime("%I:%M %p")
    chat_turns = turns if isinstance(turns, list) else []

    entry = calls.setdefault(key, {
        "key": key,
        "savedName": resolved_saved,
        "callerName": resolved_saved,
        "registeredName": clean_reg,
        "number": phone_num,
        "isUnsaved": resolved_unsaved,
        "callSource": src_norm,
        "callMedia": media_norm,
        "lastCallAt": int(ts_sec * 1000),
        "lastCallTime": t_label,
        "logs": []
    })
    if not _is_generic_caller_label(resolved_saved) and (entry.get("isUnsaved") or _is_generic_caller_label(entry.get("savedName", ""))):
        entry["savedName"] = resolved_saved
        entry["callerName"] = resolved_saved
    if clean_reg and not _is_generic_caller_label(clean_reg):
        entry["registeredName"] = clean_reg
    if phone_num and not entry.get("number"):
        entry["number"] = phone_num
    if resolved_unsaved is False:
        entry["isUnsaved"] = False
    elif "isUnsaved" not in entry:
        entry["isUnsaved"] = resolved_unsaved
    entry["callSource"] = src_norm
    entry["callMedia"] = media_norm
    entry["lastCallAt"] = int(ts_sec * 1000)
    entry["lastCallTime"] = t_label

    sess_id = event_id or call_id or f"call_{int(ts_sec * 1000)}"
    ts_ms_val = int(ts_sec * 1000)
    dir_norm = str(call_type or "INCOMING").upper()
    fb_call_key = _call_dedup_fallback_key(phone_num or resolved_saved or key, src_norm, ts_ms_val)
    existing_idx = next(
        (
            i for i, item in enumerate(entry["logs"])
            if (call_id and item.get("callId") == call_id)
            or (sess_id and item.get("id") == sess_id)
            or (
                _call_dedup_fallback_key(phone_num or item.get("number") or entry.get("savedName") or key, item.get("callSource") or src_norm, item.get("timestamp") or 0) == fb_call_key
                and (
                    str(item.get("callState") or "").upper() in ("RINGING", "OFFHOOK", "CALL_STARTED")
                    or str(call_state or "").upper() in ("IDLE", "ENDED", "CALL_ENDED", "MISSED")
                    or abs((item.get("timestamp") or 0) - ts_ms_val) <= 90000
                )
            )
        ),
        None,
    )
    if str(call_state or "").upper() in ("RINGING", "OFFHOOK", "CALL_STARTED") and str(duration or "00m 00s") == "00m 00s" and not chat_turns:
        # Active call tracking lives in memory/Whisper session until CALL_ENDED completes; never persist stray 00m 00s OFFHOOK duplicates
        return
    if existing_idx is not None:
        prev_turns = entry["logs"][existing_idx].get("callChat") or entry["logs"][existing_idx].get("turns") or []
        chat_turns = merge_and_dedupe_turns(prev_turns, chat_turns)
    if existing_idx is not None and str(duration or "") in ("", "00m 00s"):
        prev_dur = str(entry["logs"][existing_idx].get("duration") or "")
        if prev_dur and prev_dur != "00m 00s":
            duration = prev_dur
    summary_obj = (
        call_summary
        if isinstance(call_summary, dict) and call_summary.get("tldr")
        else (
            entry["logs"][existing_idx].get("callSummary")
            if existing_idx is not None
            and isinstance(entry["logs"][existing_idx].get("callSummary"), dict)
            and entry["logs"][existing_idx]["callSummary"].get("tldr")
            and not chat_turns
            else summarize_call_session(chat_turns, resolved_saved or key, duration)
        )
    )
    sess_payload = {
        "id": sess_id,
        "callId": call_id or sess_id,
        "dateLabel": d_label,
        "time": t_label,
        "timestamp": ts_ms_val,
        "duration": duration,
        "callState": call_state,
        "callType": dir_norm,
        "callSource": src_norm,
        "callMedia": media_norm,
        "number": phone_num,
        "savedName": resolved_saved,
        "registeredName": clean_reg,
        "isUnsaved": resolved_unsaved,
        "turns": chat_turns,
        "callChat": chat_turns,
        "callSummary": summary_obj,
        "offlineSynced": offline_synced,
    }
    if existing_idx is not None:
        entry["logs"][existing_idx] = sess_payload
    else:
        entry["logs"].insert(0, sess_payload)
    entry["logs"].sort(key=lambda x: float(x.get("timestamp") or 0), reverse=True)
    if entry["logs"]:
        entry["lastCallAt"] = entry["logs"][0].get("timestamp", ts_ms_val)
        entry["lastCallTime"] = entry["logs"][0].get("time", t_label)
    save_calls(calls)

    append_event_history({
        "id": sess_id,
        "callId": call_id or sess_id,
        "type": call_state or "CALL_EVENT",
        "callType": dir_norm,
        "callState": call_state,
        "app": "whatsapp" if src_norm == "WHATSAPP_CALL" else "phone",
        "callSource": src_norm,
        "callMedia": media_norm,
        "number": phone_num,
        "savedName": resolved_saved or key,
        "registeredName": clean_reg or phone_num or "",
        "isUnsaved": resolved_unsaved,
        "sender": resolved_saved or key,
        "senderEmail": clean_reg or phone_num or "",
        "subject": f"{call_state} ({duration})",
        "body": summary_obj.get("tldr", f"Call with {resolved_saved}"),
        "otp": "",
        "duration": duration,
        "callChat": chat_turns,
        "callSummary": summary_obj,
        "offlineSynced": offline_synced,
        "timestamp": ts_ms_val,
    })
    if not silent:
        await push_comms_state()
    await emit_log(
        "CALL_LOGGED",
        f"[{src_norm}] {resolved_saved}{' [UNSAVED]' if resolved_unsaved else ''} ({duration}) stored{' [OFFLINE SYNCED]' if offline_synced else ''}",
        "PASS"
    )

async def ingest_notification(
    app: str,
    sender: str,
    email_or_id: str,
    title: str,
    body: str,
    sender_email: str = "",
    subject: str = "",
    otp_hint: str = "",
    is_group: bool = False,
    group_name: str = "",
    compartment_title: str = "",
    date_time: str = "",
    offline_synced: bool = False,
    event_id: str = None,
    timestamp_ms: int = None,
    source_timestamp_ms: int = None,
    fingerprint: str = "",
    avatar_base64: str = "",
    full_body: str = "",
    big_text: str = "",
    text_lines: str = "",
    summary_text: str = "",
    to_addr: str = "",
    dedup_key: str = "",
    is_read: bool = None,
    skip_seen_dedup_check: bool = False,
    silent: bool = False,
):
    app_key = (app or "messages").lower()
    raw_sender = str(sender or "").strip()
    raw_group = str(group_name or "").strip()
    resolved_is_group = bool(is_group or raw_group)

    if "whatsapp" in app_key:
        bucket_name = "whatsapp"
        if not resolved_is_group and ":" in raw_sender:
            parts = raw_sender.split(":", 1)
            if parts[0].strip() and parts[1].strip():
                resolved_is_group = True
                raw_group = parts[0].strip()
                raw_sender = parts[1].strip()
        item_sender = raw_sender or email_or_id or "WhatsApp Contact"
        comp_title = (
            raw_group
            or str(compartment_title or "").strip()
            or (raw_sender if not resolved_is_group else "Group Chat")
            or "WhatsApp Contact"
        )
        resolved_email = ""
        resolved_subject = subject or ""
    elif "gmail" in app_key or "mail" in app_key:
        bucket_name = "gmail"
        comp_title, resolved_email, resolved_subject = parse_gmail_fields_py(
            sender,
            sender_email or email_or_id,
            title,
            full_body or body,
            subject,
            big_text=big_text,
            text_lines=text_lines,
            summary_text=summary_text,
        )
        item_sender = comp_title
        resolved_is_group = False
        raw_group = ""
    else:
        bucket_name = "messages"
        if not resolved_is_group and ":" in raw_sender:
            parts = raw_sender.split(":", 1)
            if parts[0].strip() and parts[1].strip():
                resolved_is_group = True
                raw_group = parts[0].strip()
                raw_sender = parts[1].strip()
        item_sender = raw_sender or email_or_id or "SMS Sender"
        comp_title = raw_group or str(compartment_title or "").strip() or item_sender
        resolved_email = ""
        resolved_subject = subject or ""

    summary = summarize_notification(bucket_name, comp_title, resolved_subject or title, body)
    raw_src_ts = source_timestamp_ms if source_timestamp_ms is not None else timestamp_ms
    ts_sec = (_parse_ts_ms(raw_src_ts) / 1000.0) if raw_src_ts else time.time()
    ts_ms_val = int(ts_sec * 1000)
    now_dt = datetime.fromtimestamp(ts_sec)
    ts_str = now_dt.strftime("%I:%M %p")
    full_dt = str(date_time or "").strip() or format_noti_datetime_py(ts_sec)
    has_wa_group_tilde = bucket_name == "whatsapp" and bool(re.search(r"(?:^|\s)~\s*[^:\n]{1,50}:", f"{title} {sender} {body}", re.M))
    block_otp_for_group = bucket_name == "whatsapp" and (resolved_is_group or has_wa_group_tilde)
    otp_ctx = f"{resolved_subject} {title} {body}"
    if block_otp_for_group:
        otp_code = None
    else:
        cand_hint = str(otp_hint or "").strip()
        otp_code = cand_hint if (cand_hint and _is_valid_strict_otp(cand_hint, otp_ctx) and extract_otp(otp_ctx, allow_standalone=True, is_group=resolved_is_group, app=bucket_name) == cand_hint) else extract_otp(otp_ctx, allow_standalone=(bucket_name == "messages"), is_group=resolved_is_group, app=bucket_name)

    fp_text = f"{resolved_subject} {summary}".strip() if (bucket_name == "gmail" and resolved_subject) else (body or summary)
    resolved_dedup_key = str(dedup_key or "").strip() or compute_noti_dedup_key(
        bucket_name,
        comp_title,
        item_sender,
        fp_text,
        is_group=resolved_is_group,
    )
    if not skip_seen_dedup_check and not check_and_record_noti_dedup(resolved_dedup_key, ts_ms_val):
        return False

    comp_fp, comp_base_key, comp_ts = compute_noti_fingerprint(bucket_name, comp_title, fp_text, ts_ms_val)
    if fingerprint and "|" in str(fingerprint):
        fp_parts = str(fingerprint).rsplit("|", 1)
        try:
            comp_fp = str(fingerprint).strip()
            comp_base_key = fp_parts[0]
            comp_ts = int(fp_parts[1])
        except Exception:
            pass

    if not skip_seen_dedup_check and not check_and_record_noti_fingerprint(comp_fp, comp_base_key, comp_ts):
        return False

    clean_avatar = normalize_avatar_data_uri(avatar_base64)
    if clean_avatar:
        av_cache = load_avatar_cache()
        av_key = f"{bucket_name}|{comp_title.lower()}"
        if av_cache.get(av_key) != clean_avatar:
            av_cache[av_key] = clean_avatar
            save_avatar_cache(av_cache)

    notis = load_notis()
    app_bucket = notis.setdefault(bucket_name, {})
    group = app_bucket.setdefault(
        comp_title,
        {
            "compartmentTitle": comp_title,
            "isGroup": resolved_is_group,
            "groupName": raw_group or (comp_title if resolved_is_group else ""),
            "senderEmail": resolved_email,
            "avatarUri": clean_avatar or load_avatar_cache().get(f"{bucket_name}|{comp_title.lower()}", ""),
            "items": [],
        },
    )
    if clean_avatar:
        group["avatarUri"] = clean_avatar
    if resolved_is_group:
        group["isGroup"] = True
        if raw_group or comp_title:
            group["groupName"] = raw_group or comp_title
    if resolved_email:
        group["senderEmail"] = resolved_email

    item_id = event_id or f"n_{ts_ms_val}"
    already_exists = any(
        (item_id and it.get("id") == item_id)
        or (it.get("dedupKey") and it.get("dedupKey") == resolved_dedup_key and abs((it.get("timestamp") or 0) - ts_ms_val) < NOTI_CONTENT_TTL_MS)
        or (it.get("fingerprint") and it.get("fingerprint") == comp_fp)
        or (
            abs((it.get("timestamp") or 0) - ts_ms_val) < NOTI_CONTENT_TTL_MS
            and _norm_fp_segment(it.get("summary") or "") == _norm_fp_segment(summary)
            and _norm_fp_segment(it.get("sender") or comp_title) == _norm_fp_segment(item_sender)
        )
        for it in group["items"]
    )
    if not already_exists:
        resolved_full_body = str(full_body or "").strip() or (summary if bucket_name == "gmail" else "")
        group["items"].insert(0, {
            "id": item_id,
            "sender": item_sender,
            "senderEmail": resolved_email,
            "to": to_addr or (USER_OWN_EMAIL if bucket_name == "gmail" else ""),
            "time": ts_str,
            "dateTime": full_dt,
            "timestamp": ts_ms_val,
            "sourceTimestamp": comp_ts,
            "fingerprint": comp_fp,
            "dedupKey": resolved_dedup_key,
            "subject": resolved_subject,
            "summary": summary,
            "fullBody": resolved_full_body,
            "imapSynced": False,
            "isRead": bool(is_read) if is_read is not None else False,
            "otp": otp_code or "",
            "offlineSynced": offline_synced,
            "deletedOnPhone": False
        })
        group["items"].sort(key=lambda x: float(x.get("timestamp") or 0), reverse=True)
    save_notis(notis)

    append_event_history({
        "id": item_id,
        "type": "NOTI_EVENT",
        "app": bucket_name,
        "sender": item_sender,
        "senderName": item_sender,
        "compartmentTitle": comp_title,
        "isGroup": resolved_is_group,
        "groupName": raw_group or (comp_title if resolved_is_group else ""),
        "senderEmail": resolved_email,
        "to": to_addr or (USER_OWN_EMAIL if bucket_name == "gmail" else ""),
        "subject": resolved_subject,
        "body": summary,
        "fullBody": str(full_body or "").strip() or summary,
        "dedupKey": resolved_dedup_key,
        "isRead": bool(is_read) if is_read is not None else False,
        "otp": otp_code or "",
        "date": full_dt,
        "dateTime": full_dt,
        "offlineSynced": offline_synced,
        "timestamp": ts_ms_val,
    })

    if bucket_name == "gmail" and not silent and load_gmail_imap_config().get("app_password"):
        try:
            asyncio.create_task(_auto_enrich_gmail_item(comp_title, item_id, item_sender, resolved_email, resolved_subject))
        except Exception:
            pass

    if otp_code:
        otps = get_clean_otps()
        if not any(o.get("code") == otp_code and o.get("sender") == comp_title for o in otps):
            otps.insert(0, {
                "code": otp_code,
                "app": bucket_name,
                "sender": comp_title,
                "isGroup": resolved_is_group,
                "contextText": otp_ctx[:240],
                "expiresAt": time.time() + 600
            })
            save_otps(otps)
        await emit_log("OTP_VAULT", f"Captured OTP {otp_code} ({bucket_name}) — 10m timer active", "PASS", alert=True)

    # Auto-learn phone number -> display name mappings seen in WhatsApp / SMS / Caller ID notifications
    if bucket_name in ("whatsapp", "messages"):
        maybe_num = extract_phone_from_text(f"{sender} {email_or_id} {title} {body}")
        if maybe_num and not _is_generic_caller_label(comp_title):
            learn_caller_name(maybe_num, comp_title, source=f"NOTI_{bucket_name.upper()}", manual=False)

    if not silent:
        await push_comms_state(popup={"app": bucket_name, "sender": comp_title, "summary": summary})
    await emit_log("NOTI_SUMMARY", f"[{bucket_name.upper()}] {comp_title}: {summary[:38]}", "PASS")

async def continuous_edge_glide_loop():
    global smooth_x, smooth_y
    while True:
        await asyncio.sleep(0.03)
        if time.time() - last_cursor_ts > 0.65:
            continue
        edge_vx = 0.0
        edge_vy = 0.0
        if last_raw_x < 0.24:
            edge_vx = -((0.24 - last_raw_x) / 0.24)
        elif last_raw_x > 0.76:
            edge_vx = ((last_raw_x - 0.76) / 0.24)

        if last_raw_y < 0.24:
            edge_vy = -((0.24 - last_raw_y) / 0.24)
        elif last_raw_y > 0.76:
            edge_vy = ((last_raw_y - 0.76) / 0.24)

        if edge_vx != 0.0 or edge_vy != 0.0:
            step_dx = int(round(edge_vx * 24.0 * cursor_sensitivity))
            step_dy = int(round(edge_vy * 24.0 * cursor_sensitivity))
            smooth_x = max(0.0, min(float(SCREEN_W - 1), smooth_x + step_dx))
            smooth_y = max(0.0, min(float(SCREEN_H - 1), smooth_y + step_dy))
            px, py = int(smooth_x), int(smooth_y)
            move_mouse_relative_win(step_dx, step_dy)
            await broadcast({"type": "CURSOR_PREVIEW", "nx": smooth_x / SCREEN_W, "ny": smooth_y / SCREEN_H, "px": px, "py": py})

def build_self_test_report():
    users = load_users()
    tests = [
        ("DISPLAY_BOUNDS", f"{SCREEN_W}x{SCREEN_H} primary monitor active", SCREEN_W > 0),
        ("MOUSE_HOOK", "OS cursor + continuous corner glide active", mouse.position is not None),
        ("KEYBOARD_HOOK", "Virtual HID tab/media injector ready", keyboard is not None),
        ("BIOMETRIC_VAULT", f"{len(users)} operator(s) in sad_biometrics/", os.path.isdir(BIO_DIR)),
        ("COMMS_STORAGE", "Persistent JSON vaults (Calls/Notis/OTP) ready", os.path.isdir(BASE_DIR)),
        ("WS_TELEMETRY", f"WS active (0.0.0.0:8765), {len(CONNECTED_CLIENTS)} client(s)", WS_SERVER_ACTIVE or len(CONNECTED_CLIENTS) >= 1),
    ]
    results = []
    passed = 0
    for name, desc, ok in tests:
        if ok:
            passed += 1
        results.append({"name": name, "desc": desc, "status": "PASS" if ok else "FAIL"})
    return {
        "passed": passed,
        "total": len(tests),
        "status": "PASS" if passed == len(tests) else "FAIL",
        "summary": f"{passed}/{len(tests)} PASS at {datetime.now().strftime('%H:%M:%S')}",
        "tests": results,
    }

async def run_backend_self_tests():
    report = build_self_test_report()
    for item in report["tests"]:
        ok = item["status"] == "PASS"
        await emit_log(f"TEST::{item['name']}", item["desc"], item["status"], alert=not ok)
        await asyncio.sleep(0.05)
    await broadcast({
        "type": "TEST_REPORT",
        "passed": report["passed"],
        "total": report["total"],
        "summary": report["summary"],
    })

def clear_all_comms_data():
    save_calls({})
    save_notis({"whatsapp": {}, "gmail": {}, "messages": {}})
    save_otps([])
    save_event_history([], seen_fingerprints=[], seen_dedup_keys={})
    PHONE_OUTBOX.clear()

async def perform_clear_all():
    clear_all_comms_data()
    await broadcast({
        "type": "STATE_CLEARED",
        "calls": {},
        "notis": {"whatsapp": {}, "gmail": {}, "messages": {}},
        "otps": [],
        "history": [],
    })
    await emit_log("CLEAR_ALL", "Cleared all calls, notifications, OTPs, and history (caller_directory preserved)", "PASS")

async def mark_email_read_on_server(email_id: str) -> dict:
    eid = str(email_id or "").strip()
    if not eid:
        return {"ok": False, "updated": False}
    notis = load_notis()
    gm_bucket = notis.get("gmail") or {}
    changed_notis = False
    for grp in gm_bucket.values():
        if not isinstance(grp, dict):
            continue
        for it in (grp.get("items") or []):
            if isinstance(it, dict) and (it.get("id") == eid or it.get("dedupKey") == eid):
                if not it.get("isRead"):
                    it["isRead"] = True
                    changed_notis = True
    if changed_notis:
        save_notis(notis)

    env = _read_history_envelope()
    events = env.get("events", [])
    changed_hist = False
    for ev in events:
        if isinstance(ev, dict) and (ev.get("id") == eid or ev.get("dedupKey") == eid):
            if not ev.get("isRead"):
                ev["isRead"] = True
                changed_hist = True
    if changed_hist:
        save_event_history(events, seen_fingerprints=env.get("seen_fingerprints"), seen_dedup_keys=env.get("seen_dedup_keys"))

    await push_comms_state()
    await broadcast({
        "type": "STATE_UPDATED",
        "calls": load_calls(),
        "notis": notis,
        "avatars": load_avatar_cache(),
        "otps": get_clean_otps(),
        "history": events,
    })
    return {"ok": True, "emailId": eid, "isRead": True, "updated": bool(changed_notis or changed_hist)}


async def perform_delete_call_contact(contact_key: str) -> dict:
    target = str(contact_key or "").strip()
    if not target:
        return {"ok": False, "deleted": False}
    calls = load_calls()
    matched_keys = []
    if target in calls:
        matched_keys.append(target)
    else:
        target_norm10 = normalize_phone_10(target)
        target_low = target.lower()
        for k, entry in list(calls.items()):
            if not isinstance(entry, dict):
                continue
            c_norm = normalize_phone_10(entry.get("number") or k)
            c_name = str(entry.get("savedName") or entry.get("callerName") or "").strip().lower()
            if (target_norm10 and c_norm == target_norm10) or (c_name and c_name == target_low):
                matched_keys.append(k)

    removed_call_ids = set()
    removed_numbers = set()
    removed_names = set()
    for k in matched_keys:
        entry = calls.pop(k, None)
        if isinstance(entry, dict):
            n10 = normalize_phone_10(entry.get("number") or k)
            if n10:
                removed_numbers.add(n10)
            for nm in (entry.get("savedName"), entry.get("callerName"), k):
                if nm and str(nm).strip():
                    removed_names.add(str(nm).strip().lower())
            for lg in (entry.get("logs") or []):
                if isinstance(lg, dict):
                    if lg.get("callId"):
                        removed_call_ids.add(str(lg["callId"]))
                    if lg.get("id"):
                        removed_call_ids.add(str(lg["id"]))
    save_calls(calls)

    env = _read_history_envelope()
    old_events = env.get("events", [])
    kept_events = []
    removed_hist = 0
    for ev in old_events:
        if _is_call_event_entry(ev):
            eid = str(ev.get("id") or "")
            cid = str(ev.get("callId") or "")
            ev_n10 = normalize_phone_10(ev.get("number") or ev.get("phoneNumber") or "")
            ev_names = {
                str(x).strip().lower()
                for x in (ev.get("savedName"), ev.get("callerName"), ev.get("sender"))
                if x and str(x).strip()
            }
            if (
                (cid and cid in removed_call_ids)
                or (eid and eid in removed_call_ids)
                or (ev_n10 and ev_n10 in removed_numbers)
                or (removed_names and (ev_names & removed_names))
                or (target.lower() in ev_names)
            ):
                removed_hist += 1
                continue
        kept_events.append(ev)

    if removed_hist > 0 or matched_keys:
        save_event_history(kept_events, seen_fingerprints=env.get("seen_fingerprints"), seen_dedup_keys=env.get("seen_dedup_keys"))

    await push_comms_state()
    await broadcast({
        "type": "STATE_UPDATED",
        "calls": calls,
        "notis": load_notis(),
        "avatars": load_avatar_cache(),
        "otps": get_clean_otps(),
        "history": kept_events,
    })
    await emit_log("CALL_CONTACT_DELETED", f"Deleted call card '{target}' ({removed_hist} history rows; caller_directory preserved)", "PASS")
    return {"ok": True, "deleted": bool(matched_keys or removed_hist), "contactKey": target, "removedHistory": removed_hist}


async def process_command(data: dict, reply_fn):
    global smooth_x, smooth_y, last_raw_x, last_raw_y, last_cursor_ts, is_dragging, cursor_sensitivity
    action = data.get("action") or data.get("type")

    if action == "CLEAR_ALL":
        await perform_clear_all()
        await reply_fn({"type": "STATE_CLEARED", "ok": True})
        return

    if action == "DELETE_CALL_CONTACT":
        res = await perform_delete_call_contact(data.get("contactKey") or data.get("key") or "")
        await reply_fn({"type": "ACK", "action": "DELETE_CALL_CONTACT", **res})
        return

    if action == "PING":
        ts_val = data.get("ts") if data.get("ts") is not None else data.get("t")
        await reply_fn({"type": "PONG", "ts": ts_val, "t": ts_val})

    elif action == "HELLO":
        ts = datetime.now().strftime("%H:%M:%S")
        ack = {
            "type": "HELLO_ACK",
            "status": "OK",
            "server": "S.A.D. PC AGENT",
            "client": data.get("client", "phone"),
            "ts": ts,
        }
        await reply_fn(ack)
        await emit_log("BRIDGE_HELLO", f"Handshake OK ({ack['client']})", "PASS")

    elif action == "VOICE_COMMAND_AUDIO":
        b64_audio = data.get("audio_base64", "")
        fmt = data.get("format", "m4a")
        transcript = ""
        matched_cmd = ""
        backend_ok = False
        if b64_audio:
            try:
                raw_bytes = base64.b64decode(b64_audio.split(",")[-1])
                transcript, backend_ok = await asyncio.to_thread(transcribe_voice_clip, raw_bytes, fmt)
                matched_cmd = match_voice_command(transcript)
            except Exception:
                transcript = ""
                matched_cmd = ""

        if matched_cmd == "CLICK":
            try:
                mouse.click(Button.left, 1)
            except Exception:
                pass

        ts = datetime.now().strftime("%H:%M:%S")
        res_payload = {
            "type": "VOICE_COMMAND_RESULT",
            "matched": bool(matched_cmd),
            "command": matched_cmd,
            "transcript": transcript,
            "available": backend_ok,
            "ts": ts,
        }
        await reply_fn(res_payload)
        await broadcast(res_payload)
        if matched_cmd:
            await emit_log("VOICE_CMD", f'"{transcript}" -> {matched_cmd}', "PASS", alert=True)

    elif action == "RUN_SELF_TEST":
        await run_backend_self_tests()

    elif action == "GET_COMMS_STATE":
        await push_comms_state()

    elif action == "GET_USERS":
        await reply_fn({"type": "USERS_LIST", "users": load_users()})

    elif action == "SAVE_CALLER_NAME":
        clean_name = str(data.get("name") or "").strip()
        raw_num = str(data.get("number") or "").strip()
        call_key = str(data.get("callKey") or "").strip()
        norm10 = normalize_phone_10(raw_num) or normalize_phone_10(call_key)
        if clean_name:
            if norm10:
                learn_caller_name(raw_num or call_key or norm10, clean_name, source="MANUAL_SAVE", manual=True)
            calls = load_calls()
            changed = False
            for k, entry in list(calls.items()):
                entry_norm = normalize_phone_10(entry.get("number") or entry.get("registeredName") or k)
                if (call_key and k == call_key) or (norm10 and entry_norm == norm10):
                    entry["savedName"] = clean_name
                    entry["isUnsaved"] = False
                    changed = True
            if changed:
                save_calls(calls)
            await push_comms_state()
        await reply_fn({"type": "ACK", "action": "SAVE_CALLER_NAME", "status": "OK"})

    elif action == "CALL_STARTED":
        cid = str(data.get("callId") or data.get("id") or f"call_{int(time.time() * 1000)}").strip()
        _start_desk_call_capture(cid, {
            "callerName": data.get("callerName") or data.get("savedName") or "",
            "registeredName": data.get("registeredName") or "",
            "number": data.get("number") or data.get("phoneNumber") or "",
            "isUnsaved": data.get("isUnsaved"),
            "direction": data.get("direction") or data.get("callType") or "INCOMING",
            "callSource": data.get("callSource") or "SIM_CALL",
            "callMedia": data.get("callMedia") or "VOICE",
            "startTimeMs": data.get("startTimeMs") or data.get("timestamp") or int(time.time() * 1000),
        })
        await broadcast({"type": "WHISPER_STATUS", "active": True, "callId": cid, "liveText": ""})
        await emit_log("DESK_CALL_MIC", f"Call capture active [{data.get('callSource', 'SIM_CALL')}] ({cid})", "PASS")
        await reply_fn({"type": "ACK", "action": "CALL_STARTED", "callId": cid, "status": "OK"})

    elif action == "CALL_ENDED":
        cid = str(data.get("callId") or data.get("id") or "").strip()
        desk_sess = _stop_desk_call_capture(cid)
        await broadcast({"type": "WHISPER_STATUS", "active": False, "callId": cid, "liveText": ""})
        meta = (desk_sess or {}).get("meta") or {}
        phone_turns = data.get("chatTranscript") or data.get("callChat") or data.get("turns") or []
        desk_turns = (desk_sess or {}).get("desk_turns") or []
        merged_turns = merge_and_dedupe_turns(phone_turns, desk_turns)
        dur_sec = data.get("durationSec")
        computed_sec = 0
        if dur_sec is not None:
            try:
                computed_sec = max(0, int(round(float(dur_sec))))
            except Exception:
                computed_sec = 0
        if computed_sec == 0:
            start_ms = data.get("startTimeMs") or meta.get("startTimeMs")
            if start_ms:
                computed_sec = max(1, int(round((time.time() * 1000.0 - _parse_ts_ms(start_ms)) / 1000.0)))
            elif desk_sess:
                computed_sec = max(1, int(round(time.time() - desk_sess["started_at"])))
        raw_dur = str(data.get("duration") or "").strip()
        final_dur = raw_dur if (raw_dur and raw_dur != "00m 00s") else (_format_duration_sec(computed_sec) if computed_sec > 0 else "00m 00s")
        call_dir = data.get("direction") or data.get("callType") or meta.get("direction") or "INCOMING"
        call_state = str(data.get("callState") or ("MISSED" if str(call_dir).upper() == "MISSED" else "ENDED")).upper()
        if call_state == "ENDED" and computed_sec == 0 and final_dur == "00m 00s" and merged_turns:
            final_dur = "00m 01s"
        await ingest_call_record(
            saved_name=data.get("callerName") or data.get("savedName") or meta.get("callerName") or "",
            registered_name=data.get("registeredName") or meta.get("registeredName") or "",
            duration=final_dur,
            turns=merged_turns,
            date_label=data.get("dateLabel"),
            call_time=data.get("time"),
            call_summary=data.get("callSummary"),
            call_state=call_state,
            call_type=call_dir,
            call_source=data.get("callSource") or meta.get("callSource") or "SIM_CALL",
            call_media=data.get("callMedia") or meta.get("callMedia") or "VOICE",
            number=data.get("number") or data.get("phoneNumber") or meta.get("number") or "",
            is_unsaved=data.get("isUnsaved") if data.get("isUnsaved") is not None else meta.get("isUnsaved"),
            call_id=cid or None,
            offline_synced=bool(data.get("offlineSynced", False)),
            event_id=data.get("id") or cid or None,
            timestamp_ms=data.get("timestamp") or int(time.time() * 1000),
        )
        await reply_fn({"type": "ACK", "action": "CALL_ENDED", "callId": cid, "duration": final_dur, "status": "OK"})

    elif action == "CALL_EVENT":
        cid = str(data.get("callId") or data.get("id") or "").strip()
        c_state = str(data.get("callState") or "IDLE").upper()
        c_turns = data.get("chatTranscript") or data.get("callChat") or data.get("turns") or []
        raw_dur = str(data.get("duration") or "00m 00s").strip()
        if c_state == "OFFHOOK" and cid:
            _start_desk_call_capture(cid, {
                "callerName": data.get("callerName") or data.get("savedName") or "",
                "registeredName": data.get("registeredName") or "",
                "number": data.get("number") or data.get("phoneNumber") or "",
                "isUnsaved": data.get("isUnsaved"),
                "direction": data.get("direction") or data.get("callType") or "INCOMING",
                "callSource": data.get("callSource") or "SIM_CALL",
                "callMedia": data.get("callMedia") or "VOICE",
                "startTimeMs": data.get("startTimeMs") or data.get("timestamp") or int(time.time() * 1000),
            })
        elif c_state in ("ENDED", "IDLE", "MISSED") and cid:
            desk_sess = _stop_desk_call_capture(cid)
            if desk_sess:
                c_turns = merge_and_dedupe_turns(c_turns, desk_sess.get("desk_turns") or [])
                if raw_dur == "00m 00s" and c_state != "MISSED":
                    sec = max(1, int(round(time.time() - desk_sess["started_at"])))
                    raw_dur = _format_duration_sec(sec)
        if raw_dur == "00m 00s" and data.get("durationSec"):
            try:
                sec = max(0, int(round(float(data.get("durationSec")))))
                if sec > 0:
                    raw_dur = _format_duration_sec(sec)
            except Exception:
                pass
        await ingest_call_record(
            saved_name=data.get("callerName") or data.get("savedName", ""),
            registered_name=data.get("registeredName", ""),
            duration=raw_dur,
            turns=c_turns,
            date_label=data.get("dateLabel"),
            call_time=data.get("time"),
            call_summary=data.get("callSummary"),
            call_state=c_state,
            call_type=data.get("direction") or data.get("callType", "INCOMING"),
            call_source=data.get("callSource", "SIM_CALL"),
            call_media=data.get("callMedia", "VOICE"),
            number=data.get("number", "") or data.get("phoneNumber", ""),
            is_unsaved=data.get("isUnsaved"),
            call_id=data.get("callId"),
            offline_synced=bool(data.get("offlineSynced", False)),
            event_id=data.get("id"),
            timestamp_ms=data.get("timestamp"),
        )
        await reply_fn({"type": "ACK", "action": "CALL_EVENT", "status": "OK"})

    elif action == "FETCH_FULL_EMAIL":
        res = await fetch_and_store_full_email(
            compartment_title=data.get("compartmentTitle", ""),
            sender_name=data.get("sender", ""),
            sender_email=data.get("senderEmail", ""),
            subject=data.get("subject", ""),
            item_id=data.get("itemId", ""),
        )
        await reply_fn({"type": "FULL_EMAIL_RESULT", **res})

    elif action in ("NOTI_EVENT", "NOTIF_SYNC"):
        await ingest_notification(
            app=data.get("app", "whatsapp"),
            sender=data.get("sender", ""),
            email_or_id=data.get("emailOrId", ""),
            title=data.get("title", ""),
            body=data.get("body", ""),
            sender_email=data.get("senderEmail", ""),
            subject=data.get("subject", ""),
            otp_hint=data.get("otp", ""),
            is_group=bool(data.get("isGroup", False)),
            group_name=data.get("groupName", ""),
            compartment_title=data.get("compartmentTitle", ""),
            date_time=data.get("dateTime", ""),
            offline_synced=bool(data.get("offlineSynced", False)),
            event_id=data.get("id"),
            timestamp_ms=data.get("timestamp"),
            source_timestamp_ms=data.get("sourceTimestamp"),
            fingerprint=data.get("fingerprint", ""),
            avatar_base64=(
                data.get("avatarBase64")
                or data.get("largeIcon")
                or data.get("iconLarge")
                or data.get("icon")
                or data.get("bigPicture")
                or ""
            ),
            full_body=data.get("fullBody", ""),
            big_text=data.get("bigText", ""),
            text_lines=data.get("textLines", ""),
            summary_text=data.get("summaryText", ""),
            to_addr=data.get("to", ""),
            dedup_key=data.get("dedupKey", ""),
        )
        await reply_fn({"type": "ACK", "action": action, "status": "OK"})

    elif action == "BATCH_SYNC":
        events = data.get("events", [])
        if isinstance(events, list):
            events_sorted = sorted(events, key=lambda e: _parse_ts_ms(e.get("timestamp"), default_now=False) if isinstance(e, dict) else 0.0)
        else:
            events_sorted = []
        synced_ids = []
        for ev in events_sorted:
            if not isinstance(ev, dict):
                continue
            eid = ev.get("id")
            ev_type = str(ev.get("type") or "").upper()
            ev_app = str(ev.get("app") or "").lower()
            if ev_app == "phone" or ev.get("callSource") or ev_type in ("RINGING", "OFFHOOK", "IDLE", "MISSED", "INCOMING", "OUTGOING", "ENDED", "CALL_EVENT", "CALL_STARTED", "CALL_ENDED"):
                if ev_type == "CALL_STARTED":
                    if eid:
                        synced_ids.append(eid)
                    continue
                ev_dur = ev.get("duration") or ""
                if (not ev_dur or ev_dur == "00m 00s") and ev.get("durationSec"):
                    try:
                        ev_sec = max(0, int(round(float(ev.get("durationSec")))))
                        if ev_sec > 0:
                            ev_dur = _format_duration_sec(ev_sec)
                    except Exception:
                        pass
                await ingest_call_record(
                    saved_name=ev.get("callerName") or ev.get("savedName") or ev.get("sender") or "",
                    registered_name=ev.get("registeredName") or ev.get("senderEmail") or "",
                    duration=ev_dur or "00m 00s",
                    turns=ev.get("chatTranscript") or ev.get("callChat") or ev.get("turns") or [],
                    call_summary=ev.get("callSummary"),
                    call_state=ev.get("callState") or ("ENDED" if ev_type == "CALL_ENDED" else ev_type) or "IDLE",
                    call_type=ev.get("direction") or ev.get("callType") or (ev_type if ev_type in ("INCOMING", "OUTGOING", "MISSED") else "INCOMING"),
                    call_source=ev.get("callSource") or ("WHATSAPP_CALL" if ev_app == "whatsapp" else "SIM_CALL"),
                    call_media=ev.get("callMedia") or "VOICE",
                    number=ev.get("number") or ev.get("phoneNumber") or "",
                    is_unsaved=ev.get("isUnsaved"),
                    call_id=ev.get("callId") or eid,
                    offline_synced=True,
                    event_id=eid,
                    timestamp_ms=ev.get("timestamp"),
                    silent=True,
                )
            elif ev_type == "NOTI_DELETED_ON_PHONE":
                append_event_history({**ev, "offlineSynced": True})
            else:
                await ingest_notification(
                    app=ev.get("app") or "messages",
                    sender=ev.get("sender") or "",
                    email_or_id=ev.get("senderEmail") or ev.get("sender") or "",
                    title=ev.get("subject") or "",
                    body=ev.get("body") or "",
                    sender_email=ev.get("senderEmail") or "",
                    subject=ev.get("subject") or "",
                    otp_hint=ev.get("otp") or "",
                    is_group=bool(ev.get("isGroup", False)),
                    group_name=ev.get("groupName", ""),
                    compartment_title=ev.get("compartmentTitle", ""),
                    date_time=ev.get("dateTime", ""),
                    offline_synced=True,
                    event_id=eid,
                    timestamp_ms=ev.get("timestamp"),
                    source_timestamp_ms=ev.get("sourceTimestamp"),
                    fingerprint=ev.get("fingerprint", ""),
                    avatar_base64=(
                        ev.get("avatarBase64")
                        or ev.get("largeIcon")
                        or ev.get("iconLarge")
                        or ev.get("icon")
                        or ev.get("bigPicture")
                        or ""
                    ),
                    full_body=ev.get("fullBody", ""),
                    big_text=ev.get("bigText", ""),
                    text_lines=ev.get("textLines", ""),
                    summary_text=ev.get("summaryText", ""),
                    to_addr=ev.get("to", ""),
                    dedup_key=ev.get("dedupKey", ""),
                    silent=True,
                )
            if eid:
                synced_ids.append(eid)

        await push_comms_state()
        await emit_log("BATCH_SYNC", f"Synced {len(synced_ids)} offline events into sad_event_history.json", "PASS", alert=bool(synced_ids))
        await reply_fn({
            "type": "SYNC_ACK",
            "syncedCount": len(synced_ids),
            "syncedIds": synced_ids,
            "ts": int(time.time() * 1000),
        })

    elif action == "NOTI_DELETED_ON_PHONE":
        notis = load_notis()
        app_bucket = notis.get(data.get("app", "whatsapp"), {})
        comp = app_bucket.get(data.get("sender", ""))
        if comp and comp.get("items"):
            comp["items"][0]["deletedOnPhone"] = True
            save_notis(notis)
            await push_comms_state()
            await emit_log("ANTI_DELETE", f"Preserved deleted message from {data.get('sender')}", "PASS", alert=True)
        await reply_fn({"type": "ACK", "action": action, "status": "OK"})

    elif action in ("SYNC_USER", "BIOMETRIC_ENROLLED"):
        u = data.get("user", data)
        uid = str(u.get("id") or u.get("userId") or f"op_{int(datetime.now().timestamp())}")
        users = load_users()
        record = {
            "id": uid,
            "name": u.get("name", "Operator"),
            "role": u.get("role", "SUPER_ADMIN" if len(users) == 0 else "OPERATOR"),
            "avatarIcon": u.get("avatarIcon", "OP"),
            "avatarUrl": save_base64_image(uid, "avatar", u.get("avatarPhoto", "") or u.get("thumbnail", "")),
            "faceGlassesUrl": save_base64_image(uid, "face_glasses", u.get("faceGlassesPhoto", "")),
            "faceBareUrl": save_base64_image(uid, "face_bare", u.get("faceBarePhoto", "")),
            "leftIndexUrl": save_base64_image(uid, "left_index", u.get("leftIndexPhoto", "")),
            "rightIndexUrl": save_base64_image(uid, "right_index", u.get("rightIndexPhoto", "")),
            "permissions": u.get("permissions", {"airMouse": True, "teleport": True, "deskMute": True, "admin": True}),
            "createdAt": u.get("createdAt", datetime.now().strftime("%Y-%m-%d %H:%M")),
        }
        users = [x for x in users if x.get("id") != uid]
        users.append(record)
        save_users(users)
        await broadcast({"type": "USERS_LIST", "users": users})
        await reply_fn({"type": "ACK", "action": action, "status": "OK"})

    elif action == "UPDATE_AUTHORITY":
        uid = data.get("userId")
        role = data.get("role", "OPERATOR")
        users = load_users()
        for u in users:
            if u.get("id") == uid:
                u["role"] = role
                u.setdefault("permissions", {})["admin"] = (role == "SUPER_ADMIN")
        save_users(users)
        await broadcast({"type": "USERS_LIST", "users": users})

    elif action == "TOGGLE_PERM":
        uid = data.get("userId")
        key = data.get("key")
        users = load_users()
        for u in users:
            if u.get("id") == uid:
                perms = u.setdefault("permissions", {"airMouse": True, "teleport": True, "deskMute": True})
                perms[key] = not perms.get(key, True)
        save_users(users)
        await broadcast({"type": "USERS_LIST", "users": users})

    elif action == "DELETE_USER":
        uid = data.get("userId")
        users = [u for u in load_users() if u.get("id") != uid]
        save_users(users)
        await broadcast({"type": "USERS_LIST", "users": users})

    elif action == "SET_SENSITIVITY":
        cursor_sensitivity = max(0.20, min(1.80, float(data.get("value", 0.70))))
        await broadcast({"type": "SENSITIVITY_UPDATE", "value": cursor_sensitivity})
        await reply_fn({"type": "SENSITIVITY_UPDATE", "value": cursor_sensitivity})

    elif action in ("CURSOR", "AIR_MOUSE_MOVE", "MOUSE", "MOUSE_MOVE"):
        now_ts = time.time()
        last_cursor_ts = now_ts
        if data.get("dx") is not None or data.get("dy") is not None:
            raw_dx = float(data.get("dx") or 0) * max(0.5, cursor_sensitivity)
            raw_dy = float(data.get("dy") or 0) * max(0.5, cursor_sensitivity)
            if abs(raw_dx) >= 1.2 or abs(raw_dy) >= 1.2:
                move_mouse_relative_win(int(round(raw_dx)), int(round(raw_dy)))
                smooth_x = max(0.0, min(float(SCREEN_W - 1), smooth_x + raw_dx))
                smooth_y = max(0.0, min(float(SCREEN_H - 1), smooth_y + raw_dy))
            if "x" in data and "y" in data:
                last_raw_x = max(0.0, min(1.0, float(data.get("x", 0.5))))
                last_raw_y = max(0.0, min(1.0, float(data.get("y", 0.5))))
            px, py = int(smooth_x), int(smooth_y)
        else:
            raw_x = max(0.0, min(1.0, float(data.get("x", 0.5))))
            raw_y = max(0.0, min(1.0, float(data.get("y", 0.5))))
            last_raw_x = raw_x
            last_raw_y = raw_y

            gain = cursor_sensitivity * 1.55
            nx = max(0.0, min(1.0, 0.5 + (raw_x - 0.5) * gain))
            ny = max(0.0, min(1.0, 0.5 + (raw_y - 0.5) * gain))
            target_x = nx * SCREEN_W
            target_y = ny * SCREEN_H

            dist = ((target_x - smooth_x) ** 2 + (target_y - smooth_y) ** 2) ** 0.5
            alpha = 0.65 if dist > 35 else 0.42
            next_sx = max(0.0, min(float(SCREEN_W - 1), alpha * target_x + (1 - alpha) * smooth_x))
            next_sy = max(0.0, min(float(SCREEN_H - 1), alpha * target_y + (1 - alpha) * smooth_y))

            move_dx = next_sx - smooth_x
            move_dy = next_sy - smooth_y
            smooth_x, smooth_y = next_sx, next_sy
            if abs(move_dx) >= 1.2 or abs(move_dy) >= 1.2:
                move_mouse_relative_win(int(round(move_dx)), int(round(move_dy)))
            px, py = int(smooth_x), int(smooth_y)

        await reply_fn({"type": "CURSOR_PREVIEW", "nx": smooth_x / SCREEN_W, "ny": smooth_y / SCREEN_H, "px": px, "py": py})

    elif action == "CLICK":
        try:
            mouse.click(Button.left, 1)
        except Exception:
            pass
        await reply_fn({"type": "ACK", "action": "CLICK", "status": "OK"})
        await emit_log("AIR_CLICK", f"Left click at ({int(smooth_x)}, {int(smooth_y)})", "PASS")

    elif action in ("RIGHT_CLICK", "R_CLICK"):
        try:
            mouse.click(Button.right, 1)
        except Exception:
            pass
        await reply_fn({"type": "ACK", "action": action, "status": "OK"})
        await emit_log("AIR_RIGHT_CLICK", f"Right click at ({int(smooth_x)}, {int(smooth_y)})", "PASS")

    elif action == "DRAG_START":
        if not is_dragging:
            try:
                mouse.press(Button.left)
            except Exception:
                pass
            is_dragging = True
            await reply_fn({"type": "ACK", "action": "DRAG_START", "status": "OK"})
            await emit_log("DRAG_START", f"Grabbed at ({int(smooth_x)}, {int(smooth_y)})", "PASS")

    elif action == "DRAG_END":
        if is_dragging:
            try:
                mouse.release(Button.left)
            except Exception:
                pass
            is_dragging = False
            await reply_fn({"type": "ACK", "action": "DRAG_END", "status": "OK"})
            await emit_log("DRAG_DROP", f"Dropped at ({int(smooth_x)}, {int(smooth_y)})", "PASS")

    elif action == "TAB_NEXT":
        try:
            with keyboard.pressed(Key.ctrl):
                keyboard.press(Key.tab)
                keyboard.release(Key.tab)
        except Exception:
            pass
        await reply_fn({"type": "ACK", "action": "TAB_NEXT", "status": "OK"})
        await emit_log("PINCH_TAB_NEXT", "Switched to NEXT tab (Ctrl+Tab)", "PASS")

    elif action == "TAB_PREV":
        try:
            with keyboard.pressed(Key.ctrl):
                with keyboard.pressed(Key.shift):
                    keyboard.press(Key.tab)
                    keyboard.release(Key.tab)
        except Exception:
            pass
        await reply_fn({"type": "ACK", "action": "TAB_PREV", "status": "OK"})
        await emit_log("PINCH_TAB_PREV", "Switched to PREV tab (Ctrl+Shift+Tab)", "PASS")

    elif action == "MEDIA_TOGGLE":
        try:
            keyboard.press(Key.media_play_pause)
            keyboard.release(Key.media_play_pause)
        except Exception:
            pass
        await reply_fn({"type": "ACK", "action": "MEDIA_TOGGLE", "status": "OK"})
        await emit_log("PALM_MEDIA", "Play/Pause toggled", "PASS")

    elif action in ("PASTE_TEXT", "TELEPORT_TEXT"):
        text = data.get("text", "")
        source = data.get("source", "OCR / CLIPBOARD")
        if text:
            try:
                if not data.get("noKeystroke"):
                    if pyperclip is not None:
                        pyperclip.copy(text)
                    elif pyautogui is not None:
                        pyautogui.write(text)
                    with keyboard.pressed(Key.ctrl):
                        keyboard.press('v')
                        keyboard.release('v')
            except Exception:
                pass
            ts = datetime.now().strftime("%H:%M:%S")
            await broadcast({"type": "OCR_TEXT", "text": text, "source": source, "ts": ts})
            await reply_fn({"type": "ACK", "action": action, "status": "OK"})
            await emit_log("TELEPORT_TEXT", f"{source}: {text[:36]}...", "PASS")

    elif action == "TABLE_DOUBLE_TAP":
        try:
            keyboard.press(Key.media_volume_mute)
            keyboard.release(Key.media_volume_mute)
        except Exception:
            pass
        ts = datetime.now().strftime("%H:%M:%S")
        await broadcast({"type": "GAZE_ALERT", "title": "DESK DOUBLE-TAP", "body": "System audio mute toggled", "ts": ts})
        await reply_fn({"type": "ACK", "action": "TABLE_DOUBLE_TAP", "status": "OK"})
        await emit_log("STEALTH_TAP", "Desk double-tap -> System Mute toggled", "PASS", alert=True)

    elif action in ("GAZE_ALERT", "GUARD_ALERT", "ALERT"):
        title = data.get("title", "Phone Alert")
        body = data.get("body", "")
        ts = datetime.now().strftime("%H:%M:%S")
        await broadcast({"type": "GAZE_ALERT", "title": title, "body": body, "ts": ts})
        await reply_fn({"type": "ACK", "action": action, "status": "OK"})
        await emit_log("GAZE_ROUTE", f"{title}: {body[:35]}", "PASS", alert=True)


async def handle_client(websocket):
    global is_dragging
    CONNECTED_CLIENTS.add(websocket)
    peer = websocket.remote_address

    async def send_reply(obj):
        await websocket.send(json.dumps(obj))

    try:
        await emit_log("BRIDGE_LINK", f"Node connected from {peer[0]}", "PASS")
        await send_reply({"type": "USERS_LIST", "users": load_users()})
        await send_reply({"type": "SENSITIVITY_UPDATE", "value": cursor_sensitivity})
        await push_comms_state()

        async for message in websocket:
            try:
                data = json.loads(message)
                if not isinstance(data, dict):
                    continue
                await process_command(data, send_reply)
            except websockets.exceptions.ConnectionClosed:
                raise
            except Exception as msg_err:
                try:
                    await send_reply({"type": "ACK", "status": "ERROR", "detail": str(msg_err)})
                except Exception:
                    pass

    except websockets.exceptions.ConnectionClosed:
        pass
    finally:
        CONNECTED_CLIENTS.discard(websocket)
        if is_dragging:
            try:
                mouse.release(Button.left)
            except Exception:
                pass
            is_dragging = False

async def hydrate_vaults_from_history():
    history = load_event_history()
    if not history:
        return
    calls = load_calls()
    notis = load_notis()
    existing_call_ids = {
        item.get("id")
        for c in calls.values()
        for item in (c.get("logs") or [])
        if isinstance(item, dict) and item.get("id")
    }
    existing_noti_ids = {
        it.get("id")
        for bucket in notis.values()
        if isinstance(bucket, dict)
        for grp in bucket.values()
        if isinstance(grp, dict)
        for it in (grp.get("items") or [])
        if isinstance(it, dict) and it.get("id")
    }
    existing_noti_dedup_keys = {
        it.get("dedupKey")
        for bucket in notis.values()
        if isinstance(bucket, dict)
        for grp in bucket.values()
        if isinstance(grp, dict)
        for it in (grp.get("items") or [])
        if isinstance(it, dict) and it.get("dedupKey")
    }
    for ev in sorted(history, key=lambda x: _parse_ts_ms(x.get("timestamp"), default_now=False)):
        if not isinstance(ev, dict):
            continue
        eid = ev.get("id")
        ev_type = str(ev.get("type") or "").upper()
        ev_app = str(ev.get("app") or "").lower()
        if ev_app == "phone" or ev.get("callSource") or ev_type in ("RINGING", "OFFHOOK", "IDLE", "MISSED", "INCOMING", "OUTGOING", "ENDED", "CALL_EVENT"):
            if eid and eid in existing_call_ids:
                continue
            await ingest_call_record(
                saved_name=ev.get("savedName") or ev.get("sender") or "",
                registered_name=ev.get("registeredName") or ev.get("senderEmail") or "",
                duration=ev.get("duration") or "00m 00s",
                turns=ev.get("callChat") or [],
                call_summary=ev.get("callSummary"),
                call_state=ev.get("callState") or ev_type or "IDLE",
                call_type=ev.get("callType") or "INCOMING",
                call_source=ev.get("callSource") or ("WHATSAPP_CALL" if ev_app == "whatsapp" else "SIM_CALL"),
                call_media=ev.get("callMedia") or "VOICE",
                number=ev.get("number") or ev.get("phoneNumber") or "",
                is_unsaved=ev.get("isUnsaved"),
                call_id=ev.get("callId") or eid,
                offline_synced=bool(ev.get("offlineSynced", False)),
                event_id=eid,
                timestamp_ms=ev.get("timestamp"),
                silent=True,
            )
        elif ev_type == "NOTI_EVENT":
            ev_dk = _event_noti_dedup_key(ev)
            if (eid and eid in existing_noti_ids) or (ev_dk and ev_dk in existing_noti_dedup_keys):
                continue
            existing_noti_dedup_keys.add(ev_dk)
            await ingest_notification(
                app=ev.get("app") or "messages",
                sender=ev.get("sender") or "",
                email_or_id=ev.get("senderEmail") or ev.get("sender") or "",
                title=ev.get("subject") or "",
                body=ev.get("body") or "",
                sender_email=ev.get("senderEmail") or "",
                subject=ev.get("subject") or "",
                otp_hint="",
                is_group=bool(ev.get("isGroup", False)),
                group_name=ev.get("groupName", ""),
                compartment_title=ev.get("compartmentTitle", ""),
                date_time=ev.get("dateTime", ""),
                offline_synced=bool(ev.get("offlineSynced", False)),
                event_id=eid,
                timestamp_ms=ev.get("timestamp"),
                dedup_key=ev_dk,
                is_read=bool(ev.get("isRead", False)),
                skip_seen_dedup_check=True,
                silent=True,
            )

async def main():
    global WS_SERVER_ACTIVE, MAIN_EVENT_LOOP, SHUTTING_DOWN
    SHUTTING_DOWN = False
    MAIN_EVENT_LOOP = asyncio.get_running_loop()
    release_stale_ports((8765, 8080))
    reset_marker = os.path.join(BASE_DIR, ".sad_reset_v1")
    if not os.path.exists(reset_marker):
        clear_all_comms_data()
        try:
            with open(reset_marker, "w", encoding="utf-8") as mf:
                mf.write("reset_v1=" + datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
        except Exception:
            pass
    get_clean_otps()
    deduplicate_notifications()
    deduplicate_calls()
    await hydrate_vaults_from_history()
    threading.Thread(target=prewarm_whisper_engine, daemon=True).start()
    runner = None
    if aiohttp_web is not None:
        runner = await start_aiohttp_site()
    else:
        threading.Thread(target=start_http_server, daemon=True).start()

    beacon_task = asyncio.create_task(periodic_ntfy_beacon_loop())
    glide_task = asyncio.create_task(continuous_edge_glide_loop())
    ts_ip = get_tailscale_ip()
    print("====================================================")
    print(f" S.A.D. PC Command & Admin : http://localhost:8080 (LAN {get_local_lan_ip()})")
    print(f" Tailscale Serve WSS       : {PERMANENT_TAILSCALE_WSS} (HTTPS {PERMANENT_TAILSCALE_HTTPS})")
    print(" Discover endpoint         : /sad-discover")
    print(" Self-Test endpoint        : /api/self-test")
    print(" Continuous Edge-Glide + Knock Popup + Comms ACTIVE")
    print("====================================================")
    try:
        async with websockets.serve(
            handle_client,
            "0.0.0.0",
            8765,
            reuse_address=True,
            ping_interval=None,
            ping_timeout=None,
        ):
            WS_SERVER_ACTIVE = True
            await asyncio.Future()
    finally:
        SHUTTING_DOWN = True
        WS_SERVER_ACTIVE = False
        beacon_task.cancel()
        glide_task.cancel()
        if runner is not None:
            await runner.cleanup()

if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
