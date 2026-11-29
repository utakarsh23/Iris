const fs = require('fs');
const path = require('path');
const { shell, ipcRenderer } = require('electron');

let API_BASE = '';
let API_KEY = '';

// Load .env explicitly for the frontend
try {
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath)) {
        const envContent = fs.readFileSync(envPath, 'utf8');
        const match = envContent.match(/^API_BASE_URL=(.*)$/m);
        if (match && match[1]) {
            API_BASE = match[1].trim();
        }
        const keyMatch = envContent.match(/^IRIS_API_KEY=(.*)$/m);
        if (keyMatch && keyMatch[1]) API_KEY = keyMatch[1].trim();
    }
} catch (e) {
    console.error('Failed to load frontend .env file:', e);
}

// Every backend call carries the app's key and this Mac's time zone ("today" = your today)
const USER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const nativeFetch = window.fetch.bind(window);
window.fetch = (url, opts = {}) => {
    const target = typeof url === 'string' ? url : (url && url.url) || '';
    const base = API_BASE.replace(/\/event\/?$/, '');
    if (API_BASE && target.startsWith(base)) {
        const headers = new Headers(opts.headers || {});
        if (API_KEY) headers.set('x-iris-key', API_KEY);
        headers.set('x-timezone', USER_TZ);
        opts = { ...opts, headers };
    }
    return nativeFetch(url, opts);
};

// DOM Elements
const $ = (id) => document.getElementById(id);
const loading = $('loading');
const emptyState = $('emptyState');
const eventsList = $('eventsList');
const refreshBtn = $('refreshBtn');
const footerStatus = $('footerStatus');
const tabs = document.querySelectorAll('.tab');
const searchWrap = $('searchWrap');
const searchToggle = $('searchToggle');
const searchInput = $('searchInput');
const searchClear = $('searchClear');
const trashCount = $('trashCount');

const hero = $('hero');
const heroTitle = $('heroTitle');
const heroMeta = $('heroMeta');
const heroWhen = $('heroWhen');
const heroCountdown = $('heroCountdown');
const heroProgress = $('heroProgress');

const modeList = $('modeList');
const modeCalendar = $('modeCalendar');
const viewBtns = document.querySelectorAll('.view-btn');

const chatSheet = $('chatSheet');
const chatLog = $('chatLog');
const chatClose = $('chatClose');
const composer = $('composer');
const chatInput = $('chatInput');
const sendBtn = $('sendBtn');

const fetchMailsBtn = $('fetchMailsBtn');
const aiSummary = $('aiSummary');
const aiSummaryText = $('aiSummaryText');

let currentView = localStorage.getItem('irisView') === 'calendar' ? 'calendar' : 'list';
let currentTab = 'upcoming';
let searchTimeout = null;
let trashedEvents = []; // UI-only trash — no backend calls
let nextEvent = null;
let chatHistory = [];
let chatBusy = false;

const ICONS = {
    open: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
    check: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    close: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    restore: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
    calm: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>',
    warn: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 8v5M12 16.5v.5"/><circle cx="12" cy="12" r="9"/></svg>',
    trash: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    tick: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#d4ff3a" stroke-width="2.6" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>'
};

const PRIORITY_LABEL = { 'ultra-high': 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const PRIORITY_COLOR = { 'ultra-high': '#ff6b5a', high: '#ffb37a', medium: '#9aa3ff', low: '#6b6b68' };

$('brandDate').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

// ========== VIEW SWITCH (list / calendar) ==========
function setView(view) {
    currentView = view;
    localStorage.setItem('irisView', view);
    viewBtns.forEach(b => b.classList.toggle('active', b.dataset.view === view));
    modeList.classList.toggle('hidden', view !== 'list');
    modeCalendar.classList.toggle('hidden', view !== 'calendar');
    searchToggle.classList.toggle('hidden', view !== 'list');
    refreshCurrent();
}

viewBtns.forEach(btn => btn.addEventListener('click', () => setView(btn.dataset.view)));

function refreshCurrent() {
    if (currentView === 'calendar') {
        loadCalendar();
    } else if (currentTab === 'trash') {
        renderTrash();
    } else if (currentTab === 'todo') {
        if (!eventsList.querySelector('.todo-add')) showLoading();
        renderTodoTab();
    } else {
        fetchEvents();
    }
}

// ========== TAB SWITCHING ==========
tabs.forEach(tab => {
    tab.addEventListener('click', () => {
        tabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentTab = tab.dataset.tab;
        refreshCurrent();
    });
});

// ========== ACTIONS ==========
refreshBtn.addEventListener('click', () => {
    searchInput.value = '';
    searchClear.classList.add('hidden');
    refreshCurrent();
});

fetchMailsBtn.addEventListener('click', async () => {
    fetchMailsBtn.classList.add('loading');
    const label = fetchMailsBtn.querySelector('span');
    const originalText = label.textContent;

    try {
        const res = await fetch(`${API_BASE}/load`);
        const data = await res.json();

        if (res.ok) {
            // Wait a moment for GAS to process and hit webhook
            label.textContent = 'Syncing';
            setTimeout(() => {
                refreshCurrent();
                label.textContent = originalText;
                fetchMailsBtn.classList.remove('loading');
            }, 5000);
        } else {
            throw new Error(data.message);
        }
    } catch (err) {
        console.error('Fetch trigger failed:', err);
        label.textContent = 'Failed';
        setTimeout(() => {
            label.textContent = originalText;
            fetchMailsBtn.classList.remove('loading');
        }, 2000);
    }
});

// ========== SEARCH ==========
searchToggle.addEventListener('click', () => {
    const opening = searchWrap.classList.contains('collapsed');
    searchWrap.classList.toggle('collapsed', !opening);
    searchToggle.classList.toggle('active', opening);
    if (opening) {
        setTimeout(() => searchInput.focus(), 120);
    } else if (searchInput.value) {
        searchClear.click();
    }
});

searchInput.addEventListener('input', () => {
    const query = searchInput.value.trim();
    searchClear.classList.toggle('hidden', query.length === 0);

    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
        if (query.length > 0) {
            searchEvents(query);
        } else {
            refreshCurrent();
        }
    }, 300);
});

searchClear.addEventListener('click', () => {
    searchInput.value = '';
    searchClear.classList.add('hidden');
    refreshCurrent();
});

async function searchEvents(query) {
    showLoading();
    refreshBtn.classList.add('spinning');

    try {
        const res = await fetch(`${API_BASE}/search?q=${encodeURIComponent(query)}`);
        const data = await res.json();
        renderEvents(deduplicateEventsList(data.events || []));
        footerStatus.textContent = `Results for "${query}"`;
    } catch (err) {
        console.error('Search failed:', err);
        showEmpty('warn', 'Search failed', 'Is your backend running?');
    } finally {
        refreshBtn.classList.remove('spinning');
    }
}

// ========== FETCH EVENTS (list) ==========
async function fetchEvents() {
    showLoading();
    refreshBtn.classList.add('spinning');

    let endpoint;
    switch (currentTab) {
        case 'upcoming': endpoint = `${API_BASE}/upcoming`; break;
        case 'past': endpoint = `${API_BASE}/past/7`; break;
        case 'all': endpoint = `${API_BASE}/all`; break;
        case 'trash':
            renderTrash();
            refreshBtn.classList.remove('spinning');
            return;
    }

    try {
        const res = await fetch(endpoint);
        const data = await res.json();

        let events = [];
        if (currentTab === 'all' && data.events) {
            events = [...(data.events.upcoming || []), ...(data.events.past || [])];
        } else if (data.events) {
            events = data.events;
        }

        // Filter out trashed events from display
        const trashedIds = new Set(trashedEvents.map(e => e._id));
        events = deduplicateEventsList(events.filter(e => !trashedIds.has(e._id)));

        renderEvents(events);

        if (currentTab === 'upcoming') {
            updateHero(events);
            checkNotifications(events);
        }
        markUpdated();
    } catch (err) {
        console.error('Failed to fetch events:', err);
        setOnline(false);
        showEmpty('warn', 'Connection failed', 'Is your backend running?');
    } finally {
        refreshBtn.classList.remove('spinning');
    }
}

