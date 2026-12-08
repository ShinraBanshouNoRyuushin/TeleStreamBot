// TeleStream Bot — Linux Mock-DC + Drop-In Mock TDLib Shared Library (LBBDSA Harness)
// Faithfully models Telegram DC4 upload physics & TDLib UploadResourceManager:
//   - TSB_MOCK_MODE=stock_greedy   : Stock TDLib 4 MiB Greedy (1 file active, ~13.3 MB/s @ 300ms RTT)
//   - TSB_MOCK_MODE=fairshare_32mb : Option A Patched 32 MiB Fair-Share (all 8 files equal speed, 200 Mbps saturation)
//
// Build: g++ -std=c++23 -O2 -fPIC -shared -I../../third_party mock_tdjson.cpp -pthread -o libmock_tdjson.so

#include "json.hpp"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <filesystem>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

using json = nlohmann::json;

namespace {

struct MockUploadFile {
    int id = 0;
    int client_id = 0;
    std::string local_path;
    std::string remote_id;
    int64_t size = 0;
    int64_t uploaded = 0;
    int priority = 32;
    bool active = false;
    bool completed = false;
    bool cancelled = false;
    int64_t active_limit = 0; // in-flight bytes allocated by ResourceManager
};

struct MockState {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<std::string> out_q;
    std::atomic<int> next_cid{1};
    std::atomic<int> next_fid{2000};
    std::atomic<int64_t> next_mid{50000};
    std::atomic<bool> running{true};

    bool fairshare = true;
    double uplink_bps = 25.0 * 1024.0 * 1024.0; // 200 Mbps (~25 MB/s)
    int64_t part_size = 512 * 1024;             // 512 KiB TDLib big-file part
    double rtt_sec = 0.30;                      // 300 ms DC4 RTT

    std::unordered_map<int, MockUploadFile> files_by_id;
    std::unordered_map<std::string, int> fid_by_path;
    std::vector<int> upload_order; // insertion order (mirrors TDLib to_xload_)
    std::thread worker;

    MockState() {
        const char* mode = std::getenv("TSB_MOCK_MODE");
        if (mode && std::string(mode) == "stock_greedy") {
            fairshare = false;
        } else {
            fairshare = true;
        }
        if (const char* mbps_env = std::getenv("TSB_MOCK_UPLINK_MBPS")) {
            double m = std::atof(mbps_env);
            if (m > 1.0) uplink_bps = (m * 1000000.0) / 8.0;
        }
        worker = std::thread([this]() { scheduler_loop(); });
    }

    ~MockState() {
        running.store(false);
        cv.notify_all();
        if (worker.joinable()) worker.join();
    }

    void push_locked(const json& j) {
        out_q.push_back(j.dump());
        cv.notify_all();
    }

    static json make_file_json(const MockUploadFile& f) {
        return json{
            {"@type", "file"},
            {"id", f.id},
            {"size", f.size},
            {"expected_size", f.size},
            {"local", {
                {"@type", "localFile"},
                {"path", f.local_path},
                {"can_be_downloaded", false},
                {"can_be_deleted", false},
                {"is_downloading_active", false},
                {"is_downloading_completed", true},
                {"download_offset", 0},
                {"downloaded_prefix_size", f.size},
                {"downloaded_size", f.size}
            }},
            {"remote", {
                {"@type", "remoteFile"},
                {"id", f.remote_id},
                {"unique_id", f.remote_id.empty() ? "" : ("uniq_" + std::to_string(f.id))},
                {"is_uploading_active", f.active},
                {"is_uploading_completed", f.completed},
                {"uploaded_size", f.uploaded}
            }}
        };
    }

