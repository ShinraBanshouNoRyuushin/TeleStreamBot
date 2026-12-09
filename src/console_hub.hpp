#pragma once
#include "../third_party/json.hpp"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <ctime>
#include <deque>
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
    ConsoleHub() : start_time_(std::chrono::steady_clock::now()) {}

    void set_broadcast_cb(std::function<void(const std::string&)> cb) {
        std::lock_guard<std::mutex> lk(mu_);
        broadcast_cb_ = std::move(cb);
    }

    void log(const std::string& level, const std::string& msg) {
        std::string ts = iso_now();
        std::string payload;
        std::function<void(const std::string&)> cb;
        {
            std::lock_guard<std::mutex> lk(mu_);
            lines_.push_back(ConsoleLine{ts, level, msg});
            if (lines_.size() > 1000) lines_.pop_front();
            cb = broadcast_cb_;
        }
        std::fprintf(stderr, "[%s] [%s] %s\n", ts.c_str(), level.c_str(), msg.c_str());
        if (cb) {
            json j = {
                {"type", "console_line"},
                {"data", {{"timestamp", ts}, {"level", level}, {"message", msg}}}
            };
            cb(j.dump());
        }
    }

    json console_history_json(const std::string& since) const {
        std::lock_guard<std::mutex> lk(mu_);
        json arr = json::array();
        for (const auto& l : lines_) {
            if (!since.empty() && l.timestamp <= since) continue;
            arr.push_back({{"timestamp", l.timestamp}, {"level", l.level}, {"message", l.message}});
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
            {"engine", "C++20 + TDLib"}
        };
    }

    static json integrity_json() {
        std::ifstream ifs("cache/integrity.json");
        if (ifs) {
            try { return json::parse(ifs); } catch (...) {}
        }
        return json{
            {"db_status", "Waiting…"},
            {"log_status", "Waiting…"},
            {"last_check", "--"},
            {"db_recreations", 0},
            {"corruption_events", 0},
            {"corruption_timestamps", json::array()},
            {"corrupted_logs", 0},
            {"total_checks", 0},
            {"server_restarts", 0},
            {"summary", "Waiting for first check…"}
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
    std::chrono::steady_clock::time_point start_time_;
    std::atomic<int64_t> total_requests_{0};
    std::atomic<int64_t> active_streams_{0};
};

} // namespace tsb
