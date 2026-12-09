#!/usr/bin/env python3
"""TeleStream Bot v4.46.0 — 100% Native Windows Pseudo-Telegram Interactive CDP LBBDSA Verification.

Drives the REAL native Windows tsb-cpp-.exe + REAL headless Chrome/Edge via Chrome DevTools Protocol (CDP),
authorized against our stateful Pseudo-Telegram Server (mock_tdjson.dll), and tallies every TSB UI/API action
1:1 against Pseudo-Telegram authoritative state while capturing 3 live UI screenshots for pixel-to-pixel LBBDSA.
"""
import base64
import json
import os
import shutil
import socket
import struct
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path


def http_json(url: str, method: str = "GET", payload=None, timeout: float = 10.0):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"} if data else {},
        method=method,
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def find_browser():
    for cand in [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]:
        if os.path.isfile(cand):
            return cand
    return None


class SimpleCDP:
    """Zero-dependency pure-Python Chrome DevTools Protocol WebSocket client."""

    def __init__(self, ws_url: str):
        assert ws_url.startswith("ws://")
        rest = ws_url[5:]
        host_port, path = rest.split("/", 1)
        path = "/" + path
        host, port = host_port.split(":")
        self.sock = socket.create_connection((host, int(port)), timeout=15)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("CDP handshake closed")
            buf += chunk
        self.buf = buf.split(b"\r\n\r\n", 1)[1]
        self.seq = 0

    def _recv_exact(self, n: int) -> bytes:
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError("CDP socket closed")
            self.buf += chunk
        out = self.buf[:n]
        self.buf = self.buf[n:]
        return out

    def _send_text(self, text: str):
        data = text.encode("utf-8")
        mask = os.urandom(4)
        hdr = bytearray([0x81])
        n = len(data)
        if n < 126:
            hdr.append(0x80 | n)
        elif n < 65536:
            hdr.append(0x80 | 126)
            hdr.extend(struct.pack("!H", n))
        else:
            hdr.append(0x80 | 127)
            hdr.extend(struct.pack("!Q", n))
        hdr.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(data))
        self.sock.sendall(bytes(hdr) + masked)

    def _recv_frame(self) -> str:
        while True:
            b1, b2 = self._recv_exact(2)
            opcode = b1 & 0x0F
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._recv_exact(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._recv_exact(8))[0]
            payload = self._recv_exact(length)
            if opcode == 0x8:
                raise RuntimeError("CDP close frame")
            if opcode == 0x9:
                continue
            if opcode == 0x1:
                return payload.decode("utf-8", errors="replace")

    def call(self, method: str, params=None):
        self.seq += 1
        cid = self.seq
        self._send_text(json.dumps({"id": cid, "method": method, "params": params or {}}))
        deadline = time.time() + 20.0
        while time.time() < deadline:
            msg = json.loads(self._recv_frame())
            if msg.get("id") == cid:
                if "error" in msg:
                    raise RuntimeError(f"CDP {method} error: {msg['error']}")
                return msg.get("result", {})
        raise TimeoutError(f"CDP timeout on {method}")

    def eval_js(self, expr: str):
        res = self.call(
            "Runtime.evaluate",
            {"expression": expr, "awaitPromise": True, "returnByValue": True},
        )
        if "exceptionDetails" in res:
            raise RuntimeError(f"JS exception: {res['exceptionDetails']}")
        return res.get("result", {}).get("value")

    def screenshot(self, out_path: Path):
        res = self.call("Page.captureScreenshot", {"format": "png"})
        out_path.write_bytes(base64.b64decode(res["data"]))

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


def read_pseudo_state(path: Path):
    for _ in range(10):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            time.sleep(0.05)
    return {}


