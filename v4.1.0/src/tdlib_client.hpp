#pragma once
#include "config.hpp"
#include "console_hub.hpp"
#include "crypto_utils.hpp"
#include "crypto_utils.hpp"
#include "../third_party/json.hpp"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <functional>
#include <future>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <dlfcn.h>
#endif

namespace tsb {

using json = nlohmann::json;

// ============================================================================
// Dynamic Token-Bucket Rate Limiter (hot-reloadable from GUI Settings)
// ============================================================================
class DynamicRateLimiter {
public:
    DynamicRateLimiter(double rps = 10.0, int burst = 10) { update(rps, burst); }

    void update(double rps, int burst) {
        std::lock_guard<std::mutex> lk(mu_);
        rps_ = rps;
        burst_ = std::max(1, burst);
        tokens_ = static_cast<double>(burst_);
        last_refill_ = std::chrono::steady_clock::now();
    }

    void wait(const std::atomic<bool>& cancelled) {
        while (!cancelled.load(std::memory_order_relaxed)) {
            std::chrono::milliseconds sleep_ms(0);
            {
                std::lock_guard<std::mutex> lk(mu_);
                if (rps_ <= 0.0) return;
                auto now = std::chrono::steady_clock::now();
                double elapsed = std::chrono::duration<double>(now - last_refill_).count();
                if (elapsed > 0.0) {
                    tokens_ = std::min(static_cast<double>(burst_), tokens_ + elapsed * rps_);
                    last_refill_ = now;
                }
                if (tokens_ >= 1.0) {
                    tokens_ -= 1.0;
                    return;
                }
                double deficit = 1.0 - tokens_;
                double wait_sec = deficit / rps_;
                sleep_ms = std::chrono::milliseconds(std::max<int64_t>(5, static_cast<int64_t>(wait_sec * 1000.0)));
            }
            std::this_thread::sleep_for(sleep_ms);
        }
    }

    double rps() const {
        std::lock_guard<std::mutex> lk(mu_);
        return rps_;
    }

private:
    mutable std::mutex mu_;
    double rps_ = 10.0;
    int burst_ = 10;
    double tokens_ = 10.0;
    std::chrono::steady_clock::time_point last_refill_ = std::chrono::steady_clock::now();
};

// ============================================================================
// Dynamic Cross-Platform TDLib (tdjson.dll / libtdjson.so) Loader
// ============================================================================
class TdLibrary {
public:
    using fn_create_client_id = int (*)();
    using fn_send = void (*)(int, const char*);
    using fn_receive = const char* (*)(double);
    using fn_execute = const char* (*)(const char*);

    ~TdLibrary() { unload(); }

    bool load(std::string& err) {
        if (loaded_) return true;

        std::vector<std::string> candidates;
        if (const char* env_path = std::getenv("TSB_TDLIB_PATH"); env_path && *env_path) {
            candidates.emplace_back(env_path);
        }
#ifdef _WIN32
        char exe_path[MAX_PATH]{};
        if (GetModuleFileNameA(nullptr, exe_path, MAX_PATH) > 0) {
            std::filesystem::path exe_dir = std::filesystem::path(exe_path).parent_path();
            candidates.push_back((exe_dir / "tdjson.dll").string());
            candidates.push_back((exe_dir / "bin" / "tdjson.dll").string());
        }
        candidates.emplace_back("tdjson.dll");
#else
        candidates.emplace_back("./libtdjson.so");
        candidates.emplace_back("libtdjson.so");
        candidates.emplace_back("/usr/local/lib/libtdjson.so");
#endif

        for (const auto& path : candidates) {
#ifdef _WIN32
            HMODULE h = LoadLibraryA(path.c_str());
            if (!h) continue;
            auto p_create = reinterpret_cast<fn_create_client_id>(GetProcAddress(h, "td_create_client_id"));
            auto p_send = reinterpret_cast<fn_send>(GetProcAddress(h, "td_send"));
            auto p_recv = reinterpret_cast<fn_receive>(GetProcAddress(h, "td_receive"));
            auto p_exec = reinterpret_cast<fn_execute>(GetProcAddress(h, "td_execute"));
            if (p_create && p_send && p_recv && p_exec) {
                handle_ = h;
                create_client_id_ = p_create;
                send_ = p_send;
                receive_ = p_recv;
                execute_ = p_exec;
                loaded_path_ = path;
                loaded_ = true;
                return true;
            }
            FreeLibrary(h);
#else
            void* h = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
            if (!h) continue;
            auto p_create = reinterpret_cast<fn_create_client_id>(dlsym(h, "td_create_client_id"));
            auto p_send = reinterpret_cast<fn_send>(dlsym(h, "td_send"));
            auto p_recv = reinterpret_cast<fn_receive>(dlsym(h, "td_receive"));
            auto p_exec = reinterpret_cast<fn_execute>(dlsym(h, "td_execute"));
            if (p_create && p_send && p_recv && p_exec) {
                handle_ = h;
                create_client_id_ = p_create;
                send_ = p_send;
                receive_ = p_recv;
                execute_ = p_exec;
                loaded_path_ = path;
                loaded_ = true;
                return true;
            }
            dlclose(h);
#endif
        }
        err = "Could not load TDLib native library (tdjson.dll / libtdjson.so). Place tdjson.dll next to tsb.exe.";
        return false;
    }

    void unload() {
        if (!handle_) return;
#ifdef _WIN32
        FreeLibrary(static_cast<HMODULE>(handle_));
#else
        dlclose(handle_);
#endif
        handle_ = nullptr;
        loaded_ = false;
    }

    bool is_loaded() const { return loaded_; }
    const std::string& loaded_path() const { return loaded_path_; }

