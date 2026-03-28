// ============================================================
// TikTok Link Scraper - Popup Script
// UI logic, stats display, start/stop, CSV export, Google Sheets sync
// ============================================================

// --- DOM refs ---
const $ = (id) => document.getElementById(id);
const notTiktok = $('notTiktok');
const mainContent = $('mainContent');
const pageTypeIcon = $('pageTypeIcon');
const pageTypeLabel = $('pageTypeLabel');
const totalCount = $('totalCount');
const newCount = $('newCount');
const storageSize = $('storageSize');
const progressSection = $('progressSection');
const progressText = $('progressText');
const progressDetail = $('progressDetail');
const startBtn = $('startBtn');
const stopBtn = $('stopBtn');
const exportBtn = $('exportBtn');
const clearBtn = $('clearBtn');
const syncBtn = $('syncBtn');
const syncBtnText = $('syncBtnText');
const syncStatus = $('syncStatus');
const syncStatusBox = $('syncStatusBox');
const settingsToggle = $('settingsToggle');
const settingsArrow = $('settingsArrow');
const settingsPanel = $('settingsPanel');
const sheetUrlInput = $('sheetUrlInput');
const autoSyncToggle = $('autoSyncToggle');
const saveSettingsBtn = $('saveSettingsBtn');
const testConnectionBtn = $('testConnectionBtn');
const sheetInfo = $('sheetInfo');
const lastUpdated = $('lastUpdated');

let pollInterval = null;
let sessionNewCount = 0;

// --- Helpers ---

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  return (bytes / 1024).toFixed(1);
}

function timeAgo(timestamp) {
  if (!timestamp) return '';
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
  return Math.floor(seconds / 86400) + 'd ago';
}

const PAGE_ICONS = { search: '\u{1F50D}', channel: '\u{1F464}', video: '\u{1F3AC}', unknown: '\u{1F4C4}' };
const PAGE_LABELS = { search: 'Search', channel: 'Channel', video: 'Video', unknown: 'Page' };

function showSyncStatus(message, type = 'info') {
  syncStatus.classList.remove('hidden');
  const colors = {
    info: 'bg-blue-50 border-blue-200 text-blue-700',
    success: 'bg-green-50 border-green-200 text-green-700',
    error: 'bg-red-50 border-red-200 text-red-700'
  };
  syncStatusBox.className = `rounded-lg border p-2 text-xs ${colors[type] || colors.info}`;
  syncStatusBox.textContent = message;
  if (type !== 'error') {
    setTimeout(() => syncStatus.classList.add('hidden'), 5000);
  }
}

// --- Stats ---

async function updateStats() {
  const stats = await chrome.runtime.sendMessage({ type: 'GET_STATS' });
  if (!stats) return;
  totalCount.textContent = stats.totalItems.toLocaleString();
  storageSize.textContent = formatBytes(stats.storageBytes);
  if (stats.lastUpdated) lastUpdated.textContent = 'Updated ' + timeAgo(stats.lastUpdated);
}

async function updatePageInfo(tab) {
  try {
    const info = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_INFO' });
    if (info) {
      pageTypeIcon.textContent = PAGE_ICONS[info.pageType] || PAGE_ICONS.unknown;
      const label = PAGE_LABELS[info.pageType] || 'Page';
      pageTypeLabel.textContent = info.pageId ? `${label}: ${info.pageId}` : label;

      if (info.isScrolling) {
        switchToScraping();
      }
    }
  } catch (e) {
    pageTypeLabel.textContent = 'TikTok page';
  }
}

// --- UI state ---

function switchToScraping() {
  startBtn.classList.add('hidden');
  stopBtn.classList.remove('hidden');
  progressSection.classList.remove('hidden');
  startPollProgress();
}

function switchToIdle() {
  startBtn.classList.remove('hidden');
  stopBtn.classList.add('hidden');
  progressSection.classList.add('hidden');
  stopPollProgress();
}

function startPollProgress() {
  if (pollInterval) return;
  pollInterval = setInterval(updateStats, 500);
}

function stopPollProgress() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

// --- CSV Export ---