function markUpdated() {
    setOnline(true);
    footerStatus.textContent = `Synced ${new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
}

function setOnline(ok) {
    document.querySelector('.status-dot-live').classList.toggle('off', !ok);
    if (!ok) footerStatus.textContent = 'Offline';
}

// ========== TRASH ==========
// Dismiss = really delete (hidden everywhere, incl. the calendar feed). Trash keeps this
// session's deletions so a mistake can be restored.
function trashEvent(event) {
    trashedEvents.push(event);
    updateTrashCount();
    fetch(`${API_BASE}/remove/${event._id}`, { method: 'PUT' })
        .catch(err => console.error('Delete failed:', err));
}

function restoreEvent(event) {
    trashedEvents = trashedEvents.filter(e => e._id !== event._id);
    updateTrashCount();
    fetch(`${API_BASE}/restore/${event._id}`, { method: 'PUT' })
        .then(() => refreshCurrent())
        .catch(err => console.error('Restore failed:', err));
}

function updateTrashCount() {
    trashCount.textContent = trashedEvents.length;
    trashCount.classList.toggle('hidden', trashedEvents.length === 0);
}

function renderTrash() {
    loading.classList.add('hidden');
    if (trashedEvents.length === 0) {
        showEmpty('trash', 'Trash is empty', 'Dismissed events land here');
        footerStatus.textContent = '0 items in trash';
        return;
    }
    eventsList.classList.add('animate');
    renderGroups(trashedEvents, createTrashCard);
    footerStatus.textContent = `${trashedEvents.length} item${trashedEvents.length > 1 ? 's' : ''} in trash`;
}

// ========== RENDER LIST ==========
function renderEvents(events, animate = true) {
    eventsList.classList.toggle('animate', animate);
    if (!events || events.length === 0) {
        showEmpty('calm', "You're all clear", 'Nothing scheduled. Ask Iris to plan something.');
        return;
    }
    renderGroups(events, createEventCard);
}

function renderGroups(events, makeCard) {
    eventsList.innerHTML = '';
    let i = 0; // stagger index for the entrance animation

    for (const { label, isToday, items } of groupByDate(events)) {
        const group = document.createElement('div');
        group.className = 'date-group';

        const labelEl = document.createElement('div');
        labelEl.style.setProperty('--i', Math.min(i++, 12));
        labelEl.className = `date-label${isToday ? ' is-today' : ''}`;
        labelEl.innerHTML = `<span>${escapeHtml(label)}</span><span class="date-count">${items.length} item${items.length > 1 ? 's' : ''}</span>`;
        group.appendChild(labelEl);

        const body = document.createElement('div');
        body.className = 'date-group-body';
        items
            .slice()
            .sort((a, b) => (a.time || '00:00').localeCompare(b.time || '00:00'))
            .forEach(event => {
                const card = makeCard(event);
                card.style.setProperty('--i', Math.min(i++, 12));
                body.appendChild(card);
            });
        group.appendChild(body);

        eventsList.appendChild(group);
    }

    loading.classList.add('hidden');
    emptyState.classList.add('hidden');
    eventsList.classList.remove('hidden');
}

// ========== TIME HELPERS ==========
function cleanTitleOf(event) {
    const t = event.title || '';
    const colonIdx = t.indexOf(':');
    return colonIdx !== -1 ? t.substring(colonIdx + 1).trim() : t;
}

function to12h(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return { time: `${h % 12 || 12}:${String(m).padStart(2, '0')}`, ampm: h >= 12 ? 'PM' : 'AM' };
}

function addMinutes(hhmm, mins) {
    const [h, m] = hhmm.split(':').map(Number);
    const total = (h * 60 + m + mins) % (24 * 60);
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function toMinutes(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
}

function formatDuration(mins) {
    if (!mins) return '';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h && m) return `${h}h ${m}m`;
    return h ? `${h} hr${h > 1 ? 's' : ''}` : `${m} min`;
}

function isTimed(event) {
    return event.time && event.time !== '00:00';
}

/** "4:00 – 10:00 PM" or "9:30 AM" */
function timeRange(event) {
    if (!isTimed(event)) return 'All day';
    const s = to12h(event.time);
    if (!event.duration) return `${s.time} ${s.ampm}`;
    const e = to12h(addMinutes(event.time, event.duration));
    return s.ampm === e.ampm ? `${s.time} – ${e.time} ${e.ampm}` : `${s.time} ${s.ampm} – ${e.time} ${e.ampm}`;
}

/** YYYY-MM-DD of the event (dates are stored as UTC midnight) */
function eventDay(event) {
    return new Date(event.date).toISOString().split('T')[0];
}

function eventStart(event) {
    return new Date(`${eventDay(event)}T${event.time || '00:00'}:00`);
}

/** local YYYY-MM-DD */
function ymd(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function untilText(ms) {
    const mins = Math.max(0, Math.round(ms / 60000));
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    if (h < 24) return `${h}h ${mins % 60}m`;
    const d = Math.floor(h / 24);
    return `${d}d ${h % 24}h`;
}

// ========== NEXT UP ==========
function updateHero(events) {
    const now = Date.now();
    const candidates = (events || [])
        .filter(e => isTimed(e) && ['pending', 'rescheduled'].includes(e.eventStatus))
        .map(e => ({ e, start: eventStart(e).getTime() }))
        .filter(x => x.start + (x.e.duration || 60) * 60000 > now)
        .sort((a, b) => a.start - b.start);

    if (candidates.length === 0) {
        nextEvent = null;
        hero.classList.add('hidden');
        return;
    }

    nextEvent = candidates[0];
    const { e } = nextEvent;
    const priority = (e.priority || 'low').toLowerCase();
    heroTitle.textContent = cleanTitleOf(e);
    heroTitle.title = cleanTitleOf(e);
    heroWhen.textContent = `Next · ${dayWord(new Date(eventDay(e) + 'T00:00:00'))}, ${timeRange(e)}`;
    heroMeta.innerHTML = `<span class="tag prio-${priority}">${escapeHtml(PRIORITY_LABEL[priority] || 'Low')}</span>`;
    hero.classList.remove('hidden');
    tickHero();
}

function tickHero() {
    if (!nextEvent) return;
    const now = Date.now();
    const { start, e } = nextEvent;
    const end = start + (e.duration || 60) * 60000;

    if (now >= start) {
        hero.classList.add('is-now');
        heroCountdown.textContent = `Now · ${untilText(end - now)} left`;
        heroProgress.style.width = `${Math.min(100, ((now - start) / (end - start)) * 100)}%`;
    } else {
        hero.classList.remove('is-now');
        heroCountdown.textContent = `in ${untilText(start - now)}`;
        // Bar fills across the 12 hours leading up to the event
        heroProgress.style.width = `${Math.max(3, 100 - ((start - now) / (12 * 3600000)) * 100)}%`;
    }
}
setInterval(tickHero, 30000);

aiSummary.addEventListener('click', () => aiSummary.classList.toggle('expanded'));

// ========== EVENT CARDS ==========
function cardShell(event) {
    const card = document.createElement('div');
    const status = (event.eventStatus || 'pending').toLowerCase();
    const isBlock = (event.eventType || '').toUpperCase() === 'BLOCK';
    card.className = `event-card${isBlock ? ' is-block' : ''}${status === 'completed' ? ' is-done' : ''}`;
    return card;
}

function timeColumn(event) {
    if (!isTimed(event)) {
        return `<div class="event-time-col"><div class="t-main">All day</div></div>`;
    }
    const { time, ampm } = to12h(event.time);
    const sub = event.duration ? `<div class="t-sub">${formatDuration(event.duration)}</div>` : '';
    return `<div class="event-time-col"><div class="t-main">${time} ${ampm}</div>${sub}</div>`;
}

function descriptionOf(event) {
    if ((event.eventType || '').toUpperCase() === 'BLOCK' && event.duration) {
        return `Blocked until ${timeRange(event).split('– ')[1] || ''}`.trim();
    }
    return event.description || '';
}

function travelTags(event) {
    const tags = [];
    if (event.travelBefore) tags.push(`<span class="tag">${formatDuration(event.travelBefore)} travel before</span>`);
    if (event.travelAfter) tags.push(`<span class="tag">${formatDuration(event.travelAfter)} travel after</span>`);
    return tags.join('');
}

function metaRow(event) {
    const status = (event.eventStatus || 'pending').toLowerCase();
    // Only surface status when it's not the default
    const statusTag = status !== 'pending'
        ? `<span class="tag status-${status}"><span class="status-dot"></span>${status}</span>`
        : '';
    const typeTag = `<span class="tag">${escapeHtml(titleCase(event.eventType || 'Other'))}</span>`;
    return `<div class="event-meta">${typeTag}${statusTag}${travelTags(event)}</div>`;
}

function prioTag(event) {
    const p = (event.priority || 'low').toLowerCase();
    return `<span class="tag prio-tag prio-${p}">${PRIORITY_LABEL[p] || 'Low'}</span>`;
}

function createEventCard(event) {
    const card = cardShell(event);
    const status = (event.eventStatus || 'pending').toLowerCase();
    const cleanTitle = cleanTitleOf(event);
    const desc = descriptionOf(event);

    card.innerHTML = `
        ${timeColumn(event)}
        <div class="event-content">
            <div class="event-header-row">
                <span class="event-title" title="${escapeHtml(cleanTitle)}">${escapeHtml(cleanTitle)}</span>
                <div class="side">
                    ${prioTag(event)}
                    <div class="card-actions">
                        <button class="open-url-btn" title="Open in Gmail" ${!event.emailUrl ? 'style="display:none;"' : ''}>${ICONS.open}</button>
                        <button class="complete-btn" title="Mark as completed" ${status === 'completed' ? 'disabled' : ''}>${ICONS.check}</button>
                        <button class="trash-btn" title="Dismiss">${ICONS.close}</button>
                    </div>
                </div>
            </div>
            ${desc ? `<div class="event-desc">${escapeHtml(desc)}</div>` : ''}
            ${metaRow(event)}
        </div>
    `;

    // Trash = UI-only dismiss, no backend call
    card.querySelector('.trash-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        trashEvent(event);
        removeCardAnimated(card, 24, () => {
            if (eventsList.querySelectorAll('.event-card').length === 0) {
                showEmpty('calm', 'All cleared', 'No events left');
            }
        });
    });

    const openBtn = card.querySelector('.open-url-btn');
    if (event.emailUrl) {
        openBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            shell.openExternal(event.emailUrl);
        });
    }

    const completeBtn = card.querySelector('.complete-btn');
    if (status !== 'completed') {
        completeBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            completeBtn.disabled = true;
            const ok = await markCompleted(event);
            if (ok) {
                card.classList.add('is-done');
                card.querySelector('.event-meta').innerHTML = metaRow(event).replace(/^<div class="event-meta">|<\/div>$/g, '');
                if (nextEvent && nextEvent.e._id === event._id) fetchEvents();
            } else {
                completeBtn.disabled = false;
            }
        });
    }

    return card;
}

async function markCompleted(event) {
    try {
        const res = await fetch(`${API_BASE}/update/${event._id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ eventStatus: 'completed' })
        });
        if (res.ok) event.eventStatus = 'completed';
        return res.ok;
    } catch (err) {
        console.error('Failed to mark event as completed', err);
        return false;
    }
}

function removeCardAnimated(card, dx, after) {
    card.style.transition = 'all 0.22s cubic-bezier(0.16, 1, 0.3, 1)';
    card.style.opacity = '0';
    card.style.transform = `translateX(${dx}px)`;
    setTimeout(() => {
        const group = card.closest('.date-group');
        card.remove();
        if (group && !group.querySelector('.event-card')) group.remove();
        after && after();
    }, 220);
}

function createTrashCard(event) {
    const card = cardShell(event);
    const cleanTitle = cleanTitleOf(event);
    const desc = descriptionOf(event);

    card.innerHTML = `
        ${timeColumn(event)}
        <div class="event-content" style="opacity: 0.6">
            <div class="event-header-row">
                <span class="event-title" title="${escapeHtml(cleanTitle)}">${escapeHtml(cleanTitle)}</span>
                <div class="card-actions" style="opacity: 1">
                    <button class="restore-btn" title="Restore event">${ICONS.restore}</button>
                </div>
            </div>
            ${desc ? `<div class="event-desc">${escapeHtml(desc)}</div>` : ''}
            ${metaRow(event)}
        </div>
    `;

    card.querySelector('.restore-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        restoreEvent(event);
        removeCardAnimated(card, -24, () => {
            if (trashedEvents.length === 0) showEmpty('trash', 'Trash is empty', 'Dismissed events land here');
            footerStatus.textContent = `${trashedEvents.length} items in trash`;
        });
    });

    return card;
}