    int create_client_id() const { return create_client_id_ ? create_client_id_() : -1; }
    void send(int cid, const std::string& req) const { if (send_) send_(cid, req.c_str()); }
    const char* receive(double timeout_sec) const { return receive_ ? receive_(timeout_sec) : nullptr; }
    json execute(const json& req) const {
        if (!execute_) return json{{"@type", "error"}, {"message", "TDLib not loaded"}};
        const char* res = execute_(req.dump().c_str());
        if (!res) return json{};
        try { return json::parse(res); } catch (...) { return json{}; }
    }

    std::string version() const {
        auto r = execute({{"@type", "getOption"}, {"name", "version"}});
        if (r.contains("value") && r["value"].is_string()) return r["value"].get<std::string>();
        return "unknown";
    }

private:
    void* handle_ = nullptr;
    bool loaded_ = false;
    std::string loaded_path_;
    fn_create_client_id create_client_id_ = nullptr;
    fn_send send_ = nullptr;
    fn_receive receive_ = nullptr;
    fn_execute execute_ = nullptr;
};

struct FileInfo {
    int32_t td_file_id = 0;
    int64_t tg_file_id = 0;
    int64_t file_size = 0;
    std::string file_name;
    std::string mime_type;
    std::string local_path;
};

struct WorkerInstance {
    int id = 0;
    int td_client_id = -1;
    std::string token;
    std::string username;
    int64_t self_id = 0;
    bool is_default = false;
    std::atomic<bool> ready{false};
    std::atomic<bool> auth_failed{false};
    std::string auth_error;
    std::string db_dir;
};

struct WorkerSyncResult {
    int active = 0;
    int started = 0;
    int removed = 0;
    std::vector<std::string> failed;

    json to_json() const {
        return json{
            {"active", active},
            {"started", started},
            {"removed", removed},
            {"failed", failed}
        };
    }
};

inline std::string mask_token(const std::string& token) {
    if (token.empty()) return "";
    if (token.size() <= 10) return "****";
    return token.substr(0, 6) + "..." + token.substr(token.size() - 4);
}

// ============================================================================
// TDLib Multi-Worker Engine (Official Telegram C++ TDLib Core)
// ============================================================================
class TdEngine {
public:
    TdEngine(AppConfig& cfg, ConsoleHub& hub)
        : cfg_(cfg), hub_(hub), rate_limiter_(cfg.get_runtime().bot_rate_rps, cfg.get_runtime().bot_rate_burst) {}

    ~TdEngine() { shutdown(); }

    void start_async() {
        if (init_thread_.joinable()) return;
        init_thread_ = std::thread([this]() {
            std::string err;
            if (!start(err) && !cfg_.ui_preview) {
                hub_.log("WARN", "HTTP Control Room running without active TDLib connection: " + err);
            }
        });
    }

    bool start(std::string& err) {
        if (!lib_.load(err)) {
            hub_.log("WARN", "TDLib unavailable: " + err);
            return false;
        }
        tdlib_version_ = lib_.version();
        lib_.execute({{"@type", "setLogVerbosityLevel"}, {"new_verbosity_level", 1}});
        hub_.log("INFO", "Loaded official TDLib v" + tdlib_version_ + " from " + lib_.loaded_path());

        running_.store(true);
        recv_thread_ = std::thread([this]() { receive_loop(); });

        if (cfg_.ui_preview || cfg_.api_id == 0 || cfg_.api_hash.empty() || cfg_.bot_token.empty()) {
            hub_.log("INFO", "Running in UI-preview / unconfigured mode (no Telegram credentials)");
            return true;
        }

        // Start main bot client
        auto main_w = start_bot_worker(cfg_.bot_token, true, "tdlib_db/main", err);
        if (!main_w) {
            hub_.log("ERROR", "Failed to start main TDLib bot: " + err);
            return false;
        }
        {
            std::lock_guard<std::mutex> lk(workers_mu_);
            workers_.push_back(main_w);
        }
        hub_.log("INFO", "Main TDLib bot ready: @" + main_w->username);

        // Start configured extra worker bots
        auto rs = cfg_.get_runtime();
        if (!rs.worker_bot_tokens.empty()) {
            auto sync_res = sync_worker_tokens(rs.worker_bot_tokens);
            hub_.log("INFO", "Worker pool initialized: " + std::to_string(sync_res.active) + " active (" +
                     std::to_string(sync_res.started) + " extra started)");
        }
        return true;
    }

    void shutdown() {
        bool was_running = running_.exchange(false);
        if (init_thread_.joinable() && std::this_thread::get_id() != init_thread_.get_id()) {
            init_thread_.join();
        }
        if (!was_running) return;
        {
            std::lock_guard<std::mutex> lk(workers_mu_);
            for (auto& w : workers_) {
                if (w && w->td_client_id >= 0) {
                    lib_.send(w->td_client_id, json{{"@type", "close"}}.dump());
                }
            }
            workers_.clear();
        }
        if (recv_thread_.joinable()) recv_thread_.join();
    }

    bool tdlib_loaded() const { return lib_.is_loaded(); }
    const std::string& tdlib_version() const { return tdlib_version_; }

    void update_rate_limit(double rps, int burst) {
        rate_limiter_.update(rps, burst);
    }

    json get_worker_status_json() const {
        std::lock_guard<std::mutex> lk(workers_mu_);
        json arr = json::array();
        for (const auto& w : workers_) {
            if (!w) continue;
            arr.push_back({
                {"id", w->id},
                {"username", w->username},
                {"is_default", w->is_default},
                {"token_masked", mask_token(w->token)}
            });
        }
        return arr;
    }

    size_t worker_count() const {
        std::lock_guard<std::mutex> lk(workers_mu_);
        return workers_.size();
    }

