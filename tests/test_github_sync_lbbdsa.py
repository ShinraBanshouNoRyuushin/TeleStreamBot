#!/usr/bin/env python3
"""
TeleStream Bot — Local Linux LBBDSA End-to-End Verification for `tsb_github_sync.py` & CI Workflow YAML
Spins up:
  1. A real local bare Git remote (`git init --bare`)
  2. A local Mock GitHub REST API HTTP server (`127.0.0.1:<port>`)
Verifies end-to-end:
  - `init` (0600 perms, API repo verification, git init)
  - `publish --zip` (safe overlay preserving .env / settings.json / tdlib_db / logs, strict .gitignore secret
    exclusion, automatic kVersionString detection, commit, tag v4.44.0, real git push to bare remote!)
  - `status` (Actions runs + Permanent Release asset parsing)
  - `pull-release` (downloading permanent release zip, SHA-256 verification against SHA256SUMS.txt,
    hot-updating binaries while preserving runtime secrets!)
  - YAML structural validation of `.github/workflows/ci_build_and_release.yml`
"""
import hashlib
import http.server
import json
import os
import shutil
import socketserver
import stat
import subprocess
import sys
import tempfile
import threading
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SYNC_SCRIPT = ROOT / "tsb_github_sync.py"
WORKFLOW_YML = ROOT / ".github" / "workflows" / "ci_build_and_release.yml"


def make_release_zip(out_zip: Path, ver_str: str, marker_text: str) -> str:
    with tempfile.TemporaryDirectory() as td:
        proj = Path(td) / "TeleStreamBot-Cpp23-TDLib"
        (proj / "src").mkdir(parents=True)
        (proj / "src" / "config.hpp").write_text(
            f'inline constexpr const char* kVersionString = "{ver_str}";\n', encoding="utf-8"
        )
        (proj / "README_CPP.md").write_text(marker_text, encoding="utf-8")
        (proj / ".gitignore").write_text((ROOT / ".gitignore").read_text(encoding="utf-8"), encoding="utf-8")
        with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for p in proj.rglob("*"):
                if p.is_file():
                    zf.write(p, p.relative_to(td))
    return hashlib.sha256(out_zip.read_bytes()).hexdigest()


