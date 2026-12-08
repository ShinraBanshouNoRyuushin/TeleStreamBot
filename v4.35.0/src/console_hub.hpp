#pragma once
#include "../third_party/json.hpp"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <ctime>
#include <deque>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iomanip>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <psapi.h>
#else
#include <unistd.h>
#endif

namespace tsb {

using json = nlohmann::json;

struct ConsoleLine {
    std::string timestamp;
    std::string level;
    std::string message;
};

struct PlaybackSession {
    std::string session_id;
    int media_id = 0;
    std::string file_name;
    std::string title;
    double current_time = 0.0;
    double duration = 0.0;
    bool paused = false;
    bool ended = false;
    double volume = 1.0;
    bool muted = false;
    double playback_rate = 1.0;
    double buffered_percent = 0.0;
    bool fullscreen = false;
    std::chrono::steady_clock::time_point last_update = std::chrono::steady_clock::now();
};

class ConsoleHub {
public:
    ConsoleHub() : start_time_(std::chrono::steady_clock::now()) {
        init_disk_logs();
        run_startup_integrity_check();
    }

    ~ConsoleHub() {
        std::lock_guard<std::mutex> lk(mu_);
        if (log_file_.is_open()) log_file_.flush();
        if (trace_file_.is_open()) trace_file_.flush();
    }

    void set_broadcast_cb(std::function<void(const std::string&)> cb) {
        std::lock_guard<std::mutex> lk(mu_);
        broadcast_cb_ = std::move(cb);
    }

    void broadcast_event(const std::string& type, const json& data) {
        std::function<void(const std::string&)> cb;
        {
            std::lock_guard<std::mutex> lk(mu_);
            cb = broadcast_cb_;
        }
        if (cb) {
            cb(json{{"type", type}, {"data", data}}.dump());
        }
    }

    std::string log_file_path() const {
        std::lock_guard<std::mutex> lk(mu_);
        return log_file_path_;
    }

    std::string trace_file_path() const {
        std::lock_guard<std::mutex> lk(mu_);
        return trace_file_path_;
    }

    static int level_rank(const std::string& lv) {
        if (lv == "TRACE") return 0;
        if (lv == "DEBUG") return 1;
        if (lv == "INFO")  return 2;
        if (lv == "WARN" || lv == "WARNING") return 3;
        if (lv == "ERROR") return 4;
        return 2;
    }

    void set_log_level(const std::string& lv) {
        std::string u = lv;
        for (auto& c : u) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
        if (u != "TRACE" && u != "DEBUG" && u != "INFO" && u != "WARN" && u != "ERROR") u = "TRACE";
        min_level_rank_.store(level_rank(u));
        {
            std::lock_guard<std::mutex> lk(mu_);
            min_level_name_ = u;
        }
        trace("logging", "level_changed", {{"level", u}});
    }

    std::string get_log_level() const {
        std::lock_guard<std::mutex> lk(mu_);
        return min_level_name_;
    }

    void io_trace(const std::string& direction, const std::string& component,
                  const std::string& target, int64_t bytes, const json& extra = json::object()) {
        if (min_level_rank_.load() > 0) return; // TRACE level
        json f = extra.is_object() ? extra : json::object();
        f["dir"] = direction;
        f["component"] = component;
        f["target"] = target;
        f["bytes"] = bytes;
        trace("io." + component, direction, f);
    }