    WorkerSyncResult sync_worker_tokens(const std::vector<std::string>& raw_tokens) {
        WorkerSyncResult res;
        if (!lib_.is_loaded() || cfg_.ui_preview || cfg_.api_id == 0 || cfg_.api_hash.empty()) {
            res.active = static_cast<int>(worker_count());
            return res;
        }

        auto desired = normalize_worker_tokens(raw_tokens, cfg_.bot_token);
        std::set<std::string> desired_set(desired.begin(), desired.end());

        std::vector<std::shared_ptr<WorkerInstance>> to_stop;
        std::set<std::string> existing_tokens;

        {
            std::lock_guard<std::mutex> lk(workers_mu_);
            std::vector<std::shared_ptr<WorkerInstance>> kept;
            for (auto& w : workers_) {
                if (!w) continue;
                if (w->is_default) {
                    kept.push_back(w);
                    continue;
                }
                if (desired_set.count(w->token)) {
                    kept.push_back(w);
                    existing_tokens.insert(w->token);
                } else {
                    to_stop.push_back(w);
                }
            }
            workers_ = std::move(kept);
        }

        for (auto& w : to_stop) {
            if (w->td_client_id >= 0) {
                lib_.send(w->td_client_id, json{{"@type", "close"}}.dump());
            }
            res.removed++;
        }

        std::vector<std::string> to_start;
        for (const auto& tok : desired) {
            if (!existing_tokens.count(tok)) to_start.push_back(tok);
        }

        std::mutex fail_mu;
        std::vector<std::thread> threads;
        for (const auto& tok : to_start) {
            threads.emplace_back([&, tok]() {
                std::string hash = crypto::sha256_hex(tok).substr(0, 12);
                std::string db_dir = "tdlib_db/worker_" + hash;
                std::string err;
                auto w = start_bot_worker(tok, false, db_dir, err);
                if (w) {
                    std::lock_guard<std::mutex> lk(workers_mu_);
                    workers_.push_back(w);
                    std::lock_guard<std::mutex> flk(fail_mu);
                    res.started++;
                } else {
                    std::lock_guard<std::mutex> flk(fail_mu);
                    res.failed.push_back(mask_token(tok) + ": " + err);
                }
            });
        }
        for (auto& t : threads) {
            if (t.joinable()) t.join();
        }

        res.active = static_cast<int>(worker_count());
        return res;
    }

    // Synchronous TDLib JSON RPC with @extra correlation & timeout
    std::optional<json> send_sync(int td_client_id, json req, int timeout_ms = 15000,
                                  const std::atomic<bool>* cancel_flag = nullptr) {
        if (!lib_.is_loaded() || td_client_id < 0) return std::nullopt;
        static std::atomic<bool> dummy_cancel{false};
        rate_limiter_.wait(cancel_flag ? *cancel_flag : dummy_cancel);
        if (cancel_flag && cancel_flag->load(std::memory_order_relaxed)) return std::nullopt;

        std::string extra = "req_" + std::to_string(next_req_id_.fetch_add(1, std::memory_order_relaxed));
        req["@extra"] = extra;

        std::promise<json> prom;
        auto fut = prom.get_future();
        {
            std::lock_guard<std::mutex> lk(pending_mu_);
            pending_[extra] = std::move(prom);
        }

        lib_.send(td_client_id, req.dump());

        if (fut.wait_for(std::chrono::milliseconds(timeout_ms)) == std::future_status::ready) {
            return fut.get();
        }

        std::lock_guard<std::mutex> lk(pending_mu_);
        pending_.erase(extra);
        return std::nullopt;
    }

    std::vector<std::shared_ptr<WorkerInstance>> get_all_workers() const {
        std::lock_guard<std::mutex> lk(workers_mu_);
        return workers_;
    }

    std::shared_ptr<WorkerInstance> get_next_worker() {
        std::lock_guard<std::mutex> lk(workers_mu_);
        if (workers_.empty()) return nullptr;
        size_t idx = rr_index_.fetch_add(1, std::memory_order_relaxed) % workers_.size();
        return workers_[idx];
    }

    // Resolve Telegram message_id in LOG_CHANNEL to FileInfo via TDLib
    std::optional<FileInfo> resolve_message_file(const std::shared_ptr<WorkerInstance>& w,
                                                 int64_t chat_id, int64_t tg_msg_id,
                                                 std::string& err) {
        if (!w || w->td_client_id < 0) {
            err = "no active TDLib worker";
            return std::nullopt;
        }
        // TDLib encodes Bot API message IDs as (msg_id << 20)
        int64_t td_msg_id = (tg_msg_id < (1LL << 20)) ? (tg_msg_id << 20) : tg_msg_id;
        auto resp = send_sync(w->td_client_id, {
            {"@type", "getMessage"},
            {"chat_id", chat_id},
            {"message_id", td_msg_id}
        }, 12000);
        if (!resp || resp->value("@type", "") == "error") {
            err = resp ? resp->value("message", "getMessage failed") : "getMessage timed out";
            return std::nullopt;
        }
        return extract_file_info(*resp, err);
    }