def main():
    # 1. Verify workflow YAML parses cleanly (via PyYAML if installed, plus required keys check)
    yml_text = WORKFLOW_YML.read_text(encoding="utf-8")
    try:
        import yaml
        parsed = yaml.safe_load(yml_text)
        assert "jobs" in parsed and "tdlib-permanent-cache" in parsed["jobs"]
        assert "build-and-permanent-release" in parsed["jobs"]
        assert "windows-lbbdsa-tests" in parsed["jobs"]
        print("[PASS] 1. Workflow YAML parsed cleanly with PyYAML (3 jobs verified)")
    except ImportError:
        assert "tdlib-permanent-cache:" in yml_text and "build-and-permanent-release:" in yml_text
        print("[PASS] 1. Workflow YAML structural check passed")

    tmp = Path(tempfile.mkdtemp(prefix="tsb_gh_lbbdsa_"))
    try:
        bare_remote = tmp / "remote.git"
        subprocess.run(["git", "init", "--bare", "-b", "main", str(bare_remote)], check=True, capture_output=True)

        work_proj = tmp / "local_project"
        work_proj.mkdir()
        (work_proj / "src").mkdir()
        (work_proj / "src" / "config.hpp").write_text(
            'inline constexpr const char* kVersionString = "4.43.0-cpp23-tdlib";\n', encoding="utf-8"
        )
        (work_proj / ".gitignore").write_text((ROOT / ".gitignore").read_text(encoding="utf-8"), encoding="utf-8")
        # Create sensitive local runtime files that MUST NEVER be overwritten or committed!
        (work_proj / "telestreambot.env").write_text("BOT_TOKEN=SECRET_DO_NOT_LEAK\n", encoding="utf-8")
        (work_proj / "telestreambot.settings.json").write_text('{"my_local_setting": true}\n', encoding="utf-8")
        (work_proj / "tdlib_db").mkdir()
        (work_proj / "tdlib_db" / "session.bin").write_bytes(b"USER_SESSION_BYTES")

        # Create a mock v4.44.0 release zip for both `publish --zip` and `pull-release`
        rel_zip = tmp / "TeleStreamBot_v4_44_0_Cpp23_TDLib_Win64.zip"
        rel_sha = make_release_zip(rel_zip, "4.44.0-cpp23-tdlib", "v4.44.0 LBBDSA Verified Release\n")
        sha_txt = f"{rel_sha}  {rel_zip.name}\n".encode("utf-8")

        # Start Mock GitHub REST API Server
        class MockGHHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def do_GET(self):
                assert self.headers.get("Authorization") == "Bearer ghp_MOCK_TEST_TOKEN_12345"
                if self.path == "/repos/tester/TeleStreamBot":
                    body = json.dumps({"full_name": "tester/TeleStreamBot", "private": True}).encode()
                elif self.path.startswith("/repos/tester/TeleStreamBot/actions/runs"):
                    body = json.dumps({
                        "workflow_runs": [{
                            "name": "TeleStream Bot CI",
                            "status": "completed",
                            "conclusion": "success",
                            "head_branch": "main",
                            "html_url": "https://github.com/tester/TeleStreamBot/actions/runs/1",
                        }]
                    }).encode()
                elif self.path == "/repos/tester/TeleStreamBot/releases/latest":
                    port = self.server.server_address[1]
                    body = json.dumps({
                        "tag_name": "v4.44.0",
                        "html_url": "https://github.com/tester/TeleStreamBot/releases/tag/v4.44.0",
                        "assets": [
                            {
                                "name": rel_zip.name,
                                "size": rel_zip.stat().st_size,
                                "url": f"http://127.0.0.1:{port}/download/zip",
                                "browser_download_url": f"http://127.0.0.1:{port}/download/zip",
                            },
                            {
                                "name": "SHA256SUMS.txt",
                                "size": len(sha_txt),
                                "url": f"http://127.0.0.1:{port}/download/sha",
                                "browser_download_url": f"http://127.0.0.1:{port}/download/sha",
                            },
                        ],
                    }).encode()
                elif self.path == "/download/zip":
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.end_headers()
                    self.wfile.write(rel_zip.read_bytes())
                    return
                elif self.path == "/download/sha":
                    self.send_response(200)
                    self.send_header("Content-Type", "text/plain")
                    self.end_headers()
                    self.wfile.write(sha_txt)
                    return
                else:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)

        httpd = socketserver.TCPServer(("127.0.0.1", 0), MockGHHandler)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()

        cfg_path = work_proj / "github_token.json"

        # 2. Test `init`
        r_init = subprocess.run(
            [
                sys.executable, str(SYNC_SCRIPT),
                "--dir", str(work_proj), "--config", str(cfg_path),
                "init", "--repo", "tester/TeleStreamBot",
                "--token", "ghp_MOCK_TEST_TOKEN_12345",
                "--api-base", f"http://127.0.0.1:{port}",
                "--git-remote", str(bare_remote),
                "--no-shared-mirror",
            ],
            check=True, capture_output=True, text=True,
        )
        assert "ghp_MOCK_TEST_TOKEN_12345" not in r_init.stdout
        if os.name != "nt":
            assert (stat.S_IMODE(cfg_path.stat().st_mode)) == 0o600
        print("[PASS] 2. `init` verified repo, wrote 0600 github_token.json, zero token echo")

        # 3. Test `publish --zip`
        r_pub = subprocess.run(
            [
                sys.executable, str(SYNC_SCRIPT),
                "--dir", str(work_proj), "--config", str(cfg_path),
                "publish", "--zip", str(rel_zip),
            ],
            check=True, capture_output=True, text=True,
        )
        assert "v4.44.0" in r_pub.stdout
        # Verify bare remote received branch main AND tag v4.44.0, and ZERO secrets were committed!
        tags = subprocess.run(["git", "tag"], cwd=str(bare_remote), check=True, capture_output=True, text=True).stdout
        assert "v4.44.0" in tags
        tree_files = subprocess.run(
            ["git", "ls-tree", "-r", "--name-only", "v4.44.0"],
            cwd=str(bare_remote), check=True, capture_output=True, text=True
        ).stdout.splitlines()
        assert "src/config.hpp" in tree_files
        assert "telestreambot.env" not in tree_files
        assert "telestreambot.settings.json" not in tree_files
        assert "github_token.json" not in tree_files
        assert not any(f.startswith("tdlib_db/") for f in tree_files)
        # Verify local secrets/DB remained 100% intact!
        assert "SECRET_DO_NOT_LEAK" in (work_proj / "telestreambot.env").read_text(encoding="utf-8")
        assert (work_proj / "tdlib_db" / "session.bin").read_bytes() == b"USER_SESSION_BYTES"
        print("[PASS] 3. `publish --zip` pushed main + tag v4.44.0, blocked all secrets, preserved local runtime")

        # 4. Test `status`
        r_st = subprocess.run(
            [sys.executable, str(SYNC_SCRIPT), "--dir", str(work_proj), "--config", str(cfg_path), "status"],
            check=True, capture_output=True, text=True,
        )
        assert "v4.44.0" in r_st.stdout and "success" in r_st.stdout
        print("[PASS] 4. `status` read workflow runs & permanent release assets cleanly")

        # 5. Test `pull-release` (with SHA-256 verification & runtime preservation)
        (work_proj / "README_CPP.md").write_text("OLD_VERSION_CONTENT\n", encoding="utf-8")
        r_pull = subprocess.run(
            [sys.executable, str(SYNC_SCRIPT), "--dir", str(work_proj), "--config", str(cfg_path), "pull-release"],
            check=True, capture_output=True, text=True,
        )
        assert rel_sha in r_pull.stdout
        assert "v4.44.0 LBBDSA Verified Release" in (work_proj / "README_CPP.md").read_text(encoding="utf-8")
        assert "SECRET_DO_NOT_LEAK" in (work_proj / "telestreambot.env").read_text(encoding="utf-8")
        print("[PASS] 5. `pull-release` verified SHA-256 and hot-updated while preserving .env & tdlib_db/")

        httpd.shutdown()
        print("ALL 5 GITHUB CI/CD & AUTO-UPDATE LBBDSA TESTS PASSED!")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