// ========== GROUP BY DATE ==========
function dayWord(date) {
    const d = new Date(date); d.setHours(0, 0, 0, 0);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((d - today) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    if (diff === -1) return 'Yesterday';
    return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}

function groupByDate(events) {
    const groups = new Map();
    const todayKey = ymd(new Date());

    events.forEach(event => {
        const key = eventDay(event);
        if (!groups.has(key)) {
            const d = new Date(key + 'T00:00:00');
            const word = dayWord(d);
            const long = d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
            const label = ['Today', 'Tomorrow', 'Yesterday'].includes(word)
                ? `${word} · ${d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })}`
                : long;
            groups.set(key, { label, isToday: key === todayKey, items: [] });
        }
        groups.get(key).items.push(event);
    });

    return Array.from(groups.entries())
        .sort((a, b) => (currentTab === 'past' ? b[0].localeCompare(a[0]) : a[0].localeCompare(b[0])))
        .map(([, g]) => g);
}

// ========== CALENDAR ==========
let calSelected = new Date(); calSelected.setHours(0, 0, 0, 0);
let calWeekEvents = [];

function weekStart(d) {
    const s = new Date(d);
    s.setDate(s.getDate() - s.getDay()); // Sunday
    s.setHours(0, 0, 0, 0);
    return s;
}

$('calPrev').addEventListener('click', () => { calSelected.setDate(calSelected.getDate() - 7); loadCalendar(); });
$('calNext').addEventListener('click', () => { calSelected.setDate(calSelected.getDate() + 7); loadCalendar(); });
$('calToday').addEventListener('click', () => { calSelected = new Date(); calSelected.setHours(0, 0, 0, 0); loadCalendar(); });

async function loadCalendar() {
    const start = weekStart(calSelected);
    const end = new Date(start); end.setDate(end.getDate() + 6);
    $('calMonth').textContent = calSelected.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    refreshBtn.classList.add('spinning');

    try {
        const from = ymd(start), to = ymd(end);
        let events;
        const res = await fetch(`${API_BASE}/range?from=${from}&to=${to}`);
        if (res.ok) {
            events = (await res.json()).events || [];
        } else {
            // Older backend without /range: use upcoming + last 7 days and filter to this week
            const all = await fetch(`${API_BASE}/all`);
            if (!all.ok) throw new Error('Backend unreachable');
            const data = (await all.json()).events || {};
            events = deduplicateEventsList([...(data.upcoming || []), ...(data.past || [])])
                .filter(e => eventDay(e) >= from && eventDay(e) <= to);
        }
        const trashedIds = new Set(trashedEvents.map(e => e._id));
        calWeekEvents = events.filter(e => !trashedIds.has(e._id) && e.eventStatus !== 'cancelled');
        try {
            calWeekTodos = (await todoRequest(`/range?from=${from}&to=${to}`)).todos || [];
        } catch { calWeekTodos = []; /* older backend without to-dos */ }
        markUpdated();
    } catch (err) {
        console.error('Calendar fetch failed:', err);
        calWeekEvents = [];
        setOnline(false);
    } finally {
        refreshBtn.classList.remove('spinning');
    }
    renderCalendar();
}

function renderCalendar() {
    const start = weekStart(calSelected);
    const todayKey = ymd(new Date());
    const selKey = ymd(calSelected);
    const strip = $('weekStrip');
    strip.innerHTML = '';

    for (let i = 0; i < 7; i++) {
        const d = new Date(start); d.setDate(d.getDate() + i);
        const key = ymd(d);
        const dayEvents = calWeekEvents.filter(e => eventDay(e) === key);
        const hasTodos = todosOn(key).some(t => !t.done);
        const dots = dayEvents.slice(0, hasTodos ? 2 : 3)
            .map(e => `<span style="--c:${PRIORITY_COLOR[(e.priority || 'low').toLowerCase()]}"></span>`).join('')
            + (hasTodos ? '<span class="todo-dot"></span>' : '');

        const btn = document.createElement('button');
        btn.className = `wday${key === todayKey ? ' is-today' : ''}${key === selKey ? ' selected' : ''}`;
        btn.setAttribute('aria-label', d.toDateString());
        btn.innerHTML = `
            <span class="wd-name">${d.toLocaleDateString('en-IN', { weekday: 'short' })}</span>
            <span class="wd-num">${d.getDate()}</span>
            <span class="wd-dots">${dots}</span>`;
        btn.addEventListener('click', () => {
            calSelected = d;
            renderCalendar();
        });
        strip.appendChild(btn);
    }

    renderDay(calWeekEvents.filter(e => eventDay(e) === selKey));
}

function renderDay(events) {
    const timed = events.filter(isTimed).sort((a, b) => a.time.localeCompare(b.time));
    const allDay = events.filter(e => !isTimed(e));

    $('dayTitle').textContent = calSelected.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
    const booked = timed.reduce((sum, e) => sum + (e.duration || 60), 0);
    const openTodos = todosOn(ymd(calSelected)).filter(t => !t.done).length;
    const todoNote = openTodos ? `${openTodos} to-do${openTodos > 1 ? 's' : ''}` : '';
    $('daySum').textContent = events.length === 0
        ? (todoNote || 'Nothing scheduled')
        : `${booked ? `${+(booked / 60).toFixed(1)} h booked · ` : ''}${events.length} item${events.length > 1 ? 's' : ''}${todoNote ? ' · ' + todoNote : ''}`;
    renderDayTodos();

    // All-day strip
    const allDayRow = $('allDayRow');
    allDayRow.innerHTML = allDay.map(e =>
        `<span class="allday-chip" style="--c:${PRIORITY_COLOR[(e.priority || 'low').toLowerCase()]}" title="${escapeHtml(cleanTitleOf(e))}">${escapeHtml(cleanTitleOf(e))}</span>`
    ).join('');
    allDayRow.classList.toggle('hidden', allDay.length === 0);

    // Visible hour range: 8 AM–10 PM, stretched to fit events
    let firstHour = 8, lastHour = 22;
    timed.forEach(e => {
        const s = toMinutes(e.time) - (e.travelBefore || 0);
        firstHour = Math.max(0, Math.min(firstHour, Math.floor(s / 60)));
        lastHour = Math.max(lastHour, Math.min(24, Math.ceil((toMinutes(e.time) + (e.duration || 60) + (e.travelAfter || 0)) / 60)));
    });
    todosOn(ymd(calSelected)).filter(t => t.time).forEach(t => {
        const m = toMinutes(t.time);
        firstHour = Math.max(0, Math.min(firstHour, Math.floor(m / 60)));
        lastHour = Math.max(lastHour, Math.min(24, Math.ceil((m + 30) / 60)));
    });

    const HOUR = 44;
    const grid = $('dayGrid');
    grid.innerHTML = '';
    grid.style.height = `${(lastHour - firstHour) * HOUR + 1}px`;

    for (let h = firstHour; h <= lastHour; h++) {
        const line = document.createElement('div');
        line.className = 'hour-line';
        line.style.top = `${(h - firstHour) * HOUR}px`;
        if (h < 24) line.textContent = h === 12 ? '12 PM' : h === 0 ? '12 AM' : h < 12 ? `${h} AM` : `${h - 12} PM`;
        if (h === lastHour) line.style.height = '0';
        grid.appendChild(line);
    }

    // Lay overlapping events side by side
    const placed = layoutColumns(timed);
    const LEFT = 50;
    placed.forEach(({ e, col, cols }) => {
        const s = toMinutes(e.time);
        const dur = e.duration || 60;
        const block = document.createElement('div');
        const isBlock = (e.eventType || '').toUpperCase() === 'BLOCK';
        const done = e.eventStatus === 'completed';
        block.className = `cal-block${isBlock ? ' is-block' : ''}${done ? ' is-done' : ''}${e.emailUrl ? ' has-link' : ''}`;
        block.style.setProperty('--c', PRIORITY_COLOR[(e.priority || 'low').toLowerCase()]);
        block.style.top = `${((s - firstHour * 60) / 60) * HOUR + 1}px`;
        block.style.height = `${Math.max(20, (dur / 60) * HOUR - 2)}px`;
        block.style.left = `calc(${LEFT}px + (100% - ${LEFT}px) * ${col / cols})`;
        block.style.width = `calc((100% - ${LEFT}px) / ${cols} - 4px)`;
        block.title = `${cleanTitleOf(e)} · ${timeRange(e)}${e.emailUrl ? ' · click to open email' : ''}`;
        block.innerHTML = `
            <div class="cb-title">${escapeHtml(cleanTitleOf(e))}</div>
            ${dur >= 40 ? `<div class="cb-time">${escapeHtml(timeRange(e))}${isBlock ? ' · Block' : ''}</div>` : ''}`;
        if (e.emailUrl) block.addEventListener('click', () => shell.openExternal(e.emailUrl));
        grid.appendChild(block);

        // Travel strips before / after, in the same column
        const strip = (from, mins, label) => {
            const t = document.createElement('div');
            t.className = 'cal-travel';
            t.style.top = `${((Math.max(from, firstHour * 60) - firstHour * 60) / 60) * HOUR + 1}px`;
            t.style.height = `${Math.max(14, (mins / 60) * HOUR - 2)}px`;
            t.style.left = block.style.left;
            t.style.width = block.style.width;
            t.textContent = mins >= 20 ? `${formatDuration(mins)} travel ${label}` : '';
            t.title = `${formatDuration(mins)} travel ${label} ${cleanTitleOf(e)}`;
            grid.appendChild(t);
        };
        if (e.travelBefore) strip(s - e.travelBefore, e.travelBefore, 'to');
        if (e.travelAfter) strip(s + dur, e.travelAfter, 'after');
    });

    drawReminderMarkers(grid, firstHour, HOUR);

    // Now line + scroll position
    const wrap = $('dayGridWrap');
    const now = new Date();
    if (ymd(now) === ymd(calSelected)) {
        const mins = now.getHours() * 60 + now.getMinutes();
        if (mins >= firstHour * 60 && mins <= lastHour * 60) {
            const line = document.createElement('div');
            line.className = 'now-line';
            line.style.top = `${((mins - firstHour * 60) / 60) * HOUR}px`;
            grid.appendChild(line);
        }
        wrap.scrollTop = Math.max(0, ((mins - firstHour * 60) / 60) * HOUR - 80);
    } else if (timed.length) {
        wrap.scrollTop = Math.max(0, ((toMinutes(timed[0].time) - firstHour * 60) / 60) * HOUR - 20);
    } else {
        wrap.scrollTop = 0;
    }
}

/** Greedy column assignment within each cluster of overlapping events */
function layoutColumns(events) {
    const out = [];
    let cluster = [];
    let clusterEnd = -1;

    const flush = () => {
        const colEnds = [];
        const assigned = cluster.map(e => {
            const s = toMinutes(e.time);
            let col = colEnds.findIndex(end => end <= s);
            if (col === -1) { col = colEnds.length; colEnds.push(0); }
            colEnds[col] = s + (e.duration || 60);
            return { e, col };
        });
        assigned.forEach(a => out.push({ ...a, cols: colEnds.length }));
        cluster = [];
    };

    events.forEach(e => {
        const s = toMinutes(e.time);
        if (cluster.length && s >= clusterEnd) flush();
        cluster.push(e);
        clusterEnd = Math.max(clusterEnd, s + (e.duration || 60));
    });
    if (cluster.length) flush();
    return out;
}

// ========== HELPERS ==========
function titleCase(s) {
    return String(s).charAt(0).toUpperCase() + String(s).slice(1).toLowerCase();
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text == null ? '' : String(text);
    return div.innerHTML;
}

function showLoading() {
    loading.classList.remove('hidden');
    emptyState.classList.add('hidden');
    eventsList.classList.add('hidden');
}

/** kind: 'calm' | 'warn' | 'trash' */
function showEmpty(kind, title, sub) {
    loading.classList.add('hidden');
    eventsList.classList.add('hidden');
    emptyState.classList.remove('hidden');
    emptyState.innerHTML = `
        <div class="empty-icon ${kind === 'warn' ? 'warn' : ''}">${ICONS[kind] || ICONS.calm}</div>
        <p>${escapeHtml(title)}</p>
        <span class="empty-sub">${escapeHtml(sub)}</span>
    `;
}

// ========== CHAT ==========
function openChat() {
    chatSheet.classList.add('open');
    chatSheet.setAttribute('aria-hidden', 'false');
}

function closeChat() {
    stopSpeaking();
    chatSheet.classList.remove('open');
    chatSheet.setAttribute('aria-hidden', 'true');
    chatInput.blur();
}

chatClose.addEventListener('click', closeChat);
chatInput.addEventListener('focus', openChat);

document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        chatInput.focus();
    } else if (e.key === 'Escape') {
        if (voice.active) exitVoiceMode();          // ring → chat transcript
        else if (chatSheet.classList.contains('open')) closeChat();
    }
});