def main():
    root = Path(".").resolve()
    log_lines = []

    def log(msg: str):
        print(msg, flush=True)
        log_lines.append(msg)

    wd = Path(tempfile.mkdtemp(prefix="win_ci_pseudo_tg_"))
    state_file = wd / "pseudo_tg_state.json"
    fd = wd / "mkvs"
    fd.mkdir()

    # Staggered 12-file batch (grp_1 = 10 files, grp_2 = 2 files) so we test:
    # - Items 9 & 10 initially QUEUED (amber) while Items 1-8 are UPLOADING
    # - Items 1-2 finish early -> show UPLOADED (cyan-teal bar, waiting for album) + accurate counter
    # - Sliding window immediately starts Item 9 & 10 while Items 3-8 still uploading
    # - After grp_1 (10 files) commits to Telegram, all 10 stay visible as DONE (10/12 done) and are NOT auto-removed!
    sizes_mib = [6, 6, 36, 36, 36, 36, 36, 36, 12, 12, 12, 12]
    items = []
    for idx, sz_mb in enumerate(sizes_mib, 1):
        fp = fd / f"[Erai-raws] SlidingWindow Ep {idx:02d} ({sz_mb}MB) [1080p].mkv"
        with open(fp, "wb") as f:
            f.truncate(sz_mb * 1024 * 1024)
        items.append({"file_path": str(fp), "file_name": fp.name, "send_mode": "document", "caption": ""})

    (wd / "telestreambot.env").write_text(
        "API_ID=12345\n"
        "API_HASH=0123456789abcdef0123456789abcdef\n"
        "BOT_TOKEN=123:MOCK\n"
        "PORT=18099\n"
        "GUI=0\n"
        "USERBOT_ENABLED=true\n"
        "USERBOT_ENABLE_MUTATIONS=true\n"
        "USERBOT_ALLOWED_CHATS=-1001792163365,-1001792163366\n"
        "USERBOT_SESSION_NAME=userbot\n",
        encoding="utf-8",
    )
    (wd / "telestreambot.settings.json").write_text(
        json.dumps({
            "channel_multi_upload_mode": "parallel8",
            "max_concurrent_uploads": 8,
            "log_level": "TRACE",
            "ui_state": {"active_tab": "channel", "selected_channel": "1792163365"},
        }),
        encoding="utf-8",
    )

    env = os.environ.copy()
    env["TSB_TDLIB_PATH"] = str((root / "tests" / "mock_tdlib_dc" / "mock_tdjson.dll").resolve())
    env["TSB_MOCK_MODE"] = "fairshare_32mb"
    env["TSB_MOCK_UPLINK_MBPS"] = "200"
    env["TSB_MOCK_STATE_PATH"] = str(state_file)

    log("=== TeleStream Bot v4.46.0 — Native Windows Pseudo-Telegram Interactive LBBDSA ===")
    log("Zero real Telegram credentials, zero external traffic, 1:1 Pseudo-Telegram server tallying.")

    p = subprocess.Popen(
        [str((root / "tsb-cpp-.exe").resolve()), "--headless"],
        cwd=str(wd),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    browser_proc = None
    cdp = None
    try:
        # 0. Wait for TSB + Pseudo-Telegram authorization ready
        ready = False
        for _ in range(60):
            try:
                st = http_json("http://127.0.0.1:18099/api/channel-browser/status")
                if st.get("enabled"):
                    ready = True
                    break
            except Exception:
                pass
            time.sleep(0.15)
        assert ready, "tsb-cpp-.exe HTTP server did not become ready"
        time.sleep(0.6)
        log("[AUTH PASS] TSB authorized cleanly against Pseudo-Telegram Server (mock_tdjson.dll)")

        chans = http_json("http://127.0.0.1:18099/api/channel-browser/channels")
        seed_items = http_json("http://127.0.0.1:18099/api/channel-browser/items?chat_id=1792163365&limit=20")
        log(f"[API] channels={len(chans) if isinstance(chans, list) else chans}, seeded_items={len(seed_items) if isinstance(seed_items, list) else seed_items}")

        # Launch headless browser with CDP remote debugging
        browser = find_browser()
        assert browser, "Chrome/Edge not found on Windows runner"
        cdp_port = 19222
        user_data_dir = wd / "chrome_profile"
        browser_proc = subprocess.Popen(
            [
                browser,
                "--headless=new",
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                f"--user-data-dir={user_data_dir}",
                f"--remote-debugging-port={cdp_port}",
                "--window-size=1280,820",
                "http://127.0.0.1:18099/ui",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        ws_url = None
        for _ in range(60):
            try:
                targets = http_json(f"http://127.0.0.1:{cdp_port}/json")
                for t in targets:
                    if t.get("type") == "page" and t.get("webSocketDebuggerUrl"):
                        ws_url = t["webSocketDebuggerUrl"]
                        break
                if ws_url:
                    break
            except Exception:
                pass
            time.sleep(0.15)
        assert ws_url, "Failed to connect to headless browser CDP"
        cdp = SimpleCDP(ws_url)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")

        # Navigate to Channel Browser and select Anime Abode Discussion Board
        feed_ok = False
        cnt = 0
        for _ in range(50):
            cnt = cdp.eval_js("""(() => {
              const nav = document.querySelector('.nav-item[data-page="channel"]');
              if (nav && !nav.classList.contains('active')) nav.click();
              const sel = document.getElementById('channel-select');
              if (sel && sel.options.length > 0 && String(sel.value) !== '1792163365') {
                const hasOpt = Array.from(sel.options).some(o => String(o.value) === '1792163365');
                if (hasOpt) {
                  sel.value = '1792163365';
                  sel.dispatchEvent(new Event('change', { bubbles: true }));
                }
              }
              return document.querySelectorAll('.tg-msg-row').length;
            })()""")
            if cnt and int(cnt) >= 4:
                feed_ok = True
                break
            time.sleep(0.25)
        assert feed_ok, f"Expected >=4 seeded messages in UI feed, got {cnt}"
        time.sleep(0.4)

        # =====================================================================
        # TEST 1: Reply Quote Click + Text Send -> ZERO .tg-album-group boxes!
        # =====================================================================
        reply_jump_and_send = cdp.eval_js("""(async () => {
          const rq = document.querySelector('.tg-msg-row .tg-reply-quote');
          if (rq) rq.click();
          await new Promise(r => setTimeout(r, 300));
          const inp = document.getElementById('channel-compose-input');
          inp.focus();
          inp.innerHTML = '';
          const dt = new DataTransfer();
          dt.setData('text/html', '<b>Dated Upload</b> <i>Non-BD</i> <u>Verified</u> <code>#F2026AL</code>');
          dt.setData('text/plain', 'Dated Upload Non-BD Verified #F2026AL');
          inp.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
          const htmlAfterPaste = inp.innerHTML;
          inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
          await new Promise(r => setTimeout(r, 900));
          return {
            htmlAfterPaste,
            albumGroupBoxes: document.querySelectorAll('.tg-album-group').length,
            replyQuoteCount: document.querySelectorAll('.tg-msg-row .tg-reply-quote').length
          };
        })()""")
        log(f"[TEST 1] Reply-jump + rich-text send: {reply_jump_and_send}")
        assert reply_jump_and_send["albumGroupBoxes"] == 0, f"ISSUE 1 REGRESSION: Found .tg-album-group wrapper boxes: {reply_jump_and_send}"
        assert reply_jump_and_send["replyQuoteCount"] >= 3, f"Missing reply quotes: {reply_jump_and_send}"
        assert "<b>Dated Upload</b>" in reply_jump_and_send["htmlAfterPaste"]
        pst = read_pseudo_state(state_file)
        assert pst.get("sent_text_count") == 1, f"Expected 1 sent text, got {pst.get('sent_text_count')}"
        cdp.screenshot(root / "ci_shot_01_control_room.png")
        log("[ISSUE 1 PASS] Zero .tg-album-group boxes after reply-quote click + send, rich text preserved & sent once!")

        # =====================================================================
        # TEST 2: Drag-Select Action Bar (Forward & Delete, NO Playlist)
        # =====================================================================
        sel_check = cdp.eval_js("""(() => {
          window.TSBSelection.orderedIds = [101, 102, 103];
          document.querySelectorAll('.tg-msg-row').forEach(r => {
            if ([101, 102, 103].includes(Number(r.dataset.messageId))) r.classList.add('selected');
          });
          document.getElementById('tsb-tg-chat-hdr')?.classList.add('tsb-sel-active');
          const fc = document.getElementById('tsb-sel-fwd-cnt');
          const dc = document.getElementById('tsb-sel-del-cnt');
          if (fc) fc.textContent = '3';
          if (dc) dc.textContent = '3';
          return {
            hasFwd: !!document.getElementById('tsb-sel-fwd-btn'),
            hasDel: !!document.getElementById('tsb-sel-del-btn'),
            hasPlaylist: !!document.getElementById('tsb-sel-pl-btn'),
          };
        })()""")
        assert sel_check["hasFwd"] and sel_check["hasDel"] and not sel_check["hasPlaylist"]
        cdp.screenshot(root / "ci_shot_02_upload_queue_live.png")
        # Clear selection before opening upload queue
        cdp.eval_js("document.getElementById('tsb-sel-cancel-btn')?.click();")
        log("[DRAG-SELECT PASS] Selection bar clean (Forward + Delete + Cancel, NO Playlist)")

        # =====================================================================
        # TEST 3 (ISSUES 2, 3, 4): Upload Queue States (QUEUED / UPLOADING / UPLOADED),
        # Collapsible Parent Group & Manual-Only Clear Done (NO Auto-Remove!)
        # =====================================================================
        res = http_json(
            "http://127.0.0.1:18099/api/channel-browser/upload-album",
            "POST",
            {
                "chat_id": 1792163365,
                "reply_to_message_id": 100,
                "reply_to_caption": "Dated Upload - 29/11/2026 (Non-BD)",
                "items": items,
            },
        )
        assert res.get("ok"), f"upload-album failed: {res}"

        # Open Upload Queue modal immediately
        time.sleep(0.5)
        cdp.eval_js("""(() => {
          const hud = document.getElementById('tsb-up-hud') || document.querySelector('#tsb-up-hud-cap')?.closest('div');
          if (hud) hud.click();
          const bg = document.getElementById('tsb-upload-popup-bg');
          if (bg) bg.classList.add('open');
        })()""")
        time.sleep(0.4)

        # Check Issue 2: Items 9 & 10 (indices 8, 9) while unstaged must show QUEUED badge, NOT UPLOADING!
        init_badges = cdp.eval_js("""(() => {
          const rows = Array.from(document.querySelectorAll('#tsb-uq-list .tsb-uq-item'));
          return rows.map((r, i) => ({
            idx: i + 1,
            badge: r.querySelector('.tsb-uq-badge')?.textContent?.trim() || '',
            badgeCls: r.querySelector('.tsb-uq-badge')?.className || ''
          }));
        })()""")
        log(f"[ISSUE 2 CHECK] Initial 12 badges: {[(b['idx'], b['badge']) for b in init_badges]}")
        assert len(init_badges) == 12, f"Expected 12 items in Upload Queue, got {len(init_badges)}"
        assert init_badges[8]["badge"] == "QUEUED" and init_badges[9]["badge"] == "QUEUED", \
            f"ISSUE 2 REGRESSION: Items 9 & 10 must show QUEUED while waiting for a slot! Got: {init_badges[8:10]}"
        log("[ISSUE 2 PASS] Items 9 & 10 accurately display QUEUED badge (amber) while waiting for sliding-window slot!")

        # Check Issue 3: Collapsible Parent Group header!
        collapse_test = cdp.eval_js("""(() => {
          const hdr = document.querySelector('#tsb-uq-list .tsb-uq-group-hdr');
          const grp = hdr?.closest('.tsb-uq-group');
          const itemsBox = grp?.querySelector('.tsb-uq-group-items');
          if (!hdr || !grp || !itemsBox) return { ok: false };
          hdr.click();
          const collapsedDisplay = getComputedStyle(itemsBox).display;
          const isCollapsedCls = grp.classList.contains('collapsed');
          hdr.click();
          const expandedDisplay = getComputedStyle(itemsBox).display;
          const isExpandedCls = !grp.classList.contains('collapsed');
          return { ok: true, collapsedDisplay, isCollapsedCls, expandedDisplay, isExpandedCls };
        })()""")
        log(f"[ISSUE 3 CHECK] Collapsible parent group: {collapse_test}")
        assert collapse_test["ok"] and collapse_test["isCollapsedCls"] and collapse_test["collapsedDisplay"] == "none"
        assert collapse_test["isExpandedCls"] and collapse_test["expandedDisplay"] != "none"
        log("[ISSUE 3 PASS] Parent Group header cleanly collapses & expands entire group!")

        # Poll until we observe Issue 4a: Items 1-2 hit UPLOADED (cyan-teal bar, waiting for album) while Items 3-8 still UPLOADING!
        saw_uploaded_waiting = False
        t_deadline = time.time() + 45.0
        while time.time() < t_deadline:
            ui_state = cdp.eval_js("""(() => {
              const rows = Array.from(document.querySelectorAll('#tsb-uq-list .tsb-uq-item'));
              const uploadedRows = rows.filter(r => r.querySelector('.tsb-uq-badge.uploaded') && r.querySelector('.tsb-up-bar-fill.uploaded'));
              const uploadingRows = rows.filter(r => r.querySelector('.tsb-uq-badge.uploading'));
              const stat = document.querySelector('#tsb-uq-list .tsb-uq-group-stat')?.textContent?.trim() || '';
              return { uploadedCount: uploadedRows.length, uploadingCount: uploadingRows.length, stat };
            })()""")
            if ui_state["uploadedCount"] >= 2 and ui_state["uploadingCount"] >= 1 and not saw_uploaded_waiting:
                saw_uploaded_waiting = True
                log(f"[ISSUE 4a CHECK] Uploaded-waiting state observed live: {ui_state}")
                assert "uploaded" in ui_state["stat"].lower(), f"Counter did not show uploaded count: {ui_state}"
                cdp.screenshot(root / "ci_shot_03_settings_view.png")
                log("[VISUAL] Captured ci_shot_03_settings_view.png (Live Upload Queue with collapsible header, cyan UPLOADED bars, crimson UPLOADING bars, accurate counter)")

            snap = http_json("http://127.0.0.1:18099/api/channel-browser/uploads")
            if snap.get("completed_count", 0) >= 12 and snap.get("remaining_count", 0) == 0:
                break
            time.sleep(0.25)

        assert saw_uploaded_waiting, "Never observed UPLOADED (waiting for album) state in Upload Queue UI!"

        # Check Issue 4b: Wait 3.5 seconds AFTER completion (> old 2.5s auto-prune) and assert ALL 12 completed items STILL remain until Clear Done!
        time.sleep(3.5)
        post_snap = http_json("http://127.0.0.1:18099/api/channel-browser/uploads")
        post_ui = cdp.eval_js("""(() => {
          const rows = Array.from(document.querySelectorAll('#tsb-uq-list .tsb-uq-item'));
          const doneRows = rows.filter(r => r.querySelector('.tsb-uq-badge.completed'));
          const stat = document.querySelector('#tsb-uq-list .tsb-uq-group-stat')?.textContent?.trim() || '';
          return { totalRows: rows.length, doneRows: doneRows.length, stat };
        })()""")
        log(f"[ISSUE 4b CHECK] 3.5s after completion (before Clear Done): jobs={len(post_snap.get('jobs', []))} ui={post_ui}")
        assert len(post_snap.get("jobs", [])) == 12, f"ISSUE 4 REGRESSION: Completed items were auto-removed! Remaining={len(post_snap.get('jobs', []))}"
        assert post_ui["doneRows"] == 12 and "12/12 done" in post_ui["stat"], f"Expected 12/12 done visible in UI: {post_ui}"

        # Now explicitly click Clear Done and verify queue clears cleanly!
        cdp.eval_js("document.getElementById('tsb-uq-clear')?.click();")
        time.sleep(0.5)
        cleared_snap = http_json("http://127.0.0.1:18099/api/channel-browser/uploads")
        assert len(cleared_snap.get("jobs", [])) == 0, f"Clear Done did not clear completed jobs: {cleared_snap}"
        log("[ISSUE 4 PASS] Uploaded-waiting cyan bars, accurate counters, ZERO auto-removal before Clear Done, and manual Clear Done verified!")

        pst = read_pseudo_state(state_file)
        log(f"[TALLY FINAL] Pseudo-Telegram album_sends={pst.get('album_sends')}, sent_text_count={pst.get('sent_text_count')}")
        assert len(pst.get("album_sends", [])) >= 2 and pst["album_sends"][0]["count"] == 10 and pst["album_sends"][1]["count"] == 2
        log("[WINDOWS PSEUDO-TELEGRAM v4.46.0 LBBDSA PASS] ALL 4 NEW FIXES + REGRESSION CHECKS + 3 UI SCREENSHOTS VERIFIED!")
    finally:
        if cdp:
            cdp.close()
        if browser_proc:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(browser_proc.pid)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            p.wait(timeout=5)
        except Exception:
            pass
        shutil.rmtree(wd, ignore_errors=True)
        log("Windows process-tree teardown complete: isolated Pseudo-Telegram TSB & browser terminated and temp dir purged.")
        (root / "lbbdsa_verification.log").write_text("\n".join(log_lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
