#include "../third_party/json.hpp"
#include <fstream>
#pragma once
#ifdef _WIN32

#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <shellapi.h>
#include <commdlg.h>
#include <objbase.h>
#include <dwmapi.h>
#include <winsock2.h>
#include <ws2tcpip.h>

#include "../third_party/WebView2.h"
#include "config.hpp"
#include "console_hub.hpp"

#include <atomic>
#include <filesystem>
#include <functional>
#include <string>
#include <thread>

namespace tsb {

namespace win_gui {

inline constexpr UINT WM_TRAYICON     = WM_APP + 1;
inline constexpr UINT WM_TSB_NAVIGATE = WM_APP + 2;
inline constexpr UINT ID_OPEN_WEBSITE = 1001;
inline constexpr UINT ID_SHOW_WINDOW  = 1002;
inline constexpr UINT ID_EXIT_APP     = 1003;

inline constexpr DWORD kDwmwaCaptionColor    = 35;
inline constexpr DWORD kDwmwaTextColor       = 36;
inline constexpr DWORD kColorTitleBarNavy    = 0x00743A0E; // #0E3A74 (BGR)
inline constexpr DWORD kColorTitleTextPink   = 0x008043FF; // #FF4380 (BGR)

inline constexpr const wchar_t* kLoadingHtml =
    L"<!DOCTYPE html>"
    L"<html><head><style>"
    L"*{margin:0;padding:0;box-sizing:border-box}"
    L"body{background:#1a1a2e;color:#eaeaea;font-family:'Segoe UI',sans-serif;"
    L"display:flex;align-items:center;justify-content:center;height:100vh}"
    L".wrap{text-align:center}"
    L"h1{font-size:1.8rem;margin-bottom:1rem;color:#e94560}"
    L".spinner{width:48px;height:48px;margin:1.5rem auto;border:4px solid #2a2a4a;"
    L"border-top:4px solid #e94560;border-radius:50%;animation:spin 0.8s linear infinite}"
    L"@keyframes spin{to{transform:rotate(360deg)}}"
    L"p{color:#a0a0a0;font-size:0.95rem}"
    L"</style></head><body>"
    L"<div class=\"wrap\">"
    L"<h1>TeleStream Bot</h1>"
    L"<div class=\"spinner\"></div>"
    L"<p>Starting server&#8230;</p>"
    L"</div></body></html>";

struct GuiState {
    HWND hwnd = nullptr;
    HICON hIcon = nullptr;
    NOTIFYICONDATAW nid{};
    bool tray_added = false;
    int port = 8080;
    ConsoleHub* hub = nullptr;
    ICoreWebView2Controller* controller = nullptr;
    ICoreWebView2* webview = nullptr;
    bool webview_ready = false;
    bool server_ready = false;
    bool fallback_launched = false;
    std::atomic<bool> quitting{false};
};

inline GuiState g_gui;

inline std::wstring utf8_to_wide(const std::string& s) {
    if (s.empty()) return L"";
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
    std::wstring out(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), out.data(), n);
    return out;
}

inline std::wstring get_exe_dir_w() {
    wchar_t buf[MAX_PATH * 2]{};
    DWORD len = GetModuleFileNameW(nullptr, buf, static_cast<DWORD>(std::size(buf)));
    std::wstring full(buf, len);
    auto pos = full.find_last_of(L"\\/");
    return (pos == std::wstring::npos) ? L"." : full.substr(0, pos);
}

inline void apply_titlebar_colors(HWND hwnd) {
    if (!hwnd) return;
    HMODULE hDwm = LoadLibraryW(L"dwmapi.dll");
    if (!hDwm) return;
    using DwmSetWindowAttributeFn = HRESULT (WINAPI*)(HWND, DWORD, LPCVOID, DWORD);
    auto fn = reinterpret_cast<DwmSetWindowAttributeFn>(GetProcAddress(hDwm, "DwmSetWindowAttribute"));
    if (fn) {
        DWORD caption = kColorTitleBarNavy;
        DWORD text = kColorTitleTextPink;
        fn(hwnd, kDwmwaCaptionColor, &caption, sizeof(caption));
        fn(hwnd, kDwmwaTextColor, &text, sizeof(text));
    }
    FreeLibrary(hDwm);
}

inline void open_in_browser(const std::wstring& url) {
    ShellExecuteW(nullptr, L"open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

inline void launch_fallback_browser(int port, ConsoleHub* hub) {
    if (g_gui.fallback_launched) return;
    g_gui.fallback_launched = true;
    std::wstring url = L"http://127.0.0.1:" + std::to_wstring(port) + L"/ui";
    std::wstring args = L"--app=" + url + L" --window-size=1280,820";
    if (hub) hub->log("WARN", "WebView2 unavailable — launching fallback desktop app window via Edge/Browser.");
    HINSTANCE h = ShellExecuteW(nullptr, L"open", L"msedge.exe", args.c_str(), nullptr, SW_SHOWNORMAL);
    if (reinterpret_cast<intptr_t>(h) <= 32) {
        open_in_browser(url);
    }
}

inline void show_main_window() {
    if (!g_gui.hwnd) return;
    const bool was_hidden = !IsWindowVisible(g_gui.hwnd);
    const bool was_minimized = (IsIconic(g_gui.hwnd) != FALSE);
    if (was_hidden || was_minimized) {
        // Restore cleanly even when minimized to taskbar (IsIconic=TRUE, IsWindowVisible=TRUE)
        ShowWindow(g_gui.hwnd, SW_RESTORE);
    } else {
        ShowWindow(g_gui.hwnd, SW_SHOW);
    }
    // Reliably bring to foreground across Windows focus-stealing restrictions
    HWND fg = GetForegroundWindow();
    DWORD fg_tid = fg ? GetWindowThreadProcessId(fg, nullptr) : 0;
    DWORD cur_tid = GetCurrentThreadId();
    bool attached = false;
    if (fg_tid != 0 && fg_tid != cur_tid) {
        attached = (AttachThreadInput(fg_tid, cur_tid, TRUE) != FALSE);
    }
    BringWindowToTop(g_gui.hwnd);
    SetForegroundWindow(g_gui.hwnd);
    SetActiveWindow(g_gui.hwnd);
    if (attached) {
        AttachThreadInput(fg_tid, cur_tid, FALSE);
    }
    apply_titlebar_colors(g_gui.hwnd);
    if (g_gui.controller) {
        RECT bounds{};
        GetClientRect(g_gui.hwnd, &bounds);
        g_gui.controller->put_Bounds(bounds);
        g_gui.controller->put_IsVisible(TRUE);
    }
    if (g_gui.hub) {
        g_gui.hub->io_trace("GUI", "tray_restore", "main_window", 0,
                            {{"was_hidden", was_hidden}, {"was_minimized", was_minimized}});
    }
}

inline void show_tray_menu(HWND hwnd) {
    HMENU hMenu = CreatePopupMenu();
    if (!hMenu) return;
    AppendMenuW(hMenu, MF_STRING, ID_SHOW_WINDOW, L"Show TeleStream Bot");
    AppendMenuW(hMenu, MF_STRING, ID_OPEN_WEBSITE, L"Open website in browser");
    AppendMenuW(hMenu, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(hMenu, MF_STRING, ID_EXIT_APP, L"Exit");

    POINT pt{};
    GetCursorPos(&pt);
    SetForegroundWindow(hwnd);
    TrackPopupMenu(hMenu, TPM_BOTTOMALIGN | TPM_LEFTALIGN | TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, nullptr);
    DestroyMenu(hMenu);
}

inline void navigate_if_ready() {
    if (g_gui.webview_ready && g_gui.server_ready && g_gui.webview) {
        std::wstring url = L"http://127.0.0.1:" + std::to_wstring(g_gui.port) + L"/ui";
        g_gui.webview->Navigate(url.c_str());
    }
}


// Convert UTF-16 std::wstring -> UTF-8 std::string
static inline std::string wstr_to_utf8(const std::wstring& ws) {
    if (ws.empty()) return {};
    int sz = WideCharToMultiByte(CP_UTF8, 0, ws.data(), static_cast<int>(ws.size()), nullptr, 0, nullptr, nullptr);
    if (sz <= 0) return {};
    std::string out(static_cast<size_t>(sz), '\0');
    WideCharToMultiByte(CP_UTF8, 0, ws.data(), static_cast<int>(ws.size()), out.data(), sz, nullptr, nullptr);
    return out;
}

static inline std::wstring utf8_to_wstr(const std::string& s) {
    if (s.empty()) return {};
    int sz = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (sz <= 0) return {};
    std::wstring out(static_cast<size_t>(sz), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), sz);
    return out;
}

// Native Win32 multi-file picker returning exact disk paths (0 bytes staged!)
inline std::vector<std::string> open_native_file_dialog() {
    std::vector<std::string> out;
    std::vector<wchar_t> buf(65536, L'\0');
    OPENFILENAMEW ofn{};
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = g_gui.hwnd;
    ofn.lpstrFilter = L"All Files (*.*)\0*.*\0Videos & Media\0*.mp4;*.mkv;*.mov;*.webm;*.avi;*.jpg;*.jpeg;*.png;*.webp;*.gif;*.mp3;*.flac\0";
    ofn.lpstrFile = buf.data();
    ofn.nMaxFile = static_cast<DWORD>(buf.size());
    ofn.Flags = OFN_EXPLORER | OFN_ALLOWMULTISELECT | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
    if (!GetOpenFileNameW(&ofn)) return out;
    const wchar_t* p = buf.data();
    std::wstring dir(p);
    p += dir.size() + 1;
    if (*p == L'\0') {
        out.push_back(wstr_to_utf8(dir));
    } else {
        while (*p != L'\0') {
            std::wstring fn(p);
            std::wstring full = dir;
            if (!full.empty() && full.back() != L'\\' && full.back() != L'/') full += L'\\';
            full += fn;
            out.push_back(wstr_to_utf8(full));
            p += fn.size() + 1;
        }
    }
    return out;
}

// WebView2 WebMessageReceived handler: extracts real Windows paths from ICoreWebView2File objects on drag-and-drop!
class WebMessageReceivedHandler final : public ICoreWebView2WebMessageReceivedEventHandler {
public:
    ULONG STDMETHODCALLTYPE AddRef() override { return ++ref_; }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG r = --ref_;
        if (r == 0) delete this;
        return r;
    }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, IID_ICoreWebView2WebMessageReceivedEventHandler)) {
            *ppv = static_cast<ICoreWebView2WebMessageReceivedEventHandler*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2* sender, ICoreWebView2WebMessageReceivedEventArgs* args) override {
        if (!sender || !args) return S_OK;
        ICoreWebView2WebMessageReceivedEventArgs2* args2 = nullptr;
        if (SUCCEEDED(args->QueryInterface(IID_ICoreWebView2WebMessageReceivedEventArgs2, reinterpret_cast<void**>(&args2))) && args2) {
            ICoreWebView2ObjectCollectionView* objs = nullptr;
            if (SUCCEEDED(args2->get_AdditionalObjects(&objs)) && objs) {
                UINT32 count = 0;
                if (SUCCEEDED(objs->get_Count(&count)) && count > 0) {
                    json arr = json::array();
                    for (UINT32 i = 0; i < count; ++i) {
                        IUnknown* unk = nullptr;
                        if (SUCCEEDED(objs->GetValueAtIndex(i, &unk)) && unk) {
                            ICoreWebView2File* wvFile = nullptr;
                            if (SUCCEEDED(unk->QueryInterface(IID_ICoreWebView2File, reinterpret_cast<void**>(&wvFile))) && wvFile) {
                                LPWSTR wpath = nullptr;
                                if (SUCCEEDED(wvFile->get_Path(&wpath)) && wpath) {
                                    std::string u8 = wstr_to_utf8(std::wstring(wpath));
                                    CoTaskMemFree(wpath);
                                    if (!u8.empty()) {
                                        std::error_code ec;
                                        std::filesystem::path fp = utf8_to_fs_path(u8);
                                        int64_t fsz = 0;
                                        if (std::filesystem::is_regular_file(fp, ec)) fsz = static_cast<int64_t>(std::filesystem::file_size(fp, ec));
                                        arr.push_back({{"path", u8}, {"name", fs_path_to_utf8(fp.filename())}, {"size", fsz}});
                                    }
                                }
                                wvFile->Release();
                            }
                            unk->Release();
                        }
                    }
                    if (!arr.empty()) {
                        if (g_gui.hub) g_gui.hub->log("INFO", "WebView2 zero-copy native drop: " + std::to_string(arr.size()) + " file(s) resolved directly from disk.");
                        std::string js = "window.__tsbOnNativeDroppedPaths && window.__tsbOnNativeDroppedPaths(" + arr.dump() + ");";
                        std::wstring wjs = utf8_to_wstr(js);
                        sender->ExecuteScript(wjs.c_str(), nullptr);
                    } else {
                        if (g_gui.hub) g_gui.hub->log("WARN", "WebView2 drop message had 0 resolvable ICoreWebView2File paths; invoking browser fallback.");
                        sender->ExecuteScript(L"window.__tsbOnNativeDropFallback && window.__tsbOnNativeDropFallback();", nullptr);
                    }
                }
                objs->Release();
            }
            args2->Release();
        }
        return S_OK;
    }
private:
    std::atomic<ULONG> ref_{1};
};

