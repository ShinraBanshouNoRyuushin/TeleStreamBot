<div align="center">

<img src="docs/assets/hero-banner.svg" alt="TeleStream Bot Banner" width="100%"/>

<br/>

[![Latest Release](https://img.shields.io/github/v/release/EienNoRyu/TeleStreamBot?style=for-the-badge&color=e94560&label=Release)](https://github.com/EienNoRyu/TeleStreamBot/releases/latest)
[![Native Windows CI](https://img.shields.io/github/actions/workflow/status/EienNoRyu/TeleStreamBot/ci_build_and_release.yml?branch=Master&style=for-the-badge&logo=githubactions&logoColor=white&label=Windows%20CI%20%2B%20LBBDSA)](https://github.com/EienNoRyu/TeleStreamBot/actions/workflows/ci_build_and_release.yml)
[![C++23](https://img.shields.io/badge/C%2B%2B-23-00599C?style=for-the-badge&logo=cplusplus&logoColor=white)](https://isocpp.org/)
[![TDLib 1.8.71](https://img.shields.io/badge/TDLib-1.8.71%20Fair--Share%2032MiB-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)](tdlib_patch/tdlib_fairshare_32mb_upload.patch)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64%20Native-0078D6?style=for-the-badge&logo=windows11&logoColor=white)](https://github.com/EienNoRyu/TeleStreamBot/releases/latest)
[![License](https://img.shields.io/github/license/EienNoRyu/TeleStreamBot?style=for-the-badge&color=10b981)](LICENSE)

<p align="center">
  <strong>Zero-compromise native C++23 Telegram Media Streamer, High-Speed Fair-Share Uploader &amp; Desktop Workspace for Windows.</strong><br/>
  Built with a patched <strong>32 MiB Fair-Share TDLib 1.8.71</strong> engine, per-role local SOCKS5 NIC routing, native Win32 WebView2 UI, and automated Pseudo-Telegram LBBDSA verification.
</p>

[Quick Install (One-Liner)](#-one-liner-windows-installation) •
[Key Features](#-key-features) •
[Screenshots](#-interface-showcase) •
[Architecture](#-architecture--32-mib-fair-share-engine) •
[Configuration](#-configuration) •
[LBBDSA Testing](#-pseudo-telegram-lbbdsa-verification)

</div>

---

## 🎯 Purpose & Why TeleStream Bot Exists

Standard Telegram clients and stock TDLib builds (`tdjson.dll`) hardcode a **4 MiB upload resource ceiling** (`MAX_UPLOAD_RESOURCE_LIMIT`) with a greedy single-file allocator (`give = min(need, unused)`). On high-bandwidth connections (200+ Mbps) with typical 250–300 ms datacenter RTT, stock TDLib stalls at **1 active file (~13 MB/s)** and cannot saturate your uplink.

**TeleStream Bot** solves this end-to-end in a single self-contained native Windows C++23 application:

- **Saturates 200+ Mbps uplinks** using a custom-patched **32 MiB Fair-Share `tdjson.dll`** paired with a **continuous 8-slot sliding-window scheduler** — zero preemption, zero byte loss, and instant slot refill the moment any file finishes.
- **Streams & downloads large Telegram media** directly over HTTP Range requests (with multi-worker support and VLC/MPV/browser playback) without waiting for full downloads.
- **Routes traffic per role across multiple NICs** via built-in local SOCKS5 relays — e.g., bind `upload` to Wi-Fi / Fiber while binding `download` to USB Tethering / Ethernet simultaneously.
- **Delivers an authentic Telegram Desktop workspace** inside a native Win32 WebView2 window with zero-copy drag-and-drop, rich-text WYSIWYG editing, clickable reply quotes, drag-select bulk actions, and collapsible grouped upload queues.

---

## ⚡ One-Liner Windows Installation

Paste this single command into **Windows PowerShell** to download the latest permanent Windows x64 release, extract it directly into an unarchived `TeleStreamBot_v4_46_0` folder, and clean up the temporary archive automatically:

```powershell
$d="$PWD\TeleStreamBot_v4_46_0"; $z="$env:TEMP\tsb_v4_46_0.zip"; Invoke-WebRequest -Uri "https://github.com/EienNoRyu/TeleStreamBot/releases/download/v4.46.0/TeleStreamBot_v4_46_0_Cpp23_TDLib_Win64.zip" -OutFile $z; Expand-Archive -Path $z -DestinationPath $d -Force; Remove-Item $z -Force; Write-Host "Ready: $d" -ForegroundColor Green; Get-ChildItem $d
```

> **First Launch:** Double-click `tsb-cpp-.exe` inside the extracted folder. The built-in Auth Wizard walks you through connecting your Telegram API credentials (`API_ID`, `API_HASH`, `BOT_TOKEN`, and optional Userbot session). All secrets stay strictly local in `telestreambot.env` and `tdlib_db/`.

---

## ✨ Key Features

### 🚀 High-Throughput Upload Engine
- **Patched 32 MiB Fair-Share `tdjson.dll`:** Replaces TDLib's 4 MiB greedy allocator with an 8× expanded 32 MiB round-robin Fair-Share budget (`tdlib_patch/tdlib_fairshare_32mb_upload.patch`).
- **Continuous 8-Slot Sliding Window:** Up to 8 files upload simultaneously at equal speed; the instant any 1 file finishes, the next queued file starts immediately with zero batch-barrier idle time.
- **Native 10-File Telegram Album Grouping:** Automatically preserves exact file order and `reply_to` threading across `sendMessageAlbum` chunks (up to 10 items per Telegram album).
- **Zero-Copy Win32 WebView2 Native Drop:** Dropping 30+ multi-gigabyte MKV files resolves local disk paths directly without browser memory duplication.
- **Collapsible Grouped Upload Queue:** Parent groups expand/collapse cleanly, distinguish **`QUEUED`** (amber), **`UPLOADING`** (crimson), **`UPLOADED`** (cyan-teal, waiting for album commit), and **`DONE`** (emerald, committed to Telegram), track accurate `done` & `uploaded` counters, and keep completed items visible until you click **Clear Done**.

### 💬 Authentic Telegram Desktop Workspace
- **Clickable Reply Quote Banners:** Replied media, albums, and text messages display Telegram-style reply quotes (with automatic parent preview resolution) that jump straight to the referenced message on click.
- **Drag-Select Marquee & Top Action Bar:** Drag-select multiple messages to bulk **Forward** or **Delete** from the top bar (or use right-click context menus for Playlists, Pinning, Special Messages, and Comments).
- **Rich-Text WYSIWYG Composer:** Full support for pasting formatted HTML directly from Telegram Desktop (`<b>`, `<i>`, `<u>`, `<s>`, `<code>`, `<pre>`, `<blockquote>`, `<a href>`, `<tg-spoiler>`) with live draft sync and duplicate-send protection.
- **Special Messages & Live Search:** Pin reference tables and rich messages to the sidebar for instant access while uploading or browsing.

### 🌐 Multi-Adapter SOCKS5 Routing & Media Streaming
- **Per-Role Network Interface Binding:** Independently bind `upload`, `download`, and `general` TDLib traffic to specific Windows network adapters (Wi-Fi, Ethernet, USB Tethering) via built-in local SOCKS5 relays with live wire-level TX telemetry (`PROXY_LIVE_TX`).
- **HTTP Range Streaming & Multi-Worker Downloads:** Stream MKV/MP4 files directly into VLC, MPV, or the integrated Watch Player with instant seeking.
- **Perpetual Rotating Logs:** Writes both human-readable logs (`logs/telestreambot_log_*.log`) and structured JSONL trace logs (`logs/tsb_trace_*.log`) with automatic rotation and retention caps.

---

## 📸 Interface Showcase

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/shot_chat_replies.png" alt="Reply Quote Banners and Chat Feed"/>
      <p align="center"><strong>Reply Quote Banners &amp; 2-Column Telegram Feed</strong><br/>Clickable reply quotes on documents/media with Special Messages sidebar.</p>
    </td>
    <td width="50%">
      <img src="docs/assets/shot_drag_select.png" alt="Drag-Select Bulk Action Bar"/>
      <p align="center"><strong>Drag-Select Marquee &amp; Bulk Action Bar</strong><br/>Clean top selection bar with Forward, Delete &amp; Cancel + right-side checkmarks.</p>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/assets/shot_rich_text_and_queue.png" alt="Rich-Text Formatting and Live Upload HUD" width="76%"/>
      <p align="center"><strong>Telegram Rich-Text Paste &amp; Live Sliding-Window Upload Telemetry</strong><br/>Preserves Bold, Italic, Underline, and Code entities end-to-end with single-send lock &amp; live upload HUD.</p>
    </td>
  </tr>
</table>

---

## 🏗️ Architecture & 32 MiB Fair-Share Engine

```mermaid
flowchart LR
    UI["Win32 WebView2 UI<br/>(/ui • WYSIWYG • Queue)"] <-->|HTTP / WebSocket| SRV["C++23 HTTP/WS Server<br/>(src/http_server.hpp)"]
    SRV <--> TDC["TDLib Client &amp; Sliding-Window Scheduler<br/>(src/tdlib_client.hpp)"]
    TDC <-->|C ABI| DLL["Patched tdjson.dll<br/>(TDLib 1.8.71 • 32 MiB Fair-Share)"]
    DLL <-->|Upload Role| P1["Local SOCKS5 Relay<br/>(NIC A: e.g. Wi-Fi)"]
    DLL <-->|Download Role| P2["Local SOCKS5 Relay<br/>(NIC B: e.g. USB Tether)"]
    P1 <--> TG["Telegram DCs<br/>(MTProto 2.0)"]
    P2 <--> TG
```

| Metric (300 ms DC RTT, 200 Mbps Uplink) | Stock TDLib (`tdjson.dll`) | TeleStream Bot (`32 MiB Fair-Share`) |
|---|---|---|
| Upload Resource Budget | `4 MiB` hardcoded | **`32 MiB` (8× expanded)** |
| Allocation Strategy | Greedy (`1` file active at a time) | **Round-Robin Fair-Share (`8` active lanes)** |
| Queue Refill Behavior | Sequential / Batch Stall | **Continuous 8-Slot Sliding Window** |
| Peak Sustained Uplink | ~13 MB/s (~106 Mbps) | **~25+ MB/s (200+ Mbps saturated)** |
| Unacknowledged Chunk Resets | High on rotation | **0 resets, 0 byte loss** |

---

## ⚙️ Configuration

TeleStream Bot creates `telestreambot.env` and `telestreambot.settings.json` alongside `tsb-cpp-.exe` (never committed to Git):

| Setting | File | Description |
|---|---|---|
| `API_ID` / `API_HASH` | `telestreambot.env` | Telegram App credentials from [my.telegram.org](https://my.telegram.org) |
| `BOT_TOKEN` | `telestreambot.env` | Bot token from `@BotFather` for streaming & worker tasks |
| `USERBOT_ENABLED` | `telestreambot.env` | `true` to enable Items List (Chats), uploads, replies, and rich-text messaging |
| `USERBOT_ALLOWED_CHATS` | `telestreambot.env` | Comma-separated chat IDs permitted for mutation actions |
| `max_concurrent_uploads` | `telestreambot.settings.json` | Simultaneous upload window size (`1`–`8`, default `8`) |
| `PORT` | `telestreambot.env` | Local Control Room HTTP/WS port (default `8080`) |

---

## 🧪 Pseudo-Telegram LBBDSA Verification

Every commit to `Master` runs 100% natively on **`windows-latest`** via [GitHub Actions](.github/workflows/ci_build_and_release.yml) (zero Linux cross-compilation):

1. **11 Native Windows C++23 Unit Tests** (`tests/test_tsb_cpp.cpp`) + **5 GitHub Sync Tests** (`tests/test_github_sync_lbbdsa.py`).
2. **Stateful Pseudo-Telegram Server (`tests/mock_tdlib_dc/mock_tdjson.cpp`):** Compiled natively as `mock_tdjson.dll`, modeling TDLib 1.8.71 authorization, chat history, reply quotes, rich-text entities, `forwardMessages`, `deleteMessages`, and 32 MiB Fair-Share upload physics with zero real credentials.
3. **Interactive Headless Browser CDP Suite (`tests/mock_tdlib_dc/run_ci_lbbdsa_win64.py`):** Drives the real `tsb-cpp-.exe` UI end-to-end, tallies every UI action 1:1 against Pseudo-Telegram's persisted server state, captures 3 live UI screenshots for pixel-to-pixel LBBDSA inspection, and enforces strict `taskkill /F /T` teardown (`0` lingering processes).
4. **Unlimited Permanent Cache & Release:** Prebuilt `tdjson.dll` is cached permanently in the [`tdlib-cache`](https://github.com/EienNoRyu/TeleStreamBot/releases/tag/tdlib-cache) pre-release (keyed by patch SHA-256) and categorized MSVC/Win64 build objects are archived in the [`dev`](https://github.com/EienNoRyu/TeleStreamBot/tree/dev) branch (`tdlib-msvc-obj/`, `app-win64-build/`, `index/`).

---

<div align="center">
  <sub>Built with C++23 &amp; TDLib 1.8.71 • Maintained by <a href="https://github.com/EienNoRyu">EienNoRyu</a> • <a href="LICENSE">MIT License</a></sub>
</div>