document.querySelectorAll('.suggestion').forEach(btn => {
    btn.addEventListener('click', () => {
        chatInput.value = btn.textContent.trim();
        sendChat();
    });
});

composer.addEventListener('submit', (e) => {
    e.preventDefault();
    sendChat();
});

function appendUser(text) {
    const intro = $('chatIntro');
    if (intro) intro.remove();
    const el = document.createElement('div');
    el.className = 'msg user';
    el.textContent = text;
    chatLog.appendChild(el);
    chatLog.scrollTop = chatLog.scrollHeight;
}

function appendIris(bodyHtml) {
    const el = document.createElement('div');
    el.className = 'msg iris';
    el.innerHTML = `<div class="iris-mark" aria-hidden="true"><span></span></div><div class="msg-body">${bodyHtml}</div>`;
    chatLog.appendChild(el);
    chatLog.scrollTop = chatLog.scrollHeight;
    return el;
}

function receipt(result) {
    const { action, event, events, conflicts } = result;
    if (TODO_ACTIONS.includes(action)) return todoReceipt(result);
    if (action === 'list' && (!events || !events.length) && result.todos && result.todos.length) return todoReceipt(result);

    if (action === 'list') {
        if (!events || events.length === 0) return '';
        const rows = events.slice(0, 8).map(e =>
            `<div><b>${escapeHtml(isTimed(e) ? timeRange(e).split(' – ')[0] : 'All day')}</b><span>${escapeHtml(cleanTitleOf(e))}</span></div>`
        ).join('');
        return `<div class="receipt"><div class="receipt-head"><span>On your calendar</span><span>${events.length}</span></div><div class="receipt-list">${rows}</div></div>`
            + (result.todos && result.todos.length ? todoReceipt(result) : '');
    }
    // several entries removed / completed at once: one compact list
    if (['cancel', 'complete', 'reschedule'].includes(action) && events && events.length > 1) {
        const head = action === 'cancel' ? `Removed ${events.length}` : action === 'reschedule' ? `Moved ${events.length}` : `Marked ${events.length} done`;
        const rows = events.slice(0, 8).map(e =>
            `<div><b>${escapeHtml(isTimed(e) ? timeRange(e).split(' – ')[0] : 'All day')}</b><span>${escapeHtml(cleanTitleOf(e))}</span></div>`
        ).join('');
        return `<div class="receipt"><div class="receipt-head"><span>${ICONS.tick}${head}</span><span>${action === 'cancel' ? 'in Trash' : ''}</span></div><div class="receipt-list">${rows}</div></div>`;
    }
    if (!event || !['create', 'cancel', 'complete', 'reschedule'].includes(action)) return '';

    const head = { create: 'Added to calendar', cancel: 'Removed · in Trash', complete: 'Marked done', reschedule: 'Moved' }[action];
    const d = new Date(eventDay(event) + 'T00:00:00');
    const when = `${d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} · ${timeRange(event)}`;
    const warn = conflicts && conflicts.length
        ? `<div class="receipt-warn">Overlaps ${conflicts.map(c => escapeHtml(cleanTitleOf(c))).join(', ')}</div>`
        : '';
    const actions = action === 'create'
        ? `<div class="receipt-actions"><button class="mini-btn" data-undo="${escapeHtml(event._id)}">Undo</button><button class="mini-btn" data-show="${escapeHtml(eventDay(event))}">Show in calendar</button></div>`
        : `<div class="receipt-actions"><button class="mini-btn" data-show="${escapeHtml(eventDay(event))}">Show in calendar</button></div>`;

    return `
        <div class="receipt">
            <div class="receipt-head"><span>${ICONS.tick}${head}</span><span>${escapeHtml(titleCase(event.eventType || 'Other'))}</span></div>
            <div class="receipt-grid">
                <span class="k">Title</span><span class="v strong">${escapeHtml(cleanTitleOf(event))}</span>
                <span class="k">When</span><span class="v">${escapeHtml(when)}</span>
                ${event.duration ? `<span class="k">Length</span><span class="v">${escapeHtml(formatDuration(event.duration))}</span>` : ''}
                ${event.travelBefore || event.travelAfter ? `<span class="k">Travel</span><span class="v">${escapeHtml([event.travelBefore ? formatDuration(event.travelBefore) + ' before' : '', event.travelAfter ? formatDuration(event.travelAfter) + ' after' : ''].filter(Boolean).join(', '))}</span>` : ''}
            </div>
            ${warn}
            ${actions}
        </div>`;
}

