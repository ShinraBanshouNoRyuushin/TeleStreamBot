// TeleStream Bot — Stateful Pseudo-Telegram Server & Drop-In Mock TDLib Shared Library (LBBDSA Harness)
// Faithfully models Telegram DC4 upload physics, chat history, reply quotes, rich-text entities,
// forwardMessages, deleteMessages, and TDLib 32 MiB Fair-Share UploadResourceManager.
// Persists authoritative Pseudo-Telegram server state to TSB_MOCK_STATE_PATH for 1:1 LBBDSA tallying.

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
#include <fstream>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

using json = nlohmann::json;

namespace {

constexpr int64_t kPrimaryChatId = -1001792163365LL;
constexpr int64_t kArchiveChatId = -1001792163366LL;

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
};

struct MockState {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<std::string> out_q;
    std::atomic<int> next_cid{1};
    std::atomic<int> next_fid{2000};
    std::atomic<int64_t> next_mid{200};
    std::atomic<bool> running{true};

    bool fairshare = true;
    double uplink_bps = 25.0 * 1024.0 * 1024.0; // 200 Mbps (~25 MB/s)
    int64_t part_size = 512 * 1024;             // 512 KiB TDLib big-file part
    double rtt_sec = 0.30;                      // 300 ms DC4 RTT
    std::string state_path;

    std::unordered_map<int, MockUploadFile> files_by_id;
    std::unordered_map<std::string, int> fid_by_path;
    std::vector<int> upload_order;

    // Stateful Pseudo-Telegram chats & tally counters
    std::unordered_map<int64_t, std::vector<json>> chat_messages;
    json sent_texts = json::array();
    json forwarded_records = json::array();
    json deleted_message_ids = json::array();
    json album_sends = json::array();
    json edit_media_calls = json::array();
    int sent_text_count = 0;

    std::thread worker;

    MockState() {
        const char* mode = std::getenv("TSB_MOCK_MODE");
        fairshare = !(mode && std::string(mode) == "stock_greedy");
        if (const char* mbps_env = std::getenv("TSB_MOCK_UPLINK_MBPS")) {
            double m = std::atof(mbps_env);
            if (m > 1.0) uplink_bps = (m * 1000000.0) / 8.0;
        }
        if (const char* rtt_env = std::getenv("TSB_MOCK_RTT_MS")) {
            double ms = std::atof(rtt_env);
            if (ms >= 5.0 && ms <= 2000.0) rtt_sec = ms / 1000.0;
        }
        if (const char* sp = std::getenv("TSB_MOCK_STATE_PATH")) {
            state_path = sp;
        }
        seed_pseudo_telegram_chats();
        persist_state_locked();
        worker = std::thread([this]() { scheduler_loop(); });
    }

    ~MockState() {
        running.store(false);
        cv.notify_all();
        if (worker.joinable()) worker.join();
    }

    static json make_doc_msg(int64_t chat_id, int64_t mid, int64_t date_unix,
                             const std::string& fname, const std::string& mime,
                             int64_t size_bytes, int fid, int64_t reply_to_mid) {
        json m = {
            {"@type", "message"},
            {"id", mid << 20},
            {"chat_id", chat_id},
            {"date", date_unix},
            {"is_outgoing", true},
            {"can_get_message_thread", true},
            {"content", {
                {"@type", "messageDocument"},
                {"document", {
                    {"@type", "document"},
                    {"file_name", fname},
                    {"mime_type", mime},
                    {"document", {
                        {"@type", "file"},
                        {"id", fid},
                        {"size", size_bytes},
                        {"expected_size", size_bytes},
                        {"local", {{"@type", "localFile"}, {"path", ""}, {"is_downloading_completed", false}}},
                        {"remote", {{"@type", "remoteFile"}, {"id", "R_SEED_" + std::to_string(fid)}, {"unique_id", "U_" + std::to_string(fid)}, {"is_uploading_completed", true}, {"is_uploading_active", false}, {"uploaded_size", size_bytes}}}
                    }}
                }},
                {"caption", {{"@type", "formattedText"}, {"text", ""}, {"entities", json::array()}}}
            }}
        };
        if (reply_to_mid > 0) {
            m["reply_to"] = {
                {"@type", "messageReplyToMessage"},
                {"chat_id", chat_id},
                {"message_id", reply_to_mid << 20}
            };
        }
        return m;
    }

