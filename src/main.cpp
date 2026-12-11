#include "config.hpp"
#include "console_hub.hpp"
#include "http_server.hpp"
#include "tdlib_client.hpp"

#ifdef _WIN32
#include "gui_windows.hpp"
#endif

#include <csignal>
#include <filesystem>
#include <iostream>
#include <string>
#include <thread>

namespace {
tsb::HttpServer* g_server = nullptr;
tsb::TdEngine* g_td = nullptr;

void handle_signal(int) {
    if (g_server) g_server->stop();
    if (g_td) g_td->shutdown();
}

#ifdef _WIN32
void ensure_working_directory_near_exe() {
    namespace fs = std::filesystem;
    std::error_code ec;
    // If telestreambot.env is already in CWD, keep CWD. Otherwise switch to executable directory
    // so double-clicking tsb.exe from Explorer/shortcut always finds env, DLLs, and writes logs/ beside it.
    if (fs::exists("telestreambot.env", ec)) return;
    wchar_t buf[MAX_PATH * 2]{};
    DWORD len = GetModuleFileNameW(nullptr, buf, static_cast<DWORD>(std::size(buf)));
    if (len > 0) {
        fs::path exe_dir = fs::path(std::wstring(buf, len)).parent_path();
        if (!exe_dir.empty()) {
            SetCurrentDirectoryW(exe_dir.c_str());
        }
    }
}
#endif
} // namespace

