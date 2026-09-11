const fs = require('fs');
const path = require('path');
const { shell, ipcRenderer } = require('electron');

let API_BASE = '';

// Load .env explicitly for the frontend
try {
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath)) {
        const envContent = fs.readFileSync(envPath, 'utf8');
        const match = envContent.match(/^API_BASE_URL=(.*)$/m);
        if (match && match[1]) {
            API_BASE = match[1].trim();
        }
    }
} catch (e) {
    console.error('Failed to load frontend .env file:', e);
}

// DOM Elements
const loading = document.getElementById('loading');
const emptyState = document.getElementById('emptyState');
const eventsList = document.getElementById('eventsList');
const refreshBtn = document.getElementById('refreshBtn');
const footerStatus = document.getElementById('footerStatus');
const tabs = document.querySelectorAll('.tab');
const searchInput = document.getElementById('searchInput');
const searchClear = document.getElementById('searchClear');
const trashCount = document.getElementById('trashCount');

let currentTab = 'upcoming';
let searchTimeout = null;
let trashedEvents = []; // UI-only trash — no backend calls

const fetchMailsBtn = document.getElementById('fetchMailsBtn');
const aiSummary = document.getElementById('aiSummary');
const aiSummaryText = document.getElementById('aiSummaryText');

// ========== TAB SWITCHING ==========
tabs.forEach(tab => {
    tab.addEventListener('click', () => {
        tabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentTab = tab.dataset.tab;

        if (currentTab === 'trash') {
            renderTrash();
        } else {
            fetchEvents();
        }
    });
});

// ========== ACTIONS ==========
refreshBtn.addEventListener('click', () => {
    searchInput.value = '';
    searchClear.classList.add('hidden');
    if (currentTab === 'trash') {
        renderTrash();
    } else {
        fetchEvents();
    }
});

fetchMailsBtn.addEventListener('click', async () => {
    fetchMailsBtn.classList.add('loading');
    const originalText = fetchMailsBtn.innerHTML;

    try {
        const res = await fetch(`${API_BASE}/load`);
        const data = await res.json();

        if (res.ok) {
            // Wait a moment for GAS to process and hit webhook
            fetchMailsBtn.innerHTML = 'Sent!';
            setTimeout(() => {
                fetchEvents();
                fetchMailsBtn.innerHTML = originalText;
                fetchMailsBtn.classList.remove('loading');
            }, 5000);
        } else {
            throw new Error(data.message);
        }
    } catch (err) {
        console.error('Fetch trigger failed:', err);
        fetchMailsBtn.innerHTML = 'Error';
        setTimeout(() => {
            fetchMailsBtn.innerHTML = originalText;
            fetchMailsBtn.classList.remove('loading');
        }, 2000);
    }
});

// ========== SEARCH ==========
searchInput.addEventListener('input', () => {
    const query = searchInput.value.trim();

    if (query.length > 0) {
        searchClear.classList.remove('hidden');
    } else {
        searchClear.classList.add('hidden');
    }

    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
        if (query.length > 0) {
            searchEvents(query);
        } else {
            if (currentTab === 'trash') {
                renderTrash();
            } else {
                fetchEvents();
            }
        }
    }, 300);
});

searchClear.addEventListener('click', () => {
    searchInput.value = '';
    searchClear.classList.add('hidden');
    if (currentTab === 'trash') {
        renderTrash();
    } else {
        fetchEvents();
    }
});

// ========== SEARCH EVENTS ==========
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
        showEmpty('⚠️', 'Search failed', 'Is your backend running?');
    } finally {
        refreshBtn.classList.remove('spinning');
    }
}