async function sendChat(fromVoice = false) {
    const message = chatInput.value.trim();
    if (!message || chatBusy) return;

    openChat();
    chatBusy = true;
    composer.classList.add('busy');
    sendBtn.disabled = true;
    chatInput.value = '';

    appendUser(message);
    const pending = appendIris('<div class="typing"><span></span><span></span><span></span></div>');
    const body = pending.querySelector('.msg-body');

    try {
        const res = await fetch(`${API_BASE}/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                message,
                now: new Date().toISOString(),
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                history: chatHistory
            })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Request failed');

        body.innerHTML = `<div class="msg-text">${escapeHtml(data.reply)}</div>${receipt(data)}`;
        voiceReply(data.reply, fromVoice, pending);
        chatHistory.push({ role: 'user', text: message }, { role: 'iris', text: data.memo ? `${data.reply} [${data.memo}]` : data.reply });
        chatHistory = chatHistory.slice(-8);

        const undoBtn = body.querySelector('[data-undo]');
        if (undoBtn) {
            undoBtn.addEventListener('click', async () => {
                undoBtn.disabled = true;
                undoBtn.textContent = 'Undoing…';
                try {
                    const r = await fetch(`${API_BASE}/remove/${undoBtn.dataset.undo}`, { method: 'PUT' });
                    undoBtn.textContent = r.ok ? 'Undone' : 'Undo failed';
                    if (r.ok) {
                        body.querySelector('.receipt').classList.add('faded');
                        chatHistory.push({ role: 'iris', text: '(the user undid that)' });
                        refreshCurrent();
                    }
                } catch {
                    undoBtn.textContent = 'Undo failed';
                }
            });
        }

        const undoTodo = body.querySelector('[data-undo-todo]');
        if (undoTodo) {
            undoTodo.addEventListener('click', async () => {
                undoTodo.disabled = true;
                undoTodo.textContent = 'Undoing…';
                try {
                    await todoRequest(`/${undoTodo.dataset.undoTodo}/remove`, 'PUT');
                    undoTodo.textContent = 'Undone';
                    body.querySelector('.receipt').classList.add('faded');
                    chatHistory.push({ role: 'iris', text: `(the user undid that: removed to-do ${undoTodo.dataset.undoTodo})` });
                    refreshTodayTodos();
                    refreshCurrent();
                } catch {
                    undoTodo.textContent = 'Undo failed';
                }
            });
        }

        const showBtn = body.querySelector('[data-show]');
        if (showBtn) {
            showBtn.addEventListener('click', () => {
                calSelected = new Date(showBtn.dataset.show + 'T00:00:00');
                closeChat();
                setView('calendar');
            });
        }

        if (data.action === 'cancel') {
            // deleted by voice/chat: keep them in Trash so they can be restored this session
            (data.events || [data.event]).filter(Boolean).forEach(e => {
                if (!trashedEvents.some(t => t._id === e._id)) trashedEvents.push(e);
            });
            updateTrashCount();
        }
        if (['create', 'cancel', 'complete', 'reschedule', ...TODO_ACTIONS].includes(data.action) || (data.todos && data.todos.length)) {
            refreshCurrent();
        }
        if (TODO_ACTIONS.includes(data.action) || (data.todos && data.todos.length)) refreshTodayTodos();
        if (data.action === 'sync') reportSyncResults(fromVoice);
    } catch (err) {
        console.error('Chat failed:', err);
        pending.classList.add('error');
        body.innerHTML = `<div class="msg-text">${escapeHtml(err.message || "Couldn't reach Iris.")} Is the backend running?</div>`;
        if (voice.active) voiceError(`${err.message || "Couldn't reach Iris."} Is the backend running?`);
    } finally {
        chatBusy = false;
        composer.classList.remove('busy');
        sendBtn.disabled = false;
        chatLog.scrollTop = chatLog.scrollHeight;
        if (!voice.active) chatInput.focus();
    }
}

// ========== SYNC REPORT ==========
// Gmail sync is asynchronous (Apps Script posts new mail to the backend a few seconds later),
// so after asking for it, look for entries created since then and tell the user what arrived.
async function reportSyncResults(fromVoice) {
    const startedAt = Date.now() - 5000; // small allowance for clock differences
    fetchMailsBtn.classList.add('loading');
    let found = [];
    for (const wait of [8000, 12000]) {
        await new Promise(r => setTimeout(r, wait));
        try {
            const res = await fetch(`${API_BASE}/upcoming`);
            const data = await res.json();
            found = (data.events || []).filter(e => e.createdAt && new Date(e.createdAt).getTime() >= startedAt && e.source !== 'chat');
            if (found.length) break;
        } catch { /* offline: report nothing new */ }
    }
    fetchMailsBtn.classList.remove('loading');
    refreshCurrent();

    const names = found.slice(0, 3).map(cleanTitleOf);
    const text = found.length === 0
        ? 'All caught up. Nothing new came in from your inbox.'
        : `Found ${found.length} new ${found.length === 1 ? 'thing' : 'things'}: ${names.join(', ')}${found.length > 3 ? ' and a few more' : ''}.`;
    const msg = appendIris(`<div class="msg-text">${escapeHtml(text)}</div>`);
    chatHistory.push({ role: 'iris', text });
    if (voice.active) voiceCaption.textContent = text;
    // don't talk over you if you've already started saying something else
    if ((fromVoice || speakAlways) && !['listening', 'transcribing', 'thinking'].includes(voice.phase)) speakReply(text, msg);
}

// ========== VOICE MODE ==========
// Mic → full-window Iris ring that follows your voice → pause (or tap the ring) to send →
// Iris answers out loud and the ring follows its voice → Back/Esc shows the chat transcript.
// Speech-to-text and text-to-speech both go through the backend (ElevenLabs).

const micBtn = $('micBtn');
const voiceMode = $('voiceMode');
const voiceStage = $('voiceStage');
const voiceCanvas = $('voiceCanvas');
const RING_SIZE = 300;
const ringCtx = IrisRing.setup(voiceCanvas, RING_SIZE);
const voiceLabel = $('voiceLabel');
const voiceCaption = $('voiceCaption');
const voiceHint = $('voiceHint');
const speakToggle = $('speakToggle');

// Hands-free conversation: the mic stays open while voice mode is on, but nothing is recorded
// or sent while you're silent. Speech opens a segment, a pause closes it and sends it, Iris
// answers (mic ignored meanwhile, so it never hears itself), then it waits for you again.
const MAX_SEGMENT_MS = 15000;  // longest single thing you can say
const SILENCE_MS = 900;        // pause this long after speaking → send
const MIN_SPEECH_RATIO = 0.25; // at least a quarter of a recording must be real speech, or it's dropped
const CALIBRATE_MS = 400;      // learn the room's background level when the mic opens
const ECHO_GUARD_MS = 350;     // ignore the mic briefly after Iris stops talking
const MIN_SPEECH_MS = 350;     // shorter bursts (coughs, clicks) are dropped, never sent
const IDLE_TIMEOUT_MS = 60000; // a minute of silence → close the mic

const voice = {
    active: false,
    phase: 'idle',            // idle | waiting | listening | transcribing | thinking | speaking
    level: 0,                 // smoothed 0..1 driving the ring
    angle: 0,
    frame: null,
    ctx: null,
    micAnalyser: null,
    speakAnalyser: null,
    stream: null,
    recorder: null,
    chunks: [],
    discard: false,
    heardMs: 0,
    quietSince: 0,
    ignoreUntil: 0,           // calibration / echo guard
    waitingSince: 0,
    noise: 0.02,              // learned background level (raw RMS scale)
    maxTimer: null,
    fakeSpeech: 0             // >0 while the Mac's own voice is talking (no audio tap available)
};

let speakAlways = localStorage.getItem('irisSpeakAlways') === '1';
let currentAudio = null;
let speakingMsg = null;

// ---------- entering / leaving ----------
micBtn.addEventListener('click', () => enterVoiceMode());
$('voiceBack').addEventListener('click', () => exitVoiceMode());
voiceStage.addEventListener('click', () => {
    if (voice.phase === 'listening') endSegment();
    else if (voice.phase === 'idle') openMic();
    else if (voice.phase === 'speaking') { stopSpeaking(); resumeWaiting(); }
});

async function enterVoiceMode() {
    if (chatBusy) return;
    voice.active = true;
    voiceMode.classList.add('open');
    voiceMode.setAttribute('aria-hidden', 'false');
    voiceCaption.textContent = '';
    startRingLoop();
    await openMic();
}

/** Back / Esc: leave the ring and show the conversation. Anything already said still gets sent. */
function exitVoiceMode() {
    if (!voice.active) return;
    if (voice.phase === 'listening') endSegment();
    voice.active = false;
    closeMic();
    voiceMode.classList.remove('open');
    voiceMode.setAttribute('aria-hidden', 'true');
    stopRingLoop();
    openChat();
}

function setPhase(phase, caption) {
    voice.phase = phase;
    voiceMode.dataset.phase = phase;
    const copy = {
        idle: ['Tap the ring to talk', 'Press Esc to see the chat'],
        waiting: ['I’m listening', 'Talk whenever you’re ready · Esc to see the chat'],
        listening: ['Hearing you…', 'Pause when you’re done'],
        transcribing: ['', ''],
        thinking: ['', ''],
        speaking: ['Iris', 'Tap the ring to interrupt']
    }[phase];
    voiceLabel.textContent = copy[0];
    voiceHint.textContent = copy[1];
    if (caption !== undefined) voiceCaption.textContent = caption;
    micBtn.classList.toggle('recording', phase === 'waiting' || phase === 'listening');
}

function voiceError(text) {
    if (voice.active) {
        closeMic();
        setPhase('idle', text);
        voiceLabel.textContent = 'Something went wrong';
    } else {
        openChat();
        const intro = $('chatIntro');
        if (intro) intro.remove();
        appendIris(`<div class="msg-text">${escapeHtml(text)}</div>`).classList.add('error');
    }
}

// ---------- ring animation (one loop drives listening and speaking) ----------
function audioCtx() {
    if (!voice.ctx || voice.ctx.state === 'closed') voice.ctx = new AudioContext();
    if (voice.ctx.state === 'suspended') voice.ctx.resume();
    return voice.ctx;
}

function readLevel(analyser) {
    if (!analyser) return 0;
    const buf = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
    }
    return Math.sqrt(sum / buf.length); // raw RMS, ~0.005 (quiet room) .. ~0.3 (loud voice)
}

function startRingLoop() {
    let last = performance.now();
    const tick = (now) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        let target = 0;
        if (voice.phase === 'waiting' || voice.phase === 'listening') {
            const raw = readLevel(voice.micAnalyser);
            handleMic(raw, dt, now);
            // only what's above the room's background moves the ring
            target = Math.min(1, Math.max(0, raw - voice.noise * 1.6) * 6);
        } else if (voice.phase === 'speaking') {
            target = voice.speakAnalyser ? Math.min(1, readLevel(voice.speakAnalyser) * 4) : voice.fakeSpeech;
            voice.fakeSpeech *= 0.92; // word pulses from the Mac voice decay smoothly
        } else if (voice.phase === 'transcribing' || voice.phase === 'thinking') {
            target = 0.12 + 0.06 * Math.sin(now / 420); // calm breathing while Iris works
        }
        // gentle attack, slower release: swells with words, eases off between them
        const k = target > voice.level ? 5 : 2.2;
        voice.level += (target - voice.level) * Math.min(1, dt * k);

        // ribbons flow on their own clock; loudness makes them swell, ripple and speed up
        voice.angle += dt * (0.35 + voice.level * 0.55);
        IrisRing.draw(ringCtx, RING_SIZE, voice.angle, voice.level);

        voice.frame = requestAnimationFrame(tick);
    };
    cancelAnimationFrame(voice.frame);
    voice.frame = requestAnimationFrame(tick);
}

function stopRingLoop() {
    cancelAnimationFrame(voice.frame);
    voice.frame = null;
}

// ---------- mic ----------
async function openMic() {
    stopSpeaking();
    const allowed = await ipcRenderer.invoke('request-mic').catch(() => false);
    if (!allowed) {
        voiceError('Microphone access is off. Turn it on for Iris in System Settings › Privacy & Security › Microphone.');
        return;
    }
    try {
        voice.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
        console.error('getUserMedia failed:', err);
        voiceError("Couldn't open the microphone.");
        return;
    }
    if (!voice.active) { closeMic(); return; }

    const ctx = audioCtx();
    voice.micAnalyser = ctx.createAnalyser();
    voice.micAnalyser.fftSize = 512;
    ctx.createMediaStreamSource(voice.stream).connect(voice.micAnalyser);
    voice.noise = 0.02;
    voice.calibrating = true;
    voice.ignoreUntil = performance.now() + CALIBRATE_MS;
    voice.waitingSince = performance.now();
    setPhase('waiting');
}

function closeMic() {
    clearTimeout(voice.maxTimer);
    if (voice.recorder && voice.recorder.state === 'recording') {
        voice.discard = true;
        voice.recorder.stop();
    }
    if (voice.stream) voice.stream.getTracks().forEach(t => t.stop());
    voice.stream = null;
    voice.micAnalyser = null;
    micBtn.classList.remove('recording');
}

/** Back to waiting for the next thing you say (mic still open) */
function resumeWaiting() {
    if (!voice.active) return;
    if (!voice.stream) { setPhase('idle'); return; }
    voice.ignoreUntil = performance.now() + ECHO_GUARD_MS;
    voice.waitingSince = performance.now();
    setPhase('waiting');
}

function handleMic(raw, dt, now) {
    if (now < voice.ignoreUntil) {
        // calibration: learn the room's quiet level (skip during the post-reply echo guard)
        if (voice.calibrating) voice.noise = Math.max(voice.noise * 0.8 + raw * 0.2, 0.004);
        return;
    }
    voice.calibrating = false;
    const speakAt = Math.max(0.03, voice.noise * 3.2);
    const quietAt = Math.max(0.018, voice.noise * 1.7);
    const loud = raw > speakAt;
    // slowly follow the background (fan, AC, traffic) while nobody is talking
    if (raw < quietAt) voice.noise += (raw - voice.noise) * Math.min(1, dt * 0.8);

    if (voice.phase === 'waiting') {
        if (loud) startSegment(dt);
        else if (now - voice.waitingSince > IDLE_TIMEOUT_MS) {
            closeMic();
            setPhase('idle'); // long silence: stop listening, keep the last reply on screen
        }
        return;
    }

    // listening (recording a segment). Anything below talking volume counts as a pause, so a
    // steady hum (fan, AC) can't hold the recording open.
    voice.segMs += dt * 1000;
    if (loud) {
        voice.heardMs += dt * 1000;
        voice.quietSince = 0;
    } else {
        if (!voice.quietSince) voice.quietSince = now;
        else if (now - voice.quietSince > SILENCE_MS) endSegment();
    }
}

function startSegment(dt) {
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    voice.chunks = [];
    voice.discard = false;
    voice.heardMs = dt * 1000;
    voice.segMs = dt * 1000;
    voice.quietSince = 0;
    voice.recorder = new MediaRecorder(voice.stream, { mimeType });
    voice.recorder.ondataavailable = (e) => { if (e.data.size) voice.chunks.push(e.data); };
    voice.recorder.onstop = () => {
        if (voice.discard) return;
        uploadRecording(new Blob(voice.chunks, { type: 'audio/webm' }));
    };
    voice.recorder.start();
    voice.maxTimer = setTimeout(() => endSegment(), MAX_SEGMENT_MS);
    setPhase('listening', '');
}

/** Close the current segment: send it if it was real speech, otherwise drop it silently */
function endSegment() {
    clearTimeout(voice.maxTimer);
    if (!voice.recorder || voice.recorder.state !== 'recording') return;
    // Only real speech is sent (and billed): long enough AND mostly talking, not noise
    const real = voice.heardMs >= MIN_SPEECH_MS && voice.heardMs / Math.max(1, voice.segMs) >= MIN_SPEECH_RATIO;
    voice.discard = !real;
    voice.recorder.stop();
    if (real) setPhase('transcribing');
    else resumeWaiting();
}

async function uploadRecording(blob) {
    try {
        const res = await fetch(`${API_BASE}/transcribe`, {
            method: 'POST',
            headers: { 'Content-Type': 'audio/webm' },
            body: blob
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || `Transcription failed (${res.status})`);

        const text = (data.text || '').trim();
        if (!text) { resumeWaiting(); return; }
        if (voice.active) setPhase('thinking', `“${text}”`);
        chatInput.value = text;
        sendChat(true);
    } catch (err) {
        console.error('Transcription failed:', err);
        voiceError(`${err.message}. Is the backend deployed with ELEVENLABS_API_KEY set?`);
    }
}

/** Called by sendChat when the reply arrives */
function voiceReply(text, fromVoice, msgEl) {
    if (voice.active) voiceCaption.textContent = text;
    if (fromVoice || speakAlways) speakReply(text, msgEl);
    else resumeWaiting();
}

// ---------- speaking ----------
function syncSpeakToggle() {
    speakToggle.setAttribute('aria-pressed', String(speakAlways));
    speakToggle.title = speakAlways ? 'Reading all replies aloud (click to turn off)' : 'Read replies aloud (voice commands are always read)';
}
syncSpeakToggle();

speakToggle.addEventListener('click', () => {
    speakAlways = !speakAlways;
    localStorage.setItem('irisSpeakAlways', speakAlways ? '1' : '0');
    syncSpeakToggle();
    if (!speakAlways) stopSpeaking();
});

/** Free fallback: the Mac's built-in voice. No audio tap, so word boundaries pulse the ring. */
function speakWithMac(text, msgEl) {
    if (!('speechSynthesis' in window)) { resumeWaiting(); return; }
    const u = new SpeechSynthesisUtterance(text);
    // Prefer the high-quality voices macOS can download for free (System Settings › Accessibility ›
    // Spoken Content › System voice › Manage Voices), then decent built-ins
    const voices = speechSynthesis.getVoices().filter(v => v.lang.startsWith('en'));
    const pick = (re) => voices.find(v => re.test(v.name));
    u.voice = pick(/\(Premium\)/) || pick(/\(Enhanced\)/)
        || pick(/^(Ava|Zoe|Samantha|Allison|Serena|Karen)\b/)
        || voices.find(v => v.lang === 'en-US') || null;
    u.rate = 1.0;
    u.onstart = () => {
        speakingMsg = msgEl;
        msgEl && msgEl.classList.add('speaking');
        voice.speakAnalyser = null;
        if (voice.active) setPhase('speaking');
    };
    u.onboundary = () => { voice.fakeSpeech = 0.45 + Math.random() * 0.35; };
    u.onend = u.onerror = () => {
        if (speakingMsg) { speakingMsg.classList.remove('speaking'); speakingMsg = null; }
        if (voice.active && voice.phase === 'speaking') resumeWaiting();
    };
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
}

function stopSpeaking() {
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    if (currentAudio) {
        currentAudio.pause();
        URL.revokeObjectURL(currentAudio.src);
        currentAudio = null;
    }
    voice.speakAnalyser = null;
    if (speakingMsg) { speakingMsg.classList.remove('speaking'); speakingMsg = null; }
}

async function speakReply(text, msgEl) {
    if (!text) return;
    stopSpeaking();
    try {
        const res = await fetch(`${API_BASE}/speak`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text.slice(0, 400) })
        });
        if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            // Any backend speech failure (no credits, quota, outage): the Mac's own voice, free
            console.warn('Speak fell back to Mac voice:', data.message || res.status);
            return speakWithMac(text, msgEl);
        }
        const url = URL.createObjectURL(await res.blob());
        const audio = new Audio(url);
        currentAudio = audio;
        speakingMsg = msgEl;
        msgEl && msgEl.classList.add('speaking');

        // Route playback through an analyser so the ring follows Iris's voice
        const ctx = audioCtx();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        const src = ctx.createMediaElementSource(audio);
        src.connect(analyser);
        analyser.connect(ctx.destination);
        voice.speakAnalyser = analyser;
        if (voice.active) setPhase('speaking');

        audio.onended = () => {
            if (currentAudio !== audio) return;
            stopSpeaking();
            resumeWaiting(); // conversation continues: wait for your next sentence
        };
        await audio.play();
    } catch (err) {
        // Speech is a nice-to-have: keep the text reply
        console.error('Speak failed, using Mac voice:', err);
        stopSpeaking();
        speakWithMac(text, msgEl);
    }
}

// ========== LOGO RING ==========
(function brandRing() {
    const SIZE = 32;
    const ctx = IrisRing.setup($('brandRing'), SIZE);
    let t = 0.8, last = performance.now();
    const tick = (now) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        t += dt * 0.4;
        IrisRing.draw(ctx, SIZE, t, 0.06);
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
})();

// ========== CHAT BAR RING ==========
// A tiny live Iris ring: drifts calmly, livens up while you type and while Iris is working.
(function composerRing() {
    const SIZE = 26;
    const ctx = IrisRing.setup($('composerRing'), SIZE);
    let t = 0, level = 0.04, last = performance.now();
    const tick = (now) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        const busy = composer.classList.contains('busy');
        const focused = document.activeElement === chatInput;
        const target = busy ? 0.35 + 0.15 * Math.sin(now / 300) : focused ? 0.18 : 0.04;
        level += (target - level) * Math.min(1, dt * 3);
        t += dt * (0.45 + level * 1.2);
        IrisRing.draw(ctx, SIZE, t, level);
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
})();

// ========== NOTIFICATIONS ==========
// Reset notification cache on every app restart
localStorage.removeItem('notifiedMap');
let notifiedMap = {};

function saveNotified() {
    localStorage.setItem('notifiedMap', JSON.stringify(notifiedMap));
}

async function checkNotifications(events) {
    const now = new Date();

    events.forEach(event => {
        if (event.eventStatus === 'completed' || event.eventStatus === 'cancelled') return;

        // Ensure event has a specific time
        if (!event.time || event.time === "00:00") return;

        const eventDateStr = new Date(event.date).toISOString().split('T')[0];
        const eventDateTime = new Date(`${eventDateStr}T${event.time}:00`);

        const diffMs = eventDateTime.getTime() - now.getTime();
        const diffMins = Math.floor(diffMs / 60000);

        const eventId1hr = `${event._id}-1hr`;
        const eventId5min = `${event._id}-5min`;

        // 1 Hour Warning (triggers between 55 and 60 mins before)
        if (diffMins <= 60 && diffMins > 55 && !notifiedMap[eventId1hr]) {
            ipcRenderer.send('show-notification', { title: 'Upcoming Event', body: `${event.title} starts in 1 hour!` });
            notifiedMap[eventId1hr] = true;
            saveNotified();
        }

        // 5 Minute Warning (triggers between 0 and 5 mins before)
        if (diffMins <= 5 && diffMins > 0 && !notifiedMap[eventId5min]) {
            ipcRenderer.send('show-notification', { title: 'Event Starting Soon', body: `${event.title} starts in 5 minutes!` });
            notifiedMap[eventId5min] = true;
            saveNotified();
        }
    });

    // 6 AM Daily Briefing
    const dateKey = now.toLocaleDateString();

    if (now.getHours() === 6 && !notifiedMap['daily-' + dateKey]) {
        const todaysEvents = events.filter(e => {
            const eDate = new Date(e.date).toISOString().split('T')[0];
            const tDate = now.toISOString().split('T')[0];
            return eDate === tDate;
        });

        if (todaysEvents.length > 0) {
            let body = `You have ${todaysEvents.length} task${todaysEvents.length > 1 ? 's' : ''} scheduled for today.`;
            const highPriority = todaysEvents.filter(e => e.priority === 'ultra-high' || e.priority === 'high');

            if (highPriority.length > 0) {
                body += ` Don't forget: ${highPriority[0].title}.`;
            } else {
                body += ` Have a great day!`;
            }

            ipcRenderer.send('show-notification', { title: 'Good Morning from Iris', body });
        } else {
            ipcRenderer.send('show-notification', { title: 'Good Morning from Iris', body: "Your schedule is clear for today. Enjoy!" });
        }

        notifiedMap['daily-' + dateKey] = true;
        saveNotified();

        // Fire second notification: AI briefing
        try {
            const res = await fetch(`${API_BASE}/summary`);
            if (res.ok) {
                const data = await res.json();
                if (data.summary) {
                    setTimeout(() => {
                        ipcRenderer.send('show-notification', { title: 'Iris AI Briefing', body: data.summary });
                    }, 3000); // 3s delay so notifications don't stack
                    aiSummaryText.textContent = data.summary;
                    aiSummary.classList.remove('hidden');
                }
            }
        } catch (err) { /* silently fail */ }
    }
}