    void scheduler_loop() {
        // Tick every 50ms: distribute simulated wire bytes faithfully according to TDLib ResourceManager mode
        constexpr int kTickMs = 50;
        double carry_bytes = 0.0;
        size_t rr_cursor = 0;

        while (running.load()) {
            std::this_thread::sleep_for(std::chrono::milliseconds(kTickMs));
            std::lock_guard<std::mutex> lk(mu);

            // Collect active files in top priority tier
            int top_prio = -1;
            std::vector<MockUploadFile*> active_files;
            for (int fid : upload_order) {
                auto it = files_by_id.find(fid);
                if (it == files_by_id.end()) continue;
                auto& f = it->second;
                if (!f.active || f.completed || f.cancelled || f.uploaded >= f.size) continue;
                if (f.priority > top_prio) {
                    top_prio = f.priority;
                    active_files.clear();
                    active_files.push_back(&f);
                } else if (f.priority == top_prio) {
                    active_files.push_back(&f);
                }
            }
            if (active_files.empty()) {
                carry_bytes = 0.0;
                continue;
            }

            // Compute effective wire throughput:
            // - stock_greedy: 4 MiB in-flight / 0.30s RTT = ~13.98 MB/s (~111 Mbps) on 1 single file!
            // - fairshare_32mb: 32 MiB in-flight / 0.30s RTT = ~111 MB/s window -> capped by user's 200 Mbps (25 MB/s) uplink!
            const double max_window_bps = fairshare
                ? (static_cast<double>(32LL << 20) / rtt_sec)
                : (static_cast<double>(4LL << 20) / rtt_sec);
            const double eff_bps = std::min(uplink_bps, max_window_bps);
            carry_bytes += eff_bps * (static_cast<double>(kTickMs) / 1000.0);

            int64_t parts_to_send = static_cast<int64_t>(carry_bytes / static_cast<double>(part_size));
            if (parts_to_send <= 0) continue;
            carry_bytes -= static_cast<double>(parts_to_send * part_size);

            if (!fairshare) {
                // Stock TDLib Mode::Greedy / Mode::Baseline:
                // ResourceManager::satisfy_node gives 100% of 4 MiB budget to ONE file (first active) until done!
                MockUploadFile* f = active_files[0];
                int64_t add = parts_to_send * part_size;
                f->uploaded = std::min(f->size, f->uploaded + add);
                if (f->uploaded >= f->size) {
                    f->active = false;
                    f->completed = true;
                    f->remote_id = std::string(52, 'R') + std::to_string(f->id);
                }
                push_locked({
                    {"@type", "updateFile"},
                    {"@client_id", f->client_id},
                    {"file", make_file_json(*f)}
                });
            } else {
                // Option A Patched TDLib Mode::FairShare (32 MiB budget, 512 KiB round-robin quanta across ALL active files!)
                std::vector<MockUploadFile*> touched;
                for (int64_t p = 0; p < parts_to_send; ++p) {
                    // Pick next unfinished active file in strict round-robin order
                    MockUploadFile* chosen = nullptr;
                    for (size_t tries = 0; tries < active_files.size(); ++tries) {
                        MockUploadFile* cand = active_files[(rr_cursor + tries) % active_files.size()];
                        if (cand->active && !cand->completed && cand->uploaded < cand->size) {
                            chosen = cand;
                            rr_cursor = (rr_cursor + tries + 1) % active_files.size();
                            break;
                        }
                    }
                    if (!chosen) break;
                    chosen->uploaded = std::min(chosen->size, chosen->uploaded + part_size);
                    if (chosen->uploaded >= chosen->size) {
                        chosen->active = false;
                        chosen->completed = true;
                        chosen->remote_id = std::string(52, 'F') + std::to_string(chosen->id);
                    }
                    if (std::find(touched.begin(), touched.end(), chosen) == touched.end()) {
                        touched.push_back(chosen);
                    }
                }
                for (MockUploadFile* f : touched) {
                    push_locked({
                        {"@type", "updateFile"},
                        {"@client_id", f->client_id},
                        {"file", make_file_json(*f)}
                    });
                }
            }
        }
    }
};

MockState& state() {
    static MockState s;
    return s;
}

thread_local std::string tls_recv_buf;
thread_local std::string tls_exec_buf;

std::string extract_input_file_path(const json& obj) {
    if (!obj.is_object()) return "";
    if (obj.contains("path") && obj["path"].is_string()) return obj["path"].get<std::string>();
    for (auto it = obj.begin(); it != obj.end(); ++it) {
        if (it.value().is_object()) {
            std::string sub = extract_input_file_path(it.value());
            if (!sub.empty()) return sub;
        }
    }
    return "";
}

} // namespace

