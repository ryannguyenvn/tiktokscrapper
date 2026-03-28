// ============================================================
// TikTok Link Scraper - Service Worker
// Handles storage, deduplication, stats, and message routing
// ============================================================

const STORAGE_KEY = 'tiktok_data';
const SETTINGS_KEY = 'tiktok_settings';
const MAX_ITEMS = 10000;
const SYNC_BATCH_SIZE = 50; // items per request to avoid timeout

// --- Storage helpers ---

async function getData() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY] || {
    items: [],
    meta: { createdAt: Date.now(), lastUpdated: Date.now(), isScraping: false, lastPageUrl: '', lastPageType: '' }
  };
}

async function setData(data) {
  data.meta.lastUpdated = Date.now();
  await chrome.storage.local.set({ [STORAGE_KEY]: data });
}

// --- Core functions ---

async function storeVideos(newItems) {
  const data = await getData();
  const existingIds = new Set(data.items.map(item => item.id));

  const unique = newItems.filter(item => item.id && !existingIds.has(item.id));
  if (unique.length === 0) return { added: 0, total: data.items.length };

  data.items.push(...unique);

  // Trim if over limit (keep newest)
  if (data.items.length > MAX_ITEMS) {
    data.items = data.items.slice(data.items.length - MAX_ITEMS);
  }

  await setData(data);
  updateBadge(data.items.length);

  return { added: unique.length, total: data.items.length };
}

async function getStats() {
  const data = await getData();
  return {
    totalItems: data.items.length,
    lastUpdated: data.meta.lastUpdated,
    createdAt: data.meta.createdAt,
    isScraping: data.meta.isScraping,
    storageBytes: JSON.stringify(data).length
  };
}

function updateBadge(count) {
  chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#EF4444' });
}

// --- Google Sheets sync ---

async function getSettings() {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  return result[SETTINGS_KEY] || { sheetUrl: '', autoSync: false };
}

async function saveSettings(settings) {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

// Google Apps Script returns 302 redirect on both GET and POST.
// Using Content-Type: text/plain avoids CORS preflight (which Apps Script doesn't handle).
// The redirect changes POST→GET on 302, so we handle it manually.

async function fetchAppsScript(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }
  });

  const text = await response.text();

  // If we got HTML back (Google login/redirect page), try to extract redirect URL
  if (text.startsWith('<')) {
    throw new Error('Got HTML instead of JSON. Check that the Apps Script is deployed as "Anyone" (not "Anyone with Google account")');
  }

  return JSON.parse(text);
}

async function syncToSheet(items) {
  const settings = await getSettings();
  if (!settings.sheetUrl) throw new Error('Google Sheet URL not configured');

  let totalAdded = 0;
  let totalDuplicates = 0;
  let sheetTotal = 0;

  // Send in batches to avoid Apps Script timeout
  for (let i = 0; i < items.length; i += SYNC_BATCH_SIZE) {
    const batch = items.slice(i, i + SYNC_BATCH_SIZE);
    const result = await fetchAppsScript(settings.sheetUrl, {
      method: 'POST',
      body: JSON.stringify({ items: batch })
    });

    if (!result.success) throw new Error(result.error || 'Unknown sheet error');

    totalAdded += result.added || 0;
    totalDuplicates += result.duplicates || 0;
    sheetTotal = result.total || 0;
  }

  return { added: totalAdded, duplicates: totalDuplicates, total: sheetTotal };
}

async function getSheetStats() {
  const settings = await getSettings();
  if (!settings.sheetUrl) return { total: 0, connected: false };

  try {
    const result = await fetchAppsScript(`${settings.sheetUrl}?action=stats`);
    return { total: result.total || 0, connected: true };
  } catch (e) {
    return { total: 0, connected: false, error: e.message };
  }
}

// --- Message handler ---

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  switch (msg.type) {
    case 'NEW_ITEMS':
      storeVideos(msg.items || []).then(async (result) => {
        // Auto-sync to sheet if enabled
        const settings = await getSettings();
        if (settings.autoSync && settings.sheetUrl) {
          const unique = msg.items.filter(item => item.id); // send all, sheet does its own dedup
          syncToSheet(unique).catch(e => console.warn('[TikTok Scraper] Auto-sync failed:', e));
        }
        sendResponse(result);
      });
      return true; // async

    case 'GET_STATS':
      getStats().then(stats => sendResponse(stats));
      return true;

    case 'CLEAR_DATA':
      chrome.storage.local.remove(STORAGE_KEY).then(() => {
        updateBadge(0);
        sendResponse({ success: true });
      });
      return true;

    case 'EXPORT_DATA':
      getData().then(data => sendResponse({ items: data.items }));
      return true;

    case 'SET_STATE':
      getData().then(data => {
        data.meta.isScraping = msg.isScraping;
        if (msg.pageUrl) data.meta.lastPageUrl = msg.pageUrl;
        if (msg.pageType) data.meta.lastPageType = msg.pageType;
        return setData(data);
      }).then(() => sendResponse({ success: true }));
      return true;

    // --- Google Sheets messages ---

    case 'GET_SETTINGS':
      getSettings().then(settings => sendResponse(settings));
      return true;

    case 'SAVE_SETTINGS':
      saveSettings(msg.settings || {}).then(() => sendResponse({ success: true }));
      return true;

    case 'SYNC_TO_SHEET':
      getData().then(data => syncToSheet(data.items))
        .then(result => sendResponse(result))
        .catch(e => sendResponse({ success: false, error: e.message }));
      return true;

    case 'GET_SHEET_STATS':
      getSheetStats().then(stats => sendResponse(stats));
      return true;

    default:
      return false;
  }
});

// --- Install handler ---

chrome.runtime.onInstalled.addListener(async () => {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  if (!result[STORAGE_KEY]) {
    await setData({
      items: [],
      meta: { createdAt: Date.now(), lastUpdated: Date.now(), isScraping: false, lastPageUrl: '', lastPageType: '' }
    });
  }
  updateBadge(0);
});

// --- Badge sync on startup ---

chrome.runtime.onStartup.addListener(async () => {
  const data = await getData();
  updateBadge(data.items.length);
});