    void seed_pseudo_telegram_chats() {
        int64_t base_ts = 1796370000LL;
        auto& primary = chat_messages[kPrimaryChatId];
        primary.push_back({
            {"@type", "message"},
            {"id", int64_t{100} << 20},
            {"chat_id", kPrimaryChatId},
            {"date", base_ts},
            {"is_outgoing", true},
            {"content", {
                {"@type", "messageText"},
                {"text", {
                    {"@type", "formattedText"},
                    {"text", "Dated Upload - 28/11/2026 (Non-BD)"},
                    {"entities", json::array()}
                }}
            }}
        });
        primary.push_back(make_doc_msg(
            kPrimaryChatId, 101, base_ts + 60,
            "Romelia_War_Chronicle_S01E09_A_Story_of_the_Future_1080p_CR_WEB.mkv",
            "video/x-matroska", 970560000LL, 1001, 100));
        primary.push_back(make_doc_msg(
            kPrimaryChatId, 102, base_ts + 61,
            "Romelia_War_Chronicle_S01E10_A_Story_of_the_Future_1080p_CR_WEB.mkv",
            "video/x-matroska", 990690000LL, 1002, 100));
        primary.push_back(make_doc_msg(
            kPrimaryChatId, 103, base_ts + 62,
            "manifest -> 28/11/2026 — 09:19:28.txt",
            "text/plain", 19968LL, 1003, 100));

        auto& archive = chat_messages[kArchiveChatId];
        archive.push_back({
            {"@type", "message"},
            {"id", int64_t{50} << 20},
            {"chat_id", kArchiveChatId},
            {"date", base_ts - 3600},
            {"is_outgoing", true},
            {"content", {
                {"@type", "messageText"},
                {"text", {{"@type", "formattedText"}, {"text", "Archive Root"}, {"entities", json::array()}}}
            }}
        });
    }