extern "C" {

int td_create_client_id() {
    auto& st = state();
    int cid = st.next_cid.fetch_add(1);
    std::lock_guard<std::mutex> lk(st.mu);
    st.push_locked({
        {"@type", "updateAuthorizationState"},
        {"@client_id", cid},
        {"authorization_state", {{"@type", "authorizationStateWaitTdlibParameters"}}}
    });
    return cid;
}

const char* td_execute(const char* request) {
    auto& st = state();
    json req;
    try { req = json::parse(request ? request : "{}"); } catch (...) { req = json::object(); }
    std::string t = req.value("@type", "");
    json resp = {{"@type", "ok"}};
    if (t == "getOption" && req.value("name", "") == "version") {
        resp = {{"@type", "optionValueString"}, {"value", st.fairshare ? "1.8.71-fairshare32" : "1.8.71-stock4mb"}};
    }
    tls_exec_buf = resp.dump();
    return tls_exec_buf.c_str();
}

void td_send(int cid, const char* request) {
    auto& st = state();
    json req;
    try { req = json::parse(request ? request : "{}"); } catch (...) { return; }
    std::string t = req.value("@type", "");
    std::string extra = req.value("@extra", "");

    auto reply = [&](json r) {
        r["@client_id"] = cid;
        if (!extra.empty()) r["@extra"] = extra;
        st.push_locked(r);
    };

    std::lock_guard<std::mutex> lk(st.mu);
    if (t == "getOption") {
        std::string name = req.value("name", "");
        if (name == "version") {
            reply({{"@type", "optionValueString"}, {"value", st.fairshare ? "1.8.71-fairshare32" : "1.8.71-stock4mb"}});
        } else {
            reply({{"@type", "optionValueEmpty"}});
        }
        return;
    }
    if (t == "setTdlibParameters" || t == "checkAuthenticationBotToken") {
        reply({{"@type", "ok"}});
        st.push_locked({
            {"@type", "updateAuthorizationState"},
            {"@client_id", cid},
            {"authorization_state", {{"@type", "authorizationStateReady"}}}
        });
        return;
    }
    if (t == "getMe") {
        reply({
            {"@type", "user"},
            {"id", 100001},
            {"first_name", "MockUser"},
            {"usernames", {{"@type", "usernames"}, {"editable_username", "mock_tsb_user"}}}
        });
        return;
    }
    if (t == "addProxy") {
        static int pid = 100;
        reply({{"@type", "proxy"}, {"id", ++pid}});
        return;
    }
    if (t == "enableProxy" || t == "disableProxy" || t == "optimizeStorage" || t == "close" || t == "deleteFile" || t == "loadChats") {
        reply({{"@type", "ok"}});
        return;
    }
    if (t == "getChats") {
        reply({{"@type", "chats"}, {"total_count", 1}, {"chat_ids", json::array({-1001792163365LL})}});
        return;
    }
    if (t == "getChat") {
        int64_t ch_id = req.value("chat_id", -1001792163365LL);
        reply({
            {"@type", "chat"},
            {"id", ch_id},
            {"title", "Mock Anime Abode Discussion Board"},
            {"type", {{"@type", "chatTypeSupergroup"}, {"supergroup_id", 1792163365LL}, {"is_channel", false}}}
        });
        return;
    }
    if (t == "getChatHistory") {
        reply({{"@type", "messages"}, {"total_count", 0}, {"messages", json::array()}});
        return;
    }
    if (t == "getMessage") {
        reply({{"@type", "message"}, {"id", req.value("message_id", int64_t{1})}, {"chat_id", req.value("chat_id", int64_t{0})}});
        return;
    }
    if (t == "preliminaryUploadFile") {
        std::string fpath = extract_input_file_path(req.value("file", json::object()));
        int prio = req.value("priority", 32);
        std::error_code ec;
        int64_t fsz = std::filesystem::exists(fpath, ec) ? static_cast<int64_t>(std::filesystem::file_size(fpath, ec)) : (64LL << 20);
        int fid = 0;
        if (auto it = st.fid_by_path.find(fpath); it != st.fid_by_path.end()) {
            fid = it->second;
            auto& f = st.files_by_id[fid];
            f.priority = prio;
            f.cancelled = false;
            if (!f.completed) f.active = true;
        } else {
            fid = st.next_fid.fetch_add(1);
            MockUploadFile f;
            f.id = fid;
            f.client_id = cid;
            f.local_path = fpath;
            f.size = fsz;
            f.uploaded = 0;
            f.priority = prio;
            f.active = true;
            f.completed = false;
            st.files_by_id[fid] = f;
            st.fid_by_path[fpath] = fid;
            st.upload_order.push_back(fid);
        }
        reply(MockState::make_file_json(st.files_by_id[fid]));
        return;
    }
    if (t == "cancelPreliminaryUploadFile") {
        int fid = req.value("file_id", 0);
        if (auto it = st.files_by_id.find(fid); it != st.files_by_id.end()) {
            it->second.active = false;
            it->second.cancelled = true;
        }
        reply({{"@type", "ok"}});
        return;
    }
    if (t == "sendMessageAlbum") {
        int64_t ch_id = req.value("chat_id", int64_t{0});
        json msgs = json::array();
        std::vector<std::pair<int64_t, json>> committed;
        if (req.contains("input_message_contents") && req["input_message_contents"].is_array()) {
            for (const auto& item : req["input_message_contents"]) {
                std::string fpath = extract_input_file_path(item);
                int64_t tmp_mid = st.next_mid.fetch_add(1) << 20;
                int fid = st.fid_by_path.count(fpath) ? st.fid_by_path[fpath] : st.next_fid.fetch_add(1);
                json fobj = st.files_by_id.count(fid)
                    ? MockState::make_file_json(st.files_by_id[fid])
                    : json{{"@type", "file"}, {"id", fid}, {"size", 0}, {"remote", {{"@type", "remoteFile"}, {"is_uploading_completed", true}, {"is_uploading_active", false}}}};
                json m = {
                    {"@type", "message"},
                    {"id", tmp_mid},
                    {"chat_id", ch_id},
                    {"sending_state", {{"@type", "messageSendingStatePending"}}},
                    {"content", {
                        {"@type", "messageDocument"},
                        {"document", {{"@type", "document"}, {"file_name", std::filesystem::path(fpath).filename().string()}, {"document", fobj}}}
                    }}
                };
                msgs.push_back(m);
                json m_ok = m;
                m_ok.erase("sending_state");
                m_ok["id"] = (st.next_mid.fetch_add(1)) << 20;
                committed.emplace_back(tmp_mid, m_ok);
            }
        }
        reply({{"@type", "messages"}, {"total_count", msgs.size()}, {"messages", msgs}});
        for (const auto& [old_id, m_ok] : committed) {
            st.push_locked({
                {"@type", "updateMessageSendSucceeded"},
                {"@client_id", cid},
                {"old_message_id", old_id},
                {"message", m_ok}
            });
        }
        return;
    }
    if (t == "sendMessage") {
        int64_t ch_id = req.value("chat_id", int64_t{0});
        std::string fpath = extract_input_file_path(req.value("input_message_content", json::object()));
        int64_t tmp_mid = st.next_mid.fetch_add(1) << 20;
        int fid = st.fid_by_path.count(fpath) ? st.fid_by_path[fpath] : st.next_fid.fetch_add(1);
        json fobj = st.files_by_id.count(fid)
            ? MockState::make_file_json(st.files_by_id[fid])
            : json{{"@type", "file"}, {"id", fid}, {"size", 0}, {"remote", {{"@type", "remoteFile"}, {"is_uploading_completed", true}, {"is_uploading_active", false}}}};
        json m = {
            {"@type", "message"},
            {"id", tmp_mid},
            {"chat_id", ch_id},
            {"content", {
                {"@type", "messageDocument"},
                {"document", {{"@type", "document"}, {"file_name", std::filesystem::path(fpath).filename().string()}, {"document", fobj}}}
            }}
        };
        reply(m);
        return;
    }
    reply({{"@type", "ok"}});
}

const char* td_receive(double timeout) {
    auto& st = state();
    std::unique_lock<std::mutex> lk(st.mu);
    if (st.out_q.empty()) {
        auto ms = static_cast<int>(std::clamp(timeout * 1000.0, 1.0, 500.0));
        st.cv.wait_for(lk, std::chrono::milliseconds(ms), [&]() { return !st.out_q.empty() || !st.running.load(); });
    }
    if (st.out_q.empty()) return nullptr;
    tls_recv_buf = std::move(st.out_q.front());
    st.out_q.pop_front();
    return tls_recv_buf.c_str();
}

} // extern "C"
