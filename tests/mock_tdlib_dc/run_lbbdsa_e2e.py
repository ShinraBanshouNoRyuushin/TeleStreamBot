#!/usr/bin/env python3
"""
TeleStream Bot — Dual-System LBBDSA End-to-End Mock-DC Verification Harness
Runs REAL compiled `tsb_linux` against drop-in Mock `libmock_tdjson.so` simulating Telegram DC4:
  Scenario 1 (stock_greedy):   Reproduces stock TDLib 4 MiB greedy 1-file-at-a-time cap (~13.3 MB/s)
  Scenario 2 (fairshare_32mb): Verifies Option A 32 MiB Fair-Share (8 equal-speed files, 200 Mbps saturation,
                               strict Batch-of-8 barrier, 0 resets, clean JSONL shutdown) + Chromium UI screenshots!
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TSB_BIN = ROOT / "tsb_linux"
MOCK_SO = ROOT / "tests" / "mock_tdlib_dc" / "libmock_tdjson.so"
OUT_SHOTS = Path("/working_dir/c_1c36633b09553b55/work/lbbdsa_shots")
OUT_SHOTS.mkdir(parents=True, exist_ok=True)


def http_json(url, method="GET", payload=None, timeout=5.0):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def capture_upload_queue_screenshot(port: int, out_png: Path, title_note: str):
    helper = ROOT / "tests" / "mock_tdlib_dc" / "capture_qt_shot.py"
    subprocess.run([sys.executable, str(helper), str(port), str(out_png)], check=True, timeout=15)
    assert out_png.exists() and out_png.stat().st_size > 5000, f"Screenshot missing/empty: {out_png}"
    print(f"  [VISUAL] Captured live Control Room QtWebEngine screenshot -> {out_png} ({out_png.stat().st_size} bytes) [{title_note}]")

def run_scenario(mode: str, port: int, shot_name: str):
    print(f"\n==================== LBBDSA SCENARIO: {mode} ====================")
    work_dir = Path(tempfile.mkdtemp(prefix=f"tsb_run_{mode}_"))
    files_dir = work_dir / "dummy_mkvs"
    files_dir.mkdir(parents=True, exist_ok=True)

    # Create 16 dummy .mkv files (24 MiB each -> 192 MiB per Batch of 8 -> ~7.7s at 200 Mbps / 25 MB/s)
    file_items = []
    for i in range(1, 17):
        fp = files_dir / f"[Erai-raws] Test Episode - {i:02d} [1080p].mkv"
        with open(fp, "wb") as f:
            f.truncate(24 * 1024 * 1024)
        file_items.append({
            "file_path": str(fp),
            "file_name": fp.name,
            "send_mode": "document",
            "caption": ""
        })

    # Write env + settings
    (work_dir / "telestreambot.env").write_text(
        f"API_ID=12345\nAPI_HASH=0123456789abcdef0123456789abcdef\n"
        f"BOT_TOKEN=12345:MOCK_BOT_TOKEN\nPORT={port}\nGUI=0\n"
        f"USERBOT_ENABLE_MUTATIONS=true\nUSERBOT_ALLOWED_CHATS=-1001792163365\n"
        f"USERBOT_SESSION_NAME=userbot\n",
        encoding="utf-8",
    )
    (work_dir / "telestreambot.settings.json").write_text(
        json.dumps({
            "channel_multi_upload_mode": "parallel8",
            "max_concurrent_uploads": 8,
            "log_level": "TRACE",
            "ui_state": {"active_tab": "channel", "selected_channel": "1792163365"},
        }, indent=2),
        encoding="utf-8",
    )

    env = os.environ.copy()
    env["TSB_TDLIB_PATH"] = str(MOCK_SO)
    env["TSB_MOCK_MODE"] = mode
    env["TSB_MOCK_UPLINK_MBPS"] = "200"

    proc = subprocess.Popen(
        [str(TSB_BIN), "--headless"],
        cwd=str(work_dir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        # Wait for HTTP server + mock TDLib auth ready
        for _ in range(50):
            try:
                st = http_json(f"http://127.0.0.1:{port}/api/channel-browser/status", timeout=1.0)
                if st.get("connected") or st.get("userbot_ready") or st.get("ok"):
                    break
            except Exception:
                pass
            time.sleep(0.15)
        time.sleep(0.5)

        # Submit 16 files as album group (splits into grp_1 [10 items: Batch 1 = 8, Batch 2 = 2] + grp_2 [6 items])
        res = http_json(
            f"http://127.0.0.1:{port}/api/channel-browser/upload-album",
            method="POST",
            payload={"chat_id": 1792163365, "reply_to_message_id": 41948, "items": file_items},
        )
        assert res.get("ok") is True, f"upload-album failed: {res}"
        print(f"  [API] Queued {len(res['jobs'])} files via /api/channel-browser/upload-album")

        # Wait ~2.8s into Batch 1 so speeds stabilize and capture live Chromium screenshot + programmatic snapshot!
        time.sleep(1.0 if mode == 'stock_greedy' else 2.6)
        snap = http_json(f"http://127.0.0.1:{port}/api/channel-browser/uploads")
        jobs = snap["jobs"]
        batch1 = jobs[:8]
        rest = jobs[8:]

        moving_b1 = [j for j in batch1 if j["uploaded_bytes"] > 0 and j["speed_bps"] > 0]
        speeds_mb = [round(j["speed_bps"] / (1024 * 1024), 2) for j in batch1]
        pcts_b1 = [round(j["progress_pct"], 1) for j in batch1]
        rest_bytes = [j["uploaded_bytes"] for j in rest]
        agg_mbps = sum(j["speed_bps"] for j in batch1) * 8.0 / 1_000_000.0

        print(f"  [SNAPSHOT @ +2.8s] Batch 1 moving={len(moving_b1)}/8 | agg={agg_mbps:.1f} Mbps")
        print(f"    Batch 1 speeds (MB/s): {speeds_mb}")
        print(f"    Batch 1 progress (%):  {pcts_b1}")
        print(f"    Items 9..16 bytes:     {rest_bytes}")

        capture_upload_queue_screenshot(port, OUT_SHOTS / shot_name, mode)

        # Wait for full completion of all 16 files (up to 40s)
        t_end = time.time() + 40.0
        barrier_violated = False
        while time.time() < t_end:
            snap2 = http_json(f"http://127.0.0.1:{port}/api/channel-browser/uploads")
            j2 = snap2["jobs"]
            b1_done = all(x["uploaded_bytes"] >= x["total_bytes"] or x["status"] == "completed" for x in j2[:8])
            if not b1_done and any(x["uploaded_bytes"] > 0 for x in j2[8:]):
                barrier_violated = True
            if snap2["remaining_count"] == 0 and snap2["completed_count"] >= 16:
                break
            time.sleep(0.25)

        final_snap = http_json(f"http://127.0.0.1:{port}/api/channel-browser/uploads")
        print(f"  [FINAL] completed={final_snap['completed_count']}/16 | remaining={final_snap['remaining_count']} | barrier_violated={barrier_violated}")

        # Clean shutdown to verify lifecycle/shutdown trace
        proc.send_signal(signal.SIGINT)
        try:
            proc.wait(timeout=4)
        except Exception:
            proc.terminate()
            proc.wait(timeout=3)

        # Audit trace log
        trace_logs = list((work_dir / "logs").glob("tsb_trace_*.log"))
        assert trace_logs, "No trace log generated!"
        resets = 0
        valid_lines = 0
        for line in trace_logs[0].read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            ev = json.loads(line)
            valid_lines += 1
            if ev.get("category") == "io.tdlib_reupload_reset":
                resets += 1
        print(f"  [TRACE AUDIT] valid_json_lines={valid_lines}, tdlib_reupload_reset={resets}")

        return {
            "moving_b1": len(moving_b1),
            "speeds_mb": speeds_mb,
            "agg_mbps": agg_mbps,
            "rest_bytes_during_b1": rest_bytes,
            "barrier_violated": barrier_violated,
            "completed": final_snap["completed_count"],
            "resets": resets,
        }
    finally:
        if proc.poll() is None:
            proc.kill()
        shutil.rmtree(work_dir, ignore_errors=True)


def main():
    r_stock = run_scenario("stock_greedy", 18081, "lbbdsa_stock_greedy.png")
    r_fair = run_scenario("fairshare_32mb", 18082, "lbbdsa_fairshare_batch1.png")

    print("\n==================== LBBDSA ASSERTIONS ====================")
    # 1. Stock mode MUST reproduce 1-file-at-a-time bug (<= 2 moving, ~100-120 Mbps cap)
    assert r_stock["moving_b1"] == 1, f"Expected stock_greedy to move 1 file, got {r_stock['moving_b1']}"
    print(f"[PASS] Stock TDLib bug faithfully reproduced (1/8 moving, {r_stock['agg_mbps']:.1f} Mbps)")

    # 2. Fair-Share 32 MiB mode MUST move ALL 8 files simultaneously with EQUAL speed, ~200 Mbps saturation, strict barrier, 0 resets!
    assert r_fair["moving_b1"] == 8, f"Expected all 8 moving in fairshare_32mb, got {r_fair['moving_b1']}"
    min_s, max_s = min(r_fair["speeds_mb"]), max(r_fair["speeds_mb"])
    spread = max_s / min_s if min_s > 0 else 999.0
    assert spread <= 1.25, f"Unequal speeds across 8 files: min={min_s}, max={max_s}, spread={spread:.2f}"
    assert r_fair["agg_mbps"] >= 170.0, f"Failed to saturate 200 Mbps: got {r_fair['agg_mbps']:.1f} Mbps"
    assert not r_fair["barrier_violated"], "Strict Batch-of-8 barrier was violated!"
    assert r_fair["completed"] == 16, f"Expected 16 completed, got {r_fair['completed']}"
    assert r_fair["resets"] == 0, f"Expected 0 resets, got {r_fair['resets']}"
    print(f"[PASS] Option A Fair-Share 32 MiB VERIFIED: 8/8 simultaneous, speeds={r_fair['speeds_mb']} MB/s (spread={spread:.2f}x), agg={r_fair['agg_mbps']:.1f} Mbps, barrier=STRICT, resets=0, 16/16 completed!")


if __name__ == "__main__":
    main()
