#pragma once
#include "config.hpp"
#include "console_hub.hpp"
#include "crypto_utils.hpp"
#include "embedded_assets.hpp"
#include "tdlib_client.hpp"
#include "../third_party/json.hpp"

#include <atomic>
#include <cctype>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <mutex>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
using socket_t = SOCKET;
inline constexpr socket_t kInvalidSocket = INVALID_SOCKET;
inline void close_socket(socket_t s) { closesocket(s); }
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>
using socket_t = int;
inline constexpr socket_t kInvalidSocket = -1;
inline void close_socket(socket_t s) { ::close(s); }
#endif

namespace tsb {

using json = nlohmann::json;

struct ByteRange {
    int64_t start = 0;
    int64_t end = 0;
    bool valid = false;
};

inline ByteRange parse_http_range(const std::string& header, int64_t file_size) {
    ByteRange r;
    if (file_size <= 0) return r;
    std::string h = to_lower_copy(trim_copy(header));
    if (h.rfind("bytes=", 0) != 0) return r;
    std::string spec = h.substr(6);
    auto comma = spec.find(',');
    if (comma != std::string::npos) spec = spec.substr(0, comma);
    auto dash = spec.find('-');
    if (dash == std::string::npos) return r;

    std::string s_start = trim_copy(spec.substr(0, dash));
    std::string s_end = trim_copy(spec.substr(dash + 1));

    try {
        if (s_start.empty() && !s_end.empty()) {
            int64_t suffix = std::stoll(s_end);
            if (suffix <= 0) return r;
            r.start = std::max<int64_t>(0, file_size - suffix);
            r.end = file_size - 1;
        } else if (!s_start.empty()) {
            r.start = std::stoll(s_start);
            r.end = s_end.empty() ? (file_size - 1) : std::stoll(s_end);
        } else {
            return r;
        }
    } catch (...) {
        return r;
    }

    if (r.start < 0 || r.start >= file_size) return r;
    if (r.end >= file_size) r.end = file_size - 1;
    if (r.end < r.start) return r;
    r.valid = true;
    return r;
}

inline std::string url_decode(std::string_view s) {
    std::string out;
    out.reserve(s.size());
    for (size_t i = 0; i < s.size(); ++i) {
        if (s[i] == '%' && i + 2 < s.size()) {
            auto hex_val = [](char c) -> int {
                if (c >= '0' && c <= '9') return c - '0';
                if (c >= 'a' && c <= 'f') return c - 'a' + 10;
                if (c >= 'A' && c <= 'F') return c - 'A' + 10;
                return -1;
            };
            int hi = hex_val(s[i + 1]);
            int lo = hex_val(s[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out.push_back(static_cast<char>((hi << 4) | lo));
                i += 2;
                continue;
            }
        } else if (s[i] == '+') {
            out.push_back(' ');
            continue;
        }
        out.push_back(s[i]);
    }
    return out;
}

struct HttpRequest {
    std::string method;
    std::string raw_target;
    std::string path;
    std::unordered_map<std::string, std::string> query;
    std::unordered_map<std::string, std::string> headers; // lowercase keys
    std::string body;
};

inline bool detect_ffmpeg_available() {
    namespace fs = std::filesystem;
#ifdef _WIN32
    for (const char* rel : {"ffmpeg/bin/ffmpeg.exe", "ffmpeg.exe"}) {
        if (fs::exists(rel)) return true;
    }
    const char* path_env = std::getenv("PATH");
    if (path_env) {
        std::istringstream iss(path_env);
        std::string dir;
        while (std::getline(iss, dir, ';')) {
            if (!dir.empty() && fs::exists(fs::path(dir) / "ffmpeg.exe")) return true;
        }
    }
#else
    for (const char* pth : {"/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg"}) {
        if (fs::exists(pth)) return true;
    }
#endif
    return false;
}

class HttpServer {
public:
    HttpServer(AppConfig& cfg, ConsoleHub& hub, TdEngine& td)
        : cfg_(cfg), hub_(hub), td_(td) {
        hub_.set_broadcast_cb([this](const std::string& msg) { broadcast_ws(msg); });
    }

    ~HttpServer() { stop(); }

    bool start() {
#ifdef _WIN32
        WSADATA wsa{};
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
            hub_.log("ERROR", "WSAStartup failed");
            return false;
        }
#endif
        listen_fd_ = ::socket(AF_INET, SOCK_STREAM, 0);
        if (listen_fd_ == kInvalidSocket) {
            hub_.log("ERROR", "Failed to create listen socket");
            return false;
        }

        int opt = 1;
        setsockopt(listen_fd_, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&opt), sizeof(opt));

        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_ANY);
        addr.sin_port = htons(static_cast<uint16_t>(cfg_.port));