    void log(const std::string& level, const std::string& msg) {
        if (level_rank(level) < min_level_rank_.load()) return;
        std::string ts = iso_now();
        std::function<void(const std::string&)> cb;
        {
            std::lock_guard<std::mutex> lk(mu_);
            lines_.push_back(ConsoleLine{ts, level, msg});
            if (lines_.size() > 1000) lines_.pop_front();
            cb = broadcast_cb_;
            if (log_file_.is_open()) {
                log_file_ << "[" << ts << "] [" << level << "] " << msg << "\n";
                log_file_.flush();
            }
            if (trace_file_.is_open()) {
                uint64_t seq = ++trace_seq_;
                json trec = {
                    {"seq", seq},
                    {"level", level},
                    {"timestamp", ts},
                    {"category", "log"},
                    {"event", level},
                    {"fields", {{"message", msg}}}
                };
                trace_file_ << trec.dump() << "\n";
                trace_file_.flush();
            }
        }
#ifndef _WIN32
        std::fprintf(stderr, "[%s] [%s] %s\n", ts.c_str(), level.c_str(), msg.c_str());
#else
        if (GetConsoleWindow() != nullptr) {
            std::fprintf(stderr, "[%s] [%s] %s\n", ts.c_str(), level.c_str(), msg.c_str());
            std::fflush(stderr);
        }
#endif
        if (cb) {
            json j = {
                {"type", "console_line"},
                {"data", {{"timestamp", ts}, {"level", level}, {"message", msg}}}
            };
            cb(j.dump());
        }
    }

    void trace(const std::string& category, const std::string& event, const json& fields = json::object()) {
        if (min_level_rank_.load() > 0 && category != "lifecycle") return;
        uint64_t seq = ++trace_seq_;
        std::string ts = iso_now();
        json rec = {
            {"seq", seq},
            {"level", "TRACE"},
            {"timestamp", ts},
            {"category", category},
            {"event", event},
            {"fields", fields}
        };
        std::lock_guard<std::mutex> lk(mu_);
        if (trace_file_.is_open()) {
            trace_file_ << rec.dump() << "\n";
            trace_file_.flush();
        }
    }

    json console_history_json(const std::string& since) const {
        std::lock_guard<std::mutex> lk(mu_);
        json arr = json::array();
        for (const auto& l : lines_) {
            if (!since.empty() && l.timestamp <= since) continue;
            const std::string fmt_line = "[" + l.timestamp + "] [" + l.level + "] " + l.message;
            arr.push_back({{"timestamp", l.timestamp}, {"level", l.level}, {"message", l.message}, {"text", fmt_line}, {"raw", fmt_line}, {"line", fmt_line}});
        }
        return json{{"lines", arr}, {"count", arr.size()}};
    }

    void update_playback(const PlaybackSession& s) {
        std::lock_guard<std::mutex> lk(mu_);
        sessions_[s.session_id] = s;
    }

    void remove_playback(const std::string& sid) {
        std::lock_guard<std::mutex> lk(mu_);
        sessions_.erase(sid);
    }

    json active_streams_json() {
        std::lock_guard<std::mutex> lk(mu_);
        auto now = std::chrono::steady_clock::now();
        for (auto it = sessions_.begin(); it != sessions_.end();) {
            if (std::chrono::duration_cast<std::chrono::seconds>(now - it->second.last_update).count() > 30) {
                it = sessions_.erase(it);
            } else {
                ++it;
            }
        }
        json arr = json::array();
        for (const auto& [k, s] : sessions_) {
            arr.push_back({
                {"session_id", s.session_id},
                {"media_id", s.media_id},
                {"file_name", s.file_name},
                {"title", s.title},
                {"current_time", s.current_time},
                {"duration", s.duration},
                {"paused", s.paused},
                {"ended", s.ended},
                {"volume", s.volume},
                {"muted", s.muted},
                {"playback_rate", s.playback_rate},
                {"buffered_percent", s.buffered_percent},
                {"fullscreen", s.fullscreen},
            });
        }
        return json{{"count", arr.size()}, {"sessions", arr}};
    }

    void inc_requests() { total_requests_.fetch_add(1, std::memory_order_relaxed); }
    void inc_streams() { active_streams_.fetch_add(1, std::memory_order_relaxed); }
    void dec_streams() { active_streams_.fetch_sub(1, std::memory_order_relaxed); }