// ========== FETCH EVENTS ==========
async function fetchEvents() {
    showLoading();

    refreshBtn.classList.add('spinning');

    let endpoint;
    switch (currentTab) {
        case 'upcoming':
            endpoint = `${API_BASE}/upcoming`;
            break;
        case 'past':
            endpoint = `${API_BASE}/past/7`;
            break;
        case 'all':
            endpoint = `${API_BASE}/all`;
            break;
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
            const upcoming = data.events.upcoming || [];
            const past = data.events.past || [];
            events = [...upcoming, ...past];
        } else if (data.events) {
            events = data.events;
        }

        // Filter out trashed events from display
        const trashedIds = new Set(trashedEvents.map(e => e._id));
        events = events.filter(e => !trashedIds.has(e._id));
        events = deduplicateEventsList(events);

        renderEvents(events);

        // Ensure notifications are checked immediately on load!
        if (currentTab === 'upcoming') {
            checkNotifications(events);
        }

        footerStatus.textContent = `Last updated: ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
    } catch (err) {
        console.error('Failed to fetch events:', err);
        showEmpty('⚠️', 'Connection failed', 'Is your backend running?');
    } finally {
        refreshBtn.classList.remove('spinning');
    }
}

// ========== TRASH HELPERS ==========
function trashEvent(event) {
    trashedEvents.push(event);
    updateTrashCount();
}

function restoreEvent(event) {
    trashedEvents = trashedEvents.filter(e => e._id !== event._id);
    updateTrashCount();
}

function updateTrashCount() {
    if (trashedEvents.length > 0) {
        trashCount.textContent = trashedEvents.length;
        trashCount.classList.remove('hidden');
    } else {
        trashCount.classList.add('hidden');
    }
}

// ========== RENDER TRASH VIEW ==========
function renderTrash() {
    loading.classList.add('hidden');

    if (trashedEvents.length === 0) {
        showEmpty('🗑️', 'Trash is empty', 'Dismissed events will appear here');
        footerStatus.textContent = `${trashedEvents.length} items in trash`;
        return;
    }

    const grouped = groupByDate(trashedEvents);
    eventsList.innerHTML = '';

    for (const [dateLabel, dateEvents] of Object.entries(grouped)) {
        const group = document.createElement('div');
        group.className = 'date-group';

        const label = document.createElement('div');
        label.className = 'date-label';
        label.textContent = dateLabel;
        group.appendChild(label);

        dateEvents.forEach(event => {
            group.appendChild(createTrashCard(event));
        });

        eventsList.appendChild(group);
    }

    emptyState.classList.add('hidden');
    eventsList.classList.remove('hidden');
    footerStatus.textContent = `${trashedEvents.length} items in trash`;
}

// ========== RENDER EVENTS ==========
function renderEvents(events) {
    if (!events || events.length === 0) {
        showEmpty('🎉', 'No events found', "You're all clear!");
        return;
    }

    const grouped = groupByDate(events);
    eventsList.innerHTML = '';

    for (const [dateLabel, dateEvents] of Object.entries(grouped)) {
        const group = document.createElement('div');
        group.className = 'date-group';

        const label = document.createElement('div');
        label.className = 'date-label';
        label.textContent = dateLabel;
        group.appendChild(label);

        dateEvents.forEach(event => {
            group.appendChild(createEventCard(event));
        });

        eventsList.appendChild(group);
    }

    loading.classList.add('hidden');
    emptyState.classList.add('hidden');
    eventsList.classList.remove('hidden');
}

// ========== CREATE EVENT CARD ==========
function createEventCard(event) {
    const card = document.createElement('div');
    const priority = (event.priority || 'low').toLowerCase();
    card.className = `event-card priority-${priority}`;

    const eventType = (event.eventType || 'OTHER').toLowerCase();
    const status = (event.eventStatus || 'pending').toLowerCase();

    let cleanTitle = event.title || '';
    const colonIdx = cleanTitle.indexOf(':');
    if (colonIdx !== -1) {
        cleanTitle = cleanTitle.substring(colonIdx + 1).trim();
    }

    let timeStr = event.time || '00:00';
    if (timeStr !== '00:00') {
        const [h, m] = timeStr.split(':');
        const hour = parseInt(h);
        const ampm = hour >= 12 ? 'PM' : 'AM';
        const displayHour = hour % 12 || 12;
        timeStr = `${displayHour}:${m} ${ampm}`;
    } else {
        timeStr = 'All day';
    }

    card.innerHTML = `
        <div class="priority-indicator ${priority}"></div>
        <div class="event-content" style="${status === 'completed' ? 'opacity: 0.55; text-decoration: line-through;' : ''}">
            <div class="event-header-row">
                <span class="event-title" title="${escapeHtml(cleanTitle)}">${escapeHtml(cleanTitle)}</span>
                <div class="card-actions">
                    <button class="open-url-btn" title="Open in Gmail" ${!event.emailUrl ? 'style="display:none;"' : ''}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line>
                        </svg>
                    </button>
                    <button class="complete-btn" title="Mark as Completed" ${status === 'completed' ? 'disabled' : ''}>
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12"></polyline>
                        </svg>
                    </button>
                    <button class="trash-btn" title="Dismiss">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>
                        </svg>
                    </button>
                </div>
            </div>
            ${event.description ? `<div class="event-desc">${escapeHtml(event.description)}</div>` : ''}
            <div class="event-meta">
                <span class="event-time">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>
                    </svg>
                    ${timeStr}
                </span>
                <span class="event-badge badge-${eventType}">${event.eventType}</span>
                <span class="status-badge status-${status}">
                    <span class="status-dot"></span>
                    ${status}
                </span>
            </div>
        </div>
    `;

    // Trash = UI-only dismiss, no backend call
    const trashBtn = card.querySelector('.trash-btn');
    trashBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        trashEvent(event);
        card.style.opacity = '0';
        card.style.transform = 'translateX(24px) scale(0.96)';
        card.style.transition = 'all 0.22s cubic-bezier(0.16, 1, 0.3, 1)';
        setTimeout(() => {
            card.remove();
            if (eventsList.querySelectorAll('.event-card').length === 0) {
                showEmpty('🎉', 'All cleared', 'No events left');
            }
        }, 220);
    });

    // Open URL
    const openBtn = card.querySelector('.open-url-btn');
    if (openBtn && event.emailUrl) {
        openBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            shell.openExternal(event.emailUrl);
        });
    }

    const completeBtn = card.querySelector('.complete-btn');
    if (completeBtn && status !== 'completed') {
        completeBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            completeBtn.style.pointerEvents = 'none';
            completeBtn.style.opacity = '0.5';

            try {
                const res = await fetch(`${API_BASE}/update/${event._id}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ eventStatus: 'completed' })
                });

                if (res.ok) {
                    // Update UI locally instead of full refresh for smooth experience
                    const content = card.querySelector('.event-content');
                    content.style.opacity = '0.55';
                    content.style.textDecoration = 'line-through';

                    const statusBadge = card.querySelector('.status-badge');
                    statusBadge.className = 'status-badge status-completed';
                    statusBadge.innerHTML = '<span class="status-dot"></span> completed';

                    completeBtn.disabled = true;
                }
            } catch (err) {
                console.error('Failed to mark event as completed', err);
                completeBtn.style.pointerEvents = 'auto';
                completeBtn.style.opacity = '1';
            }
        });
    }

    return card;
}