// Background polling loop (every 1 minute)
setInterval(async () => {
    try {
        const res = await fetch(`${API_BASE}/upcoming`);
        if (res.ok) {
            const data = await res.json();
            if (data.events) {
                // Pass directly to notification engine without polluting UI if not active tab
                checkNotifications(data.events);

                // If the user happens to have upcoming tab open, refresh it secretly
                // (only when no search is active, so polling doesn't wipe search results)
                if (currentView === 'list' && currentTab === 'upcoming' && searchClear.classList.contains('hidden')) {
                    const trashedIds = new Set(trashedEvents.map(e => e._id));
                    const filteredEvents = deduplicateEventsList(data.events.filter(e => !trashedIds.has(e._id)));
                    renderEvents(filteredEvents, false); // silent refresh: no entrance animation
                    updateHero(filteredEvents);
                }
            }
        }
    } catch (err) {
        // Silently fail in background if backend is offline
    }

    // Reminders + the To-do badge
    refreshTodayTodos();

    // Also refresh the AI daily summary in the menubar
    fetchDailySummary();
}, 60000);

// Ping backend /health endpoint every 10 minutes to keep Render instance awake
setInterval(async () => {
    try {
        const healthUrl = API_BASE.replace('/event', '/health');
        await fetch(healthUrl);
    } catch (err) { /* silent */ }
}, 600000);

// Listen for system wake from main process
ipcRenderer.on('system-wake', async () => {
    refreshTodayTodos();
    try {
        const res = await fetch(`${API_BASE}/upcoming`);
        if (res.ok) {
            const data = await res.json();
            if (data.events) checkNotifications(data.events);
        }
    } catch (err) { /* silently fail */ }
});

// ========== AI DAILY SUMMARY ==========
async function fetchDailySummary() {
    try {
        const res = await fetch(`${API_BASE}/summary`);
        if (res.ok) {
            const data = await res.json();
            if (data.summary) {
                aiSummaryText.textContent = data.summary;
                aiSummary.classList.remove('hidden');
            }
        }
    } catch (err) { /* silently fail */ }
}

// ========== DEDUPLICATION UTILITIES ==========
const STOP_WORDS_SET = new Set([
    'a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'at', 'by',
    'with', 'from', 'your', 'our', 'all', 'is', 'be', 'this', 'that', 'via',
    'course', 'session', 'round', 'event', 'new', 'online'
]);

function extractEmailAddress(raw) {
    if (!raw) return '';
    const match = raw.match(/<([^>]+)>/);
    if (match && match[1]) return match[1].trim().toLowerCase();
    return raw.trim().toLowerCase();
}

function extractEmailDomain(email) {
    const clean = extractEmailAddress(email);
    const atIndex = clean.lastIndexOf('@');
    return atIndex !== -1 ? clean.substring(atIndex + 1) : clean;
}

function extractTitleCore(title) {
    if (!title) return '';
    const colonIndex = title.indexOf(':');
    return (colonIndex !== -1 ? title.substring(colonIndex + 1) : title).trim();
}

function tokenize(text) {
    if (!text) return [];
    return Array.from(new Set(
        text
            .toLowerCase()
            .replace(/[^\w\s]/g, ' ')
            .split(/\s+/)
            .filter(t => t.length > 0 && !STOP_WORDS_SET.has(t))
    ));
}

function areEventTypesCompatible(typeA, typeB) {
    const a = (typeA || '').toUpperCase();
    const b = (typeB || '').toUpperCase();
    if (a === b) return true;
    const academicGroup = new Set(['ASSIGNMENT', 'SUBMISSION', 'EXAM']);
    if (academicGroup.has(a) && academicGroup.has(b)) return true;
    const eventGroup = new Set(['HACKATHON', 'EVENT', 'WORKSHOP', 'WEBINAR', 'MEETING']);
    if (eventGroup.has(a) && eventGroup.has(b)) return true;
    return false;
}