    // Parallel multi-worker TDLib byte-range streaming with adaptive chunk fallback (1MB -> 512KB -> 256KB)
    bool stream_range(int64_t chat_id, int64_t tg_msg_id,
                      int64_t start, int64_t end,
                      const std::atomic<bool>& cancelled,
                      const std::function<bool(const char*, size_t)>& sink,
                      std::string& err) {
        auto workers = get_all_workers();
        if (workers.empty()) {
            err = "no active TDLib workers";
            return false;
        }

        // Resolve per-worker TDLib file_id (each TDLib client maintains its own local file_id & file_reference)
        struct WorkerFile {
            std::shared_ptr<WorkerInstance> worker;
            FileInfo info;
        };
        std::vector<WorkerFile> pool;
        for (auto& w : workers) {
            std::string rerr;
            if (auto fi = resolve_message_file(w, chat_id, tg_msg_id, rerr)) {
                pool.push_back(WorkerFile{w, *fi});
            }
        }
        if (pool.empty()) {
            err = "failed to resolve message file across active workers";
            return false;
        }

        auto rs = cfg_.get_runtime();
        int64_t base_chunk = static_cast<int64_t>(normalize_chunk_size_kb(rs.stream_chunk_size_kb)) * 1024;
        int prefetch = std::clamp(rs.stream_prefetch_chunks, 1, 16);
        bool adaptive = rs.stream_adaptive_fallback;

        std::atomic<int64_t> active_limit{base_chunk};
        int64_t total_len = end - start + 1;
        if (total_len <= 0) return true;

        int64_t num_parts = (total_len + base_chunk - 1) / base_chunk;
        int window = static_cast<int>(std::min<int64_t>(prefetch, num_parts));

        // Fetch single aligned sub-chunk via TDLib downloadFile + readFilePart with worker failover & adaptive step-down
        auto fetch_part = [&](int64_t part_idx, int64_t part_offset, int64_t part_len) -> std::pair<std::string, std::string> {
            std::string assembled;
            assembled.reserve(static_cast<size_t>(part_len));
            int64_t done = 0;

            while (done < part_len && !cancelled.load(std::memory_order_relaxed)) {
                int64_t lim = std::min(active_limit.load(std::memory_order_relaxed), part_len - done);
                bool ok = false;
                std::string last_err;

                for (int attempt = 0; attempt < 3 && !cancelled.load(std::memory_order_relaxed); ++attempt) {
                    const auto& wf = pool[static_cast<size_t>(part_idx + attempt) % pool.size()];
                    auto dl = send_sync(wf.worker->td_client_id, {
                        {"@type", "downloadFile"},
                        {"file_id", wf.info.td_file_id},
                        {"priority", 32},
                        {"offset", part_offset + done},
                        {"limit", lim},
                        {"synchronous", true}
                    }, attempt == 0 ? 12000 : 15000, &cancelled);

                    if (dl && dl->value("@type", "") == "file") {
                        auto rd = send_sync(wf.worker->td_client_id, {
                            {"@type", "readFilePart"},
                            {"file_id", wf.info.td_file_id},
                            {"offset", part_offset + done},
                            {"count", lim}
                        }, 8000, &cancelled);
                        if (rd && rd->value("@type", "") == "data" && rd->contains("data")) {
                            // TDLib returns base64-encoded bytes in `data`
                            std::string raw = base64_decode(rd->value("data", ""));
                            if (!raw.empty()) {
                                assembled.append(raw);
                                done += static_cast<int64_t>(raw.size());
                                ok = true;
                                break;
                            }
                        }
                        // Fallback: direct local file read if TDLib already flushed to disk
                        std::string lpath = (*dl)["local"].value("path", "");
                        if (!lpath.empty()) {
                            std::ifstream f(lpath, std::ios::binary);
                            if (f) {
                                f.seekg(part_offset + done);
                                std::string buf(static_cast<size_t>(lim), '\0');
                                f.read(buf.data(), lim);
                                auto got = f.gcount();
                                if (got > 0) {
                                    buf.resize(static_cast<size_t>(got));
                                    assembled.append(buf);
                                    done += got;
                                    ok = true;
                                    break;
                                }
                            }
                        }
                        last_err = "readFilePart returned empty data";
                    } else {
                        last_err = dl ? dl->value("message", "downloadFile failed") : "downloadFile timed out";
                    }

                    // Adaptive chunk-size step-down on transient stall
                    if (adaptive && lim > 256 * 1024) {
                        int64_t next_lim = (lim > 512 * 1024) ? (512 * 1024) : (256 * 1024);
                        active_limit.store(next_lim, std::memory_order_relaxed);
                        lim = std::min(next_lim, part_len - done);
                    }
                    std::this_thread::sleep_for(std::chrono::milliseconds(250 * (attempt + 1)));
                }

                if (!ok) {
                    return {"", last_err.empty() ? "chunk download failed" : last_err};
                }
            }
            return {std::move(assembled), ""};
        };

        // Bounded parallel sliding-window in-order delivery
        std::queue<std::future<std::pair<std::string, std::string>>> inflight;
        int64_t next_sched = 0;

        auto schedule_one = [&]() {
            int64_t idx = next_sched++;
            int64_t off = start + idx * base_chunk;
            int64_t len = std::min(base_chunk, (end - off) + 1);
            inflight.push(std::async(std::launch::async, fetch_part, idx, off, len));
        };

        while (next_sched < num_parts && static_cast<int>(inflight.size()) < window) {
            schedule_one();
        }

        while (!inflight.empty()) {
            auto fut = std::move(inflight.front());
            inflight.pop();
            if (next_sched < num_parts && !cancelled.load(std::memory_order_relaxed)) {
                schedule_one();
            }
            auto [bytes, perr] = fut.get();
            if (!perr.empty()) {
                err = perr;
                return false;
            }
            if (cancelled.load(std::memory_order_relaxed)) return false;
            if (!bytes.empty() && !sink(bytes.data(), bytes.size())) {
                return false;
            }
        }
        return true;
    }

    // =========================================================================
    // Channel Browser & Userbot / Bot TDLib APIs (Go TSB Feature Parity)
    // =========================================================================
    int primary_client_id() const {
        std::lock_guard<std::mutex> lk(workers_mu_);
        if (workers_.empty()) return -1;
        return workers_.front()->td_client_id;
    }

    bool is_chat_allowed_for_browser(int64_t chat_id) const {
        auto rs = cfg_.get_runtime();
        if (rs.userbot_allowed_chats.empty()) return true;
        std::string cur;
        auto norm_id = [](const std::string& raw) -> int64_t {
            try { return normalize_log_channel_id(std::stoll(raw)); } catch (...) { return 0; }
        };
        int64_t target_norm = normalize_log_channel_id(chat_id);
        for (char c : rs.userbot_allowed_chats) {
            if (c == ',') {
                std::string t = trim_copy(cur);
                cur.clear();
                if (!t.empty()) {
                    try {
                        int64_t v = std::stoll(t);
                        if (v == chat_id || norm_id(t) == target_norm) return true;
                    } catch (...) {}
                }
            } else {
                cur.push_back(c);
            }
        }
        std::string t = trim_copy(cur);
        if (!t.empty()) {
            try {
                int64_t v = std::stoll(t);
                if (v == chat_id || norm_id(t) == target_norm) return true;
            } catch (...) {}
        }
        return false;
    }