class ControllerCompletedHandler final : public ICoreWebView2CreateCoreWebView2ControllerCompletedHandler {
public:
    explicit ControllerCompletedHandler(HWND hwnd) : hwnd_(hwnd) {}

    ULONG STDMETHODCALLTYPE AddRef() override { return ++ref_; }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG r = --ref_;
        if (r == 0) delete this;
        return r;
    }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) ||
            IsEqualIID(riid, IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler)) {
            *ppv = static_cast<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }

    HRESULT STDMETHODCALLTYPE Invoke(HRESULT result, ICoreWebView2Controller* controller) override {
        if (FAILED(result) || !controller) {
            if (g_gui.hub) g_gui.hub->log("WARN", "WebView2 controller creation failed (HRESULT=" + std::to_string(result) + ").");
            ShowWindow(hwnd_, SW_HIDE);
            launch_fallback_browser(g_gui.port, g_gui.hub);
            return S_OK;
        }
        g_gui.controller = controller;
        g_gui.controller->AddRef();

        ICoreWebView2* wv = nullptr;
        if (SUCCEEDED(controller->get_CoreWebView2(&wv)) && wv) {
            g_gui.webview = wv;
            g_gui.webview_ready = true;
            // Disable native Edge/Chromium default right-click menu (Back/Refresh/Save as/Print/Inspect)
            // while keeping DOM contextmenu events 100% registrable for custom app menus.
            ICoreWebView2Settings* settings = nullptr;
            if (SUCCEEDED(wv->get_Settings(&settings)) && settings) {
                settings->put_AreDefaultContextMenusEnabled(FALSE);
                settings->put_AreDevToolsEnabled(FALSE);
                settings->put_IsStatusBarEnabled(FALSE);
                settings->Release();
            }
            EventRegistrationToken msg_tok{};
            wv->add_WebMessageReceived(new WebMessageReceivedHandler(), &msg_tok);
            RECT bounds{};
            GetClientRect(hwnd_, &bounds);
            controller->put_Bounds(bounds);
            controller->put_IsVisible(TRUE);

            if (g_gui.server_ready) {
                navigate_if_ready();
            } else {
                wv->NavigateToString(kLoadingHtml);
            }
            if (g_gui.hub) g_gui.hub->log("INFO", "Native Win32 WebView2 Control Room initialized.");
        }
        return S_OK;
    }

