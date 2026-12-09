#pragma once
#include <string_view>

namespace tsb::assets {

inline constexpr std::string_view kTgFeedAndQueueJs = R"TSBTG(
(function () {
  if (window.__tsbTgEngineInit) return;
  window.__tsbTgEngineInit = true;

  // =========================================================================
  // 1. Ironclad Browser Right-Click Suppression (keeps custom contextmenu API)
  // =========================================================================
  window.TSBContextMenu = window.TSBContextMenu || {
    handlers: [],
    register(selector, fn) { this.handlers.push({ selector, fn }); }
  };
  document.addEventListener('contextmenu', function (e) {
    for (const h of window.TSBContextMenu.handlers) {
      const target = e.target && e.target.closest ? e.target.closest(h.selector) : null;
      if (target) {
        e.preventDefault();
        h.fn(e, target);
        return;
      }
    }
    if (!e.defaultPrevented) e.preventDefault();
  }, false);

  // =========================================================================
  // 2. Styles: Uniform 16:9 Thumbs + Telegram Feed + Explorer Multi-Select + Upload HUD
  // =========================================================================
  const CSS = `
    #channel-items {
      position: relative !important;
      user-select: none !important;
      -webkit-user-select: none !important;
    }
    #channel-items img,
    .channel-item-thumb,
    .channel-thumb,
    .tg-thumb-img {
      width: 112px !important;
      height: 63px !important;
      min-width: 112px !important;
      max-width: 112px !important;
      object-fit: cover !important;
      object-position: center !important;
      border-radius: 8px !important;
      background: #070c18 !important;
      display: block !important;
    }

    /* Windows Explorer Rubberband Marquee Selection Box */
    .tg-marquee-box {
      position: absolute; pointer-events: none; z-index: 40;
      background: rgba(100, 181, 246, 0.18);
      border: 1.5px solid #64b5f6;
      border-radius: 4px;
    }

    /* Native Telegram Desktop-inspired HistoryView Message List */
    .tg-date-sep {
      display: flex; justify-content: center; margin: 10px 0 8px; position: sticky; top: 4px; z-index: 4;
      pointer-events: none;
    }
    .tg-date-sep span {
      background: rgba(15, 25, 48, 0.9); color: #9bb4d8; border: 1px solid rgba(100, 181, 246, 0.22);
      font-size: 11.5px; font-weight: 600; padding: 3px 12px; border-radius: 999px;
      backdrop-filter: blur(6px);
    }
    .tg-msg-row {
      display: flex; align-items: stretch; gap: 12px; padding: 10px 14px; margin-bottom: 8px;
      background: #102546; border: 1px solid rgba(99, 145, 214, 0.2); border-radius: 12px;
      cursor: pointer; position: relative; transition: background 0.12s ease, border-color 0.12s ease;
    }
    .tg-msg-row:hover { background: #142f59; border-color: rgba(233, 69, 96, 0.45); }
    .tg-msg-row.selected { background: #19386b; border-color: #e94560; box-shadow: 0 0 0 1px rgba(233,69,96,0.4); }
    .tg-msg-row.focused { outline: 2px solid #64b5f6; outline-offset: -1px; }

    .tg-order-badge {
      position: absolute; top: 6px; left: 6px; z-index: 6;
      min-width: 20px; height: 20px; padding: 0 5px; border-radius: 999px;
      background: #e94560; color: #fff; font-size: 10.5px; font-weight: 800;
      display: none; align-items: center; justify-content: center;
      box-shadow: 0 2px 6px rgba(0,0,0,0.55);
    }
    .tg-msg-row.selected.multi .tg-order-badge { display: inline-flex; }

    .tg-thumb-wrap {
      position: relative; width: 112px; height: 63px; min-width: 112px; border-radius: 8px;
      overflow: hidden; background: #070c18; flex-shrink: 0; align-self: center;
      border: 1px solid rgba(255,255,255,0.08);
    }
    .tg-thumb-fallback {
      width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
      font-size: 22px; color: #6483b2; background: linear-gradient(135deg, #0b152a, #132544);
    }
    .tg-play-ov {
      position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      background: rgba(0,0,0,0.32); opacity: 0; transition: opacity 0.15s;
    }
    .tg-msg-row:hover .tg-play-ov { opacity: 1; }
    .tg-play-circle {
      width: 30px; height: 30px; border-radius: 50%; background: rgba(233, 69, 96, 0.92);
      color: #fff; display: flex; align-items: center; justify-content: center; font-size: 13px;
      padding-left: 2px; box-shadow: 0 2px 8px rgba(0,0,0,0.45);
    }
    .tg-dur-badge {
      position: absolute; right: 4px; bottom: 4px; background: rgba(0,0,0,0.78); color: #f8fafc;
      font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 4px; letter-spacing: 0.2px;
    }

    .tg-msg-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .tg-msg-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .tg-sender { font-size: 12px; font-weight: 700; color: #64b5f6; }
    .tg-mid { font-size: 11px; color: #6f89b0; font-family: ui-monospace, Consolas, monospace; }
    .tg-media-pills { display: inline-flex; gap: 5px; flex-wrap: wrap; }
    .tg-pill {
      font-size: 10.5px; font-weight: 600; padding: 1px 6px; border-radius: 4px;
      background: rgba(100, 181, 246, 0.14); color: #9bd0ff;
    }
    .tg-reply-quote {
      border-left: 3px solid #64b5f6; padding: 2px 8px; margin: 2px 0;
      background: rgba(100, 181, 246, 0.08); border-radius: 0 6px 6px 0;
      font-size: 11.5px; color: #9db8df;
    }
    .tg-caption {
      font-size: 13.5px; color: #eef4ff; line-height: 1.4; word-break: break-word; white-space: pre-wrap;
    }
    .tg-hashtag, .tg-mention, .tg-link {
      color: #64b5f6; text-decoration: none; cursor: pointer; font-weight: 500;
    }
    .tg-hashtag:hover, .tg-mention:hover, .tg-link:hover { text-decoration: underline; color: #90caf9; }
    .tg-code {
      background: rgba(0,0,0,0.35); padding: 1px 5px; border-radius: 4px;
      font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: #ffd180;
    }

    .tg-msg-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 2px;
    }
    .tg-actions { display: inline-flex; gap: 6px; opacity: 0; transition: opacity 0.14s; }
    .tg-msg-row:hover .tg-actions, .tg-msg-row.selected .tg-actions { opacity: 1; }
    .tg-act-btn {
      background: #173361; color: #dce9ff; border: 1px solid rgba(100,181,246,0.28);
      border-radius: 6px; padding: 2px 8px; font-size: 11px; font-weight: 600; cursor: pointer;
      transition: background 0.12s, border-color 0.12s;
    }
    .tg-act-btn:hover { background: #e94560; border-color: #e94560; color: #fff; }
    .tg-meta-right {
      display: inline-flex; align-items: center; gap: 8px; font-size: 11px; color: #87a1c7;
      margin-left: auto; white-space: nowrap;
    }

    /* Upload Queue HUD (Red-Boxed Toolbar Slot) — Compact Single-Row Fit */
    #tsb-upload-hud {
      margin-left: auto;
      min-width: 185px; max-width: 270px; flex: 0 1 250px;
      background: #0e1d3b; border: 1px solid rgba(233, 69, 96, 0.5);
      border-radius: 9px; padding: 4px 10px; cursor: pointer;
      display: flex; flex-direction: column; gap: 2px;
      transition: background 0.15s, border-color 0.15s, transform 0.12s;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
    }
    .tsb-toolbar-inline {
      display: flex !important; align-items: center !important; flex-wrap: nowrap !important;
      gap: 6px !important; width: 100% !important;
    }
    .tsb-toolbar-inline button { white-space: nowrap !important; flex-shrink: 0 !important; }
    .tsb-toolbar-inline > div { flex-shrink: 0 !important; }
    .tsb-btn-live-on { background: #e94560 !important; color: #fff !important; opacity: 1 !important; border-color: #e94560 !important; }
    .tsb-btn-pl-on   { background: #1d4ed8 !important; color: #fff !important; opacity: 1 !important; border-color: #3b82f6 !important; }
    .tsb-btn-play-on { background: #10b981 !important; color: #fff !important; opacity: 1 !important; border-color: #10b981 !important; }
    .tsb-up-bar-fill.completed { background: linear-gradient(90deg, #10b981, #34d399) !important; }
    .tsb-up-bar-fill.failed, .tsb-up-bar-fill.cancelled { background: linear-gradient(90deg, #ef4444, #f87171) !important; }
    #tsb-upload-hud:hover { background: #152952; border-color: #e94560; transform: translateY(-1px); }
    .tsb-up-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .tsb-up-title {
      font-size: 11.5px; font-weight: 700; color: #f1f5f9;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 150px;
    }
    .tsb-up-stats { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
    .tsb-up-count {
      font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 999px;
      background: rgba(233, 69, 96, 0.22); color: #ff7a92; white-space: nowrap;
    }
    .tsb-up-count.idle { background: rgba(100, 181, 246, 0.14); color: #93c5fd; }
    .tsb-up-stat-ok {
      font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 999px;
      background: rgba(16, 185, 129, 0.2); color: #6ee7b7; white-space: nowrap;
    }
    .tsb-up-stat-fail {
      font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 999px;
      background: rgba(239, 68, 68, 0.22); color: #fca5a5; white-space: nowrap;
    }
    .tsb-up-cap {
      font-size: 10.5px; color: #9ab3d6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .tsb-up-bar-wrap {
      width: 100%; height: 4px; border-radius: 999px; background: rgba(255,255,255,0.1); overflow: hidden;
    }
    .tsb-up-bar-fill {
      height: 100%; width: 0%; background: linear-gradient(90deg, #e94560, #ff758f);
      border-radius: 999px; transition: width 0.2s ease;
    }

    /* Closable Detailed Upload Queue Popup Widget with Thumbnail Tick / Cross Overlays */
    #tsb-upload-popup-bg {
      position: fixed; inset: 0; background: rgba(8, 12, 24, 0.68); backdrop-filter: blur(4px);
      display: none; align-items: center; justify-content: center; z-index: 99990; padding: 16px;
    }
    #tsb-upload-popup-bg.open { display: flex; }
    #tsb-upload-popup {
      width: 100%; max-width: 650px; max-height: 80vh; background: #121c36; color: #eef4ff;
      border: 1px solid rgba(233, 69, 96, 0.45); border-radius: 14px;
      box-shadow: 0 24px 64px rgba(0,0,0,0.65); display: flex; flex-direction: column; overflow: hidden;
    }
    .tsb-uq-hdr {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 14px 18px; background: #0d152a; border-bottom: 1px solid rgba(255,255,255,0.08);
      flex-wrap: wrap;
    }
    .tsb-uq-hdr h3 { margin: 0; font-size: 15px; font-weight: 700; display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .tsb-uq-hdr-actions { display: flex; align-items: center; gap: 8px; }
    .tsb-uq-clear {
      background: #1c2c52; color: #cbd5e1; border: 1px solid #2e4273; border-radius: 6px;
      padding: 4px 10px; font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .tsb-uq-clear:hover { background: #263b6d; color: #fff; }
    .tsb-uq-close {
      background: transparent; border: none; color: #94a3b8; font-size: 20px; cursor: pointer;
      padding: 2px 8px; border-radius: 6px;
    }
    .tsb-uq-close:hover { background: rgba(255,255,255,0.08); color: #fff; }
    .tsb-uq-list { padding: 14px 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
    .tsb-uq-empty { text-align: center; color: #8ea6cb; padding: 28px 12px; font-size: 13px; }

    .tsb-uq-item {
      background: #0e172f; border: 1px solid rgba(100, 181, 246, 0.22); border-radius: 10px;
      padding: 10px 12px; display: flex; align-items: center; gap: 12px;
    }
    .tsb-uq-thumb {
      position: relative; width: 72px; height: 42px; min-width: 72px; border-radius: 7px;
      overflow: hidden; background: #081022; border: 1px solid rgba(255,255,255,0.1);
      display: flex; align-items: center; justify-content: center; font-size: 18px; color: #7191bf;
      flex-shrink: 0;
    }
    .tsb-uq-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .tsb-uq-thumb-ov {
      position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      font-size: 20px; font-weight: 900; color: #fff;
    }
    .tsb-uq-thumb-ov.ok   { background: rgba(16, 185, 129, 0.72); }
    .tsb-uq-thumb-ov.fail { background: rgba(239, 68, 68, 0.76); }
    .tsb-uq-thumb-ov span {
      width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
      background: rgba(0,0,0,0.35); border: 2px solid #fff; font-size: 14px; line-height: 1;
    }

    .tsb-uq-content { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
    .tsb-uq-item-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .tsb-uq-seq {
      font-size: 11px; font-weight: 700; color: #64b5f6; margin-right: 5px;
      font-family: ui-monospace, Consolas, monospace;
    }
    .tsb-uq-caption { font-size: 13px; font-weight: 600; color: #f8fafc; word-break: break-word; }
    .tsb-uq-fname { font-size: 11.5px; color: #93aed4; word-break: break-all; }
    .tsb-uq-cancel {
      background: rgba(239, 68, 68, 0.16); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.4);
      border-radius: 6px; width: 26px; height: 26px; font-size: 13px; font-weight: 700;
      cursor: pointer; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
    }
    .tsb-uq-cancel:hover { background: #ef4444; color: #fff; }
    .tsb-uq-meta { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; color: #93aed4; }
    .tsb-uq-badge {
      font-size: 10px; font-weight: 700; padding: 1px 7px; border-radius: 999px; text-transform: uppercase;
    }
    .tsb-uq-badge.uploading { background: rgba(233,69,96,0.2); color: #ff7a92; }
    .tsb-uq-badge.queued    { background: rgba(245,158,11,0.2); color: #fcd34d; }
    .tsb-uq-badge.completed { background: rgba(16,185,129,0.2); color: #6ee7b7; }
    .tsb-uq-badge.cancelled, .tsb-uq-badge.failed { background: rgba(239,68,68,0.22); color: #fca5a5; }
  `;
  const stEl = document.createElement('style');
  stEl.textContent = CSS;
  document.head.appendChild(stEl);

  // =========================================================================
  // 3. Formatters
  // =========================================================================
  function escHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtBytes(n) {
    n = Number(n || 0);
    if (n <= 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(1)) + ' ' + u[i];
  }
  function fmtDuration(sec) {
    sec = Math.floor(Number(sec || 0));
    if (sec <= 0) return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = v => String(v).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  function fmtViews(v) {
    v = Number(v || 0);
    if (v <= 0) return '';
    if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
    if (v >= 1000) return (v / 1000).toFixed(1) + 'K';
    return String(v);
  }
  function fmtDateLabel(unix) {
    if (!unix) return '';
    const d = new Date(unix * 1000);
    const now = new Date();
    const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    const yest = new Date(now); yest.setDate(now.getDate() - 1);
    if (sameDay(d, now)) return 'Today';
    if (sameDay(d, yest)) return 'Yesterday';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  }
  function fmtTime(unix) {
    if (!unix) return '';
    return new Date(unix * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function fmtFullDate(unix) {
    if (!unix) return '--';
    return new Date(unix * 1000).toLocaleString();
  }
  function formatTelegramText(text) {
    let html = escHtml(text || '');
    html = html.replace(/`([^`]+)`/g, '<code class="tg-code">$1</code>');
    html = html.replace(/(https?:\/\/[^\s<]+)/g, '<a class="tg-link" href="$1" target="_blank" rel="noopener">$1</a>');
    html = html.replace(/(^|[\s(])(#[A-Za-z0-9_]+)/g, '$1<span class="tg-hashtag" data-tag="$2">$2</span>');
    html = html.replace(/(^|[\s(])(@[A-Za-z0-9_]{3,})/g, '$1<span class="tg-mention" data-mention="$2">$2</span>');
    return html;
  }

  // =========================================================================
  // 4. Windows Explorer Multi-Selection + Telegram Feed + Inspector/Toolbar Sync
  // =========================================================================
  const tgItemCache = new Map();
  let tgLastItems = [];

  // Strictly ordered selection state (File 1 -> File 10, NEVER display-reversed!)
  const selState = {
    orderedIds: [],   // Exact selection order
    anchorId: 0,      // Windows Explorer Shift-click anchor
    focusId: 0        // Currently focused item
  };
  window.TSBSelection = selState;

  const _origFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const resp = await _origFetch(input, init);
    try {
      const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      if (url.includes('/api/channel-browser/items') && resp.ok) {
        const clone = resp.clone();
        clone.json().then(arr => {
          if (Array.isArray(arr)) {
            if (!url.includes('offset_id=')) {
              tgLastItems = arr.slice();
              selState.orderedIds = [];
              selState.anchorId = 0;
              selState.focusId = 0;
            } else {
              const seen = new Set(tgLastItems.map(x => x.message_id));
              for (const x of arr) if (!seen.has(x.message_id)) tgLastItems.push(x);
            }
            for (const x of arr) tgItemCache.set(Number(x.message_id), x);
            setTimeout(upgradeFeedToTelegramView, 30);
          }
        }).catch(() => {});
      }
    } catch (_) {}
    return resp;
  };

  function getActiveChannelTitle() {
    const sel = document.getElementById('channel-select');
    if (sel && sel.selectedIndex >= 0 && sel.options[sel.selectedIndex]) {
      return sel.options[sel.selectedIndex].textContent.trim();
    }
    return 'Channel';
  }

  function getVisibleMessageIds() {
    const feed = document.getElementById('channel-items');
    if (!feed) return [];
    return Array.from(feed.querySelectorAll('.tg-msg-row')).map(r => Number(r.dataset.messageId));
  }

  // Replicates Windows Explorer Shift/Ctrl/Plain click selection with strict anchor -> target order
  function applyExplorerClick(clickedId, { shiftKey, ctrlKey }) {
    const vis = getVisibleMessageIds();
    if (!vis.length) return;

    if (shiftKey && selState.anchorId && vis.includes(selState.anchorId)) {
      const idxA = vis.indexOf(selState.anchorId);
      const idxB = vis.indexOf(clickedId);
      if (idxA >= 0 && idxB >= 0) {
        const step = idxA <= idxB ? 1 : -1;
        const range = [];
        for (let i = idxA; ; i += step) {
          range.push(vis[i]);
          if (i === idxB) break;
        }
        if (ctrlKey) {
          const existing = new Set(selState.orderedIds);
          for (const id of range) {
            if (!existing.has(id)) {
              selState.orderedIds.push(id);
              existing.add(id);
            }
          }
        } else {
          // Exact anchor -> target order (e.g. File 1 -> File 10, NEVER display order!)
          selState.orderedIds = range;
        }
        selState.focusId = clickedId;
      }
    } else if (ctrlKey) {
      const idx = selState.orderedIds.indexOf(clickedId);
      if (idx >= 0) selState.orderedIds.splice(idx, 1);
      else selState.orderedIds.push(clickedId);
      selState.anchorId = clickedId;
      selState.focusId = clickedId;
    } else {
      selState.orderedIds = [clickedId];
      selState.anchorId = clickedId;
      selState.focusId = clickedId;
    }
    syncSelectionUI();
  }

  function syncSelectionUI() {
    const feed = document.getElementById('channel-items');
    if (!feed) return;
    const isMulti = selState.orderedIds.length > 1;
    const orderMap = new Map();
    selState.orderedIds.forEach((id, i) => orderMap.set(id, i + 1));

    feed.querySelectorAll('.tg-msg-row').forEach(row => {
      const id = Number(row.dataset.messageId);
      const ord = orderMap.get(id) || 0;
      row.classList.toggle('selected', ord > 0);
      row.classList.toggle('multi', ord > 0 && isMulti);
      row.classList.toggle('focused', id === selState.focusId);
      const badge = row.querySelector('.tg-order-badge');
      if (badge) badge.textContent = ord > 0 ? String(ord) : '';
    });

    updateInspectorPanel();
    updateToolbarButtons();
  }

  function updateInspectorPanel() {
    const insp = document.getElementById('channel-inspector');
    if (!insp) return;
    const activeId = selState.focusId || (selState.orderedIds.length ? selState.orderedIds[selState.orderedIds.length - 1] : 0);
    const it = tgItemCache.get(activeId);
    if (!it) {
      insp.innerHTML = '<div style="color:#8ea6cb;padding:12px;">Select a message to view its properties.</div>';
      return;
    }
    const selCount = selState.orderedIds.length;
    const caption = (it.text && it.text.trim()) ? it.text : (it.file_name || `Message #${it.message_id}`);
    insp.innerHTML = `
      <div style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
        <div style="font-size:14px;font-weight:700;color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <span>Message Properties</span>
          ${selCount > 1 ? `<span class="tg-pill" style="background:rgba(233,69,96,0.22);color:#ff7a92;">${selCount} selected (ordered)</span>` : ''}
        </div>
        ${it.thumbnail_url ? `<img src="${escHtml(it.thumbnail_url)}" style="width:100%;max-height:160px;object-fit:cover;border-radius:8px;background:#070c18;" alt="" />` : ''}
        <div><div style="font-size:11px;color:#7f9bc4;">Caption</div><div style="font-size:13px;color:#eef4ff;word-break:break-word;">${escHtml(caption)}</div></div>
        <div><div style="font-size:11px;color:#7f9bc4;">Message ID</div><div style="font-size:12.5px;color:#eef4ff;">#${it.message_id}</div></div>
        <div><div style="font-size:11px;color:#7f9bc4;">Date</div><div style="font-size:12.5px;color:#eef4ff;">${escHtml(fmtFullDate(it.date_unix))}</div></div>
        ${it.file_name ? `<div><div style="font-size:11px;color:#7f9bc4;">File Name</div><div style="font-size:12.5px;color:#eef4ff;word-break:break-all;">${escHtml(it.file_name)}</div></div>` : ''}
        ${it.mime_type ? `<div><div style="font-size:11px;color:#7f9bc4;">Type</div><div style="font-size:12.5px;color:#eef4ff;">${escHtml(it.mime_type)}</div></div>` : ''}
        ${it.file_size ? `<div><div style="font-size:11px;color:#7f9bc4;">Size</div><div style="font-size:12.5px;color:#eef4ff;">${fmtBytes(it.file_size)}</div></div>` : ''}
        ${selCount > 1 ? `
          <div style="margin-top:4px;padding:8px;background:rgba(100,181,246,0.08);border:1px solid rgba(100,181,246,0.22);border-radius:8px;">
            <div style="font-size:11px;font-weight:700;color:#64b5f6;margin-bottom:4px;">Selection Order (${selCount} items)</div>
            <div style="font-size:11.5px;color:#cbd5e1;max-height:110px;overflow-y:auto;">
              ${selState.orderedIds.map((id, idx) => {
                const m = tgItemCache.get(id);
                const lbl = m ? ((m.text || m.file_name || ('#' + id)).slice(0, 42)) : ('#' + id);
                return `<div><strong>${idx + 1}.</strong> ${escHtml(lbl)}</div>`;
              }).join('')}
            </div>
          </div>` : ''}
      </div>
    `;
  }

  async function buildOrderedPlaylistAndOpen(action) {
    const entries = selState.orderedIds
      .map(id => tgItemCache.get(id))
      .filter(it => it && it.stream_url)
      .map(it => ({
        title: (it.text && it.text.trim()) ? it.text.trim() : (it.file_name || `Message #${it.message_id}`),
        url: new URL(it.stream_url, window.location.origin).toString()
      }));
    if (!entries.length) return;
    if (action === 'play' && entries.length === 1) {
      window.open(entries[0].url, '_blank');
      return;
    }
    const r = await _origFetch('/api/channel-browser/playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entries })
    });
    if (r.ok) {
      const data = await r.json();
      if (data.url) window.open(data.url, '_blank');
    }
  }

  function updateToolbarButtons() {
    const hasSel = selState.orderedIds.length > 0;
    const tb = document.querySelector('.tsb-toolbar-inline') || document;
    const tbBtns = Array.from(tb.querySelectorAll('button'));
    const playBtn = tbBtns.find(b => b.textContent.trim().endsWith('Play'));
    const plBtn   = tbBtns.find(b => b.textContent.includes('Playlist'));
    const liveBtn = tbBtns.find(b => b.textContent.includes('Livestream'));
    const selAllBtn = tbBtns.find(b => b.textContent.includes('Select all'));

    if (liveBtn) liveBtn.classList.toggle('tsb-btn-live-on', hasSel);
    if (plBtn)   plBtn.classList.toggle('tsb-btn-pl-on', hasSel);
    if (playBtn) playBtn.classList.toggle('tsb-btn-play-on', hasSel);

    [playBtn, plBtn, liveBtn].forEach(b => {
      if (!b) return;
      b.disabled = !hasSel;
      b.removeAttribute(hasSel ? 'disabled' : 'data-noop');
      if (!b.dataset.tsbOrderedBound) {
        b.dataset.tsbOrderedBound = '1';
        b.addEventListener('click', (ev) => {
          if (selState.orderedIds.length > 0) {
            ev.stopImmediatePropagation();
            ev.preventDefault();
            buildOrderedPlaylistAndOpen(b === playBtn ? 'play' : 'playlist');
          }
        }, true);
      }
    });
    if (selAllBtn && !selAllBtn.dataset.tsbSelAllBound) {
      selAllBtn.dataset.tsbSelAllBound = '1';
      selAllBtn.addEventListener('click', (ev) => {
        ev.stopImmediatePropagation();
        ev.preventDefault();
        const vis = getVisibleMessageIds();
        if (selState.orderedIds.length === vis.length) {
          selState.orderedIds = [];
          selState.anchorId = 0;
          selState.focusId = 0;
        } else {
          // Select all in chronological oldest -> newest (File 1 -> File N)
          selState.orderedIds = vis.slice().reverse();
          selState.anchorId = selState.orderedIds[0] || 0;
          selState.focusId = selState.orderedIds[selState.orderedIds.length - 1] || 0;
        }
        syncSelectionUI();
      }, true);
    }
  }

  // Windows Explorer Rubberband Marquee Drag on #channel-items
  function installMarqueeDrag(feed) {
    if (feed.dataset.tsbMarqueeBound) return;
    feed.dataset.tsbMarqueeBound = '1';

    let dragging = false;
    let startX = 0, startY = 0;
    let box = null;
    let baseSelection = [];
    let ctrlDrag = false;

    feed.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, a, input, .tg-hashtag, .tg-mention')) return;
      const rect = feed.getBoundingClientRect();
      startX = e.clientX - rect.left + feed.scrollLeft;
      startY = e.clientY - rect.top + feed.scrollTop;
      ctrlDrag = e.ctrlKey || e.metaKey;
      baseSelection = ctrlDrag ? selState.orderedIds.slice() : [];
      dragging = false;

      const onMove = (mv) => {
        const curX = mv.clientX - rect.left + feed.scrollLeft;
        const curY = mv.clientY - rect.top + feed.scrollTop;
        if (!dragging && Math.hypot(curX - startX, curY - startY) < 6) return;
        if (!dragging) {
          dragging = true;
          box = document.createElement('div');
          box.className = 'tg-marquee-box';
          feed.appendChild(box);
        }
        const x1 = Math.min(startX, curX), y1 = Math.min(startY, curY);
        const w = Math.abs(curX - startX), h = Math.abs(curY - startY);
        box.style.left = x1 + 'px';
        box.style.top = y1 + 'px';
        box.style.width = w + 'px';
        box.style.height = h + 'px';

        // Collect intersecting rows in EXACT drag direction (bottom-to-top or top-to-bottom)
        const rows = Array.from(feed.querySelectorAll('.tg-msg-row'));
        const hits = [];
        for (const r of rows) {
          const rTop = r.offsetTop;
          const rBot = rTop + r.offsetHeight;
          const rLeft = r.offsetLeft;
          const rRight = rLeft + r.offsetWidth;
          if (rBot >= y1 && rTop <= y1 + h && rRight >= x1 && rLeft <= x1 + w) {
            hits.push(Number(r.dataset.messageId));
          }
        }
        if (curY < startY) hits.reverse(); // Dragged upward -> order bottom-to-top (File 1 -> File 10)!

        if (ctrlDrag) {
          const out = baseSelection.slice();
          const set = new Set(out);
          for (const id of hits) {
            if (set.has(id)) { out.splice(out.indexOf(id), 1); set.delete(id); }
            else { out.push(id); set.add(id); }
          }
          selState.orderedIds = out;
        } else {
          selState.orderedIds = hits;
        }
        if (hits.length) {
          selState.anchorId = hits[0];
          selState.focusId = hits[hits.length - 1];
        }
        syncSelectionUI();
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (box) { box.remove(); box = null; }
        if (dragging) {
          // Prevent the trailing click from collapsing the marquee selection
          feed.dataset.tsbSuppressClick = '1';
          setTimeout(() => { delete feed.dataset.tsbSuppressClick; }, 60);
        }
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  // Keyboard navigation (ArrowUp/Down, Shift+Arrow, Ctrl+A)
  document.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
    const feed = document.getElementById('channel-items');
    if (!feed || !feed.offsetParent) return;
    const vis = getVisibleMessageIds();
    if (!vis.length) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      selState.orderedIds = vis.slice();
      selState.anchorId = vis[0];
      selState.focusId = vis[vis.length - 1];
      syncSelectionUI();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      let idx = vis.indexOf(selState.focusId);
      if (idx < 0) idx = (e.key === 'ArrowDown') ? 0 : vis.length - 1;
      else idx = Math.max(0, Math.min(vis.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)));
      applyExplorerClick(vis[idx], { shiftKey: e.shiftKey, ctrlKey: false });
      const row = feed.querySelector(`.tg-msg-row[data-message-id="${vis[idx]}"]`);
      if (row) row.scrollIntoView({ block: 'nearest' });
    }
  });

  let upgrading = false;
  function upgradeFeedToTelegramView() {
    if (upgrading) return;
    const feed = document.getElementById('channel-items');
    if (!feed || !tgLastItems.length) return;
    if (feed.querySelector('.tg-msg-row') || feed.querySelector('.empty-state')) return;

    upgrading = true;
    try {
      installMarqueeDrag(feed);
      const channelTitle = getActiveChannelTitle();
      const frag = document.createDocumentFragment();
      let lastDateKey = '';

      for (const it of tgLastItems) {
        const dLabel = fmtDateLabel(it.date_unix);
        if (dLabel && dLabel !== lastDateKey) {
          lastDateKey = dLabel;
          const sep = document.createElement('div');
          sep.className = 'tg-date-sep';
          sep.innerHTML = `<span>${escHtml(dLabel)}</span>`;
          frag.appendChild(sep);
        }

        const row = document.createElement('div');
        row.className = 'tg-msg-row';
        row.dataset.messageId = String(it.message_id);
        row.dataset.chatId = String(it.chat_id);

        const ordBadge = document.createElement('span');
        ordBadge.className = 'tg-order-badge';
        row.appendChild(ordBadge);

        if (it.has_media) {
          const tw = document.createElement('div');
          tw.className = 'tg-thumb-wrap';
          const dur = fmtDuration(it.duration);
          if (it.thumbnail_url) {
            tw.innerHTML = `
              <img class="tg-thumb-img" src="${escHtml(it.thumbnail_url)}" loading="lazy" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
              <div class="tg-thumb-fallback" style="display:none;">🎬</div>
              <div class="tg-play-ov"><div class="tg-play-circle">▶</div></div>
              ${dur ? `<span class="tg-dur-badge">${escHtml(dur)}</span>` : ''}
            `;
          } else {
            tw.innerHTML = `
              <div class="tg-thumb-fallback">🎬</div>
              <div class="tg-play-ov"><div class="tg-play-circle">▶</div></div>
              ${dur ? `<span class="tg-dur-badge">${escHtml(dur)}</span>` : ''}
            `;
          }
          row.appendChild(tw);
        }

        const body = document.createElement('div');
        body.className = 'tg-msg-body';

        const pills = [];
        if (it.media_height) pills.push(`${it.media_height}p`);
        if (it.file_size) pills.push(fmtBytes(it.file_size));
        if (it.file_name && it.file_name.includes('.')) {
          pills.push(it.file_name.split('.').pop().toUpperCase().slice(0, 5));
        }

        const captionText = (it.text && it.text.trim()) ? it.text : (it.file_name || `Message #${it.message_id}`);
        const viewsStr = fmtViews(it.views);

        body.innerHTML = `
          <div class="tg-msg-head">
            <span class="tg-sender">${escHtml(it.sender_name || channelTitle)}</span>
            <span class="tg-mid">#${it.message_id}</span>
            ${pills.length ? `<span class="tg-media-pills">${pills.map(p => `<span class="tg-pill">${escHtml(p)}</span>`).join('')}</span>` : ''}
          </div>
          ${it.reply_to_message_id ? `<div class="tg-reply-quote">↩ Reply to message #${it.reply_to_message_id}</div>` : ''}
          <div class="tg-caption">${formatTelegramText(captionText)}</div>
          <div class="tg-msg-foot">
            <div class="tg-actions">
              ${it.stream_url ? `<button type="button" class="tg-act-btn" data-act="play">▶ Play</button>` : ''}
              ${it.download_url ? `<button type="button" class="tg-act-btn" data-act="download">⬇ Download</button>` : ''}
              <button type="button" class="tg-act-btn" data-act="reply">↩ Reply</button>
            </div>
            <div class="tg-meta-right">
              ${viewsStr ? `<span>👁 ${escHtml(viewsStr)}</span>` : ''}
              ${it.edit_date ? `<span>edited</span>` : ''}
              <span>${escHtml(fmtTime(it.date_unix))}</span>
            </div>
          </div>
        `;

        body.querySelectorAll('.tg-hashtag').forEach(el => {
          el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const qInput = document.getElementById('channel-search');
            if (qInput) {
              qInput.value = el.getAttribute('data-tag') || '';
              const sbtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Search');
              if (sbtn) sbtn.click();
            }
          });
        });

        body.querySelectorAll('.tg-act-btn').forEach(btn => {
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const act = btn.getAttribute('data-act');
            if (act === 'play' && it.stream_url) window.open(it.stream_url, '_blank');
            else if (act === 'download' && it.download_url) window.open(it.download_url, '_blank');
            else if (act === 'reply') {
              const inp = document.querySelector('textarea[placeholder*="message"]');
              if (inp) inp.focus();
            }
          });
        });

        row.addEventListener('click', (ev) => {
          if (feed.dataset.tsbSuppressClick) return;
          applyExplorerClick(it.message_id, {
            shiftKey: ev.shiftKey,
            ctrlKey: ev.ctrlKey || ev.metaKey
          });
        });

        row.appendChild(body);
        frag.appendChild(row);
      }

      feed.innerHTML = '';
      feed.appendChild(frag);
      syncSelectionUI();
    } finally {
      upgrading = false;
    }
  }

  function installTelegramMessageList() {
    if (window.__tsbTgListHooked) return;
    const feed = document.getElementById('channel-items');
    if (!feed) return;
    window.__tsbTgListHooked = true;
    const obs = new MutationObserver(() => {
      if (!upgrading && tgLastItems.length > 0 && !feed.querySelector('.tg-msg-row')) {
        upgradeFeedToTelegramView();
      }
    });
    obs.observe(feed, { childList: true });
    upgradeFeedToTelegramView();
  }

  // =========================================================================
  // 5. Upload Queue HUD + Popup (Tick / Cross Thumbnail Overlays + Totals)
  // =========================================================================
  let lastQueueSnap = {
    active_count: 0, queued_count: 0, completed_count: 0, failed_count: 0,
    remaining_count: 0, current: null, jobs: []
  };

  const popupBg = document.createElement('div');
  popupBg.id = 'tsb-upload-popup-bg';
  popupBg.innerHTML = `
    <div id="tsb-upload-popup" role="dialog" aria-modal="true" aria-label="Upload Queue">
      <div class="tsb-uq-hdr">
        <h3>
          📤 Upload Queue
          <span class="tsb-up-count idle" id="tsb-uq-hdr-badge">0 left</span>
          <span class="tsb-up-stat-ok" id="tsb-uq-hdr-ok">✓ 0 done</span>
          <span class="tsb-up-stat-fail" id="tsb-uq-hdr-fail">✕ 0 failed</span>
        </h3>
        <div class="tsb-uq-hdr-actions">
          <button type="button" class="tsb-uq-clear" id="tsb-uq-clear">Clear Done</button>
          <button type="button" class="tsb-uq-close" id="tsb-uq-close" title="Close (Esc)">&times;</button>
        </div>
      </div>
      <div class="tsb-uq-list" id="tsb-uq-list">
        <div class="tsb-uq-empty">No uploads in queue. Drag &amp; drop files into the Channel Browser to start uploading.</div>
      </div>
    </div>
  `;
  document.body.appendChild(popupBg);

  document.getElementById('tsb-uq-close').addEventListener('click', () => popupBg.classList.remove('open'));
  popupBg.addEventListener('click', (e) => { if (e.target === popupBg) popupBg.classList.remove('open'); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && popupBg.classList.contains('open')) popupBg.classList.remove('open');
  });
  document.getElementById('tsb-uq-clear').addEventListener('click', async () => {
    try {
      await fetch('/api/channel-browser/uploads/clear', { method: 'POST' });
      await pollUploadQueue();
    } catch (_) {}
  });

  function ensureUploadHud() {
    if (document.getElementById('tsb-upload-hud')) return document.getElementById('tsb-upload-hud');
    const refreshBtn = document.getElementById('channel-refresh-btn') ||
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Refresh');
    if (!refreshBtn || !refreshBtn.parentElement) return null;
    const row = refreshBtn.parentElement;
    row.classList.add('tsb-toolbar-inline');

    const hud = document.createElement('div');
    hud.id = 'tsb-upload-hud';
    hud.title = 'Click to open detailed Upload Queue';
    hud.innerHTML = `
      <div class="tsb-up-top">
        <span class="tsb-up-title" id="tsb-up-hud-title">Uploads: Idle</span>
        <span class="tsb-up-stats">
          <span class="tsb-up-stat-ok" id="tsb-up-hud-ok">✓ 0</span>
          <span class="tsb-up-stat-fail" id="tsb-up-hud-fail">✕ 0</span>
          <span class="tsb-up-count idle" id="tsb-up-hud-count">0 left</span>
        </span>
      </div>
      <div class="tsb-up-cap" id="tsb-up-hud-cap">Click to inspect upload queue</div>
      <div class="tsb-up-bar-wrap"><div class="tsb-up-bar-fill" id="tsb-up-hud-bar"></div></div>
    `;
    hud.addEventListener('click', () => {
      popupBg.classList.add('open');
      renderUploadQueue(lastQueueSnap);
      pollUploadQueue();
    });
    row.appendChild(hud);
    return hud;
  }

  function renderUploadQueue(snap) {
    lastQueueSnap = snap || lastQueueSnap;
    ensureUploadHud();

    const rem  = Number(lastQueueSnap.remaining_count || 0);
    const done = Number(lastQueueSnap.completed_count || 0);
    const fail = Number(lastQueueSnap.failed_count || 0);
    const cur  = lastQueueSnap.current;

    const titleEl = document.getElementById('tsb-up-hud-title');
    const countEl = document.getElementById('tsb-up-hud-count');
    const okEl    = document.getElementById('tsb-up-hud-ok');
    const failEl  = document.getElementById('tsb-up-hud-fail');
    const capEl   = document.getElementById('tsb-up-hud-cap');
    const barEl   = document.getElementById('tsb-up-hud-bar');

    if (okEl) okEl.textContent = `✓ ${done}`;
    if (failEl) failEl.textContent = `✕ ${fail}`;

    if (titleEl && countEl && capEl && barEl) {
      if (cur && rem > 0) {
        const pct = Math.round(Number(cur.progress_pct || 0));
        titleEl.textContent = `⬆ ${cur.file_name} (${pct}%)`;
        countEl.textContent = `${rem} left`;
        countEl.className = 'tsb-up-count';
        capEl.textContent = cur.caption ? cur.caption : '(No caption)';
        barEl.style.width = `${Math.max(2, Math.min(100, pct))}%`;
      } else {
        titleEl.textContent = 'Uploads: Idle';
        countEl.textContent = '0 left';
        countEl.className = 'tsb-up-count idle';
        capEl.textContent = done > 0 || fail > 0
          ? `${done} succeeded • ${fail} failed — click for details`
          : 'Click to view upload queue';
        barEl.style.width = '0%';
      }
    }

    const hdrBadge = document.getElementById('tsb-uq-hdr-badge');
    if (hdrBadge) {
      hdrBadge.textContent = `${rem} left`;
      hdrBadge.className = rem > 0 ? 'tsb-up-count' : 'tsb-up-count idle';
    }
    const hdrOk = document.getElementById('tsb-uq-hdr-ok');
    if (hdrOk) hdrOk.textContent = `✓ ${done} done`;
    const hdrFail = document.getElementById('tsb-uq-hdr-fail');
    if (hdrFail) hdrFail.textContent = `✕ ${fail} failed`;

    const listEl = document.getElementById('tsb-uq-list');
    if (!listEl) return;
    const jobs = Array.isArray(lastQueueSnap.jobs) ? lastQueueSnap.jobs : [];
    if (!jobs.length) {
      listEl.innerHTML = '<div class="tsb-uq-empty">No uploads in queue. Drag &amp; drop files into the Channel Browser to start uploading.</div>';
      return;
    }
    listEl.innerHTML = jobs.map(j => {
      const pct = Math.round(Number(j.progress_pct || 0));
      const canCancel = (j.status === 'queued' || j.status === 'uploading');
      const isOk = j.status === 'completed';
      const isFail = (j.status === 'failed' || j.status === 'cancelled');
      const thumbImg = j.thumbnail_url ? `<img src="${escHtml(j.thumbnail_url)}" alt="" />` : '<span>🎬</span>';
      const ovHtml = isOk
        ? '<div class="tsb-uq-thumb-ov ok" title="Upload succeeded"><span>✓</span></div>'
        : (isFail ? '<div class="tsb-uq-thumb-ov fail" title="Upload failed"><span>✕</span></div>' : '');
      return `
        <div class="tsb-uq-item" data-job-id="${escHtml(j.id)}">
          <div class="tsb-uq-thumb">
            ${thumbImg}
            ${ovHtml}
          </div>
          <div class="tsb-uq-content">
            <div class="tsb-uq-item-top">
              <div style="min-width:0;flex:1;">
                <div>
                  <span class="tsb-uq-seq">#${j.seq}</span>
                  <span class="tsb-uq-caption">${escHtml(j.caption || '(No message caption)')}</span>
                </div>
                <div class="tsb-uq-fname">${escHtml(j.file_name)}</div>
              </div>
              ${canCancel ? `<button type="button" class="tsb-uq-cancel" data-cancel-id="${escHtml(j.id)}" title="Cancel upload">&times;</button>` : ''}
            </div>
            <div class="tsb-up-bar-wrap"><div class="tsb-up-bar-fill ${escHtml(j.status)}" style="width:${Math.min(100, pct)}%;"></div></div>
            <div class="tsb-uq-meta">
              <span>${fmtBytes(j.uploaded_bytes)} / ${fmtBytes(j.total_bytes)} (${pct}%)${j.error ? ' • ' + escHtml(j.error) : ''}</span>
              <span class="tsb-uq-badge ${escHtml(j.status)}">${escHtml(j.status)}</span>
            </div>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('.tsb-uq-cancel').forEach(btn => {
      btn.addEventListener('click', async () => {
        const jid = btn.getAttribute('data-cancel-id');
        btn.disabled = true;
        try {
          await fetch('/api/channel-browser/uploads/cancel', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: jid })
          });
          await pollUploadQueue();
        } catch (_) {}
      });
    });
  }

  async function pollUploadQueue() {
    try {
      const r = await fetch('/api/channel-browser/uploads');
      if (r.ok) {
        const snap = await r.json();
        renderUploadQueue(snap);
      }
    } catch (_) {}
  }

  function boot() {
    installTelegramMessageList();
    ensureUploadHud();
    pollUploadQueue();
    setInterval(() => {
      ensureUploadHud();
      installTelegramMessageList();
      pollUploadQueue();
    }, 2000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
)TSBTG";

} // namespace tsb::assets
