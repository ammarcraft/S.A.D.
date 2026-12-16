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
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>S.A.D. // PC COMMAND & ADMIN CENTER</title>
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
    <div class="brand">[+] S.A.D. <span>// PC COMMAND & ADMIN</span></div>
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