// ========== CREATE TRASH CARD (with restore button) ==========
function createTrashCard(event) {
    const card = document.createElement('div');
    const priority = (event.priority || 'low').toLowerCase();
    card.className = `event-card priority-${priority}`;
    card.style.opacity = '0.65';

    const eventType = (event.eventType || 'OTHER').toLowerCase();
    const status = (event.eventStatus || 'pending').toLowerCase();

    let cleanTitle = event.title || '';
    const colonIdx = cleanTitle.indexOf(':');
    if (colonIdx !== -1) {
        cleanTitle = cleanTitle.substring(colonIdx + 1).trim();
    }

    let timeStr = event.time || '00:00';
    if (timeStr !== '00:00') {
        const [h, m] = timeStr.split(':');
        const hour = parseInt(h);
        const ampm = hour >= 12 ? 'PM' : 'AM';
        const displayHour = hour % 12 || 12;
        timeStr = `${displayHour}:${m} ${ampm}`;
    } else {
        timeStr = 'All day';
    }

    card.innerHTML = `
        <div class="priority-indicator ${priority}"></div>
        <div class="event-content">
            <div class="event-header-row">
                <span class="event-title" title="${escapeHtml(cleanTitle)}">${escapeHtml(cleanTitle)}</span>
                <div class="card-actions" style="opacity: 1;">
                    <button class="restore-btn" title="Restore event">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                            <path d="M3 3v5h5"/>
                        </svg>
                    </button>
                </div>
            </div>
            ${event.description ? `<div class="event-desc">${escapeHtml(event.description)}</div>` : ''}
            <div class="event-meta">
                <span class="event-time">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>
                    </svg>
                    ${timeStr}
                </span>
                <span class="event-badge badge-${eventType}">${event.eventType}</span>
                <span class="status-badge status-${status}">
                    <span class="status-dot"></span>
                    ${status}
                </span>
            </div>
        </div>
    `;

    // Restore = put back in normal view
    const restoreBtn = card.querySelector('.restore-btn');
    restoreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        restoreEvent(event);
        card.style.opacity = '0';
        card.style.transform = 'translateX(-24px) scale(0.96)';
        card.style.transition = 'all 0.22s cubic-bezier(0.16, 1, 0.3, 1)';
        setTimeout(() => {
            card.remove();
            if (trashedEvents.length === 0) {
                showEmpty('🗑️', 'Trash is empty', 'Dismissed events will appear here');
            }
            footerStatus.textContent = `${trashedEvents.length} items in trash`;
        }, 220);
    });

    return card;
}

// ========== GROUP BY DATE ==========
function groupByDate(events) {
    const groups = {};
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    events.forEach(event => {
        const eventDate = new Date(event.date);
        eventDate.setHours(0, 0, 0, 0);

        let label;
        if (eventDate.getTime() === today.getTime()) {
            label = 'Today';
        } else if (eventDate.getTime() === tomorrow.getTime()) {
            label = 'Tomorrow';
        } else {
            label = formatDate(eventDate);
        }

        if (!groups[label]) groups[label] = [];
        groups[label].push(event);
    });

    return groups;
}

// ========== HELPERS ==========
function formatDate(date) {
    return date.toLocaleDateString('en-IN', {
        weekday: 'short',
        month: 'short',
        day: 'numeric'
    });
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function showLoading() {
    loading.classList.remove('hidden');
    emptyState.classList.add('hidden');
    eventsList.classList.add('hidden');
}

function showEmpty(icon, title, sub) {
    loading.classList.add('hidden');
    eventsList.classList.add('hidden');
    emptyState.classList.remove('hidden');
    emptyState.innerHTML = `
        <div class="empty-icon-wrap">
            <span class="empty-icon">${icon}</span>
        </div>
        <p>${title}</p>
        <span class="empty-sub">${sub}</span>
    `;
}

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
                if (currentTab === 'upcoming' && !searchClear.classList.contains('hidden') === false) {
                    const trashedIds = new Set(trashedEvents.map(e => e._id));
                    const filteredEvents = deduplicateEventsList(data.events.filter(e => !trashedIds.has(e._id)));
                    renderEvents(filteredEvents);
                }
            }
        }
    } catch (err) {
        // Silently fail in background if backend is offline
    }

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

// ========== INIT ==========
fetchEvents();
fetchDailySummary();