    json userbot_status_json() const {
        bool ready = (primary_client_id() >= 0) && cfg_.userbot_enabled;
        std::string reason;
        if (!cfg_.userbot_enabled) {
            reason = "Channel Browser disabled (set USERBOT_ENABLED=true in telestreambot.env)";
        } else if (primary_client_id() < 0) {
            reason = "TDLib client not yet connected (configure API_ID, API_HASH, BOT_TOKEN)";
        }
        json allowed = json::array();
        auto rs = cfg_.get_runtime();
        if (!rs.userbot_allowed_chats.empty()) {
            std::string cur;
            for (char c : rs.userbot_allowed_chats) {
                if (c == ',') {
                    std::string t = trim_copy(cur);
                    cur.clear();
                    if (!t.empty()) { try { allowed.push_back(std::stoll(t)); } catch (...) {} }
                } else cur.push_back(c);
            }
            std::string t = trim_copy(cur);
            if (!t.empty()) { try { allowed.push_back(std::stoll(t)); } catch (...) {} }
        }
        return json{
            {"enabled", ready},
            {"reason", reason},
            {"setup_guide", "README_CPP.md"},
            {"mutations_enabled", cfg_.userbot_mutate},
            {"allowed_chats", allowed},
            {"terms_notice", "Use MTProto/TDLib Channel Browser only on accounts/chats you control, avoid spam/automation abuse, and keep USERBOT_ENABLE_MUTATIONS disabled unless required."}
        };
    }

    bool userbot_list_channels(int limit, json& out_channels, std::string& err) {
        int cid = primary_client_id();
        if (cid < 0) { err = "TDLib client not connected"; return false; }
        out_channels = json::array();
        auto chats_res = send_sync(cid, {{"@type", "getChats"}, {"limit", std::clamp(limit, 1, 200)}}, 10000);
        if (!chats_res || !chats_res->contains("chat_ids")) {
            // Ensure LOG_CHANNEL is at least queried if configured
            if (cfg_.log_channel_id != 0) {
                auto ch = send_sync(cid, {{"@type", "getChat"}, {"chat_id", cfg_.log_channel_id}}, 8000);
                if (ch && ch->value("@type", "") == "chat") {
                    out_channels.push_back({
                        {"chat_id", ch->value("id", int64_t{0})},
                        {"title", ch->value("title", "Log Channel")},
                        {"username", ""},
                        {"broadcast", true},
                        {"megagroup", false}
                    });
                }
            }
            return true;
        }
        for (const auto& id_val : (*chats_res)["chat_ids"]) {
            int64_t chat_id = id_val.get<int64_t>();
            if (!is_chat_allowed_for_browser(chat_id)) continue;
            auto ch = send_sync(cid, {{"@type", "getChat"}, {"chat_id", chat_id}}, 5000);
            if (!ch || ch->value("@type", "") != "chat") continue;
            bool is_broadcast = false;
            bool is_megagroup = false;
            std::string username;
            if (ch->contains("type") && (*ch)["type"].is_object()) {
                std::string t = (*ch)["type"].value("@type", "");
                if (t == "chatTypeSupergroup") {
                    bool is_ch = (*ch)["type"].value("is_channel", false);
                    is_broadcast = is_ch;
                    is_megagroup = !is_ch;
                }
            }
            out_channels.push_back({
                {"chat_id", chat_id},
                {"title", ch->value("title", "Chat " + std::to_string(chat_id))},
                {"username", username},
                {"broadcast", is_broadcast},
                {"megagroup", is_megagroup}
            });
        }
        return true;
    }

    bool userbot_list_items(int64_t chat_id, const std::string& query, int limit, int64_t offset_id,
                            json& out_items, std::string& err) {
        int cid = primary_client_id();
        if (cid < 0) { err = "TDLib client not connected"; return false; }
        if (!is_chat_allowed_for_browser(chat_id)) { err = "chat_id is not in USERBOT_ALLOWED_CHATS"; return false; }
        limit = std::clamp(limit, 1, 100);
        int64_t td_from_msg = offset_id > 0 ? (offset_id << 20) : 0;

        json req;
        if (!query.empty()) {
            req = {
                {"@type", "searchChatMessages"},
                {"chat_id", chat_id},
                {"query", query},
                {"from_message_id", td_from_msg},
                {"offset", 0},
                {"limit", limit}
            };
        } else {
            req = {
                {"@type", "getChatHistory"},
                {"chat_id", chat_id},
                {"from_message_id", td_from_msg},
                {"offset", 0},
                {"limit", limit},
                {"only_local", false}
            };
        }
        auto res = send_sync(cid, req, 12000);
        if (!res || !res->contains("messages")) {
            err = res ? res->value("message", "failed to fetch chat history") : "getChatHistory timed out";
            return false;
        }
        out_items = json::array();
        for (const auto& m : (*res)["messages"]) {
            if (!m.is_object()) continue;
            int64_t td_mid = m.value("id", int64_t{0});
            int64_t msg_id = td_mid >> 20;
            int date_unix = m.value("date", 0);
            std::string text;
            if (m.contains("content") && m["content"].is_object()) {
                const auto& c = m["content"];
                if (c.contains("text") && c["text"].is_object()) text = c["text"].value("text", "");
                else if (c.contains("caption") && c["caption"].is_object()) text = c["caption"].value("text", "");
            }
            std::string ferr;
            auto fi = extract_file_info(m, ferr);
            json item = {
                {"message_id", msg_id},
                {"chat_id", chat_id},
                {"date_unix", date_unix},
                {"text", text},
                {"has_media", fi.has_value()}
            };
            if (fi) {
                item["file_name"] = fi->file_name;
                item["mime_type"] = fi->mime_type;
                item["file_size"] = fi->file_size;
                item["stream_url"] = "/api/channel-browser/stream/" + std::to_string(chat_id) + "/" + std::to_string(msg_id) + "/" + fi->file_name;
                item["download_url"] = "/api/channel-browser/download/" + std::to_string(chat_id) + "/" + std::to_string(msg_id) + "/" + fi->file_name;
                item["thumbnail_url"] = "/api/channel-browser/thumbnail/" + std::to_string(chat_id) + "/" + std::to_string(msg_id);
            }
            out_items.push_back(std::move(item));
        }
        return true;
    }

