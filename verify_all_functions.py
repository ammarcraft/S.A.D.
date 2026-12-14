import asyncio
import json
import os
import subprocess
import sys
import time
import urllib.request

import websockets

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PC_AGENT = os.path.join(BASE_DIR, "pc_agent.py")


def http_get_json(url: str):
    with urllib.request.urlopen(url, timeout=5) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def http_get_status(url: str):
    with urllib.request.urlopen(url, timeout=5) as resp:
        return resp.status, len(resp.read())


async def drain_initial_handshake(ws):
    deadline = time.monotonic() + 1.5
    while time.monotonic() < deadline:
        try:
            await asyncio.wait_for(ws.recv(), timeout=0.2)
        except asyncio.TimeoutError:
            break


async def wait_for_ack(ws, expected_types, expected_action=None, timeout=2.5):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        rem = max(0.05, deadline - time.monotonic())
        raw = await asyncio.wait_for(ws.recv(), timeout=rem)
        msg = json.loads(raw)
        mtype = msg.get("type")
        if mtype in expected_types:
            if mtype == "ACK" and expected_action and msg.get("action") != expected_action:
                continue
            return msg
    raise TimeoutError(f"Timed out waiting for {expected_types} action={expected_action}")


async def run_ws_end_to_end():
    start_ts = time.monotonic()
    disconnects = 0

    packets = []
    specs = [
        ("AIR_MOUSE_MOVE", {"action": "AIR_MOUSE_MOVE", "x": 0.52, "y": 0.48}, {"CURSOR_PREVIEW"}),
        ("CLICK", {"action": "CLICK"}, {"ACK"}),
        ("R_CLICK", {"action": "R_CLICK"}, {"ACK"}),
        ("MEDIA_TOGGLE", {"action": "MEDIA_TOGGLE"}, {"ACK"}),
        ("TELEPORT_TEXT", {"action": "TELEPORT_TEXT", "text": "SAD E2E Beam", "source": "E2E", "noKeystroke": True}, {"ACK", "OCR_TEXT"}),
        ("GUARD_ALERT", {"action": "GUARD_ALERT", "title": "E2E Shield", "body": "Test alert"}, {"ACK", "GAZE_ALERT"}),
        ("PING", {"type": "PING", "ts": 0}, {"PONG"}),
    ]
    for i in range(100):
        name, payload, exp = specs[i % len(specs)]
        pkt = dict(payload)
        if name == "AIR_MOUSE_MOVE":
            pkt["x"] = round(0.35 + ((i % 20) / 50.0), 3)
            pkt["y"] = round(0.35 + ((i % 15) / 50.0), 3)
        elif name == "PING":
            pkt["ts"] = int(time.time() * 1000)
        packets.append((name, pkt, exp))

    counts = {name: {"sent": 0, "ack": 0} for name, _, _ in specs}

    try:
        async with websockets.connect(
            "ws://127.0.0.1:8765", ping_interval=None, ping_timeout=None
        ) as ws:
            await drain_initial_handshake(ws)

            # Space 100 packets cleanly across a continuous 10.0-second live session
            for idx, (name, pkt, exp_types) in enumerate(packets):
                counts[name]["sent"] += 1
                await ws.send(json.dumps(pkt))
                await wait_for_ack(
                    ws,
                    exp_types,
                    expected_action=pkt.get("action") if exp_types == {"ACK"} else None,
                    timeout=3.0,
                )
                counts[name]["ack"] += 1
                target_elapsed = ((idx + 1) / len(packets)) * 10.0
                actual_elapsed = time.monotonic() - start_ts
                if actual_elapsed < target_elapsed:
                    await asyncio.sleep(target_elapsed - actual_elapsed)

            elapsed = time.monotonic() - start_ts
            if elapsed < 10.0:
                await asyncio.sleep(10.0 - elapsed)
    except websockets.exceptions.ConnectionClosed:
        disconnects += 1
        raise

    total_hold = time.monotonic() - start_ts
    return total_hold, disconnects, counts


def main():
    proc = subprocess.Popen(
        [sys.executable, PC_AGENT],
        cwd=BASE_DIR,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        # Wait for ports 8080 & 8765
        http_status = None
        http_bytes = 0
        self_test = None
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                raise RuntimeError(f"pc_agent.py exited early with code {proc.returncode}")
            try:
                http_status, http_bytes = http_get_status("http://localhost:8080/")
                _, self_test = http_get_json("http://localhost:8080/api/self-test")
                if http_status == 200 and self_test and self_test.get("passed") == 6:
                    break
            except Exception:
                time.sleep(0.3)

        if http_status != 200:
            raise AssertionError(f"HTTP / returned {http_status}")
        if not self_test or self_test.get("passed") != 6 or self_test.get("total") != 6:
            raise AssertionError(f"/api/self-test failed: {self_test}")

        total_hold, disconnects, counts = asyncio.run(run_ws_end_to_end())
        total_sent = sum(v["sent"] for v in counts.values())
        total_ack = sum(v["ack"] for v in counts.values())

        assert disconnects == 0, f"Expected 0 disconnects, got {disconnects}"
        assert total_sent == 100 and total_ack == 100, f"Ack mismatch: {total_ack}/{total_sent}"

        print("\n=== S.A.D. AUTOMATED E2E VERIFICATION REPORT ===")
        print(f"{'CHECK / FUNCTION':<26} | {'RESULT':<14} | {'DETAIL'}")
        print("-" * 74)
        print(f"{'HTTP GET /':<26} | {'PASS (200)':<14} | {http_bytes} bytes served")
        st_badge = f"PASS ({self_test['passed']}/{self_test['total']})"
        print(f"{'HTTP GET /api/self-test':<26} | {st_badge:<14} | {self_test.get('summary')}")
        print(f"{'WS 10s Stability Hold':<26} | {'PASS':<14} | {total_hold:.2f}s continuous, {disconnects} disconnects")
        for name, stat in counts.items():
            ok = stat["sent"] == stat["ack"]
            res_str = "PASS" if ok else "FAIL"
            print(f"{'WS ' + name:<26} | {res_str:<14} | {stat['ack']}/{stat['sent']} packets acknowledged")
        print("-" * 74)
        print(f"{'TOTAL WS THROUGHPUT':<26} | {'100% PASS':<14} | {total_ack}/{total_sent} ACKs | 0 disconnects\n")
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    main()