private:
    HWND hwnd_;
    std::atomic<ULONG> ref_{1};
};

class EnvironmentCompletedHandler final : public ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler {
public:
    explicit EnvironmentCompletedHandler(HWND hwnd) : hwnd_(hwnd) {}

    ULONG STDMETHODCALLTYPE AddRef() override { return ++ref_; }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG r = --ref_;
        if (r == 0) delete this;
        return r;
    }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) ||
            IsEqualIID(riid, IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler)) {
            *ppv = static_cast<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }

    HRESULT STDMETHODCALLTYPE Invoke(HRESULT result, ICoreWebView2Environment* env) override {
        if (FAILED(result) || !env) {
            if (g_gui.hub) g_gui.hub->log("WARN", "WebView2 environment creation failed (HRESULT=" + std::to_string(result) + ").");
            ShowWindow(hwnd_, SW_HIDE);
            launch_fallback_browser(g_gui.port, g_gui.hub);
            return S_OK;
        }
        auto* handler = new ControllerCompletedHandler(hwnd_);
        env->CreateCoreWebView2Controller(hwnd_, handler);
        handler->Release();
        return S_OK;
    }

private:
    HWND hwnd_;
    std::atomic<ULONG> ref_{1};
};


inline void save_win32_window_state(HWND hwnd) {
    if (!hwnd) return;
    WINDOWPLACEMENT wp{};
    wp.length = sizeof(WINDOWPLACEMENT);
    if (!GetWindowPlacement(hwnd, &wp)) return;
    bool maximized = (wp.showCmd == SW_SHOWMAXIMIZED);
    RECT rc = wp.rcNormalPosition;
    int w = rc.right - rc.left;
    int h = rc.bottom - rc.top;
    if (w < 400 || h < 300) return;
    try {
        nlohmann::json root = nlohmann::json::object();
        {
            std::ifstream ifs("telestreambot.settings.json");
            if (ifs.is_open()) { try { ifs >> root; } catch (...) { root = nlohmann::json::object(); } }
        }
        if (!root.is_object()) root = nlohmann::json::object();
        if (!root.contains("ui_state") || !root["ui_state"].is_object()) root["ui_state"] = nlohmann::json::object();
        root["ui_state"]["win_x"] = static_cast<int>(rc.left);
        root["ui_state"]["win_y"] = static_cast<int>(rc.top);
        root["ui_state"]["win_w"] = w;
        root["ui_state"]["win_h"] = h;
        root["ui_state"]["win_maximized"] = maximized;
        std::ofstream ofs("telestreambot.settings.json", std::ios::trunc);
        if (ofs.is_open()) { ofs << root.dump(2); ofs.flush(); }
    } catch (...) {}
}