    bool userbot_send_message(int64_t chat_id, const std::string& text, int64_t reply_to, std::string& err) {
        if (!cfg_.userbot_mutate) { err = "mutations disabled (set USERBOT_ENABLE_MUTATIONS=true)"; return false; }
        int cid = primary_client_id();
        if (cid < 0) { err = "TDLib client not connected"; return false; }
        if (!is_chat_allowed_for_browser(chat_id)) { err = "chat_id not allowed"; return false; }
        json req = {
            {"@type", "sendMessage"},
            {"chat_id", chat_id},
            {"input_message_content", {
                {"@type", "inputMessageText"},
                {"text", {{"@type", "formattedText"}, {"text", text}}}
            }}
        };
        if (reply_to > 0) {
            req["reply_to"] = {{"@type", "inputMessageReplyToMessage"}, {"message_id", reply_to << 20}};
        }
        auto res = send_sync(cid, req, 10000);
        if (!res || res->value("@type", "") == "error") {
            err = res ? res->value("message", "sendMessage failed") : "sendMessage timed out";
            return false;
        }
        return true;
    }

    bool userbot_edit_message(int64_t chat_id, int64_t msg_id, const std::string& text, std::string& err) {
        if (!cfg_.userbot_mutate) { err = "mutations disabled (set USERBOT_ENABLE_MUTATIONS=true)"; return false; }
        int cid = primary_client_id();
        if (cid < 0) { err = "TDLib client not connected"; return false; }
        json req = {
            {"@type", "editMessageText"},
            {"chat_id", chat_id},
            {"message_id", msg_id << 20},
            {"input_message_content", {
                {"@type", "inputMessageText"},
                {"text", {{"@type", "formattedText"}, {"text", text}}}
            }}
        };
        auto res = send_sync(cid, req, 10000);
        if (!res || res->value("@type", "") == "error") {
            err = res ? res->value("message", "editMessageText failed") : "editMessageText timed out";
            return false;
        }
        return true;
    }

    bool userbot_delete_message(int64_t chat_id, int64_t msg_id, std::string& err) {
        if (!cfg_.userbot_mutate) { err = "mutations disabled (set USERBOT_ENABLE_MUTATIONS=true)"; return false; }
        int cid = primary_client_id();
        if (cid < 0) { err = "TDLib client not connected"; return false; }
        json req = {
            {"@type", "deleteMessages"},
            {"chat_id", chat_id},
            {"message_ids", json::array({msg_id << 20})},
            {"revoke", true}
        };
        auto res = send_sync(cid, req, 10000);
        if (!res || res->value("@type", "") == "error") {
            err = res ? res->value("message", "deleteMessages failed") : "deleteMessages timed out";
            return false;
        }
        return true;
    }

    std::optional<FileInfo> get_chat_message_file_info(int64_t chat_id, int64_t message_id, std::string& err) {
        int cid = primary_client_id();
        if (cid < 0) { err = "TDLib client not connected"; return std::nullopt; }
        int64_t td_msg_id = message_id << 20;
        auto res = send_sync(cid, {
            {"@type", "getMessage"},
            {"chat_id", chat_id},
            {"message_id", td_msg_id}
        }, 10000);
        if (!res || res->value("@type", "") != "message") {
            err = res ? res->value("message", "message not found") : "getMessage timed out";
            return std::nullopt;
        }
        return extract_file_info(*res, err);
    }

    bool resolve_public_chat(const std::string& username, int64_t& out_chat_id, std::string& out_title, std::string& err) {
        int cid = primary_client_id();
        if (cid < 0) { err = "TDLib client not connected"; return false; }
        std::string u = username;
        if (!u.empty() && u[0] == '@') u.erase(u.begin());
        auto res = send_sync(cid, {{"@type", "searchPublicChat"}, {"username", u}}, 8000);
        if (!res || res->value("@type", "") != "chat") {
            err = res ? res->value("message", "username not found") : "searchPublicChat timed out";
            return false;
        }
        out_chat_id = res->value("id", int64_t{0});
        out_title = res->value("title", u);
        return out_chat_id != 0;
    }