    void persist_state_locked() {
        if (state_path.empty()) return;
        try {
            json counts = json::object();
            for (const auto& [cid, vec] : chat_messages) {
                counts[std::to_string(cid)] = static_cast<int>(vec.size());
            }
            json dump_obj = {
                {"sent_text_count", sent_text_count},
                {"sent_texts", sent_texts},
                {"forwarded_records", forwarded_records},
                {"deleted_message_ids", deleted_message_ids},
                {"album_sends", album_sends},
            {"edit_media_calls", edit_media_calls},
                {"chat_message_counts", counts}
            };
            std::string tmp = state_path + ".tmp";
            std::ofstream ofs(tmp, std::ios::binary | std::ios::trunc);
            if (ofs) {
                ofs << dump_obj.dump(2);
                ofs.close();
                std::error_code ec;
                std::filesystem::rename(tmp, state_path, ec);
                if (ec) {
                    std::ofstream ofs2(state_path, std::ios::binary | std::ios::trunc);
                    if (ofs2) ofs2 << dump_obj.dump(2);
                }
            }
        } catch (...) {}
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
        constexpr int kTickMs = 50;
        double carry_bytes = 0.0;
        size_t rr_cursor = 0;

        while (running.load()) {
            std::this_thread::sleep_for(std::chrono::milliseconds(kTickMs));
            std::lock_guard<std::mutex> lk(mu);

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

            const double max_window_bps = fairshare
                ? (static_cast<double>(32LL << 20) / rtt_sec)
                : (static_cast<double>(4LL << 20) / rtt_sec);
            const double eff_bps = std::min(uplink_bps, max_window_bps);
            carry_bytes += eff_bps * (static_cast<double>(kTickMs) / 1000.0);

            int64_t parts_to_send = static_cast<int64_t>(carry_bytes / static_cast<double>(part_size));
            if (parts_to_send <= 0) continue;
            carry_bytes -= static_cast<double>(parts_to_send * part_size);

            if (!fairshare) {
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
                std::vector<MockUploadFile*> touched;
                for (int64_t p = 0; p < parts_to_send; ++p) {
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

#ifdef _WIN32
#define TSB_EXPORT __declspec(dllexport)
#else
#define TSB_EXPORT
#endif

extern "C" {

TSB_EXPORT int td_create_client_id() {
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

TSB_EXPORT const char* td_execute(const char* request) {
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

TSB_EXPORT void td_send(int cid, const char* request) {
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
            {"first_name", "PseudoTGUser"},
            {"usernames", {{"@type", "usernames"}, {"editable_username", "pseudo_tsb_user"}}}
        });
        return;
    }
    if (t == "addProxy") {
        static int pid = 100;
        reply({{"@type", "proxy"}, {"id", ++pid}});
        return;
    }
    if (t == "enableProxy" || t == "disableProxy" || t == "optimizeStorage" || t == "close" ||
        t == "deleteFile" || t == "loadChats" || t == "setChatDraftMessage") {
        reply({{"@type", "ok"}});
        return;
    }
    if (t == "getChats") {
        reply({{"@type", "chats"}, {"total_count", 2}, {"chat_ids", json::array({kPrimaryChatId, kArchiveChatId})}});
        return;
    }
    if (t == "getChat") {
        int64_t ch_id = req.value("chat_id", kPrimaryChatId);
        bool is_arch = (ch_id == kArchiveChatId);
        json chat_obj = {
            {"@type", "chat"},
            {"id", ch_id},
            {"title", is_arch ? "Anime Abode Archive" : "Anime Abode Discussion Board"},
            {"type", {{"@type", "chatTypeSupergroup"}, {"supergroup_id", is_arch ? 1792163366LL : 1792163365LL}, {"is_channel", false}}}
        };
        if (auto it = st.chat_messages.find(ch_id); it != st.chat_messages.end() && !it->second.empty()) {
            chat_obj["last_message"] = it->second.back();
        }
        reply(chat_obj);
        return;
    }
    if (t == "getChatHistory") {
        int64_t ch_id = req.value("chat_id", kPrimaryChatId);
        int64_t from_mid = req.value("from_message_id", int64_t{0});
        int limit = std::clamp(req.value("limit", 50), 1, 100);
        json out = json::array();
        auto it = st.chat_messages.find(ch_id);
        if (it != st.chat_messages.end()) {
            const auto& vec = it->second;
            for (auto rit = vec.rbegin(); rit != vec.rend(); ++rit) {
                int64_t mid = rit->value("id", int64_t{0});
                if (from_mid > 0 && mid >= from_mid) continue;
                out.push_back(*rit);
                if (static_cast<int>(out.size()) >= limit) break;
            }
        }
        reply({{"@type", "messages"}, {"total_count", out.size()}, {"messages", out}});
        return;
    }
    if (t == "getMessage") {
        int64_t ch_id = req.value("chat_id", kPrimaryChatId);
        int64_t mid = req.value("message_id", int64_t{0});
        auto it = st.chat_messages.find(ch_id);
        if (it != st.chat_messages.end()) {
            for (const auto& m : it->second) {
                if (m.value("id", int64_t{0}) == mid) {
                    reply(m);
                    return;
                }
            }
        }
        reply({{"@type", "message"}, {"id", mid}, {"chat_id", ch_id}});
        return;
    }
    if (t == "deleteMessages") {
        int64_t ch_id = req.value("chat_id", kPrimaryChatId);
        std::vector<int64_t> del_td_ids;
        if (req.contains("message_ids") && req["message_ids"].is_array()) {
            for (const auto& x : req["message_ids"]) {
                int64_t td_id = x.get<int64_t>();
                del_td_ids.push_back(td_id);
                st.deleted_message_ids.push_back(td_id >> 20);
            }
        }
        if (auto it = st.chat_messages.find(ch_id); it != st.chat_messages.end()) {
            auto& vec = it->second;
            vec.erase(std::remove_if(vec.begin(), vec.end(), [&](const json& m) {
                int64_t id = m.value("id", int64_t{0});
                return std::find(del_td_ids.begin(), del_td_ids.end(), id) != del_td_ids.end();
            }), vec.end());
        }
        st.persist_state_locked();
        reply({{"@type", "ok"}});
        st.push_locked({
            {"@type", "updateDeleteMessages"},
            {"@client_id", cid},
            {"chat_id", ch_id},
            {"message_ids", del_td_ids},
            {"is_permanent", true},
            {"from_cache", false}
        });
        return;
    }
    if (t == "forwardMessages") {
        int64_t to_chat = req.value("chat_id", kArchiveChatId);
        int64_t from_chat = req.value("from_chat_id", kPrimaryChatId);
        json fwd_msgs = json::array();
        json rec_ids = json::array();
        if (req.contains("message_ids") && req["message_ids"].is_array()) {
            for (const auto& x : req["message_ids"]) {
                int64_t src_td_id = x.get<int64_t>();
                int64_t src_mid = src_td_id >> 20;
                rec_ids.push_back(src_mid);
                json copy_m = {
                    {"@type", "message"},
                    {"id", st.next_mid.fetch_add(1) << 20},
                    {"chat_id", to_chat},
                    {"date", static_cast<int64_t>(std::time(nullptr))},
                    {"is_outgoing", true},
                    {"content", {{"@type", "messageText"}, {"text", {{"@type", "formattedText"}, {"text", "Forwarded #" + std::to_string(src_mid)}, {"entities", json::array()}}}}}
                };
                if (auto it = st.chat_messages.find(from_chat); it != st.chat_messages.end()) {
                    for (const auto& m : it->second) {
                        if (m.value("id", int64_t{0}) == src_td_id) {
                            copy_m = m;
                            copy_m["id"] = st.next_mid.fetch_add(1) << 20;
                            copy_m["chat_id"] = to_chat;
                            break;
                        }
                    }
                }
                st.chat_messages[to_chat].push_back(copy_m);
                fwd_msgs.push_back(copy_m);
            }
        }
        st.forwarded_records.push_back({
            {"from_chat_id", from_chat},
            {"to_chat_id", to_chat},
            {"message_ids", rec_ids},
            {"count", rec_ids.size()}
        });
        st.persist_state_locked();
        reply({{"@type", "messages"}, {"total_count", fwd_msgs.size()}, {"messages", fwd_msgs}});
        return;
    }
    if (t == "editMessageMedia") {
        int64_t ch_id = req.value("chat_id", kPrimaryChatId);
        int64_t msg_id = req.value("message_id", int64_t{0});
        json imc = req.value("input_message_content", json::object());
        std::string fpath = extract_input_file_path(imc);
        std::string cap;
        if (imc.contains("caption") && imc["caption"].is_object()) {
            cap = imc["caption"].value("text", "");
        }
        std::string fname = std::filesystem::path(fpath).filename().string();
        st.edit_media_calls.push_back({
            {"chat_id", ch_id},
            {"message_id", msg_id},
            {"file_path", fpath},
            {"file_name", fname},
            {"caption", cap}
        });
        st.persist_state_locked();
        json edited = {
            {"@type", "message"},
            {"id", msg_id},
            {"chat_id", ch_id},
            {"date", static_cast<int64_t>(std::time(nullptr))},
            {"content", {
                {"@type", "messageDocument"},
                {"document", {
                    {"@type", "document"},
                    {"file_name", fname.empty() ? "replaced.bin" : fname},
                    {"mime_type", "application/octet-stream"},
                    {"document", {{"@type", "file"}, {"id", st.next_fid.fetch_add(1)}, {"size", 1024}}}
                }},
                {"caption", {{"@type", "formattedText"}, {"text", cap}, {"entities", json::array()}}}
            }}
        };
        reply(edited);
        return;
    }
    if (t == "preliminaryUploadFile") {
        std::string chk_path = extract_input_file_path(req.value("file", json::object()));
        if (chk_path.find("MOCK_SERVER_REJECT_400") != std::string::npos) {
            reply({{"@type", "error"}, {"code", 400}, {"message", "FILE_PARTS_INVALID: Telegram server rejected upload"}});
            return;
        }
        std::string fpath = extract_input_file_path(req.value("file", json::object()));
        int prio = req.value("priority", 32);
        std::error_code ec;
        int64_t fsz = std::filesystem::exists(fpath, ec) ? static_cast<int64_t>(std::filesystem::file_size(fpath, ec)) : (16LL << 20);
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
        int64_t ch_id = req.value("chat_id", kPrimaryChatId);
        int64_t reply_td = 0;
        if (req.contains("reply_to") && req["reply_to"].is_object()) {
            reply_td = req["reply_to"].value("message_id", int64_t{0});
        }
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
                    {"date", static_cast<int64_t>(std::time(nullptr))},
                    {"is_outgoing", true},
                    {"sending_state", {{"@type", "messageSendingStatePending"}}},
                    {"content", {
                        {"@type", "messageDocument"},
                        {"document", {{"@type", "document"}, {"file_name", std::filesystem::path(fpath).filename().string()}, {"document", fobj}}}
                    }}
                };
                if (reply_td > 0) {
                    m["reply_to"] = {{"@type", "messageReplyToMessage"}, {"chat_id", ch_id}, {"message_id", reply_td}};
                }
                msgs.push_back(m);
                json m_ok = m;
                m_ok.erase("sending_state");
                m_ok["id"] = (st.next_mid.fetch_add(1)) << 20;
                st.chat_messages[ch_id].push_back(m_ok);
                committed.emplace_back(tmp_mid, m_ok);
            }
        }
        st.album_sends.push_back({
            {"chat_id", ch_id},
            {"count", committed.size()},
            {"reply_to_message_id", reply_td >> 20}
        });
        st.persist_state_locked();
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
        int64_t ch_id = req.value("chat_id", kPrimaryChatId);
        int64_t reply_td = 0;
        if (req.contains("reply_to") && req["reply_to"].is_object()) {
            reply_td = req["reply_to"].value("message_id", int64_t{0});
        }
        json imc = req.value("input_message_content", json::object());
        std::string imc_type = imc.value("@type", "");
        int64_t new_mid = st.next_mid.fetch_add(1) << 20;
        json m;
        if (imc_type == "inputMessageText") {
            json ft = imc.value("text", json{{"@type", "formattedText"}, {"text", ""}, {"entities", json::array()}});
            m = {
                {"@type", "message"},
                {"id", new_mid},
                {"chat_id", ch_id},
                {"date", static_cast<int64_t>(std::time(nullptr))},
                {"is_outgoing", true},
                {"content", {{"@type", "messageText"}, {"text", ft}}}
            };
            if (reply_td > 0) {
                m["reply_to"] = {{"@type", "messageReplyToMessage"}, {"chat_id", ch_id}, {"message_id", reply_td}};
            }
            st.sent_text_count += 1;
            st.sent_texts.push_back({
                {"chat_id", ch_id},
                {"message_id", new_mid >> 20},
                {"text", ft.value("text", "")},
                {"entities", ft.value("entities", json::array())},
                {"reply_to_message_id", reply_td >> 20}
            });
            st.chat_messages[ch_id].push_back(m);
            st.persist_state_locked();
        } else {
            std::string fpath = extract_input_file_path(imc);
            int fid = st.fid_by_path.count(fpath) ? st.fid_by_path[fpath] : st.next_fid.fetch_add(1);
            json fobj = st.files_by_id.count(fid)
                ? MockState::make_file_json(st.files_by_id[fid])
                : json{{"@type", "file"}, {"id", fid}, {"size", 0}, {"remote", {{"@type", "remoteFile"}, {"is_uploading_completed", true}, {"is_uploading_active", false}}}};
            m = {
                {"@type", "message"},
                {"id", new_mid},
                {"chat_id", ch_id},
                {"date", static_cast<int64_t>(std::time(nullptr))},
                {"is_outgoing", true},
                {"content", {
                    {"@type", "messageDocument"},
                    {"document", {{"@type", "document"}, {"file_name", std::filesystem::path(fpath).filename().string()}, {"document", fobj}}}
                }}
            };
            if (reply_td > 0) {
                m["reply_to"] = {{"@type", "messageReplyToMessage"}, {"chat_id", ch_id}, {"message_id", reply_td}};
            }
            st.chat_messages[ch_id].push_back(m);
            st.persist_state_locked();
        }
        reply(m);
        return;
    }
    reply({{"@type", "ok"}});
}

TSB_EXPORT const char* td_receive(double timeout) {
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