        if (::bind(listen_fd_, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0) {
            hub_.log("ERROR", "Failed to bind port " + std::to_string(cfg_.port));
            close_socket(listen_fd_);
            listen_fd_ = kInvalidSocket;
            return false;
        }
        if (::listen(listen_fd_, 128) != 0) {
            hub_.log("ERROR", "Failed to listen on port " + std::to_string(cfg_.port));
            close_socket(listen_fd_);
            listen_fd_ = kInvalidSocket;
            return false;
        }

        running_.store(true);
        hub_.log("INFO", "C++20 HTTP/WebSocket server listening on :" + std::to_string(cfg_.port));
        return true;
    }

    void serve_forever() {
        while (running_.load(std::memory_order_relaxed)) {
            sockaddr_in cli{};
            socklen_t cli_len = sizeof(cli);
            socket_t fd = ::accept(listen_fd_, reinterpret_cast<sockaddr*>(&cli), &cli_len);
            if (fd == kInvalidSocket) {
                if (!running_.load()) break;
                continue;
            }
            int nodelay = 1;
            setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&nodelay), sizeof(nodelay));

            active_threads_.fetch_add(1, std::memory_order_relaxed);
            std::thread([this, fd]() {
                handle_connection(fd);
                active_threads_.fetch_sub(1, std::memory_order_relaxed);
            }).detach();
        }
    }

    void stop() {
        if (!running_.exchange(false)) return;
        if (listen_fd_ != kInvalidSocket) {
            close_socket(listen_fd_);
            listen_fd_ = kInvalidSocket;
        }
        std::lock_guard<std::mutex> lk(ws_mu_);
        for (socket_t s : ws_clients_) close_socket(s);
        ws_clients_.clear();
#ifdef _WIN32
        WSACleanup();
#endif
    }

