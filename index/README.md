# TeleStream Bot — Categorized Build Cache Index (dev Branch)

All categorized rolling 5-version Windows build caches live inside this single dev branch:

| Folder | Category | Contents | Retention |
| :--- | :--- | :--- | :---: |
| 	dlib-msvc-obj/ | TDLib MSVC Build Objects | 	d_src/build incremental MSVC .obj/.lib/CMake files (7z split <= 90 MiB) | Last 5 versions |
| pp-win64-build/ | Native Win64 App Build | 	sb-cpp-.exe, pp_icon.o, 	djson.dll, OpenSSL/zlib DLLs, WebView2Loader.dll, 3 live UI screenshots & LBBDSA log | Last 5 versions |
| index/ | Master Catalog | Auto-updated category index | Live |

Last updated by Run #33 ($(v4.48.1) — $verId).