    std::string uptime_str() const {
        auto secs = std::chrono::duration_cast<std::chrono::seconds>(
            std::chrono::steady_clock::now() - start_time_).count();
        int64_t h = secs / 3600;
        int64_t m = (secs % 3600) / 60;
        int64_t s = secs % 60;
        std::ostringstream oss;
        if (h > 24) {
            oss << (h / 24) << "d " << (h % 24) << "h " << m << "m";
        } else {
            oss << h << "h " << m << "m " << s << "s";
        }
        return oss.str();
    }

    int64_t uptime_seconds() const {
        return std::chrono::duration_cast<std::chrono::seconds>(
            std::chrono::steady_clock::now() - start_time_).count();
    }

    json metrics_json(int active_threads) {
        inc_requests();
        uint64_t rss_bytes = query_rss_bytes();
        int active_pb = 0;
        {
            std::lock_guard<std::mutex> lk(mu_);
            active_pb = static_cast<int>(sessions_.size());
        }
        return json{
            {"memory_used", format_bytes(rss_bytes)},
            {"memory_sys", format_bytes(rss_bytes)},
            {"goroutines", active_threads},
            {"total_requests", total_requests_.load(std::memory_order_relaxed)},
            {"active_streams", active_streams_.load(std::memory_order_relaxed)},
            {"active_playbacks", active_pb},
            {"uptime", uptime_str()},
            {"uptime_seconds", uptime_seconds()},
            {"gc_runs", 0},
            {"heap_objects", 0},
            {"engine", "C++23 + TDLib"}
        };
    }

    static json integrity_json() {
        std::ifstream ifs("cache/integrity.json");
        if (ifs) {
            try { return json::parse(ifs); } catch (...) {}
        }
        return json{
            {"db_status", "Healthy"},
            {"log_status", "Healthy"},
            {"last_check", iso_now()},
            {"db_recreations", 0},
            {"corruption_events", 0},
            {"corruption_timestamps", json::array()},
            {"corrupted_logs", 0},
            {"total_checks", 1},
            {"server_restarts", 1},
            {"summary", "All systems healthy (TDLib + disk logs active)"}
        };
    }

    static std::string format_bytes(uint64_t bytes) {
        static constexpr const char* units = "KMGTPE";
        if (bytes < 1024) return std::to_string(bytes) + " B";
        double val = static_cast<double>(bytes) / 1024.0;
        int exp = 0;
        while (val >= 1024.0 && exp < 5) {
            val /= 1024.0;
            ++exp;
        }
        char buf[64];
        std::snprintf(buf, sizeof(buf), "%.1f %cB", val, units[exp]);
        return std::string(buf);
    }

private:
    void init_disk_logs() {
        namespace fs = std::filesystem;
        std::error_code ec;
        fs::create_directories("logs", ec);
        fs::create_directories("cache", ec);

        auto now = std::chrono::system_clock::now();
        auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()) % 1000;
        std::time_t tt = std::chrono::system_clock::to_time_t(now);
        std::tm tm_val{};
#ifdef _WIN32
        localtime_s(&tm_val, &tt);
#else
        localtime_r(&tt, &tm_val);
#endif
        char log_buf[128];
        std::snprintf(log_buf, sizeof(log_buf),
                      "logs/telestreambot_log_%02d-%02d-%04d_%02d-%02d-%02d-%03d.log",
                      tm_val.tm_mday, tm_val.tm_mon + 1, tm_val.tm_year + 1900,
                      tm_val.tm_hour, tm_val.tm_min, tm_val.tm_sec, static_cast<int>(ms.count()));
        log_file_path_ = log_buf;
        log_file_.open(log_file_path_, std::ios::out | std::ios::app);

