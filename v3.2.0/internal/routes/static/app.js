// TeleStream Bot Control Room - Enhanced JavaScript
// Unified control room with channel browser, playlist generation, filtering, sorting, and real-time updates

// ===========================================
// State Management
// ===========================================
const state = {
    media: [],
    consoleLogs: [],
    terminalLines: [],        // Webpage UI Console — never cleared, persists across session
    terminalAutoScroll: true, // Auto-scroll when user is at bottom
    currentStreamLink: '',
    currentPlaylistLink: '',
    thumbnailCount: 0,
    selectedItems: [],        // Array of media IDs in selection order
    selectMode: false,        // When true, clicks add items in order (for playlist ordering)
    focusedItem: null,        // Currently focused item (keyboard nav / last clicked)
    lastClickedIndex: -1,     // Index in displayed list for Shift+Click range
    extensionFilters: [],     // Active extension filters
    extensionCounts: {},      // Extension -> count mapping
    sortField: '',            // Current sort field
    sortDirection: 'asc',     // 'asc' or 'desc'
    wsConnected: false,       // WebSocket connection status
    ws: null,                 // WebSocket instance
    pendingDeletes: [],       // Items pending deletion (for confirmation)
    metrics: {},              // Server metrics
    searchQueries: [],        // Array of search query strings
    caseSensitive: false,     // Case sensitive search toggle
    
    // Folder state
    folders: [],              // All folders from server
    currentFolderID: 0,       // Currently viewed folder (0 = root)
    folderPath: [],           // Breadcrumb path [{id, name}, ...]
    
    // Clipboard for cut/paste
    clipboard: {
        items: [],            // Array of { id, type } — type is 'media' or 'folder'
        sourceFolder: 0,      // Folder the items were cut from
    },
    
    // Watch page state
    watch: {
        media: [],                // Media list for watch page
        selectedItems: [],        // Selected items in watch browser
        extensionFilters: [],     // Active extension filters
        extensionCounts: {},      // Extension -> count mapping
        sortField: '',            // Current sort field
        sortDirection: 'asc',     // 'asc' or 'desc'
        searchQueries: [],        // Search queries
        caseSensitive: false,     // Case sensitive search
        playlist: [],             // Array of media items in playlist
        currentIndex: -1,         // Current playing index in playlist
        isPlaying: false,         // Whether player is currently playing
        
        // Watch folder state
        folders: [],
        currentFolderID: 0,
        folderPath: [],
    },

    // Channel Browser state
    channel: {
        status: null,
        channels: [],
        items: [],
        filteredItems: [],
        searchQueries: [],
        caseSensitive: false,
        selectedChatID: 0,
        selectedMessageIDs: [],
        focusedMessageID: 0,
        lastClickedIndex: -1,
        suppressOutsideClearOnce: false,
        query: '',
        filters: {
            media: true,
            text: false,
            empty: false,
        },
        compose: {
            mode: 'send',
            messageID: 0,
            messageSnapshot: null,
        },
        pendingUploadFile: null,
        pendingUploadSendMode: 'raw',
        pendingUploadPreviewURL: '',
        editUploadProgress: {},
        uploadTasks: {},
        uploadTaskOrder: [],
        uploadQueue: [],
        activeUploadCount: 0,
        nextUploadTaskID: 1,
        uploadParallelMode: 'queue',
        uploadModeHydrated: false,
        dragDepth: 0,
        dragTargetMode: 'raw',
        itemsLoadController: null,
        paging: {
            chunkSize: 71,
            nextOffsetID: 0,
            hasMore: true,
            loadingMore: false,
        },
        batch: {
            selectedFunction: 'batch_upload',
            sendMode: 'raw',
            file: null,
            filePreviewURL: '',
            filePreviewKind: 'none',
            caption: '',
            waitTimeSec: 0,
            instanceCount: 1,
            extraRows: [],
            incrementalStart: 1,
            positionMode: 'location',
            positionLocation: 'front',
            positionInteger: 1,
            sending: false,
        },
        contextMessage: null,
        play: {
            playlist: [],
            currentIndex: -1,
        },
        globalFileDragGuardsBound: false,
        handlersBound: false,
    }
};

const API_BASE = '';

// ===========================================
// WebSocket Connection
// ===========================================
function initWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    
    try {
        state.ws = new WebSocket(wsUrl);
        
        state.ws.onopen = () => {
            state.wsConnected = true;
            updateConnectionStatus(true);
            addConsoleLog('WebSocket connected - real-time updates enabled', 'success');
            updateMetricDisplay('metric-ws-status', 'Connected', 'success');
        };
        
        state.ws.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                handleWebSocketMessage(msg);
            } catch (e) {
                console.error('WebSocket message parse error:', e);
            }
        };
        
        state.ws.onclose = () => {
            state.wsConnected = false;
            updateConnectionStatus(false);
            updateMetricDisplay('metric-ws-status', 'Disconnected', 'error');
            addConsoleLog('WebSocket disconnected - reconnecting in 5s...', 'warning');
            // Auto-reconnect after 5 seconds
            setTimeout(initWebSocket, 5000);
        };
        
        state.ws.onerror = (error) => {
            console.error('WebSocket error:', error);
            updateMetricDisplay('metric-ws-status', 'Error', 'error');
        };
    } catch (e) {
        console.error('WebSocket init error:', e);
        updateMetricDisplay('metric-ws-status', 'Failed', 'error');
        // Fallback to polling if WebSocket fails
        setTimeout(initWebSocket, 10000);
    }
}

function handleWebSocketMessage(msg) {
    switch (msg.type) {
        case 'media_added':
            addConsoleLog(`New media added: ${msg.data.file_name}`, 'info');
            // Refresh media list silently (no loading spinner)
            if (document.getElementById('page-browse')?.classList.contains('active')) {
                loadMediaSilent();
            }
            // Also refresh Watch page if active
            if (document.getElementById('page-watch')?.classList.contains('active')) {
                loadWatchMediaSilent();
            }
            if (document.getElementById('page-channel')?.classList.contains('active')) {
                loadChannelBrowserItems(false);
            }
            loadDashboard();
            break;
            
        case 'media_deleted':
            addConsoleLog(`Media deleted: ID ${msg.data.id}`, 'warning');
            // Remove from local state and re-render for Browse page
            state.media = state.media.filter(m => m.id !== msg.data.id);
            state.selectedItems = state.selectedItems.filter(id => id !== msg.data.id);
            renderMediaGrid();
            // Also update Watch page state and re-render
            state.watch.media = state.watch.media.filter(m => m.id !== msg.data.id);
            // Remove from playlist if present
            const playlistIndex = state.watch.playlist.findIndex(m => m.id === msg.data.id);
            if (playlistIndex !== -1) {
                state.watch.playlist.splice(playlistIndex, 1);
                renderWatchPlaylist();
            }
            if (document.getElementById('page-watch')?.classList.contains('active')) {
                renderWatchExtensionFilters();
                renderWatchMediaGrid();
            }
            if (document.getElementById('page-channel')?.classList.contains('active')) {
                loadChannelBrowserItems(false);
            }
            loadDashboard();
            break;
            
        case 'stats_update':
            updateDashboardStats(msg.data);
            break;
            
        case 'metrics':
            updateMetrics(msg.data);
            break;
            
        case 'log':
            addConsoleLog(msg.data.message, msg.data.level || 'info');
            break;

        case 'console_output':
            appendTerminalLine(msg.data);
            break;
            
        default:
            console.log('Unknown WebSocket message type:', msg.type);
    }
}

function updateConnectionStatus(connected) {
    const statusDot = document.querySelector('.status-dot');
    const statusText = document.getElementById('status-text');
    
    if (connected) {
        statusDot.style.background = 'var(--success)';
        statusText.textContent = 'Connected';
    } else {
        statusDot.style.background = 'var(--warning)';
        statusText.textContent = 'Reconnecting...';
    }
}

function updateMetricDisplay(elementId, value, type = 'info') {
    const el = document.getElementById(elementId);
    if (el) {
        el.textContent = value;
        el.className = 'metric-value';
        if (type === 'success') el.classList.add('metric-success');
        if (type === 'error') el.classList.add('metric-error');
        if (type === 'warning') el.classList.add('metric-warning');
    }
}

// ===========================================
// Navigation (with browser history support)
// ===========================================
// Build a history state object that includes page + folder navigation
function buildNavState(page) {
    const s = page === 'browse' ? state : (page === 'watch' ? state.watch : null);
    const obj = { page };
    if (s) {
        obj.folderId = s.currentFolderID;
        obj.folderPath = JSON.parse(JSON.stringify(s.folderPath));
    }
    return obj;
}

function showPage(pageName, pushState = true) {
    // Update nav
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    const navItem = document.querySelector(`.nav-item[data-page="${pageName}"]`);
    if (navItem) navItem.classList.add('active');
    
    // Update pages
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.getElementById(`page-${pageName}`).classList.add('active');
    
    // Push to browser history so Back/Forward buttons work
    if (pushState) {
        history.pushState(buildNavState(pageName), '', `#${pageName}`);
    }
    
    // Load page data
    if (pageName === 'dashboard') loadDashboard();
    if (pageName === 'channel') loadChannelBrowserPage();
    if (pageName === 'settings') loadSettings();
}

document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', () => showPage(item.dataset.page));
});

// Browser Back/Forward button support — restores page AND folder navigation
window.addEventListener('popstate', (e) => {
    const st = e.state || {};
    const pageName = st.page || getPageFromHash() || 'dashboard';
    
    // Restore folder state if present
    if (st.folderId !== undefined) {
        const s = pageName === 'browse' ? state : (pageName === 'watch' ? state.watch : null);
        if (s) {
            s.currentFolderID = st.folderId;
            s.folderPath = st.folderPath || [];
        }
    }
    
    showPage(pageName, false);
});

function getPageFromHash() {
    const hash = window.location.hash.replace('#', '');
    return ['dashboard', 'channel', 'settings'].includes(hash) ? hash : null;
}

// On initial load, restore page from hash
(function() {
    const initial = getPageFromHash();
    if (initial && initial !== 'dashboard') {
        // Defer until DOM is ready
        document.addEventListener('DOMContentLoaded', () => showPage(initial, false));
    }
    // Replace current state so first back press works
    history.replaceState(buildNavState(initial || 'dashboard'), '', window.location.href);
})();

// ===========================================
// Channel Browser
// ===========================================
function getSelectedChannelChatID() {
    const sel = document.getElementById('channel-select');
    const raw = sel && sel.value ? sel.value : state.channel.selectedChatID;
    const id = Number(raw || 0);
    return Number.isFinite(id) && id > 0 ? id : 0;
}

function channelMutationsAllowed() {
    return !!(state.channel.status && state.channel.status.enabled && state.channel.status.mutations_enabled);
}

function setChannelMutationControls(enabled) {
    const input = document.getElementById('channel-compose-input');
    const submit = document.getElementById('channel-compose-submit');
    const reply = document.getElementById('channel-context-reply');
    const edit = document.getElementById('channel-context-edit');
    const del = document.getElementById('channel-context-delete');

    [input, submit, reply, edit, del].forEach((el) => {
        if (el) el.disabled = !enabled;
    });

    if (!enabled) {
        channelCancelComposeMode();
    }
}

function setChannelStatusLine(message, isError = false) {
    const line = document.getElementById('channel-status-line');
    if (!line) return;
    line.textContent = message;
    line.style.color = isError ? 'var(--error)' : 'var(--text-secondary)';
}

function channelParseSearchQueries(text) {
    return String(text || '')
        .split(';')
        .map((q) => q.trim())
        .filter((q) => q.length > 0);
}

function renderChannelSearchTags() {
    const wrap = document.getElementById('channel-search-tags');
    if (!wrap) return;
    const tags = state.channel.searchQueries || [];
    if (tags.length === 0) {
        wrap.innerHTML = '';
        return;
    }
    wrap.innerHTML = tags
        .map((q, idx) => `<span class="search-tag">${escapeHtml(q)} <button type="button" onclick="removeChannelSearchTag(${idx})">×</button></span>`)
        .join('');
}

function removeChannelSearchTag(index) {
    const tags = state.channel.searchQueries || [];
    if (index < 0 || index >= tags.length) return;
    tags.splice(index, 1);
    state.channel.searchQueries = tags;
    const input = document.getElementById('channel-search');
    if (input) input.value = tags.join('; ');
    renderChannelSearchTags();
    renderChannelItems();
    renderChannelInspector();
    updateChannelActionButtons();
}

function updateChannelCaseToggle() {
    const btn = document.getElementById('channel-case-toggle');
    if (!btn) return;
    btn.classList.toggle('active', !!state.channel.caseSensitive);
    btn.title = state.channel.caseSensitive ? 'Case sensitive ON' : 'Case sensitive OFF';
}

function toggleChannelCaseSensitive() {
    state.channel.caseSensitive = !state.channel.caseSensitive;
    updateChannelCaseToggle();
    renderChannelItems();
    renderChannelInspector();
    updateChannelActionButtons();
}

function handleChannelSearchInput(event) {
    const value = event?.target?.value || '';
    state.channel.searchQueries = channelParseSearchQueries(value);
    renderChannelSearchTags();
    renderChannelItems();
    renderChannelInspector();
    updateChannelActionButtons();
}

function handleChannelSearchKeydown(event) {
    if (!event) return;
    if (event.key === 'Enter') {
        event.preventDefault();
        state.channel.searchQueries = channelParseSearchQueries(event.target?.value || '');
        renderChannelSearchTags();
        loadChannelBrowserItems(true);
        return;
    }

    if ((event.key === 'Backspace' || event.key === 'Delete') && !(event.target?.value || '').trim()) {
        if ((state.channel.searchQueries || []).length > 0) {
            state.channel.searchQueries.pop();
            const input = document.getElementById('channel-search');
            if (input) input.value = state.channel.searchQueries.join('; ');
            renderChannelSearchTags();
            renderChannelItems();
            renderChannelInspector();
            updateChannelActionButtons();
        }
    }
}

async function channelFetchJSON(url, options = undefined) {
    const resp = await fetch(url, options);
    const raw = await resp.text();
    let data = {};
    if (raw) {
        try {
            data = JSON.parse(raw);
        } catch {
            data = {};
        }
    }
    if (!resp.ok) {
        throw new Error(data.error || `Request failed (${resp.status})`);
    }
    return data;
}

function channelMessageByID(messageID) {
    return (state.channel.items || []).find((item) => item.message_id === messageID) || null;
}

function sanitizeChannelCaption(raw) {
    const source = String(raw || '').replace(/\r/g, '\n');
    if (!source.trim()) return '';

    const cleanedLines = source.split('\n')
        .map((line) => String(line || '').trim())
        .filter((line) => line.length > 0)
        .map((line) => {
            let next = line;
            next = next.replace(/\bhttps?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\/\S+/gi, ' ');
            next = next.replace(/\b(?:t\.me|telegram\.me)\/\S+/gi, ' ');
            next = next.replace(/\(https?:\/\/[^)]+\)/gi, ' ');
            next = next.replace(/\bhttps?:\/\/\S+/gi, ' ');
            next = next.replace(/\bwww\.\S+/gi, ' ');
            next = next.replace(/\s*(?:\u00AB\s*[-\u2013\u2014]+|[-\u2013\u2014]+\s*\u00BB|<--|<-|-->|->|\u2190|\u2192|\u21A9|\u21AA)\s*.*$/u, '');
            next = next.replace(/\s+/g, ' ').trim();
            return next;
        })
        .filter((line) => line.length > 0);

    const caption = cleanedLines.join(' ').replace(/\s+/g, ' ').trim();
    return caption.slice(0, 220);
}

function sanitizeChannelWindowTitle(raw) {
    const compact = String(raw || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\\/:*?"<>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!compact) return 'Channel Media';
    return compact.slice(0, 120);
}

function getChannelCaption(item) {
    if (!item) return '';
    const text = sanitizeChannelCaption(item.text || '');
    if (text) return text;
    if (item.file_name) return item.file_name;
    return `Message #${item.message_id}`;
}

function getChannelCaptionForToast(itemOrMessageID) {
    const item = (itemOrMessageID && typeof itemOrMessageID === 'object')
        ? itemOrMessageID
        : channelMessageByID(Number(itemOrMessageID || 0));
    if (!item) return 'selected item';

    const text = sanitizeChannelCaption(item.text || '');
    if (text) return text;

    const fileName = String(item.file_name || '').trim();
    if (fileName) return fileName;

    return 'selected item';
}

function sanitizeChannelURLFileName(raw) {
    const cleaned = String(raw || '')
        .replace(/[\r\n]+/g, ' ')
        .replace(/[\\/:*?"<>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\.+$/g, '')
        .slice(0, 160);
    if (!cleaned) return '';
    return cleaned.replace(/\s+/g, '-');
}

function getChannelFilenameForURL(item) {
    if (!item) return 'media-file';

    const captionBased = sanitizeChannelURLFileName(getChannelCaption(item));
    const fallbackBased = sanitizeChannelURLFileName(item.file_name || `message-${item.message_id || 'file'}`);
    const base = captionBased || fallbackBased || `message-${item.message_id || 'file'}`;

    const fallbackName = String(item.file_name || '').trim();
    const extMatch = fallbackName.match(/(\.[a-z0-9]{1,12})$/i);
    const ext = extMatch ? extMatch[1] : '';

    if (ext && !base.toLowerCase().endsWith(ext.toLowerCase())) {
        return `${base}${ext}`;
    }
    return base;
}

function toAbsoluteURL(rawURL) {
    const value = String(rawURL || '').trim();
    if (!value) return '';

    // Keep fully-qualified URLs and custom schemes (blob:, data:, etc.) intact.
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
        return value;
    }

    try {
        return new URL(value, window.location.origin).toString();
    } catch {
        return value;
    }
}

function getChannelMessageType(item) {
    const hasMedia = !!item.has_media;
    const text = (item.text || '').trim();
    if (hasMedia) return 'media';
    if (text) return 'text';
    return 'empty';
}

function getChannelThumbnailURL(item) {
    if (!item || !item.has_media) return '';
    if (item.thumbnail_url) return item.thumbnail_url;
    return getChannelStreamURL(item);
}

function getChannelThumbnailKind(item) {
    if (!item || !item.has_media) return 'none';
    if (item.thumbnail_url) return 'image';
    const mime = String(item.mime_type || '').toLowerCase();
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    return 'fallback';
}

function getChannelThumbnailDimensions(item) {
    const w = Number(item?.thumbnail_width || 0);
    const h = Number(item?.thumbnail_height || 0);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        return null;
    }
    return { width: w, height: h };
}

function channelThumbnailProfileConfig(profile) {
    if (profile === 'inspector') {
        return { factor: 0.34, minWidth: 140, minHeight: 80, maxWidth: 320, maxHeight: 220 };
    }
    if (profile === 'compact') {
        return { factor: 0.12, minWidth: 32, minHeight: 24, maxWidth: 60, maxHeight: 60 };
    }
    return { factor: 0.1, minWidth: 56, minHeight: 34, maxWidth: 140, maxHeight: 110 };
}

function channelThumbnailBoxStyle(item, profile = 'list') {
    const dims = getChannelThumbnailDimensions(item);
    if (!dims) return '';

    const cfg = channelThumbnailProfileConfig(profile);
    let width = Math.max(1, Math.round(dims.width * cfg.factor));
    let height = Math.max(1, Math.round(dims.height * cfg.factor));

    if (width < cfg.minWidth || height < cfg.minHeight) {
        const upScale = Math.max(cfg.minWidth / width, cfg.minHeight / height);
        width = Math.max(1, Math.round(width * upScale));
        height = Math.max(1, Math.round(height * upScale));
    }

    if (width > cfg.maxWidth || height > cfg.maxHeight) {
        const fitScale = Math.min(cfg.maxWidth / width, cfg.maxHeight / height);
        width = Math.max(1, Math.round(width * fitScale));
        height = Math.max(1, Math.round(height * fitScale));
    }

    return ` style="--thumb-box-w:${width}px;--thumb-box-h:${height}px;width:${width}px;height:${height}px;"`;
}

function channelApplyThumbBoxStyle(el, width, height, profile) {
    if (!el || !el.parentElement || width <= 0 || height <= 0) return;

    const styleText = channelThumbnailBoxStyle({ thumbnail_width: width, thumbnail_height: height }, profile);
    if (!styleText) return;

    const wMatch = styleText.match(/--thumb-box-w:(\d+)px/);
    const hMatch = styleText.match(/--thumb-box-h:(\d+)px/);
    if (!wMatch || !hMatch) return;

    const targetW = Number(wMatch[1]);
    const targetH = Number(hMatch[1]);
    if (!Number.isFinite(targetW) || !Number.isFinite(targetH) || targetW <= 0 || targetH <= 0) return;

    const box = el.parentElement;
    box.style.setProperty('--thumb-box-w', `${targetW}px`);
    box.style.setProperty('--thumb-box-h', `${targetH}px`);
    box.style.width = `${targetW}px`;
    box.style.height = `${targetH}px`;
}

function channelHandleThumbLoad(el) {
    if (!el) return;
    if (String(el.dataset.thumbHasMeta || '0') === '1') return;

    const w = Number(el.naturalWidth || 0);
    const h = Number(el.naturalHeight || 0);
    if (w <= 0 || h <= 0) return;

    const profile = String(el.dataset.thumbProfile || 'list');
    channelApplyThumbBoxStyle(el, w, h, profile);
}

function channelHandleThumbVideoMeta(el) {
    if (!el) return;
    if (String(el.dataset.thumbHasMeta || '0') === '1') return;

    const w = Number(el.videoWidth || 0);
    const h = Number(el.videoHeight || 0);
    if (w <= 0 || h <= 0) return;

    const profile = String(el.dataset.thumbProfile || 'list');
    channelApplyThumbBoxStyle(el, w, h, profile);
}

function channelThumbFallbackClass(compact = false) {
    return compact ? 'channel-compose-preview-fallback' : 'tg-message-thumb-fallback';
}

function channelThumbFallbackIcon(item, compact = false) {
    if (compact) return '📄';
    return String(getMediaIcon(item?.mime_type || 'application/octet-stream'));
}

function channelThumbErrorData(item, compact = false, profile = 'list', hasMeta = false) {
    const mime = String(item?.mime_type || '').toLowerCase();
    const fallbackKind = mime.startsWith('video/') ? 'video' : 'icon';
    const fallbackURL = getChannelStreamURL(item);
    const fallbackIcon = channelThumbFallbackIcon(item, compact);
    const fallbackClass = channelThumbFallbackClass(compact);
    return ` data-fallback-kind="${escapeHtml(fallbackKind)}" data-fallback-url="${escapeHtml(fallbackURL)}" data-fallback-icon="${escapeHtml(fallbackIcon)}" data-fallback-class="${escapeHtml(fallbackClass)}" data-thumb-profile="${escapeHtml(profile)}" data-thumb-has-meta="${hasMeta ? '1' : '0'}"`;
}

function channelHandleThumbVideoError(el) {
    if (!el || !el.parentElement) return;
    const fallbackIcon = String(el.dataset.fallbackIcon || '📄');
    const fallbackClass = String(el.dataset.fallbackClass || 'tg-message-thumb-fallback');
    el.parentElement.innerHTML = `<div class="${escapeHtml(fallbackClass)}">${escapeHtml(fallbackIcon)}</div>`;
}

function channelHandleThumbError(el) {
    if (!el || !el.parentElement) return;

    if (el.dataset.thumbRetry !== '1') {
        const src = String(el.getAttribute('src') || '').trim();
        if (src && src.includes('/api/channel-browser/thumbnail/')) {
            try {
                const retryURL = new URL(src, window.location.origin);
                retryURL.searchParams.set('_retry', String(Date.now()));
                el.dataset.thumbRetry = '1';
                el.src = retryURL.toString();
                return;
            } catch {
                // ignore malformed URL and continue to normal fallback.
            }
        }
    }

    const kind = String(el.dataset.fallbackKind || '').toLowerCase();
    const fallbackURL = String(el.dataset.fallbackUrl || '').trim();
    const fallbackIcon = String(el.dataset.fallbackIcon || '📄');
    const fallbackClass = String(el.dataset.fallbackClass || 'tg-message-thumb-fallback');
    const thumbProfile = String(el.dataset.thumbProfile || 'list');
    const thumbHasMeta = String(el.dataset.thumbHasMeta || '0');

    if (kind === 'video' && fallbackURL) {
        el.parentElement.innerHTML = `<video src="${escapeHtml(fallbackURL)}" muted playsinline preload="metadata" draggable="false" ondragstart="return false;" data-fallback-icon="${escapeHtml(fallbackIcon)}" data-fallback-class="${escapeHtml(fallbackClass)}" data-thumb-profile="${escapeHtml(thumbProfile)}" data-thumb-has-meta="${escapeHtml(thumbHasMeta)}" onloadedmetadata="channelHandleThumbVideoMeta(this)" onerror="channelHandleThumbVideoError(this)"></video>`;
        return;
    }

    el.parentElement.innerHTML = `<div class="${escapeHtml(fallbackClass)}">${escapeHtml(fallbackIcon)}</div>`;
}

function channelThumbnailHTML(item, containerClass, compact = false) {
    const cls = containerClass || 'tg-message-thumb';
    const kind = getChannelThumbnailKind(item);
    const url = getChannelThumbnailURL(item);
    const fallbackIcon = channelThumbFallbackIcon(item, compact);
    const fallbackClass = channelThumbFallbackClass(compact);
    const profile = compact ? 'compact' : (cls === 'channel-prop-thumb' ? 'inspector' : 'list');
    const hasMetaDims = !!getChannelThumbnailDimensions(item);
    const fallbackData = channelThumbErrorData(item, compact, profile, hasMetaDims);
    const boxStyle = channelThumbnailBoxStyle(item, profile);
    const lazyImageAttrs = cls === 'tg-message-thumb' ? ' loading="lazy" decoding="async"' : '';
    if (kind === 'image' && url) {
        return `<div class="${cls}"${boxStyle}><img src="${escapeHtml(String(url))}" alt="" draggable="false" ondragstart="return false;"${lazyImageAttrs}${fallbackData} onload="channelHandleThumbLoad(this)" onerror="channelHandleThumbError(this)"></div>`;
    }
    if (kind === 'video' && url) {
        return `<div class="${cls}"${boxStyle}><video src="${escapeHtml(String(url))}" muted playsinline preload="metadata" draggable="false" ondragstart="return false;" data-fallback-icon="${escapeHtml(fallbackIcon)}" data-fallback-class="${escapeHtml(fallbackClass)}" data-thumb-profile="${escapeHtml(profile)}" data-thumb-has-meta="${hasMetaDims ? '1' : '0'}" onloadedmetadata="channelHandleThumbVideoMeta(this)" onerror="channelHandleThumbVideoError(this)"></video></div>`;
    }

    return `<div class="${cls}"${boxStyle}><div class="${fallbackClass}">${escapeHtml(fallbackIcon)}</div></div>`;
}

function channelListThumbnailHTML(item) {
    if (!item || !item.has_media) {
        return '<div class="tg-message-thumb"><div class="tg-message-thumb-fallback">💬</div></div>';
    }
    return channelThumbnailHTML(item, 'tg-message-thumb', false);
}

function renderChannelSelect() {
    const sel = document.getElementById('channel-select');
    if (!sel) return;

    const channels = state.channel.channels || [];
    const prev = state.channel.selectedChatID;
    if (channels.length === 0) {
        sel.innerHTML = '<option value="">No channels available</option>';
        state.channel.selectedChatID = 0;
        return;
    }

    sel.innerHTML = channels
        .map(ch => `<option value="${ch.chat_id}">${escapeHtml(ch.title || String(ch.chat_id))}${ch.username ? ` (@${escapeHtml(ch.username)})` : ''}</option>`)
        .join('');

    const stillExists = channels.some(ch => ch.chat_id === prev);
    state.channel.selectedChatID = stillExists ? prev : channels[0].chat_id;
    sel.value = String(state.channel.selectedChatID);
}

function syncChannelFilterUI() {
    const media = document.getElementById('channel-filter-media');
    const text = document.getElementById('channel-filter-text');
    const empty = document.getElementById('channel-filter-empty');
    if (media) media.checked = !!state.channel.filters.media;
    if (text) text.checked = !!state.channel.filters.text;
    if (empty) empty.checked = !!state.channel.filters.empty;

    const selected = [];
    if (state.channel.filters.media) selected.push('Media');
    if (state.channel.filters.text) selected.push('Text');
    if (state.channel.filters.empty) selected.push('Other');

    const toggle = document.getElementById('channel-filter-toggle');
    if (!toggle) return;
    if (selected.length === 0) {
        toggle.textContent = 'Message Types ▾';
    } else if (selected.length === 1) {
        toggle.textContent = `${selected[0]} Only ▾`;
    } else {
        toggle.textContent = `${selected.join(' + ')} ▾`;
    }
}

function applyChannelFiltersFromUI() {
    const media = !!document.getElementById('channel-filter-media')?.checked;
    const text = !!document.getElementById('channel-filter-text')?.checked;
    const empty = !!document.getElementById('channel-filter-empty')?.checked;

    if (!media && !text && !empty) {
        state.channel.filters.media = true;
        state.channel.filters.text = false;
        state.channel.filters.empty = false;
    } else {
        state.channel.filters.media = media;
        state.channel.filters.text = text;
        state.channel.filters.empty = empty;
    }

    syncChannelFilterUI();
    renderChannelItems();
    renderChannelInspector();

    const total = (state.channel.items || []).length;
    const shown = (state.channel.filteredItems || []).length;
    setChannelStatusLine(`Loaded ${total} message(s), showing ${shown}.`);
}

function positionChannelPopup(menu, anchor, mode = 'below-right') {
    if (!menu || !anchor) return;

    const margin = 8;
    menu.style.position = 'fixed';
    menu.style.left = '-9999px';
    menu.style.top = '-9999px';
    menu.style.right = 'auto';

    const anchorRect = anchor.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    let left = 0;
    let top = 0;

    if (mode === 'side') {
        left = anchorRect.right + 6;
        top = anchorRect.top;
        if (left + menuRect.width > window.innerWidth - margin) {
            left = anchorRect.left - menuRect.width - 6;
        }
    } else {
        left = anchorRect.right - menuRect.width;
        top = anchorRect.bottom + 6;
    }

    left = Math.max(margin, Math.min(left, window.innerWidth - menuRect.width - margin));

    if (top + menuRect.height > window.innerHeight - margin) {
        const topAbove = anchorRect.top - menuRect.height - 6;
        top = topAbove >= margin ? topAbove : window.innerHeight - menuRect.height - margin;
    }
    top = Math.max(margin, top);

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
}

function repositionOpenChannelMenus() {
    const filterMenu = document.getElementById('channel-filter-menu');
    if (filterMenu && !filterMenu.classList.contains('hidden')) {
        positionChannelPopup(filterMenu, document.getElementById('channel-filter-toggle'), 'below-right');
    }

    const optionsMenu = document.getElementById('channel-options-menu');
    if (optionsMenu && !optionsMenu.classList.contains('hidden')) {
        positionChannelPopup(optionsMenu, document.getElementById('channel-options-toggle'), 'below-right');
    }

    const miscMenu = document.getElementById('channel-options-misc-submenu');
    if (miscMenu && !miscMenu.classList.contains('hidden')) {
        positionChannelPopup(miscMenu, document.getElementById('channel-options-misc-submenu-wrap'), 'side');
    }
}

function toggleChannelFilterMenu() {
    const menu = document.getElementById('channel-filter-menu');
    if (!menu) return;

    if (menu.classList.contains('hidden')) {
        menu.classList.remove('hidden');
        positionChannelPopup(menu, document.getElementById('channel-filter-toggle'), 'below-right');
        return;
    }
    menu.classList.add('hidden');
}

function closeChannelFilterMenu() {
    const menu = document.getElementById('channel-filter-menu');
    if (!menu) return;
    menu.classList.add('hidden');
}

function toggleChannelOptionsMenu() {
    const menu = document.getElementById('channel-options-menu');
    if (!menu) return;

    if (menu.classList.contains('hidden')) {
        menu.classList.remove('hidden');
        positionChannelPopup(menu, document.getElementById('channel-options-toggle'), 'below-right');
        return;
    }

    menu.classList.add('hidden');
    closeChannelMiscSubmenu();
}

function closeChannelOptionsMenu() {
    const menu = document.getElementById('channel-options-menu');
    if (!menu) return;
    menu.classList.add('hidden');
    closeChannelMiscSubmenu();
}

function toggleChannelMiscSubmenu(event) {
    event?.stopPropagation();
    const menu = document.getElementById('channel-options-misc-submenu');
    if (!menu) return;

    if (menu.classList.contains('hidden')) {
        menu.classList.remove('hidden');
        positionChannelPopup(menu, document.getElementById('channel-options-misc-submenu-wrap'), 'side');
        return;
    }

    menu.classList.add('hidden');
}

function closeChannelMiscSubmenu() {
    const menu = document.getElementById('channel-options-misc-submenu');
    if (!menu) return;
    menu.classList.add('hidden');
}

function channelBatchHasExtra(type) {
    return (state.channel.batch.extraRows || []).includes(type);
}

function channelBatchRemainingOptions() {
    const remaining = [];
    if (!channelBatchHasExtra('incremental')) remaining.push('incremental');
    if (!channelBatchHasExtra('position')) remaining.push('position');
    return remaining;
}

function channelBatchOptionLabel(type) {
    if (type === 'incremental') return 'Incremental integer';
    if (type === 'position') return 'Position';
    return type;
}

function normalizeChannelBatchInteger(value, fallback, minimum = 0) {
    const n = Number.parseInt(String(value || ''), 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(minimum, n);
}

function getChannelBatchPreviewKind(file) {
    const mime = String(file?.type || '').toLowerCase();
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    return 'generic';
}

function setChannelBatchFile(file) {
    const batch = state.channel.batch;
    if (batch.filePreviewURL) {
        URL.revokeObjectURL(batch.filePreviewURL);
        batch.filePreviewURL = '';
    }

    batch.file = file || null;
    batch.filePreviewKind = file ? getChannelBatchPreviewKind(file) : 'none';
    if (file && (batch.filePreviewKind === 'image' || batch.filePreviewKind === 'video')) {
        batch.filePreviewURL = URL.createObjectURL(file);
    }
}

function renderChannelBatchDropArea() {
    const content = document.getElementById('channel-batch-drop-content');
    if (!content) return;

    const batch = state.channel.batch;
    if (!batch.file) {
        content.innerHTML = `
            <div class="channel-batch-plus">+</div>
            <div class="channel-batch-drop-text">Drag file here or click to choose</div>
        `;
        return;
    }

    const fileName = escapeHtml(batch.file.name || 'file');
    if (batch.filePreviewKind === 'image' && batch.filePreviewURL) {
        content.innerHTML = `<img src="${escapeHtml(batch.filePreviewURL)}" alt="preview">`;
    } else if (batch.filePreviewKind === 'video' && batch.filePreviewURL) {
        content.innerHTML = `<video src="${escapeHtml(batch.filePreviewURL)}" muted playsinline preload="metadata"></video>`;
    } else {
        content.innerHTML = `
            <div class="channel-batch-plus">📄</div>
            <div class="channel-batch-drop-text">${fileName}</div>
        `;
    }
}

function renderChannelBatchFields() {
    const labelColumn = document.getElementById('channel-batch-label-column');
    const valueColumn = document.getElementById('channel-batch-value-column');
    if (!labelColumn || !valueColumn) return;

    const batch = state.channel.batch;
    const rows = ['caption', 'wait', 'instance', ...batch.extraRows];

    labelColumn.innerHTML = rows.map((row) => {
        if (row === 'caption') return '<div class="channel-batch-label-cell">Caption</div>';
        if (row === 'wait') return '<div class="channel-batch-label-cell">Wait time</div>';
        if (row === 'instance') return '<div class="channel-batch-label-cell">Instance</div>';
        return `<div class="channel-batch-label-cell">${channelBatchOptionLabel(row)}</div>`;
    }).join('');

    const remaining = channelBatchRemainingOptions();
    if (remaining.length > 0) {
        labelColumn.innerHTML += `
            <div class="channel-batch-add-wrap">
                <button type="button" class="channel-batch-add-btn" onclick="toggleChannelBatchAddMenu(event)">+</button>
                <div class="channel-batch-add-menu hidden" id="channel-batch-add-menu">
                    ${remaining.map((opt) => `<button type="button" onclick="addChannelBatchOption('${opt}')">${channelBatchOptionLabel(opt)}</button>`).join('')}
                </div>
            </div>
        `;
    }

    const baseCells = `
        <div class="channel-batch-value-cell"><input type="text" value="${escapeHtml(batch.caption)}" placeholder="Message caption" oninput="updateChannelBatchField('caption', this.value)"></div>
        <div class="channel-batch-value-cell"><input type="text" inputmode="numeric" value="${batch.waitTimeSec}" placeholder="Seconds" oninput="updateChannelBatchIntegerField('waitTimeSec', this, 0)"></div>
        <div class="channel-batch-value-cell"><input type="text" inputmode="numeric" value="${batch.instanceCount}" placeholder="Count" oninput="updateChannelBatchIntegerField('instanceCount', this, 1)"></div>
    `;

    const extraCells = batch.extraRows.map((row) => {
        if (row === 'incremental') {
            return `<div class="channel-batch-value-cell"><input type="text" inputmode="numeric" value="${batch.incrementalStart}" placeholder="Start integer" oninput="updateChannelBatchIntegerField('incrementalStart', this, 0)"></div>`;
        }
        if (row === 'position') {
            const modeButtonTitle = batch.positionMode === 'location' ? 'Location' : 'Integer';
            const valueEditor = batch.positionMode === 'location'
                ? `<button type="button" class="channel-batch-position-value-btn" onclick="toggleChannelBatchPositionLocation()">${batch.positionLocation === 'back' ? 'Back' : 'Front'}</button>`
                : `<input type="text" inputmode="numeric" value="${batch.positionInteger}" placeholder="Position" oninput="updateChannelBatchIntegerField('positionInteger', this, 0)">`;

            return `
                <div class="channel-batch-value-cell">
                    <div class="channel-batch-position-editor">
                        <div class="channel-batch-position-mode-wrap">
                            <button type="button" class="channel-batch-position-mode-btn" title="${modeButtonTitle}" onclick="toggleChannelBatchPositionModeMenu(event)">▾</button>
                            <div class="channel-batch-position-mode-menu hidden" id="channel-batch-position-mode-menu">
                                <button type="button" onclick="setChannelBatchPositionMode('location')">Location</button>
                                <button type="button" onclick="setChannelBatchPositionMode('integer')">Integer</button>
                            </div>
                        </div>
                        ${valueEditor}
                    </div>
                </div>
            `;
        }
        return '';
    }).join('');

    valueColumn.innerHTML = baseCells + extraCells;
}

function setChannelBatchSendMode(mode) {
    state.channel.batch.sendMode = mode === 'quick' ? 'quick' : 'raw';
    renderChannelBatchFunctionUI();
}

function renderChannelBatchSendMode() {
    const batch = state.channel.batch;
    const rawBtn = document.getElementById('channel-batch-mode-raw');
    const quickBtn = document.getElementById('channel-batch-mode-quick');
    if (rawBtn) rawBtn.classList.toggle('selected', batch.sendMode === 'raw');
    if (quickBtn) quickBtn.classList.toggle('selected', batch.sendMode === 'quick');
}

function applyChannelBatchCaptionTemplate(caption, indexNumber) {
    const batch = state.channel.batch;
    const baseText = String(caption || '');
    if (!channelBatchHasExtra('incremental')) return baseText;

    const num = normalizeChannelBatchInteger(batch.incrementalStart, 1, 0) + indexNumber;
    if (!channelBatchHasExtra('position')) {
        return `${baseText}${baseText ? ' ' : ''}${num}`;
    }

    if (batch.positionMode === 'integer') {
        const cut = Math.max(0, Math.min(baseText.length, normalizeChannelBatchInteger(batch.positionInteger, 0, 0)));
        return `${baseText.slice(0, cut)}${num}${baseText.slice(cut)}`;
    }

    if (batch.positionLocation === 'back') {
        return `${num}${baseText}`;
    }
    return `${baseText}${num}`;
}

function renderChannelBatchPreview() {
    const box = document.getElementById('channel-batch-result-content');
    if (!box) return;

    const batch = state.channel.batch;
    const count = normalizeChannelBatchInteger(batch.instanceCount, 1, 1);
    const wait = normalizeChannelBatchInteger(batch.waitTimeSec, 0, 0);
    const previewLines = [];
    const maxPreview = 16;

    for (let i = 0; i < Math.min(count, maxPreview); i++) {
        const caption = applyChannelBatchCaptionTemplate(batch.caption, i);
        previewLines.push(`${i + 1}. ${caption || '(empty caption)'}`);
    }

    const suffix = count > maxPreview ? `<div>... +${count - maxPreview} more</div>` : '';
    const fileInfo = batch.file ? `<div>File: ${escapeHtml(batch.file.name)} (${formatSize(batch.file.size || 0)})</div>` : '<div>File: none</div>';
    const modeLabel = batch.sendMode === 'quick' ? 'Quick way (with compression)' : 'Without compression';

    box.innerHTML = `
        ${fileInfo}
        <div>Send mode: ${modeLabel}</div>
        <div>Instance: ${count} | Wait: ${wait}s</div>
        <div style="margin-top:0.35rem">${previewLines.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}${suffix}</div>
    `;

    const sendBtn = document.getElementById('channel-batch-send-btn');
    if (sendBtn) {
        sendBtn.disabled = batch.sending;
        sendBtn.classList.toggle('channel-batch-send-running', !!batch.sending);
        sendBtn.textContent = batch.sending ? 'Sending...' : 'Send';
    }
}

function renderChannelBatchFunctionUI() {
    const fnItem = document.getElementById('channel-batch-fn-upload');
    if (fnItem) {
        fnItem.classList.toggle('selected', state.channel.batch.selectedFunction === 'batch_upload');
    }
    renderChannelBatchDropArea();
    renderChannelBatchSendMode();
    renderChannelBatchFields();
    renderChannelBatchPreview();
}

function selectChannelBatchFunction(functionName) {
    state.channel.batch.selectedFunction = functionName;
    renderChannelBatchFunctionUI();
}

function openChannelBatchFunctionModal() {
    closeChannelOptionsMenu();
    closeChannelMiscSubmenu();
    const modal = document.getElementById('channel-misc-modal');
    if (modal) modal.classList.add('active');
    renderChannelBatchFunctionUI();
}

function openChannelMiscModal() {
    openChannelBatchFunctionModal();
}

function closeChannelBatchAddMenu() {
    const menu = document.getElementById('channel-batch-add-menu');
    if (menu) menu.classList.add('hidden');
}

function toggleChannelBatchAddMenu(event) {
    event?.stopPropagation();
    const menu = document.getElementById('channel-batch-add-menu');
    if (!menu) return;
    menu.classList.toggle('hidden');
}

function addChannelBatchOption(type) {
    if (channelBatchHasExtra(type)) return;
    state.channel.batch.extraRows.push(type);
    closeChannelBatchAddMenu();
    renderChannelBatchFunctionUI();
}

function closeChannelBatchPositionModeMenu() {
    const menu = document.getElementById('channel-batch-position-mode-menu');
    if (menu) menu.classList.add('hidden');
}

function toggleChannelBatchPositionModeMenu(event) {
    event?.stopPropagation();
    const menu = document.getElementById('channel-batch-position-mode-menu');
    if (!menu) return;
    menu.classList.toggle('hidden');
}

function setChannelBatchPositionMode(mode) {
    state.channel.batch.positionMode = mode === 'integer' ? 'integer' : 'location';
    closeChannelBatchPositionModeMenu();
    renderChannelBatchFunctionUI();
}

function toggleChannelBatchPositionLocation() {
    state.channel.batch.positionLocation = state.channel.batch.positionLocation === 'front' ? 'back' : 'front';
    renderChannelBatchPreview();
    renderChannelBatchFields();
}

function updateChannelBatchField(fieldName, value) {
    state.channel.batch[fieldName] = String(value || '');
    renderChannelBatchPreview();
}

function updateChannelBatchIntegerField(fieldName, inputEl, min) {
    if (!inputEl) return;
    const cleaned = String(inputEl.value || '').replace(/[^0-9]/g, '');
    inputEl.value = cleaned;
    const fallback = fieldName === 'instanceCount' ? 1 : 0;
    state.channel.batch[fieldName] = normalizeChannelBatchInteger(cleaned, fallback, min);
    renderChannelBatchPreview();
}

function triggerChannelBatchFileInput() {
    document.getElementById('channel-batch-file-input')?.click();
}

function handleChannelBatchFileInput(event) {
    const file = event?.target?.files?.[0] || null;
    setChannelBatchFile(file);
    renderChannelBatchFunctionUI();
}

function channelBatchDragOver(event) {
    event.preventDefault();
    event.stopPropagation();
    const zone = document.getElementById('channel-batch-drop-area');
    if (zone) zone.classList.add('drag-over');
}

function channelBatchDragLeave(event) {
    event.preventDefault();
    event.stopPropagation();
    const zone = document.getElementById('channel-batch-drop-area');
    if (zone) zone.classList.remove('drag-over');
}

function channelBatchDrop(event) {
    event.preventDefault();
    event.stopPropagation();
    const zone = document.getElementById('channel-batch-drop-area');
    if (zone) zone.classList.remove('drag-over');
    const file = event?.dataTransfer?.files?.[0] || null;
    if (!file) return;
    setChannelBatchFile(file);
    const input = document.getElementById('channel-batch-file-input');
    if (input) input.value = '';
    renderChannelBatchFunctionUI();
}

async function channelBatchSleep(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

async function submitChannelBatchFunction() {
    if (!channelMutationsAllowed()) {
        showToast('Mutating actions are disabled in server config', true);
        return;
    }

    const chatID = getSelectedChannelChatID();
    if (!chatID) {
        showToast('Select a channel first', true);
        return;
    }

    const batch = state.channel.batch;
    const instanceCount = normalizeChannelBatchInteger(batch.instanceCount, 1, 1);
    const waitTimeSec = normalizeChannelBatchInteger(batch.waitTimeSec, 0, 0);

    if (batch.selectedFunction === 'batch_upload' && !batch.file) {
        showToast('Choose a file for Batch upload', true);
        return;
    }

    batch.sending = true;
    renderChannelBatchPreview();

    let successCount = 0;
    try {
        for (let i = 0; i < instanceCount; i++) {
            const caption = applyChannelBatchCaptionTemplate(batch.caption, i);
            if (batch.file) {
                const form = new FormData();
                form.append('chat_id', String(chatID));
                form.append('caption', caption);
                form.append('send_mode', batch.sendMode || 'raw');
                form.append('file_size', String(batch.file.size || 0));
                form.append('file', batch.file);
                await channelFetchJSON(`${API_BASE}/api/channel-browser/upload`, {
                    method: 'POST',
                    body: form,
                });
            } else {
                await channelFetchJSON(`${API_BASE}/api/channel-browser/send`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ chat_id: chatID, text: caption }),
                });
            }
            successCount += 1;
            if (waitTimeSec > 0 && i < instanceCount - 1) {
                await channelBatchSleep(waitTimeSec * 1000);
            }
        }

        showToast(`Batch sent: ${successCount} message(s)`);
        addConsoleLog(`Channel Browser: batch sent (${successCount} message(s))`, 'success');
        await loadChannelBrowserItems(false);
    } catch (e) {
        showToast(e.message || 'Batch send failed', true);
        addConsoleLog(`Channel Browser: batch failed (${e.message || e})`, 'error');
    } finally {
        batch.sending = false;
        renderChannelBatchPreview();
    }
}