inline void load_win32_window_state(int& x, int& y, int& w, int& h, bool& maximized) {
    try {
        std::ifstream ifs("telestreambot.settings.json");
        if (!ifs.is_open()) return;
        nlohmann::json root;
        ifs >> root;
        if (!root.is_object() || !root.contains("ui_state") || !root["ui_state"].is_object()) return;
        const auto& ui = root["ui_state"];
        int lw = ui.value("win_w", 0);
        int lh = ui.value("win_h", 0);
        int lx = ui.value("win_x", -1);
        int ly = ui.value("win_y", -1);
        if (lw >= 640 && lw <= 7680) w = lw;
        if (lh >= 480 && lh <= 4320) h = lh;
        int sw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        int sh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        if (lx >= -100 && lx < sw - 120) x = lx;
        if (ly >= -100 && ly < sh - 120) y = ly;
        maximized = ui.value("win_maximized", false);
    } catch (...) {}
}

inline LRESULT CALLBACK wnd_proc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    switch (msg) {
    case WM_EXITSIZEMOVE:
        save_win32_window_state(hwnd);
        return 0;

    case WM_SIZE:
        if (g_gui.controller) {
            RECT bounds{};
            GetClientRect(hwnd, &bounds);
            g_gui.controller->put_Bounds(bounds);
        }
        if (wParam == SIZE_MAXIMIZED || wParam == SIZE_RESTORED) {
            save_win32_window_state(hwnd);
        }
        return 0;

    case WM_GETMINMAXINFO: {
        auto* mmi = reinterpret_cast<MINMAXINFO*>(lParam);
        if (mmi) {
            mmi->ptMinTrackSize.x = 760;
            mmi->ptMinTrackSize.y = 540;
        }
        return 0;
    }

    case WM_CLOSE:
        save_win32_window_state(hwnd);
        // Hide to system tray instead of closing (exact Go TSB parity)
        ShowWindow(hwnd, SW_HIDE);
        return 0;

    case WM_TSB_NAVIGATE:
        g_gui.server_ready = true;
        navigate_if_ready();
        return 0;

    case WM_TRAYICON:
        switch (LOWORD(lParam)) {
        case WM_LBUTTONUP:
        case WM_LBUTTONDBLCLK:
            if (g_gui.fallback_launched) {
                open_in_browser(L"http://127.0.0.1:" + std::to_wstring(g_gui.port) + L"/ui");
            } else {
                show_main_window();
            }
            break;
        case WM_RBUTTONUP:
            show_tray_menu(hwnd);
            break;
        }
        return 0;

    case WM_COMMAND:
        switch (LOWORD(wParam)) {
        case ID_SHOW_WINDOW:
            if (g_gui.fallback_launched) {
                open_in_browser(L"http://127.0.0.1:" + std::to_wstring(g_gui.port) + L"/ui");
            } else {
                show_main_window();
            }
            break;
        case ID_OPEN_WEBSITE:
            open_in_browser(L"http://127.0.0.1:" + std::to_wstring(g_gui.port) + L"/ui");
            break;
        case ID_EXIT_APP:
            g_gui.quitting.store(true);
            DestroyWindow(hwnd);
            break;
        }
        return 0;

    case WM_DESTROY:
        if (g_gui.tray_added) {
            Shell_NotifyIconW(NIM_DELETE, &g_gui.nid);
            g_gui.tray_added = false;
        }
        if (g_gui.webview) {
            g_gui.webview->Release();
            g_gui.webview = nullptr;
        }
        if (g_gui.controller) {
            g_gui.controller->Close();
            g_gui.controller->Release();
            g_gui.controller = nullptr;
        }
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wParam, lParam);
}