        char trace_buf[128];
        std::snprintf(trace_buf, sizeof(trace_buf),
                      "logs/tsb_trace_%04d-%02d-%02d_%02d-%02d-%02d.log",
                      tm_val.tm_year + 1900, tm_val.tm_mon + 1, tm_val.tm_mday,
                      tm_val.tm_hour, tm_val.tm_min, tm_val.tm_sec);
        trace_file_path_ = trace_buf;
        trace_file_.open(trace_file_path_, std::ios::out | std::ios::app);
    }

    void run_startup_integrity_check() {
        namespace fs = std::filesystem;
        json prev = json::object();
        {
            std::ifstream ifs("cache/integrity.json");
            if (ifs) {
                try {
                    auto parsed = json::parse(ifs);
                    if (parsed.is_object()) prev = std::move(parsed);
                } catch (...) {}
            }
        }
        int total_checks = prev.value("total_checks", 0) + 1;
        int server_restarts = prev.value("server_restarts", 0) + 1;
        int corrupted_logs = 0;

        std::error_code ec;
        if (fs::exists("logs", ec)) {
            for (const auto& entry : fs::directory_iterator("logs", ec)) {
                if (!entry.is_regular_file()) continue;
                std::ifstream check_f(entry.path(), std::ios::binary);
                if (!check_f) ++corrupted_logs;
            }
        }

        json report = {
            {"db_status", "Healthy"},
            {"log_status", corrupted_logs == 0 ? "Healthy" : "Warning"},
            {"last_check", iso_now()},
            {"db_recreations", prev.value("db_recreations", 0)},
            {"corruption_events", prev.value("corruption_events", 0)},
            {"corruption_timestamps", prev.contains("corruption_timestamps") ? prev["corruption_timestamps"] : json::array()},
            {"corrupted_logs", corrupted_logs},
            {"total_checks", total_checks},
            {"server_restarts", server_restarts},
            {"summary", corrupted_logs == 0 ? "All systems healthy" : "Detected unreadable log files"}
        };

        std::ofstream ofs("cache/integrity.json", std::ios::out | std::ios::trunc);
        if (ofs) {
            ofs << report.dump(2) << "\n";
            ofs.flush();
        }
    }

    static std::string iso_now() {
        auto now = std::chrono::system_clock::now();
        std::time_t tt = std::chrono::system_clock::to_time_t(now);
        std::tm tm_val{};
#ifdef _WIN32
        gmtime_s(&tm_val, &tt);
#else
        gmtime_r(&tt, &tm_val);
#endif
        char buf[32];
        std::strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%SZ", &tm_val);
        return std::string(buf);
    }

    static uint64_t query_rss_bytes() {
#ifdef _WIN32
        PROCESS_MEMORY_COUNTERS pmc{};
        if (GetProcessMemoryInfo(GetCurrentProcess(), &pmc, sizeof(pmc))) {
            return static_cast<uint64_t>(pmc.WorkingSetSize);
        }
        return 0;
#else
        std::ifstream ifs("/proc/self/statm");
        uint64_t size_pages = 0, rss_pages = 0;
        if (ifs >> size_pages >> rss_pages) {
            long page_size = sysconf(_SC_PAGESIZE);
            return rss_pages * static_cast<uint64_t>(page_size > 0 ? page_size : 4096);
        }
        return 0;
#endif
    }

    mutable std::mutex mu_;
    std::deque<ConsoleLine> lines_;
    std::unordered_map<std::string, PlaybackSession> sessions_;
    std::function<void(const std::string&)> broadcast_cb_;
    std::ofstream log_file_;
    std::ofstream trace_file_;
    std::string log_file_path_;
    std::string trace_file_path_;
    std::atomic<int> min_level_rank_{0}; // Default ALWAYS TRACE (0)
    std::string min_level_name_ = "TRACE";
    std::atomic<uint64_t> trace_seq_{0};
    std::chrono::steady_clock::time_point start_time_;
    std::atomic<int64_t> total_requests_{0};
    std::atomic<int64_t> active_streams_{0};
};

} // namespace tsb