function closeChannelMiscModal() {
    closeChannelBatchAddMenu();
    closeChannelBatchPositionModeMenu();
    const modal = document.getElementById('channel-misc-modal');
    if (modal) modal.classList.remove('active');
}

function getFilteredChannelItems() {
    const items = state.channel.items || [];
    const queries = state.channel.searchQueries || [];
    const caseSensitive = !!state.channel.caseSensitive;

    return items.filter((item) => {
        const typ = getChannelMessageType(item);
        const searchableRaw = `${getChannelCaption(item)} ${item.file_name || ''} ${item.mime_type || ''}`;
        const searchable = caseSensitive ? searchableRaw : searchableRaw.toLowerCase();

        if (queries.length > 0) {
            const matched = queries.some((q) => {
                const needle = caseSensitive ? q : q.toLowerCase();
                return searchable.includes(needle);
            });
            if (!matched) {
                return false;
            }
        }

        if (typ === 'media' && state.channel.filters.media) return true;
        if (typ === 'text' && state.channel.filters.text) return true;
        if (typ === 'empty' && state.channel.filters.empty) return true;
        return false;
    });
}

function channelClearSelection() {
    state.channel.selectedMessageIDs = [];
    state.channel.focusedMessageID = 0;
    state.channel.lastClickedIndex = -1;
    updateChannelActionButtons();
}

function getSelectedChannelMediaItems() {
    const selected = state.channel.selectedMessageIDs || [];
    return selected
        .map((id) => channelMessageByID(id))
        .filter((item) => !!item && !!item.has_media);
}

function updateChannelActionButtons() {
    const selectedMedia = getSelectedChannelMediaItems();
    const liveBtn = document.getElementById('channel-btn-livestream');
    const playlistBtn = document.getElementById('channel-btn-playlist');
    const playBtn = document.getElementById('channel-btn-play');

    if (liveBtn) liveBtn.disabled = selectedMedia.length !== 1;
    if (playlistBtn) playlistBtn.disabled = selectedMedia.length < 2;
    if (playBtn) playBtn.disabled = selectedMedia.length < 1;
}

function channelSelectAllFiltered() {
    const items = state.channel.filteredItems || [];
    state.channel.selectedMessageIDs = items.map((item) => item.message_id);
    state.channel.focusedMessageID = items.length > 0 ? items[0].message_id : 0;
    state.channel.lastClickedIndex = items.length > 0 ? 0 : -1;
    state.channel.suppressOutsideClearOnce = true;
    renderChannelItems();
    renderChannelInspector();
    updateChannelActionButtons();
}

function channelSelectMessage(messageID, clickedIndex, event) {
    const selected = state.channel.selectedMessageIDs || [];
    const items = state.channel.filteredItems || [];

    if (event?.shiftKey && state.channel.lastClickedIndex >= 0) {
        const start = Math.min(state.channel.lastClickedIndex, clickedIndex);
        const end = Math.max(state.channel.lastClickedIndex, clickedIndex);
        state.channel.selectedMessageIDs = [];
        for (let i = start; i <= end; i++) {
            const it = items[i];
            if (it) state.channel.selectedMessageIDs.push(it.message_id);
        }
        state.channel.focusedMessageID = messageID;
    } else if (event?.ctrlKey || event?.metaKey) {
        const idx = selected.indexOf(messageID);
        if (idx === -1) {
            selected.push(messageID);
        } else {
            selected.splice(idx, 1);
        }
        state.channel.selectedMessageIDs = selected;
        state.channel.focusedMessageID = messageID;
        state.channel.lastClickedIndex = clickedIndex;
    } else {
        state.channel.selectedMessageIDs = [messageID];
        state.channel.focusedMessageID = messageID;
        state.channel.lastClickedIndex = clickedIndex;
    }

    updateChannelActionButtons();
}

function channelHandleMessageClick(event, index) {
    const item = (state.channel.filteredItems || [])[index];
    if (!item) return;
    channelSelectMessage(item.message_id, index, event);
    state.channel.suppressOutsideClearOnce = true;
    closeChannelContextMenu();
    renderChannelItems();
    renderChannelInspector();
}

function channelNavigateSelection(direction, withShift) {
    const items = state.channel.filteredItems || [];
    if (items.length === 0) return;

    let currentIndex = items.findIndex((it) => it.message_id === state.channel.focusedMessageID);
    if (currentIndex < 0) currentIndex = 0;

    let nextIndex = currentIndex;
    if (direction === 'down') nextIndex = Math.min(items.length - 1, currentIndex + 1);
    if (direction === 'up') nextIndex = Math.max(0, currentIndex - 1);

    const nextItem = items[nextIndex];
    if (!nextItem) return;

    if (withShift && state.channel.lastClickedIndex >= 0) {
        const start = Math.min(state.channel.lastClickedIndex, nextIndex);
        const end = Math.max(state.channel.lastClickedIndex, nextIndex);
        state.channel.selectedMessageIDs = [];
        for (let i = start; i <= end; i++) {
            state.channel.selectedMessageIDs.push(items[i].message_id);
        }
        state.channel.focusedMessageID = nextItem.message_id;
    } else {
        state.channel.selectedMessageIDs = [nextItem.message_id];
        state.channel.focusedMessageID = nextItem.message_id;
        state.channel.lastClickedIndex = nextIndex;
    }

    renderChannelItems();
    renderChannelInspector();
    const node = document.querySelector(`#channel-items [data-message-id="${nextItem.message_id}"]`);
    if (node) node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function renderChannelMessageCardActions(item, selected) {
    if (!selected) return '';

    const mutateAllowed = channelMutationsAllowed();
    const mutateDisabled = mutateAllowed ? '' : 'disabled';
    const id = Number(item.message_id || 0);

    const mediaActions = item.has_media
        ? `
            <button class="btn btn-secondary btn-small" onclick="event.stopPropagation(); channelInspectorOpen(${id});">Open</button>
            <button class="btn btn-primary btn-small" onclick="event.stopPropagation(); channelInspectorDownload(${id});">Download</button>
        `
        : '';

    return `
        <div class="tg-message-inline-actions tg-message-inline-actions-right" onclick="event.stopPropagation();">
            ${mediaActions}
            <button class="btn btn-secondary btn-small" onclick="event.stopPropagation(); channelPrimeComment(${id});" ${mutateDisabled}>Comment</button>
            <button class="btn btn-secondary btn-small" onclick="event.stopPropagation(); channelPrimeReply(${id});" ${mutateDisabled}>Reply</button>
            <button class="btn btn-secondary btn-small" onclick="event.stopPropagation(); channelPrimeEdit(${id});" ${mutateDisabled}>Edit</button>
            <button class="btn btn-danger btn-small" onclick="event.stopPropagation(); channelDeleteByMessageID(${id});" ${mutateDisabled}>Delete</button>
        </div>
    `;
}

function renderChannelItems() {
    const feed = document.getElementById('channel-items');
    if (!feed) return;

    const filtered = getFilteredChannelItems();
    state.channel.filteredItems = filtered;
    const pendingUploadsHTML = renderChannelPendingUploadCards();

    if (filtered.length === 0) {
        const hasAny = (state.channel.items || []).length > 0;
        const emptyHTML = hasAny
            ? '<div class="empty-state"><h3>No messages match selected filters</h3><p>Open Message Types and enable more categories.</p></div>'
            : '<div class="empty-state"><h3>No messages found</h3><p>Try another channel or search query.</p></div>';
        feed.innerHTML = `${pendingUploadsHTML}${emptyHTML}`;
        updateChannelActionButtons();
        return;
    }

    const itemsHTML = filtered.map((item, idx) => {
        const caption = getChannelCaption(item);
        const selected = state.channel.selectedMessageIDs.includes(item.message_id);
        const focused = state.channel.focusedMessageID === item.message_id;
        const selectionIndex = state.channel.selectedMessageIDs.indexOf(item.message_id);
        const classes = ['tg-message-card'];
        if (selected) classes.push('selected');
        if (focused) classes.push('focused');
        const badge = state.channel.selectedMessageIDs.length > 1 && selected
            ? `<div class="tg-message-selection-badge">${selectionIndex + 1}</div>`
            : '';
        const thumb = channelListThumbnailHTML(item);
        const uploadState = state.channel.editUploadProgress[String(item.message_id)];
        const uploadPercent = Number(uploadState?.percent);
        let uploadDetail = '';
        if (Number.isFinite(Number(uploadState?.uploaded)) && Number(uploadState.uploaded) > 0) {
            if (Number.isFinite(Number(uploadState?.total)) && Number(uploadState.total) > 0) {
                uploadDetail = `${formatSize(Number(uploadState.uploaded))} / ${formatSize(Number(uploadState.total))}`;
            } else {
                uploadDetail = formatSize(Number(uploadState.uploaded));
            }
        }

        const uploadStatus = String(uploadState?.status || 'uploading');
        const uploadLabel = uploadStatus === 'queued'
            ? 'Edit upload queued'
            : uploadStatus === 'failed'
                ? `Edit upload failed: ${uploadState?.error || 'unknown error'}`
                : `Editing upload: ${Math.max(0, Math.min(100, Math.round(uploadPercent)))}%`;
        const canCancelUpload = (uploadStatus === 'queued' || uploadStatus === 'uploading') && Number(uploadState?.taskID || 0) > 0;
        const uploadAction = canCancelUpload
            ? `<button class="tg-upload-cancel-btn" onclick="event.stopPropagation(); cancelChannelUploadTask(${Number(uploadState.taskID)});">Cancel</button>`
            : '';
        const uploadLine = Number.isFinite(uploadPercent)
            ? `<div class="tg-message-upload-progress"><span>${escapeHtml(uploadLabel)}</span>${uploadAction}${uploadDetail ? `<div class="tg-message-upload-popover">${escapeHtml(uploadDetail)}</div>` : ''}</div>`
            : '';

        const inlineActions = renderChannelMessageCardActions(item, selected);

        return `
            <article class="${classes.join(' ')}" data-message-id="${item.message_id}" onclick="channelHandleMessageClick(event, ${idx})">
                ${badge}
                ${thumb}
                <div class="tg-message-main">
                    <div class="tg-message-content">
                        <div class="tg-message-caption">${escapeHtml(String(caption))}</div>
                        ${uploadLine}
                    </div>
                    ${inlineActions}
                </div>
            </article>
        `;
    }).join('');

    feed.innerHTML = `${pendingUploadsHTML}${itemsHTML}`;

    updateChannelActionButtons();
}

function renderChannelInspector() {
    const empty = document.querySelector('#channel-inspector .channel-inspector-empty');
    const content = document.getElementById('channel-inspector-content');
    if (!empty || !content) return;

    const selectedIDs = state.channel.selectedMessageIDs || [];
    if (selectedIDs.length === 0) {
        empty.style.display = 'block';
        content.classList.add('hidden');
        content.innerHTML = '';
        return;
    }

    const selectedItems = selectedIDs
        .map((id) => channelMessageByID(id))
        .filter(Boolean);
    if (selectedItems.length === 0) {
        empty.style.display = 'block';
        content.classList.add('hidden');
        content.innerHTML = '';
        return;
    }

    empty.style.display = 'none';
    content.classList.remove('hidden');

    if (selectedItems.length > 1) {
        const totalBytes = selectedItems.reduce((acc, it) => acc + Number(it.file_size || 0), 0);
        const idList = selectedItems.slice(0, 14).map((it) => `#${it.message_id}`).join(', ');
        const more = selectedItems.length > 14 ? ` ... +${selectedItems.length - 14} more` : '';
        content.innerHTML = `
            <h4>Multiple Selection</h4>
            <div class="channel-prop-row"><div class="channel-prop-key">Messages Selected</div><div class="channel-prop-value">${selectedItems.length}</div></div>
            <div class="channel-prop-row"><div class="channel-prop-key">Total Size</div><div class="channel-prop-value">${formatSize(totalBytes)}</div></div>
            <div class="channel-prop-row"><div class="channel-prop-key">Message IDs</div><div class="channel-prop-value">${escapeHtml(idList + more)}</div></div>
        `;
        return;
    }

    const item = selectedItems[0];
    const caption = getChannelCaption(item);
    const ts = item.date_unix ? new Date(item.date_unix * 1000).toLocaleString() : 'Unknown';
    const mime = item.mime_type || 'message';
    const text = (item.text || '').trim();
    const fileName = item.file_name || '-';
    const thumb = item.has_media
        ? channelThumbnailHTML(item, 'channel-prop-thumb')
        : '<div class="channel-prop-thumb" style="display:flex;align-items:center;justify-content:center;color:var(--text-muted);">No media</div>';

    content.innerHTML = `
        <h4>Message Properties</h4>
        <div class="channel-prop-row">${thumb}</div>
        <div class="channel-prop-row"><div class="channel-prop-key">Caption</div><div class="channel-prop-value">${escapeHtml(caption)}</div></div>
        <div class="channel-prop-row"><div class="channel-prop-key">Message ID</div><div class="channel-prop-value">#${item.message_id}</div></div>
        <div class="channel-prop-row"><div class="channel-prop-key">Date</div><div class="channel-prop-value">${escapeHtml(ts)}</div></div>
        <div class="channel-prop-row"><div class="channel-prop-key">File Name</div><div class="channel-prop-value">${escapeHtml(fileName)}</div></div>
        <div class="channel-prop-row"><div class="channel-prop-key">Type</div><div class="channel-prop-value">${escapeHtml(mime)}</div></div>
        <div class="channel-prop-row"><div class="channel-prop-key">Size</div><div class="channel-prop-value">${item.has_media ? formatSize(item.file_size || 0) : '-'}</div></div>
        <div class="channel-prop-row"><div class="channel-prop-key">Text</div><div class="channel-prop-value">${escapeHtml(text || '-')}</div></div>
        <div class="channel-prop-row"><div class="channel-prop-key">Actions</div><div class="channel-prop-value">Use the selected message card buttons in the feed.</div></div>
    `;
}

function openChannelItemInDiscreteWindow(item) {
    if (!item || !item.has_media) return;

    const streamURL = getChannelStreamURL(item);
    if (!streamURL) return;

    const windowTitle = sanitizeChannelWindowTitle(getChannelCaption(item) || item.file_name || `Message ${Number(item.message_id || 0)}`);
    const windowToken = (sanitizeChannelURLFileName(windowTitle) || `message-${Number(item.message_id || 0)}`).slice(0, 64);
    const uniqueWindowName = `channel_media_${windowToken}_${Date.now()}_${Math.floor(Math.random() * 1000000)}`;
    const features = 'popup=yes,width=1100,height=720,left=140,top=90,resizable=yes,scrollbars=yes';
    let openedWindow = null;
    try {
        openedWindow = window.open(streamURL, uniqueWindowName, features);
    } catch {
        openedWindow = null;
    }
    if (!openedWindow) {
        showToast(`Unable to open: ${getChannelCaptionForToast(item)}`, true);
        return;
    }

    const applyWindowTitle = () => {
        try {
            if (openedWindow && openedWindow.document) {
                openedWindow.document.title = windowTitle;
            }
        } catch {
            // Best effort only. Some browser contexts may not allow title mutation.
        }
    };
    applyWindowTitle();
    setTimeout(applyWindowTitle, 120);
    setTimeout(applyWindowTitle, 650);

    if (openedWindow && typeof openedWindow.focus === 'function') {
        openedWindow.focus();
    }
    showToast(`Opened: ${getChannelCaptionForToast(item)}`);
}

function channelInspectorOpen(messageID) {
    const item = channelMessageByID(messageID);
    if (!item || !item.has_media) return;
    openChannelItemInDiscreteWindow(item);
}

function channelInspectorDownload(messageID) {
    const item = channelMessageByID(messageID);
    if (!item || !item.has_media) return;
    const url = getChannelDownloadURL(item);
    window.open(url, '_blank');
    showToast(`Item downloaded: ${getChannelCaption(item)}`);
}

function openChannelContextMenu(event, index) {
    event.preventDefault();
    const message = (state.channel.filteredItems || [])[index];
    if (!message) return;

    if (!state.channel.selectedMessageIDs.includes(message.message_id)) {
        channelSelectMessage(message.message_id, index, { ctrlKey: false, shiftKey: false });
        renderChannelItems();
        renderChannelInspector();
    }

    state.channel.contextMessage = message;
    const menu = document.getElementById('channel-context-menu');
    if (!menu) return;

    const canMutate = channelMutationsAllowed();
    const commentBtn = document.getElementById('channel-context-comment');
    const replyBtn = document.getElementById('channel-context-reply');
    const editBtn = document.getElementById('channel-context-edit');
    const deleteBtn = document.getElementById('channel-context-delete');

    if (commentBtn) commentBtn.disabled = !canMutate;
    if (replyBtn) replyBtn.disabled = !canMutate;
    if (editBtn) editBtn.disabled = !canMutate;
    if (deleteBtn) deleteBtn.disabled = !canMutate;

    menu.classList.remove('hidden');
    const menuRect = menu.getBoundingClientRect();
    const maxLeft = window.innerWidth - menuRect.width - 8;
    const maxTop = window.innerHeight - menuRect.height - 8;
    menu.style.left = `${Math.max(8, Math.min(event.clientX, maxLeft))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, maxTop))}px`;
}

function closeChannelContextMenu() {
    const menu = document.getElementById('channel-context-menu');
    if (!menu) return;
    menu.classList.add('hidden');
}

function channelContextReply() {
    const message = state.channel.contextMessage;
    if (!message) return;
    channelPrimeReply(message.message_id);
    closeChannelContextMenu();
}

function channelContextComment() {
    const message = state.channel.contextMessage;
    if (!message) return;
    channelPrimeComment(message.message_id);
    closeChannelContextMenu();
}

function channelContextEdit() {
    const message = state.channel.contextMessage;
    if (!message) return;
    channelPrimeEdit(message.message_id, (message.text || '').trim());
    closeChannelContextMenu();
}

function channelContextDelete() {
    const message = state.channel.contextMessage;
    if (!message) return;
    closeChannelContextMenu();
    channelDeleteByMessageID(message.message_id);
}

function channelPrimeReply(messageID) {
    if (!channelMutationsAllowed()) {
        showToast('Mutating actions are disabled in server config', true);
        return;
    }
    const message = channelMessageByID(Number(messageID || 0));
    state.channel.compose.mode = 'reply';
    state.channel.compose.messageID = Number(messageID || 0);
    state.channel.compose.messageSnapshot = message;
    updateChannelComposerUI();
    document.getElementById('channel-compose-input')?.focus();
}

function channelPrimeComment(messageID) {
    if (!channelMutationsAllowed()) {
        showToast('Mutating actions are disabled in server config', true);
        return;
    }
    const message = channelMessageByID(Number(messageID || 0));
    state.channel.compose.mode = 'comment';
    state.channel.compose.messageID = Number(messageID || 0);
    state.channel.compose.messageSnapshot = message;
    updateChannelComposerUI();
    document.getElementById('channel-compose-input')?.focus();
}

function channelPrimeEdit(messageID, text) {
    if (!channelMutationsAllowed()) {
        showToast('Mutating actions are disabled in server config', true);
        return;
    }
    const message = channelMessageByID(Number(messageID || 0));
    state.channel.compose.mode = 'edit';
    state.channel.compose.messageID = Number(messageID || 0);
    state.channel.compose.messageSnapshot = message;
    const input = document.getElementById('channel-compose-input');
    const sourceText = text !== undefined ? text : ((message?.text || '').trim());
    if (input) {
        input.value = sourceText || '';
        input.focus();
    }
    updateChannelComposerUI();
}

function channelCancelComposeMode() {
    state.channel.compose.mode = 'send';
    state.channel.compose.messageID = 0;
    state.channel.compose.messageSnapshot = null;
    updateChannelComposerUI();
}

function updateChannelComposerUI() {
    const modeBar = document.getElementById('channel-compose-mode');
    const submit = document.getElementById('channel-compose-submit');
    const input = document.getElementById('channel-compose-input');
    if (!modeBar || !submit || !input) return;

    const mode = state.channel.compose.mode;
    if (mode === 'comment' && state.channel.compose.messageID > 0) {
        const snapshot = state.channel.compose.messageSnapshot || channelMessageByID(state.channel.compose.messageID);
        const caption = escapeHtml(String(getChannelCaption(snapshot) || `Message #${state.channel.compose.messageID}`));
        const preview = snapshot && snapshot.has_media
            ? channelThumbnailHTML(snapshot, 'channel-compose-preview', true)
            : '<div class="channel-compose-preview"><div class="channel-compose-preview-fallback">💬</div></div>';
        modeBar.innerHTML = `${preview}<div class="channel-compose-meta"><div class="channel-compose-meta-title">Commenting on post #${state.channel.compose.messageID}</div><div class="channel-compose-meta-caption">${caption}</div></div><button type="button" onclick="channelCancelComposeMode()">Cancel</button>`;
        modeBar.classList.remove('hidden');
        submit.textContent = 'Comment';
        input.placeholder = 'Write a comment...';
    } else if (mode === 'reply' && state.channel.compose.messageID > 0) {
        const snapshot = state.channel.compose.messageSnapshot || channelMessageByID(state.channel.compose.messageID);
        const caption = escapeHtml(String(getChannelCaption(snapshot) || `Message #${state.channel.compose.messageID}`));
        const preview = snapshot && snapshot.has_media
            ? channelThumbnailHTML(snapshot, 'channel-compose-preview', true)
            : '<div class="channel-compose-preview"><div class="channel-compose-preview-fallback">💬</div></div>';
        modeBar.innerHTML = `${preview}<div class="channel-compose-meta"><div class="channel-compose-meta-title">Replying to #${state.channel.compose.messageID}</div><div class="channel-compose-meta-caption">${caption}</div></div><button type="button" onclick="channelCancelComposeMode()">Cancel</button>`;
        modeBar.classList.remove('hidden');
        submit.textContent = 'Reply';
        input.placeholder = 'Write a reply...';
    } else if (mode === 'edit' && state.channel.compose.messageID > 0) {
        const snapshot = state.channel.compose.messageSnapshot || channelMessageByID(state.channel.compose.messageID);
        const caption = escapeHtml(String(getChannelCaption(snapshot) || `Message #${state.channel.compose.messageID}`));
        const preview = snapshot && snapshot.has_media
            ? channelThumbnailHTML(snapshot, 'channel-compose-preview', true)
            : '<div class="channel-compose-preview"><div class="channel-compose-preview-fallback">✎</div></div>';
        modeBar.innerHTML = `${preview}<div class="channel-compose-meta"><div class="channel-compose-meta-title">Editing #${state.channel.compose.messageID}</div><div class="channel-compose-meta-caption">${caption}</div></div><button type="button" onclick="channelCancelComposeMode()">Cancel</button>`;
        modeBar.classList.remove('hidden');
        submit.textContent = 'Save';
        input.placeholder = 'Edit message...';
    } else {
        modeBar.textContent = '';
        modeBar.classList.add('hidden');
        submit.textContent = 'Send';
        input.placeholder = 'Write a message...';
    }
}

async function channelDeleteMessages(messageIDs) {
    if (!channelMutationsAllowed()) {
        showToast('Mutating actions are disabled in server config', true);
        return;
    }

    const chatID = getSelectedChannelChatID();
    const ids = Array.from(new Set((messageIDs || []).map((id) => Number(id)).filter((id) => id > 0)));
    if (!chatID || ids.length === 0) return;

    if (!confirm(`Delete ${ids.length} message(s)? This cannot be undone.`)) {
        return;
    }

    let deleted = 0;
    for (const id of ids) {
        try {
            await channelFetchJSON(`${API_BASE}/api/channel-browser/delete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: chatID, message_id: id }),
            });
            deleted += 1;
        } catch (e) {
            addConsoleLog(`Channel Browser: failed deleting #${id}: ${e.message || e}`, 'warning');
        }
    }

    if (deleted > 0) {
        showToast(`Deleted ${deleted} message(s)`);
        await loadChannelBrowserItems(false);
    }
}

async function channelSubmitCompose() {
    if (!channelMutationsAllowed()) {
        showToast('Mutating actions are disabled in server config', true);
        return;
    }

    const chatID = getSelectedChannelChatID();
    const input = document.getElementById('channel-compose-input');
    const text = (input?.value || '').trim();
    if (!chatID) {
        showToast('Select a channel first', true);
        return;
    }
    if (!text) {
        showToast('Type a message first', true);
        return;
    }

    const mode = state.channel.compose.mode;
    const target = state.channel.compose.messageID;
    const targetCaption = getChannelCaptionForToast(target);

    try {
        if (mode === 'comment' && target > 0) {
            await channelFetchJSON(`${API_BASE}/api/channel-browser/comment`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: chatID, message_id: target, text }),
            });
            showToast(`Comment posted for: ${targetCaption}`);
            addConsoleLog(`Channel Browser: comment posted for #${target}`, 'success');
        } else if (mode === 'reply' && target > 0) {
            await channelFetchJSON(`${API_BASE}/api/channel-browser/reply`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: chatID, text, reply_to: target }),
            });
            showToast(`Replied to: ${targetCaption}`);
            addConsoleLog(`Channel Browser: reply sent to #${target}`, 'success');
        } else if (mode === 'edit' && target > 0) {
            await channelFetchJSON(`${API_BASE}/api/channel-browser/edit`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: chatID, message_id: target, text }),
            });
            showToast(`Updated: ${targetCaption}`);
            addConsoleLog(`Channel Browser: message #${target} edited`, 'success');
        } else {
            await channelFetchJSON(`${API_BASE}/api/channel-browser/send`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: chatID, text }),
            });
            showToast('Message sent');
            addConsoleLog('Channel Browser: message sent', 'success');
        }

        if (input) input.value = '';
        channelCancelComposeMode();
        await loadChannelBrowserItems(false);
    } catch (e) {
        showToast(e.message || 'Action failed', true);
    }
}

