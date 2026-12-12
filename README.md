<div align="center">
  <img src="docs/assets/hero-banner.webp" alt="TeleStreamBot" width="100%" />
  <br /><br />
  <a href="https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/releases/latest"><img src="https://img.shields.io/github/v/release/ShinraBanshouNoRyuushin/TeleStreamBot?style=flat-square&color=29B6F6" alt="Release" /></a>
  <img src="https://img.shields.io/badge/C%2B%2B-23-00599C?style=flat-square" alt="C++23" />
  <img src="https://img.shields.io/badge/TDLib-1.8.71_FairShare_32MiB-0EA5E9?style=flat-square" alt="TDLib" />
  <a href="LICENSE"><img src="https://img.shields.io/github/license/ShinraBanshouNoRyuushin/TeleStreamBot?style=flat-square" alt="License" /></a>
  <br /><br />
  <p><b>Stream Telegram media directly to your player and saturate your upload line with 8 parallel fair-share transfers.</b></p>
  <p><a href="https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/releases/latest">Download Latest</a> · <a href="https://shinrabanshounoryuushin.github.io/projects/TeleStreamBot/">Project Page</a> · <a href="https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/tree/old-versions">Archive</a></p>
</div>

<div align="center">
  <img src="docs/assets/demo_upload_queue.gif" alt="TeleStreamBot 8-Way Fair-Share Upload Queue" width="88%" />
</div>

## Why this exists

Stock TDLib hardcodes `MAX_UPLOAD_RESOURCE_LIMIT = 4 MiB` and allocates bandwidth greedily, starving concurrent uploads down to one active file at a time (~13 MB/s at 300 ms RTT). TeleStreamBot ships a patched `tdjson.dll` (`32 MiB` budget + `Mode::FairShare`) wrapped in a native C++23 Control Room UI so all 8 files in a batch upload simultaneously at full line speed (~25 MB/s / 200 Mbps).

## Quick Install

```powershell
$r = Invoke-RestMethod "https://api.github.com/repos/ShinraBanshouNoRyuushin/TeleStreamBot/releases/latest"
$a = $r.assets | Where-Object { $_.name -like "*Win64.zip" } | Select-Object -First 1
Invoke-WebRequest $a.browser_download_url -OutFile "$env:TEMP\tsb.zip"
Expand-Archive "$env:TEMP\tsb.zip" "$env:LOCALAPPDATA\TeleStreamBot" -Force
```

## Specs & Measurements

| Metric | Value |
| --- | --- |
| Upload engine | Patched TDLib `1.8.71` (`32 MiB` Fair-Share sliding window) |
| Verified throughput | `10 × 500 MB` batch — 8 simultaneous files, `0` resets |
| Proxy routing | 3-role split SOCKS5 (`Upload`, `Download`, `General`) |
| UI stack | Native Win32 C++23 + WebView2 Control Room |
| Album grouping | Native `sendMessageAlbum` with cross-group 4+4 stagger |

## Screenshots & Navigation

<div align="center">
  <img src="docs/assets/demo_navigation.gif" alt="Navigation Demo" width="82%" />
</div>

| Chat Workspace | 10×500 MB Upload Queue |
| :---: | :---: |
| ![Chat Workspace](docs/assets/live_chat_workspace.png) | ![Upload Queue](docs/assets/live_upload_queue_10x500mb.png) |
| **Comments View** | **Engineering Settings** |
| ![Comments View](docs/assets/live_comments_view.png) | ![Settings](docs/assets/live_settings_view.png) |

<details>
<summary><b>Build from Source & Version History</b></summary>

```powershell
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel
```

- Prebuilt Fair-Share `tdjson.dll` is cached permanently in the [`tdlib-cache`](https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/releases/tag/tdlib-cache) release.
- [CHANGELOG.md](CHANGELOG.md) · [Old Versions](https://github.com/ShinraBanshouNoRyuushin/TeleStreamBot/tree/old-versions) · Licensed under [MIT](LICENSE).
</details>
