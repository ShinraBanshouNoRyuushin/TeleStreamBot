<div align="center">

<img src="docs/assets/hero-banner.svg" alt="TeleStream Bot Banner" width="100%"/>

<br/>

[![Latest Release](https://img.shields.io/github/v/release/ShinraBanshouNoRyuushin/TeleStreamBot?style=for-the-badge&color=f43f5e&label=Release)](https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/releases/latest)
[![Native Windows CI](https://img.shields.io/github/actions/workflow/status/ShinraBanshouNoRyuushin/TeleStreamBot/ci_build_and_release.yml?branch=Master&style=for-the-badge&logo=githubactions&logoColor=white&label=Windows%20CI%20%2B%20LBBDSA)](https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/actions/workflows/ci_build_and_release.yml)
[![C++23](https://img.shields.io/badge/C%2B%2B-23-00599C?style=for-the-badge&logo=cplusplus&logoColor=white)](https://isocpp.org/)
[![TDLib 1.8.71](https://img.shields.io/badge/TDLib-1.8.71%20Fair--Share%2032MiB-26A5E4?style=for-the-badge&logo=telegram&logoColor=white)](tdlib_patch/tdlib_fairshare_32mb_upload.patch)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64%20Native-0078D6?style=for-the-badge&logo=windows11&logoColor=white)](https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/releases/latest)
[![License](https://img.shields.io/github/license/ShinraBanshouNoRyuushin/TeleStreamBot?style=for-the-badge&color=10b981)](LICENSE)

<p align="center">
  <strong>Zero-compromise native C++23 Telegram Media Streamer, High-Speed Fair-Share Uploader &amp; Desktop Workspace for Windows.</strong><br/>
  Powered by a custom-patched <strong>32 MiB Fair-Share TDLib 1.8.71</strong> engine, Cross-Group Pre-Upload Pipelining, Per-Role SOCKS5 NIC Routing, native Win32 WebView2 UI, and automated <strong>10 × 500 MB Pseudo-Telegram LBBDSA</strong> verification.
</p>

[Perpetual One-Liner Install](#-perpetual-one-liner-windows-installation) •
[Live Windows VM Demos](#-live-windows-vm-demos--screenshots) •
[Key Features](#-key-features) •
[Upload Engineering](#-upload-engineering--32-mib-fair-share-architecture) •
[Configuration](#-configuration) •
[10×500MB LBBDSA](#-pseudo-telegram-10--500-mb-lbbdsa-verification)

</div>

---

## 🎯 Purpose & Why TeleStream Bot Exists

Standard Telegram clients and stock TDLib builds (`tdjson.dll`) hardcode a **4 MiB upload resource ceiling** (`MAX_UPLOAD_RESOURCE_LIMIT`) paired with a greedy single-file allocator (`give = min(need, unused)`). On high-bandwidth fiber or 5G links (200+ Mbps) with typical 250–300 ms datacenter RTT, stock TDLib bottlenecks to **1 active file (~13 MB/s)** and leaves most of your uplink idle.

**TeleStream Bot** solves this end-to-end inside a single self-contained native Windows C++23 desktop application:

- **Saturates 200+ Mbps uplinks** using a custom-patched **32 MiB Fair-Share `tdjson.dll`** paired with a **continuous 8-slot sliding-window scheduler** and **Cross-Group Pre-Upload Pipelining** — zero preemption, zero byte loss, and zero tail-latency stalls between 10-file Telegram albums.
- **Streams & downloads large Telegram media** directly over HTTP Range requests (with multi-worker support and VLC/MPV/browser playback) without waiting for full local downloads.
- **Routes traffic per role across multiple NICs** via built-in local SOCKS5 relays — e.g., bind `upload` to Fiber/Wi-Fi while binding `download` to USB Tethering/Ethernet simultaneously.
- **Delivers an authentic Telegram Desktop workspace** inside a native Win32 WebView2 window with rich-text WYSIWYG copy/paste, clickable reply quotes, drag-select bulk actions, smooth EMA speed telemetry, and collapsible grouped upload queues.

---

## ⚡ Perpetual One-Liner Windows Installation

Paste this **perpetual** command into **Windows PowerShell** — it automatically queries the GitHub Releases API, downloads the latest native Windows x64 build, and extracts it cleanly into an unarchived `TeleStreamBot_Latest` folder **without ever needing version edits**:

```powershell
$r = Invoke-RestMethod 'https://api.github.com/repos/ShinraBanshouNoRyuushin/TeleStreamBot/releases/latest'; $a = $r.assets | Where-Object { $_.name -like 'TeleStreamBot_*_Win64.zip' } | Select-Object -First 1; $z = Join-Path $env:TEMP $a.name; Invoke-WebRequest -Uri $a.browser_download_url -OutFile $z; Expand-Archive -Path $z -DestinationPath "$PWD\TeleStreamBot_Latest" -Force; Remove-Item $z -Force; Write-Host "Ready ($($r.tag_name)): $PWD\TeleStreamBot_Latest\TeleStreamBot-Cpp23-TDLib\tsb-cpp-.exe" -ForegroundColor Green
```

> **Quick Launch:** Double-click `tsb-cpp-.exe` (or run `.\TeleStreamBot_Latest\TeleStreamBot-Cpp23-TDLib\tsb-cpp-.exe`) and complete the built-in visual Telegram Auth Wizard on first boot. No Python, Node.js, or external runtime required.

---

## 🎬 Live Windows VM Demos & Screenshots

All demos and screenshots below were captured **live from the real compiled `tsb-cpp-.exe` binary running natively on Windows Server 2025** during automated Pseudo-Telegram LBBDSA verification.

### 🖱️ Mouse-Driven UI Navigation & Live 10 × 500 MB Upload Queue

| Mouse-Driven Workspace Navigation | Live 10 × 500 MB Upload Queue (Zero-Flicker Telemetry) |
| :---: | :---: |
| <img src="docs/assets/demo_navigation.gif" alt="Mouse-Driven UI Navigation Demo" width="100%"/> | <img src="docs/assets/demo_upload_queue.gif" alt="Live 10x500MB Upload Queue Demo" width="100%"/> |
| *Real mouse navigation across sidebar chats, reply-quote jump, comments view, and rich-text composer* | *Live 10 × 500 MB album upload with rock-solid `215px` Avg Speed/ETA pill (0 px jitter), cyan `UPLOADED` & crimson `UPLOADING` bars* |

### 🖥️ Native Windows Client Views

| Telegram Desktop Workspace & Replies | Live 10 × 500 MB Collapsible Upload Queue |
| :---: | :---: |
| <img src="docs/assets/live_chat_workspace.png" alt="Live Windows Chat Workspace" width="100%"/> | <img src="docs/assets/live_upload_queue_10x500mb.png" alt="Live 10x500MB Upload Queue" width="100%"/> |
| *Clickable reply quotes, MKV media cards, instant scroll-to-bottom on send, and rich-text copy/paste* | *Collapsible `Group 1`, accurate `2/12 uploaded` counter, cyan waiting-for-album bars, and smooth EMA speeds* |

| Comments Thread View | Settings & Upload Engineering |
| :---: | :---: |
| <img src="docs/assets/live_comments_view.png" alt="Live Comments Thread View" width="100%"/> | <img src="docs/assets/live_settings_view.png" alt="Live Settings View" width="100%"/> |
| *Dedicated discussion thread view with drag-and-drop file upload zones* | *Startup preferences, server status (`v4.47.0-cpp23-tdlib`), and Upload Engineering controls* |

---

## ✨ Key Features

| Category | Capabilities |
| :--- | :--- |
| **🚀 Fair-Share 32 MiB Uploader** | Custom-patched TDLib `1.8.71` (`32 MiB` window + equal-share round-robin), up to **8 simultaneous lanes**, instant `<300 ms` initiation, and zero byte loss. |
| **⚡ Upload Engineering Options** | **Cross-Group Pre-Upload Pipelining** *(default ON)* borrows freed slots from Album *K* to pre-upload Album *K+1* in strict FIFO commit order; **Hybrid 4+4 Staggered Mode** *(default OFF)* launches wave 2 once wave 1 reaches 50%. |
| **📊 Zero-Flicker Telemetry** | 3.5-second sliding-window + EMA per-item speed & ETA, `tabular-nums` alignment, fixed-width (`215px`) group `Avg` pill with 1-second cadence (`0.0 px` width jitter). |
| **💬 Rich-Text WYSIWYG Workspace** | Full Telegram rich-text copy (`ClipboardItem` `text/html` + `text/plain`) and paste (Bold, Italic, Underline, Strikethrough, Code, Pre, Spoiler, Blockquote, Links, and combined styles). |
| **🌐 Per-Role SOCKS5 NIC Routing** | Built-in local SOCKS5 relays let you route `upload`, `download`, and `general` traffic over separate physical Windows network adapters simultaneously. |
| **🎥 Zero-Wait Media Streaming** | Built-in HTTP Range streaming server for instant VLC, MPV, or web playback of multi-GB Telegram MKV/MP4 files with configurable prefetch & worker bots. |
| **🗂️ Explorer-Style Bulk Actions** | Smooth marquee drag-select, `Shift+Click` / `Ctrl+Click`, Forward & Delete action bar, clickable reply-quote jump with instant scroll-to-bottom on send, and collapsible Upload Queue groups. |

---

## 🏗️ Upload Engineering & 32 MiB Fair-Share Architecture

```mermaid
flowchart LR
    UI["Win32 WebView2 UI<br/>(Rich-Text + Drag-Select + Smooth EMA Queue)"] <-->|Local HTTP/JSON| SRV["C++23 Embedded HTTP Server"]
    SRV --> SCHED["Sliding-Window + Cross-Group Pipeline Scheduler<br/>(Up to 8 Lanes • Optional 4+4 Stagger)"]
    SCHED --> TD["Patched TDLib 1.8.71 (tdjson.dll)<br/>32 MiB Fair-Share UploadResourceManager"]
    TD -->|"Role: upload"| PXU["Local SOCKS5 Relay (Upload NIC)"]
    TD -->|"Role: download"| PXD["Local SOCKS5 Relay (Download NIC)"]
    PXU --> DC["Telegram DC4 Upload Servers"]
    PXD --> DC
```

### How Cross-Group Pre-Upload Pipelining Cuts Multi-Album Upload Time
Telegram limits albums to **10 files per `sendMessageAlbum` call**. Without pipelining, when 8 of 10 files in Album 1 finish and 2 large files remain, 6 of your 8 upload lanes sit idle waiting for the album barrier. With **Cross-Group Pre-Upload Pipelining** (enabled by default in `v4.47.0`), those 6 freed lanes immediately start pre-uploading Album 2 at equal priority (`32`), while strictly committing Album 1 before Album 2 — keeping all 8 lanes saturated continuously!

---

## ⚙️ Configuration

All settings persist in `telestreambot.settings.json` and can be edited live from the **Settings** tab:

| Setting Key | Default | Description |
| :--- | :---: | :--- |
| `max_concurrent_uploads` | `4` *(1–8)* | Parallel upload slots (`parallel8` recommended for 200+ Mbps links). |
| `upload_cross_group_pipeline` | `true` | Borrow freed slots from finishing Album *K* to pre-upload Album *K+1* (strict FIFO commit). |
| `upload_staggered_hybrid` | `false` | Hybrid 4+4 Staggered Mode: start half-window and launch next wave once active files hit 50%. |
| `net_iface_upload` / `download` | `"auto"` | Pin upload and download traffic to separate Windows network adapters. |
| `startup_page` | `"dashboard"` | Initial screen on launch (`dashboard`, `channel`, `settings`, or `last`). |
| `log_level` | `"TRACE"` | Diagnostic verbosity (`TRACE`, `DEBUG`, `INFO`, `WARN`, `ERROR`). |

---

## 🧪 Pseudo-Telegram 10 × 500 MB LBBDSA Verification

Every commit to `Master` runs **100% natively on `windows-latest`** (zero Linux runners, zero cross-compilation) against an isolated in-process **Pseudo-Telegram Server (`mock_tdjson.dll`)** with real headless browser CDP automation and strict process-tree teardown:

- **10 × 500 MB (`5,000 MB`) + 2 × 250 MB Cross-Group Album Audit:** Verifies `266 ms` upload initiation latency, `QUEUED` -> `UPLOADING` -> `UPLOADED` (cyan waiting-for-album) -> `DONE` state transitions, `0.0 px` Group Speed/ETA pill width jitter across 34 live ticks, manual-only `Clear Done`, and 1:1 album tallying (`10 + 2`).
- **Interactive UI Verification:** Confirms combined-style rich-text copy/paste (`<b><u>...</u></b>`), exact scroll-to-bottom (`distFromBottom = 0 px`) after reply-quote jump + send, collapsible parent groups, and clean process teardown (`0` lingering processes).

---

<div align="center">
  <sub>Built with ❤️ in C++23 &amp; TDLib 1.8.71 • 100% Native Windows CI/CD • <a href="https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/releases/latest">Download Latest Release</a></sub>
</div>