async function channelDeleteByMessageID(messageID) {
    if (!channelMutationsAllowed()) {
        showToast('Mutating actions are disabled in server config', true);
        return;
    }

    const chatID = getSelectedChannelChatID();
    if (!chatID || !messageID) {
        showToast('Invalid channel/message selection', true);
        return;
    }
    if (!confirm(`Delete message #${messageID}? This cannot be undone.`)) {
        return;
    }

    try {
        await channelFetchJSON(`${API_BASE}/api/channel-browser/delete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatID, message_id: messageID }),
        });
        showToast('Message deleted');
        addConsoleLog(`Channel Browser: message #${messageID} deleted`, 'warning');
        await loadChannelBrowserItems(false);
    } catch (e) {
        showToast(e.message || 'Delete failed', true);
    }
}

function showChannelDropOverlay(show) {
    const zone = document.getElementById('channel-drop-zone');
    if (!zone) return;
    zone.classList.toggle('hidden', !show);
    if (!show) {
        setChannelDropTargetMode('raw');
    }
}

function setChannelDropTargetMode(mode) {
    const normalized = mode === 'quick' ? 'quick' : 'raw';
    state.channel.dragTargetMode = normalized;

    const raw = document.getElementById('channel-drop-target-raw');
    const quick = document.getElementById('channel-drop-target-quick');
    if (raw) raw.classList.toggle('active', normalized === 'raw');
    if (quick) quick.classList.toggle('active', normalized === 'quick');
}

function updateChannelDropTargetModeByPointer(clientY) {
    const grid = document.getElementById('channel-drop-zone-grid');
    if (!grid) {
        setChannelDropTargetMode('raw');
        return;
    }
    const rect = grid.getBoundingClientRect();
    const mode = clientY > (rect.top + rect.height / 2) ? 'quick' : 'raw';
    setChannelDropTargetMode(mode);
}

function channelDragHasFiles(dataTransfer) {
    if (!dataTransfer) return false;
    return Array.from(dataTransfer.types || []).includes('Files');
}

function channelPageIsActive() {
    const page = document.getElementById('page-channel');
    return !!(page && page.classList.contains('active'));
}

function channelDropOverlayVisible() {
    const zone = document.getElementById('channel-drop-zone');
    return !!(zone && !zone.classList.contains('hidden'));
}

function channelDragWithinDropOverlay(clientX, clientY) {
    const zone = document.getElementById('channel-drop-zone');
    if (!zone || zone.classList.contains('hidden')) return false;
    const rect = zone.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

function channelShouldAllowFileDrop(clientX, clientY) {
    if (!channelPageIsActive()) return false;
    return channelDragWithinDropBoundary(clientX, clientY);
}

function channelDragWithinDropBoundary(clientX, clientY) {
    const boundary = document.getElementById('channel-drop-boundary');
    if (!boundary) return false;
    const rect = boundary.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

function channelResetDropOverlay() {
    state.channel.dragDepth = 0;
    showChannelDropOverlay(false);
}

function handleGlobalFileDragCapture(e) {
    const hasFiles = channelDragHasFiles(e.dataTransfer);
    if (!hasFiles && !channelDropOverlayVisible()) return;

    const x = Number(e.clientX || 0);
    const y = Number(e.clientY || 0);
    const withinBoundary = channelShouldAllowFileDrop(x, y);

    if (!withinBoundary) {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
        channelResetDropOverlay();
        return;
    }

    // Prevent browser navigation/opening local files while drag is inside allowed boundary.
    e.preventDefault();
    if (e.type === 'dragover' && e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
        return;
    }

    if (e.type === 'drop' && !channelDragWithinDropOverlay(x, y)) {
        e.stopPropagation();
        channelResetDropOverlay();
    }
}

function setPendingUploadSendMode(mode) {
    state.channel.pendingUploadSendMode = mode === 'quick' ? 'quick' : 'raw';
    const rawBtn = document.getElementById('channel-upload-mode-raw');
    const quickBtn = document.getElementById('channel-upload-mode-quick');
    if (rawBtn) rawBtn.classList.toggle('selected', state.channel.pendingUploadSendMode === 'raw');
    if (quickBtn) quickBtn.classList.toggle('selected', state.channel.pendingUploadSendMode === 'quick');
}

function setChannelUploadModalBusy(busy) {
    const submitBtn = document.getElementById('channel-upload-submit');
    const cancelBtn = document.getElementById('channel-upload-cancel');
    const captionInput = document.getElementById('channel-upload-caption-input');
    const rawBtn = document.getElementById('channel-upload-mode-raw');
    const quickBtn = document.getElementById('channel-upload-mode-quick');

    [submitBtn, cancelBtn, captionInput, rawBtn, quickBtn].forEach((el) => {
        if (el) el.disabled = !!busy;
    });
}

function setChannelUploadParallelMode(mode) {
    const normalized = mode === 'parallel2' ? 'parallel2' : 'queue';
    state.channel.uploadParallelMode = normalized;
    pumpChannelUploadQueue();
}

function getChannelUploadParallelLimit() {
    return state.channel.uploadParallelMode === 'parallel2' ? 2 : 1;
}

function nextChannelUploadTaskID() {
    const next = Number(state.channel.nextUploadTaskID || 1);
    state.channel.nextUploadTaskID = next + 1;
    return next;
}

function getChannelUploadTask(taskID) {
    return state.channel.uploadTasks[String(Number(taskID || 0))] || null;
}

function rememberChannelUploadTask(task) {
    if (!task) return;
    const key = String(Number(task.id || 0));
    if (!key || key === '0') return;
    state.channel.uploadTasks[key] = task;
    if (!state.channel.uploadTaskOrder.includes(task.id)) {
        state.channel.uploadTaskOrder.push(task.id);
    }
}

function discardChannelUploadTask(taskID) {
    const numeric = Number(taskID || 0);
    if (numeric <= 0) return;
    const key = String(numeric);
    if (key in state.channel.uploadTasks) {
        delete state.channel.uploadTasks[key];
    }
    state.channel.uploadTaskOrder = (state.channel.uploadTaskOrder || []).filter((id) => Number(id) !== numeric);
    state.channel.uploadQueue = (state.channel.uploadQueue || []).filter((id) => Number(id) !== numeric);
}

function setChannelEditUploadProgress(messageID, uploaded, total, taskID = 0, status = 'uploading', error = '') {
    const key = String(Number(messageID || 0));
    if (!key || key === '0') return;

    const uploadedValue = Math.max(0, Number(uploaded) || 0);
    const totalValue = Math.max(0, Number(total) || 0);
    const percent = totalValue > 0
        ? Math.max(0, Math.min(100, Math.round((uploadedValue / totalValue) * 100)))
        : 0;

    state.channel.editUploadProgress[key] = {
        uploaded: uploadedValue,
        total: totalValue,
        percent,
        taskID: Number(taskID || 0),
        status: String(status || 'uploading'),
        error: String(error || ''),
    };
    renderChannelItems();
}

function clearChannelEditUploadProgress(messageID) {
    const key = String(Number(messageID || 0));
    if (!key || key === '0') return;
    if (!(key in state.channel.editUploadProgress)) return;
    delete state.channel.editUploadProgress[key];
    renderChannelItems();
}

function formatChannelUploadTaskStatus(task) {
    if (!task) return 'Upload pending';
    if (task.status === 'queued') return 'Queued for upload';
    if (task.status === 'uploading') {
        const pct = Number.isFinite(Number(task.percent)) ? Math.max(0, Math.min(100, Math.round(Number(task.percent)))) : 0;
        return `Uploading: ${pct}%`;
    }
    if (task.status === 'failed') return `Upload failed: ${task.error || 'unknown error'}`;
    if (task.status === 'canceled') return 'Upload canceled';
    return 'Upload complete';
}

function renderChannelPendingUploadCards() {
    const tasks = (state.channel.uploadTaskOrder || [])
        .map((id) => getChannelUploadTask(id))
        .filter((task) => task && task.kind === 'new' && task.status !== 'completed');

    if (tasks.length === 0) return '';

    return tasks.map((task) => {
        const canCancel = task.status === 'queued' || task.status === 'uploading';
        const canDismiss = task.status === 'failed' || task.status === 'canceled';
        const actionButton = canCancel
            ? `<button class="tg-upload-cancel-btn" onclick="event.stopPropagation(); cancelChannelUploadTask(${task.id});">Cancel</button>`
            : (canDismiss
                ? `<button class="tg-upload-cancel-btn" onclick="event.stopPropagation(); dismissChannelUploadTask(${task.id});">Dismiss</button>`
                : '');

        const detail = task.caption
            ? `${escapeHtml(String(task.caption))}`
            : `${escapeHtml(String(task.fileName || 'file'))}`;

        return `
            <article class="tg-message-card tg-message-upload-task" data-upload-task-id="${task.id}">
                <div class="tg-message-thumb"><div class="tg-message-thumb-fallback">⇪</div></div>
                <div class="tg-message-main">
                    <div class="tg-message-content">
                        <div class="tg-message-caption">${detail}</div>
                        <div class="tg-message-upload-progress">
                            <span>${escapeHtml(formatChannelUploadTaskStatus(task))}</span>
                            ${actionButton}
                        </div>
                    </div>
                </div>
            </article>
        `;
    }).join('');
}

function dismissChannelUploadTask(taskID) {
    const task = getChannelUploadTask(taskID);
    if (!task) return;
    if (task.status === 'uploading') return;
    discardChannelUploadTask(taskID);
    renderChannelItems();
}

function cancelChannelUploadTask(taskID) {
    const task = getChannelUploadTask(taskID);
    if (!task) return;

    if (task.status === 'queued') {
        task.status = 'canceled';
        if (task.kind === 'edit' && task.messageID > 0) {
            clearChannelEditUploadProgress(task.messageID);
        }
        renderChannelItems();
        return;
    }

    if (task.status === 'failed' || task.status === 'canceled') {
        dismissChannelUploadTask(taskID);
        return;
    }

    if (task.status === 'uploading' && task.abortController) {
        try {
            task.abortController.abort();
        } catch {
            // Ignore abort errors.
        }
    }
}

function buildChannelUploadTask(file, options = {}) {
    const numericChatID = Number(options.chatID || 0);
    if (!file || numericChatID <= 0) return null;

    const isEdit = !!options.isEdit;
    const taskID = nextChannelUploadTaskID();
    return {
        id: taskID,
        kind: isEdit ? 'edit' : 'new',
        status: 'queued',
        percent: 0,
        uploaded: 0,
        total: Number(file.size || 0),
        error: '',
        abortController: null,
        chatID: numericChatID,
        messageID: Number(options.messageID || 0),
        caption: String(options.caption || ''),
        composeText: String(options.composeText || ''),
        sendMode: options.sendMode === 'quick' ? 'quick' : 'raw',
        file,
        fileName: String(file.name || 'file'),
    };
}

function queueChannelUploadTask(task) {
    if (!task) return;
    rememberChannelUploadTask(task);
    state.channel.uploadQueue.push(task.id);

    if (task.kind === 'edit' && task.messageID > 0) {
        setChannelEditUploadProgress(task.messageID, 0, task.total || 0, task.id, 'queued', '');
    }

    renderChannelItems();
    pumpChannelUploadQueue();
}

function queueChannelUploadTasks(tasks) {
    if (!Array.isArray(tasks) || tasks.length === 0) return;
    tasks.forEach((task) => queueChannelUploadTask(task));
}

async function runChannelUploadTask(taskID) {
    const task = getChannelUploadTask(taskID);
    if (!task || task.status !== 'queued') return;

    task.status = 'uploading';
    task.error = '';
    task.percent = 0;
    task.uploaded = 0;
    state.channel.activeUploadCount = Math.max(0, Number(state.channel.activeUploadCount || 0)) + 1;
    task.abortController = new AbortController();

    if (task.kind === 'edit' && task.messageID > 0) {
        setChannelEditUploadProgress(task.messageID, 0, task.total || 0, task.id, 'uploading', '');
    }
    renderChannelItems();

    let shouldReloadItems = false;
    try {
        if (task.kind === 'edit') {
            const editForm = new FormData();
            editForm.append('chat_id', String(task.chatID));
            editForm.append('message_id', String(task.messageID));
            editForm.append('send_mode', task.sendMode || 'raw');
            if (task.composeText) {
                editForm.append('text', task.composeText);
            } else if (task.caption) {
                editForm.append('text', task.caption);
            }
            editForm.append('file_size', String(task.total || 0));
            editForm.append('file', task.file);

            await channelPostFormWithUploadProgress(`${API_BASE}/api/channel-browser/edit`, editForm, (loaded, total) => {
                const totalBytes = Number(total) > 0 ? Number(total) : Number(task.total || 0);
                const uploadedBytes = Number(loaded) || 0;
                task.uploaded = uploadedBytes;
                task.total = totalBytes;
                task.percent = totalBytes > 0 ? (uploadedBytes / totalBytes) * 100 : 0;
                setChannelEditUploadProgress(task.messageID, uploadedBytes, totalBytes, task.id, 'uploading', '');
            }, task.abortController.signal);

            task.status = 'completed';
            task.percent = 100;
            shouldReloadItems = true;

            const composeInput = document.getElementById('channel-compose-input');
            if (composeInput) composeInput.value = '';
            channelCancelComposeMode();
            showToast(`Attachment updated for: ${getChannelCaptionForToast(task.messageID)} (${task.fileName || 'file'})`);
            addConsoleLog(`Channel Browser: message #${task.messageID} edited with uploaded attachment`, 'success');
        } else {
            const form = new FormData();
            form.append('chat_id', String(task.chatID));
            form.append('caption', task.caption || '');
            form.append('send_mode', task.sendMode || 'raw');
            form.append('file_size', String(task.total || 0));
            form.append('file', task.file);

            await channelPostFormWithUploadProgress(`${API_BASE}/api/channel-browser/upload`, form, (loaded, total) => {
                const totalBytes = Number(total) > 0 ? Number(total) : Number(task.total || 0);
                const uploadedBytes = Number(loaded) || 0;
                task.uploaded = uploadedBytes;
                task.total = totalBytes;
                task.percent = totalBytes > 0 ? (uploadedBytes / totalBytes) * 100 : 0;
                renderChannelItems();
            }, task.abortController.signal);

            task.status = 'completed';
            task.percent = 100;
            shouldReloadItems = true;
            showToast(`File uploaded: ${task.fileName || 'file'}`);
            addConsoleLog(`Channel Browser: uploaded ${task.fileName || 'file'}`, 'success');
        }
    } catch (e) {
        const msg = String(e?.message || 'Upload failed');
        const canceled = task.abortController?.signal?.aborted || /canceled|cancelled/i.test(msg);
        if (canceled) {
            task.status = 'canceled';
            task.error = '';
            addConsoleLog(`Channel Browser: upload canceled (${task.fileName || 'file'})`, 'warning');
        } else {
            task.status = 'failed';
            task.error = msg;
            showToast(msg, true);
            addConsoleLog(`Channel Browser: upload failed (${task.fileName || 'file'}) — ${msg}`, 'error');
        }
    } finally {
        task.abortController = null;
        state.channel.activeUploadCount = Math.max(0, Number(state.channel.activeUploadCount || 0) - 1);

        if (task.kind === 'edit' && task.messageID > 0) {
            if (task.status === 'failed') {
                setChannelEditUploadProgress(task.messageID, task.uploaded || 0, task.total || 0, task.id, 'failed', task.error || 'Upload failed');
            } else {
                clearChannelEditUploadProgress(task.messageID);
            }
        }

        if (task.status === 'completed' || task.status === 'canceled') {
            discardChannelUploadTask(task.id);
        }

        renderChannelItems();

        if (shouldReloadItems) {
            await loadChannelBrowserItems(false);
        }
        pumpChannelUploadQueue();
    }
}

function pumpChannelUploadQueue() {
    const limit = Math.max(1, getChannelUploadParallelLimit());
    while (state.channel.activeUploadCount < limit && state.channel.uploadQueue.length > 0) {
        const nextID = Number(state.channel.uploadQueue.shift() || 0);
        if (nextID <= 0) continue;
        const task = getChannelUploadTask(nextID);
        if (!task || task.status !== 'queued') {
            continue;
        }
        runChannelUploadTask(nextID);
    }
}

async function channelPostFormWithUploadProgress(url, form, onProgress, abortSignal) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', url, true);

        let settled = false;
        const finishReject = (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        };
        const finishResolve = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };

        const onAbort = () => {
            try {
                xhr.abort();
            } catch {
                // Ignore abort errors.
            }
        };

        if (abortSignal) {
            if (abortSignal.aborted) {
                finishReject(new Error('Upload canceled'));
                return;
            }
            abortSignal.addEventListener('abort', onAbort, { once: true });
        }

        xhr.upload.onprogress = (event) => {
            if (!event.lengthComputable || typeof onProgress !== 'function') return;
            onProgress(event.loaded, event.total);
        };

        xhr.onabort = () => {
            finishReject(new Error('Upload canceled'));
        };

        xhr.onerror = () => {
            finishReject(new Error('Network error while uploading'));
        };

        xhr.onload = () => {
            let data = {};
            const raw = xhr.responseText || '';
            if (raw) {
                try {
                    data = JSON.parse(raw);
                } catch {
                    data = {};
                }
            }
            if (xhr.status < 200 || xhr.status >= 300) {
                finishReject(new Error(data.error || `Request failed (${xhr.status})`));
                return;
            }
            finishResolve(data);
        };

        xhr.send(form);
    });
}

function openChannelUploadModal(file, sendMode = 'raw') {
    if (!file) return;
    if (!getSelectedChannelChatID()) {
        showToast('Select a channel before uploading', true);
        return;
    }

    if (state.channel.pendingUploadPreviewURL) {
        URL.revokeObjectURL(state.channel.pendingUploadPreviewURL);
        state.channel.pendingUploadPreviewURL = '';
    }

    state.channel.pendingUploadFile = file;
    setPendingUploadSendMode(sendMode);
    const previewWrap = document.getElementById('channel-upload-preview');
    const nameEl = document.getElementById('channel-upload-file-name');
    const captionInput = document.getElementById('channel-upload-caption-input');
    const titleEl = document.getElementById('channel-upload-title');
    const submitBtn = document.getElementById('channel-upload-submit');
    if (!previewWrap || !nameEl || !captionInput) return;

    const isEditMode = state.channel.compose.mode === 'edit' && state.channel.compose.messageID > 0;
    if (titleEl) {
        titleEl.textContent = isEditMode
            ? `Edit attachment for #${state.channel.compose.messageID}`
            : 'Upload to Channel';
    }
    if (submitBtn) {
        submitBtn.textContent = isEditMode ? 'Apply Edit' : 'Send';
    }

    const type = String(file.type || '').toLowerCase();
    if (type.startsWith('image/')) {
        const url = URL.createObjectURL(file);
        state.channel.pendingUploadPreviewURL = url;
        previewWrap.innerHTML = `<img src="${escapeHtml(url)}" alt="preview">`;
    } else if (type.startsWith('video/')) {
        const url = URL.createObjectURL(file);
        state.channel.pendingUploadPreviewURL = url;
        previewWrap.innerHTML = `<video src="${escapeHtml(url)}" muted playsinline preload="metadata"></video>`;
    } else {
        previewWrap.textContent = 'No thumbnail available for this file type';
    }

    nameEl.textContent = `${file.name} (${formatSize(file.size || 0)})`;
    if (isEditMode) {
        const composeInput = document.getElementById('channel-compose-input');
        const composeText = (composeInput?.value || '').trim();
        const fallbackText = (state.channel.compose.messageSnapshot?.text || '').trim();
        captionInput.value = composeText || fallbackText;
    } else {
        captionInput.value = '';
    }
    setChannelUploadModalBusy(false);
    document.getElementById('channel-upload-modal')?.classList.add('active');
}

function closeChannelUploadModal() {
    document.getElementById('channel-upload-modal')?.classList.remove('active');
    state.channel.pendingUploadFile = null;
    state.channel.pendingUploadSendMode = 'raw';
    if (state.channel.pendingUploadPreviewURL) {
        URL.revokeObjectURL(state.channel.pendingUploadPreviewURL);
        state.channel.pendingUploadPreviewURL = '';
    }
    const previewWrap = document.getElementById('channel-upload-preview');
    const nameEl = document.getElementById('channel-upload-file-name');
    const titleEl = document.getElementById('channel-upload-title');
    const submitBtn = document.getElementById('channel-upload-submit');
    setChannelUploadModalBusy(false);
    if (previewWrap) previewWrap.textContent = 'No preview';
    if (nameEl) nameEl.textContent = '';
    if (titleEl) titleEl.textContent = 'Upload to Channel';
    if (submitBtn) submitBtn.textContent = 'Send';
}

async function submitChannelUploadFromModal() {
    const file = state.channel.pendingUploadFile;
    const chatID = getSelectedChannelChatID();
    if (!file || !chatID) {
        showToast('Upload file/channel is missing', true);
        return;
    }

    const caption = (document.getElementById('channel-upload-caption-input')?.value || '').trim();
    const sendMode = state.channel.pendingUploadSendMode || 'raw';
    const isEditMode = state.channel.compose.mode === 'edit' && state.channel.compose.messageID > 0;

    try {
        if (isEditMode) {
            const targetMessageID = Number(state.channel.compose.messageID || 0);
            if (targetMessageID <= 0) {
                throw new Error('Invalid message selected for edit');
            }

            const composeInput = document.getElementById('channel-compose-input');
            const composeText = (composeInput?.value || '').trim();

            const task = buildChannelUploadTask(file, {
                chatID,
                isEdit: true,
                messageID: targetMessageID,
                caption,
                composeText,
                sendMode,
            });
            if (!task) {
                throw new Error('Failed to queue edit upload task');
            }
            closeChannelUploadModal();
            queueChannelUploadTask(task);
            showToast(`Queued attachment upload for: ${getChannelCaptionForToast(targetMessageID)}`);
            addConsoleLog(`Channel Browser: queued edit upload for #${targetMessageID}`, 'info');
        } else {
            const task = buildChannelUploadTask(file, {
                chatID,
                caption,
                sendMode,
            });
            if (!task) {
                throw new Error('Failed to queue upload task');
            }
            closeChannelUploadModal();
            queueChannelUploadTask(task);
            showToast(`Queued upload: ${file.name || 'file'}`);
            addConsoleLog(`Channel Browser: queued upload ${file.name || 'file'}`, 'info');
        }
    } catch (e) {
        showToast(e.message || 'Upload failed', true);
    }
}

function queueChannelDroppedFiles(files, sendMode = 'raw') {
    const list = Array.from(files || []).filter(Boolean);
    if (list.length === 0) return;

    const chatID = getSelectedChannelChatID();
    if (!chatID) {
        showToast('Select a channel before uploading', true);
        return;
    }

    if (list.length === 1) {
        openChannelUploadModal(list[0], sendMode);
        return;
    }

    const tasks = list
        .map((file) => buildChannelUploadTask(file, { chatID, sendMode }))
        .filter(Boolean);
    if (tasks.length === 0) return;

    queueChannelUploadTasks(tasks);
    const modeLabel = state.channel.uploadParallelMode === 'parallel2'
        ? 'parallel (2-at-once)'
        : 'queue (one-by-one)';
    showToast(`Queued ${tasks.length} files in ${modeLabel} mode`);
    addConsoleLog(`Channel Browser: queued ${tasks.length} dropped files (${modeLabel})`, 'info');
}

function handleChannelDragEnter(e) {
    if (!channelDragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const x = Number(e.clientX || 0);
    const y = Number(e.clientY || 0);
    if (!channelShouldAllowFileDrop(x, y)) {
        channelResetDropOverlay();
        return;
    }
    state.channel.dragDepth = 1;
    updateChannelDropTargetModeByPointer(y);
    showChannelDropOverlay(true);
}

function handleChannelDragOver(e) {
    if (!channelDragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    const x = Number(e.clientX || 0);
    const y = Number(e.clientY || 0);
    if (!channelShouldAllowFileDrop(x, y)) {
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
        channelResetDropOverlay();
        return;
    }
    e.dataTransfer.dropEffect = 'copy';
    state.channel.dragDepth = 1;
    updateChannelDropTargetModeByPointer(y);
    showChannelDropOverlay(true);
}

function handleChannelDragLeave(e) {
    const hasFiles = channelDragHasFiles(e.dataTransfer);
    if (!hasFiles && !channelDropOverlayVisible()) return;
    e.preventDefault();
    e.stopPropagation();
    const x = Number(e.clientX || 0);
    const y = Number(e.clientY || 0);
    if (channelShouldAllowFileDrop(x, y)) return;
    channelResetDropOverlay();
}

function handleChannelDrop(e) {
    if (!channelDragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();

    const x = Number(e.clientX || 0);
    const y = Number(e.clientY || 0);
    const withinBoundary = channelShouldAllowFileDrop(x, y);
    const withinOverlay = channelDragWithinDropOverlay(x, y);
    if (!withinBoundary || !withinOverlay) {
        channelResetDropOverlay();
        return;
    }

    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    updateChannelDropTargetModeByPointer(y);
    const mode = state.channel.dragTargetMode || 'raw';
    channelResetDropOverlay();
    queueChannelDroppedFiles(files, mode);
}

function channelHandleKeyboard(e) {
    const channelPage = document.getElementById('page-channel');
    if (!channelPage || !channelPage.classList.contains('active')) return;

    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const uploadOpen = document.getElementById('channel-upload-modal')?.classList.contains('active');
    const miscOpen = document.getElementById('channel-misc-modal')?.classList.contains('active');

    if (e.key === 'Escape') {
        closeChannelContextMenu();
        closeChannelFilterMenu();
        closeChannelOptionsMenu();
        if (uploadOpen) {
            closeChannelUploadModal();
            return;
        }
        if (miscOpen) {
            closeChannelMiscModal();
            return;
        }
        if (!isTyping && state.channel.selectedMessageIDs.length > 0) {
            channelClearSelection();
            renderChannelItems();
            renderChannelInspector();
        }
        return;
    }

    if (isTyping || uploadOpen || miscOpen) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        channelSelectAllFiltered();
        return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        document.getElementById('channel-search')?.focus();
        return;
    }

    if (e.key === 'ArrowDown') {
        e.preventDefault();
        channelNavigateSelection('down', e.shiftKey);
        return;
    }

    if (e.key === 'ArrowUp') {
        e.preventDefault();
        channelNavigateSelection('up', e.shiftKey);
        return;
    }

    if (e.key === 'Delete' && state.channel.selectedMessageIDs.length > 0) {
        e.preventDefault();
        channelDeleteMessages(state.channel.selectedMessageIDs);
    }
}

function initChannelBrowserHandlers() {
    if (state.channel.handlersBound) {
        return;
    }

    const channelSearch = document.getElementById('channel-search');
    if (channelSearch) {
        channelSearch.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                loadChannelBrowserItems(true);
            }
        });
    }

    const channelSelect = document.getElementById('channel-select');
    if (channelSelect) {
        channelSelect.addEventListener('change', () => {
            state.channel.selectedChatID = Number(channelSelect.value || 0);
            loadChannelBrowserItems(false);
        });
    }

    const compose = document.getElementById('channel-compose-input');
    if (compose) {
        compose.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                channelSubmitCompose();
            }
        });
    }

    const dropBoundary = document.getElementById('channel-drop-boundary') || document.getElementById('channel-shell');
    if (dropBoundary) {
        dropBoundary.addEventListener('dragenter', handleChannelDragEnter);
        dropBoundary.addEventListener('dragover', handleChannelDragOver);
        dropBoundary.addEventListener('dragleave', handleChannelDragLeave);
        dropBoundary.addEventListener('drop', handleChannelDrop);
    }

    const dropZone = document.getElementById('channel-drop-zone');
    if (dropZone) {
        ['click', 'mousedown', 'mouseup', 'dblclick', 'contextmenu'].forEach((eventName) => {
            dropZone.addEventListener(eventName, (event) => {
                event.preventDefault();
                event.stopPropagation();
            });
        });
    }

    if (!state.channel.globalFileDragGuardsBound) {
        ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((eventName) => {
            window.addEventListener(eventName, handleGlobalFileDragCapture, true);
        });
        state.channel.globalFileDragGuardsBound = true;
    }

    const feed = document.getElementById('channel-items');
    if (feed) {
        feed.addEventListener('scroll', channelMaybeLoadMoreItems);
    }

    document.addEventListener('click', (e) => {
        const suppressOutsideClear = !!state.channel.suppressOutsideClearOnce;
        if (suppressOutsideClear) {
            state.channel.suppressOutsideClearOnce = false;
        }

        const filterDropdown = document.getElementById('channel-filter-dropdown');
        if (filterDropdown && !filterDropdown.contains(e.target)) {
            closeChannelFilterMenu();
        }

        const optionsDropdown = document.getElementById('channel-options-dropdown');
        if (optionsDropdown && !optionsDropdown.contains(e.target)) {
            closeChannelOptionsMenu();
        } else {
            const miscSubWrap = document.getElementById('channel-options-misc-submenu-wrap');
            if (miscSubWrap && !miscSubWrap.contains(e.target)) {
                closeChannelMiscSubmenu();
            }
        }

        const contextMenu = document.getElementById('channel-context-menu');
        if (contextMenu && !contextMenu.contains(e.target)) {
            closeChannelContextMenu();
        }

        const addMenu = document.getElementById('channel-batch-add-menu');
        if (addMenu && !addMenu.contains(e.target)) {
            closeChannelBatchAddMenu();
        }

        const positionModeMenu = document.getElementById('channel-batch-position-mode-menu');
        if (positionModeMenu && !positionModeMenu.contains(e.target)) {
            closeChannelBatchPositionModeMenu();
        }

        const clickPath = typeof e.composedPath === 'function' ? e.composedPath() : [];
        const targetNode = e.target;
        const targetElement = targetNode instanceof Element ? targetNode : targetNode?.parentElement;

        let clickedInsideFeed = clickPath.some((node) => node instanceof Element && node.id === 'channel-items');
        if (!clickedInsideFeed) {
            clickedInsideFeed = !!(targetElement && targetElement.closest('#channel-items'));
        }

        let clickedInsideInspector = clickPath.some((node) => node instanceof Element && node.id === 'channel-inspector');
        if (!clickedInsideInspector) {
            clickedInsideInspector = !!(targetElement && targetElement.closest('#channel-inspector'));
        }

        if (!suppressOutsideClear && channelPageIsActive() && !clickedInsideFeed && !clickedInsideInspector && state.channel.selectedMessageIDs.length > 0) {
            channelClearSelection();
            renderChannelItems();
            renderChannelInspector();
        }

        if (e.target === document.getElementById('channel-upload-modal')) {
            closeChannelUploadModal();
        }

        if (e.target === document.getElementById('channel-misc-modal')) {
            closeChannelMiscModal();
        }
    });

    window.addEventListener('resize', () => {
        closeChannelContextMenu();
        repositionOpenChannelMenus();
    });
    window.addEventListener('scroll', () => {
        closeChannelContextMenu();
        repositionOpenChannelMenus();
    }, true);
    document.addEventListener('keydown', channelHandleKeyboard);

    state.channel.handlersBound = true;
}

async function loadChannelBrowserPage() {
    try {
        initChannelBrowserHandlers();

        if (!state.channel.uploadModeHydrated) {
            try {
                const runtime = await channelFetchJSON(`${API_BASE}/api/config/userbot-settings`);
                const uploadMode = runtime?.settings?.channel_multi_upload_mode || 'queue';
                setChannelUploadParallelMode(uploadMode);
            } catch {
                setChannelUploadParallelMode('queue');
            }
            state.channel.uploadModeHydrated = true;
        }

        syncChannelFilterUI();
        updateChannelCaseToggle();
        renderChannelSearchTags();
        const searchInput = document.getElementById('channel-search');
        if (searchInput && (state.channel.searchQueries || []).length > 0) {
            searchInput.value = state.channel.searchQueries.join('; ');
        }
        updateChannelComposerUI();
        renderChannelInspector();
        updateChannelActionButtons();
        initChannelPlayer();
        channelRenderPlaylist();

        const status = await channelFetchJSON(`${API_BASE}/api/channel-browser/status`);
        state.channel.status = status;

        const guideText = status.setup_guide ? ` Setup guide: ${status.setup_guide}` : '';

        const msg = status.enabled
            ? `Userbot connected. Allowed chats: ${Array.isArray(status.allowed_chats) ? status.allowed_chats.length : 0}. Mutations: ${status.mutations_enabled ? 'ON' : 'OFF'}.`
            : `Userbot unavailable: ${status.reason || 'disabled'}${guideText}`;
        setChannelStatusLine(msg, !status.enabled);
        setChannelMutationControls(channelMutationsAllowed());

        if (!status.enabled) {
            const feed = document.getElementById('channel-items');
            if (feed) {
                const detail = `${status.reason || 'MTProto userbot is disabled'}${guideText}`;
                feed.innerHTML = `<div class="empty-state"><h3>Channel Browser unavailable</h3><p>${escapeHtml(detail)}</p></div>`;
            }
            channelClearSelection();
            renderChannelInspector();
            return;
        }

        await loadChannelBrowserChannels();
        if (state.channel.selectedChatID > 0) {
            await loadChannelBrowserItems(false);
        }
    } catch (e) {
        console.error('Channel Browser load error:', e);
        setChannelStatusLine(`Failed to load Channel Browser: ${e.message}`, true);
        showToast('Failed to load Channel Browser', true);
    }
}

async function loadChannelBrowserChannels() {
    const channels = await channelFetchJSON(`${API_BASE}/api/channel-browser/channels`);
    state.channel.channels = Array.isArray(channels) ? channels : [];
    renderChannelSelect();
}

function resetChannelPagination() {
    state.channel.paging.nextOffsetID = 0;
    state.channel.paging.hasMore = true;
    state.channel.paging.loadingMore = false;
}

function channelMaybeLoadMoreItems() {
    const feed = document.getElementById('channel-items');
    if (!feed) return;
    if (state.channel.paging.loadingMore || !state.channel.paging.hasMore) return;
    if (feed.scrollHeight <= feed.clientHeight) return;

    const remaining = feed.scrollHeight - (feed.scrollTop + feed.clientHeight);
    if (remaining <= 16) {
        loadChannelBrowserItems(false, true);
    }
}