    static std::string base64_decode(std::string_view in) {
        static constexpr int8_t T[256] = {
            -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
            -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-1,-1,-1,
            -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
            -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
            -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
            -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
            -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
            -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1
        };
        std::string out;
        out.reserve((in.size() * 3) / 4);
        int val = 0, valb = -8;
        for (unsigned char c : in) {
            int8_t d = T[c];
            if (d == -1) continue;
            val = (val << 6) + d;
            valb += 6;
            if (valb >= 0) {
                out.push_back(static_cast<char>((val >> valb) & 0xFF));
                valb -= 8;
            }
        }
        return out;
    }

private:
    std::shared_ptr<WorkerInstance> start_bot_worker(const std::string& token, bool is_default,
                                                     const std::string& db_dir, std::string& err) {
        std::filesystem::create_directories(db_dir);
        auto w = std::make_shared<WorkerInstance>();
        w->id = next_worker_id_.fetch_add(1, std::memory_order_relaxed);
        w->td_client_id = lib_.create_client_id();
        w->token = token;
        w->is_default = is_default;
        w->db_dir = db_dir;

        {
            std::lock_guard<std::mutex> lk(clients_mu_);
            clients_by_td_id_[w->td_client_id] = w;
        }

        // Trigger TDLib initialization by sending getOption
        lib_.send(w->td_client_id, json{{"@type", "getOption"}, {"name", "version"}}.dump());

        // Wait up to 30s for authorizationStateReady
        auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
        while (std::chrono::steady_clock::now() < deadline && running_.load()) {
            if (w->ready.load()) {
                auto me = send_sync(w->td_client_id, {{"@type", "getMe"}}, 8000);
                if (me && me->value("@type", "") == "user") {
                    w->self_id = me->value("id", int64_t{0});
                    if (me->contains("usernames") && (*me)["usernames"].contains("editable_username")) {
                        w->username = (*me)["usernames"].value("editable_username", "");
                    }
                }
                return w;
            }
            if (w->auth_failed.load()) {
                err = w->auth_error.empty() ? "bot token authentication failed" : w->auth_error;
                lib_.send(w->td_client_id, json{{"@type", "close"}}.dump());
                return nullptr;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }

        err = "TDLib bot authorization timed out (30s)";
        lib_.send(w->td_client_id, json{{"@type", "close"}}.dump());
        return nullptr;
    }

    void receive_loop() {
        while (running_.load(std::memory_order_relaxed)) {
            const char* raw = lib_.receive(0.5);
            if (!raw) continue;
            json msg;
            try { msg = json::parse(raw); } catch (...) { continue; }

            if (msg.contains("@extra") && msg["@extra"].is_string()) {
                std::string extra = msg["@extra"].get<std::string>();
                std::lock_guard<std::mutex> lk(pending_mu_);
                auto it = pending_.find(extra);
                if (it != pending_.end()) {
                    it->second.set_value(msg);
                    pending_.erase(it);
                }
            }

            std::string type = msg.value("@type", "");
            int cid = msg.value("@client_id", -1);
            if (type == "updateAuthorizationState" && cid >= 0) {
                handle_auth_update(cid, msg["authorization_state"]);
            } else if (type == "updateNewMessage" && cid >= 0 && msg.contains("message")) {
                json m = msg["message"];
                std::thread([this, cid, m = std::move(m)]() {
                    handle_incoming_message(cid, m);
                }).detach();
            } else if (type == "error" && cid >= 0 && !msg.contains("@extra")) {
                std::lock_guard<std::mutex> lk(clients_mu_);
                auto it = clients_by_td_id_.find(cid);
                if (it != clients_by_td_id_.end() && !it->second->ready.load()) {
                    it->second->auth_error = msg.value("message", "TDLib auth error");
                    it->second->auth_failed.store(true);
                }
            }
        }
    }

    void handle_auth_update(int cid, const json& state) {
        std::shared_ptr<WorkerInstance> w;
        {
            std::lock_guard<std::mutex> lk(clients_mu_);
            auto it = clients_by_td_id_.find(cid);
            if (it == clients_by_td_id_.end()) return;
            w = it->second;
        }
        std::string st = state.value("@type", "");
        if (st == "authorizationStateWaitTdlibParameters") {
            json params = {
                {"@type", "setTdlibParameters"},
                {"use_test_dc", false},
                {"database_directory", w->db_dir},
                {"files_directory", w->db_dir + "/files"},
                {"database_encryption_key", ""},
                {"use_file_database", true},
                {"use_chat_info_database", true},
                {"use_message_database", false},
                {"use_secret_chats", false},
                {"api_id", cfg_.api_id},
                {"api_hash", cfg_.api_hash},
                {"system_language_code", "en"},
                {"device_model", "TeleStreamBot C++20"},
                {"application_version", kVersionString}
            };
            lib_.send(cid, params.dump());
        } else if (st == "authorizationStateWaitPhoneNumber") {
            lib_.send(cid, json{{"@type", "checkAuthenticationBotToken"}, {"token", w->token}}.dump());
        } else if (st == "authorizationStateReady") {
            w->ready.store(true);
        }
    }

    static std::optional<FileInfo> extract_file_info(const json& msg, std::string& err) {
        if (!msg.contains("content") || !msg["content"].is_object()) {
            err = "message has no media content";
            return std::nullopt;
        }
        const auto& content = msg["content"];
        std::string ctype = content.value("@type", "");
        FileInfo fi;

        auto fill_from_file_obj = [&](const json& fobj) {
            fi.td_file_id = fobj.value("id", 0);
            fi.file_size = fobj.value("size", int64_t{0});
            if (fi.file_size == 0) fi.file_size = fobj.value("expected_size", int64_t{0});
            if (fobj.contains("local") && fobj["local"].is_object()) {
                fi.local_path = fobj["local"].value("path", "");
            }
            if (fobj.contains("remote") && fobj["remote"].is_object()) {
                fi.tg_file_id = static_cast<int64_t>(std::hash<std::string>{}(fobj["remote"].value("unique_id", "")));
            }
        };

        if (ctype == "messageVideo" && content.contains("video")) {
            const auto& v = content["video"];
            fi.file_name = v.value("file_name", "video.mp4");
            fi.mime_type = v.value("mime_type", "video/mp4");
            if (v.contains("video")) fill_from_file_obj(v["video"]);
            return fi;
        }
        if (ctype == "messageDocument" && content.contains("document")) {
            const auto& d = content["document"];
            fi.file_name = d.value("file_name", "file.bin");
            fi.mime_type = d.value("mime_type", "application/octet-stream");
            if (d.contains("document")) fill_from_file_obj(d["document"]);
            return fi;
        }
        if (ctype == "messageAudio" && content.contains("audio")) {
            const auto& a = content["audio"];
            fi.file_name = a.value("file_name", "audio.mp3");
            fi.mime_type = a.value("mime_type", "audio/mpeg");
            if (a.contains("audio")) fill_from_file_obj(a["audio"]);
            return fi;
        }
        if (ctype == "messageAnimation" && content.contains("animation")) {
            const auto& a = content["animation"];
            fi.file_name = a.value("file_name", "animation.mp4");
            fi.mime_type = a.value("mime_type", "video/mp4");
            if (a.contains("animation")) fill_from_file_obj(a["animation"]);
            return fi;
        }
        if (ctype == "messageVoiceNote" && content.contains("voice_note")) {
            const auto& v = content["voice_note"];
            fi.file_name = "voice.ogg";
            fi.mime_type = v.value("mime_type", "audio/ogg");
            if (v.contains("voice")) fill_from_file_obj(v["voice"]);
            return fi;
        }
        if (ctype == "messagePhoto" && content.contains("photo") && content["photo"].contains("sizes")) {
            const auto& sizes = content["photo"]["sizes"];
            if (sizes.is_array() && !sizes.empty()) {
                const auto& best = sizes.back();
                fi.file_name = "photo.jpg";
                fi.mime_type = "image/jpeg";
                if (best.contains("photo")) fill_from_file_obj(best["photo"]);
                return fi;
            }
        }
        err = "unsupported media content type: " + ctype;
        return std::nullopt;
    }

    void handle_incoming_message(int cid, const json& msg) {
        // Only primary bot handles DM commands and auto-forwarding
        if (cid != primary_client_id()) return;
        int64_t chat_id = msg.value("chat_id", int64_t{0});
        if (chat_id <= 0) return; // Private user DMs have positive chat_id in TDLib
        if (msg.value("is_outgoing", false)) return;

        auto send_reply = [&](const std::string& text) {
            send_sync(cid, {
                {"@type", "sendMessage"},
                {"chat_id", chat_id},
                {"reply_to", {{"@type", "inputMessageReplyToMessage"}, {"message_id", msg.value("id", int64_t{0})}}},
                {"input_message_content", {
                    {"@type", "inputMessageText"},
                    {"text", {{"@type", "formattedText"}, {"text", text}}}
                }}
            }, 8000);
        };

        auto is_allowed_user = [&](int64_t uid) -> bool {
            if (cfg_.allowed_users.empty()) return true;
            return std::find(cfg_.allowed_users.begin(), cfg_.allowed_users.end(), uid) != cfg_.allowed_users.end();
        };

        // Check /start command
        if (msg.contains("content") && msg["content"].value("@type", "") == "messageText") {
            std::string txt = trim_copy(msg["content"]["text"].value("text", ""));
            if (txt == "/start" || txt.rfind("/start ", 0) == 0) {
                if (!is_allowed_user(chat_id)) {
                    send_reply("You are not allowed to use this bot.");
                    return;
                }
                send_reply("Hi, send me any file to get a direct streamble link to that file.");
                return;
            }
            return;
        }

        // Check incoming media -> forward to LOG_CHANNEL and reply with Stream/Download links
        std::string ferr;
        auto fi = extract_file_info(msg, ferr);
        if (!fi) return;
        if (!is_allowed_user(chat_id)) {
            send_reply("You are not allowed to use this bot.");
            return;
        }
        if (cfg_.log_channel_id == 0) {
            send_reply("LOG_CHANNEL is not configured on this server.");
            return;
        }
        auto fwd = send_sync(cid, {
            {"@type", "forwardMessages"},
            {"chat_id", cfg_.log_channel_id},
            {"from_chat_id", chat_id},
            {"message_ids", json::array({msg.value("id", int64_t{0})})},
            {"send_copy", false}
        }, 12000);
        if (!fwd || !fwd->contains("messages") || (*fwd)["messages"].empty()) {
            hub_.log("WARN", "Failed to forward incoming DM media to LOG_CHANNEL");
            return;
        }
        int64_t fwd_td_id = (*fwd)["messages"][0].value("id", int64_t{0});
        int64_t fwd_msg_id = fwd_td_id >> 20;
        std::string full_hash = tsb::crypto::pack_file_hash(fi->file_name, fi->file_size, fi->mime_type, fi->tg_file_id);
        std::string short_hash = full_hash.substr(0, std::min<size_t>(cfg_.hash_length, full_hash.size()));
        std::string base = cfg_.host;
        if (!base.empty() && base.back() == '/') base.pop_back();
        std::string stream_url = base + "/stream/" + std::to_string(fwd_msg_id) + "/" + short_hash + "/" + fi->file_name;
        std::string dl_url = stream_url + "?download=1";
        hub_.log("INFO", "Auto-forwarded DM media '" + fi->file_name + "' -> LOG_CHANNEL msg #" + std::to_string(fwd_msg_id));
        send_reply("File: " + fi->file_name + "\n\nStream: " + stream_url + "\nDownload: " + dl_url);
    }

    AppConfig& cfg_;
    ConsoleHub& hub_;
    TdLibrary lib_;
    DynamicRateLimiter rate_limiter_;
    std::string tdlib_version_ = "not-loaded";

    std::atomic<bool> running_{false};
    std::thread init_thread_;
    std::thread recv_thread_;
    std::atomic<uint64_t> next_req_id_{1};
    std::atomic<int> next_worker_id_{1};
    std::atomic<size_t> rr_index_{0};

    mutable std::mutex pending_mu_;
    std::unordered_map<std::string, std::promise<json>> pending_;

    mutable std::mutex clients_mu_;
    std::unordered_map<int, std::shared_ptr<WorkerInstance>> clients_by_td_id_;

    mutable std::mutex workers_mu_;
    std::vector<std::shared_ptr<WorkerInstance>> workers_;
};

} // namespace tsb
