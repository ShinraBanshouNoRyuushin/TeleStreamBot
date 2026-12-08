#include "config.hpp"
#include "console_hub.hpp"
#include "http_server.hpp"
#include "tdlib_client.hpp"

#include <csignal>
#include <iostream>
#include <string>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <shellapi.h>
#endif

namespace {
tsb::HttpServer* g_server = nullptr;
tsb::TdEngine* g_td = nullptr;

void handle_signal(int) {
    if (g_server) g_server->stop();
    if (g_td) g_td->shutdown();
}

void open_gui_window_if_enabled(const tsb::AppConfig& cfg) {
    if (cfg.gui != 1) return;
#ifdef _WIN32
    std::string url = "http://127.0.0.1:" + std::to_string(cfg.port) + "/ui";
    std::string args = "--app=" + url + " --window-size=1280,820";
    // Prefer Edge/Chrome app-mode window for native desktop feel; fallback to default browser
    HINSTANCE h = ShellExecuteA(nullptr, "open", "msedge.exe", args.c_str(), nullptr, SW_SHOWNORMAL);
    if (reinterpret_cast<intptr_t>(h) <= 32) {
        ShellExecuteA(nullptr, "open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    }
#endif
}
} // namespace

int main(int argc, char** argv) {
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
    SetConsoleTitleA("TeleStream Bot (C++20 + TDLib)");
#endif

    tsb::AppConfig cfg;
    cfg.load_from_env_and_file("telestreambot.env");

    for (int i = 1; i < argc; ++i) {
        std::string arg = argv[i];
        if (arg == "--version") {
            std::cout << "TeleStream Bot " << tsb::kVersionString << "\n";
            return 0;
        }
        if (arg == "--ui-preview") {
            cfg.ui_preview = true;
        } else if (arg.rfind("--port=", 0) == 0) {
            cfg.port = std::stoi(arg.substr(7));
            cfg.host = "http://127.0.0.1:" + std::to_string(cfg.port);
        } else if (arg.rfind("--settings=", 0) == 0) {
            cfg.settings_path = arg.substr(11);
        }
    }

    tsb::ConsoleHub hub;
    tsb::TdEngine td(cfg, hub);
    tsb::HttpServer server(cfg, hub, td);

    g_server = &server;
    g_td = &td;
    std::signal(SIGINT, handle_signal);
    std::signal(SIGTERM, handle_signal);

    std::string td_err;
    if (!td.start(td_err) && !cfg.ui_preview) {
        hub.log("WARN", "Starting HTTP Control Room without active TDLib connection: " + td_err);
    }

    if (!server.start()) {
        return 1;
    }

    std::cout << "\n"
              << "╔══════════════════════════════════════════════════════════════════╗\n"
              << "║               📺 TeleStream Bot (C++20 + TDLib)                  ║\n"
              << "║  Version: " << tsb::kVersionString << " (TDLib " << td.tdlib_version() << ")\n"
              << "╠══════════════════════════════════════════════════════════════════╣\n"
              << "║  Status:  🟢 Running                                              ║\n"
              << "║  Port:    " << cfg.port << "\n"
              << "║  Web UI:  " << cfg.host << "/ui\n"
              << "╚══════════════════════════════════════════════════════════════════╝\n\n";

    open_gui_window_if_enabled(cfg);
    server.serve_forever();
    td.shutdown();
    return 0;
}