async function loadChannelBrowserItems(useSearch = true, append = false) {
    const chatID = getSelectedChannelChatID();
    if (!chatID) {
        setChannelStatusLine('Select a channel first.', true);
        return;
    }

    const qInput = document.getElementById('channel-search');
    const inputRaw = qInput ? qInput.value.trim() : '';
    const parsedQueries = channelParseSearchQueries(inputRaw);
    state.channel.searchQueries = parsedQueries;
    renderChannelSearchTags();
    const query = parsedQueries.join('; ');
    const previousQuery = state.channel.query;
    if (useSearch || query !== previousQuery) {
        state.channel.query = query;
    }
    if (append && query !== previousQuery) {
        append = false;
    }

    if (!append) {
        resetChannelPagination();
    } else {
        if (state.channel.paging.loadingMore || !state.channel.paging.hasMore) {
            return;
        }
        if (state.channel.items.length === 0) {
            return;
        }
    }

    let controller = null;
    try {
        if (state.channel.itemsLoadController && !append) {
            state.channel.itemsLoadController.abort();
        }
        if (state.channel.itemsLoadController && append) {
            return;
        }

        controller = new AbortController();
        state.channel.itemsLoadController = controller;
        if (append) {
            state.channel.paging.loadingMore = true;
        }

        setChannelStatusLine(append ? 'Loading older messages...' : 'Loading channel messages...');
        const params = new URLSearchParams({
            chat_id: String(chatID),
            limit: String(state.channel.paging.chunkSize)
        });
        const previousOffsetID = state.channel.paging.nextOffsetID;
        if (append && previousOffsetID > 0) {
            params.set('offset_id', String(previousOffsetID));
        }
        if (state.channel.query) {
            params.set('q', state.channel.query);
        }
        const items = await channelFetchJSON(`${API_BASE}/api/channel-browser/items?${params.toString()}`, {
            signal: controller.signal,
        });
        const fetched = Array.isArray(items) ? items : [];
        const beforeCount = state.channel.items.length;

        if (append) {
            const seen = new Set(state.channel.items.map((it) => it.message_id));
            for (const item of fetched) {
                if (!seen.has(item.message_id)) {
                    state.channel.items.push(item);
                }
            }
        } else {
            state.channel.items = fetched;
        }

        if (fetched.length > 0) {
            const positiveIDs = fetched.map((it) => Number(it.message_id || 0)).filter((id) => id > 0);
            const minID = positiveIDs.length > 0 ? Math.min(...positiveIDs) : 0;
            if (minID > 0) {
                state.channel.paging.nextOffsetID = minID;
            }
        }

        const hasProgress = !append || state.channel.paging.nextOffsetID !== previousOffsetID;
        state.channel.paging.hasMore = fetched.length >= state.channel.paging.chunkSize && hasProgress;

        const validIDs = new Set(state.channel.items.map((it) => it.message_id));
        state.channel.selectedMessageIDs = (state.channel.selectedMessageIDs || []).filter((id) => validIDs.has(id));
        if (state.channel.focusedMessageID && !validIDs.has(state.channel.focusedMessageID)) {
            state.channel.focusedMessageID = 0;
        }

        closeChannelContextMenu();
        renderChannelItems();
        renderChannelInspector();

        if (!append) {
            const feed = document.getElementById('channel-items');
            if (feed) feed.scrollTop = 0;
        }

        const shown = (state.channel.filteredItems || []).length;
        const added = append ? Math.max(0, state.channel.items.length - beforeCount) : state.channel.items.length;
        const suffix = state.channel.paging.hasMore ? ' Scroll down for more.' : ' Reached oldest available messages.';
        setChannelStatusLine(`Loaded ${state.channel.items.length} message(s), showing ${shown} (${append ? `+${added}` : `${added}`} this fetch).${suffix}`);
    } catch (e) {
        if (e && e.name === 'AbortError') {
            return;
        }
        console.error('Channel items load error:', e);
        setChannelStatusLine(`Failed to load items: ${e.message}`, true);
        showToast(e.message || 'Failed to load channel messages', true);
    } finally {
        state.channel.paging.loadingMore = false;
        if (controller && state.channel.itemsLoadController === controller) {
            state.channel.itemsLoadController = null;
        }
    }
}

function getChannelStreamURL(item) {
    if (!item) return '';
    const fileName = encodeURIComponent(getChannelFilenameForURL(item));
    return toAbsoluteURL(`/api/channel-browser/stream/${item.chat_id}/${item.message_id}/${fileName}`);
}

function getChannelDownloadURL(item) {
    if (!item) return '';
    const fileName = encodeURIComponent(getChannelFilenameForURL(item));
    return toAbsoluteURL(`/api/channel-browser/download/${item.chat_id}/${item.message_id}/${fileName}`);
}

function channelPlaylistM3UFromItems(items) {
    const lines = ['#EXTM3U'];
    for (const item of items) {
        const name = getChannelCaption(item) || `Message ${item.message_id}`;
        const size = Number(item.file_size || 0);
        const hint = size > 0 ? ` (${formatSize(size)})` : '';
        lines.push(`#EXTINF:-1,${name}${hint}`);
        lines.push(getChannelStreamURL(item));
    }
    const blob = new Blob([lines.join('\n')], { type: 'audio/x-mpegurl;charset=utf-8' });
    return URL.createObjectURL(blob);
}

function channelPlaySelection() {
    const selected = getSelectedChannelMediaItems();
    if (selected.length === 0) {
        showToast('Select at least one media message', true);
        return;
    }

    const previousPlaylist = state.channel.play.playlist || [];
    const previousIndex = Number(state.channel.play.currentIndex || 0);
    const hasCurrentTrack = previousIndex >= 0 && previousIndex < previousPlaylist.length;
    const video = document.getElementById('channel-play-video');
    const playerIsActivelyPlaying = !!(video && !video.paused && !video.ended && video.currentSrc);
    const firstAddedIndex = previousPlaylist.length;

    state.channel.play.playlist = previousPlaylist.concat(selected);
    if (!hasCurrentTrack) {
        state.channel.play.currentIndex = -1;
    }

    channelRenderPlaylist();

    const addedNames = selected.map((item) => getChannelCaption(item)).filter((name) => String(name || '').trim().length > 0);
    if (addedNames.length === 1) {
        showToast(`Item added to webplayer playlist: ${addedNames[0]}`);
    } else if (addedNames.length > 1) {
        const preview = addedNames.slice(0, 3).join(', ');
        const extra = addedNames.length > 3 ? ` +${addedNames.length - 3} more` : '';
        showToast(`Items added to webplayer playlist: ${preview}${extra}`);
    } else {
        showToast(`Added ${selected.length} item${selected.length === 1 ? '' : 's'} to webplayer playlist`);
    }

    if (!playerIsActivelyPlaying || !hasCurrentTrack) {
        channelPlayAtIndex(firstAddedIndex);
    }
}

function channelPlayAtIndex(index) {
    const playlist = state.channel.play.playlist || [];
    if (index < 0 || index >= playlist.length) return;

    state.channel.play.currentIndex = index;
    const item = playlist[index];
    const video = document.getElementById('channel-play-video');
    const overlay = document.getElementById('channel-play-overlay');
    const now = document.getElementById('channel-play-now');
    if (!video || !item) return;

    video.src = getChannelStreamURL(item);
    video.load();
    video.play().catch(() => {});

    if (overlay) overlay.style.display = 'none';
    if (now) now.textContent = `Now Playing: ${getChannelCaption(item)}`;
    channelRenderPlaylist();
}

function channelRenderPlaylist() {
    const list = document.getElementById('channel-play-list');
    const clearBtn = document.getElementById('channel-play-clear');
    if (!list) return;

    const playlist = state.channel.play.playlist || [];
    const current = state.channel.play.currentIndex;
    if (clearBtn) clearBtn.disabled = playlist.length === 0;

    if (playlist.length === 0) {
        list.innerHTML = '<div class="playlist-empty">No items in playlist</div>';
        return;
    }

    list.innerHTML = playlist.map((item, idx) => {
        const active = idx === current ? 'active' : '';
        const sub = `#${item.message_id} ${item.mime_type || ''}`.trim();
        return `
            <div class="channel-play-item ${active}" onclick="channelPlayAtIndex(${idx})">
                <div class="channel-play-item-title">${escapeHtml(getChannelCaption(item))}</div>
                <div class="channel-play-item-sub">${escapeHtml(sub)}</div>
            </div>
        `;
    }).join('');
}

function channelClearPlaylist() {
    state.channel.play.playlist = [];
    state.channel.play.currentIndex = -1;

    const video = document.getElementById('channel-play-video');
    const overlay = document.getElementById('channel-play-overlay');
    const now = document.getElementById('channel-play-now');
    if (video) {
        video.pause();
        video.src = '';
        video.load();
    }
    if (overlay) overlay.style.display = 'flex';
    if (now) now.textContent = 'Now Playing: Nothing playing';
    channelRenderPlaylist();
}

function initChannelPlayer() {
    const video = document.getElementById('channel-play-video');
    if (!video || video.dataset.ready === '1') {
        return;
    }
    video.dataset.ready = '1';
    video.addEventListener('ended', () => {
        const next = state.channel.play.currentIndex + 1;
        if (next < (state.channel.play.playlist || []).length) {
            channelPlayAtIndex(next);
        }
    });
}

// ===========================================
// Dashboard
// ===========================================
async function loadDashboard() {
    try {
        const [root, metrics, integrity] = await Promise.all([
            fetch(`${API_BASE}/`).then(r => r.json()).catch(() => null),
            fetch(`${API_BASE}/api/metrics`).then(r => r.json()).catch(() => null),
            fetch(`${API_BASE}/api/integrity`).then(r => r.json()).catch(() => null),
        ]);
        updateDashboardStats([]);
        applyServerMetrics(root, metrics);
        applyIntegrityMetrics(integrity);
        addConsoleLog('Dashboard loaded', 'info');
    } catch (e) {
        console.error('Dashboard load error:', e);
        addConsoleLog('Failed to load dashboard stats', 'error');
    }
}

function updateDashboardStats(data) {
    const media = Array.isArray(data) ? data : [];
    
    // Calculate stats
    const totalMedia = media.length;
    const videos = media.filter(m => m.mime_type && m.mime_type.includes('video')).length;
    const audio = media.filter(m => m.mime_type && m.mime_type.includes('audio')).length;
    const others = media.filter(m => m.mime_type && !m.mime_type.includes('video') && !m.mime_type.includes('audio') && !m.mime_type.includes('image')).length;
    const totalSize = media.reduce((sum, m) => sum + (m.file_size || 0), 0);
    const thumbnails = media.filter(m => m.thumbnail_url && m.thumbnail_url.length > 0).length;
    state.thumbnailCount = thumbnails;
    
    document.getElementById('stat-total-media').textContent = totalMedia;
    document.getElementById('stat-videos').textContent = videos;
    document.getElementById('stat-audio').textContent = audio;
    document.getElementById('stat-others').textContent = others;
    document.getElementById('stat-thumbnails').textContent = thumbnails;
    document.getElementById('stat-size').textContent = formatSize(totalSize);
}

// Apply pre-fetched server metrics (called from loadDashboard's parallel fetch).
function applyServerMetrics(root, metrics) {
    if (root) {
        updateMetricDisplay('metric-status', root.ok ? '● Online' : '○ Offline', root.ok ? 'success' : 'error');
        updateMetricDisplay('metric-uptime', root.uptime || '--');
        updateMetricDisplay('metric-version', root.version || '--');
    }
    if (metrics) {
        state.metrics = metrics;
        updateMetricDisplay('metric-memory', metrics.memory_used || '--');
        updateMetricDisplay('metric-goroutines', metrics.goroutines || '--');
        updateMetricDisplay('metric-requests', metrics.total_requests || '--');
        updateMetricDisplay('metric-streams', metrics.active_streams || '0');
    } else {
        updateMetricDisplay('metric-memory', '--');
        updateMetricDisplay('metric-goroutines', '--');
        updateMetricDisplay('metric-requests', '--');
        updateMetricDisplay('metric-streams', '--');
    }
}

// Standalone loader kept for nav-click refreshes where we don't need
// the parallel bootstrap logic.
async function loadServerMetrics() {
    try {
        const [root, metrics, integrity] = await Promise.all([
            fetch(`${API_BASE}/`).then(r => r.json()),
            fetch(`${API_BASE}/api/metrics`).then(r => r.json()).catch(() => null),
            fetch(`${API_BASE}/api/integrity`).then(r => r.json()).catch(() => null),
        ]);
        applyServerMetrics(root, metrics);
        applyIntegrityMetrics(integrity);
    } catch (e) {
        console.error('Failed to load server metrics:', e);
    }
}

function updateMetrics(data) {
    state.metrics = data;
    if (data.memory_used) updateMetricDisplay('metric-memory', data.memory_used);
    if (data.goroutines) updateMetricDisplay('metric-goroutines', data.goroutines);
    if (data.total_requests) updateMetricDisplay('metric-requests', data.total_requests);
    if (data.active_streams !== undefined) updateMetricDisplay('metric-streams', data.active_streams);
}

// ===========================================
// Integrity Metrics
// ===========================================

// Store corruption timestamps for the modal
let corruptionTimestamps = [];

function applyIntegrityMetrics(data) {
    if (!data) return;

    corruptionTimestamps = data.corruption_timestamps || [];

    // Storage Status
    const dbStatus = data.db_status || '--';
    const dbType = dbStatus === 'Healthy' ? 'success'
                 : dbStatus === 'Waiting…' ? 'info'
                 : 'error';
    updateMetricDisplay('integ-db-status', dbStatus, dbType);

    // Log Status
    const logStatus = data.log_status || '--';
    const logType = logStatus === 'Healthy' ? 'success'
                  : logStatus === 'Waiting…' ? 'info'
                  : 'warning';
    updateMetricDisplay('integ-log-status', logStatus, logType);

    // Last Check
    updateMetricDisplay('integ-last-check', data.last_check || '--');

    // Total Checks
    updateMetricDisplay('integ-total-checks', data.total_checks ?? '--');

    // Storage Recoveries
    const recreations = data.db_recreations ?? 0;
    updateMetricDisplay('integ-db-recreations', recreations, recreations > 0 ? 'error' : 'info');

    // Server Restarts
    const restarts = data.server_restarts ?? 0;
    updateMetricDisplay('integ-server-restarts', restarts, restarts > 0 ? 'warning' : 'info');

    // Corruption Events (clickable)
    const eventsEl = document.getElementById('integ-corruption-events');
    const events = data.corruption_events ?? 0;
    if (eventsEl) {
        eventsEl.textContent = events;
        eventsEl.className = 'metric-value integ-events-link ' +
            (events > 0 ? 'metric-error' : 'metric-success');
        eventsEl.onclick = showCorruptionModal;
    }

    // Corrupted Logs
    const logs = data.corrupted_logs ?? 0;
    updateMetricDisplay('integ-corrupted-logs', logs, logs > 0 ? 'warning' : 'success');
}

function showCorruptionModal() {
    const list = document.getElementById('corruption-timestamps-list');
    if (!list) return;

    if (!corruptionTimestamps || corruptionTimestamps.length === 0) {
        list.innerHTML = '<div class="corruption-event-item no-events">✓ No corruption events recorded.</div>';
    } else {
        list.innerHTML = corruptionTimestamps
            .slice()
            .reverse()
            .map(ts => `<div class="corruption-event-item">${escapeHtml(ts)}</div>`)
            .join('');
    }

    const modal = document.getElementById('corruption-modal');
    if (modal) modal.classList.add('active');
}

function closeCorruptionModal(event) {
    if (event && event.target !== document.getElementById('corruption-modal')) return;
    const modal = document.getElementById('corruption-modal');
    if (modal) modal.classList.remove('active');
}

function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ===========================================
// Watch Page
// ===========================================
async function loadWatchPage() {
    try {
        // Load playback configuration first
        await loadPlaybackConfig();
        
        const media = await fetch(`${API_BASE}/api/media`).then(r => r.json());
        state.watch.media = media;
        
        renderWatchExtensionFilters();
        renderWatchMediaGrid();
        updateWatchButtonStates();
        
        // Initialize video player event listeners
        initWatchPlayer();
        
        // Log playback mode
        const modeName = getPlaybackModeName(playbackConfig.mode);
        addConsoleLog(`Watch page loaded (Playback: ${modeName}, Transcode: ${playbackConfig.transcodeAvailable ? 'Yes' : 'No'})`, 'info');
    } catch (e) {
        console.error('Watch page load error:', e);
        addConsoleLog('Failed to load watch page', 'error');
    }
}

// HLS instance for enhanced codec support
let hlsInstance = null;

// Playback configuration from server
let playbackConfig = {
    mode: 0,  // 0=auto, 1=native, 2=transcode, 3=wasm
    transcodeAvailable: false,
    loaded: false
};

// FFmpeg.wasm Player State
const wasmPlayer = {
    ffmpeg: null,
    isPlaying: false,
    isPaused: false,
    currentTime: 0,
    duration: 0,
    volume: 1.0,
    mediaUrl: null,
    isLoading: false,
    isInitialized: false,
    canvas: null,
    ctx: null,
    videoElement: null,        // Hidden video element for playback
    
    // Streaming/loading state
    abortController: null,
    bytesLoaded: 0,
    totalBytes: 0,
    
    // Timing
    startTime: 0,
    pausedAt: 0,
    
    // Transcoded blob URL
    transcodedUrl: null,
    
    // Quality mode: 'full' (remux, copy codecs) or 'transcode' (re-encode)
    qualityMode: 'full',
    
    // MediaSource for streaming
    mediaSource: null,
    sourceBuffer: null
};

// Known problematic codecs for browsers
const PROBLEMATIC_CODECS = {
    video: ['hevc', 'h265', 'vp9', 'av1', 'theora'],
    audio: ['flac', 'dts', 'truehd', 'eac3', 'ac3', 'opus'],
    profiles: ['high 10', 'high 4:4:4', 'high 10 intra']
};

function initWatchPlayer() {
    const video = document.getElementById('watch-video-player');
    if (!video) return;
    
    // Remove old listeners by cloning
    const newVideo = video.cloneNode(true);
    video.parentNode.replaceChild(newVideo, video);
    
    newVideo.addEventListener('ended', () => {
        // Play next in playlist
        playNextInPlaylist();
    });
    
    newVideo.addEventListener('play', () => {
        state.watch.isPlaying = true;
        document.getElementById('watch-player-overlay')?.classList.add('hidden');
        hideCodecError();
    });
    
    newVideo.addEventListener('pause', () => {
        state.watch.isPlaying = false;
    });
    
    // Track change detection
    newVideo.addEventListener('loadedmetadata', () => {
        updateTrackSelectors(newVideo);
        hideCodecError();
    });
    
    // Error detection for codec issues
    newVideo.addEventListener('error', (e) => {
        handleVideoError(newVideo, e);
    });
    
    // Stalled/waiting detection (sometimes codec issues manifest as stalling)
    let stallTimeout = null;
    newVideo.addEventListener('waiting', () => {
        stallTimeout = setTimeout(() => {
            if (newVideo.readyState < 3 && !newVideo.paused) {
                console.log('Video stalled - possible codec issue');
            }
        }, 10000);
    });
    
    newVideo.addEventListener('playing', () => {
        if (stallTimeout) clearTimeout(stallTimeout);
    });
    
    // Setup context menu
    setupPlayerContextMenu(newVideo);
}

function handleVideoError(video, event) {
    const error = video.error;
    if (!error) return;
    
    console.error('Video error:', error.code, error.message);
    
    let errorDetails = '';
    let isCodecError = false;
    
    switch (error.code) {
        case MediaError.MEDIA_ERR_ABORTED:
            errorDetails = 'Playback aborted';
            break;
        case MediaError.MEDIA_ERR_NETWORK:
            errorDetails = 'Network error while loading media';
            break;
        case MediaError.MEDIA_ERR_DECODE:
            errorDetails = 'Media decoding failed - likely unsupported codec';
            isCodecError = true;
            break;
        case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
            errorDetails = 'Media format or codec not supported';
            isCodecError = true;
            break;
        default:
            errorDetails = 'Unknown playback error';
    }
    
    if (isCodecError) {
        // Apply playback mode setting
        const mode = playbackConfig.mode;
        
        if (mode === 2 && playbackConfig.transcodeAvailable) {
            // Auto-transcode mode
            addConsoleLog('Codec error - auto-transcoding...', 'info');
            playWithTranscoding();
            return;
        } else if (mode === 3) {
            // Auto-WASM mode
            addConsoleLog('Codec error - using WASM decoder...', 'info');
            playWithWASM();
            return;
        }
        
        // Auto mode (0) or Native mode (1) - show options
        showCodecError(errorDetails);
    } else {
        addConsoleLog(`Playback error: ${errorDetails}`, 'error');
    }
}

function showCodecError(details) {
    const overlay = document.getElementById('codec-error-overlay');
    const detailsEl = document.getElementById('codec-error-details');
    
    if (!overlay) return;
    
    // Get current media info
    const currentMedia = state.watch.playlist[state.watch.currentIndex];
    let codecInfo = '';
    
    if (currentMedia) {
        codecInfo = `File: ${currentMedia.file_name || 'Unknown'}\n`;
        if (currentMedia.mime_type) {
            codecInfo += `Type: ${currentMedia.mime_type}\n`;
        }
        codecInfo += `\nCommon causes:\n`;
        codecInfo += `• 10-bit H.264/HEVC video\n`;
        codecInfo += `• FLAC/DTS/AC3 audio in MP4\n`;
        codecInfo += `• VP9/AV1 without browser support`;
    }
    
    if (detailsEl) {
        detailsEl.textContent = codecInfo;
    }
    
    overlay.style.display = 'flex';
    addConsoleLog(`Codec error: ${details}`, 'error');
}

function hideCodecError() {
    const overlay = document.getElementById('codec-error-overlay');
    if (overlay) {
        overlay.style.display = 'none';
    }
}

function openInExternalPlayer() {
    const currentMedia = state.watch.playlist[state.watch.currentIndex];
    if (!currentMedia || !currentMedia.stream_url) {
        addConsoleLog('No media to open', 'error');
        return;
    }
    
    // Try VLC protocol handler
    const vlcUrl = `vlc://${currentMedia.stream_url}`;
    
    // Create a temporary link and click it
    const link = document.createElement('a');
    link.href = vlcUrl;
    link.click();
    
    addConsoleLog('Opening in VLC...', 'info');
    
    // Also copy URL as fallback
    navigator.clipboard.writeText(currentMedia.stream_url).then(() => {
        addConsoleLog('Stream URL also copied to clipboard', 'info');
    });
}

function downloadCurrentMedia() {
    const currentMedia = state.watch.playlist[state.watch.currentIndex];
    if (!currentMedia || !currentMedia.stream_url) {
        addConsoleLog('No media to download', 'error');
        return;
    }
    
    const a = document.createElement('a');
    a.href = currentMedia.stream_url;
    a.download = currentMedia.file_name || 'download';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    
    addConsoleLog('Starting download...', 'info');
}

function copyCurrentStreamUrl() {
    const currentMedia = state.watch.playlist[state.watch.currentIndex];
    if (!currentMedia || !currentMedia.stream_url) {
        addConsoleLog('No media URL to copy', 'error');
        return;
    }
    
    navigator.clipboard.writeText(currentMedia.stream_url).then(() => {
        addConsoleLog('Stream URL copied to clipboard', 'info');
    }).catch(err => {
        addConsoleLog('Failed to copy URL', 'error');
    });
}

function skipToNextMedia() {
    hideCodecError();
    playNextInPlaylist();
}

// ==================== PLAYBACK CONFIG ====================

async function loadPlaybackConfig() {
    if (playbackConfig.loaded) return playbackConfig;
    
    try {
        const res = await fetch('/api/config/playback');
        const data = await res.json();
        playbackConfig.mode = data.mode;
        playbackConfig.transcodeAvailable = data.transcodeAvailable;
        playbackConfig.loaded = true;
        
        addConsoleLog(`Playback mode: ${getPlaybackModeName(data.mode)}`, 'info');
        return playbackConfig;
    } catch (e) {
        console.log('Could not load playback config, using defaults');
        playbackConfig.loaded = true;
        return playbackConfig;
    }
}

function getPlaybackModeName(mode) {
    const names = { 0: 'Auto', 1: 'Native', 2: 'Transcode', 3: 'WASM' };
    return names[mode] || 'Auto';
}

// Apply playback mode when video errors or on initial load
async function applyPlaybackMode(forceMode = null) {
    const config = await loadPlaybackConfig();
    const mode = forceMode !== null ? forceMode : config.mode;
    
    switch (mode) {
        case 1: // Native only - just let it fail/succeed
            return 'native';
        case 2: // Transcode
            if (config.transcodeAvailable) {
                playWithTranscoding();
                return 'transcode';
            }
            addConsoleLog('Transcode unavailable, falling back to native', 'warning');
            return 'native';
        case 3: // WASM
            playWithWASM();
            return 'wasm';
        case 0: // Auto - try native, show options on failure
        default:
            return 'auto';
    }
}

// ==================== WASM PLAYER FUNCTIONS (FFmpeg.wasm) ====================

async function initWasmPlayer() {
    if (wasmPlayer.isInitialized) return true;
    
    try {
        updateWasmLoadingText('Loading FFmpeg.wasm...');
        
        // Check if FFmpegWASM is available
        if (typeof FFmpegWASM === 'undefined') {
            throw new Error('FFmpeg.wasm not loaded');
        }
        
        const { FFmpeg } = FFmpegWASM;
        wasmPlayer.ffmpeg = new FFmpeg();
        
        // Set up progress handler
        wasmPlayer.ffmpeg.on('progress', ({ progress, time }) => {
            if (wasmPlayer.isLoading) {
                const percent = Math.round(progress * 100);
                updateWasmLoadingText(`Converting: ${percent}%`);
                updateWasmBufferProgress(percent);
            }
        });
        
        wasmPlayer.ffmpeg.on('log', ({ message }) => {
            // Parse duration from FFmpeg output
            const durationMatch = message.match(/Duration: (\d{2}):(\d{2}):(\d{2})\.(\d{2})/);
            if (durationMatch) {
                const hours = parseInt(durationMatch[1]);
                const minutes = parseInt(durationMatch[2]);
                const seconds = parseInt(durationMatch[3]);
                wasmPlayer.duration = hours * 3600 + minutes * 60 + seconds;
            }
        });
        
        updateWasmLoadingText('Initializing FFmpeg core...');
        
        // Load FFmpeg WASM core
        await wasmPlayer.ffmpeg.load({
            coreURL: 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js',
            wasmURL: 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm',
        });
        
        wasmPlayer.isInitialized = true;
        addConsoleLog('FFmpeg.wasm initialized', 'info');
        return true;
    } catch (e) {
        console.error('FFmpeg.wasm init error:', e);
        addConsoleLog('Failed to initialize FFmpeg.wasm: ' + e.message, 'error');
        return false;
    }
}

function updateWasmLoadingText(text) {
    const el = document.getElementById('wasm-loading-text');
    if (el) el.textContent = text;
}

function showWasmPlayer() {
    const nativeVideo = document.getElementById('watch-video-player');
    const wasmContainer = document.getElementById('wasm-player-container');
    const loadingOverlay = document.getElementById('wasm-loading-overlay');
    
    if (nativeVideo) nativeVideo.style.display = 'none';
    if (wasmContainer) wasmContainer.style.display = 'flex';
    if (loadingOverlay) loadingOverlay.style.display = 'flex';
}

function hideWasmPlayer() {
    const nativeVideo = document.getElementById('watch-video-player');
    const wasmContainer = document.getElementById('wasm-player-container');
    
    if (nativeVideo) nativeVideo.style.display = 'block';
    if (wasmContainer) wasmContainer.style.display = 'none';
    
    stopWasmPlayback();
}

async function playWithWASM(qualityMode = null) {
    const currentMedia = state.watch.playlist[state.watch.currentIndex];
    if (!currentMedia || !currentMedia.stream_url) {
        addConsoleLog('No media to play', 'error');
        return;
    }
    
    // Abort any previous operation
    stopWasmPlayback();
    
    // Use provided quality mode or get from selector
    if (qualityMode) {
        wasmPlayer.qualityMode = qualityMode;
    } else {
        const qualitySelect = document.getElementById('wasm-quality-select');
        wasmPlayer.qualityMode = qualitySelect ? qualitySelect.value : 'full';
    }
    
    hideCodecError();
    showWasmPlayer();
    
    // Initialize WASM if needed
    const initialized = await initWasmPlayer();
    if (!initialized) {
        addConsoleLog('FFmpeg.wasm unavailable, falling back to transcode', 'error');
        hideWasmPlayer();
        playWithTranscoding();
        return;
    }
    
    wasmPlayer.mediaUrl = currentMedia.stream_url;
    wasmPlayer.isLoading = true;
    wasmPlayer.abortController = new AbortController();
    
    try {
        updateWasmLoadingText('Downloading media...');
        
        // Fetch the media file
        const response = await fetch(currentMedia.stream_url, {
            signal: wasmPlayer.abortController.signal
        });
        
        if (!response.ok) throw new Error('Failed to fetch media');
        
        const contentLength = response.headers.get('content-length');
        wasmPlayer.totalBytes = contentLength ? parseInt(contentLength) : 0;
        
        // Download with progress
        const reader = response.body.getReader();
        const chunks = [];
        let receivedLength = 0;
        
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            
            chunks.push(value);
            receivedLength += value.length;
            wasmPlayer.bytesLoaded = receivedLength;
            
            const percent = wasmPlayer.totalBytes > 0 
                ? Math.round((receivedLength / wasmPlayer.totalBytes) * 100)
                : 0;
            
            const loadedMB = (receivedLength / (1024 * 1024)).toFixed(1);
            const totalMB = wasmPlayer.totalBytes > 0 
                ? (wasmPlayer.totalBytes / (1024 * 1024)).toFixed(1)
                : '?';
            
            updateWasmLoadingText(`Downloading: ${loadedMB}MB / ${totalMB}MB (${percent}%)`);
            updateWasmBufferProgress(percent / 2); // 0-50% for download
        }
        
        // Concatenate chunks
        const inputData = new Uint8Array(receivedLength);
        let offset = 0;
        for (const chunk of chunks) {
            inputData.set(chunk, offset);
            offset += chunk.length;
        }
        
        // Determine input format from filename
        const fileName = currentMedia.file_name || 'input.mp4';
        const inputExt = fileName.split('.').pop().toLowerCase();
        const inputName = `input.${inputExt}`;
        
        // Write input file to FFmpeg filesystem
        await wasmPlayer.ffmpeg.writeFile(inputName, inputData);
        
        let success = false;
        
        if (wasmPlayer.qualityMode === 'full') {
            // FULL QUALITY MODE: Try remuxing first (just copy streams, no re-encoding)
            updateWasmLoadingText('Remuxing (Full Quality - preserving original codecs)...');
            updateWasmBufferProgress(55);
            
            try {
                await wasmPlayer.ffmpeg.exec([
                    '-i', inputName,
                    '-c', 'copy',              // Copy all streams without re-encoding
                    '-movflags', '+faststart+frag_keyframe+empty_moov', // Fragmented MP4 for streaming
                    '-y',
                    'output.mp4'
                ]);
                
                // Check if output was created successfully
                const outputData = await wasmPlayer.ffmpeg.readFile('output.mp4');
                if (outputData && outputData.length > 1000) {
                    success = true;
                    addConsoleLog('Full quality remux successful', 'info');
                }
            } catch (remuxError) {
                console.log('Remux failed, will try transcoding:', remuxError);
                addConsoleLog('Remux failed, falling back to transcode', 'warning');
            }
            
            // If remux failed or produced invalid output, try transcoding
            if (!success) {
                updateWasmLoadingText('Remux failed - transcoding for compatibility...');
                updateWasmBufferProgress(60);
                wasmPlayer.qualityMode = 'transcode'; // Fall back to transcode
            }
        }
        
        if (wasmPlayer.qualityMode === 'transcode' || !success) {
            // TRANSCODE MODE: Re-encode to H.264/AAC for maximum compatibility
            updateWasmLoadingText('Transcoding (H.264/AAC)...');
            updateWasmBufferProgress(60);
            
            await wasmPlayer.ffmpeg.exec([
                '-i', inputName,
                '-c:v', 'libx264',
                '-preset', 'ultrafast',    // Fast encoding
                '-crf', '18',              // High quality (lower = better, 18 is visually lossless)
                '-c:a', 'aac',
                '-b:a', '256k',            // High audio bitrate
                '-movflags', '+faststart+frag_keyframe+empty_moov',
                '-y',
                'output.mp4'
            ]);
            
            success = true;
            addConsoleLog('Transcode completed', 'info');
        }
        
        updateWasmLoadingText('Preparing playback...');
        updateWasmBufferProgress(95);
        
        // Read the output file
        const outputData = await wasmPlayer.ffmpeg.readFile('output.mp4');
        
        // Create blob URL for playback
        const blob = new Blob([outputData], { type: 'video/mp4' });
        wasmPlayer.transcodedUrl = URL.createObjectURL(blob);
        
        // Clean up FFmpeg filesystem
        try {
            await wasmPlayer.ffmpeg.deleteFile(inputName);
            await wasmPlayer.ffmpeg.deleteFile('output.mp4');
        } catch (e) { /* ignore cleanup errors */ }
        
        // Hide loading overlay
        document.getElementById('wasm-loading-overlay').style.display = 'none';
        
        // Create or get video element for playback
        let videoEl = document.getElementById('wasm-video-element');
        if (!videoEl) {
            videoEl = document.createElement('video');
            videoEl.id = 'wasm-video-element';
            videoEl.style.width = '100%';
            videoEl.style.height = '100%';
            videoEl.style.objectFit = 'contain';
            videoEl.controls = false; // We use custom controls
            
            const container = document.getElementById('wasm-player-container');
            const canvas = document.getElementById('wasm-video-canvas');
            if (canvas) canvas.style.display = 'none';
            container.insertBefore(videoEl, container.firstChild);
        } else {
            videoEl.style.display = 'block';
        }
        
        // Hide the canvas, show video element
        const canvas = document.getElementById('wasm-video-canvas');
        if (canvas) canvas.style.display = 'none';
        
        wasmPlayer.videoElement = videoEl;
        wasmPlayer.isLoading = false;
        wasmPlayer.isPlaying = true;
        
        // Set up video element events
        videoEl.onloadedmetadata = () => {
            wasmPlayer.duration = videoEl.duration;
            updateWasmProgress();
        };
        
        videoEl.ontimeupdate = () => {
            wasmPlayer.currentTime = videoEl.currentTime;
            updateWasmProgress();
        };
        
        videoEl.onended = () => {
            wasmPlayer.isPlaying = false;
            hideWasmPlayer();
            playNextInPlaylist();
        };
        
        videoEl.onerror = (e) => {
            console.error('WASM video playback error:', e);
            addConsoleLog('WASM playback failed', 'error');
        };
        
        // Start playback
        videoEl.src = wasmPlayer.transcodedUrl;
        videoEl.volume = wasmPlayer.volume;
        await videoEl.play();
        
        document.getElementById('wasm-play-pause').textContent = '⏸️';
        
        // Show quality indicator
        const qualityIndicator = document.getElementById('wasm-quality-indicator');
        if (qualityIndicator) {
            if (wasmPlayer.qualityMode === 'full') {
                qualityIndicator.textContent = '🎬 Full Quality (Remux - No Quality Loss)';
                qualityIndicator.className = 'wasm-quality-indicator quality-full';
            } else {
                qualityIndicator.textContent = '🔄 Transcoded (H.264/AAC)';
                qualityIndicator.className = 'wasm-quality-indicator quality-transcode';
            }
            qualityIndicator.style.display = 'block';
        }
        
        addConsoleLog(`WASM playback started (${wasmPlayer.qualityMode === 'full' ? 'REMUX - No Quality Loss' : 'Transcoded'})`, 'info');
        
    } catch (e) {
        if (e.name === 'AbortError') {
            addConsoleLog('Operation aborted', 'info');
            return;
        }
        console.error('WASM playback error:', e);
        addConsoleLog('WASM error: ' + e.message, 'error');
        hideWasmPlayer();
        showCodecError('WASM playback failed: ' + e.message);
    }
}

function updateWasmBufferProgress(percent) {
    const bufferBar = document.getElementById('wasm-buffer-bar');
    const loadingBar = document.getElementById('wasm-loading-bar');
    
    if (bufferBar) {
        bufferBar.style.width = percent + '%';
    }
    if (loadingBar) {
        loadingBar.style.width = percent + '%';
    }
}

function updateWasmProgress() {
    const progressFill = document.getElementById('wasm-progress-fill');
    const timeDisplay = document.getElementById('wasm-time');
    
    if (progressFill && wasmPlayer.duration > 0) {
        const percent = (wasmPlayer.currentTime / wasmPlayer.duration) * 100;
        progressFill.style.width = percent + '%';
    }
    
    if (timeDisplay) {
        timeDisplay.textContent = `${formatTime(wasmPlayer.currentTime)} / ${formatTime(wasmPlayer.duration)}`;
    }
}

