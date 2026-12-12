# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :---: |
| `v4.44.x` (Latest) | ✅ |
| `< v4.44.0` | ❌ |

## Credential & Session Hygiene

TeleStream Bot is designed so that personal credentials and Telegram sessions **never leave your local machine**:

- `telestreambot.env`, `telestreambot.settings.json`, `tdlib_db/`, `logs/`, and `github_token.json` are strictly excluded by `.gitignore`.
- `tsb_github_sync.py` stores GitHub fine-grained Personal Access Tokens with POSIX `0600` permissions and redacts tokens from all console output and git remote URLs.
- All GitHub Actions CI tests execute strictly against an isolated local Mock-DC (`libmock_tdjson.so`) with zero real Telegram credentials or external network traffic, followed by immediate process-tree termination.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public issue. Instead, report it privately via GitHub Security Advisories on this repository so it can be verified and patched promptly.