function getBigrams(str) {
    const s = str.toLowerCase().trim();
    const bigrams = new Set();
    for (let i = 0; i < s.length - 1; i++) {
        bigrams.add(s.substring(i, i + 2));
    }
    return bigrams;
}

function bigramSimilarity(a, b) {
    if (!a || !b) return 0;
    const aNorm = a.toLowerCase().trim();
    const bNorm = b.toLowerCase().trim();
    if (aNorm === bNorm) return 1;
    const bigramsA = getBigrams(aNorm);
    const bigramsB = getBigrams(bNorm);
    if (bigramsA.size === 0 || bigramsB.size === 0) return 0;
    let intersectionCount = 0;
    for (const bg of bigramsA) {
        if (bigramsB.has(bg)) intersectionCount++;
    }
    return (2 * intersectionCount) / (bigramsA.size + bigramsB.size);
}

function areEventsDuplicate(a, b) {
    // Blocks created from chat are deliberate and never merge
    if (a.source === 'chat' || b.source === 'chat') return false;
    if (!areEventTypesCompatible(a.eventType, b.eventType)) return false;

    const dateA = new Date(a.date);
    const dateB = new Date(b.date);
    const daysDiff = Math.abs((dateA.getTime() - dateB.getTime()) / (1000 * 60 * 60 * 24));
    if (daysDiff > 14) return false;

    const emailA = extractEmailAddress(a.senderEmail);
    const emailB = extractEmailAddress(b.senderEmail);
    const sameEmail = Boolean(emailA && emailB && emailA === emailB);
    const sameDomain = Boolean(emailA && emailB && extractEmailDomain(emailA) === extractEmailDomain(emailB));

    const coreA = extractTitleCore(a.title);
    const coreB = extractTitleCore(b.title);
    const tokensA = tokenize(coreA);
    const tokensB = tokenize(coreB);

    if (tokensA.length === 0 || tokensB.length === 0) return false;

    const setA = new Set(tokensA);
    const setB = new Set(tokensB);

    let intersectionCount = 0;
    for (const t of tokensA) {
        if (setB.has(t)) intersectionCount++;
    }

    const minLen = Math.min(tokensA.length, tokensB.length);
    const unionSize = new Set([...tokensA, ...tokensB]).size;
    const jaccard = unionSize > 0 ? intersectionCount / unionSize : 0;
    const isSubset = intersectionCount === minLen;

    const dice = bigramSimilarity(coreA, coreB);

    const descTokensA = new Set(tokenize(a.description || ''));
    const descTokensB = new Set(tokenize(b.description || ''));

    let crossMatchACoveredInB = true;
    for (const t of tokensA) {
        if (!setB.has(t) && !descTokensB.has(t)) {
            crossMatchACoveredInB = false;
            break;
        }
    }
    let crossMatchBCoveredInA = true;
    for (const t of tokensB) {
        if (!setA.has(t) && !descTokensA.has(t)) {
            crossMatchBCoveredInA = false;
            break;
        }
    }
    const fullCrossMatch = crossMatchACoveredInB && crossMatchBCoveredInA;

    if (dice >= 0.85 && (sameDomain || daysDiff <= 7)) return true;
    if (fullCrossMatch && intersectionCount >= 1 && (sameEmail || daysDiff === 0 || (sameDomain && daysDiff <= 3))) return true;
    if (isSubset && minLen >= 2 && (sameEmail || daysDiff === 0 || (sameDomain && daysDiff <= 3))) return true;
    if (isSubset && minLen === 1 && sameEmail && daysDiff === 0) return true;
    if (jaccard >= 0.5 && (sameEmail || daysDiff === 0 || (sameDomain && daysDiff <= 3))) return true;
    if (dice >= 0.65 && sameEmail && daysDiff <= 7) return true;

    return false;
}

function mergeEventDetails(target, incoming) {
    const targetCore = extractTitleCore(target.title);
    const incomingCore = extractTitleCore(incoming.title);
    if (incomingCore.length > targetCore.length) {
        target.title = incoming.title;
    }
    if (incoming.description && incoming.description.length > (target.description || '').length) {
        target.description = incoming.description;
    }
    if ((!target.time || target.time === '00:00') && incoming.time && incoming.time !== '00:00') {
        target.time = incoming.time;
    }
    if (!target.emailUrl && incoming.emailUrl) {
        target.emailUrl = incoming.emailUrl;
    }
}

function deduplicateEventsList(events) {
    if (!Array.isArray(events)) return [];
    const result = [];
    for (const event of events) {
        let duplicateFound = false;
        for (let i = 0; i < result.length; i++) {
            if (areEventsDuplicate(result[i], event)) {
                mergeEventDetails(result[i], event);
                if (new Date(event.date) > new Date(result[i].date)) {
                    result[i].date = event.date;
                    result[i].time = event.time;
                    result[i].eventStatus = 'rescheduled';
                }
                duplicateFound = true;
                break;
            }
        }
        if (!duplicateFound) {
            result.push(event);
        }
    }
    return result;
}


// ========== TO-DOS & REMINDERS ==========
// A reminder is a to-do with a time. Every to-do belongs to a day; open ones from earlier days
// carry over to today (the backend says so in displayDay / carriedDays) until they're ticked.
const TODO_API = () => `${API_BASE}/todo`;
const todoCount = $('todoCount');
let todayTodos = [];   // open items on today, for reminders + the tab badge
let calWeekTodos = [];

const TODO_ICONS = {
    bell: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
    edit: '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    tick: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    plus: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>'
};
const TODO_PRIO = (t) => (t.effectivePriority || t.priority || 'medium').toLowerCase();

async function todoRequest(path, method = 'GET', body) {
    const res = await fetch(`${TODO_API()}${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || `Request failed (${res.status})`);
    return data;
}

function setTodoBadge(list) {
    todayTodos = list || [];
    const n = todayTodos.length;
    todoCount.textContent = n;
    todoCount.classList.toggle('hidden', n === 0);
}

async function refreshTodayTodos() {
    try {
        const { todos } = await todoRequest('/today');
        setTodoBadge(todos);
        checkReminders();
    } catch { /* offline: keep what we had */ }
}

/** "6:30 PM" */
function todoTime(t) {
    const { time, ampm } = to12h(t.time);
    return `${time} ${ampm}`;
}

function reminderDue(t) {
    return t.time ? new Date(`${t.displayDay}T${t.time}:00`) : null;
}

function todoMeta(t) {
    const tags = [];
    if (t.time) {
        const past = !t.done && t.displayDay === ymd(new Date()) && reminderDue(t) < new Date();
        tags.push(`<span class="tag remind${past ? ' is-past' : ''}">${TODO_ICONS.bell}${escapeHtml(todoTime(t))}</span>`);
    }
    if (t.snoozedUntil && !t.done && new Date(t.snoozedUntil) > new Date()) {
        tags.push(`<span class="tag snoozed">Snoozed till ${escapeHtml(new Date(t.snoozedUntil).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }))}</span>`);
    }
    if (t.carriedDays) tags.push(`<span class="tag carried">Carried ${t.carriedDays}d</span>`);
    if (t.source === 'email') tags.push('<span class="tag">From email</span>');
    return tags.join('');
}

/** One row: tick · title (+notes) · bell/time, carried, priority · hover: email, edit, delete */
function createTodoRow(t, onChange) {
    const row = document.createElement('div');
    const p = TODO_PRIO(t);
    row.className = `todo-row${t.done ? ' is-done' : ''}`;
    row.dataset.id = t._id;
    row.innerHTML = `
        <button class="todo-check" style="--c:${t.done ? 'var(--lime)' : PRIORITY_COLOR[p]}" title="${t.done ? 'Mark as not done' : 'Mark as done'}" aria-label="Done">${TODO_ICONS.tick}</button>
        <div class="todo-main">
            <div class="todo-title-row">
                <span class="todo-title" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</span>
                <div class="side">
                    <span class="tag prio-tag prio-${p}">${PRIORITY_LABEL[p] || 'Medium'}</span>
                    <div class="card-actions">
                        ${t.emailUrl ? `<button class="open-url-btn" title="Open in Gmail">${ICONS.open}</button>` : ''}
                        <button class="edit-btn" title="Edit">${TODO_ICONS.edit}</button>
                        <button class="trash-btn" title="Delete">${ICONS.close}</button>
                    </div>
                </div>
            </div>
            ${t.notes ? `<div class="todo-notes" title="${escapeHtml(t.notes)}">${escapeHtml(t.notes)}</div>` : ''}
            <div class="todo-meta">${todoMeta(t)}</div>
        </div>`;

    row.querySelector('.todo-check').addEventListener('click', async (e) => {
        e.stopPropagation();
        const done = !t.done;
        row.classList.toggle('is-done', done); // feels instant; the reload settles the order
        try {
            await todoRequest(`/${t._id}`, 'PUT', { done });
            onChange();
        } catch (err) {
            console.error('Tick failed:', err);
            row.classList.toggle('is-done', !done);
        }
    });
    row.querySelector('.edit-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        row.replaceWith(createTodoEditor(t, onChange));
    });
    row.querySelector('.trash-btn').addEventListener('click', async (e) => {
        e.stopPropagation();
        row.style.transition = 'all 0.22s cubic-bezier(0.16, 1, 0.3, 1)';
        row.style.opacity = '0';
        row.style.transform = 'translateX(24px)';
        try { await todoRequest(`/${t._id}/remove`, 'PUT'); } catch (err) { console.error('Delete failed:', err); }
        setTimeout(onChange, 180);
    });
    const open = row.querySelector('.open-url-btn');
    if (open) open.addEventListener('click', (e) => { e.stopPropagation(); shell.openExternal(t.emailUrl); });
    row.addEventListener('dblclick', () => row.replaceWith(createTodoEditor(t, onChange)));
    return row;
}

/** Inline editor: title, day, reminder time (empty = plain to-do), priority */
function createTodoEditor(t, onChange) {
    const box = document.createElement('div');
    box.className = 'todo-edit';
    const p = (t.priority || 'medium').toLowerCase();
    box.innerHTML = `
        <input class="t-title" type="text" maxlength="200" value="${escapeHtml(t.title)}" placeholder="What needs doing?">
        <input class="t-notes" type="text" maxlength="1000" value="${escapeHtml(t.notes || '')}" placeholder="Notes (optional)">
        <div class="row">
            <input class="t-date" type="date" value="${escapeHtml(t.done ? t.plannedDay : (t.displayDay || t.plannedDay))}" title="Day">
            <input class="t-time" type="time" value="${escapeHtml(t.time || '')}" title="Reminder time (leave empty for a plain to-do)">
            <select class="t-prio" title="Priority">
                ${['ultra-high', 'high', 'medium', 'low'].map(v => `<option value="${v}"${v === p ? ' selected' : ''}>${PRIORITY_LABEL[v]}</option>`).join('')}
            </select>
        </div>
        <div class="actions">
            <button class="mini-btn cancel">Cancel</button>
            <button class="mini-btn primary save">Save</button>
        </div>`;
    const $q = (sel) => box.querySelector(sel);
    const save = async () => {
        const title = $q('.t-title').value.trim();
        if (!title) { $q('.t-title').focus(); return; }
        const body = { title, notes: $q('.t-notes').value.trim(), date: $q('.t-date').value, time: $q('.t-time').value || '' };
        // only send priority when it actually changed, so it doesn't freeze an automatic one
        if ($q('.t-prio').value !== p) body.priority = $q('.t-prio').value;
        $q('.save').disabled = true;
        try { await todoRequest(`/${t._id}`, 'PUT', body); } catch (err) { console.error('Save failed:', err); }
        onChange();
    };
    $q('.save').addEventListener('click', save);
    $q('.cancel').addEventListener('click', () => onChange());
    box.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); save(); }
        if (e.key === 'Escape') { e.stopPropagation(); onChange(); }
    });
    setTimeout(() => $q('.t-title').focus(), 0);
    return box;
}

/** "Add a to-do" line. The bell reveals a time field: with a time it becomes a reminder. */
function createTodoAdd(day, onChange, compact = false) {
    const form = document.createElement('form');
    form.className = `todo-add${compact ? ' compact' : ''}`;
    form.innerHTML = `
        ${TODO_ICONS.plus}
        <input type="text" maxlength="200" placeholder="${compact ? 'Add a to-do for this day' : 'Add a to-do · Enter to save'}" aria-label="New to-do">
        <input class="todo-time-in hidden" type="time" aria-label="Reminder time">
        <button type="button" class="todo-bell" title="Add a reminder time">${TODO_ICONS.bell}</button>`;
    const text = form.querySelector('input[type="text"]');
    const time = form.querySelector('.todo-time-in');
    const bell = form.querySelector('.todo-bell');
    bell.addEventListener('click', () => {
        const show = time.classList.contains('hidden');
        time.classList.toggle('hidden', !show);
        bell.classList.toggle('active', show);
        if (show) time.focus(); else time.value = '';
    });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = text.value.trim();
        if (!title) return;
        text.disabled = true;
        try {
            await todoRequest('', 'POST', { title, date: day, time: time.value || '' });
            text.value = ''; time.value = '';
            time.classList.add('hidden'); bell.classList.remove('active');
        } catch (err) { console.error('Add failed:', err); }
        text.disabled = false;
        onChange(() => text.focus());
    });
    return form;
}

// ---------- list view: the To-do tab ----------
async function renderTodoTab(animate = true) {
    const today = ymd(new Date());
    const end = new Date(); end.setDate(end.getDate() + 60);
    let todos;
    try {
        todos = (await todoRequest(`/range?from=${today}&to=${ymd(end)}`)).todos || [];
        markUpdated();
    } catch (err) {
        console.error('To-dos failed:', err);
        setOnline(false);
        showEmpty('warn', 'Connection failed', 'Is your backend running?');
        return;
    }
    if (currentView !== 'list' || currentTab !== 'todo') return; // user moved on meanwhile
    setTodoBadge(todos.filter(t => !t.done && t.displayDay === today));
    const reload = (after) => { renderTodoTab(false).then(() => after && after()); refreshTodayTodos(); };

    eventsList.classList.toggle('animate', animate);
    eventsList.innerHTML = '';
    eventsList.appendChild(createTodoAdd(today, (after) => reload(() => {
        const input = eventsList.querySelector('.todo-add input[type="text"]');
        if (input) input.focus();
        after && after();
    })));

    // today always shows (it's where carried-over things land); later days only when they have items
    const days = new Map([[today, []]]);
    todos.forEach(t => { if (!days.has(t.displayDay)) days.set(t.displayDay, []); days.get(t.displayDay).push(t); });
    let i = 0;
    [...days.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([day, items]) => {
        const d = new Date(day + 'T00:00:00');
        const word = dayWord(d);
        const open = items.filter(t => !t.done).length;
        const group = document.createElement('div');
        group.className = 'date-group';
        const label = document.createElement('div');
        label.className = `date-label${day === today ? ' is-today' : ''}`;
        label.style.setProperty('--i', Math.min(i++, 12));
        label.innerHTML = `<span>${escapeHtml(['Today', 'Tomorrow'].includes(word) ? `${word} · ${d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })}` : d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' }))}</span><span class="date-count">${open ? `${open} open` : items.length ? 'All done' : 'Nothing yet'}</span>`;
        group.appendChild(label);
        if (items.length) {
            const body = document.createElement('div');
            body.className = 'date-group-body';
            items.forEach(t => {
                const row = createTodoRow(t, () => reload());
                row.style.setProperty('--i', Math.min(i++, 12));
                body.appendChild(row);
            });
            group.appendChild(body);
        }
        eventsList.appendChild(group);
    });

    loading.classList.add('hidden');
    emptyState.classList.add('hidden');
    eventsList.classList.remove('hidden');
    const openToday = days.get(today).filter(t => !t.done).length;
    footerStatus.textContent = openToday ? `${openToday} to-do${openToday > 1 ? 's' : ''} left today` : 'All done for today';
}