int main(int argc, char** argv) {
#ifdef _WIN32
    ensure_working_directory_near_exe();
    // Issue #16: Initialize Winsock2 once at process startup so TDLib adapter SOCKS5 relays
    // succeed immediately even when the optional Local Media Streaming Server is OFF (0 TCP ports).
    WSADATA wsa_startup_data{};
    WSAStartup(MAKEWORD(2, 2), &wsa_startup_data);
#endif

    // Initialize ConsoleHub FIRST so disk logs (logs/telestreambot_log_*.log & tsb_trace_*.log)
    // and startup integrity checks are active from millisecond 0 before any config/network work.
    tsb::ConsoleHub hub;
    hub.log("INFO", std::string("TeleStream Bot ") + tsb::kVersionString + " starting up...");
    hub.trace("lifecycle", "startup", {{"version", tsb::kVersionString}});

    tsb::AppConfig cfg;
    cfg.load_from_env_and_file("telestreambot.env");

    bool force_headless = false;
    bool force_streaming_only = false;
    (void)force_headless;
    for (int i = 1; i < argc; ++i) {
        std::string arg = argv[i];
        if (arg == "--version") {
            std::cout << "TeleStream Bot " << tsb::kVersionString << "\n";
            return 0;
        }
        if (arg == "--ui-preview") {
            cfg.ui_preview = true;
            force_headless = true;
        } else if (arg == "--headless" || arg == "--no-gui" || arg == "--mode=server") {
            force_headless = true;
        } else if (arg == "--streaming-only") {
            force_streaming_only = true;
            force_headless = true;
        } else if (arg.rfind("--port=", 0) == 0) {
            cfg.port = std::stoi(arg.substr(7));
            cfg.host = "http://127.0.0.1:" + std::to_string(cfg.port);
        } else if (arg.rfind("--settings=", 0) == 0) {
            cfg.settings_path = arg.substr(11);
        }
    }

    tsb::TdEngine td(cfg, hub);
    tsb::HttpServer server(cfg, hub, td);

    g_server = &server;
    g_td = &td;
    std::signal(SIGINT, handle_signal);
    std::signal(SIGTERM, handle_signal);

    // Issue #13: In native desktop GUI mode, run 100% in-process over authenticated IPC (0 TCP ports by default).
    // Only bind the loopback-only, read-only Local Media Streaming Server if explicitly enabled in Settings.
#ifdef _WIN32
    const bool use_native_gui = (cfg.gui == 1 && !force_headless);
#else
    const bool use_native_gui = false;
#endif
    if (use_native_gui) {
        server.set_streaming_only_mode(true);
        if (cfg.get_runtime().local_server_enabled) {
            if (!server.start_background_server()) {
                hub.log("WARN", "Optional Local Media Streaming Server failed to bind 127.0.0.1:" + std::to_string(cfg.port) + " — continuing in zero-port IPC mode.");
            }
        } else {
            hub.log("INFO", "Security Mode: Native Desktop In-Process IPC active (Local Media Streaming Server OFF — 0 open TCP ports).");
        }
    } else {
        server.set_streaming_only_mode(force_streaming_only);
        if (!server.start()) {
            hub.log("ERROR", "Failed to start loopback HTTP server on 127.0.0.1:" + std::to_string(cfg.port));
            return 1;
        }
    }

    // Sweep any orphaned temporary staged upload files from previous crashed sessions
    td.sweep_upload_cache_dir();

    // Start TDLib engine asynchronously on a background thread so GUI and HTTP never block.
    td.start_async();

    // Smart Event-Driven / Periodic MTU Guard (runs ONLY when mtu_auto_fix_enabled=true; zero-op if MTU already matches)
    std::atomic<bool> mtu_stop{false};
    std::thread mtu_thread([&cfg, &hub, &mtu_stop]() {
        bool warned_admin = false;
        while (!mtu_stop.load(std::memory_order_relaxed)) {
            auto rs = cfg.get_runtime();
            int sleep_sec = std::clamp(rs.mtu_check_interval_sec, 5, 600);
            if (rs.mtu_auto_fix_enabled && !rs.net_iface_download.empty() && rs.net_iface_download != "auto") {
                auto r = tsb::check_and_apply_adapter_mtu(rs.net_iface_download, rs.mtu_target_value);
                if (r.changed) {
                    hub.log(r.ok ? "INFO" : "WARN", "MTU Guard: " + r.detail);
                    warned_admin = false;
                } else if (r.needs_admin && !warned_admin) {
                    hub.log("WARN", "MTU Guard: " + r.detail + " (further identical warnings suppressed for this session)");
                    warned_admin = true;
                }
                hub.io_trace("NET", "mtu_guard", r.adapter_name, 0, r.to_json());
            }
            for (int i = 0; i < sleep_sec * 2 && !mtu_stop.load(std::memory_order_relaxed); ++i) {
                std::this_thread::sleep_for(std::chrono::milliseconds(500));
            }
        }
    });

    // Sliding-Window Download/Stream Cache Evictor (deletes cached playback files older than stream_max_cache_seconds)
    std::thread cache_evict_thread([&td, &mtu_stop]() {
        while (!mtu_stop.load(std::memory_order_relaxed)) {
            td.evict_expired_stream_caches();
            for (int i = 0; i < 10 && !mtu_stop.load(std::memory_order_relaxed); ++i) {
                std::this_thread::sleep_for(std::chrono::milliseconds(500));
            }
        }
    });

    if (use_native_gui) {
        hub.log("INFO", "Control Room UI ready inside Native Desktop App (in-process IPC).");
    } else {
        hub.log("INFO", "Control Room UI ready at http://127.0.0.1:" + std::to_string(cfg.port) + "/ui");
    }
    hub.log("INFO", "Disk log file: " + hub.log_file_path());
    hub.log("INFO", "Trace log file: " + hub.trace_file_path());

#ifdef _WIN32
    if (use_native_gui) {
        // Runs native Win32 WebView2 window + System Tray until user clicks Exit in tray
        tsb::run_windows_gui(cfg, hub, server);

        hub.log("INFO", "Shutting down TeleStream Bot...");
        mtu_stop.store(true);
        if (mtu_thread.joinable()) mtu_thread.join();
        if (cache_evict_thread.joinable()) cache_evict_thread.join();
        server.stop_background_server();
        td.shutdown();
        hub.shutdown();
        return 0;
    }
#endif

    server.serve_forever();
    mtu_stop.store(true);
    if (mtu_thread.joinable()) mtu_thread.join();
    if (cache_evict_thread.joinable()) cache_evict_thread.join();
    td.shutdown();
    hub.shutdown();
    return 0;
}