function escapeCSV(value) {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function itemsToCSV(items) {
  const headers = ['ID', 'URL', 'Caption', 'Views', 'Likes', 'Comments', 'Shares', 'DatePosted', 'Author', 'ScrapedAt', 'Source'];
  const rows = items.map(item => [
    item.id,
    item.url,
    escapeCSV(item.caption),
    item.views,
    item.likes,
    item.comments,
    item.shares,
    item.datePosted ? new Date(item.datePosted * 1000).toISOString() : '',
    item.authorName,
    new Date(item.scrapedAt).toISOString(),
    item.source
  ].join(','));
  return '\uFEFF' + [headers.join(','), ...rows].join('\n');
}

async function exportCSV() {
  const data = await chrome.runtime.sendMessage({ type: 'EXPORT_DATA' });
  if (!data?.items?.length) {
    alert('No data to export');
    return;
  }

  const csv = itemsToCSV(data.items);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const now = new Date();
  const filename = `tiktok_videos_${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}.csv`;

  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// --- Google Sheets ---

async function loadSettings() {
  const settings = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
  if (settings) {
    sheetUrlInput.value = settings.sheetUrl || '';
    autoSyncToggle.checked = settings.autoSync || false;
    if (settings.sheetUrl) {
      syncBtn.disabled = false;
    }
  }
}

async function syncToSheet() {
  syncBtn.disabled = true;
  syncBtnText.textContent = 'Syncing...';
  showSyncStatus('Syncing data to Google Sheet...', 'info');

  try {
    const result = await chrome.runtime.sendMessage({ type: 'SYNC_TO_SHEET' });
    if (result.success === false) {
      throw new Error(result.error || 'Sync failed');
    }
    showSyncStatus(`Synced! ${result.added} new, ${result.duplicates} duplicates, ${result.total} total in Sheet`, 'success');
  } catch (e) {
    showSyncStatus(`Sync failed: ${e.message}`, 'error');
  } finally {
    syncBtn.disabled = false;
    syncBtnText.textContent = 'Sync to Google Sheet';
  }
}

// --- Init ---

document.addEventListener('DOMContentLoaded', async () => {
  const tab = await getActiveTab();

  // Load settings regardless of tab
  await loadSettings();

  // Check if on TikTok
  if (!tab?.url?.includes('tiktok.com')) {
    notTiktok.classList.remove('hidden');
    mainContent.classList.add('hidden');
    return;
  }

  notTiktok.classList.remove('hidden');
  mainContent.classList.remove('hidden');

  await updateStats();
  await updatePageInfo(tab);
});

// --- Button handlers ---

startBtn.addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab) return;

  sessionNewCount = 0;
  newCount.textContent = '0';

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'START_SCRAPING' });
    switchToScraping();
  } catch (e) {
    alert('Cannot connect to TikTok page. Try refreshing the page.');
  }
});

stopBtn.addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!tab) return;

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'STOP_SCRAPING' });
  } catch (e) { /* ignore */ }

  switchToIdle();
  await updateStats();
});

exportBtn.addEventListener('click', exportCSV);

clearBtn.addEventListener('click', async () => {
  if (!confirm('Clear all collected data? This cannot be undone.\n\nNote: Data already synced to Google Sheet will NOT be deleted.')) return;
  await chrome.runtime.sendMessage({ type: 'CLEAR_DATA' });
  totalCount.textContent = '0';
  newCount.textContent = '0';
  storageSize.textContent = '0';
  lastUpdated.textContent = '';
  sessionNewCount = 0;
});

syncBtn.addEventListener('click', syncToSheet);

// --- Settings panel ---

settingsToggle.addEventListener('click', () => {
  settingsPanel.classList.toggle('hidden');
  settingsArrow.classList.toggle('rotate-180');
});

saveSettingsBtn.addEventListener('click', async () => {
  const sheetUrl = sheetUrlInput.value.trim();
  const autoSync = autoSyncToggle.checked;

  await chrome.runtime.sendMessage({
    type: 'SAVE_SETTINGS',
    settings: { sheetUrl, autoSync }
  });

  syncBtn.disabled = !sheetUrl;
  showSyncStatus('Settings saved!', 'success');
});

testConnectionBtn.addEventListener('click', async () => {
  const sheetUrl = sheetUrlInput.value.trim();
  if (!sheetUrl) {
    sheetInfo.classList.remove('hidden');
    sheetInfo.textContent = 'Please enter a URL first';
    sheetInfo.className = 'text-xs text-red-500 text-center';
    return;
  }

  sheetInfo.classList.remove('hidden');
  sheetInfo.textContent = 'Testing connection...';
  sheetInfo.className = 'text-xs text-gray-500 text-center';

  // Save the URL first so service worker can use it
  await chrome.runtime.sendMessage({
    type: 'SAVE_SETTINGS',
    settings: { sheetUrl, autoSync: autoSyncToggle.checked }
  });
  syncBtn.disabled = !sheetUrl;

  const stats = await chrome.runtime.sendMessage({ type: 'GET_SHEET_STATS' });
  if (stats.connected) {
    sheetInfo.textContent = `Connected! ${stats.total} videos in Sheet`;
    sheetInfo.className = 'text-xs text-green-600 text-center';
  } else {
    sheetInfo.textContent = `Connection failed: ${stats.error || 'Unknown error'}`;
    sheetInfo.className = 'text-xs text-red-500 text-center';
  }
});

// --- Listen for progress from content script ---

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'SCRAPE_PROGRESS') {
    progressText.textContent = 'Scrolling...';
    progressDetail.textContent = `Scroll #${msg.scrollCount} | ${msg.itemCount?.toLocaleString() || 0} videos collected`;
    totalCount.textContent = (msg.itemCount || 0).toLocaleString();
  }

  if (msg.type === 'SCRAPE_COMPLETE') {
    progressText.textContent = 'Complete!';
    progressDetail.textContent = `Done. ${msg.itemCount?.toLocaleString() || 0} videos collected in ${msg.scrollCount} scrolls`;
    switchToIdle();
    updateStats();
  }
});