private:
    static bool send_all(socket_t fd, const char* data, size_t len) {
        size_t sent = 0;
        while (sent < len) {
            auto n = ::send(fd, data + sent, static_cast<int>(len - sent), 0);
            if (n <= 0) return false;
            sent += static_cast<size_t>(n);
        }
        return true;
    }

    static bool send_ws_frame(socket_t fd, uint8_t opcode, const std::string& payload) {
        std::string frame;
        frame.reserve(payload.size() + 10);
        frame.push_back(static_cast<char>(0x80 | (opcode & 0x0F)));
        if (payload.size() <= 125) {
            frame.push_back(static_cast<char>(payload.size()));
        } else if (payload.size() <= 65535) {
            frame.push_back(static_cast<char>(126));
            frame.push_back(static_cast<char>((payload.size() >> 8) & 0xFF));
            frame.push_back(static_cast<char>(payload.size() & 0xFF));
        } else {
            frame.push_back(static_cast<char>(127));
            uint64_t sz = payload.size();
            for (int i = 7; i >= 0; --i) frame.push_back(static_cast<char>((sz >> (i * 8)) & 0xFF));
        }
        frame.append(payload);
        return send_all(fd, frame.data(), frame.size());
    }

    void broadcast_ws(const std::string& text) {
        std::lock_guard<std::mutex> lk(ws_mu_);
        for (auto it = ws_clients_.begin(); it != ws_clients_.end();) {
            if (!send_ws_frame(*it, 0x1, text)) {
                close_socket(*it);
                it = ws_clients_.erase(it);
            } else {
                ++it;
            }
        }
    }

    static bool read_http_request(socket_t fd, HttpRequest& req) {
        std::string raw;
        raw.reserve(4096);
        char buf[4096];
        size_t header_end = std::string::npos;

        while (header_end == std::string::npos) {
            auto n = ::recv(fd, buf, sizeof(buf), 0);
            if (n <= 0) return false;
            raw.append(buf, static_cast<size_t>(n));
            header_end = raw.find("\r\n\r\n");
            if (raw.size() > 1024 * 1024) return false;
        }

        std::string head = raw.substr(0, header_end);
        std::string rest = raw.substr(header_end + 4);

        std::istringstream iss(head);
        std::string req_line;
        if (!std::getline(iss, req_line)) return false;
        if (!req_line.empty() && req_line.back() == '\r') req_line.pop_back();

        std::istringstream rl(req_line);
        std::string version;
        if (!(rl >> req.method >> req.raw_target >> version)) return false;

        auto qpos = req.raw_target.find('?');
        if (qpos == std::string::npos) {
            req.path = req.raw_target;
        } else {
            req.path = req.raw_target.substr(0, qpos);
            std::string qs = req.raw_target.substr(qpos + 1);
            std::istringstream qss(qs);
            std::string kv;
            while (std::getline(qss, kv, '&')) {
                auto eq = kv.find('=');
                if (eq == std::string::npos) {
                    req.query[url_decode(kv)] = "";
                } else {
                    req.query[url_decode(kv.substr(0, eq))] = url_decode(kv.substr(eq + 1));
                }
            }
        }

        std::string line;
        while (std::getline(iss, line)) {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            auto colon = line.find(':');
            if (colon == std::string::npos) continue;
            std::string k = to_lower_copy(trim_copy(line.substr(0, colon)));
            std::string v = trim_copy(line.substr(colon + 1));
            req.headers[k] = v;
        }

        size_t content_len = 0;
        if (auto it = req.headers.find("content-length"); it != req.headers.end()) {
            try { content_len = static_cast<size_t>(std::stoull(it->second)); } catch (...) {}
        }
        if (content_len > 32 * 1024 * 1024) return false;

        req.body = std::move(rest);
        while (req.body.size() < content_len) {
            auto n = ::recv(fd, buf, sizeof(buf), 0);
            if (n <= 0) break;
            req.body.append(buf, static_cast<size_t>(n));
        }
        if (req.body.size() > content_len) req.body.resize(content_len);
        return true;
    }

    static void send_response(socket_t fd, int status, const std::string& status_text,
                              const std::string& content_type, const char* body, size_t body_len,
                              const std::vector<std::pair<std::string, std::string>>& extra_headers = {},
                              bool head_only = false) {
        std::ostringstream oss;
        oss << "HTTP/1.1 " << status << " " << status_text << "\r\n";
        oss << "Content-Type: " << content_type << "\r\n";
        oss << "Content-Length: " << body_len << "\r\n";
        oss << "X-Content-Type-Options: nosniff\r\n";
        oss << "Connection: close\r\n";
        for (const auto& [k, v] : extra_headers) {
            oss << k << ": " << v << "\r\n";
        }
        oss << "\r\n";
        std::string hdr = oss.str();
        send_all(fd, hdr.data(), hdr.size());
        if (!head_only && body && body_len > 0) {
            send_all(fd, body, body_len);
        }
    }

    static void send_json(socket_t fd, int status, const json& j) {
        std::string s = j.dump();
        const char* st = (status == 200) ? "OK" : (status == 400 ? "Bad Request" : (status == 503 ? "Service Unavailable" : "Error"));
        send_response(fd, status, st, "application/json; charset=utf-8", s.data(), s.size());
    }

    void handle_websocket(socket_t fd, const HttpRequest& req) {
        auto it = req.headers.find("sec-websocket-key");
        if (it == req.headers.end()) {
            send_json(fd, 400, {{"error", "missing Sec-WebSocket-Key"}});
            close_socket(fd);
            return;
        }
        std::string accept_key = crypto::websocket_accept_key(it->second);
        std::ostringstream oss;
        oss << "HTTP/1.1 101 Switching Protocols\r\n"
            << "Upgrade: websocket\r\n"
            << "Connection: Upgrade\r\n"
            << "Sec-WebSocket-Accept: " << accept_key << "\r\n\r\n";
        std::string hs = oss.str();
        if (!send_all(fd, hs.data(), hs.size())) {
            close_socket(fd);
            return;
        }

        {
            std::lock_guard<std::mutex> lk(ws_mu_);
            ws_clients_.insert(fd);
        }

        // Read loop for RFC 6455 masked client frames
        uint8_t hdr[2];
        while (running_.load(std::memory_order_relaxed)) {
            auto n = ::recv(fd, reinterpret_cast<char*>(hdr), 2, MSG_WAITALL);
            if (n != 2) break;
            uint8_t opcode = hdr[0] & 0x0F;
            bool masked = (hdr[1] & 0x80) != 0;
            uint64_t plen = hdr[1] & 0x7F;
            if (plen == 126) {
                uint8_t ext[2];
                if (::recv(fd, reinterpret_cast<char*>(ext), 2, MSG_WAITALL) != 2) break;
                plen = (static_cast<uint64_t>(ext[0]) << 8) | ext[1];
            } else if (plen == 127) {
                uint8_t ext[8];
                if (::recv(fd, reinterpret_cast<char*>(ext), 8, MSG_WAITALL) != 8) break;
                plen = 0;
                for (int i = 0; i < 8; ++i) plen = (plen << 8) | ext[i];
            }
            if (plen > 2 * 1024 * 1024) break;
            uint8_t mask_key[4]{};
            if (masked && ::recv(fd, reinterpret_cast<char*>(mask_key), 4, MSG_WAITALL) != 4) break;
            std::string payload(static_cast<size_t>(plen), '\0');
            if (plen > 0 && ::recv(fd, payload.data(), static_cast<int>(plen), MSG_WAITALL) != static_cast<int>(plen)) break;
            if (masked) {
                for (size_t i = 0; i < payload.size(); ++i) payload[i] ^= static_cast<char>(mask_key[i % 4]);
            }

            if (opcode == 0x8) break; // Close
            if (opcode == 0x9) { // Ping -> Pong
                send_ws_frame(fd, 0xA, payload);
                continue;
            }
            if (opcode == 0x1) {
                try {
                    json m = json::parse(payload);
                    std::string t = m.value("type", "");
                    if (t == "ping") {
                        send_ws_frame(fd, 0x1, json{{"type", "pong"}, {"data", nullptr}}.dump());
                    } else if (t == "playback_status" && m.contains("payload") && m["payload"].is_object()) {
                        const auto& p = m["payload"];
                        PlaybackSession s;
                        s.session_id = p.value("session_id", "");
                        s.media_id = p.value("media_id", 0);
                        s.file_name = p.value("file_name", "");
                        s.title = p.value("title", "");
                        s.current_time = p.value("current_time", 0.0);
                        s.duration = p.value("duration", 0.0);
                        s.paused = p.value("paused", false);
                        s.ended = p.value("ended", false);
                        s.volume = p.value("volume", 1.0);
                        s.muted = p.value("muted", false);
                        s.playback_rate = p.value("playback_rate", 1.0);
                        s.buffered_percent = p.value("buffered_percent", 0.0);
                        s.fullscreen = p.value("fullscreen", false);
                        s.last_update = std::chrono::steady_clock::now();
                        if (!s.session_id.empty()) hub_.update_playback(s);
                    } else if (t == "session_end" && m.contains("payload") && m["payload"].is_object()) {
                        hub_.remove_playback(m["payload"].value("session_id", ""));
                    }
                } catch (...) {}
            }
        }

        {
            std::lock_guard<std::mutex> lk(ws_mu_);
            ws_clients_.erase(fd);
        }
        close_socket(fd);
    }

    static std::vector<std::string> split_path(const std::string& p) {
        std::vector<std::string> parts;
        std::istringstream iss(p);
        std::string seg;
        while (std::getline(iss, seg, '/')) {
            if (!seg.empty()) parts.push_back(seg);
        }
        return parts;
    }

    void handle_stream(socket_t fd, const HttpRequest& req, const std::vector<std::string>& parts) {
        if (parts.size() < 2) {
            send_json(fd, 400, {{"error", "missing messageID"}});
            return;
        }
        int64_t msg_id = 0;
        try { msg_id = std::stoll(parts[1]); } catch (...) {
            send_json(fd, 400, {{"error", "invalid messageID"}});
            return;
        }
        std::string auth_hash = (parts.size() >= 3) ? parts[2] : "";
        if (auth_hash.empty()) {
            if (auto it = req.query.find("hash"); it != req.query.end()) auth_hash = it->second;
        }
        if (auth_hash.empty()) {
            send_json(fd, 400, {{"error", "missing hash param"}});
            return;
        }

        auto worker = td_.get_next_worker();
        if (!worker) {
            send_json(fd, 503, {{"error", "no active TDLib worker available"}});
            return;
        }
        std::string err;
        auto fi = td_.resolve_message_file(worker, cfg_.log_channel_id, msg_id, err);
        if (!fi) {
            send_json(fd, 400, {{"error", err}});
            return;
        }

        int64_t start = 0, end = std::max<int64_t>(0, fi->file_size - 1);
        int status = 200;
        std::string status_text = "OK";
        std::vector<std::pair<std::string, std::string>> hdrs = {
            {"Accept-Ranges", "bytes"},
            {"Content-Disposition", (req.query.count("d") && req.query.at("d") == "true" ? "attachment" : "inline") +
                                    std::string("; filename=\"") + fi->file_name + "\""}
        };

        if (auto it = req.headers.find("range"); it != req.headers.end() && !it->second.empty()) {
            auto r = parse_http_range(it->second, fi->file_size);
            if (!r.valid) {
                send_json(fd, 416, {{"error", "invalid Range header"}});
                return;
            }
            start = r.start;
            end = r.end;
            status = 206;
            status_text = "Partial Content";
            hdrs.emplace_back("Content-Range", "bytes " + std::to_string(start) + "-" + std::to_string(end) + "/" + std::to_string(fi->file_size));
        }

        int64_t content_len = (fi->file_size > 0) ? (end - start + 1) : 0;
        std::string mime = fi->mime_type.empty() ? "application/octet-stream" : fi->mime_type;

        std::ostringstream oss;
        oss << "HTTP/1.1 " << status << " " << status_text << "\r\n"
            << "Content-Type: " << mime << "\r\n"
            << "Content-Length: " << content_len << "\r\n"
            << "X-Content-Type-Options: nosniff\r\n"
            << "Connection: close\r\n";
        for (const auto& [k, v] : hdrs) oss << k << ": " << v << "\r\n";
        oss << "\r\n";
        std::string raw_hdr = oss.str();
        if (!send_all(fd, raw_hdr.data(), raw_hdr.size())) return;
        if (req.method == "HEAD" || content_len <= 0) return;

        hub_.inc_streams();
        std::atomic<bool> cancelled{false};
        std::string serr;
        td_.stream_range(cfg_.log_channel_id, msg_id, start, end, cancelled,
                         [&](const char* data, size_t len) -> bool {
                             if (!send_all(fd, data, len)) {
                                 cancelled.store(true);
                                 return false;
                             }
                             return true;
                         }, serr);
        hub_.dec_streams();
    }

    void handle_connection(socket_t fd) {
        HttpRequest req;
        if (!read_http_request(fd, req)) {
            close_socket(fd);
            return;
        }
        hub_.inc_requests();

        if (req.path == "/ws") {
            handle_websocket(fd, req);
            return;
        }

        bool head_only = (req.method == "HEAD");
        static const std::vector<std::pair<std::string, std::string>> kNoStore = {
            {"Cache-Control", "no-store, no-cache, must-revalidate, max-age=0"},
            {"Pragma", "no-cache"},
            {"Expires", "0"}
        };

        if (req.path == "/") {
            send_json(fd, 200, {
                {"message", "Server is running."},
                {"ok", true},
                {"uptime", hub_.uptime_str()},
                {"version", kVersionString},
                {"engine", "C++20 + TDLib " + td_.tdlib_version()}
            });
            close_socket(fd);
            return;
        }

        if (req.path == "/ui") {
            auto asset = assets::find_asset("control_room.html");
            if (asset) {
                send_response(fd, 200, "OK", std::string(asset->content_type),
                              reinterpret_cast<const char*>(asset->data), asset->size, kNoStore, head_only);
            } else {
                send_json(fd, 404, {{"error", "UI asset missing"}});
            }
            close_socket(fd);
            return;
        }

        if (req.path.rfind("/static/", 0) == 0) {
            std::string name = req.path.substr(8);
            auto asset = assets::find_asset(name);
            if (asset) {
                send_response(fd, 200, "OK", std::string(asset->content_type),
                              reinterpret_cast<const char*>(asset->data), asset->size, kNoStore, head_only);
            } else {
                send_json(fd, 404, {{"error", "static asset not found"}});
            }
            close_socket(fd);
            return;
        }

        if (req.path.rfind("/playlist/", 0) == 0) {
            std::string name = req.path.substr(10);
            if (name.find("..") != std::string::npos || name.find('/') != std::string::npos || name.find('\\') != std::string::npos) {
                send_json(fd, 400, {{"error", "invalid playlist filename"}});
            } else {
                std::ifstream ifs(std::filesystem::path("playlist") / name, std::ios::binary);
                if (!ifs) {
                    send_json(fd, 404, {{"error", "playlist not found"}});
                } else {
                    std::string content((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
                    send_response(fd, 200, "OK", "application/vnd.apple.mpegurl; charset=utf-8",
                                  content.data(), content.size(), {}, head_only);
                }
            }
            close_socket(fd);
            return;
        }

        if (req.path == "/api/console") {
            std::string since = req.query.count("since") ? req.query["since"] : "";
            send_json(fd, 200, hub_.console_history_json(since));
            close_socket(fd);
            return;
        }

        if (req.path == "/api/metrics") {
            send_json(fd, 200, hub_.metrics_json(active_threads_.load(std::memory_order_relaxed) + 2));
            close_socket(fd);
            return;
        }

        if (req.path == "/api/integrity") {
            send_json(fd, 200, ConsoleHub::integrity_json());
            close_socket(fd);
            return;
        }

        if (req.path == "/api/active-streams") {
            send_json(fd, 200, hub_.active_streams_json());
            close_socket(fd);
            return;
        }

        if (req.path == "/api/config/playback") {
            send_json(fd, 200, {
                {"mode", cfg_.web_playback},
                {"transcodeAvailable", detect_ffmpeg_available()},
                {"modes", {{"auto", 0}, {"native", 1}, {"transcode", 2}, {"wasm", 3}}}
            });
            close_socket(fd);
            return;
        }

        if (req.path == "/api/transcode/check") {
            send_json(fd, 200, {{"available", detect_ffmpeg_available()}});
            close_socket(fd);
            return;
        }

        if (req.path == "/api/config/userbot-settings" && req.method == "GET") {
            auto workers = td_.get_worker_status_json();
            send_json(fd, 200, {
                {"settings", cfg_.get_runtime().to_json()},
                {"username_resolve_ready", false},
                {"workers", workers},
                {"worker_count", workers.size()}
            });
            close_socket(fd);
            return;
        }

        if (req.path == "/api/config/userbot-settings" && req.method == "PUT") {
            try {
                json body = json::parse(req.body);
                auto prev = cfg_.get_runtime();
                auto next = RuntimeSettings::from_json_overlay(body, prev);
                RuntimeSettings saved;
                std::string serr;
                if (!cfg_.save_runtime(next, saved, serr)) {
                    send_json(fd, 400, {{"error", serr}});
                    close_socket(fd);
                    return;
                }
                td_.update_rate_limit(saved.bot_rate_rps, saved.bot_rate_burst);
                auto sync_res = td_.sync_worker_tokens(saved.worker_bot_tokens);
                auto workers = td_.get_worker_status_json();
                bool restart_req = (trim_copy(prev.userbot_allowed_chats) != trim_copy(saved.userbot_allowed_chats));
                send_json(fd, 200, {
                    {"ok", true},
                    {"settings", saved.to_json()},
                    {"workers", workers},
                    {"worker_count", workers.size()},
                    {"worker_sync", sync_res.to_json()},
                    {"resolved_allowed_chats", json::array()},
                    {"restart_required", restart_req},
                    {"restart_required_for_field", "USERBOT_ALLOWED_CHATS"}
                });
            } catch (const std::exception& e) {
                send_json(fd, 400, {{"error", e.what()}});
            }
            close_socket(fd);
            return;
        }

        if (req.path == "/api/config/userbot-allowed-chats/resolve" && req.method == "POST") {
            try {
                json body = json::parse(req.body);
                std::string val = body.value("value", "");
                std::string norm = normalize_allowed_chats_csv(val);
                send_json(fd, 200, {
                    {"ok", true},
                    {"items", json::array()},
                    {"normalized", norm},
                    {"restart_required", true},
                    {"restart_note", "USERBOT_ALLOWED_CHATS is applied on next restart."}
                });
            } catch (const std::exception& e) {
                send_json(fd, 400, {{"error", e.what()}});
            }
            close_socket(fd);
            return;
        }

        if (req.path == "/api/channel-browser/status") {
            send_json(fd, 200, {
                {"enabled", false},
                {"reason", cfg_.userbot_enabled ? "TDLib userbot session not authorized yet" : "USERBOT_ENABLED is false in telestreambot.env"},
                {"setup_guide", ""},
                {"mutations_enabled", cfg_.userbot_mutate},
                {"allowed_chats", json::array()},
                {"terms_notice", "Use MTProto userbot only on accounts/chats you control, avoid spam/automation abuse, and keep USERBOT_ENABLE_MUTATIONS disabled unless required."}
            });
            close_socket(fd);
            return;
        }

        if (req.path == "/api/diag" || req.path == "/api/ui-event") {
            send_json(fd, 200, {{"ok", true}});
            close_socket(fd);
            return;
        }

        if (req.path.rfind("/stream/", 0) == 0) {
            handle_stream(fd, req, split_path(req.path));
            close_socket(fd);
            return;
        }

        send_json(fd, 404, {{"error", "not found"}, {"path", req.path}});
        close_socket(fd);
    }

    AppConfig& cfg_;
    ConsoleHub& hub_;
    TdEngine& td_;
    socket_t listen_fd_ = kInvalidSocket;
    std::atomic<bool> running_{false};
    std::atomic<int> active_threads_{0};

    std::mutex ws_mu_;
    std::set<socket_t> ws_clients_;
};

} // namespace tsb
