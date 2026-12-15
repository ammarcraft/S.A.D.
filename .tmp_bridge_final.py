import asyncio, json, os, re, subprocess, sys, time, urllib.request
import websockets

env = os.environ.copy()
env["SAD_DISABLE_AUTO_TUNNEL"] = "1"
proc = subprocess.Popen([sys.executable, "pc_agent.py"], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
try:
    ready = False
    for _ in range(30):
        try:
            with urllib.request.urlopen("http://127.0.0.1:8080/sad-discover", timeout=1) as r:
                if r.status == 200:
                    ready = True
                    break
        except Exception:
            time.sleep(0.25)
    assert ready, "HTTP 8080 failed to start"

    # Check ANSI escape stripping on sample localhost.run line
    ansi_re = re.compile(r"\x1b\[[0-9;]*[mK]", re.I)
    url_re = re.compile(r"https?://[a-zA-Z0-9._-]+\.(?:lhr\.life|trycloudflare\.com)(?::\d+)?", re.I)
    sample = "tunneled with tls termination, \x1b[32mhttps://abc123def.lhr.life\x1b[0m"
    m = url_re.search(ansi_re.sub("", sample))
    assert m and m.group(0) == "https://abc123def.lhr.life", f"Bad parse: {m}"

    with urllib.request.urlopen("http://127.0.0.1:8080/api/self-test", timeout=3) as r:
        st = json.loads(r.read().decode())

    def post_cmd(payload):
        req = urllib.request.Request(
            "http://127.0.0.1:8080/api/cmd",
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=3) as r:
            return json.loads(r.read().decode())

    r_ping = post_cmd({"type": "PING", "ts": 556677})
    r_click = post_cmd({"action": "CLICK"})
    r_alert = post_cmd({"action": "GUARD_ALERT", "title": "VERIFY", "body": "HTTPS fallback OK"})
    with urllib.request.urlopen("http://127.0.0.1:8080/api/state?since=0", timeout=3) as r:
        state_res = json.loads(r.read().decode())

    async def ws_dual():
        ok1, ok2 = False, False
        async with websockets.connect("ws://127.0.0.1:8765") as w1:
            await w1.send(json.dumps({"type": "PING", "ts": 10}))
            for _ in range(10):
                d = json.loads(await asyncio.wait_for(w1.recv(), timeout=2))
                if d.get("type") == "PONG" and d.get("ts") == 10:
                    ok1 = True
                    break
        async with websockets.connect("ws://127.0.0.1:8080/ws") as w2:
            await w2.send(json.dumps({"type": "PING", "ts": 20}))
            await w2.send(json.dumps({"action": "R_CLICK"}))
            got_p, got_a = False, False
            for _ in range(12):
                d = json.loads(await asyncio.wait_for(w2.recv(), timeout=2))
                if d.get("type") == "PONG" and d.get("ts") == 20:
                    got_p = True
                if d.get("type") == "ACK" and d.get("action") == "R_CLICK":
                    got_a = True
                if got_p and got_a:
                    ok2 = True
                    break
        return ok1, ok2

    ok_8765, ok_8080 = asyncio.run(ws_dual())
    print("FINAL_BRIDGE_CHECK", json.dumps({
        "ansi_url_parse": m.group(0),
        "self_test": st.get("summary"),
        "http_ping": any(x.get("type") == "PONG" for x in r_ping.get("replies", [])),
        "http_click": any(x.get("action") == "CLICK" for x in r_click.get("replies", [])),
        "http_alert": any(x.get("type") == "ACK" for x in r_alert.get("replies", [])),
        "state_status": state_res.get("status"),
        "state_events": len(state_res.get("events", [])),
        "ws_8765": ok_8765,
        "ws_8080_ws": ok_8080,
    }))
    assert st.get("passed") == st.get("total")
    assert ok_8765 and ok_8080 and state_res.get("status") == "ONLINE"
finally:
    proc.terminate()
    try:
        proc.wait(timeout=4)
    except Exception:
        proc.kill()