inline bool probe_local_http(int port) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return false;
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(port));
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    bool ok = (connect(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
    closesocket(s);
    return ok;
}

inline bool init_webview2(HWND hwnd, ConsoleHub& hub) {
    namespace fs = std::filesystem;
    std::wstring exe_dir = get_exe_dir_w();
    std::wstring loader_path = exe_dir + L"\\WebView2Loader.dll";

    HMODULE hLoader = LoadLibraryW(loader_path.c_str());
    if (!hLoader) {
        hLoader = LoadLibraryW(L"WebView2Loader.dll");
    }
    if (!hLoader) {
        hub.log("WARN", "WebView2Loader.dll not found next to tsb.exe; falling back to Edge/Browser app window.");
        return false;
    }

    using CreateEnvFn = HRESULT (STDAPICALLTYPE*)(
        PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions*,
        ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);
    auto create_env = reinterpret_cast<CreateEnvFn>(
        GetProcAddress(hLoader, "CreateCoreWebView2EnvironmentWithOptions"));
    if (!create_env) {
        hub.log("WARN", "CreateCoreWebView2EnvironmentWithOptions export missing in WebView2Loader.dll.");
        return false;
    }

    // Prepare fresh WebView2 session profile directory (same as Go TSB prepareWebViewDataPath)
    std::error_code ec;
    fs::path session_dir = fs::path(exe_dir) / "cache" / "webview2" / "session";
    fs::remove_all(session_dir, ec);
    fs::create_directories(session_dir, ec);

    auto* handler = new EnvironmentCompletedHandler(hwnd);
    HRESULT hr = create_env(nullptr, session_dir.wstring().c_str(), nullptr, handler);
    handler->Release();
    if (FAILED(hr)) {
        hub.log("WARN", "CreateCoreWebView2EnvironmentWithOptions failed (HRESULT=" + std::to_string(hr) + ").");
        return false;
    }
    return true;
}

inline void run_windows_gui(const AppConfig& cfg, ConsoleHub& hub) {
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

    HINSTANCE hInst = GetModuleHandleW(nullptr);
    g_gui.port = cfg.port;
    g_gui.hub = &hub;

    // Load embedded original TSB icon ("APP" string resource or numeric ID 1)
    HICON hIcon = static_cast<HICON>(LoadImageW(hInst, L"APP", IMAGE_ICON, 0, 0, LR_DEFAULTSIZE | LR_SHARED));
    if (!hIcon) hIcon = static_cast<HICON>(LoadImageW(hInst, MAKEINTRESOURCEW(1), IMAGE_ICON, 0, 0, LR_DEFAULTSIZE | LR_SHARED));
    if (!hIcon) hIcon = LoadIconW(nullptr, MAKEINTRESOURCEW(32512));
    g_gui.hIcon = hIcon;

    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.style = CS_HREDRAW | CS_VREDRAW;
    wc.lpfnWndProc = wnd_proc;
    wc.hInstance = hInst;
    wc.hIcon = hIcon;
    wc.hIconSm = hIcon;
    wc.hCursor = LoadCursorW(nullptr, MAKEINTRESOURCEW(32512));
    wc.hbrBackground = CreateSolidBrush(RGB(0x1a, 0x1a, 0x2e));
    wc.lpszClassName = L"TeleStreamBotWindowClass";
    RegisterClassExW(&wc);

    int screen_w = GetSystemMetrics(SM_CXSCREEN);
    int screen_h = GetSystemMetrics(SM_CYSCREEN);
    int width = 1280, height = 820;
    int x = std::max(0, (screen_w - width) / 2);
    int y = std::max(0, (screen_h - height) / 2);
    bool start_maximized = true;
    try {
        auto ui_st = cfg.get_runtime().ui_state;
        if (ui_st.is_object()) {
            if (ui_st.contains("win_w") && ui_st["win_w"].is_number_integer()) {
                int w = ui_st["win_w"].get<int>();
                if (w >= 760 && w <= screen_w) width = w;
            }
            if (ui_st.contains("win_h") && ui_st["win_h"].is_number_integer()) {
                int h = ui_st["win_h"].get<int>();
                if (h >= 540 && h <= screen_h) height = h;
            }
            if (ui_st.contains("win_x") && ui_st["win_x"].is_number_integer()) {
                int sx = ui_st["win_x"].get<int>();
                if (sx >= -40 && sx < screen_w - 200) x = sx;
            }
            if (ui_st.contains("win_y") && ui_st["win_y"].is_number_integer()) {
                int sy = ui_st["win_y"].get<int>();
                if (sy >= -20 && sy < screen_h - 120) y = sy;
            }
            if (ui_st.contains("win_maximized") && ui_st["win_maximized"].is_boolean()) {
                start_maximized = ui_st["win_maximized"].get<bool>();
            }
        }
    } catch (...) {}

    HWND hwnd = CreateWindowExW(
        0,
        L"TeleStreamBotWindowClass",
        L"TeleStream Bot",
        WS_OVERLAPPEDWINDOW,
        x, y, width, height,
        nullptr, nullptr, hInst, nullptr);
    g_gui.hwnd = hwnd;

    apply_titlebar_colors(hwnd);
    SendMessageW(hwnd, WM_SETICON, ICON_SMALL, reinterpret_cast<LPARAM>(hIcon));
    SendMessageW(hwnd, WM_SETICON, ICON_BIG, reinterpret_cast<LPARAM>(hIcon));

    // Setup Windows System Tray icon
    g_gui.nid = {};
    g_gui.nid.cbSize = sizeof(NOTIFYICONDATAW);
    g_gui.nid.hWnd = hwnd;
    g_gui.nid.uID = 1;
    g_gui.nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    g_gui.nid.uCallbackMessage = WM_TRAYICON;
    g_gui.nid.hIcon = hIcon;
    lstrcpynW(g_gui.nid.szTip, L"TeleStream Bot", static_cast<int>(std::size(g_gui.nid.szTip)));
    if (Shell_NotifyIconW(NIM_ADD, &g_gui.nid)) {
        g_gui.tray_added = true;
    }

    // Initialize WebView2; if unavailable, hide empty frame and launch Edge app-mode window
    if (init_webview2(hwnd, hub)) {
        ShowWindow(hwnd, start_maximized ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL);
        UpdateWindow(hwnd);
    } else {
        ShowWindow(hwnd, SW_HIDE);
        launch_fallback_browser(cfg.port, &hub);
    }

    // Background thread waits for HTTP server readiness and notifies UI thread
    std::thread waiter([port = cfg.port, hwnd]() {
        for (int i = 0; i < 120 && !g_gui.quitting.load(); ++i) {
            if (probe_local_http(port)) {
                PostMessageW(hwnd, WM_TSB_NAVIGATE, 0, 0);
                return;
            }
            Sleep(150);
        }
    });
    waiter.detach();

    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }

    CoUninitialize();
}

} // namespace win_gui

inline std::vector<std::string> open_native_file_dialog() {
    return win_gui::open_native_file_dialog();
}

inline void run_windows_gui(const AppConfig& cfg, ConsoleHub& hub) {
    win_gui::run_windows_gui(cfg, hub);
}

} // namespace tsb

#endif // _WIN32