// ---------- calendar view: the selected day's to-dos ----------
function todosOn(key) {
    return calWeekTodos.filter(t => t.displayDay === key);
}

function renderDayTodos() {
    const key = ymd(calSelected);
    const wrap = $('dayTodos');
    const items = todosOn(key);
    const isPast = key < ymd(new Date());
    wrap.innerHTML = '';
    // a past day only shows what got ticked then; nothing to add there
    if (isPast && !items.length) return;
    const reload = (after) => { loadCalendar().then(() => after && after()); refreshTodayTodos(); };

    const box = document.createElement('div');
    box.className = 'day-todos-box';
    if (items.length) {
        const list = document.createElement('div');
        list.className = 'day-todos-list';
        items.forEach(t => list.appendChild(createTodoRow(t, () => reload())));
        box.appendChild(list);
    }
    if (!isPast) box.appendChild(createTodoAdd(key, (after) => reload(() => {
        const input = $('dayTodos').querySelector('.todo-add input[type="text"]');
        if (input) input.focus();
        after && after();
    }), true));
    wrap.appendChild(box);
}

/** Bell markers on the hour grid at each reminder's time */
function drawReminderMarkers(grid, firstHour, HOUR) {
    todosOn(ymd(calSelected)).filter(t => t.time).forEach(t => {
        const m = toMinutes(t.time);
        if (m < firstHour * 60) return;
        const el = document.createElement('div');
        el.className = `cal-remind${t.done ? ' is-done' : ''}`;
        el.style.top = `${((m - firstHour * 60) / 60) * HOUR + 1}px`;
        el.innerHTML = `${TODO_ICONS.bell}${escapeHtml(t.title)}`;
        el.title = `Reminder · ${todoTime(t)} · ${t.title}`;
        grid.appendChild(el);
    });
}

// ---------- reminders → notifications ----------
// Fires at the reminder's time (or when a snooze ends). Done/Snooze buttons come back as 'reminder-action'.
const remindedMap = {};

function checkReminders() {
    const now = Date.now();
    todayTodos.forEach(t => {
        if (t.done || !t.time) return;
        let due = reminderDue(t).getTime();
        if (t.snoozedUntil && new Date(t.snoozedUntil).getTime() > due) due = new Date(t.snoozedUntil).getTime();
        const key = `${t._id}-${due}`;
        // only recent ones: opening the laptop shouldn't replay a whole day of alerts
        if (due > now || now - due > 3 * 3600000 || remindedMap[key]) return;
        remindedMap[key] = true;
        ipcRenderer.send('show-reminder', {
            id: t._id,
            title: t.carriedDays ? `Reminder · carried ${t.carriedDays}d` : 'Reminder',
            body: t.notes ? `${t.title} · ${t.notes}` : t.title
        });
    });
}

ipcRenderer.on('reminder-action', async (_e, { id, action }) => {
    try {
        if (action === 'done') await todoRequest(`/${id}`, 'PUT', { done: true });
        else if (action === 'snooze') await todoRequest(`/${id}/snooze`, 'POST', { minutes: 10 });
        else if (action === 'open') {
            closeChat();
            if (currentView !== 'list') setView('list');
            document.querySelector('.tab[data-tab="todo"]').click();
            return;
        }
    } catch (err) { console.error('Reminder action failed:', err); }
    await refreshTodayTodos();
    refreshCurrent();
});

// ---------- chat receipts for to-dos ----------
function todoReceipt(result) {
    const { action, todos } = result;
    const list = (todos || []).filter(Boolean);
    if (!list.length) return '';
    const head = {
        add_todo: list[0].time ? 'Reminder set' : 'Added to to-dos',
        update_todo: list.length > 1 ? `Updated ${list.length}` : 'Updated',
        complete_todo: list.length > 1 ? `Ticked ${list.length}` : 'Ticked off',
        remove_todo: list.length > 1 ? `Removed ${list.length}` : 'Removed',
        restore_todo: 'Restored',
        list: 'To-dos'
    }[action] || 'To-dos';
    const when = (t) => {
        const d = new Date(t.displayDay + 'T00:00:00');
        return `${dayWord(d)}${t.time ? ' · ' + todoTime(t) : ''}`;
    };
    if (list.length > 1 || action === 'list') {
        const rows = list.slice(0, 8).map(t => `<div><b>${escapeHtml(t.time ? todoTime(t) : 'To-do')}</b><span>${escapeHtml(t.title)}</span></div>`).join('');
        return `<div class="receipt"><div class="receipt-head"><span>${action === 'list' ? '' : ICONS.tick}${head}</span><span>${list.length}</span></div><div class="receipt-list">${rows}</div></div>`;
    }
    const t = list[0];
    const p = TODO_PRIO(t);
    const actions = action === 'add_todo'
        ? `<div class="receipt-actions"><button class="mini-btn" data-undo-todo="${escapeHtml(t._id)}">Undo</button><button class="mini-btn" data-show="${escapeHtml(t.displayDay)}">Show in calendar</button></div>`
        : `<div class="receipt-actions"><button class="mini-btn" data-show="${escapeHtml(t.displayDay)}">Show in calendar</button></div>`;
    return `
        <div class="receipt${action === 'remove_todo' ? ' faded' : ''}">
            <div class="receipt-head"><span>${ICONS.tick}${head}</span><span>${t.time ? 'Reminder' : 'To-do'}</span></div>
            <div class="receipt-grid">
                <span class="k">Title</span><span class="v strong">${escapeHtml(t.title)}</span>
                <span class="k">When</span><span class="v">${escapeHtml(when(t))}</span>
                <span class="k">Priority</span><span class="v">${escapeHtml(PRIORITY_LABEL[p] || 'Medium')}${t.carriedDays ? ` · carried ${t.carriedDays}d` : ''}</span>
            </div>
            ${action === 'remove_todo' ? '' : actions}
        </div>`;
}

const TODO_ACTIONS = ['add_todo', 'update_todo', 'complete_todo', 'remove_todo', 'restore_todo'];

// ========== INIT ==========
setView(currentView);
fetchDailySummary();
refreshTodayTodos();
