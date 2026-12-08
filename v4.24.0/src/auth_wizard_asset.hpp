#pragma once
#include <string_view>

namespace tsb::assets {

inline constexpr std::string_view kAuthWizardJs = R"TSBJS(
(function () {
  if (window.__tsbAuthWizardInit) return;
  window.__tsbAuthWizardInit = true;

  const STYLE = `
    #tsb-auth-btn {
      display: inline-flex; align-items: center; gap: 6px;
      background: #16213e; color: #eaeaea; border: 1px solid rgba(233,69,96,0.45);
      border-radius: 999px; padding: 6px 14px; font-size: 13px; font-weight: 600;
      cursor: pointer; margin-left: auto; margin-right: 10px; transition: all 0.16s ease;
    }
    #tsb-auth-btn:hover { background: #1f2e56; border-color: #e94560; transform: translateY(-1px); }
    #tsb-auth-btn .dot { width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; display: inline-block; }
    #tsb-auth-btn.connected .dot { background: #10b981; }
    #tsb-auth-backdrop {
      position: fixed; inset: 0; background: rgba(10, 12, 24, 0.82); backdrop-filter: blur(6px);
      display: none; align-items: center; justify-content: center; z-index: 99999; padding: 16px;
    }
    #tsb-auth-backdrop.open { display: flex; }
    #tsb-auth-modal {
      width: 100%; max-width: 560px; background: #141b33; color: #eaeaea;
      border: 1px solid rgba(233, 69, 96, 0.35); border-radius: 14px;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65); overflow: hidden;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
    }
    .tsb-auth-hdr {
      display: flex; align-items: center; justify-content: space-between;
      padding: 16px 20px; background: #0e1629; border-bottom: 1px solid rgba(255,255,255,0.08);
    }
    .tsb-auth-hdr h2 { margin: 0; font-size: 17px; font-weight: 700; color: #ffffff; }
    .tsb-auth-hdr h2 span { color: #e94560; }
    .tsb-auth-close {
      background: transparent; border: none; color: #94a3b8; font-size: 20px;
      cursor: pointer; padding: 4px 8px; border-radius: 6px; transition: background 0.15s;
    }
    .tsb-auth-close:hover { background: rgba(255,255,255,0.08); color: #fff; }
    .tsb-auth-tabs {
      display: flex; background: #10172b; border-bottom: 1px solid rgba(255,255,255,0.08);
    }
    .tsb-auth-tab {
      flex: 1; padding: 12px 14px; background: transparent; border: none;
      color: #94a3b8; font-size: 13px; font-weight: 600; cursor: pointer;
      border-bottom: 2px solid transparent; transition: all 0.15s;
    }
    .tsb-auth-tab:hover { color: #eaeaea; background: rgba(255,255,255,0.03); }
    .tsb-auth-tab.active { color: #ffffff; border-bottom-color: #e94560; background: rgba(233,69,96,0.08); }
    .tsb-auth-body { padding: 18px 20px 20px; max-height: 75vh; overflow-y: auto; }
    .tsb-auth-pane { display: none; }
    .tsb-auth-pane.active { display: block; }
    .tsb-auth-desc { margin: 0 0 14px; font-size: 13px; color: #a7b4cc; line-height: 1.45; }
    .tsb-field { margin-bottom: 12px; }
    .tsb-field label { display: block; font-size: 12px; font-weight: 600; color: #cbd5e1; margin-bottom: 5px; }
    .tsb-field input[type="text"], .tsb-field input[type="password"], .tsb-field input[type="number"] {
      width: 100%; box-sizing: border-box; background: #0c1222; color: #f8fafc;
      border: 1px solid #2a3656; border-radius: 8px; padding: 9px 12px; font-size: 13px;
      outline: none; transition: border-color 0.15s, box-shadow 0.15s;
    }
    .tsb-field input:focus { border-color: #e94560; box-shadow: 0 0 0 3px rgba(233,69,96,0.2); }
    .tsb-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .tsb-checks { display: flex; gap: 18px; margin: 10px 0 14px; flex-wrap: wrap; }
    .tsb-checks label { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; color: #cbd5e1; cursor: pointer; }
    .tsb-btn-row { display: flex; gap: 10px; justify-content: flex-end; margin-top: 14px; }
    .tsb-btn {
      padding: 9px 16px; border-radius: 8px; font-size: 13px; font-weight: 600;
      cursor: pointer; border: none; transition: all 0.15s;
    }
    .tsb-btn-primary { background: #e94560; color: #fff; }
    .tsb-btn-primary:hover { background: #ff5673; transform: translateY(-1px); }
    .tsb-btn-primary:disabled { opacity: 0.55; cursor: not-allowed; transform: none; }
    .tsb-btn-secondary { background: #1e2948; color: #e2e8f0; border: 1px solid #2e3d66; }
    .tsb-btn-secondary:hover { background: #29375e; }
    .tsb-msg {
      margin-top: 12px; padding: 10px 12px; border-radius: 8px; font-size: 12.5px;
      line-height: 1.4; display: none;
    }
    .tsb-msg.show { display: block; }
    .tsb-msg.ok { background: rgba(16,185,129,0.14); border: 1px solid rgba(16,185,129,0.45); color: #6ee7b7; }
    .tsb-msg.err { background: rgba(239,68,68,0.14); border: 1px solid rgba(239,68,68,0.45); color: #fca5a5; }
    .tsb-msg.info { background: rgba(59,130,246,0.14); border: 1px solid rgba(59,130,246,0.45); color: #93c5fd; }
    .tsb-status-pill {
      display: inline-block; padding: 3px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
      background: rgba(16,185,129,0.16); color: #6ee7b7; margin-bottom: 10px;
    }
  `;

  const styleEl = document.createElement('style');
  styleEl.textContent = STYLE;
  document.head.appendChild(styleEl);

  const backdrop = document.createElement('div');
  backdrop.id = 'tsb-auth-backdrop';
  backdrop.innerHTML = `
    <div id="tsb-auth-modal" role="dialog" aria-modal="true" aria-labelledby="tsb-auth-title">
      <div class="tsb-auth-hdr">
        <h2 id="tsb-auth-title"><span>TeleStream Bot</span> Account Connect &amp; Login</h2>
        <button type="button" class="tsb-auth-close" id="tsb-auth-close" title="Close (Esc)">&times;</button>
      </div>
      <div class="tsb-auth-tabs">
        <button type="button" class="tsb-auth-tab active" data-auth-tab="bot">1. Bot &amp; Core Login</button>
        <button type="button" class="tsb-auth-tab" data-auth-tab="userbot">2. Telegram User Account (Phone / 2FA)</button>
      </div>
      <div class="tsb-auth-body">
        <div class="tsb-auth-pane active" id="tsb-pane-bot">
          <p class="tsb-auth-desc">
            Enter your Telegram API credentials and Bot Token. Credentials are saved automatically to
            <code>telestreambot.env</code> and the TDLib session is persisted in <code>tdlib_db/main/</code>.
          </p>
          <div class="tsb-grid-2">
            <div class="tsb-field">
              <label for="tsb-api-id">API ID (my.telegram.org) *</label>
              <input id="tsb-api-id" type="number" placeholder="e.g. 12345678" autocomplete="off" />
            </div>
            <div class="tsb-field">
              <label for="tsb-log-channel">LOG_CHANNEL ID (optional)</label>
              <input id="tsb-log-channel" type="text" placeholder="e.g. -1001234567890" autocomplete="off" />
            </div>
          </div>
          <div class="tsb-field">
            <label for="tsb-api-hash">API Hash (my.telegram.org) *</label>
            <input id="tsb-api-hash" type="password" placeholder="32-character hex API hash" autocomplete="off" />
          </div>
          <div class="tsb-field">
            <label for="tsb-bot-token">Bot Token (@BotFather) *</label>
            <input id="tsb-bot-token" type="password" placeholder="123456789:AAH..." autocomplete="off" />
          </div>
          <div class="tsb-field">
            <label for="tsb-allowed-users">Allowed User IDs (comma-separated, optional)</label>
            <input id="tsb-allowed-users" type="text" placeholder="Leave blank to allow all users" autocomplete="off" />
          </div>
          <div class="tsb-checks">
            <label><input type="checkbox" id="tsb-ub-enable" /> Enable Channel Browser / Userbot</label>
            <label><input type="checkbox" id="tsb-ub-mutate" /> Allow Channel Mutations</label>
          </div>
          <div class="tsb-msg" id="tsb-bot-msg"></div>
          <div class="tsb-btn-row">
            <button type="button" class="tsb-btn tsb-btn-secondary" id="tsb-goto-userbot">Connect User Account &rarr;</button>
            <button type="button" class="tsb-btn tsb-btn-primary" id="tsb-save-bot">Save &amp; Connect Bot</button>
          </div>
        </div>

        <div class="tsb-auth-pane" id="tsb-pane-userbot">
          <p class="tsb-auth-desc">
            Sign in with your Telegram phone number to enable Channel Browser on private channels.
            Session data is persisted automatically in <code>tdlib_db/userbot/</code> and <code>telestreambot.env</code>.
          </p>
          <div id="tsb-ub-connected-box" style="display:none;">
            <span class="tsb-status-pill" id="tsb-ub-connected-label">Connected</span>
            <p class="tsb-auth-desc">Your Telegram Userbot session is active and saved on disk.</p>
            <div class="tsb-btn-row">
              <button type="button" class="tsb-btn tsb-btn-secondary" id="tsb-ub-logout">Log Out Userbot</button>
            </div>
          </div>
          <div id="tsb-ub-step-phone">
            <div class="tsb-field">
              <label for="tsb-ub-phone">Phone Number (with country code)</label>
              <input id="tsb-ub-phone" type="text" placeholder="+919876543210" autocomplete="tel" />
            </div>
            <div class="tsb-btn-row">
              <button type="button" class="tsb-btn tsb-btn-primary" id="tsb-ub-send-phone">Send Login Code</button>
            </div>
          </div>
          <div id="tsb-ub-step-code" style="display:none;">
            <div class="tsb-field">
              <label for="tsb-ub-code">Telegram Verification Code (OTP)</label>
              <input id="tsb-ub-code" type="text" placeholder="5-digit code from Telegram" autocomplete="one-time-code" />
            </div>
            <div class="tsb-btn-row">
              <button type="button" class="tsb-btn tsb-btn-primary" id="tsb-ub-send-code">Verify Code</button>
            </div>
          </div>
          <div id="tsb-ub-step-pass" style="display:none;">
            <div class="tsb-field">
              <label for="tsb-ub-pass">2FA Cloud Password <span id="tsb-ub-hint" style="color:#94a3b8;font-weight:400;"></span></label>
              <input id="tsb-ub-pass" type="password" placeholder="Enter your Telegram 2FA password" />
            </div>
            <div class="tsb-btn-row">
              <button type="button" class="tsb-btn tsb-btn-primary" id="tsb-ub-send-pass">Unlock &amp; Save Session</button>
            </div>
          </div>
          <div class="tsb-msg" id="tsb-ub-msg"></div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  function showMsg(id, text, kind) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = 'tsb-msg show ' + (kind || 'info');
  }

  function switchTab(name) {
    backdrop.querySelectorAll('.tsb-auth-tab').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-auth-tab') === name);
    });
    document.getElementById('tsb-pane-bot').classList.toggle('active', name === 'bot');
    document.getElementById('tsb-pane-userbot').classList.toggle('active', name === 'userbot');
  }

  backdrop.querySelectorAll('.tsb-auth-tab').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-auth-tab')));
  });
  document.getElementById('tsb-goto-userbot').addEventListener('click', () => switchTab('userbot'));
  document.getElementById('tsb-auth-close').addEventListener('click', () => backdrop.classList.remove('open'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && backdrop.classList.contains('open')) {
      backdrop.classList.remove('open');
    }
  });

  // Inject Connect Account pill next to top-right connection badge
  function ensureHeaderButton() {
    if (document.getElementById('tsb-auth-btn')) return document.getElementById('tsb-auth-btn');
    const hdr = document.querySelector('header, .header, .top-bar, .navbar');
    const btn = document.createElement('button');
    btn.id = 'tsb-auth-btn';
    btn.type = 'button';
    btn.innerHTML = '<span class="dot"></span><span class="lbl">Account</span>';
    btn.addEventListener('click', () => {
      backdrop.classList.add('open');
      refreshAuthStatus(false);
    });
    if (hdr && hdr.lastElementChild) {
      hdr.insertBefore(btn, hdr.lastElementChild);
    } else if (hdr) {
      hdr.appendChild(btn);
    }
    return btn;
  }

  function renderUserbotStep(st) {
    const state = st.userbot_auth_state || 'idle';
    document.getElementById('tsb-ub-connected-box').style.display = (state === 'ready') ? 'block' : 'none';
    document.getElementById('tsb-ub-step-phone').style.display = (state === 'idle' || state === 'connecting' || state === 'wait_phone' || state === 'error') ? 'block' : 'none';
    document.getElementById('tsb-ub-step-code').style.display = (state === 'wait_code') ? 'block' : 'none';
    document.getElementById('tsb-ub-step-pass').style.display = (state === 'wait_password') ? 'block' : 'none';
    if (state === 'ready') {
      document.getElementById('tsb-ub-connected-label').textContent =
        'Connected' + (st.userbot_username ? ' (@' + st.userbot_username + ')' : '');
    }
    if (st.userbot_password_hint) {
      document.getElementById('tsb-ub-hint').textContent = '(Hint: ' + st.userbot_password_hint + ')';
    }
  }

  async function refreshAuthStatus(autoOpenIfNeeded) {
    try {
      const r = await fetch('/api/auth/status');
      if (!r.ok) return;
      const st = await r.json();
      const btn = ensureHeaderButton();
      if (btn) {
        btn.classList.toggle('connected', Boolean(st.bot_connected || st.bot_configured));
        const lbl = btn.querySelector('.lbl');
        if (lbl) {
          lbl.textContent = st.bot_connected
            ? ('@' + (st.bot_username || 'Bot'))
            : (st.bot_configured ? 'Account Saved' : 'Connect Account');
        }
      }
      if (st.prefill) {
        const apiIdEl = document.getElementById('tsb-api-id');
        if (!apiIdEl.value && st.prefill.api_id) apiIdEl.value = st.prefill.api_id;
        const lcEl = document.getElementById('tsb-log-channel');
        if (!lcEl.value && st.prefill.log_channel) lcEl.value = st.prefill.log_channel;
        const auEl = document.getElementById('tsb-allowed-users');
        if (!auEl.value && st.prefill.allowed_users) auEl.value = st.prefill.allowed_users;
        document.getElementById('tsb-ub-enable').checked = Boolean(st.prefill.userbot_enabled);
        document.getElementById('tsb-ub-mutate').checked = Boolean(st.prefill.userbot_mutate);
      }
      renderUserbotStep(st);
      if (autoOpenIfNeeded && st.needs_setup) {
        backdrop.classList.add('open');
        setTimeout(() => document.getElementById('tsb-api-id')?.focus(), 80);
      }
    } catch (_) {}
  }

  document.getElementById('tsb-save-bot').addEventListener('click', async () => {
    const btn = document.getElementById('tsb-save-bot');
    btn.disabled = true;
    showMsg('tsb-bot-msg', 'Saving telestreambot.env and connecting to Telegram...', 'info');
    try {
      const payload = {
        api_id: parseInt(document.getElementById('tsb-api-id').value || '0', 10),
        api_hash: document.getElementById('tsb-api-hash').value.trim(),
        bot_token: document.getElementById('tsb-bot-token').value.trim(),
        log_channel: document.getElementById('tsb-log-channel').value.trim(),
        allowed_users: document.getElementById('tsb-allowed-users').value.trim(),
        userbot_enabled: document.getElementById('tsb-ub-enable').checked,
        userbot_mutate: document.getElementById('tsb-ub-mutate').checked
      };
      const r = await fetch('/api/auth/setup-bot', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await r.json();
      if (!r.ok) {
        showMsg('tsb-bot-msg', data.error || 'Failed to save credentials', 'err');
      } else {
        showMsg('tsb-bot-msg', data.message || 'Credentials saved to telestreambot.env!', 'ok');
        await refreshAuthStatus(false);
      }
    } catch (e) {
      showMsg('tsb-bot-msg', 'Network error: ' + e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('tsb-ub-send-phone').addEventListener('click', async () => {
    showMsg('tsb-ub-msg', 'Requesting Telegram login code...', 'info');
    try {
      const r = await fetch('/api/auth/userbot/phone', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: document.getElementById('tsb-ub-phone').value.trim() })
      });
      const data = await r.json();
      if (!r.ok) showMsg('tsb-ub-msg', data.error || 'Failed to send code', 'err');
      else {
        showMsg('tsb-ub-msg', 'Code requested. Check your Telegram app or SMS.', 'ok');
        if (data.status) renderUserbotStep(data.status);
      }
    } catch (e) { showMsg('tsb-ub-msg', e.message, 'err'); }
  });

  document.getElementById('tsb-ub-send-code').addEventListener('click', async () => {
    showMsg('tsb-ub-msg', 'Verifying OTP code...', 'info');
    try {
      const r = await fetch('/api/auth/userbot/code', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: document.getElementById('tsb-ub-code').value.trim() })
      });
      const data = await r.json();
      if (!r.ok) showMsg('tsb-ub-msg', data.error || 'Invalid code', 'err');
      else {
        showMsg('tsb-ub-msg', 'Code verified!', 'ok');
        if (data.status) renderUserbotStep(data.status);
      }
    } catch (e) { showMsg('tsb-ub-msg', e.message, 'err'); }
  });

  document.getElementById('tsb-ub-send-pass').addEventListener('click', async () => {
    showMsg('tsb-ub-msg', 'Verifying 2FA password and saving session...', 'info');
    try {
      const r = await fetch('/api/auth/userbot/password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: document.getElementById('tsb-ub-pass').value })
      });
      const data = await r.json();
      if (!r.ok) showMsg('tsb-ub-msg', data.error || 'Invalid 2FA password', 'err');
      else {
        showMsg('tsb-ub-msg', 'Logged in! Session saved in tdlib_db/userbot/ and telestreambot.env updated.', 'ok');
        if (data.status) renderUserbotStep(data.status);
      }
    } catch (e) { showMsg('tsb-ub-msg', e.message, 'err'); }
  });

  document.getElementById('tsb-ub-logout').addEventListener('click', async () => {
    await fetch('/api/auth/userbot/logout', { method: 'POST' });
    showMsg('tsb-ub-msg', 'Userbot logged out.', 'info');
    await refreshAuthStatus(false);
  });

  // Trigger immediately on launch
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => refreshAuthStatus(true));
  } else {
    refreshAuthStatus(true);
  }
})();
)TSBJS";

} // namespace tsb::assets
