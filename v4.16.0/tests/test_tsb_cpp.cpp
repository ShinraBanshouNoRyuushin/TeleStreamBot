#include "../src/config.hpp"
#include "../src/console_hub.hpp"
#include "../src/crypto_utils.hpp"
#include "../src/embedded_assets.hpp"
#include "../src/http_server.hpp"
#include "../src/tdlib_client.hpp"

#include <cassert>
#include <filesystem>
#include <fstream>
#include <iostream>

int main() {
    // 1. MD5 RFC 1321 test vectors + Go PackFile parity
    assert(tsb::crypto::md5_hex("") == "d41d8cd98f00b204e9800998ecf8427e");
    assert(tsb::crypto::md5_hex("abc") == "900150983cd24fb0d6963f7d28e17f72");
    std::string packed = tsb::crypto::pack_file_hash("movie.mkv", 1048576, "video/x-matroska", 987654321);
    assert(packed == tsb::crypto::md5_hex("movie.mkv1048576video/x-matroska987654321"));
    assert(tsb::crypto::short_hash(packed, 6).size() == 6);
    std::cout << "[PASS] 1. MD5 & Go-compatible PackFile hash\n";

    // 2. RFC 6455 WebSocket Sec-WebSocket-Accept vector
    assert(tsb::crypto::websocket_accept_key("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    std::cout << "[PASS] 2. RFC 6455 WebSocket SHA-1 + Base64 handshake\n";

    // 3. SHA-256 test vector
    assert(tsb::crypto::sha256_hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    std::cout << "[PASS] 3. SHA-256 deterministic worker DB hashing\n";

    // 4. Worker token normalization & primary exclusion
    auto toks = tsb::normalize_worker_tokens(
        {"  111:AAA \n# ignore\nMULTI_TOKEN1=222:BBB,333:CCC;222:BBB", "999:MAIN", "\"444:DDD\""},
        "999:MAIN"
    );
    assert(toks.size() == 4 && toks[0] == "111:AAA" && toks[1] == "222:BBB" && toks[2] == "333:CCC" && toks[3] == "444:DDD");
    std::cout << "[PASS] 4. Worker token normalization\n";

    // 5. RuntimeSettings backward compatibility & round-trip persistence
    std::string tmp_settings = "/working_dir/c_1c36633b09553b55/work/test_settings.json";
    {
        std::ofstream ofs(tmp_settings);
        ofs << R"({"userbot_rate_mode":"rps","userbot_rate_rps":1.5,"channel_multi_upload_mode":"queue"})";
    }
    tsb::AppConfig cfg;
    cfg.settings_path = tmp_settings;
    cfg.load_from_env_and_file("/nonexistent.env");
    cfg.bot_token = "999:MAIN";
    auto rs = cfg.get_runtime();
    assert(rs.bot_rate_rps == 10.0 && rs.bot_rate_burst == 10 && rs.stream_prefetch_chunks == 4 &&
           rs.stream_chunk_size_kb == 1024 && rs.stream_adaptive_fallback == true);

    rs.worker_bot_tokens = {"111:AAA", "222:BBB", "999:MAIN"};
    rs.bot_rate_rps = 25.0;
    rs.stream_chunk_size_kb = 512;
    rs.stream_prefetch_chunks = 8;
    tsb::RuntimeSettings saved;
    std::string serr;
    assert(cfg.save_runtime(rs, saved, serr));
    assert(saved.worker_bot_tokens.size() == 2 && saved.bot_rate_rps == 25.0 && saved.stream_chunk_size_kb == 512);
    std::filesystem::remove(tmp_settings);
    std::cout << "[PASS] 5. RuntimeSettings backward-compat & JSON persistence\n";

    // 6. HTTP Range parser
    auto r1 = tsb::parse_http_range("bytes=0-1023", 10000);
    assert(r1.valid && r1.start == 0 && r1.end == 1023);
    auto r2 = tsb::parse_http_range("bytes=500-", 1000);
    assert(r2.valid && r2.start == 500 && r2.end == 999);
    auto r3 = tsb::parse_http_range("bytes=-200", 1000);
    assert(r3.valid && r3.start == 800 && r3.end == 999);
    auto r4 = tsb::parse_http_range("bytes=2000-3000", 1000);
    assert(!r4.valid);
    std::cout << "[PASS] 6. HTTP Range parser\n";

    // 7. Embedded UI assets verification
    assert(tsb::assets::find_asset("control_room.html").has_value());
    assert(tsb::assets::find_asset("styles.css").has_value());
    assert(tsb::assets::find_asset("app.js").has_value());
    assert(tsb::assets::find_asset("watch.html").has_value());
    std::cout << "[PASS] 7. Embedded Go-identical UI assets present\n";

    // 8. Live TDLib v1.8.71 native dynamic loading test
    tsb::TdLibrary tdlib;
    std::string td_err;
    assert(tdlib.load(td_err));
    std::string ver = tdlib.version();
    assert(!ver.empty() && ver != "unknown");
    std::cout << "[PASS] 8. Official TDLib dynamic load & execute (v" << ver << ")\n";

    // 9. Base64 decode round-trip
    std::string b64 = tsb::crypto::base64_encode(reinterpret_cast<const uint8_t*>("TeleStreamBot"), 13);
    assert(tsb::TdEngine::base64_decode(b64) == "TeleStreamBot");
    std::cout << "[PASS] 9. Base64 encode/decode round-trip\n";

    std::cout << "ALL 9 C++20 + TDLIB TESTS PASSED\n";
    return 0;
}