function formatTime(seconds) {
    if (!seconds || isNaN(seconds)) return '0:00';
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    if (hrs > 0) {
        return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function wasmTogglePlayPause() {
    const videoEl = wasmPlayer.videoElement;
    if (!videoEl) return;
    
    if (videoEl.paused) {
        videoEl.play();
        wasmPlayer.isPaused = false;
        document.getElementById('wasm-play-pause').textContent = '⏸️';
    } else {
        videoEl.pause();
        wasmPlayer.isPaused = true;
        document.getElementById('wasm-play-pause').textContent = '▶️';
    }
}

function wasmSetVolume(value) {
    wasmPlayer.volume = value / 100;
    if (wasmPlayer.videoElement) {
        wasmPlayer.videoElement.volume = wasmPlayer.volume;
    }
}

function wasmSeek(event) {
    const videoEl = wasmPlayer.videoElement;
    if (!videoEl || !wasmPlayer.duration) return;
    
    const progressBar = document.getElementById('wasm-progress-bar');
    const rect = progressBar.getBoundingClientRect();
    const clickX = event.clientX - rect.left;
    const percent = clickX / rect.width;
    const seekTime = percent * wasmPlayer.duration;
    
    videoEl.currentTime = seekTime;
    wasmPlayer.currentTime = seekTime;
    updateWasmProgress();
}

function wasmToggleFullscreen() {
    const container = document.getElementById('wasm-player-container');
    if (document.fullscreenElement) {
        document.exitFullscreen();
    } else {
        container?.requestFullscreen();
    }
}

function stopWasmPlayback() {
    wasmPlayer.isPlaying = false;
    wasmPlayer.isPaused = false;
    wasmPlayer.isLoading = false;
    
    // Abort any ongoing fetch
    if (wasmPlayer.abortController) {
        wasmPlayer.abortController.abort();
        wasmPlayer.abortController = null;
    }
    
    // Stop video element
    if (wasmPlayer.videoElement) {
        wasmPlayer.videoElement.pause();
        wasmPlayer.videoElement.src = '';
        wasmPlayer.videoElement.style.display = 'none';
    }
    
    // Revoke blob URL
    if (wasmPlayer.transcodedUrl) {
        URL.revokeObjectURL(wasmPlayer.transcodedUrl);
        wasmPlayer.transcodedUrl = null;
    }
    
    wasmPlayer.currentTime = 0;
    wasmPlayer.duration = 0;
    wasmPlayer.bytesLoaded = 0;
    wasmPlayer.totalBytes = 0;
}

// ==================== END WASM PLAYER ====================

// Transcoding state
let transcodeAvailable = null;

async function checkTranscodeAvailable() {
    if (transcodeAvailable !== null) return transcodeAvailable;
    
    try {
        const res = await fetch('/api/transcode/check');
        const data = await res.json();
        transcodeAvailable = data.available;
        return transcodeAvailable;
    } catch (e) {
        transcodeAvailable = false;
        return false;
    }
}

async function playWithTranscoding() {
    const currentMedia = state.watch.playlist[state.watch.currentIndex];
    if (!currentMedia) {
        addConsoleLog('No media to transcode', 'error');
        return;
    }
    
    hideCodecError();
    
    // Check if transcoding is available
    const available = await checkTranscodeAvailable();
    if (!available) {
        addConsoleLog('Transcoding not available - FFmpeg not installed on server', 'error');
        const statusEl = document.getElementById('transcode-status');
        if (statusEl) {
            statusEl.innerHTML = '❌ FFmpeg not installed on server. Install FFmpeg to enable transcoding.';
            statusEl.style.color = 'var(--error)';
        }
        return;
    }
    
    // Get quality setting
    const qualitySelect = document.getElementById('transcode-quality');
    const quality = qualitySelect ? qualitySelect.value : '720p';
    
    // Map quality to resolution and bitrate
    const qualitySettings = {
        '1080p': { res: '1920x1080', vb: '4000k', ab: '192k' },
        '720p': { res: '1280x720', vb: '2500k', ab: '192k' },
        '480p': { res: '854x480', vb: '1500k', ab: '128k' },
        '360p': { res: '640x360', vb: '800k', ab: '128k' }
    };
    
    const settings = qualitySettings[quality] || qualitySettings['720p'];
    
    // Build transcode URL
    const streamUrl = currentMedia.stream_url;
    // Extract messageID and hash from stream URL
    const urlMatch = streamUrl.match(/\/stream\/(\d+)\/([^\/]+)/);
    if (!urlMatch) {
        addConsoleLog('Invalid stream URL format', 'error');
        return;
    }
    
    const [, messageID, hash] = urlMatch;
    const transcodeUrl = `/transcode/${messageID}/${hash}?vb=${settings.vb}&ab=${settings.ab}&res=${settings.res}`;
    
    // Show loading state
    const statusEl = document.getElementById('transcode-status');
    const btnTranscode = document.getElementById('btn-transcode');
    if (statusEl) {
        statusEl.innerHTML = '<span class="transcode-loading"><span class="spinner"></span> Starting transcode...</span>';
    }
    if (btnTranscode) {
        btnTranscode.disabled = true;
        btnTranscode.textContent = '🔄 Transcoding...';
    }
    
    addConsoleLog(`Starting transcode at ${quality}...`, 'info');
    
    // Play transcoded stream
    const video = document.getElementById('watch-video-player');
    if (!video) return;
    
    // Cleanup HLS if active
    if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
    }
    
    video.src = transcodeUrl;
    video.load();
    
    // Wait for playback to start or error
    const playPromise = video.play();
    
    playPromise.then(() => {
        hideCodecError();
        addConsoleLog(`Playing transcoded stream at ${quality}`, 'info');
    }).catch(e => {
        console.log('Transcode playback issue:', e);
        if (statusEl) {
            statusEl.innerHTML = '⏳ Buffering transcode... (this may take a moment)';
        }
    });
    
    // Reset button after some time
    setTimeout(() => {
        if (btnTranscode) {
            btnTranscode.disabled = false;
            btnTranscode.textContent = '🔄 Transcode & Play';
        }
    }, 3000);
}

// Check transcode availability on page load
document.addEventListener('DOMContentLoaded', () => {
    checkTranscodeAvailable().then(available => {
        if (!available) {
            const btnTranscode = document.getElementById('btn-transcode');
            if (btnTranscode) {
                btnTranscode.title = 'FFmpeg required on server';
            }
        }
    });
});

// Transcode with specific quality from context menu
async function transcodeWithQuality(quality) {
    hideAllContextMenus();
    
    const currentMedia = state.watch.playlist[state.watch.currentIndex];
    if (!currentMedia) {
        addConsoleLog('No media to transcode', 'error');
        return;
    }
    
    // Check if transcoding is available
    const available = await checkTranscodeAvailable();
    if (!available) {
        addConsoleLog('Transcoding not available - FFmpeg not installed on server', 'error');
        return;
    }
    
    // Map quality to resolution and bitrate
    const qualitySettings = {
        '1080p': { res: '1920x1080', vb: '4000k', ab: '192k' },
        '720p': { res: '1280x720', vb: '2500k', ab: '192k' },
        '480p': { res: '854x480', vb: '1500k', ab: '128k' },
        '360p': { res: '640x360', vb: '800k', ab: '128k' }
    };
    
    const settings = qualitySettings[quality] || qualitySettings['720p'];
    
    // Build transcode URL
    const streamUrl = currentMedia.stream_url;
    const urlMatch = streamUrl.match(/\/stream\/(\d+)\/([^\/]+)/);
    if (!urlMatch) {
        addConsoleLog('Invalid stream URL format', 'error');
        return;
    }
    
    const [, messageID, hash] = urlMatch;
    const transcodeUrl = `/transcode/${messageID}/${hash}?vb=${settings.vb}&ab=${settings.ab}&res=${settings.res}`;
    
    addConsoleLog(`Starting transcode at ${quality}...`, 'info');
    
    // Play transcoded stream
    const video = document.getElementById('watch-video-player');
    if (!video) return;
    
    // Cleanup HLS if active
    if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
    }
    
    video.src = transcodeUrl;
    video.load();
    video.play().catch(e => {
        console.log('Transcode playback starting...', e);
    });
    
    hideCodecError();
}

// Set playback mode (Default/Transcode/WASM) from the track controls
function setPlaybackMode(mode) {
    // Update button states
    document.querySelectorAll('.playback-mode-btn').forEach(btn => {
        btn.classList.remove('active');
    });
    
    const activeBtn = document.getElementById(`playback-mode-${mode}`);
    if (activeBtn) {
        activeBtn.classList.add('active');
    }
    
    const currentMedia = state.watch.playlist[state.watch.currentIndex];
    if (!currentMedia) {
        addConsoleLog('No media selected - select media first', 'warning');
        return;
    }
    
    switch (mode) {
        case 'default':
            // Stop WASM player if active
            hideWasmPlayer();
            // Play with native player
            const video = document.getElementById('watch-video-player');
            if (video && currentMedia.stream_url) {
                if (hlsInstance) {
                    hlsInstance.destroy();
                    hlsInstance = null;
                }
                video.src = currentMedia.stream_url;
                video.load();
                video.play().catch(e => console.log('Play starting...'));
            }
            addConsoleLog('Switched to Native playback', 'info');
            break;
            
        case 'transcode':
            hideWasmPlayer();
            playWithTranscoding();
            addConsoleLog('Switched to Server Transcode mode', 'info');
            break;
            
        case 'wasm':
            playWithWASM();
            addConsoleLog('Switched to WASM playback', 'info');
            break;
    }
}

function setupPlayerContextMenu(video) {
    const wrapper = document.getElementById('watch-player-wrapper');
    const contextMenu = document.getElementById('player-context-menu');
    if (!wrapper || !contextMenu) return;
    
    // Store original parent for context menu
    const originalParent = contextMenu.parentElement;
    
    // Right-click handler - works in normal and fullscreen mode
    const handleContextMenu = (e) => {
        e.preventDefault();
        hideAllContextMenus();
        
        // In fullscreen, move context menu inside the fullscreen element
        if (document.fullscreenElement) {
            if (contextMenu.parentElement !== document.fullscreenElement) {
                document.fullscreenElement.appendChild(contextMenu);
                // Also move submenus
                document.querySelectorAll('.context-submenu').forEach(submenu => {
                    document.fullscreenElement.appendChild(submenu);
                });
            }
            
            // Use fixed positioning in fullscreen
            contextMenu.style.position = 'fixed';
            contextMenu.style.left = e.clientX + 'px';
            contextMenu.style.top = e.clientY + 'px';
            
            // Adjust if off screen
            const menuWidth = 220;
            const menuHeight = 400;
            if (e.clientX + menuWidth > window.innerWidth) {
                contextMenu.style.left = (e.clientX - menuWidth) + 'px';
            }
            if (e.clientY + menuHeight > window.innerHeight) {
                contextMenu.style.top = Math.max(10, e.clientY - menuHeight) + 'px';
            }
        } else {
            // In normal mode, ensure menu is back in original parent
            if (contextMenu.parentElement !== originalParent) {
                originalParent.appendChild(contextMenu);
                document.querySelectorAll('.context-submenu').forEach(submenu => {
                    originalParent.appendChild(submenu);
                });
            }
            
            // Use absolute positioning relative to wrapper
            const rect = wrapper.getBoundingClientRect();
            let x = e.clientX - rect.left;
            let y = e.clientY - rect.top;
            
            // Keep menu within bounds
            const menuWidth = 220;
            const menuHeight = 400;
            if (x + menuWidth > rect.width) x = rect.width - menuWidth;
            if (y + menuHeight > rect.height) y = rect.height - menuHeight;
            if (x < 0) x = 10;
            if (y < 0) y = 10;
            
            contextMenu.style.position = 'absolute';
            contextMenu.style.left = x + 'px';
            contextMenu.style.top = y + 'px';
        }
        
        contextMenu.classList.add('visible');
        
        // Update menu items state
        updateContextMenuState(video);
    };
    
    wrapper.addEventListener('contextmenu', handleContextMenu);
    
    // Also add to WASM player container for fullscreen support
    const wasmContainer = document.getElementById('wasm-player-container');
    if (wasmContainer) {
        wasmContainer.addEventListener('contextmenu', handleContextMenu);
    }
    
    // Handle fullscreen change - restore menu position when exiting
    document.addEventListener('fullscreenchange', () => {
        if (!document.fullscreenElement) {
            // Exiting fullscreen - move menus back
            if (contextMenu.parentElement !== originalParent) {
                originalParent.appendChild(contextMenu);
                document.querySelectorAll('.context-submenu').forEach(submenu => {
                    originalParent.appendChild(submenu);
                });
            }
            hideAllContextMenus();
        }
    });
    
    // Submenu hover handlers
    const submenuItems = contextMenu.querySelectorAll('.has-submenu');
    submenuItems.forEach(item => {
        item.addEventListener('mouseenter', (e) => {
            showSubmenu(item, wrapper);
        });
        item.addEventListener('mouseleave', (e) => {
            // Delay hiding to allow moving to submenu
            setTimeout(() => {
                const submenuId = item.dataset.submenu;
                const submenu = document.getElementById('submenu-' + submenuId);
                if (submenu && !submenu.matches(':hover')) {
                    submenu.classList.remove('visible');
                }
            }, 100);
        });
    });
    
    // Click outside to close
    document.addEventListener('click', (e) => {
        if (!contextMenu.contains(e.target)) {
            hideAllContextMenus();
        }
    });
    
    // Close on video controls interaction
    video.addEventListener('play', hideAllContextMenus);
    video.addEventListener('pause', hideAllContextMenus);
    video.addEventListener('seeking', hideAllContextMenus);
    
    // Close on ESC key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            hideAllContextMenus();
        }
    });
}

function showSubmenu(item, wrapper) {
    const submenuId = item.dataset.submenu;
    const submenu = document.getElementById('submenu-' + submenuId);
    if (!submenu) return;
    
    // Hide other submenus
    document.querySelectorAll('.context-submenu').forEach(s => {
        if (s.id !== 'submenu-' + submenuId) s.classList.remove('visible');
    });
    
    // Position submenu
    const itemRect = item.getBoundingClientRect();
    
    // In fullscreen, use fixed positioning
    if (document.fullscreenElement) {
        submenu.style.position = 'fixed';
    } else {
        submenu.style.position = 'absolute';
    }
    
    // Position to the right of the menu item
    let left = itemRect.right + 5;
    let top = itemRect.top;
    
    // Keep within viewport
    const submenuWidth = 180;
    const submenuHeight = 200;
    if (left + submenuWidth > window.innerWidth) {
        left = itemRect.left - submenuWidth - 5;
    }
    if (top + submenuHeight > window.innerHeight) {
        top = window.innerHeight - submenuHeight - 10;
    }
    
    submenu.style.left = left + 'px';
    submenu.style.top = top + 'px';
    submenu.classList.add('visible');
    
    // Keep submenu visible on hover
    submenu.addEventListener('mouseleave', () => {
        submenu.classList.remove('visible');
    });
}

function hideAllContextMenus() {
    document.getElementById('player-context-menu')?.classList.remove('visible');
    document.querySelectorAll('.context-submenu').forEach(s => s.classList.remove('visible'));
}

function updateContextMenuState(video) {
    // Update video tracks submenu
    const videoTracksMenu = document.getElementById('submenu-video-tracks');
    const audioTracksMenu = document.getElementById('submenu-audio-tracks');
    const subtitleTracksMenu = document.getElementById('submenu-subtitle-tracks');
    
    // Video tracks (HLS)
    if (hlsInstance && hlsInstance.levels) {
        videoTracksMenu.innerHTML = hlsInstance.levels.map((level, i) => {
            const active = hlsInstance.currentLevel === i ? 'active' : '';
            const label = level.height ? `${level.height}p` : `Track ${i + 1}`;
            const bitrate = level.bitrate ? ` (${Math.round(level.bitrate / 1000)}kbps)` : '';
            return `<div class="context-menu-item ${active}" onclick="switchVideoTrack(${i})">${label}${bitrate}</div>`;
        }).join('') || '<div class="context-menu-item" style="opacity:0.5">No video tracks</div>';
    } else {
        videoTracksMenu.innerHTML = '<div class="context-menu-item" style="opacity:0.5">No video tracks</div>';
    }
    
    // Audio tracks (HLS or native)
    if (hlsInstance && hlsInstance.audioTracks && hlsInstance.audioTracks.length > 0) {
        audioTracksMenu.innerHTML = hlsInstance.audioTracks.map((track, i) => {
            const active = hlsInstance.audioTrack === i ? 'active' : '';
            const label = track.name || track.lang || `Track ${i + 1}`;
            return `<div class="context-menu-item ${active}" onclick="switchAudioTrack(${i})">${label}</div>`;
        }).join('');
    } else if (video.audioTracks && video.audioTracks.length > 0) {
        let html = '';
        for (let i = 0; i < video.audioTracks.length; i++) {
            const track = video.audioTracks[i];
            const active = track.enabled ? 'active' : '';
            const label = track.label || track.language || `Track ${i + 1}`;
            html += `<div class="context-menu-item ${active}" onclick="switchAudioTrack(${i})">${label}</div>`;
        }
        audioTracksMenu.innerHTML = html;
    } else {
        audioTracksMenu.innerHTML = '<div class="context-menu-item" style="opacity:0.5">No audio tracks</div>';
    }
    
    // Subtitle tracks (HLS or native)
    subtitleTracksMenu.innerHTML = '<div class="context-menu-item" onclick="switchSubtitleTrack(-1)">Off</div>';
    if (hlsInstance && hlsInstance.subtitleTracks && hlsInstance.subtitleTracks.length > 0) {
        subtitleTracksMenu.innerHTML += hlsInstance.subtitleTracks.map((track, i) => {
            const active = hlsInstance.subtitleTrack === i ? 'active' : '';
            const label = track.name || track.lang || `Track ${i + 1}`;
            return `<div class="context-menu-item ${active}" onclick="switchSubtitleTrack(${i})">${label}</div>`;
        }).join('');
    } else if (video.textTracks && video.textTracks.length > 0) {
        for (let i = 0; i < video.textTracks.length; i++) {
            const track = video.textTracks[i];
            const active = track.mode === 'showing' ? 'active' : '';
            const label = track.label || track.language || `Track ${i + 1}`;
            subtitleTracksMenu.innerHTML += `<div class="context-menu-item ${active}" onclick="switchSubtitleTrack(${i})">${label}</div>`;
        }
    }
    
    // Update playback speed checkmarks
    const speedMenu = document.getElementById('submenu-playback-speed');
    const currentSpeed = video.playbackRate;
    speedMenu.querySelectorAll('.context-menu-item').forEach(item => {
        const speedMatch = item.textContent.match(/^([\d.]+)x/);
        if (speedMatch) {
            const speed = parseFloat(speedMatch[1]);
            item.classList.toggle('active', Math.abs(speed - currentSpeed) < 0.01);
        }
    });
}

function updateTrackSelectors(video) {
    const videoSelect = document.getElementById('video-track-select');
    const audioSelect = document.getElementById('audio-track-select');
    const subtitleSelect = document.getElementById('subtitle-track-select');
    
    // ALWAYS keep selectors enabled for user interaction
    videoSelect.disabled = false;
    audioSelect.disabled = false;
    subtitleSelect.disabled = false;
    
    // Video tracks (HLS levels or single default)
    if (hlsInstance && hlsInstance.levels && hlsInstance.levels.length > 0) {
        videoSelect.innerHTML = '<option value="-1">Auto</option>' + 
            hlsInstance.levels.map((level, i) => {
                const label = level.height ? `${level.height}p` : `Track ${i + 1}`;
                return `<option value="${i}">${label}</option>`;
            }).join('');
        videoSelect.value = hlsInstance.currentLevel;
    } else {
        // Show at least one track option
        videoSelect.innerHTML = '<option value="-1">Track 1 (Default)</option>';
    }
    
    // Audio tracks - always show at least one
    if (hlsInstance && hlsInstance.audioTracks && hlsInstance.audioTracks.length > 0) {
        audioSelect.innerHTML = hlsInstance.audioTracks.map((track, i) => {
            const label = track.name || track.lang || `Track ${i + 1}`;
            return `<option value="${i}">${label}</option>`;
        }).join('');
        audioSelect.value = hlsInstance.audioTrack;
    } else if (video.audioTracks && video.audioTracks.length > 0) {
        let html = '';
        for (let i = 0; i < video.audioTracks.length; i++) {
            const track = video.audioTracks[i];
            const label = track.label || track.language || `Track ${i + 1}`;
            html += `<option value="${i}">${label}</option>`;
        }
        audioSelect.innerHTML = html;
    } else {
        // Show at least one track option
        audioSelect.innerHTML = '<option value="-1">Track 1 (Default)</option>';
    }
    
    // Subtitle tracks - always show Off plus any available
    subtitleSelect.innerHTML = '<option value="-1">Off</option>';
    if (hlsInstance && hlsInstance.subtitleTracks && hlsInstance.subtitleTracks.length > 0) {
        subtitleSelect.innerHTML += hlsInstance.subtitleTracks.map((track, i) => {
            const label = track.name || track.lang || `Track ${i + 1}`;
            return `<option value="${i}">${label}</option>`;
        }).join('');
        subtitleSelect.value = hlsInstance.subtitleTrack;
    } else if (video.textTracks && video.textTracks.length > 0) {
        for (let i = 0; i < video.textTracks.length; i++) {
            const track = video.textTracks[i];
            const label = track.label || track.language || `Track ${i + 1}`;
            subtitleSelect.innerHTML += `<option value="${i}">${label}</option>`;
        }
    }
}

function playerContextAction(action) {
    const video = document.getElementById('watch-video-player');
    if (!video) return;
    
    hideAllContextMenus();
    
    switch (action) {
        case 'play-pause':
            if (video.paused) video.play();
            else video.pause();
            break;
        case 'pip':
            if (document.pictureInPictureElement) {
                document.exitPictureInPicture();
            } else if (video.requestPictureInPicture) {
                video.requestPictureInPicture().catch(e => console.log('PiP failed:', e));
            }
            break;
        case 'fullscreen':
            if (document.fullscreenElement) {
                document.exitFullscreen();
            } else {
                video.requestFullscreen().catch(e => console.log('Fullscreen failed:', e));
            }
            break;
        case 'download':
            if (video.src) {
                const a = document.createElement('a');
                a.href = video.src;
                a.download = '';
                a.click();
            }
            break;
        case 'copy-url':
            if (video.src) {
                navigator.clipboard.writeText(video.src).then(() => {
                    addConsoleLog('Stream URL copied to clipboard', 'info');
                });
            }
            break;
        case 'wasm':
            playWithWASM();
            break;
    }
}

function setPlaybackSpeed(speed) {
    const video = document.getElementById('watch-video-player');
    if (video) {
        video.playbackRate = speed;
        addConsoleLog(`Playback speed: ${speed}x`, 'info');
    }
    hideAllContextMenus();
}

function switchVideoTrack(index) {
    if (hlsInstance) {
        hlsInstance.currentLevel = parseInt(index);
        const level = hlsInstance.levels[index];
        const label = level?.height ? `${level.height}p` : `Track ${parseInt(index) + 1}`;
        addConsoleLog(`Video track: ${index < 0 ? 'Auto' : label}`, 'info');
    }
    
    // Update dropdown
    const select = document.getElementById('video-track-select');
    if (select) select.value = index;
    
    hideAllContextMenus();
}

function switchAudioTrack(index) {
    const video = document.getElementById('watch-video-player');
    index = parseInt(index);
    
    if (hlsInstance && hlsInstance.audioTracks && hlsInstance.audioTracks.length > 0) {
        hlsInstance.audioTrack = index;
        const track = hlsInstance.audioTracks[index];
        const label = track?.name || track?.lang || `Track ${index + 1}`;
        addConsoleLog(`Audio track: ${label}`, 'info');
    } else if (video && video.audioTracks) {
        for (let i = 0; i < video.audioTracks.length; i++) {
            video.audioTracks[i].enabled = (i === index);
        }
        const track = video.audioTracks[index];
        const label = track?.label || track?.language || `Track ${index + 1}`;
        addConsoleLog(`Audio track: ${label}`, 'info');
    }
    
    // Update dropdown
    const select = document.getElementById('audio-track-select');
    if (select) select.value = index;
    
    hideAllContextMenus();
}

function switchSubtitleTrack(index) {
    const video = document.getElementById('watch-video-player');
    index = parseInt(index);
    
    if (hlsInstance && hlsInstance.subtitleTracks && hlsInstance.subtitleTracks.length > 0) {
        hlsInstance.subtitleTrack = index;
        if (index >= 0) {
            const track = hlsInstance.subtitleTracks[index];
            const label = track?.name || track?.lang || `Track ${index + 1}`;
            addConsoleLog(`Subtitles: ${label}`, 'info');
        } else {
            addConsoleLog('Subtitles: Off', 'info');
        }
    } else if (video && video.textTracks) {
        for (let i = 0; i < video.textTracks.length; i++) {
            video.textTracks[i].mode = (i === index) ? 'showing' : 'hidden';
        }
        if (index >= 0) {
            const track = video.textTracks[index];
            const label = track?.label || track?.language || `Track ${index + 1}`;
            addConsoleLog(`Subtitles: ${label}`, 'info');
        } else {
            addConsoleLog('Subtitles: Off', 'info');
        }
    }
    
    // Update dropdown
    const select = document.getElementById('subtitle-track-select');
    if (select) select.value = index;
    
    hideAllContextMenus();
}

function renderWatchMediaGrid() {
    const container = document.getElementById('watch-media-grid');
    if (!container) return;
    
    let filtered = [...state.watch.media];
    
    // Apply extension filters
    if (state.watch.extensionFilters.length > 0) {
        filtered = filtered.filter(m => {
            const ext = (m.file_name || '').split('.').pop()?.toLowerCase() || '';
            return state.watch.extensionFilters.includes(ext);
        });
    }
    
    // Apply search
    if (state.watch.searchQueries.length > 0) {
        filtered = filtered.filter(m => {
            const searchText = state.watch.caseSensitive
                ? (m.title || m.file_name || '')
                : (m.title || m.file_name || '').toLowerCase();
            
            return state.watch.searchQueries.some(query => {
                const q = state.watch.caseSensitive ? query : query.toLowerCase();
                return searchText.includes(q);
            });
        });
    }
    
    // Apply sorting with natural sort for proper numeric ordering
    if (state.watch.sortField) {
        filtered.sort((a, b) => {
            let valA, valB;
            let useNaturalSort = false;
            switch (state.watch.sortField) {
                case 'title':
                    valA = (a.title || a.file_name || '').toLowerCase();
                    valB = (b.title || b.file_name || '').toLowerCase();
                    useNaturalSort = true;
                    break;
                case 'created_at':
                    valA = new Date(a.created_at || 0).getTime();
                    valB = new Date(b.created_at || 0).getTime();
                    break;
                case 'extension':
                    valA = (a.file_name || '').split('.').pop()?.toLowerCase() || '';
                    valB = (b.file_name || '').split('.').pop()?.toLowerCase() || '';
                    break;
                default:
                    return 0;
            }
            let result;
            if (useNaturalSort) {
                result = naturalCompare(valA, valB);
            } else if (valA < valB) {
                result = -1;
            } else if (valA > valB) {
                result = 1;
            } else {
                result = 0;
            }
            return state.watch.sortDirection === 'asc' ? result : -result;
        });
    }
    
    // Filter by current folder
    filtered = filtered.filter(m => (m.folder_id || 0) === state.watch.currentFolderID);
    
    // Update count
    document.getElementById('watch-media-count').textContent = `${filtered.length} items`;
    
    // Update address bar
    updateAddressBar('watch');
    
    // Build folder boxes
    const folderHTML = buildFolderBoxesHTML('watch');
    
    if (filtered.length === 0 && !folderHTML) {
        container.innerHTML = '<div class="empty-state"><div class="empty-state-icon">📭</div><div class="empty-state-title">No Media Found</div><div class="empty-state-text">Try adjusting your search or filters.</div></div>';
        return;
    }
    
    const mediaHTML = filtered.map(media => {
        const isSelected = state.watch.selectedItems.includes(media.id);
        const selectionIndex = state.watch.selectedItems.indexOf(media.id);
        const title = media.title || media.file_name || 'Untitled';
        const icon = getMediaIcon(media.mime_type);
        const hasThumbnail = media.thumbnail_url && media.thumbnail_url.length > 0;
        const isPlayable = isMediaPlayable(media.file_name);
        
        // Selection badge - only show when 2+ items are selected
        const showBadge = isSelected && state.watch.selectedItems.length >= 2;
        const selectionBadge = showBadge ? `<div class="selection-badge">${selectionIndex + 1}</div>` : '';
        
        // Build thumbnail or icon display
        let thumbnailHTML;
        if (hasThumbnail) {
            thumbnailHTML = `<img src="${media.thumbnail_url}" alt="" class="media-thumbnail" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                             <div class="no-thumbnail-placeholder" style="display: none;"><span class="placeholder-icon">${icon}</span><span class="placeholder-text">No Thumbnail</span></div>`;
        } else {
            thumbnailHTML = `<div class="no-thumbnail-placeholder"><span class="placeholder-icon">${icon}</span><span class="placeholder-text">No Thumbnail</span></div>`;
        }
        
        return `
            <div class="media-box ${isSelected ? 'selected' : ''} ${!isPlayable ? 'not-playable' : ''}" 
                 data-id="${media.id}" 
                 onclick="toggleWatchMediaSelection(${media.id})"
                 draggable="false"
                 ondragstart="return false;">
                ${selectionBadge}
                <div class="media-thumbnail-container">
                    ${thumbnailHTML}
                </div>
                <div class="media-caption">${escapeHtml(title)}</div>
                <div class="media-details">
                    <span>${formatSize(media.file_size)}</span>
                    <span>${media.mime_type ? media.mime_type.split('/')[1] : 'file'}</span>
                </div>
            </div>
        `;
    }).join('');
    
    container.innerHTML = folderHTML + mediaHTML;
}

function isMediaPlayable(fileName) {
    if (!fileName) return false;
    const ext = fileName.split('.').pop()?.toLowerCase() || '';
    const playableExts = ['mp4', 'webm', 'ogg', 'mp3', 'wav', 'flac', 'aac', 'm4a', 'mkv', 'avi', 'mov'];
    return playableExts.includes(ext);
}

function toggleWatchMediaSelection(id) {
    const index = state.watch.selectedItems.indexOf(id);
    if (index > -1) {
        state.watch.selectedItems.splice(index, 1);
    } else {
        state.watch.selectedItems.push(id);
    }
    renderWatchMediaGrid();
    updateWatchButtonStates();
}

function updateWatchButtonStates() {
    const hasSelection = state.watch.selectedItems.length > 0;
    
    document.getElementById('btn-watch-play').disabled = !hasSelection;
    document.getElementById('btn-watch-add-playlist').disabled = !hasSelection;
    document.getElementById('btn-watch-clear-selection').style.display = hasSelection ? 'inline-flex' : 'none';
}

function clearWatchSelection() {
    state.watch.selectedItems = [];
    renderWatchMediaGrid();
    updateWatchButtonStates();
}

// Play selected media
function playSelectedMedia() {
    if (state.watch.selectedItems.length === 0) return;
    
    // Get selected media items in selection order
    const selectedMedia = state.watch.selectedItems.map(id => 
        state.watch.media.find(m => m.id === id)
    ).filter(Boolean);
    
    // Clear current playlist and add selected items
    state.watch.playlist = selectedMedia;
    state.watch.currentIndex = 0;
    
    // Start playback
    playCurrentItem();
    
    // Update playlist UI
    renderWatchPlaylist();
    
    // Clear selection
    clearWatchSelection();
    
    addConsoleLog(`Playing ${selectedMedia.length} item(s)`, 'info');
}

// Add to playlist without starting playback
function addToWatchPlaylist() {
    if (state.watch.selectedItems.length === 0) return;
    
    // Get selected media items in selection order
    const selectedMedia = state.watch.selectedItems.map(id => 
        state.watch.media.find(m => m.id === id)
    ).filter(Boolean);
    
    // Add to existing playlist
    const wasEmpty = state.watch.playlist.length === 0;
    state.watch.playlist.push(...selectedMedia);
    
    // If playlist was empty and player not playing, start playback
    if (wasEmpty && !state.watch.isPlaying) {
        state.watch.currentIndex = 0;
        playCurrentItem();
    }
    
    // Update playlist UI
    renderWatchPlaylist();
    
    // Clear selection
    clearWatchSelection();
    
    addConsoleLog(`Added ${selectedMedia.length} item(s) to playlist`, 'info');
}

// Cache for media metadata (duration, etc.)
const mediaMetadataCache = {};

// Fetch actual media duration from server (uses FFprobe)
async function fetchMediaMetadata(mediaId) {
    if (mediaMetadataCache[mediaId]) {
        return mediaMetadataCache[mediaId];
    }
    
    try {
        const response = await fetch(`/api/media/${mediaId}/metadata`);
        if (response.ok) {
            const metadata = await response.json();
            mediaMetadataCache[mediaId] = metadata;
            return metadata;
        }
    } catch (e) {
        console.log('Failed to fetch media metadata:', e);
    }
    return null;
}

function playCurrentItem() {
    if (state.watch.currentIndex < 0 || state.watch.currentIndex >= state.watch.playlist.length) {
        return;
    }
    
    const media = state.watch.playlist[state.watch.currentIndex];
    const video = document.getElementById('watch-video-player');
    const overlay = document.getElementById('watch-player-overlay');
    const nowPlayingTitle = document.getElementById('now-playing-title');
    
    if (!video || !media) return;
    
    // Hide any previous codec error
    hideCodecError();
    
    // Destroy previous HLS instance
    if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
    }
    
    const streamUrl = media.stream_url;
    const isHLS = streamUrl.includes('.m3u8') || streamUrl.includes('hls');
    
    // Fetch actual duration from server (async, will update UI when ready)
    if (media.message_id) {
        fetchMediaMetadata(media.message_id).then(metadata => {
            if (metadata && metadata.duration && metadata.duration > 0) {
                // Store the actual duration for reference
                media.actualDuration = metadata.duration;
                
                // If browser duration is wrong (much shorter), show indicator
                if (video.duration && video.duration < metadata.duration * 0.9) {
                    showDurationIndicator(metadata.duration);
                }
            }
        });
    }
    
    // Try to use HLS.js for HLS streams
    if (isHLS && typeof Hls !== 'undefined' && Hls.isSupported()) {
        hlsInstance = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 90
        });
        
        hlsInstance.loadSource(streamUrl);
        hlsInstance.attachMedia(video);
        
        hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
            video.play().catch(e => console.log('Autoplay prevented:', e));
            updateTrackSelectors(video);
        });
        
        hlsInstance.on(Hls.Events.ERROR, (event, data) => {
            if (data.fatal) {
                console.error('HLS fatal error:', data);
                // Fallback to native
                video.src = streamUrl;
                video.load();
                video.play().catch(e => console.log('Autoplay prevented:', e));
            }
        });
        
        // Track level switching
        hlsInstance.on(Hls.Events.LEVEL_SWITCHED, () => {
            updateTrackSelectors(video);
        });
        
        hlsInstance.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => {
            updateTrackSelectors(video);
        });
        
        hlsInstance.on(Hls.Events.SUBTITLE_TRACK_SWITCH, () => {
            updateTrackSelectors(video);
        });
    } else {
        // Native playback for direct streams
        video.src = streamUrl;
        video.load();
        video.play().catch(e => console.log('Autoplay prevented:', e));
        
        // Update track selectors after metadata loads
        video.addEventListener('loadedmetadata', () => {
            updateTrackSelectors(video);
            
            // Check if duration seems wrong (compare with actual if available)
            if (media.actualDuration && video.duration < media.actualDuration * 0.9) {
                showDurationIndicator(media.actualDuration);
            }
        }, { once: true });
        
        // Also listen for duration changes
        video.addEventListener('durationchange', () => {
            // If we have actual duration and video reports wrong duration, show correct one
            if (media.actualDuration && video.duration < media.actualDuration * 0.9) {
                showDurationIndicator(media.actualDuration);
            } else {
                hideDurationIndicator();
            }
        });
    }
    
    // Hide overlay
    overlay?.classList.add('hidden');
    
    // Update now playing
    nowPlayingTitle.textContent = media.title || media.file_name || 'Unknown';
    
    // Update playlist UI to highlight current
    renderWatchPlaylist();
}

// Show actual duration indicator when browser duration is wrong
function showDurationIndicator(actualDuration) {
    let indicator = document.getElementById('actual-duration-indicator');
    if (!indicator) {
        indicator = document.createElement('div');
        indicator.id = 'actual-duration-indicator';
        indicator.className = 'actual-duration-indicator';
        const wrapper = document.getElementById('watch-player-wrapper');
        if (wrapper) {
            wrapper.appendChild(indicator);
        }
    }
    indicator.innerHTML = `<span>📏 Actual Duration: ${formatTime(actualDuration)}</span>`;
    indicator.style.display = 'block';
}

function hideDurationIndicator() {
    const indicator = document.getElementById('actual-duration-indicator');
    if (indicator) {
        indicator.style.display = 'none';
    }
}

function playNextInPlaylist() {
    if (state.watch.currentIndex < state.watch.playlist.length - 1) {
        state.watch.currentIndex++;
        playCurrentItem();
    } else {
        // End of playlist
        state.watch.isPlaying = false;
        addConsoleLog('Playlist ended', 'info');
    }
}

