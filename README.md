# S.A.D. — Spatial Ambient Daemon

> **Team NotSoSad** | **iQOO Builders Cup — Smart Living Track**  
> Edge-AI spatial computing hub that turns a smartphone into a touchless air-mouse, biometric security gatekeeper, acoustic radar, and cross-device teleportation bridge for Windows PCs.

---

## System Architecture

1. **Edge Vision & Sensor Node (`sad-app` — React Native / Expo):**
   - Runs **MediaPipe HandLandmarker (21-point 3D skeleton)** and **FaceLandmarker** inside a hardware-accelerated WebGL visor.
   - Uses **Event-Driven Sensor Cascading** (`3 FPS` eco mode in Guard state, scaling dynamically to `20 FPS` active boost in Air Mouse mode) to save battery and reduce heat.
   - Streams normalized coordinates, gesture states, biometric snapshots, and sensor triggers over low-latency local WebSockets (`ws://<PC_IP>:8765`).

2. **PC Bridge & Command Center (`pc_agent.py` — Python + WebSockets + HTTP):**
   - Translates spatial hand coordinates into adaptive, velocity-smoothed OS cursor movements (`pynput`) and keyboard HID shortcuts.
   - Hosts a live **Bento-Block PC Command & Admin Dashboard** at `http://localhost:8080` featuring backend self-tests, live cursor radar, OCR/clipboard teleport vault, real-time audit logs, and biometric operator authority controls.

---

## Air Mouse & Touchless Gesture Controls

| Gesture / Trigger | Active Mode | PC Action | How It Works |
| :--- | :--- | :--- | :--- |
| **1 Finger (Index Extended)** | `02 AIR MOUSE` | **Move Cursor** | Mirrors index fingertip (`Landmark 8`) across the inner active zone (`0.18-0.82`) with adaptive EMA smoothing (`0.35x`, `0.65x`, `1.10x`). |
| **Quick Thumb + Index Pinch** | `02 AIR MOUSE` | **Left Click** | Freezes cursor coordinates at pinch onset so bending the finger does not shift the pointer off target (`700ms` cooldown). |
| **Thumb + Index Pinch + Swipe Left/Right** | `02 AIR MOUSE` | **Switch Browser Tabs** | Holding pinch and sliding horizontally (`dx > +-0.09`) triggers `Ctrl+Tab` (Next Tab) or `Ctrl+Shift+Tab` (Previous Tab). |
| **Thumb + Index Pinch & Hold (`>550ms`)** | `02 AIR MOUSE` | **Drag & Drop** | Locks left mouse button (`DRAG_START`) to move windows or files and releases (`DRAG_DROP`) when fingers open. |
| **Thumb + Pinky Pinch** | `02 AIR MOUSE` | **Right Click** | Opens the context menu cleanly without interfering with index-finger actions. |
| **5 Fingers Open Palm (`700ms`)** | `02 AIR MOUSE` | **Play / Pause Media** | Toggles system media playback (`Key.media_play_pause`). |
| **Desk Double-Tap** | `ANY MODE` | **Stealth Mute Toggle** | Accelerometer Z-axis detects two sharp taps on the table within `500ms` to mute/unmute PC audio. |
| **Flick-Up Card / Fist-to-Palm** | `03 TELEPORT` | **OCR & Clipboard Paste** | Sends scanned OCR text or phone clipboard directly to PC clipboard + `Ctrl+V` and logs it in the PC Teleport Vault. |
| **Hands-Free Voice Commands** | `ANY MODE` | **Mode & Tab Control** | Continuous listener responds to *"Switch PC"*, *"Guard Mode"*, *"Teleport"*, *"Click"*, *"Next Tab"*, and *"Previous Tab"*. |

---

## Security & Smart Living Modules

- **Dual-State Spatial Biometrics:** Enrolls operator profiles with **Face (With Glasses)**, **Face (Bare / Without Glasses)**, **Left Index Phalanx Ratios**, and **Right Index Phalanx Ratios**, syncing PNG snapshots to the PC Admin Vault.
- **Shoulder-Surfing & Away-Lock Shield:** Freezes the phone display behind a frosted privacy shutter if the user steps away or a second face peeks from behind.
- **ANC Headphone Sound Radar:** Monitors local microphone decibel spikes (door knocks / doorbells) on-device without cloud uploads and forwards alerts to the PC HUD.
- **Gaze-Driven Notification Routing:** Routes incoming phone alerts silently to the PC dashboard when the user is looking at their laptop.

---

## Local Setup & Quick Start

### 1. Start PC Bridge & Admin Dashboard

    cd sad-prototype
    .\venv\Scripts\Activate.ps1
    python pc_agent.py

- **PC Command & Admin Dashboard:** `http://localhost:8080`
- **WebSocket Bridge:** `ws://0.0.0.0:8765`

### 2. Start Mobile Edge App (`sad-app`)

    cd sad-prototype\sad-app
    npx expo start --clear

Scan the QR code in **Expo Go**, enter your PC's local `IPv4:8765` in the top bar, and tap **`LINK`**.

Build by "Ammar"
