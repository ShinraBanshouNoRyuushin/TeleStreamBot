<div align="center">

# TeleStream Bot

**High-Throughput Native C++23 & TDLib Media Uploader, Channel Browser & Streaming Workstation for Windows**

[![CI Build & LBBDSA](https://github.com/EienNoRyu/TeleStreamBot/actions/workflows/ci_build_and_release.yml/badge.svg)](https://github.com/EienNoRyu/TeleStreamBot/actions/workflows/ci_build_and_release.yml)
[![Latest Release](https://img.shields.io/github/v/release/EienNoRyu/TeleStreamBot?display_name=tag&color=2ea44f&label=Latest%20Release)](https://github.com/EienNoRyu/TeleStreamBot/releases/latest)
[![C++23](https://img.shields.io/badge/Standard-C%2B%2B23-00599C?logo=cplusplus&logoColor=white)](Makefile)
[![TDLib Patch](https://img.shields.io/badge/TDLib-Fair--Share%2032%20MiB-8A2BE2)](tdlib_patch/tdlib_fairshare_32mb_upload.patch)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?logo=windows&logoColor=white)](https://github.com/EienNoRyu/TeleStreamBot/releases/latest)
[![Issues](https://img.shields.io/github/issues/EienNoRyu/TeleStreamBot)](https://github.com/EienNoRyu/TeleStreamBot/issues)
[![Pull Requests](https://img.shields.io/github/issues-pr/EienNoRyu/TeleStreamBot)](https://github.com/EienNoRyu/TeleStreamBot/pulls)
[![Dev Build Cache](https://img.shields.io/badge/Dev%20Cache-Single%20dev%20Branch-blue)](https://github.com/EienNoRyu/TeleStreamBot/tree/dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

---

**TeleStream Bot** is a zero-bloat, native **C++23** desktop application powered by a custom **Fair-Share 32 MiB TDLib (`tdjson.dll`)** engine and an embedded **Win32 WebView2** interface. Built to saturate high-bandwidth uplinks with deterministic, equal-speed simultaneous uploads across strict batches of 8 files, it pairs full Telegram channel browsing, album orchestration, and multi-NIC SOCKS5 adapter routing with a 100% cloud-automated GitHub Actions CI/CD pipeline.

## Highlights

- **Fair-Share 32 MiB Simultaneous Upload Engine (Option A)**: Patches TDLib's internal `FileUploadManager` and `ResourceManager` (`4 MiB` greedy bottleneck → `32 MiB` Fair-Share equal-split) so all **8 active files** in a batch upload simultaneously at identical speeds (`~1.02×` spread) while saturating `~98.7%` of a 200 Mbps uplink.
- **Strict Batch-of-8 Barrier**: Dragging 16+ files immediately stages Items 1–8 together and holds Items 9–16 cleanly at `0 B` until the active batch finishes — zero scrambled scheduling, zero `tdlib_reupload_reset` stalls, and zero stale speed double-counting.
- **Native C++23 + Win32 WebView2 UI**: Single self-contained executable (`tsb-cpp-.exe`) with embedded frontend assets, dark console hub, live per-item upload telemetry, ETA, and real-time queue controls.
- **Multi-NIC SOCKS5 Adapter Proxy**: Bind Telegram traffic to a specific Windows network interface directly from the built-in adapter proxy (`src/adapter_proxy.hpp`).
- **Perpetual Zero-Leak Logging**: Structured trace & runtime logs with strict bounded resource hygiene and zero handle leaks.
- **100% Cloud CI/CD with Unlimited Permanent Cache**: GitHub Actions compiles and permanently caches the patched Fair-Share 32 MiB `tdjson.dll` in a rolling `tdlib-cache` pre-release keyed by patch SHA-256 — subsequent releases build in under 60 seconds and publish directly to **Permanent GitHub Releases**.

## Fair-Share 32 MiB Benchmark (LBBDSA Mock-DC Verified)

Every commit and release is automatically validated inside GitHub Actions using an isolated Linux Mock-DC harness (`tests/mock_tdlib_dc/`) simulating a 200 Mbps Telegram Data Center uplink across a 16 × 16 MiB album:

| Metric | Stock TDLib (`4 MiB` Greedy) | TeleStream Bot (`32 MiB` Fair-Share) |
| :--- | :---: | :---: |
| **Simultaneous Active Files** | `1 / 8` (Items 2–8 starved at `0%`) | **`8 / 8` simultaneous** |
| **Per-File Upload Speed** | `13.29 MB/s` (1 file only) | **`2.91 – 2.97 MB/s` (`1.02×` spread)** |
| **Aggregate Throughput** | `111.5 Mbps` (`55.8%` uplink) | **`197.3 Mbps` (`98.7%` uplink)** |
| **Strict Batch-of-8 Barrier** | Scrambled / Starved | **Enforced (`Items 9–16 = 0 B` until Batch 1 done)** |
| **Re-upload Resets (`tdlib_reupload_reset`)** | Frequent on parallel albums | **`0`** |

## Quick Start (Windows x64)

### Option 1: Direct Permanent Release Download (Recommended)
1. Download the latest `TeleStreamBot_v*_Cpp23_TDLib_Win64.zip` from [**Releases**](https://github.com/EienNoRyu/TeleStreamBot/releases/latest) (includes `tsb-cpp-.exe`, patched Fair-Share 32 MiB `tdjson.dll`, OpenSSL/zlib runtime DLLs, and `WebView2Loader.dll`).
2. Verify integrity against the accompanying `SHA256SUMS.txt`.
3. Extract the archive and launch **`tsb-cpp-.exe`** — the built-in Setup Wizard configures `telestreambot.env` on first run.

### Option 2: Auto-Update via Single-Script Manager
Keep your local installation synced to the latest Permanent GitHub Release (with SHA-256 verification and automatic preservation of your local `telestreambot.env`, `telestreambot.settings.json`, `tdlib_db/`, and `logs/`):

```bash
python tsb_github_sync.py status
python tsb_github_sync.py pull-release --dest ./TeleStreamBot
```

## Architecture & Repository Layout

```text
TeleStreamBot/
├── .github/workflows/ci_build_and_release.yml  # Cloud CI: LBBDSA tests, screenshots, tdlib-cache, Permanent Release
├── src/
│   ├── main.cpp                                # Entry point & CLI/GUI bootstrap
│   ├── tdlib_client.hpp                        # Fair-Share TDLib orchestration & batch-of-8 upload queue
│   ├── http_server.hpp                         # Local API & WebView2 backend server
│   ├── gui_windows.hpp                         # Native Win32 WebView2 host window
│   ├── adapter_proxy.hpp                       # Multi-NIC SOCKS5 proxy router
│   ├── console_hub.hpp                         # Structured perpetual logging hub
│   └── config.hpp                              # Version metadata & configuration loader
├── tdlib_patch/
│   ├── tdlib_fairshare_32mb_upload.patch       # Upstream TDLib Fair-Share 32 MiB patch
│   └── build_fairshare_tdjson_win64.ps1        # Reproducible Win64 TDLib build script
├── tests/
│   ├── test_tsb_cpp.cpp                        # 11 C++23 core unit tests
│   ├── test_github_sync_lbbdsa.py              # GitHub CI/CD sync manager tests
│   └── mock_tdlib_dc/                          # Isolated Mock-DC LBBDSA test harness
├── tsb_github_sync.py                          # All-in-one GitHub publish, status & auto-update CLI
└── Makefile                                    # Linux native & MinGW-w64 Win64 cross-compile targets
```

## Building & Testing Locally (Linux / Cross-Compile)

```bash
# Run C++23 unit tests (11/11)
make test

# Build Linux headless test binary
make linux

# Cross-compile Win64 executable (requires g++-mingw-w64-x86-64-posix)
make windows
```

## Privacy & CI Verification Guarantee

- **Zero Secrets in Git**: `.gitignore` strictly blocks `.env`, `telestreambot.settings.json`, `tdlib_db/`, `logs/`, and token files.
- **Anti-Spam Isolated CI**: GitHub Actions tests run exclusively against the local `libmock_tdjson.so` Mock-DC with synthetic dummy files, capture verification logs and a live UI screenshot, and immediately terminate the entire process tree (`0` lingering processes asserted) before publishing the release.

## License

Released under the [MIT License](LICENSE).