function playPlaylistItem(index) {
    if (index >= 0 && index < state.watch.playlist.length) {
        state.watch.currentIndex = index;
        playCurrentItem();
    }
}

function removeFromPlaylist(index) {
    if (index < 0 || index >= state.watch.playlist.length) return;
    
    const wasPlaying = index === state.watch.currentIndex;
    state.watch.playlist.splice(index, 1);
    
    // Adjust current index
    if (index < state.watch.currentIndex) {
        state.watch.currentIndex--;
    } else if (wasPlaying) {
        // If we removed current, play next (or stop if empty)
        if (state.watch.playlist.length > 0) {
            if (state.watch.currentIndex >= state.watch.playlist.length) {
                state.watch.currentIndex = state.watch.playlist.length - 1;
            }
            playCurrentItem();
        } else {
            state.watch.currentIndex = -1;
            const video = document.getElementById('watch-video-player');
            const overlay = document.getElementById('watch-player-overlay');
            const nowPlayingTitle = document.getElementById('now-playing-title');
            if (video) {
                video.src = '';
                video.load();
            }
            overlay?.classList.remove('hidden');
            nowPlayingTitle.textContent = 'Nothing playing';
        }
    }
    
    renderWatchPlaylist();
}

function clearWatchPlaylist() {
    state.watch.playlist = [];
    state.watch.currentIndex = -1;
    state.watch.isPlaying = false;
    
    // Cleanup HLS instance
    if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
    }
    
    const video = document.getElementById('watch-video-player');
    const overlay = document.getElementById('watch-player-overlay');
    const nowPlayingTitle = document.getElementById('now-playing-title');
    
    if (video) {
        video.src = '';
        video.load();
    }
    overlay?.classList.remove('hidden');
    nowPlayingTitle.textContent = 'Nothing playing';
    
    // Reset track selectors
    resetTrackSelectors();
    
    renderWatchPlaylist();
}

function resetTrackSelectors() {
    const videoSelect = document.getElementById('video-track-select');
    const audioSelect = document.getElementById('audio-track-select');
    const subtitleSelect = document.getElementById('subtitle-track-select');
    
    if (videoSelect) {
        videoSelect.innerHTML = '<option value="-1">Default</option>';
        videoSelect.disabled = true;
    }
    if (audioSelect) {
        audioSelect.innerHTML = '<option value="-1">Default</option>';
        audioSelect.disabled = true;
    }
    if (subtitleSelect) {
        subtitleSelect.innerHTML = '<option value="-1">Off</option>';
        subtitleSelect.disabled = true;
    }
}

function renderWatchPlaylist() {
    const container = document.getElementById('playlist-items');
    const countBadge = document.getElementById('playlist-count');
    const clearBtn = document.getElementById('btn-clear-playlist');
    
    if (!container) return;
    
    countBadge.textContent = state.watch.playlist.length;
    clearBtn.style.display = state.watch.playlist.length > 0 ? 'inline-block' : 'none';
    
    if (state.watch.playlist.length === 0) {
        container.innerHTML = '<div class="playlist-empty">No items in playlist</div>';
        return;
    }
    
    container.innerHTML = state.watch.playlist.map((media, index) => {
        const isActive = index === state.watch.currentIndex;
        const title = media.title || media.file_name || 'Unknown';
        
        return `
            <div class="playlist-item ${isActive ? 'active' : ''}" ondblclick="playPlaylistItem(${index})">
                <span class="playlist-item-number">${isActive ? '▶' : index + 1}</span>
                <span class="playlist-item-title" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
                <button class="playlist-item-remove" onclick="event.stopPropagation(); removeFromPlaylist(${index})">✕</button>
            </div>
        `;
    }).join('');
}

// Watch page extension filters
function renderWatchExtensionFilters() {
    const container = document.getElementById('watch-extension-filter-list');
    if (!container) return;
    
    // Calculate extension counts
    state.watch.extensionCounts = {};
    state.watch.media.forEach(m => {
        const ext = (m.file_name || '').split('.').pop()?.toLowerCase() || 'unknown';
        state.watch.extensionCounts[ext] = (state.watch.extensionCounts[ext] || 0) + 1;
    });
    
    const sorted = Object.entries(state.watch.extensionCounts)
        .sort((a, b) => b[1] - a[1]);
    
    container.innerHTML = sorted.map(([ext, count]) => {
        const isActive = state.watch.extensionFilters.includes(ext);
        return `
            <div class="filter-item ${isActive ? 'active' : ''}" onclick="toggleWatchExtensionFilter('${ext}')">
                <span class="filter-ext">.${ext}</span>
                <span class="filter-count">${count}</span>
            </div>
        `;
    }).join('');
    
    document.getElementById('watch-clear-filters-btn').style.display = 
        state.watch.extensionFilters.length > 0 ? 'inline-block' : 'none';
}

function toggleWatchExtensionFilter(ext) {
    const index = state.watch.extensionFilters.indexOf(ext);
    if (index > -1) {
        state.watch.extensionFilters.splice(index, 1);
    } else {
        state.watch.extensionFilters.push(ext);
    }
    renderWatchExtensionFilters();
    renderWatchMediaGrid();
}

function clearWatchExtensionFilters() {
    state.watch.extensionFilters = [];
    renderWatchExtensionFilters();
    renderWatchMediaGrid();
}

// Watch page search
function handleWatchSearchInput(event) {
    const value = event.target.value;
    if (value.includes(';')) {
        const parts = value.split(';').map(s => s.trim()).filter(Boolean);
        if (parts.length > 0) {
            state.watch.searchQueries.push(...parts);
            event.target.value = '';
            renderWatchSearchTags();
            renderWatchMediaGrid();
        }
    }
}

function handleWatchSearchKeydown(event) {
    if (event.key === 'Enter') {
        const value = event.target.value.trim();
        if (value) {
            state.watch.searchQueries.push(value);
            event.target.value = '';
            renderWatchSearchTags();
            renderWatchMediaGrid();
        }
    } else if (event.key === 'Backspace' && event.target.value === '' && state.watch.searchQueries.length > 0) {
        state.watch.searchQueries.pop();
        renderWatchSearchTags();
        renderWatchMediaGrid();
    }
}

function renderWatchSearchTags() {
    const container = document.getElementById('watch-search-tags');
    if (!container) return;
    
    container.innerHTML = state.watch.searchQueries.map((q, i) => `
        <div class="search-tag">
            <span class="search-tag-text">${escapeHtml(q)}</span>
            <span class="search-tag-remove" onclick="removeWatchSearchTag(${i})">✕</span>
        </div>
    `).join('');
}

function removeWatchSearchTag(index) {
    state.watch.searchQueries.splice(index, 1);
    renderWatchSearchTags();
    renderWatchMediaGrid();
}

function toggleWatchCaseSensitive() {
    state.watch.caseSensitive = !state.watch.caseSensitive;
    const btn = document.getElementById('watch-case-toggle');
    if (btn) {
        btn.classList.toggle('active', state.watch.caseSensitive);
    }
    renderWatchMediaGrid();
}

// Watch page sorting
function handleWatchSortChange() {
    const select = document.getElementById('watch-sort-select');
    state.watch.sortField = select.value;
    document.getElementById('watch-sort-direction-btn').style.display = select.value ? 'inline-flex' : 'none';
    renderWatchMediaGrid();
}

function toggleWatchSortDirection() {
    state.watch.sortDirection = state.watch.sortDirection === 'asc' ? 'desc' : 'asc';
    const btn = document.getElementById('watch-sort-direction-btn');
    btn.textContent = state.watch.sortDirection === 'asc' ? '(A)' : '(Z)';
    renderWatchMediaGrid();
}

function addConsoleLog(message, type = 'info') {
    const now = new Date();
    const time = now.toTimeString().split(' ')[0];
    
    state.consoleLogs.unshift({ time, message, type });
    if (state.consoleLogs.length > 100) state.consoleLogs.pop();
    
    const container = document.getElementById('console-log');
    if (container) {
        container.innerHTML = state.consoleLogs.map(log => `
            <div class="console-line ${log.type}">
                <span class="console-time">[${log.time}]</span>
                ${escapeHtml(log.message)}
            </div>
        `).join('');
    }
}

// ===========================================
// Media Browser Page
// ===========================================
async function loadBrowsePage() {
    await loadMedia();
}

async function loadMedia() {
    const container = document.getElementById('media-grid');
    container.innerHTML = '<div class="loading"><div class="spinner"></div>Loading media...</div>';
    
    try {
        const [media, folders] = await Promise.all([
            fetch(`${API_BASE}/api/media`).then(r => r.json()),
            fetch(`${API_BASE}/api/folders`).then(r => r.json()).catch(() => []),
        ]);
        state.media = media;
        state.folders = folders || [];
        state.watch.folders = folders || [];
        
        // Build extension counts
        buildExtensionCounts();
        renderExtensionFilters();
        
        renderMediaGrid();
        addConsoleLog(`Loaded ${media.length} media items`, 'info');
    } catch (e) {
        console.error('Media load error:', e);
        container.innerHTML = '<div class="empty-state"><div class="empty-state-icon">📭</div><div class="empty-state-title">No Media Found</div><div class="empty-state-text">Forward files to your bot to add media.</div></div>';
    }
}

// Silent media load - no loading spinner, used for live updates
async function loadMediaSilent() {
    try {
        const [media, folders] = await Promise.all([
            fetch(`${API_BASE}/api/media`).then(r => r.json()),
            fetch(`${API_BASE}/api/folders`).then(r => r.json()).catch(() => []),
        ]);
        state.media = media;
        state.folders = folders || [];
        state.watch.folders = folders || [];
        
        // Build extension counts
        buildExtensionCounts();
        renderExtensionFilters();
        
        // Smooth re-render without resetting scroll position
        renderMediaGrid();
    } catch (e) {
        console.error('Silent media load error:', e);
    }
}

// Silent media load for Watch page - no loading spinner, used for live updates
async function loadWatchMediaSilent() {
    try {
        const [media, folders] = await Promise.all([
            fetch(`${API_BASE}/api/media`).then(r => r.json()),
            fetch(`${API_BASE}/api/folders`).then(r => r.json()).catch(() => []),
        ]);
        state.watch.media = media;
        state.watch.folders = folders || [];
        state.folders = folders || [];
        
        // Re-render extension filters and media grid without resetting scroll
        renderWatchExtensionFilters();
        renderWatchMediaGrid();
        updateWatchButtonStates();
    } catch (e) {
        console.error('Silent Watch media load error:', e);
    }
}

// ===========================================
// Extension Filtering
// ===========================================
function buildExtensionCounts() {
    state.extensionCounts = {};
    
    state.media.forEach(m => {
        const ext = getFileExtension(m.file_name || '').toUpperCase() || 'UNKNOWN';
        state.extensionCounts[ext] = (state.extensionCounts[ext] || 0) + 1;
    });
}

function getFileExtension(filename) {
    const parts = filename.split('.');
    if (parts.length > 1) {
        return parts[parts.length - 1].toLowerCase();
    }
    return '';
}

function renderExtensionFilters() {
    const container = document.getElementById('extension-filter-list');
    const clearBtn = document.getElementById('clear-filters-btn');
    
    // Sort extensions by count (descending)
    const sortedExtensions = Object.entries(state.extensionCounts)
        .sort((a, b) => b[1] - a[1]);
    
    if (sortedExtensions.length === 0) {
        container.innerHTML = '<div class="filter-empty">No files</div>';
        return;
    }
    
    container.innerHTML = sortedExtensions.map(([ext, count]) => {
        const isActive = state.extensionFilters.includes(ext);
        return `
            <div class="filter-item ${isActive ? 'active' : ''}" onclick="toggleExtensionFilter('${ext}')">
                <span class="filter-name">${ext} (${count})</span>
                ${isActive ? '<span class="filter-remove" onclick="event.stopPropagation(); removeExtensionFilter(\'' + ext + '\')">✕</span>' : ''}
            </div>
        `;
    }).join('');
    
    // Show/hide clear button
    clearBtn.style.display = state.extensionFilters.length > 0 ? 'inline-block' : 'none';
}

function toggleExtensionFilter(ext) {
    const index = state.extensionFilters.indexOf(ext);
    if (index === -1) {
        state.extensionFilters.push(ext);
    } else {
        state.extensionFilters.splice(index, 1);
    }
    renderExtensionFilters();
    renderMediaGrid();
    addConsoleLog(`Filter: ${state.extensionFilters.length > 0 ? state.extensionFilters.join(', ') : 'All'}`, 'info');
}

function removeExtensionFilter(ext) {
    state.extensionFilters = state.extensionFilters.filter(e => e !== ext);
    renderExtensionFilters();
    renderMediaGrid();
}

function clearExtensionFilters() {
    state.extensionFilters = [];
    renderExtensionFilters();
    renderMediaGrid();
    addConsoleLog('Filters cleared', 'info');
}

// ===========================================
// Sorting
// ===========================================

// Natural sort comparator - handles embedded numbers properly
// "File 1" < "File 2" < "File 10" < "File 11"
function naturalCompare(a, b) {
    const ax = [], bx = [];
    
    a.replace(/(\d+)|(\D+)/g, function(_, $1, $2) { ax.push([$1 || Infinity, $2 || ""]); });
    b.replace(/(\d+)|(\D+)/g, function(_, $1, $2) { bx.push([$1 || Infinity, $2 || ""]); });
    
    while (ax.length && bx.length) {
        const an = ax.shift();
        const bn = bx.shift();
        const nn = (parseInt(an[0]) - parseInt(bn[0])) || an[1].localeCompare(bn[1]);
        if (nn) return nn;
    }
    
    return ax.length - bx.length;
}

function handleSortChange() {
    const select = document.getElementById('sort-select');
    const dirBtn = document.getElementById('sort-direction-btn');
    
    state.sortField = select.value;
    
    if (state.sortField) {
        dirBtn.style.display = 'inline-flex';
        state.sortDirection = 'asc';
        dirBtn.textContent = '(A)';
    } else {
        dirBtn.style.display = 'none';
    }
    
    renderMediaGrid();
    if (state.sortField) {
        addConsoleLog(`Sorted by ${state.sortField} (ascending)`, 'info');
    }
}

function toggleSortDirection() {
    const dirBtn = document.getElementById('sort-direction-btn');
    
    if (state.sortDirection === 'asc') {
        state.sortDirection = 'desc';
        dirBtn.textContent = '(D)';
    } else {
        state.sortDirection = 'asc';
        dirBtn.textContent = '(A)';
    }
    
    renderMediaGrid();
    addConsoleLog(`Sort direction: ${state.sortDirection === 'asc' ? 'ascending' : 'descending'}`, 'info');
}

function sortMedia(media) {
    // Default sort by created_at (newest first) if no sort field selected
    const sortField = state.sortField || 'created_at';
    const sortDirection = state.sortField ? state.sortDirection : 'desc'; // Default to descending for date
    
    const sorted = [...media].sort((a, b) => {
        let valA, valB;
        let useNaturalSort = false;
        
        switch (sortField) {
            case 'title':
                valA = (a.title || a.file_name || '').toLowerCase();
                valB = (b.title || b.file_name || '').toLowerCase();
                useNaturalSort = true;
                break;
            case 'created_at':
                valA = a.created_at || 0;
                valB = b.created_at || 0;
                break;
            case 'extension':
                valA = getFileExtension(a.file_name || '');
                valB = getFileExtension(b.file_name || '');
                break;
            default:
                return 0;
        }
        
        let result;
        if (useNaturalSort) {
            result = naturalCompare(valA, valB);
        } else {
            if (valA < valB) result = -1;
            else if (valA > valB) result = 1;
            else result = 0;
        }
        
        return sortDirection === 'asc' ? result : -result;
    });
    
    return sorted;
}

// ===========================================
// Displayed Media Helper (search + filter + sort)
// ===========================================
// Returns the array of media items currently visible in the Media Browser,
// applying all active search queries, extension filters, and sort order.
// Used by renderMediaGrid() and selectAllDisplayed().
function getDisplayedMedia() {
    const currentInputValue = document.getElementById('media-search').value.trim();

    // Parse the current input - split by semicolon for multiple terms
    let allQueries = [...state.searchQueries];
    if (currentInputValue) {
        const inputParts = currentInputValue.split(';').map(s => s.trim()).filter(s => s);
        allQueries = allQueries.concat(inputParts);
    }

    // Apply search filter - OR logic between queries
    let filtered = state.media.filter(m => {
        const fileName = state.caseSensitive ? (m.file_name || '') : (m.file_name || '').toLowerCase();
        const title = state.caseSensitive ? (m.title || '') : (m.title || '').toLowerCase();
        if (allQueries.length === 0) return true;
        return allQueries.some(query => {
            const q = state.caseSensitive ? query : query.toLowerCase();
            return fileName.includes(q) || title.includes(q);
        });
    });

    // Apply extension filter
    if (state.extensionFilters.length > 0) {
        filtered = filtered.filter(m => {
            const ext = getFileExtension(m.file_name || '').toUpperCase() || 'UNKNOWN';
            return state.extensionFilters.includes(ext);
        });
    }

    // Apply sorting
    return sortMedia(filtered);
}

// ===========================================
// Media Grid Rendering
// ===========================================

// Advanced Search Functions
function handleSearchInput(event) {
    const input = event.target;
    const value = input.value;
    
    // Check if user typed a semicolon - create a tag for the text before it
    if (value.includes(';')) {
        const parts = value.split(';');
        // Add all complete queries (everything before the last semicolon)
        for (let i = 0; i < parts.length - 1; i++) {
            const query = parts[i].trim();
            if (query && !state.searchQueries.includes(query)) {
                state.searchQueries.push(query);
            }
        }
        // Keep only the text after the last semicolon in the input
        input.value = parts[parts.length - 1].trimStart();
        renderSearchTags();
    }
    
    renderMediaGrid();
}

function handleSearchKeydown(event) {
    const input = event.target;
    
    // Handle backspace on empty input to remove last tag
    if (event.key === 'Backspace' && input.value === '' && state.searchQueries.length > 0) {
        state.searchQueries.pop();
        renderSearchTags();
        renderMediaGrid();
    }
}

function removeSearchQuery(index) {
    state.searchQueries.splice(index, 1);
    renderSearchTags();
    renderMediaGrid();
    addConsoleLog(`Search query removed`, 'info');
}

function renderSearchTags() {
    const container = document.getElementById('search-tags');
    if (!container) return;
    
    container.innerHTML = state.searchQueries.map((query, index) => `
        <div class="search-tag">
            <span class="search-tag-text">${escapeHtml(query)}</span>
            <span class="search-tag-remove" onclick="removeSearchQuery(${index})">✕</span>
        </div>
    `).join('');
}

function toggleCaseSensitive() {
    state.caseSensitive = !state.caseSensitive;
    const btn = document.getElementById('case-toggle');
    if (state.caseSensitive) {
        btn.classList.add('active');
        addConsoleLog('Case-sensitive search enabled', 'info');
    } else {
        btn.classList.remove('active');
        addConsoleLog('Case-sensitive search disabled', 'info');
    }
    renderMediaGrid();
}

function filterMedia() {
    renderMediaGrid();
}

function renderMediaGrid() {
    const container = document.getElementById('media-grid');
    
    // Preserve scroll position before re-render
    const scrollTop = container.scrollTop;
    
    // Get the currently displayed items (filtered + sorted), then filter by current folder
    const allFiltered = getDisplayedMedia();
    const filtered = allFiltered.filter(m => (m.folder_id || 0) === state.currentFolderID);
    
    document.getElementById('media-count').textContent = `${filtered.length} items`;
    
    // Update address bar
    updateAddressBar('browse');
    
    // Update status bar
    updateBrowseStatusBar(filtered.length);
    
    // Build folder boxes for current view
    const folderHTML = buildFolderBoxesHTML('browse');
    
    if (filtered.length === 0 && !folderHTML) {
        container.innerHTML = '<div class="empty-state"><div class="empty-state-icon">📭</div><div class="empty-state-title">No Media Found</div><div class="empty-state-text">Try adjusting your search or filters.</div></div>';
        return;
    }
    
    // Build new HTML
    const mediaHTML = filtered.map(m => {
        const icon = getMediaIcon(m.mime_type);
        const caption = m.title || m.file_name || 'Untitled';
        const hasThumbnail = m.thumbnail_url && m.thumbnail_url.length > 0;
        const isSelected = state.selectedItems.includes(m.id);
        const isFocused = state.focusedItem === m.id;
        
        // Selection badge (only in select mode with 2+ items)
        const selectionIndex = state.selectedItems.indexOf(m.id);
        const showBadge = state.selectMode && isSelected && state.selectedItems.length >= 2;
        const selectionBadge = showBadge ? `<div class="selection-badge">${selectionIndex + 1}</div>` : '';
        
        // Build thumbnail or icon display
        let thumbnailHTML;
        if (hasThumbnail) {
            thumbnailHTML = `<img src="${m.thumbnail_url}" alt="" class="media-thumbnail" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                             <div class="no-thumbnail-placeholder" style="display: none;"><span class="placeholder-icon">${icon}</span><span class="placeholder-text">No Thumbnail</span></div>`;
        } else {
            thumbnailHTML = `<div class="no-thumbnail-placeholder"><span class="placeholder-icon">${icon}</span><span class="placeholder-text">No Thumbnail</span></div>`;
        }
        
        const classes = ['media-box'];
        if (isSelected) classes.push('selected');
        if (isFocused) classes.push('focused');
        
        return `
            <div class="${classes.join(' ')}" data-id="${m.id}" data-type="media" tabindex="-1"
                 draggable="false"
                 ondragstart="return false;">
                ${selectionBadge}
                <div class="media-thumbnail-container">
                    ${thumbnailHTML}
                </div>
                <div class="media-caption">${escapeHtml(caption)}</div>
                <div class="media-details">
                    <span>${formatSize(m.file_size)}</span>
                    <span>${m.mime_type ? m.mime_type.split('/')[1] : 'file'}</span>
                </div>
            </div>
        `;
    }).join('');
    
    const newHTML = folderHTML + mediaHTML;
    
    // Only update if content actually changed (reduces flicker)
    if (container.innerHTML !== newHTML) {
        container.innerHTML = newHTML;
        // Restore scroll position after update
        container.scrollTop = scrollTop;
    }
    
    updateSelectionButtons();
    
    // Re-apply cut-item styling for clipboard items
    applyCutVisuals();
}

// ===========================================
// Explorer-Style Status Bar
// ===========================================
function updateBrowseStatusBar(totalInFolder) {
    const statusEl = document.getElementById('browse-status-text');
    if (!statusEl) return;
    const count = state.selectedItems.length;
    if (count === 0) {
        statusEl.textContent = `${totalInFolder} item${totalInFolder !== 1 ? 's' : ''}`;
    } else {
        statusEl.textContent = `${count} item${count !== 1 ? 's' : ''} selected`;
    }
}

// ===========================================
// Explorer-Style Selection Management
// ===========================================

// Get all selectable items in the grid (folders + media) in DOM order
function getGridItems() {
    const allFiltered = getDisplayedMedia();
    const filtered = allFiltered.filter(m => (m.folder_id || 0) === state.currentFolderID);
    const folders = (state.folders || []).filter(f => f.parent_id === state.currentFolderID);
    // Folders first, then media — matches render order
    const items = [];
    folders.forEach(f => items.push({ id: f.id, type: 'folder', name: f.name }));
    filtered.forEach(m => items.push({ id: m.id, type: 'media', name: m.title || m.file_name || 'Untitled' }));
    return items;
}

// Unified key for selection tracking: "media:123" or "folder:45"
function itemKey(type, id) { return `${type}:${id}`; }

let _clickTimer = null;  // Timer to defer click render so dblclick can cancel it

function handleGridItemClick(e) {
    const container = e.currentTarget;
    const box = e.target.closest('.media-box, .folder-box');
    
    // Click on empty grid background → deselect all
    if (!box) {
        if (!e.ctrlKey && !e.shiftKey) {
            state.selectedItems = [];
            state.focusedItem = null;
            state.lastClickedIndex = -1;
            applySelectionVisuals();
        }
        return;
    }
    
    const id = parseInt(box.getAttribute('data-id'));
    const isFolder = box.classList.contains('folder-box');
    const type = isFolder ? 'folder' : 'media';
    const items = getGridItems();
    const clickedIndex = items.findIndex(it => it.id === id && it.type === type);
    
    if (state.selectMode) {
        // Select mode: toggle individual items in order (for playlist ordering)
        if (type === 'media') {
            const idx = state.selectedItems.indexOf(id);
            if (idx === -1) {
                state.selectedItems.push(id);
            } else {
                state.selectedItems.splice(idx, 1);
            }
        }
        state.focusedItem = id;
        state.lastClickedIndex = clickedIndex;
    } else if (e.ctrlKey) {
        // Ctrl+Click: toggle individual item
        const idx = state.selectedItems.indexOf(id);
        if (type === 'media') {
            if (idx === -1) {
                state.selectedItems.push(id);
            } else {
                state.selectedItems.splice(idx, 1);
            }
        }
        state.focusedItem = id;
        state.lastClickedIndex = clickedIndex;
    } else if (e.shiftKey && state.lastClickedIndex >= 0) {
        // Shift+Click: range select from last clicked to current
        const start = Math.min(state.lastClickedIndex, clickedIndex);
        const end = Math.max(state.lastClickedIndex, clickedIndex);
        
        // Replace selection with range (media items only)
        state.selectedItems = [];
        for (let i = start; i <= end; i++) {
            if (items[i].type === 'media') {
                state.selectedItems.push(items[i].id);
            }
        }
        state.focusedItem = id;
        // Don't update lastClickedIndex on Shift+Click (Explorer behavior)
    } else {
        // Plain click: select only this item
        if (type === 'media') {
            state.selectedItems = [id];
        } else {
            state.selectedItems = [];
        }
        state.focusedItem = id;
        state.lastClickedIndex = clickedIndex;
    }
    
    // Defer rendering so dblclick has a chance to cancel it
    if (_clickTimer) clearTimeout(_clickTimer);
    _clickTimer = setTimeout(() => { _clickTimer = null; applySelectionVisuals(); }, 200);
}

// Lightweight visual update without replacing innerHTML (preserves DOM for dblclick)
function applySelectionVisuals() {
    const grid = document.getElementById('media-grid');
    if (!grid) return;
    
    // Update media boxes
    grid.querySelectorAll('.media-box').forEach(box => {
        const id = parseInt(box.getAttribute('data-id'));
        const isSelected = state.selectedItems.includes(id);
        const isFocused = state.focusedItem === id;
        box.classList.toggle('selected', isSelected);
        box.classList.toggle('focused', isFocused);
        
        // Selection badge (only in select mode)
        let badge = box.querySelector('.selection-badge');
        if (state.selectMode && isSelected && state.selectedItems.length >= 2) {
            const orderIndex = state.selectedItems.indexOf(id) + 1;
            if (!badge) {
                badge = document.createElement('div');
                badge.className = 'selection-badge';
                box.prepend(badge);
            }
            badge.textContent = orderIndex;
        } else if (badge) {
            badge.remove();
        }
    });
    
    // Update folder boxes
    grid.querySelectorAll('.folder-box').forEach(box => {
        const id = parseInt(box.getAttribute('data-id'));
        box.classList.toggle('focused', state.focusedItem === id);
    });
    
    updateSelectionButtons();
    
    // Update status bar
    const allFiltered = getDisplayedMedia();
    const filtered = allFiltered.filter(m => (m.folder_id || 0) === state.currentFolderID);
    updateBrowseStatusBar(filtered.length);
    
    // Re-apply cut-item styling for clipboard items
    applyCutVisuals();
}

// Double-click on folder → enter it
function handleGridItemDblClick(e) {
    // Cancel any pending click render
    if (_clickTimer) { clearTimeout(_clickTimer); _clickTimer = null; }
    
    const box = e.target.closest('.folder-box');
    if (!box) return;
    
    const folderId = parseInt(box.getAttribute('data-id'));
    const s = state;
    const folderName = (s.folders.find(f => f.id === folderId) || {}).name || '';
    enterFolder(folderId, folderName, 'browse');
}

function clearSelection() {
    state.selectedItems = [];
    state.focusedItem = null;
    state.lastClickedIndex = -1;
    renderMediaGrid();
}

// --- Cut / Paste support ---
function cutSelectedItems() {
    const items = getGridItems();
    const cutItems = [];
    
    // Cut selected media
    for (const id of state.selectedItems) {
        cutItems.push({ id, type: 'media' });
    }
    
    // If no media selected but a folder is focused, cut the folder
    if (cutItems.length === 0 && state.focusedItem !== null) {
        const focused = items.find(it => it.id === state.focusedItem);
        if (focused) {
            cutItems.push({ id: focused.id, type: focused.type });
        }
    }
    
    if (cutItems.length === 0) return;
    
    state.clipboard.items = cutItems;
    state.clipboard.sourceFolder = state.currentFolderID;
    
    // Apply cut visual styling
    applyCutVisuals();
    
    const count = cutItems.length;
    showToast(`${count} item${count !== 1 ? 's' : ''} cut`);
    addConsoleLog(`Cut ${count} item(s) to clipboard`, 'info');
}

function applyCutVisuals() {
    // Remove previous cut markers
    document.querySelectorAll('.media-box.cut-item, .folder-box.cut-item').forEach(el => {
        el.classList.remove('cut-item');
    });
    
    // Apply cut style to clipboard items
    for (const item of state.clipboard.items) {
        const selector = item.type === 'media'
            ? `.media-box[data-id="${item.id}"]`
            : `.folder-box[data-id="${item.id}"]`;
        const el = document.querySelector(selector);
        if (el) el.classList.add('cut-item');
    }
}

async function pasteClipboardItems() {
    if (state.clipboard.items.length === 0) {
        showToast('Nothing to paste', true);
        return;
    }
    
    const targetFolder = state.currentFolderID;
    
    // Separate media and folder items
    const mediaIds = state.clipboard.items.filter(i => i.type === 'media').map(i => i.id);
    const folderIds = state.clipboard.items.filter(i => i.type === 'folder').map(i => i.id);
    
    try {
        const promises = [];
        
        // Move media items
        if (mediaIds.length > 0) {
            promises.push(
                fetch('/api/folders/move-media', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ media_ids: mediaIds, folder_id: targetFolder })
                }).then(r => r.json())
            );
        }
        
        // Move folder items one by one (each needs separate API call)
        for (const fid of folderIds) {
            // Prevent moving a folder into itself
            if (fid === targetFolder) continue;
            promises.push(
                fetch('/api/folders/move-folder', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ folder_id: fid, parent_id: targetFolder })
                }).then(r => r.json())
            );
        }
        
        await Promise.all(promises);
        
        // Update local media state
        const allMedia = state.media;
        const idSet = new Set(mediaIds);
        allMedia.forEach(m => { if (idSet.has(m.id)) m.folder_id = targetFolder; });
        
        const total = state.clipboard.items.length;
        showToast(`${total} item${total !== 1 ? 's' : ''} pasted`);
        addConsoleLog(`Pasted ${total} item(s) into folder`, 'success');
        
        // Clear clipboard
        state.clipboard.items = [];
        state.clipboard.sourceFolder = 0;
        
        // Reload and re-render
        await loadFolders();
        await loadMediaSilent();
        renderMediaGrid();
    } catch (err) {
        console.error('Paste error:', err);
        showToast('Failed to paste items', true);
    }
}

// Select all items currently displayed (after search + filter + sort) — Ctrl+A
function selectAllDisplayed() {
    hideAllGridContextMenus();
    const items = getGridItems();
    if (items.length === 0) return;

    const mediaItems = items.filter(it => it.type === 'media');
    const allSelected = mediaItems.length > 0 && mediaItems.every(m => state.selectedItems.includes(m.id));
    
    if (allSelected) {
        // Deselect all
        state.selectedItems = [];
    } else {
        // Select all media in current view
        state.selectedItems = mediaItems.map(m => m.id);
    }
    renderMediaGrid();
}

function updateSelectionButtons() {
    const count = state.selectedItems.length;
    const btnLivestream = document.getElementById('btn-livestream');
    const btnPlaylist = document.getElementById('btn-playlist');
    const btnDelete = document.getElementById('btn-delete');
    
    // Livestream: enabled ONLY when exactly 1 item selected
    btnLivestream.disabled = count !== 1;
    
    // Playlist: enabled when 2+ items selected
    btnPlaylist.disabled = count < 2;
    
    // Delete: enabled when 1+ items selected
    btnDelete.disabled = count < 1;
    btnDelete.style.display = count >= 1 ? 'inline-flex' : 'none';
    
    // Select mode button active state
    const btnSelect = document.getElementById('btn-select-mode');
    if (btnSelect) {
        if (state.selectMode) {
            btnSelect.classList.add('active');
            btnSelect.textContent = '☑ Select';
        } else {
            btnSelect.classList.remove('active');
            btnSelect.textContent = '☐ Select';
        }
    }
}

// Toggle selection ordering mode
function toggleSelectMode() {
    state.selectMode = !state.selectMode;
    // Clear selection when toggling mode
    state.selectedItems = [];
    state.focusedItem = null;
    state.lastClickedIndex = -1;
    renderMediaGrid();
}

// ===========================================
// Explorer Keyboard Handlers
// ===========================================
function setupExplorerKeyboard() {
    document.addEventListener('keydown', (e) => {
        // Only active when Media Browser page is visible
        const browsePage = document.getElementById('page-browse');
        if (!browsePage || !browsePage.classList.contains('active')) return;
        
        // Skip if typing in an input/textarea or a modal is open
        const tag = document.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (document.querySelector('.folder-modal-overlay.active')) return;
        if (document.getElementById('delete-modal')?.classList.contains('active')) return;
        
        // Ctrl+A → Select all
        if (e.ctrlKey && e.key === 'a') {
            e.preventDefault();
            selectAllDisplayed();
            return;
        }
        
        // Delete key → delete selected items or focused folder
        if (e.key === 'Delete') {
            e.preventDefault();
            ctxDelete();
            return;
        }
        
        // F2 → rename focused item
        if (e.key === 'F2') {
            e.preventDefault();
            ctxRename();
            return;
        }
        
        // Enter → open focused folder
        if (e.key === 'Enter') {
            if (state.focusedItem !== null) {
                const items = getGridItems();
                const focused = items.find(it => it.id === state.focusedItem);
                if (focused && focused.type === 'folder') {
                    enterFolder(focused.id, focused.name, 'browse');
                }
            }
            return;
        }
        
        // Backspace → go up one folder level (uses browser history)
        if (e.key === 'Backspace') {
            e.preventDefault();
            if (state.currentFolderID !== 0) {
                history.back();
            }
            return;
        }
        
        // Ctrl+X → cut selected items
        if (e.ctrlKey && e.key === 'x') {
            e.preventDefault();
            cutSelectedItems();
            return;
        }
        
        // Ctrl+V → paste cut items into current folder
        if (e.ctrlKey && e.key === 'v') {
            e.preventDefault();
            pasteClipboardItems();
            return;
        }
        
        // F10 → create new folder
        if (e.key === 'F10') {
            e.preventDefault();
            _folderCtxTarget = 'browse';
            showCreateFolderModal();
            return;
        }
        
        // Arrow keys → navigate focus
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
            e.preventDefault();
            navigateFocusArrow(e.key, e.shiftKey);
            return;
        }
        
        // Escape → clear selection
        if (e.key === 'Escape') {
            hideAllGridContextMenus();
            if (state.selectedItems.length > 0 || state.focusedItem !== null) {
                clearSelection();
            }
            return;
        }
    });
}

