# TeleStream Bot v4.0.0 (C++20 + Official Telegram TDLib v1.8.71)

## Contents
- `tsb.exe` — Compiled Windows x64 executable (C++20, statically linked C++ runtime, embedded Control Room Web UI).
- `tdjson.dll`, `libcrypto-3-x64.dll`, `libssl-3-x64.dll`, `libz.dll` — Official Telegram TDLib v1.8.71 native Windows x64 runtime (must stay in the same folder as `tsb.exe`).
- `src/` — Complete C++20 source code (`main.cpp`, `tdlib_client.hpp`, `http_server.hpp`, `config.hpp`, `console_hub.hpp`, `crypto_utils.hpp`, `embedded_assets.hpp`).
- `third_party/json.hpp` — nlohmann/json v3.11.3.
- `tests/test_tsb_cpp.cpp` — C++20 unit & live TDLib test suite (9/9 PASS).
- `Makefile` — Build targets for Windows x64 (`make windows`), Linux (`make linux`), and tests (`make test`).

## Quick Start (Windows)
1. Extract this folder alongside your existing `telestreambot.env` (and optional `telestreambot.settings.json`).
2. Keep `tdjson.dll`, `libcrypto-3-x64.dll`, `libssl-3-x64.dll`, and `libz.dll` next to `tsb.exe`.
3. Run `tsb.exe` and open `http://127.0.0.1:<PORT>/ui` (or set `GUI=1` in `telestreambot.env`).
4. Configure Worker Bot Tokens, Bot/Stream RPS, Prefetch Chunks, Chunk Size, and Adaptive Fallback directly under **Settings → Streaming, Worker Bots & Network Settings**.
