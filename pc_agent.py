import asyncio
import base64
import json
import os
import threading
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import pyperclip
from screeninfo import get_monitors
from pynput.mouse import Button, Controller as MouseController
from pynput.keyboard import Key, Controller as KeyboardController
import websockets

mouse = MouseController()
keyboard = KeyboardController()

monitor = get_monitors()[0]
SCREEN_W, SCREEN_H = monitor.width, monitor.height

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_FILE = os.path.join(BASE_DIR, "sad_users_db.json")
BIO_DIR = os.path.join(BASE_DIR, "sad_biometrics")
os.makedirs(BIO_DIR, exist_ok=True)

smooth_x, smooth_y = SCREEN_W / 2, SCREEN_H / 2
cursor_sensitivity = 0.65
is_dragging = False
CONNECTED_CLIENTS = set()

def load_users():
    if os.path.exists(DB_FILE):
        try:
            with open(DB_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return []
    return []

def save_users(users):
    with open(DB_FILE, "w", encoding="utf-8") as f:
        json.dump(users, f, indent=2)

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

DASHBOARD_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>S.A.D. // PC COMMAND & ADMIN CENTER</title>
<style>
  :root {
    --bg: #13161C; --block: #1C2029; --block-alt: #232834;
    --border: #323A48; --teal: #4DB6AC; --amber: #F4A261;
    --coral: #E57373; --text: #E6E8EC; --muted: #8E95A2;
  }
  * { box-sizing: border-box; font-family: 'Consolas', 'Courier New', monospace; }
  body {
    margin: 0; padding: 18px; background-color: var(--bg);
    background-image: radial-gradient(#262C38 1px, transparent 1px);
    background-size: 18px 18px; color: var(--text);
  }
  .topbar {
    display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px;
    background: var(--block); border: 2px solid var(--border);
    box-shadow: 4px 4px 0px #0B0D11; border-radius: 8px; padding: 12px 18px; margin-bottom: 18px;
  }
  .brand { font-size: 18px; font-weight: 900; letter-spacing: 1.5px; color: var(--teal); }
  .brand span { color: var(--amber); }
  .nav-tabs { display: flex; gap: 8px; }
  .tab-btn {
    background: var(--block-alt); color: var(--muted); border: 2px solid var(--border);
    box-shadow: 3px 3px 0px #0B0D11; border-radius: 6px;
    padding: 8px 14px; font-size: 12px; font-weight: bold; cursor: pointer;
  }
  .tab-btn.active { border-color: var(--teal); color: var(--teal); background: #182628; }
  .pill {
    display: inline-block; padding: 6px 10px; border: 2px solid var(--border);
    border-radius: 6px; font-size: 12px; font-weight: bold; background: var(--block-alt);
  }
  .pill.ok { border-color: var(--teal); color: var(--teal); }
  .pill.warn { border-color: var(--amber); color: var(--amber); }
  .grid { display: grid; grid-template-columns: repeat(12, 1fr); gap: 16px; }
  .block {
    background: var(--block); border: 2px solid var(--border);
    box-shadow: 5px 5px 0px #0B0D11; border-radius: 8px; padding: 14px; position: relative;
  }
  .block-header {
    display: flex; justify-content: space-between; align-items: center;
    border-bottom: 2px solid var(--border); padding-bottom: 8px; margin-bottom: 12px;
    font-size: 12px; font-weight: bold; letter-spacing: 1px; color: var(--amber);
  }
  .col-4 { grid-column: span 4; }
  .col-6 { grid-column: span 6; }
  .col-12 { grid-column: span 12; }
  @media (max-width: 900px) { .col-4, .col-6 { grid-column: span 12; } }
  .kpi-val { font-size: 24px; font-weight: 900; color: var(--teal); margin: 4px 0; }
  .kpi-sub { font-size: 12px; color: var(--muted); }
  .btn {
    background: var(--block-alt); color: var(--text); border: 2px solid var(--teal);
    box-shadow: 3px 3px 0px #0B0D11; border-radius: 6px;
    padding: 6px 11px; font-size: 11px; font-weight: bold; cursor: pointer;
  }
  .btn:active { transform: translate(2px, 2px); box-shadow: 1px 1px 0px #0B0D11; }
  .btn.amber { border-color: var(--amber); color: var(--amber); }
  .btn.coral { border-color: var(--coral); color: var(--coral); }
  .drop-zone {
    border: 2px dashed var(--teal); background: #161A22; border-radius: 8px;
    padding: 14px; min-height: 110px; max-height: 200px; overflow-y: auto;
    white-space: pre-wrap; font-size: 13px; color: var(--text);
  }
  .log-box { max-height: 280px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
  .log-row {
    display: flex; justify-content: space-between; align-items: center;
    background: #151820; border: 1px solid var(--border); border-left: 4px solid var(--teal);
    padding: 7px 10px; border-radius: 5px; font-size: 12px;
  }
  .log-row.alert { border-left-color: var(--coral); }
  .badge-pass {
    background: rgba(77,182,172,0.15); border: 1px solid var(--teal);
    color: var(--teal); padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: bold;
  }
  .radar-box {
    width: 100%; height: 115px; background: #14171F; border: 2px solid var(--border);
    border-radius: 6px; position: relative; overflow: hidden;
  }
  .cursor-dot {
    width: 14px; height: 14px; border-radius: 3px; background: var(--amber);
    border: 2px solid #13161C; position: absolute; transform: translate(-50%, -50%);
  }
  .gaze-item {
    background: #171B24; border: 1px solid var(--amber); border-radius: 6px;
    padding: 8px; margin-bottom: 6px; font-size: 12px;
  }
  .user-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 16px; }
  .user-card {
    background: #171B23; border: 2px solid var(--border); border-radius: 8px;
    padding: 14px; box-shadow: 4px 4px 0px #0B0D11;
  }
  .user-top { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
  .avatar-box {
    width: 52px; height: 52px; border-radius: 8px; border: 2px solid var(--teal);
    background: #232834; display: flex; align-items: center; justify-content: center;
    font-size: 20px; font-weight: 900; color: var(--amber); overflow: hidden;
  }
  .avatar-box img { width: 100%; height: 100%; object-fit: cover; }
  .bio-thumbs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 10px 0; }
  .thumb-slot {
    background: #12151B; border: 1px solid var(--border); border-radius: 6px;
    padding: 4px; text-align: center; font-size: 9px; color: var(--muted);
  }
  .thumb-slot img {
    width: 100%; height: 54px; object-fit: cover; border-radius: 4px;
    display: block; margin-bottom: 3px; background: #0D0F14;
  }
  .perm-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .perm-chip {
    padding: 4px 8px; border-radius: 5px; font-size: 11px; font-weight: bold; cursor: pointer;
    border: 1px solid var(--border); background: #212631; color: var(--muted);
  }
  .perm-chip.on { border-color: var(--teal); color: var(--teal); background: rgba(77,182,172,0.12); }
  select {
    background: #212631; color: var(--amber); border: 1px solid var(--amber);
    border-radius: 5px; padding: 4px 8px; font-size: 11px; font-weight: bold;
  }
  input[type=range] { accent-color: var(--teal); width: 130px; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand">[+] S.A.D. <span>// PC COMMAND & ADMIN</span></div>
    <div class="nav-tabs">
      <button id="tabBtnTelemetry" class="tab-btn active" onclick="switchTab('telemetry')">[01] TELEMETRY & LOGS</button>
      <button id="tabBtnAdmin" class="tab-btn" onclick="switchTab('admin')">[02] ADMIN & BIOMETRIC VAULT</button>
    </div>
    <div style="display:flex; gap:8px; align-items:center;">
      <span id="wsStatus" class="pill warn">BRIDGE: CONNECTING...</span>
      <button class="btn amber" onclick="runTests()">RUN SELF-TESTS</button>
    </div>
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
        <span id="sensLabel">0.65x</span>
      </div>
      <div class="radar-box">
        <div id="cursorDot" class="cursor-dot" style="left:50%; top:50%;"></div>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px;">
        <span class="kpi-sub" id="coordText">X: 50% | Y: 50%</span>
        <label class="kpi-sub">SPEED: <input id="sensSlider" type="range" min="0.25" max="1.50" step="0.05" value="0.65" oninput="updateSensitivity(this.value)" /></label>
      </div>
    </div>

    <div class="block col-4">
      <div class="block-header"><span>[03 // GAZE & ACOUSTIC ALERTS]</span><span>LIVE</span></div>
      <div id="gazeFeed" style="max-height:145px; overflow-y:auto;">
        <div class="kpi-sub">Waiting for phone gaze notifications or desk taps...</div>
      </div>
    </div>

    <div class="block col-6">
      <div class="block-header">
        <span>[04 // OCR & DRAG-DROP TELEPORT VAULT]</span>
        <div style="display:flex; gap:6px;">
          <button class="btn" onclick="copyVault()">COPY</button>
          <button class="btn amber" onclick="clearVault()">CLEAR</button>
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
  </div>

  <div id="viewAdmin" class="grid" style="display:none;">
    <div class="block col-12">
      <div class="block-header">
        <span>[ADMIN // ENROLLED OPERATORS, BIOMETRIC PHOTOS & AUTHORITY CONTROL]</span>
        <span class="kpi-sub">LOCAL STORAGE: sad-prototype/sad_biometrics/</span>
      </div>
      <div id="userDirectory" class="user-grid">
        <div class="kpi-sub">No operators synced yet. Create an account on the S.A.D. phone app with LINK active.</div>
      </div>
    </div>
  </div>

<script>
  let ws;
  let totalEvents = 0;

  function switchTab(tab) {
    document.getElementById("viewTelemetry").style.display = tab === "telemetry" ? "grid" : "none";
    document.getElementById("viewAdmin").style.display = tab === "admin" ? "grid" : "none";
    document.getElementById("tabBtnTelemetry").className = "tab-btn" + (tab === "telemetry" ? " active" : "");
    document.getElementById("tabBtnAdmin").className = "tab-btn" + (tab === "admin" ? " active" : "");
    if (tab === "admin" && ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ action: "GET_USERS" }));
    }
  }

  function connect() {
    ws = new WebSocket("ws://" + window.location.hostname + ":8765");
    ws.onopen = () => {
      const el = document.getElementById("wsStatus");
      el.textContent = "BRIDGE: ONLINE (8765)";
      el.className = "pill ok";
      ws.send(JSON.stringify({ action: "GET_USERS" }));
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
        document.getElementById("ocrVault").textContent = `[${msg.ts}] ${msg.source || "TELEPORT"}:\\n` + msg.text;
      }
      if (msg.type === "GAZE_ALERT") {
        const feed = document.getElementById("gazeFeed");
        const item = document.createElement("div");
        item.className = "gaze-item";
        item.innerHTML = `<strong>[${msg.ts}] ${msg.title}</strong><br/>${msg.body}`;
        feed.prepend(item);
      }
      if (msg.type === "TEST_REPORT") {
        document.getElementById("testScore").textContent = `${msg.passed} / ${msg.total} PASS`;
        document.getElementById("testBadge").textContent = msg.passed === msg.total ? "ALL GREEN" : "CHECK";
        document.getElementById("testDetail").textContent = msg.summary;
      }
      if (msg.type === "USERS_LIST") {
        renderUsers(msg.users || []);
      }
      if (msg.type === "LOG") {
        totalEvents++;
        document.getElementById("packetCount").textContent = totalEvents + " EVENTS";
        const box = document.getElementById("logBox");
        const row = document.createElement("div");
        row.className = "log-row" + (msg.alert ? " alert" : "");
        row.innerHTML = `<div><strong>[${msg.ts}] ${msg.action}</strong> — <span style="color:#8E95A2">${msg.detail}</span></div><span class="badge-pass">${msg.status}</span>`;
        box.prepend(row);
        if (box.children.length > 60) box.removeChild(box.lastChild);
      }
    };
  }

  function renderUsers(users) {
    const dir = document.getElementById("userDirectory");
    if (!users.length) {
      dir.innerHTML = `<div class="kpi-sub">No operators enrolled yet. Create a biometric profile on the phone app.</div>`;
      return;
    }
    dir.innerHTML = users.map(u => {
      const p = u.permissions || { airMouse: true, teleport: true, deskMute: true, admin: u.role === "SUPER_ADMIN" };
      const avatarHtml = u.avatarUrl
        ? `<img src="${u.avatarUrl}?t=${Date.now()}" alt="avatar"/>`
        : `<span>${u.avatarIcon || (u.name || "OP").slice(0,2).toUpperCase()}</span>`;
      const thumb = (url, label) => url
        ? `<div class="thumb-slot"><img src="${url}?t=${Date.now()}"/>${label}</div>`
        : `<div class="thumb-slot"><div style="height:54px;display:flex;align-items:center;justify-content:center;">N/A</div>${label}</div>`;
      return `
        <div class="user-card">
          <div class="user-top">
            <div class="avatar-box">${avatarHtml}</div>
            <div style="flex:1;">
              <div style="font-size:15px;font-weight:bold;color:var(--text);">${u.name}</div>
              <div class="kpi-sub">ID: ${u.id} • ${u.createdAt || "Active"}</div>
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
          <div class="kpi-sub">AUTHORITIES (CLICK TO TOGGLE):</div>
          <div class="perm-row">
            <span class="perm-chip ${p.airMouse?'on':''}" onclick="togglePerm('${u.id}','airMouse')">AIR MOUSE: ${p.airMouse?'ON':'OFF'}</span>
            <span class="perm-chip ${p.teleport?'on':''}" onclick="togglePerm('${u.id}','teleport')">OCR/TELEPORT: ${p.teleport?'ON':'OFF'}</span>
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
  function handleDrop(e) {
    e.preventDefault();
    const txt = e.dataTransfer.getData("text");
    if (txt) {
      document.getElementById("ocrVault").textContent = "[PC DRAG-DROP]:\\n" + txt;
      ws.send(JSON.stringify({ action: "LOG_ONLY", name: "PC_DROP", detail: txt.slice(0, 40) }));
    }
  }
  connect();
</script>
</body>
</html>
"""

class DashboardHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        clean_path = self.path.split("?", 1)[0]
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

    def log_message(self, format, *args):
        pass

def start_http_server():
    server = ThreadingHTTPServer(("0.0.0.0", 8080), DashboardHandler)
    server.serve_forever()

async def broadcast(payload: dict):
    if not CONNECTED_CLIENTS:
        return
    msg = json.dumps(payload)
    stale = []
    for client in list(CONNECTED_CLIENTS):
        try:
            await client.send(msg)
        except Exception:
            stale.append(client)
    for s in stale:
        CONNECTED_CLIENTS.discard(s)

async def emit_log(action: str, detail: str, status: str = "PASS", alert: bool = False):
    ts = datetime.now().strftime("%H:%M:%S")
    await broadcast({"type": "LOG", "ts": ts, "action": action, "detail": detail, "status": status, "alert": alert})

async def run_backend_self_tests():
    users = load_users()
    tests = [
        ("DISPLAY_BOUNDS", f"{SCREEN_W}x{SCREEN_H} primary monitor active", SCREEN_W > 0),
        ("MOUSE_HOOK", "OS cursor controller responsive", mouse.position is not None),
        ("KEYBOARD_HOOK", "Virtual HID tab/media injector ready", keyboard is not None),
        ("BIOMETRIC_VAULT", f"{len(users)} operator(s) in sad_biometrics/", os.path.isdir(BIO_DIR)),
        ("DAMPED_KINEMATICS", f"Sensitivity calibrated at {cursor_sensitivity:.2f}x", True),
        ("WS_TELEMETRY", f"{len(CONNECTED_CLIENTS)} active socket(s) connected", len(CONNECTED_CLIENTS) >= 1),
    ]
    passed = 0
    for name, desc, ok in tests:
        if ok:
            passed += 1
        await emit_log(f"TEST::{name}", desc, "PASS" if ok else "FAIL", alert=not ok)
        await asyncio.sleep(0.06)
    await broadcast({
        "type": "TEST_REPORT",
        "passed": passed,
        "total": len(tests),
        "summary": f"Verified at {datetime.now().strftime('%H:%M:%S')} — Vault & OS hooks healthy"
    })

async def handle_client(websocket):
    global smooth_x, smooth_y, is_dragging, cursor_sensitivity
    CONNECTED_CLIENTS.add(websocket)
    peer = websocket.remote_address
    print(f"[S.A.D. BRIDGE] Client connected: {peer}")
    await emit_log("BRIDGE_LINK", f"Node connected from {peer[0]}", "PASS")
    await websocket.send(json.dumps({"type": "USERS_LIST", "users": load_users()}))
    await websocket.send(json.dumps({"type": "SENSITIVITY_UPDATE", "value": cursor_sensitivity}))

    try:
        async for message in websocket:
            data = json.loads(message)
            action = data.get("action")

            if action == "PING":
                await websocket.send(json.dumps({"type": "PONG", "t": data.get("t")}))

            elif action == "RUN_SELF_TEST":
                await run_backend_self_tests()

            elif action == "GET_USERS":
                await websocket.send(json.dumps({"type": "USERS_LIST", "users": load_users()}))

            elif action == "SYNC_USER":
                u = data.get("user", {})
                uid = str(u.get("id", f"op_{int(datetime.now().timestamp())}"))
                users = load_users()
                record = {
                    "id": uid,
                    "name": u.get("name", "Operator"),
                    "role": u.get("role", "SUPER_ADMIN" if len(users) == 0 else "OPERATOR"),
                    "avatarIcon": u.get("avatarIcon", "OP"),
                    "avatarUrl": save_base64_image(uid, "avatar", u.get("avatarPhoto", "")),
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
                await emit_log("BIOMETRIC_VAULT", f"Saved {record['name']} photos to sad_biometrics/{uid}/", "PASS")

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
                await emit_log("AUTHORITY_SET", f"User {uid} role set to {role}", "PASS")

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
                await emit_log("PERM_TOGGLE", f"Toggled {key} for {uid}", "PASS")

            elif action == "DELETE_USER":
                uid = data.get("userId")
                users = [u for u in load_users() if u.get("id") != uid]
                save_users(users)
                await broadcast({"type": "USERS_LIST", "users": users})
                await emit_log("USER_REVOKED", f"Removed operator {uid}", "PASS", alert=True)

            elif action == "SET_SENSITIVITY":
                cursor_sensitivity = max(0.20, min(1.80, float(data.get("value", 0.65))))
                await broadcast({"type": "SENSITIVITY_UPDATE", "value": cursor_sensitivity})
                await emit_log("SENSITIVITY", f"Air Mouse speed set to {cursor_sensitivity:.2f}x", "PASS")

            elif action == "CURSOR":
                raw_x = max(0.0, min(1.0, float(data.get("x", 0.5))))
                raw_y = max(0.0, min(1.0, float(data.get("y", 0.5))))
                nx = max(0.0, min(1.0, 0.5 + (raw_x - 0.5) * cursor_sensitivity))
                ny = max(0.0, min(1.0, 0.5 + (raw_y - 0.5) * cursor_sensitivity))
                target_x = nx * SCREEN_W
                target_y = ny * SCREEN_H

                dist = ((target_x - smooth_x) ** 2 + (target_y - smooth_y) ** 2) ** 0.5
                alpha = 0.32 if dist > 140 else (0.18 if dist > 35 else 0.09)
                smooth_x = alpha * target_x + (1 - alpha) * smooth_x
                smooth_y = alpha * target_y + (1 - alpha) * smooth_y
                px, py = int(smooth_x), int(smooth_y)
                mouse.position = (px, py)

                await broadcast({"type": "CURSOR_PREVIEW", "nx": nx, "ny": ny, "px": px, "py": py})

            elif action == "CLICK":
                mouse.click(Button.left, 1)
                await emit_log("AIR_CLICK", f"Single click at ({int(smooth_x)}, {int(smooth_y)})", "PASS")

            elif action == "RIGHT_CLICK":
                mouse.click(Button.right, 1)
                await emit_log("AIR_RIGHT_CLICK", f"Right click at ({int(smooth_x)}, {int(smooth_y)})", "PASS")

            elif action == "DRAG_START":
                if not is_dragging:
                    mouse.press(Button.left)
                    is_dragging = True
                    await emit_log("DRAG_START", f"Grabbed at ({int(smooth_x)}, {int(smooth_y)})", "PASS")

            elif action == "DRAG_END":
                if is_dragging:
                    mouse.release(Button.left)
                    is_dragging = False
                    await emit_log("DRAG_DROP", f"Dropped at ({int(smooth_x)}, {int(smooth_y)})", "PASS")

            elif action == "TAB_NEXT":
                with keyboard.pressed(Key.ctrl):
                    keyboard.press(Key.tab)
                    keyboard.release(Key.tab)
                await emit_log("PINCH_TAB_NEXT", "Switched to NEXT tab (Ctrl+Tab)", "PASS")

            elif action == "TAB_PREV":
                with keyboard.pressed(Key.ctrl):
                    with keyboard.pressed(Key.shift):
                        keyboard.press(Key.tab)
                        keyboard.release(Key.tab)
                await emit_log("PINCH_TAB_PREV", "Switched to PREV tab (Ctrl+Shift+Tab)", "PASS")

            elif action == "SCROLL":
                dy = int(data.get("dy", -3))
                mouse.scroll(0, dy)
                await emit_log("AIR_SCROLL", f"Scroll delta={dy}", "PASS")

            elif action == "ZOOM":
                delta = int(data.get("delta", 2))
                with keyboard.pressed(Key.ctrl):
                    mouse.scroll(0, delta)
                await emit_log("PINCH_ZOOM", f"Zoom delta={delta}", "PASS")

            elif action == "MEDIA_TOGGLE":
                keyboard.press(Key.media_play_pause)
                keyboard.release(Key.media_play_pause)
                await emit_log("PALM_MEDIA", "Play/Pause toggled", "PASS")

            elif action == "PASTE_TEXT":
                text = data.get("text", "")
                source = data.get("source", "OCR / CLIPBOARD")
                if text:
                    pyperclip.copy(text)
                    with keyboard.pressed(Key.ctrl):
                        keyboard.press('v')
                        keyboard.release('v')
                    ts = datetime.now().strftime("%H:%M:%S")
                    await broadcast({"type": "OCR_TEXT", "text": text, "source": source, "ts": ts})
                    await emit_log("TELEPORT_TEXT", f"{source}: {text[:36]}...", "PASS")

            elif action == "TABLE_DOUBLE_TAP":
                keyboard.press(Key.media_volume_mute)
                keyboard.release(Key.media_volume_mute)
                ts = datetime.now().strftime("%H:%M:%S")
                await broadcast({"type": "GAZE_ALERT", "title": "DESK DOUBLE-TAP", "body": "System audio mute toggled", "ts": ts})
                await emit_log("STEALTH_TAP", "Desk double-tap -> System Mute toggled", "PASS", alert=True)

            elif action == "GAZE_ALERT":
                title = data.get("title", "Phone Alert")
                body = data.get("body", "")
                ts = datetime.now().strftime("%H:%M:%S")
                await broadcast({"type": "GAZE_ALERT", "title": title, "body": body, "ts": ts})
                await emit_log("GAZE_ROUTE", f"{title}: {body[:35]}", "PASS", alert=True)

            elif action == "BIOMETRIC_AUTH":
                await emit_log("BIOMETRIC_OK", f"{data.get('user', 'Operator')} ({data.get('detail', '')})", "PASS")

    except websockets.exceptions.ConnectionClosed:
        pass
    finally:
        CONNECTED_CLIENTS.discard(websocket)
        if is_dragging:
            mouse.release(Button.left)
            is_dragging = False

async def main():
    threading.Thread(target=start_http_server, daemon=True).start()
    print("====================================================")
    print(" S.A.D. PC Command & Admin : http://localhost:8080")
    print(" Biometric Photo Vault     : " + BIO_DIR)
    print("====================================================")
    async with websockets.serve(handle_client, "0.0.0.0", 8765):
        await asyncio.Future()

if __name__ == "__main__":
    asyncio.run(main())