function navigateFocusArrow(key, withShift) {
    const items = getGridItems();
    if (items.length === 0) return;
    
    // Calculate grid columns from the grid container
    const grid = document.getElementById('media-grid');
    if (!grid) return;
    const boxes = grid.querySelectorAll('.media-box, .folder-box');
    if (boxes.length === 0) return;
    
    // Estimate columns by comparing first two items' offset positions
    let cols = 1;
    if (boxes.length >= 2) {
        const firstTop = boxes[0].getBoundingClientRect().top;
        for (let i = 1; i < boxes.length; i++) {
            if (boxes[i].getBoundingClientRect().top !== firstTop) {
                cols = i;
                break;
            }
        }
        if (cols === 1 && boxes.length >= 2 &&
            boxes[1].getBoundingClientRect().top === firstTop) {
            cols = boxes.length; // All on one row
        }
    }
    
    let currentIndex = -1;
    if (state.focusedItem !== null) {
        currentIndex = items.findIndex(it => it.id === state.focusedItem);
    }
    
    let newIndex = currentIndex;
    if (key === 'ArrowRight') newIndex = Math.min(currentIndex + 1, items.length - 1);
    else if (key === 'ArrowLeft') newIndex = Math.max(currentIndex - 1, 0);
    else if (key === 'ArrowDown') newIndex = Math.min(currentIndex + cols, items.length - 1);
    else if (key === 'ArrowUp') newIndex = Math.max(currentIndex - cols, 0);
    
    if (newIndex < 0) newIndex = 0;
    
    const newItem = items[newIndex];
    state.focusedItem = newItem.id;
    
    if (withShift) {
        // Extend selection to include range
        const start = Math.min(state.lastClickedIndex >= 0 ? state.lastClickedIndex : newIndex, newIndex);
        const end = Math.max(state.lastClickedIndex >= 0 ? state.lastClickedIndex : newIndex, newIndex);
        state.selectedItems = [];
        for (let i = start; i <= end; i++) {
            if (items[i].type === 'media') state.selectedItems.push(items[i].id);
        }
    } else {
        // Plain arrow: select only focused
        if (newItem.type === 'media') {
            state.selectedItems = [newItem.id];
        } else {
            state.selectedItems = [];
        }
        state.lastClickedIndex = newIndex;
    }
    
    renderMediaGrid();
    
    // Scroll focused item into view
    const focusedBox = document.querySelector(`#media-grid [data-id="${newItem.id}"][data-type="${newItem.type}"]`);
    if (focusedBox) focusedBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// ===========================================
// Context Menu Actions
// ===========================================
function ctxOpen() {
    hideAllGridContextMenus();
    if (_ctxTargetType === 'folder' && _ctxTargetId) {
        const folder = state.folders.find(f => f.id === _ctxTargetId);
        if (folder) enterFolder(folder.id, folder.name, 'browse');
    } else if (_ctxTargetType === 'media' && _ctxTargetId) {
        // Open the livestream link for this media
        state.selectedItems = [_ctxTargetId];
        renderMediaGrid();
        showLivestreamLink();
    }
}

function ctxRename() {
    hideAllGridContextMenus();
    // Always prefer focusedItem (set by both click and right-click)
    // Fall back to _ctxTargetId only if nothing is focused
    const focusedId = state.focusedItem || _ctxTargetId;
    if (!focusedId) return;
    
    // Always determine type from the actual grid items for the focused id
    const items = getGridItems();
    const item = items.find(it => it.id === focusedId);
    const targetType = item ? item.type : _ctxTargetType;
    
    if (targetType === 'folder') {
        const folder = state.folders.find(f => f.id === focusedId);
        if (folder) showRenameFolderModal(focusedId, folder.name);
    } else if (targetType === 'media') {
        const media = state.media.find(m => m.id === focusedId);
        if (media) showRenameMediaModal(focusedId, media.title || media.file_name || '');
    }
}

function ctxDelete() {
    hideAllGridContextMenus();
    
    // If right-clicked on a specific folder
    if (_ctxTargetType === 'folder' && _ctxTargetId) {
        _folderDeleteId = _ctxTargetId;
        _folderCtxTarget = 'browse';
        showDeleteFolderConfirm();
        return;
    }
    
    // If right-clicked on a specific media, make sure it's in selection
    if (_ctxTargetType === 'media' && _ctxTargetId) {
        if (!state.selectedItems.includes(_ctxTargetId)) {
            state.selectedItems = [_ctxTargetId];
        }
    }
    
    // Check if focused item is a folder (Delete key pressed with folder focused)
    if (!_ctxTargetType && state.focusedItem) {
        const items = getGridItems();
        const focused = items.find(it => it.id === state.focusedItem);
        if (focused && focused.type === 'folder') {
            _folderDeleteId = focused.id;
            _folderCtxTarget = 'browse';
            showDeleteFolderConfirm();
            return;
        }
    }
    
    // Delete selected media
    if (state.selectedItems.length > 0) {
        deleteSelectedMedia();
    }
}

// ===========================================
// Rename Media Modal
// ===========================================
let _renameMediaId = null;

function showRenameMediaModal(mediaId, currentTitle) {
    _renameMediaId = mediaId;
    const input = document.getElementById('rename-media-input');
    input.value = currentTitle;
    document.getElementById('rename-media-modal').classList.add('active');
    setTimeout(() => {
        input.focus();
        // Select just the filename part (before last dot)
        const dotIdx = currentTitle.lastIndexOf('.');
        if (dotIdx > 0) {
            input.setSelectionRange(0, dotIdx);
        } else {
            input.select();
        }
    }, 100);
}

function closeRenameMediaModal() {
    document.getElementById('rename-media-modal').classList.remove('active');
    _renameMediaId = null;
}

async function confirmRenameMedia() {
    if (!_renameMediaId) return;
    const newTitle = document.getElementById('rename-media-input').value.trim();
    if (!newTitle) {
        showToast('Please enter a name', true);
        return;
    }
    
    try {
        const res = await fetch(`/api/media/${_renameMediaId}/rename`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: newTitle })
        });
        const data = await res.json();
        if (data.ok) {
            // Update local state
            const item = state.media.find(m => m.id === _renameMediaId);
            if (item) item.title = newTitle;
            const watchItem = state.watch.media.find(m => m.id === _renameMediaId);
            if (watchItem) watchItem.title = newTitle;
            
            showToast(`Renamed to "${newTitle}"`);
            addConsoleLog(`Renamed media to: ${newTitle}`, 'success');
            renderMediaGrid();
            renderWatchMediaGrid();
        } else {
            showToast(data.error || 'Failed to rename', true);
        }
    } catch (e) {
        console.error('Rename media error:', e);
        showToast('Failed to rename', true);
    }
    
    closeRenameMediaModal();
}

// ===========================================
// Delete Functionality
// ===========================================
function deleteSelectedMedia() {
    if (state.selectedItems.length === 0) return;
    
    // Store items to delete
    state.pendingDeletes = state.selectedItems.map(id => state.media.find(m => m.id === id)).filter(Boolean);
    
    // Show confirmation modal
    const preview = document.getElementById('delete-preview');
    const info = document.getElementById('delete-info');
    
    info.textContent = `Are you sure you want to delete ${state.pendingDeletes.length} item(s)?`;
    
    preview.innerHTML = state.pendingDeletes.slice(0, 5).map(m => `
        <div class="delete-preview-item">
            <span class="delete-preview-icon">${getMediaIcon(m.mime_type)}</span>
            <span class="delete-preview-name">${escapeHtml(m.title || m.file_name || 'Untitled')}</span>
        </div>
    `).join('');
    
    if (state.pendingDeletes.length > 5) {
        preview.innerHTML += `<div class="delete-preview-more">...and ${state.pendingDeletes.length - 5} more items</div>`;
    }
    
    document.getElementById('delete-modal').classList.add('active');
}

async function confirmDelete() {
    if (state.pendingDeletes.length === 0) {
        closeModal('delete-modal');
        return;
    }
    
    closeModal('delete-modal');
    const count = state.pendingDeletes.length;
    addConsoleLog(`Deleting ${count} items...`, 'warning');
    showToast(`Deleting ${count} items...`);
    
    // Collect all IDs for batch delete
    const ids = state.pendingDeletes.map(item => item.id);
    
    try {
        const res = await fetch(`${API_BASE}/api/media/batch-delete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: ids })
        });
        
        if (res.ok) {
            const result = await res.json();
            const deleted = result.deleted || 0;
            
            // Remove deleted items from local state
            state.media = state.media.filter(m => !ids.includes(m.id));
            state.selectedItems = state.selectedItems.filter(id => !ids.includes(id));
            state.pendingDeletes = [];
            
            // Rebuild extension counts and re-render
            buildExtensionCounts();
            renderExtensionFilters();
            renderMediaGrid();
            
            const msg = `Deleted ${deleted} items`;
            showToast(msg);
            addConsoleLog(msg, 'success');
        } else {
            const err = await res.text();
            showToast(`Failed to delete items: ${err}`, true);
            addConsoleLog(`Delete failed: ${err}`, 'error');
        }
    } catch (e) {
        console.error('Batch delete error:', e);
        showToast('Failed to delete items: ' + e.message, true);
        addConsoleLog('Delete error: ' + e.message, 'error');
    }
    
    state.pendingDeletes = [];
    
    // Refresh dashboard stats
    loadDashboard();
}

// ===========================================
// Livestream & Playlist
// ===========================================
function showLivestreamLink() {
    let url = '';
    let caption = 'Media File';

    if (document.getElementById('page-channel')?.classList.contains('active')) {
        const selected = getSelectedChannelMediaItems();
        if (selected.length !== 1) {
            showToast('Select exactly one media message', true);
            return;
        }
        const item = selected[0];
        url = getChannelStreamURL(item);
        caption = getChannelCaption(item);
    } else {
        if (state.selectedItems.length !== 1) return;
        const mediaId = state.selectedItems[0];
        const media = state.media.find(m => m.id === mediaId);
        if (!media) return;
        url = toAbsoluteURL(media.stream_url);
        caption = media.title || media.file_name || 'Media File';
    }

    state.currentStreamLink = url;
    document.getElementById('stream-filename').textContent = caption;
    document.getElementById('stream-link').value = url;
    document.getElementById('stream-modal').classList.add('active');
    
    showToast(`Livestream URL generated for ${caption}`);
    addConsoleLog(`Livestream link for: ${caption}`, 'info');
}

async function generatePlaylist() {
    if (state.currentPlaylistLink && String(state.currentPlaylistLink).startsWith('blob:')) {
        URL.revokeObjectURL(state.currentPlaylistLink);
    }

    let selectedCount = 0;
    let entries = [];

    if (document.getElementById('page-channel')?.classList.contains('active')) {
        const selected = getSelectedChannelMediaItems();
        if (selected.length < 2) {
            showToast('Select at least two media messages', true);
            return;
        }
        entries = selected.map((item) => ({
            title: getChannelCaption(item),
            url: getChannelStreamURL(item),
        })).filter((entry) => !!entry.url);
    } else {
        if (state.selectedItems.length < 2) return;
        const selectedMedia = state.selectedItems.map(id => state.media.find(m => m.id === id)).filter(Boolean);
        entries = selectedMedia.map((media) => ({
            title: media.title || media.file_name || `Message #${media.message_id || media.id || ''}`,
            url: toAbsoluteURL(media.stream_url || ''),
        })).filter((entry) => !!entry.url);
    }

    if (entries.length < 2) {
        showToast('Select at least two valid media entries', true);
        return;
    }

    try {
        const result = await channelFetchJSON(`${API_BASE}/api/channel-browser/playlist`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entries }),
        });

        const playlistUrl = toAbsoluteURL(result.url || '');
        if (!playlistUrl) {
            throw new Error('playlist URL missing in response');
        }

        selectedCount = Number(result.count || entries.length);
        state.currentPlaylistLink = playlistUrl;

        document.getElementById('playlist-info').textContent = `${selectedCount} items in playlist`;
        document.getElementById('playlist-link').value = playlistUrl;
        document.getElementById('playlist-modal').classList.add('active');

        showToast(`Playlist URL generated with ${selectedCount} item${selectedCount === 1 ? '' : 's'}`);
        addConsoleLog(`Playlist file generated with ${selectedCount} items`, 'info');
    } catch (e) {
        console.error('Playlist generation error:', e);
        showToast(e.message || 'Failed to generate playlist', true);
        addConsoleLog(`Playlist generation failed: ${e.message || e}`, 'error');
    }
}

function copyPlaylistLink() {
    const input = document.getElementById('playlist-link');
    input.select();
    navigator.clipboard.writeText(input.value).then(() => {
        showToast('Playlist link copied!');
        addConsoleLog('Playlist link copied to clipboard', 'info');
    }).catch(() => {
        showToast('Failed to copy', true);
    });
}

function openPlaylistLink() {
    if (state.currentPlaylistLink) {
        window.open(state.currentPlaylistLink, '_blank');
    }
}

function getMediaIcon(mimeType) {
    if (!mimeType) return '📁';
    if (mimeType.includes('video')) return '🎬';
    if (mimeType.includes('audio')) return '🎵';
    if (mimeType.includes('image')) return '🖼️';
    if (mimeType.includes('pdf')) return '📄';
    return '📁';
}

function showStreamLink(mediaId) {
    const media = state.media.find(m => m.id === mediaId);
    if (!media) return;
    
    state.currentStreamLink = toAbsoluteURL(media.stream_url);
    const caption = media.title || media.file_name || 'Media File';
    
    document.getElementById('stream-filename').textContent = caption;
    document.getElementById('stream-link').value = state.currentStreamLink;
    document.getElementById('stream-modal').classList.add('active');
    
    addConsoleLog(`Stream link shown for: ${caption}`, 'info');
}

function copyStreamLink() {
    const input = document.getElementById('stream-link');
    input.select();
    navigator.clipboard.writeText(input.value).then(() => {
        showToast('Stream link copied!');
        addConsoleLog('Stream link copied to clipboard', 'info');
    }).catch(() => {
        showToast('Failed to copy', true);
    });
}

function openStreamLink() {
    if (state.currentStreamLink) {
        window.open(state.currentStreamLink, '_blank');
    }
}

// ===========================================
// Thumbnail Management
// ===========================================
async function regenerateThumbnails() {
    if (!confirm('Regenerate thumbnails for all media from Telegram? This may take a while for large libraries.')) return;
    
    addConsoleLog('Regenerating all thumbnails from Telegram...', 'info');
    showToast('Regenerating thumbnails...');
    
    try {
        const res = await fetch(`${API_BASE}/api/thumbnails/regenerate`, { method: 'POST' });
        const data = await res.json();
        
        if (res.ok) {
            const msg = `Thumbnails: ${data.regenerated || 0} regenerated, ${data.failed || 0} failed, ${data.skipped || 0} skipped`;
            showToast(msg);
            addConsoleLog(msg, 'success');
            // Reload media list to show updated thumbnails
            state.media = await fetch(`${API_BASE}/api/media`).then(r => r.json());
            await loadSettings();
            await loadDashboard();
        } else {
            showToast(data.error || 'Failed to regenerate thumbnails', true);
            addConsoleLog(`Failed: ${data.error}`, 'error');
        }
    } catch (e) {
        console.error('Regenerate thumbnails error:', e);
        showToast('Failed to regenerate thumbnails', true);
        addConsoleLog(`Error: ${e.message}`, 'error');
    }
}

async function deleteAllThumbnails() {
    if (!confirm('Delete all thumbnails? Media will still work but show icons instead.')) return;
    
    addConsoleLog('Deleting all thumbnails...', 'info');
    
    try {
        const res = await fetch(`${API_BASE}/api/thumbnails/all`, { method: 'DELETE' });
        const data = await res.json();
        
        if (res.ok) {
            showToast('All thumbnails deleted');
            addConsoleLog('All thumbnails deleted', 'warning');
            state.thumbnailCount = 0;
            await loadSettings();
            await loadDashboard();
        } else {
            showToast(data.error || 'Failed to delete thumbnails', true);
        }
    } catch (e) {
        console.error('Delete thumbnails error:', e);
        showToast('Failed to delete thumbnails', true);
    }
}

async function refreshCaptions() {
    if (!confirm('Refresh captions from Telegram for all media? This will update titles with their original captions.')) return;
    
    addConsoleLog('Refreshing captions from Telegram...', 'info');
    showToast('Refreshing captions...');
    
    try {
        const res = await fetch(`${API_BASE}/api/captions/refresh`, { method: 'POST' });
        const data = await res.json();
        
        if (res.ok) {
            showToast(`Updated ${data.updated || 0} captions!`);
            addConsoleLog(`Captions: ${data.updated || 0} updated, ${data.failed || 0} failed, ${data.unchanged || 0} unchanged`, 'success');
            // Reload media list to show updated captions
            state.media = await fetch(`${API_BASE}/api/media`).then(r => r.json());
            await loadDashboard();
        } else {
            showToast(data.error || 'Failed to refresh captions', true);
            addConsoleLog(`Failed: ${data.error}`, 'error');
        }
    } catch (e) {
        console.error('Refresh captions error:', e);
        showToast('Failed to refresh captions', true);
        addConsoleLog(`Error: ${e.message}`, 'error');
    }
}

// ===========================================
// Settings Page
// ===========================================
function setUserbotSettingsStatus(text, isError = false) {
    for (const id of ['userbot-settings-status', 'stream-settings-status']) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.style.color = isError ? 'var(--accent)' : 'var(--text-secondary)';
        el.textContent = text || '';
    }
}

function renderWorkerPoolStatus(workers, syncInfo) {
    const box = document.getElementById('worker-pool-status');
    if (!box) return;
    const list = Array.isArray(workers) ? workers : [];
    const lines = [];
    if (list.length === 0) {
        lines.push('Active Workers: 0 (waiting for main bot)');
    } else {
        const extraCount = list.filter((w) => !w.is_default).length;
        lines.push(`Active Workers: ${list.length} total (Main Bot + ${extraCount} extra worker${extraCount === 1 ? '' : 's'})`);
        for (const w of list) {
            const role = w.is_default ? 'Main' : `Worker #${w.id}`;
            const handle = w.username ? `@${w.username}` : '(connected)';
            lines.push(`  • [${role}] ${handle}`);
        }
    }
    if (syncInfo && typeof syncInfo === 'object') {
        const parts = [];
        if (syncInfo.started) parts.push(`+${syncInfo.started} started`);
        if (syncInfo.removed) parts.push(`-${syncInfo.removed} removed`);
        if (parts.length > 0) {
            lines.push(`Last Sync: ${parts.join(', ')}`);
        }
        if (Array.isArray(syncInfo.failed) && syncInfo.failed.length > 0) {
            lines.push('Failed worker tokens:');
            for (const f of syncInfo.failed) {
                lines.push(`  ! ${f}`);
            }
        }
    }
    box.textContent = lines.join('\n');
}

function renderResolvedAllowedChats(items, normalized) {
    const box = document.getElementById('userbot-allowed-resolve-results');
    if (!box) return;

    if (!Array.isArray(items) || items.length === 0) {
        box.textContent = normalized ? `Normalized: ${normalized}` : '';
        return;
    }

    const lines = items.map((item) => {
        const input = String(item?.input || '').trim();
        const kind = String(item?.kind || '').trim();
        const chatID = Number(item?.chat_id || 0);
        const name = String(item?.name || '').trim();
        const username = String(item?.username || '').trim();
        const error = String(item?.error || '').trim();

        if (error) {
            return `- ${input || '(empty)'}: ${error}`;
        }

        const bits = [];
        bits.push(`- ${input || '(empty)'}`);
        if (kind) bits.push(`[${kind}]`);
        if (Number.isFinite(chatID) && chatID !== 0) bits.push(`=> ${chatID}`);
        if (name) bits.push(name);
        if (username) bits.push(`(@${username.replace(/^@+/, '')})`);
        return bits.join(' ');
    });

    if (normalized) {
        lines.push('');
        lines.push(`Normalized: ${normalized}`);
    }
    box.textContent = lines.join('\n');
}

function applyUserbotRuntimeSettingsToUI(settings) {
    if (!settings || typeof settings !== 'object') return;

    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = value ?? '';
    };

    setValue('userbot-rate-mode', settings.userbot_rate_mode || 'rps');
    setValue('userbot-absolute-interval', Number(settings.userbot_absolute_interval_ms ?? 0));
    setValue('userbot-rate-rps', Number(settings.userbot_rate_rps ?? 0));
    setValue('userbot-burst', Number(settings.userbot_burst ?? 0));
    setValue('userbot-upload-workers', Number(settings.userbot_upload_workers ?? 0));
    setValue('userbot-upload-sessions', Number(settings.userbot_upload_sessions ?? 0));
    setValue('userbot-upload-threads', Number(settings.userbot_upload_threads ?? 0));
    setValue('userbot-upload-connections', Number(settings.userbot_upload_connections ?? 0));
    setValue('userbot-allowed-chats', String(settings.userbot_allowed_chats || ''));

    const uploadMode = String(settings.channel_multi_upload_mode || 'queue');
    setValue('channel-multi-upload-mode', uploadMode);
    setChannelUploadParallelMode(uploadMode);

    setValue('bot-rate-rps', Number(settings.bot_rate_rps ?? 10));
    setValue('bot-rate-burst', Number(settings.bot_rate_burst ?? 10));
    setValue('stream-prefetch-chunks', Number(settings.stream_prefetch_chunks ?? 4));
    setValue('stream-chunk-size-kb', String(settings.stream_chunk_size_kb || 1024));
    setValue('stream-adaptive-fallback', settings.stream_adaptive_fallback === false ? 'false' : 'true');
    const workerTokens = Array.isArray(settings.worker_bot_tokens) ? settings.worker_bot_tokens : [];
    setValue('worker-bot-tokens', workerTokens.join('\n'));
}

function collectUserbotRuntimeSettingsFromUI() {
    const numberValue = (id, fallback = 0) => {
        const raw = Number(document.getElementById(id)?.value);
        return Number.isFinite(raw) ? raw : fallback;
    };

    const mode = String(document.getElementById('userbot-rate-mode')?.value || 'rps').trim().toLowerCase();
    const uploadMode = String(document.getElementById('channel-multi-upload-mode')?.value || 'queue').trim().toLowerCase();

    return {
        userbot_rate_mode: mode === 'absolute' ? 'absolute' : 'rps',
        userbot_absolute_interval_ms: Math.max(0, Math.round(numberValue('userbot-absolute-interval', 0))),
        userbot_rate_rps: Math.max(0, numberValue('userbot-rate-rps', 0)),
        userbot_burst: Math.max(0, Math.round(numberValue('userbot-burst', 0))),
        userbot_upload_workers: Math.max(0, Math.round(numberValue('userbot-upload-workers', 0))),
        userbot_upload_sessions: Math.max(0, Math.round(numberValue('userbot-upload-sessions', 0))),
        userbot_upload_threads: Math.max(0, Math.round(numberValue('userbot-upload-threads', 0))),
        userbot_upload_connections: Math.max(0, Math.round(numberValue('userbot-upload-connections', 0))),
        userbot_allowed_chats: String(document.getElementById('userbot-allowed-chats')?.value || '').trim(),
        channel_multi_upload_mode: uploadMode === 'parallel2' ? 'parallel2' : 'queue',
        bot_rate_rps: Math.max(0, numberValue('bot-rate-rps', 10)),
        bot_rate_burst: Math.max(1, Math.round(numberValue('bot-rate-burst', 10))),
        stream_prefetch_chunks: Math.max(1, Math.min(16, Math.round(numberValue('stream-prefetch-chunks', 4)))),
        stream_chunk_size_kb: Math.round(numberValue('stream-chunk-size-kb', 1024)),
        stream_adaptive_fallback: String(document.getElementById('stream-adaptive-fallback')?.value || 'true') !== 'false',
        worker_bot_tokens: String(document.getElementById('worker-bot-tokens')?.value || '')
            .split(/[\r\n,;]+/)
            .map((t) => t.trim())
            .filter((t) => t && !t.startsWith('#')),
    };
}

async function resolveUserbotAllowedChats() {
    const input = document.getElementById('userbot-allowed-chats');
    const btn = document.getElementById('userbot-allowed-resolve-btn');
    if (!input) return;

    const value = String(input.value || '').trim();
    if (!value) {
        renderResolvedAllowedChats([], '');
        setUserbotSettingsStatus('Enter at least one ID or username to resolve.', true);
        return;
    }

    try {
        if (btn) btn.disabled = true;
        setUserbotSettingsStatus('Resolving allowed chats...');

        const res = await fetch(`${API_BASE}/api/config/userbot-allowed-chats/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value }),
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
            renderResolvedAllowedChats(data.items || [], data.normalized || '');
            setUserbotSettingsStatus(data.error || 'Failed to resolve allowed chats.', true);
            return;
        }

        if (typeof data.normalized === 'string') {
            input.value = data.normalized;
        }
        renderResolvedAllowedChats(data.items || [], data.normalized || value);
        setUserbotSettingsStatus(data.restart_note || 'Resolve complete. Restart TSB after changing USERBOT_ALLOWED_CHATS.');
    } catch (e) {
        setUserbotSettingsStatus(e.message || 'Failed to resolve allowed chats.', true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function saveUserbotRuntimeSettings() {
    const saveBtn = document.getElementById('userbot-settings-save-btn');
    const streamSaveBtn = document.getElementById('stream-settings-save-btn');
    const payload = collectUserbotRuntimeSettingsFromUI();

    try {
        if (saveBtn) saveBtn.disabled = true;
        if (streamSaveBtn) streamSaveBtn.disabled = true;
        setUserbotSettingsStatus('Saving runtime settings & syncing worker bots...');

        const res = await fetch(`${API_BASE}/api/config/userbot-settings`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
            if (Array.isArray(data.resolved_preview)) {
                renderResolvedAllowedChats(data.resolved_preview, payload.userbot_allowed_chats);
            }
            setUserbotSettingsStatus(data.error || 'Failed to save runtime settings.', true);
            showToast(data.error || 'Failed to save runtime settings', true);
            return;
        }

        if (data.settings) {
            applyUserbotRuntimeSettingsToUI(data.settings);
        }
        if (Array.isArray(data.workers)) {
            renderWorkerPoolStatus(data.workers, data.worker_sync);
        }
        if (Array.isArray(data.resolved_allowed_chats)) {
            renderResolvedAllowedChats(data.resolved_allowed_chats, data.settings?.userbot_allowed_chats || payload.userbot_allowed_chats);
        }

        const syncFailed = Array.isArray(data.worker_sync?.failed) ? data.worker_sync.failed.length : 0;
        const workerMsg = syncFailed > 0 ? ` (${syncFailed} worker token(s) failed — check status box)` : '';
        const restartMsg = data.restart_required
            ? ' USERBOT_ALLOWED_CHATS changes require TSB restart.'
            : '';
        setUserbotSettingsStatus(`Runtime settings saved.${workerMsg}${restartMsg}`, syncFailed > 0);
        showToast(syncFailed > 0 ? 'Settings saved (some worker tokens failed)' : 'Runtime settings saved', syncFailed > 0);
        addConsoleLog(`Runtime settings saved (active workers: ${data.worker_count ?? '?'})`, syncFailed > 0 ? 'warning' : 'success');
    } catch (e) {
        setUserbotSettingsStatus(e.message || 'Failed to save runtime settings.', true);
        showToast(e.message || 'Failed to save runtime settings', true);
    } finally {
        if (saveBtn) saveBtn.disabled = false;
        if (streamSaveBtn) streamSaveBtn.disabled = false;
    }
}

async function loadSettings() {
    try {
        const [root, runtime] = await Promise.all([
            fetch(`${API_BASE}/`).then(r => r.json()),
            fetch(`${API_BASE}/api/config/userbot-settings`).then(async (r) => {
                const data = await r.json().catch(() => ({}));
                if (!r.ok) {
                    throw new Error(data.error || `Request failed (${r.status})`);
                }
                return data;
            })
        ]);

        document.getElementById('server-info').innerHTML = `
            <div style="display: grid; gap: 0.5rem;">
                <div>Status: <span style="color: #4ade80;">● Online</span></div>
                <div>Version: ${root.version || 'Unknown'}</div>
                <div>Uptime: ${root.uptime || 'Unknown'}</div>
            </div>
        `;

        const dbInfo = document.getElementById('db-info');
        if (dbInfo) dbInfo.textContent = 'Legacy storage module is disabled in Channel Browser mode.';

        const thumbInfo = document.getElementById('thumbnail-info');
        if (thumbInfo) thumbInfo.textContent = 'Thumbnail management endpoints are disabled in this mode.';

        const logStatus = document.getElementById('log-size-status');
        if (logStatus) logStatus.textContent = 'Persistent settings API is disabled in this mode.';

        if (runtime?.settings) {
            applyUserbotRuntimeSettingsToUI(runtime.settings);
            renderWorkerPoolStatus(runtime.workers || [], null);
            renderResolvedAllowedChats([], runtime.settings.userbot_allowed_chats || '');
            if (runtime.username_resolve_ready) {
                setUserbotSettingsStatus('Runtime settings loaded.');
            } else {
                setUserbotSettingsStatus('Runtime settings loaded. Username resolution needs an active userbot session.');
            }
        }
        
        addConsoleLog('Settings loaded', 'info');
    } catch (e) {
        console.error('Settings load error:', e);
        document.getElementById('server-info').textContent = 'Failed to load server info';
        setUserbotSettingsStatus('Failed to load runtime settings.', true);
    }
}

async function deleteAllMedia() {
    if (!confirm('⚠️ Delete ALL media from the legacy index? This cannot be undone!')) return;
    if (!confirm('Are you REALLY sure? All stream links will stop working.')) return;
    
    addConsoleLog('Deleting all media...', 'warning');
    
    try {
        const res = await fetch(`${API_BASE}/api/media/all`, { method: 'DELETE' });
        
        if (res.ok) {
            showToast('All media deleted');
            addConsoleLog('All media deleted from legacy index', 'warning');
            state.media = [];
            state.selectedItems = [];
            state.extensionFilters = [];
            state.extensionCounts = {};
            await loadSettings();
        } else {
            const data = await res.json();
            showToast(data.error || 'Failed to delete media', true);
        }
    } catch (e) {
        console.error('Delete all error:', e);
        showToast('Failed to delete all media', true);
    }
}

async function saveMaxLogSize() {
    const input = document.getElementById('max-log-size');
    const mb = parseInt(input.value, 10);
    const statusEl = document.getElementById('log-size-status');
    if (isNaN(mb) || mb < 1 || mb > 1024) {
        statusEl.style.color = 'var(--accent)';
        statusEl.textContent = 'Value must be between 1 and 1024 MB.';
        return;
    }
    try {
        const res = await fetch(`${API_BASE}/api/settings/max-log-size`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ max_log_size_mb: mb })
        });
        if (res.ok) {
            statusEl.style.color = 'var(--success)';
            statusEl.textContent = `Saved — log files will split at ${mb} MB.`;
            showToast(`Max log size set to ${mb} MB`);
            addConsoleLog(`Max log file size set to ${mb} MB`, 'info');
        } else {
            const data = await res.json();
            statusEl.style.color = 'var(--accent)';
            statusEl.textContent = data.error || 'Failed to save.';
        }
    } catch (e) {
        statusEl.style.color = 'var(--accent)';
        statusEl.textContent = 'Network error.';
    }
}

async function toggleSyncMode(enabled) {
    const statusEl = document.getElementById('log-size-status');
    try {
        const res = await fetch(`${API_BASE}/api/settings/log-sync-mode`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled })
        });
        if (res.ok) {
            const label = enabled ? 'ON — every write is immediately flushed to disk' : 'OFF — periodic flush (default)';
            statusEl.style.color = 'var(--success)';
            statusEl.textContent = `Durable write mode: ${label}`;
            showToast(`Durable write mode ${enabled ? 'enabled' : 'disabled'}`);
            addConsoleLog(`Log sync mode ${enabled ? 'enabled' : 'disabled'}`, 'info');
        } else {
            const data = await res.json();
            statusEl.style.color = 'var(--accent)';
            statusEl.textContent = data.error || 'Failed to save.';
            document.getElementById('log-sync-mode').checked = !enabled;
        }
    } catch (e) {
        statusEl.style.color = 'var(--accent)';
        statusEl.textContent = 'Network error.';
        document.getElementById('log-sync-mode').checked = !enabled;
    }
}

async function saveIntegrityInterval() {
    const input = document.getElementById('integrity-interval');
    const sec = parseInt(input.value, 10);
    const statusEl = document.getElementById('integrity-interval-status');
    if (isNaN(sec) || sec < 1 || sec > 3600) {
        statusEl.style.color = 'var(--accent)';
        statusEl.textContent = 'Value must be between 1 and 3600 seconds.';
        return;
    }
    try {
        const res = await fetch(`${API_BASE}/api/settings/integrity-interval`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ interval_sec: sec })
        });
        if (res.ok) {
            statusEl.style.color = 'var(--success)';
            statusEl.textContent = `Saved — integrity checks every ${sec} second${sec !== 1 ? 's' : ''}.`;
            showToast(`Integrity interval set to ${sec}s`);
            addConsoleLog(`Integrity check interval set to ${sec}s`, 'info');
        } else {
            const data = await res.json();
            statusEl.style.color = 'var(--accent)';
            statusEl.textContent = data.error || 'Failed to save.';
        }
    } catch (e) {
        statusEl.style.color = 'var(--accent)';
        statusEl.textContent = 'Network error.';
    }
}

// ===========================================
// Legacy Backup Functions
// ===========================================
async function createBackup() {
    addConsoleLog('Creating legacy backup...', 'info');
    showToast('Creating backup...');
    
    try {
        const res = await fetch(`${API_BASE}/api/backup`, { method: 'POST' });
        const data = await res.json();
        
        if (res.ok && data.success) {
            showToast(`Backup created: ${data.backup}`);
            addConsoleLog(`Backup created: ${data.backup}`, 'success');
            // Refresh the backup list if visible
            const backupList = document.getElementById('backup-list');
            if (backupList && backupList.style.display !== 'none') {
                listBackups();
            }
        } else {
            showToast(data.error || 'Failed to create backup', true);
            addConsoleLog('Backup failed: ' + (data.error || 'Unknown error'), 'error');
        }
    } catch (e) {
        console.error('Backup error:', e);
        showToast('Failed to create backup', true);
        addConsoleLog('Backup error: ' + e.message, 'error');
    }
}

async function listBackups() {
    const backupList = document.getElementById('backup-list');
    const backupItems = document.getElementById('backup-items');
    
    try {
        const res = await fetch(`${API_BASE}/api/backups`);
        const data = await res.json();
        
        if (res.ok && data.success) {
            backupList.style.display = 'block';
            
            if (data.backups && data.backups.length > 0) {
                backupItems.innerHTML = data.backups.map(backup => `
                    <div style="display: flex; justify-content: space-between; align-items: center; padding: 0.5rem; border-bottom: 1px solid var(--border-color);">
                        <span style="color: var(--text-primary); font-size: 0.9rem; font-family: monospace;">${escapeHtml(backup)}</span>
                        <button class="btn btn-secondary" style="padding: 0.25rem 0.5rem; font-size: 0.8rem;" onclick="restoreBackup('${escapeHtml(backup)}')">🔄 Restore</button>
                    </div>
                `).join('');
            } else {
                backupItems.innerHTML = '<p style="color: var(--text-secondary); padding: 1rem; text-align: center;">No backups found. Create one above!</p>';
            }
        } else {
            showToast(data.error || 'Failed to list backups', true);
        }
    } catch (e) {
        console.error('List backups error:', e);
        showToast('Failed to list backups', true);
    }
}

async function restoreBackup(backupName) {
    if (!confirm(`⚠️ Restore legacy data from backup: ${backupName}?\n\nThis will REPLACE all current indexed data with the backup data.`)) return;
    if (!confirm('Are you REALLY sure? Current indexed data will be overwritten.')) return;
    
    addConsoleLog(`Restoring from backup: ${backupName}...`, 'warning');
    showToast('Restoring backup...');
    
    try {
        const res = await fetch(`${API_BASE}/api/backup/restore`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ backup_name: backupName })
        });
        const data = await res.json();
        
        if (res.ok && data.success) {
            showToast('Backup restored! Refreshing...');
            addConsoleLog(`Backup restored from: ${backupName}`, 'success');
            // Reload the page to refresh all data
            setTimeout(() => window.location.reload(), 1500);
        } else {
            showToast(data.error || 'Failed to restore backup', true);
            addConsoleLog('Restore failed: ' + (data.error || 'Unknown error'), 'error');
        }
    } catch (e) {
        console.error('Restore error:', e);
        showToast('Failed to restore backup', true);
        addConsoleLog('Restore error: ' + e.message, 'error');
    }
}

// ===========================================
// Modal Handling
// ===========================================
function closeModal(modalId) {
    document.getElementById(modalId).classList.remove('active');
}

// Close modal on overlay click
document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
            overlay.classList.remove('active');
        }
    });
});

// ===========================================
// Utilities
// ===========================================
function formatSize(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return (bytes / Math.pow(1024, i)).toFixed(2) + ' ' + sizes[i];
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/[&<>"']/g, m => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[m]);
}

function showToast(message, isError = false) {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${isError ? 'error' : 'success'}`;
    toast.textContent = message;
    container.appendChild(toast);
    
    setTimeout(() => toast.classList.add('show'), 10);
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// ===========================================
// Webpage UI Console (Terminal Mirror)
// ===========================================

/**
 * Strip ANSI escape codes from a string.
 * Zap colour output (e.g. \x1b[34mINFO\x1b[0m) is captured by the pipe
 * and needs to be cleaned before rendering in the web terminal.
 */
function stripAnsi(str) {
    // Matches: ESC[ ... m  (SGR sequences), ESC[ ... letter (CSI), and OSC sequences
    return str.replace(/\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07]*\x07/g, '');
}

/**
 * Detect the "type" of a terminal line for CSS colouring.
 * Looks for common zap / Gin / Go log patterns in the raw text.
 */
function classifyTerminalLine(text, stream) {
    if (stream === 'stderr') return 'terminal-stderr';
    // Gin request log lines — e.g.  [GIN] 2026/03/04 - 00:27:08 | 200 |
    if (text.includes('[GIN]')) return 'terminal-gin';
    // Zap level tokens (colour codes stripped on capture)
    if (/\bWARN\b/i.test(text)) return 'terminal-warn';
    if (/\bERROR\b/i.test(text)) return 'terminal-error';
    if (/\bDEBUG\b/i.test(text)) return 'terminal-debug';
    if (/\bINFO\b/i.test(text)) return 'terminal-info';
    return '';
}

/**
 * Create a DOM element for one terminal line.
 * Does NOT do innerHTML — uses textContent for safety and performance.
 */
function createTerminalLineElement(line) {
    const div = document.createElement('div');
    const cleanText = stripAnsi(line.text);
    const cls = classifyTerminalLine(cleanText, line.stream);
    div.className = 'terminal-line' + (cls ? ' ' + cls : '');

    // Timestamp prefix
    const tsSpan = document.createElement('span');
    tsSpan.className = 'terminal-ts';
    // Show HH:MM:SS.mmm from ISO timestamp
    const tsParts = (line.timestamp || '').split('T');
    tsSpan.textContent = '[' + (tsParts[1] || '--:--:--') + ']';

    div.appendChild(tsSpan);
    div.appendChild(document.createTextNode(cleanText));
    return div;
}

/**
 * Append a single line to the terminal.  Called for each real-time
 * WebSocket `console_output` message.
 * NEVER clears existing content — append-only, just like a real terminal.
 */
function appendTerminalLine(line) {
    state.terminalLines.push(line);

    const container = document.getElementById('terminal-output');
    if (!container) return;

    // Check if user is scrolled to bottom BEFORE appending
    const atBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 40;

    container.appendChild(createTerminalLineElement(line));

    // Auto-scroll only if user was already at bottom
    if (atBottom) {
        container.scrollTop = container.scrollHeight;
    }
}

/**
 * Render a batch of lines into the terminal container.
 * Used on initial load when history is fetched from /api/console.
 * Uses DocumentFragment for efficiency with large histories.
 */
function renderTerminalBatch(lines) {
    const container = document.getElementById('terminal-output');
    if (!container) return;

    // Clear placeholder text on first real render
    container.innerHTML = '';

    const frag = document.createDocumentFragment();
    for (const line of lines) {
        frag.appendChild(createTerminalLineElement(line));
    }
    container.appendChild(frag);

    // Scroll to bottom on initial load
    container.scrollTop = container.scrollHeight;
}

/**
 * Fetch full terminal history from the server.
 * Called on page load and on WebSocket reconnect to ensure
 * the terminal output is never lost across refreshes.
 */
async function loadTerminalHistory() {
    try {
        const resp = await fetch(`${API_BASE}/api/console`);
        if (!resp.ok) return;
        const data = await resp.json();
        if (data.lines && data.lines.length > 0) {
            state.terminalLines = data.lines;
            renderTerminalBatch(data.lines);
        }
    } catch (e) {
        console.error('Failed to load terminal history:', e);
    }
}

// Track scroll position for auto-scroll detection
(function() {
    // After DOM is ready, attach scroll listener to terminal
    document.addEventListener('DOMContentLoaded', () => {
        const container = document.getElementById('terminal-output');
        if (container) {
            container.addEventListener('scroll', () => {
                state.terminalAutoScroll =
                    container.scrollHeight - container.scrollTop - container.clientHeight < 40;
            });
        }
    });
})();

// ===========================================
// Folder System
// ===========================================

// --- Folder state for grid context menu ---
let _folderCtxTarget = null;   // Which page triggered create: 'browse' | 'watch'
let _folderEditMode = null;    // 'create' | 'rename'
let _folderEditId = null;      // folder id being renamed
let _folderDeleteId = null;    // folder id pending delete
let _folderCtxMediaId = null;  // media id that was right-clicked (for prefilling folder name)

// --- Load folders from server ---
async function loadFolders() {
    try {
        const res = await fetch('/api/folders');
        const data = await res.json();
        state.folders = data || [];
        state.watch.folders = data || [];
    } catch (e) {
        console.error('Failed to load folders:', e);
    }
}

// --- Get folders for the current view in a given page ---
function getFoldersInCurrentView(page) {
    const s = page === 'watch' ? state.watch : state;
    return s.folders.filter(f => f.parent_id === s.currentFolderID);
}

// --- Navigate into a folder ---
function enterFolder(folderId, folderName, page) {
    const s = page === 'watch' ? state.watch : state;
    s.folderPath.push({ id: s.currentFolderID, name: s.currentFolderID === 0 ? 'Root' : getBreadcrumbName(s.currentFolderID, s) });
    s.currentFolderID = folderId;
    // Push folder navigation to browser history
    history.pushState(buildNavState(page), '', `#${page}`);
    updateAddressBar(page);
    if (page === 'watch') {
        renderWatchMediaGrid();
    } else {
        renderMediaGrid();
    }
}

function getBreadcrumbName(folderId, s) {
    const f = s.folders.find(f => f.id === folderId);
    return f ? f.name : 'Root';
}

// --- Navigate to a breadcrumb level ---
function navigateToFolder(folderId, page, pushHistory = true) {
    const s = page === 'watch' ? state.watch : state;
    // Rebuild path up to the target
    const idx = s.folderPath.findIndex(p => p.id === folderId);
    if (idx !== -1) {
        s.folderPath = s.folderPath.slice(0, idx);
    } else {
        s.folderPath = [];
    }
    s.currentFolderID = folderId;
    // Push folder navigation to browser history
    if (pushHistory) {
        history.pushState(buildNavState(page), '', `#${page}`);
    }
    updateAddressBar(page);
    if (page === 'watch') {
        renderWatchMediaGrid();
    } else {
        renderMediaGrid();
    }
}

// --- Update the address bar (outside the grid) ---
function updateAddressBar(page) {
    const prefix = page === 'watch' ? 'watch' : 'browse';
    const segmentsEl = document.getElementById(`${prefix}-address-segments`);
    const bar = document.getElementById(`${prefix}-address-bar`);
    if (!segmentsEl || !bar) return;
    
    // Exit edit mode if active
    bar.classList.remove('editing');
    
    const s = page === 'watch' ? state.watch : state;
    let html = '';
    
    // Build an address bar item with data-folder-target for folder navigation
    function seg(folderId, label, isCurrent) {
        const cls = isCurrent ? 'address-bar-item current' : 'address-bar-item';
        return `<span class="${cls}" data-folder-target="${folderId}"
                      onclick="event.stopPropagation(); navigateToFolder(${folderId}, '${page}')">${escapeHtml(label)}</span>`;
    }
    
    // Always show Root
    if (s.currentFolderID === 0) {
        html = seg(0, 'Root', true);
    } else {
        html = seg(0, 'Root', false);
        
        for (const crumb of s.folderPath) {
            if (crumb.id === 0) continue;
            html += `<span class="address-bar-sep">❯</span>`;
            html += seg(crumb.id, crumb.name, false);
        }
        
        const currentName = getBreadcrumbName(s.currentFolderID, s);
        html += `<span class="address-bar-sep">❯</span>`;
        html += seg(s.currentFolderID, currentName, true);
    }
    
    segmentsEl.innerHTML = html;
}

// --- Handle drop on address bar segment ---
function onAddressBarSegmentDrop(e, targetFolderId, page) {
    e.preventDefault();
    e.stopPropagation();
    const el = e.target.closest('.address-bar-item');
    if (el) el.classList.remove('drag-over');
    
    let payload;
    try { payload = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return; }
    
    if (payload.type === 'media') {
        const mediaIds = payload.ids || [payload.id];
        fetch('/api/folders/move-media', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ media_ids: mediaIds, folder_id: targetFolderId })
        }).then(r => r.json()).then(data => {
            if (data.ok) {
                const allMedia = page === 'watch' ? state.watch.media : state.media;
                const idSet = new Set(mediaIds);
                allMedia.forEach(m => { if (idSet.has(m.id)) m.folder_id = targetFolderId; });
                const count = mediaIds.length;
                showToast(`${count} file${count !== 1 ? 's' : ''} moved`);
                addConsoleLog(`Moved ${count} file(s) to folder`, 'info');
                if (page === 'watch') renderWatchMediaGrid(); else renderMediaGrid();
            }
        }).catch(err => {
            console.error('Move media error:', err);
            showToast('Failed to move file(s)', true);
        });
    } else if (payload.type === 'folder') {
        if (payload.id === targetFolderId) return;
        fetch('/api/folders/move-folder', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folder_id: payload.id, parent_id: targetFolderId })
        }).then(r => r.json()).then(data => {
            if (data.ok) {
                showToast('Folder moved');
                addConsoleLog('Moved folder', 'info');
                loadFolders().then(() => {
                    if (page === 'watch') renderWatchMediaGrid(); else renderMediaGrid();
                });
            }
        }).catch(err => {
            console.error('Move folder error:', err);
            showToast('Failed to move folder', true);
        });
    }
}

// --- Get the full text path for the address bar edit mode ---
function getAddressBarPath(page) {
    const s = page === 'watch' ? state.watch : state;
    let parts = ['Root'];
    for (const crumb of s.folderPath) {
        if (crumb.id === 0) continue;
        parts.push(crumb.name);
    }
    if (s.currentFolderID !== 0) {
        parts.push(getBreadcrumbName(s.currentFolderID, s));
    }
    return parts.join('\\');
}

// --- Address bar click: if not clicking a segment, switch to edit mode ---
function onAddressBarClick(e, page) {
    // Don't enter edit mode if clicking on a segment button
    if (e.target.closest('.address-bar-item')) return;
    
    const prefix = page === 'watch' ? 'watch' : 'browse';
    const bar = document.getElementById(`${prefix}-address-bar`);
    const input = document.getElementById(`${prefix}-address-input`);
    
    bar.classList.add('editing');
    input.value = getAddressBarPath(page);
    input.focus();
    input.select();
}

// --- Address bar keydown: Enter to navigate, Escape to cancel ---
function onAddressBarKeydown(e, page) {
    if (e.key === 'Enter') {
        e.preventDefault();
        resolveAddressBarPath(page);
    } else if (e.key === 'Escape') {
        e.preventDefault();
        exitAddressBarEdit(page);
    }
}

// --- Address bar blur: cancel edit ---
function onAddressBarBlur(page) {
    // Small delay so click events on the bar itself can fire first
    setTimeout(() => exitAddressBarEdit(page), 150);
}

function exitAddressBarEdit(page) {
    const prefix = page === 'watch' ? 'watch' : 'browse';
    const bar = document.getElementById(`${prefix}-address-bar`);
    if (bar) bar.classList.remove('editing');
}

// --- Resolve a typed address bar path ---
function resolveAddressBarPath(page) {
    const prefix = page === 'watch' ? 'watch' : 'browse';
    const input = document.getElementById(`${prefix}-address-input`);
    const typedPath = input.value.trim();
    const s = page === 'watch' ? state.watch : state;
    
    // Split by " > " or ">" or "/" or "\\"
    const parts = typedPath.split(/\s*[>\/\\]\s*/).filter(p => p.length > 0);
    
    // Start from root
    let currentId = 0;
    let newPath = [];
    
    for (let i = 0; i < parts.length; i++) {
        const partName = parts[i].trim();
        if (partName.toLowerCase() === 'root') continue;
        
        // Find folder with this name under currentId
        const match = s.folders.find(f => 
            f.parent_id === currentId && f.name.toLowerCase() === partName.toLowerCase()
        );
        
        if (match) {
            if (i < parts.length - 1) {
                // Intermediate folder: add to path
                newPath.push({ id: currentId, name: currentId === 0 ? 'Root' : getBreadcrumbName(currentId, s) });
            }
            currentId = match.id;
        } else {
            showToast(`Folder not found: "${partName}"`, true);
            exitAddressBarEdit(page);
            return;
        }
    }
    
    // Apply navigation
    s.folderPath = newPath;
    s.currentFolderID = currentId;
    exitAddressBarEdit(page);
    updateAddressBar(page);
    if (page === 'watch') renderWatchMediaGrid(); else renderMediaGrid();
}

// --- Render folder boxes inside a grid ---
function buildFolderBoxesHTML(page) {
    const folders = getFoldersInCurrentView(page);
    if (folders.length === 0) return '';

    const s = page === 'watch' ? state.watch : state;
    return folders.map(f => {
        // Count items in folder
        const mediaInFolder = (page === 'watch' ? state.watch.media : state.media)
            .filter(m => m.folder_id === f.id).length;
        const subFolders = s.folders.filter(sf => sf.parent_id === f.id).length;
        let countText = '';
        if (mediaInFolder > 0 || subFolders > 0) {
            const parts = [];
            if (mediaInFolder > 0) parts.push(`${mediaInFolder} file${mediaInFolder !== 1 ? 's' : ''}`);
            if (subFolders > 0) parts.push(`${subFolders} folder${subFolders !== 1 ? 's' : ''}`);
            countText = parts.join(', ');
        }
        
        const isFocused = (page === 'browse' && state.focusedItem === f.id);
        const classes = ['folder-box'];
        if (isFocused) classes.push('focused');
        
        return `
            <div class="${classes.join(' ')}" 
                 data-id="${f.id}" data-type="folder"
                 tabindex="-1"
                 draggable="false"
                 ondragstart="return false;">
                <div class="folder-icon">📁</div>
                <div class="folder-name">${escapeHtml(f.name)}</div>
                ${countText ? `<div class="folder-item-count">${countText}</div>` : ''}
            </div>
        `;
    }).join('');
}

// --- Context Menu: unified right-click for grid ---
let _ctxTargetType = null;  // 'media' | 'folder' | null (background)
let _ctxTargetId = null;    // id of the right-clicked item

function setupGridContextMenus() {
    const browseGrid = document.getElementById('media-grid');
    if (browseGrid) {
        // Single click (Explorer selection)
        browseGrid.addEventListener('click', handleGridItemClick);
        // Double click (open folder)
        browseGrid.addEventListener('dblclick', handleGridItemDblClick);
        // Right-click context menu
        browseGrid.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            hideAllGridContextMenus();
            _folderCtxTarget = 'browse';
            
            const box = e.target.closest('.media-box, .folder-box');
            if (box) {
                const id = parseInt(box.getAttribute('data-id'));
                const isFolder = box.classList.contains('folder-box');
                _ctxTargetType = isFolder ? 'folder' : 'media';
                _ctxTargetId = id;
                _folderCtxMediaId = isFolder ? null : id;
                
                // Focus/select the right-clicked item if not already selected
                if (!isFolder && !state.selectedItems.includes(id)) {
                    state.selectedItems = [id];
                    state.focusedItem = id;
                    applySelectionVisuals();
                } else {
                    state.focusedItem = id;
                    applySelectionVisuals();
                }
            } else {
                _ctxTargetType = null;
                _ctxTargetId = null;
                _folderCtxMediaId = null;
            }
            
            // Show/hide conditional items
            const ctxOpen = document.getElementById('ctx-open');
            const ctxRename = document.getElementById('ctx-rename');
            const ctxDelete = document.getElementById('ctx-delete');
            const ctxSep1 = document.getElementById('ctx-sep1');
            const ctxSep2 = document.getElementById('ctx-sep2');
            
            const hasTarget = _ctxTargetType !== null;
            ctxOpen.style.display = hasTarget ? '' : 'none';
            ctxRename.style.display = hasTarget ? '' : 'none';
            ctxDelete.style.display = hasTarget ? '' : 'none';
            ctxSep1.style.display = hasTarget ? '' : 'none';
            ctxSep2.style.display = hasTarget ? '' : 'none';
            
            showGridContextMenu(e.clientX, e.clientY);
        });
    }
    
    // Watch page grid (keep simple — no Explorer selection overhaul there)
    const watchGrid = document.getElementById('watch-media-grid');
    if (watchGrid) {
        // Double-click folders to enter them
        watchGrid.addEventListener('dblclick', (e) => {
            const box = e.target.closest('.folder-box');
            if (!box) return;
            const folderId = parseInt(box.getAttribute('data-id'));
            const folder = state.watch.folders.find(f => f.id === folderId);
            if (folder) enterFolder(folder.id, folder.name, 'watch');
        });
        
        watchGrid.addEventListener('contextmenu', (e) => {
            if (e.target.closest('.folder-box')) return;
            e.preventDefault();
            hideAllGridContextMenus();
            _folderCtxTarget = 'watch';
            _ctxTargetType = null;
            _ctxTargetId = null;
            const mediaBox = e.target.closest('.media-box');
            if (mediaBox) {
                _folderCtxMediaId = parseInt(mediaBox.getAttribute('data-id'));
            } else {
                _folderCtxMediaId = null;
            }
            // For watch page, only show New Folder and Select All
            document.getElementById('ctx-open').style.display = 'none';
            document.getElementById('ctx-rename').style.display = 'none';
            document.getElementById('ctx-delete').style.display = 'none';
            document.getElementById('ctx-sep1').style.display = 'none';
            document.getElementById('ctx-sep2').style.display = 'none';
            showGridContextMenu(e.clientX, e.clientY);
        });
    }
}

function showGridContextMenu(x, y) {
    const menu = document.getElementById('grid-context-menu');
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    menu.classList.add('visible');
}

function hideAllGridContextMenus() {
    document.getElementById('grid-context-menu')?.classList.remove('visible');
}

// Close context menus on click anywhere
document.addEventListener('click', () => hideAllGridContextMenus());
document.addEventListener('contextmenu', (e) => {
    // If right-clicking somewhere other than our grid, close menus
    if (!e.target.closest('#media-grid') && !e.target.closest('#watch-media-grid')) {
        hideAllGridContextMenus();
    }
});

// --- Create Folder Modal ---
function showCreateFolderModal() {
    hideAllGridContextMenus();
    _folderEditMode = 'create';
    _folderEditId = null;
    document.getElementById('folder-modal-title').textContent = '📁 Create Folder';
    document.getElementById('folder-save-btn').textContent = 'Save';
    
    // If right-clicked on a media item, pre-fill with its name
    const input = document.getElementById('folder-name-input');
    if (_folderCtxMediaId) {
        const page = _folderCtxTarget || 'browse';
        const allMedia = page === 'watch' ? state.watch.media : state.media;
        const item = allMedia.find(m => m.id === _folderCtxMediaId);
        if (item) {
            // Use title or file name (strip extension)
            let name = item.title || item.file_name || '';
            const dotIdx = name.lastIndexOf('.');
            if (dotIdx > 0) name = name.substring(0, dotIdx);
            input.value = name;
        } else {
            input.value = '';
        }
    } else {
        input.value = '';
    }
    
    document.getElementById('folder-name-modal').classList.add('active');
    setTimeout(() => {
        input.focus();
        input.select();
    }, 100);
    
    _folderCtxMediaId = null;
}

function showRenameFolderModal(folderId, currentName) {
    hideAllGridContextMenus();
    _folderEditMode = 'rename';
    _folderEditId = folderId;
    document.getElementById('folder-modal-title').textContent = '✏️ Rename Folder';
    document.getElementById('folder-name-input').value = currentName;
    document.getElementById('folder-save-btn').textContent = 'Save';
    document.getElementById('folder-name-modal').classList.add('active');
    setTimeout(() => {
        const input = document.getElementById('folder-name-input');
        input.focus();
        input.select();
    }, 100);
}

function closeFolderNameModal() {
    document.getElementById('folder-name-modal').classList.remove('active');
    _folderEditMode = null;
    _folderEditId = null;
}

async function saveFolderName() {
    const name = document.getElementById('folder-name-input').value.trim();
    if (!name) {
        showToast('Please enter a folder name', true);
        return;
    }

    try {
        if (_folderEditMode === 'create') {
            const page = _folderCtxTarget || 'browse';
            const s = page === 'watch' ? state.watch : state;
            const res = await fetch('/api/folders', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name, parent_id: s.currentFolderID })
            });
            const data = await res.json();
            if (data.id) {
                showToast(`Folder "${name}" created`);
                addConsoleLog(`Created folder: ${name}`, 'success');
                await loadFolders();
                if (page === 'watch') renderWatchMediaGrid(); else renderMediaGrid();
            } else {
                showToast(data.error || 'Failed to create folder', true);
            }
        } else if (_folderEditMode === 'rename' && _folderEditId) {
            const res = await fetch(`/api/folders/${_folderEditId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name })
            });
            const data = await res.json();
            if (data.ok) {
                showToast(`Folder renamed to "${name}"`);
                addConsoleLog(`Renamed folder to: ${name}`, 'success');
                await loadFolders();
                renderMediaGrid();
                renderWatchMediaGrid();
            } else {
                showToast(data.error || 'Failed to rename folder', true);
            }
        }
    } catch (e) {
        console.error('Folder save error:', e);
        showToast('Failed to save folder', true);
    }

    closeFolderNameModal();
}

// Enter key to save folder/rename, Escape to close modals
document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        if (document.getElementById('folder-name-modal').classList.contains('active')) {
            saveFolderName();
        } else if (document.getElementById('rename-media-modal').classList.contains('active')) {
            confirmRenameMedia();
        }
    }
    if (e.key === 'Escape') {
        closeFolderNameModal();
        closeFolderDeleteModal();
        closeRenameMediaModal();
    }
});

// --- Delete Folder Confirmation ---
async function showDeleteFolderConfirm() {
    hideAllGridContextMenus();
    if (!_folderDeleteId) return;

    try {
        const res = await fetch(`/api/folders/${_folderDeleteId}/count`);
        const data = await res.json();
        const s = (_folderCtxTarget === 'watch') ? state.watch : state;
        const folder = s.folders.find(f => f.id === _folderDeleteId);
        const folderName = folder ? folder.name : 'Unknown';
        
        // Determine the parent folder name
        const parentId = folder ? folder.parent_id : 0;
        const parentName = parentId === 0 ? 'Root' : getBreadcrumbName(parentId, s);
        
        let info = `<strong>Folder:</strong> ${escapeHtml(folderName)}<br>`;
        const hasContents = data.media_count > 0 || data.folder_count > 0;
        if (data.media_count > 0) {
            info += `<strong>${data.media_count}</strong> file${data.media_count !== 1 ? 's' : ''} inside<br>`;
        }
        if (data.folder_count > 0) {
            info += `<strong>${data.folder_count}</strong> sub-folder${data.folder_count !== 1 ? 's' : ''} inside<br>`;
        }
        if (!hasContents) {
            info += 'This folder is empty.';
        }

        document.getElementById('folder-delete-info').innerHTML = info;
        
        // Show appropriate buttons and warning based on contents
        const moveBtn = document.getElementById('folder-delete-move-btn');
        const deleteBtn = document.getElementById('folder-delete-all-btn');
        const emptyBtn = document.getElementById('folder-delete-empty-btn');
        const warning = document.getElementById('folder-delete-warning');
        
        if (hasContents) {
            moveBtn.style.display = '';
            moveBtn.textContent = `📦 Move to ${parentName}`;
            deleteBtn.style.display = '';
            emptyBtn.style.display = 'none';
            warning.textContent = '⚠️ "Delete Everything" removes all files from the legacy index permanently.';
        } else {
            moveBtn.style.display = 'none';
            deleteBtn.style.display = 'none';
            emptyBtn.style.display = '';
            warning.textContent = '⚠️ This cannot be undone.';
        }
        
        document.getElementById('folder-delete-modal').classList.add('active');
    } catch (e) {
        console.error('Failed to get folder info:', e);
        showToast('Failed to get folder info', true);
    }
}

function closeFolderDeleteModal() {
    document.getElementById('folder-delete-modal').classList.remove('active');
}

async function confirmDeleteFolder(mode) {
    if (!_folderDeleteId) return;

    try {
        const url = mode === 'delete'
            ? `/api/folders/${_folderDeleteId}?mode=delete`
            : `/api/folders/${_folderDeleteId}?mode=move`;
        const res = await fetch(url, { method: 'DELETE' });
        const data = await res.json();
        if (data.ok) {
            const page = _folderCtxTarget || 'browse';
            const s = page === 'watch' ? state.watch : state;
            
            // If we're inside the deleted folder, navigate to parent
            if (s.currentFolderID === _folderDeleteId) {
                const parentEntry = s.folderPath.length > 0
                    ? s.folderPath[s.folderPath.length - 1]
                    : { id: 0 };
                s.currentFolderID = parentEntry.id;
                s.folderPath = s.folderPath.slice(0, -1);
            }
            
            if (mode === 'delete') {
                showToast(`Folder and ${data.items_deleted || 0} file(s) deleted`);
                addConsoleLog(`Folder deleted with ${data.items_deleted || 0} file(s)`, 'success');
            } else {
                showToast(`Folder deleted, ${data.items_moved || 0} item(s) moved to parent`);
                addConsoleLog(`Folder deleted, ${data.items_moved || 0} items moved to parent`, 'success');
            }
            
            // Reload both media and folders since items changed
            await Promise.all([loadFolders(), loadMediaSilent()]);
            renderMediaGrid();
            renderWatchMediaGrid();
        } else {
            showToast(data.error || 'Failed to delete folder', true);
        }
    } catch (e) {
        console.error('Delete folder error:', e);
        showToast('Failed to delete folder', true);
    }

    closeFolderDeleteModal();
    _folderDeleteId = null;
}

// Close modals when clicking directly on the overlay backdrop.
// Uses mousedown (not click) so that a text-selection drag that ends
// outside the modal content box does NOT close the modal — mousedown
// only fires at the start of a new press, so e.target will be exactly
// where the user pressed, not where they released after a drag.
document.addEventListener('mousedown', (e) => {
    const nameModal = document.getElementById('folder-name-modal');
    if (nameModal.classList.contains('active') && e.target === nameModal) {
        closeFolderNameModal();
    }
    const delModal = document.getElementById('folder-delete-modal');
    if (delModal.classList.contains('active') && e.target === delModal) {
        closeFolderDeleteModal();
    }
    const renameModal = document.getElementById('rename-media-modal');
    if (renameModal.classList.contains('active') && e.target === renameModal) {
        closeRenameMediaModal();
    }
});

// --- Drag & Drop ---
function onMediaDragStart(e, mediaId) {
    e.preventDefault();
    e.stopPropagation();
    return false;
}

function onFolderDragStart(e, folderId) {
    e.preventDefault();
    e.stopPropagation();
    return false;
}

function onFolderDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const folderBox = e.target.closest('.folder-box');
    if (folderBox) folderBox.classList.add('drag-over');
}

function onFolderDragLeave(e) {
    const folderBox = e.target.closest('.folder-box');
    if (folderBox) folderBox.classList.remove('drag-over');
}

async function onFolderDrop(e, targetFolderId, page) {
    e.preventDefault();
    const folderBox = e.target.closest('.folder-box');
    if (folderBox) folderBox.classList.remove('drag-over');

    let payload;
    try {
        payload = JSON.parse(e.dataTransfer.getData('text/plain'));
    } catch { return; }

    if (payload.type === 'media') {
        // Support both legacy single-id and new multi-id format
        const mediaIds = payload.ids || [payload.id];
        
        // Move media into folder
        try {
            const res = await fetch('/api/folders/move-media', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ media_ids: mediaIds, folder_id: targetFolderId })
            });
            const data = await res.json();
            if (data.ok) {
                // Update local state for all moved items
                const allMedia = page === 'watch' ? state.watch.media : state.media;
                const idSet = new Set(mediaIds);
                allMedia.forEach(m => {
                    if (idSet.has(m.id)) m.folder_id = targetFolderId;
                });
                const count = mediaIds.length;
                showToast(`${count} file${count !== 1 ? 's' : ''} moved to folder`);
                addConsoleLog(`Moved ${count} file(s) to folder`, 'info');
                if (page === 'watch') renderWatchMediaGrid(); else renderMediaGrid();
            }
        } catch (err) {
            console.error('Move media error:', err);
            showToast('Failed to move file(s)', true);
        }
    } else if (payload.type === 'folder') {
        if (payload.id === targetFolderId) return; // Can't drop on self
        // Move folder into another folder
        try {
            const res = await fetch('/api/folders/move-folder', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ folder_id: payload.id, parent_id: targetFolderId })
            });
            const data = await res.json();
            if (data.ok) {
                showToast('Folder moved');
                addConsoleLog('Moved folder', 'info');
                await loadFolders();
                if (page === 'watch') renderWatchMediaGrid(); else renderMediaGrid();
            }
        } catch (err) {
            console.error('Move folder error:', err);
            showToast('Failed to move folder', true);
        }
    }
}

// Clear dragging class on drag end (listen globally)
document.addEventListener('dragend', (e) => {
    document.querySelectorAll('.dragging').forEach(el => el.classList.remove('dragging'));
    document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
});

// ===========================================
// Browser-Side TRACE Diagnostics
// ===========================================
// Captures Navigation Timing + Resource Timing from the Performance API
// and POSTs a structured diagnostic payload to /api/diag.
// The server logs everything at TRACE level so we can diagnose
// rendering vs download issues, slow sub-resource fetches, etc.
(function () {
    const verboseUIInputDiagnostics = true;

    window.addEventListener('load', () => {
        // Wait a tick so all PerformanceResourceTiming entries are flushed.
        setTimeout(collectAndSendDiagnostics, 800);
    });

    if (verboseUIInputDiagnostics) {
        const safeTag = (el) => (el && el.tagName ? String(el.tagName).toLowerCase() : 'unknown');
        const safeID = (el) => (el && el.id ? String(el.id) : '');
        const safeClass = (el) => (el && el.className ? String(el.className).slice(0, 160) : '');

        const sendUIEvent = (eventType, payload) => {
            const body = {
                timestamp: new Date().toISOString(),
                eventType,
                page: window.location.hash || '#dashboard',
                payload: payload || {},
            };
            fetch('/api/ui-event', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            }).catch(() => {});
        };

        document.addEventListener('click', (e) => {
            sendUIEvent('click', {
                x: e.clientX,
                y: e.clientY,
                button: e.button,
                targetTag: safeTag(e.target),
                targetID: safeID(e.target),
                targetClass: safeClass(e.target),
            });
        }, true);

        document.addEventListener('dblclick', (e) => {
            sendUIEvent('dblclick', {
                x: e.clientX,
                y: e.clientY,
                targetTag: safeTag(e.target),
                targetID: safeID(e.target),
                targetClass: safeClass(e.target),
            });
        }, true);

        document.addEventListener('contextmenu', (e) => {
            sendUIEvent('contextmenu', {
                x: e.clientX,
                y: e.clientY,
                targetTag: safeTag(e.target),
                targetID: safeID(e.target),
                targetClass: safeClass(e.target),
            });
        }, true);

        document.addEventListener('keydown', (e) => {
            sendUIEvent('keydown', {
                key: e.key,
                code: e.code,
                ctrl: !!e.ctrlKey,
                shift: !!e.shiftKey,
                alt: !!e.altKey,
                meta: !!e.metaKey,
                repeat: !!e.repeat,
                targetTag: safeTag(e.target),
                targetID: safeID(e.target),
                targetClass: safeClass(e.target),
            });
        }, true);

        document.addEventListener('keyup', (e) => {
            sendUIEvent('keyup', {
                key: e.key,
                code: e.code,
                ctrl: !!e.ctrlKey,
                shift: !!e.shiftKey,
                alt: !!e.altKey,
                meta: !!e.metaKey,
                targetTag: safeTag(e.target),
                targetID: safeID(e.target),
                targetClass: safeClass(e.target),
            });
        }, true);
    }

    function collectAndSendDiagnostics() {
        try {
            const nav = performance.getEntriesByType('navigation')[0];
            const resources = performance.getEntriesByType('resource');

            // ---- Navigation timing ----
            const navigation = nav ? {
                type:                       nav.type,
                redirectCount:              nav.redirectCount,
                protocol:                   nav.nextHopProtocol,
                transferSize:               nav.transferSize,
                encodedBodySize:            nav.encodedBodySize,
                decodedBodySize:            nav.decodedBodySize,
                domainLookupMs:             Math.round(nav.domainLookupEnd - nav.domainLookupStart),
                connectMs:                  Math.round(nav.connectEnd - nav.connectStart),
                requestStartMs:             Math.round(nav.requestStart),
                ttfbMs:                     Math.round(nav.responseStart - nav.requestStart),
                htmlTransferMs:             Math.round(nav.responseEnd - nav.responseStart),
                domParsingMs:               Math.round(nav.domInteractive - nav.responseEnd),
                domContentLoadedMs:         Math.round(nav.domContentLoadedEventEnd - nav.startTime),
                domCompleteMs:              Math.round(nav.domComplete - nav.startTime),
                fullLoadMs:                 Math.round(nav.loadEventEnd - nav.startTime),
            } : null;

            // ---- App resources (our server) ----
            const appResources = resources
                .filter(r => r.name.includes(window.location.host))
                .map(r => {
                    const u = new URL(r.name);
                    return {
                        path:            u.pathname + u.search,
                        initiator:       r.initiatorType,
                        protocol:        r.nextHopProtocol,
                        transferSize:    r.transferSize,
                        encodedBodySize: r.encodedBodySize,
                        decodedBodySize: r.decodedBodySize,
                        startMs:         Math.round(r.startTime),
                        endMs:           Math.round(r.responseEnd),
                        durationMs:      Math.round(r.duration),
                    };
                });

            // ---- CDN resources ----
            const cdnResources = resources
                .filter(r => !r.name.includes(window.location.host))
                .map(r => ({
                    url:          r.name,
                    initiator:    r.initiatorType,
                    startMs:      Math.round(r.startTime),
                    endMs:        Math.round(r.responseEnd),
                    durationMs:   Math.round(r.duration),
                    transferSize: r.transferSize,
                }));

            // ---- Derived anomaly flags ----
            const anomalies = [];
            // Detect if any app resource has zero decodedBodySize (possible download/block)
            appResources.forEach(r => {
                if (r.decodedBodySize === 0 && r.transferSize > 0) {
                    anomalies.push(`Zero decodedBody for ${r.path} (transfer=${r.transferSize})`);
                }
            });
            // Detect abnormal gap between HTML end and first sub-resource start
            if (nav && appResources.length > 0) {
                const htmlEnd = Math.round(nav.responseEnd);
                const firstSub = Math.min(...appResources.map(r => r.startMs));
                const gap = firstSub - htmlEnd;
                if (gap > 1000) {
                    anomalies.push(`Large gap (${gap}ms) between HTML responseEnd and first sub-resource start`);
                }
            }

            const payload = {
                timestamp:      new Date().toISOString(),
                userAgent:      navigator.userAgent,
                platform:       navigator.platform,
                language:       navigator.language,
                url:            window.location.href,
                screenWidth:    screen.width,
                screenHeight:   screen.height,
                windowWidth:    window.innerWidth,
                windowHeight:   window.innerHeight,
                connectionType: navigator.connection ? navigator.connection.effectiveType : 'unknown',
                navigation:     navigation,
                appResources:   appResources,
                cdnResources:   cdnResources,
                anomalies:      anomalies,
                totalResources: resources.length,
            };

            // Fire-and-forget POST — never block the UI.
            fetch('/api/diag', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            }).catch(() => {}); // Silently ignore send failures
        } catch (e) {
            console.warn('[Diag] Browser diagnostics collection failed:', e);
        }
    }
})();

// ===========================================
// Init
// ===========================================
document.addEventListener('DOMContentLoaded', () => {
    // Fire everything concurrently.  loadDashboard already parallelises
    // its three internal API calls via Promise.all, so the full init
    // completes in a single network round-trip instead of a serial chain.
    // This is critical for Brave, which adds ~3 s per sequential fetch
    // due to its connection-isolation privacy features.
    loadDashboard();
    loadTerminalHistory();
    initWebSocket();
    setupGridContextMenus();
    setupExplorerKeyboard();
    initChannelBrowserHandlers();
});
