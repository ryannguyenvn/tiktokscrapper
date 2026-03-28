// ============================================================
// TikTok Link Scraper - Content Script (ISOLATED world)
// Runs at document_start. Receives data from injected.js via postMessage.
// ============================================================

const LOG = (...args) => console.log('[TikTok Scraper]', ...args);
const WARN = (...args) => console.warn('[TikTok Scraper]', ...args);

// --- State ---
let isScrolling = false;
let stopRequested = false;
let scrollCount = 0;
let noNewItemsCount = 0;
let lastItemCount = 0;
let mutationObserverActive = false;

const MAX_NO_NEW_ITEMS = 15;
const SCROLL_DELAY_MS = 2000;

// --- Page detection ---

function detectPageType(url) {
  try {
    const u = new URL(url);
    const path = u.pathname;
    if (path.includes('/search')) return 'search';
    if (/^\/@[^/]+\/video\//.test(path)) return 'video';
    if (/^\/@[^/]+/.test(path)) return 'channel';
  } catch (e) {}
  return 'unknown';
}

function getPageIdentifier(url) {
  try {
    const u = new URL(url);
    const path = u.pathname;
    if (path.includes('/search')) return u.searchParams.get('q') || '';
    const match = path.match(/^\/@([^/]+)/);
    return match ? match[1] : '';
  } catch (e) {}
  return '';
}

// --- Video metadata normalization ---

function parseVideoMetadata(item, source = 'json') {
  if (!item) return null;

  // Unwrap search result wrapper { type, item, common } FIRST
  const video = item.item || item;

  // Handle different ID formats (after unwrapping)
  const id = video.id || video.video_id || video.aweme_id || item.id;
  if (!id) return null;

  return {
    id: String(id),
    url: `https://www.tiktok.com/@${video.author?.uniqueId || video.author?.unique_id || video.author?.nickname || 'unknown'}/video/${id}`,
    caption: video.desc || item.desc || '',
    views: video.stats?.playCount || video.stats?.play_count || video.statsV2?.playCount || 0,
    likes: video.stats?.diggCount || video.stats?.digg_count || video.statsV2?.diggCount || 0,
    comments: video.stats?.commentCount || video.stats?.comment_count || video.statsV2?.commentCount || 0,
    shares: video.stats?.shareCount || video.stats?.share_count || video.statsV2?.shareCount || 0,
    datePosted: video.createTime || video.create_time || item.createTime || 0,
    authorName: video.author?.uniqueId || video.author?.unique_id || video.author?.nickname || '',
    authorId: video.author?.id || '',
    scrapedAt: Date.now(),
    source
  };
}

// --- Tier 1: JSON extraction from rehydration tag ---

function extractFromRehydration() {
  const videos = [];

  const script = document.querySelector('#__UNIVERSAL_DATA_FOR_REHYDRATION__');
  if (script) {
    try {
      const data = JSON.parse(script.textContent);
      const scope = data?.__DEFAULT_SCOPE__ || data;

      LOG('Rehydration keys:', Object.keys(scope));

      const itemLists = [];
      for (const key of Object.keys(scope)) {
        const val = scope[key];
        if (!val || typeof val !== 'object') continue;

        // Direct arrays
        if (val.itemList) itemLists.push(...val.itemList);
        if (val.items) itemLists.push(...val.items);
        if (val.videoList) itemLists.push(...val.videoList);
        if (val.searchItemList) itemLists.push(...val.searchItemList);

        // Nested data
        if (val.data) {
          const d = val.data;
          if (Array.isArray(d)) itemLists.push(...d);
          else if (typeof d === 'object' && d !== null) {
            if (d.itemList) itemLists.push(...d.itemList);
            if (d.items) itemLists.push(...d.items);
            if (d.videoList) itemLists.push(...d.videoList);
          }
        }

        // One level deeper
        for (const subKey of Object.keys(val)) {
          const subVal = val[subKey];
          if (!subVal || typeof subVal !== 'object' || Array.isArray(subVal)) continue;
          if (subVal.itemList) itemLists.push(...subVal.itemList);
          if (subVal.items) itemLists.push(...subVal.items);
          if (subVal.videoList) itemLists.push(...subVal.videoList);
        }
      }

      LOG(`Rehydration: found ${itemLists.length} raw items`);
      for (const item of itemLists) {
        const parsed = parseVideoMetadata(item, 'json');
        if (parsed) videos.push(parsed);
      }
    } catch (e) {
      WARN('Failed to parse rehydration data:', e);
    }
  }

  // Fallback: SIGI_STATE
  if (videos.length === 0) {
    const sigiScript = document.querySelector('#SIGI_STATE');
    if (sigiScript) {
      try {
        const data = JSON.parse(sigiScript.textContent);
        const itemModule = data?.ItemModule || {};
        for (const key of Object.keys(itemModule)) {
          const parsed = parseVideoMetadata(itemModule[key], 'json');
          if (parsed) videos.push(parsed);
        }
        LOG(`SIGI_STATE: found ${videos.length} items`);
      } catch (e) {
        WARN('Failed to parse SIGI_STATE:', e);
      }
    }
  }

  LOG(`extractFromRehydration() result: ${videos.length} videos`);
  return videos;
}

// --- Tier 3: DOM fallback ---

function extractFromDOM() {
  const videos = [];
  const seen = new Set();

  // Grab all video links on the page
  const anchors = document.querySelectorAll('a[href*="/video/"]');

  for (const anchor of anchors) {
    const href = anchor.href || '';
    const match = href.match(/\/video\/(\d+)/);
    if (!match) continue;

    const id = match[1];
    if (seen.has(id)) continue;
    seen.add(id);

    const authorMatch = href.match(/\/@([^/]+)\/video/);

    videos.push({
      id,
      url: href.startsWith('http') ? href : `https://www.tiktok.com${href}`,
      caption: anchor.getAttribute('title') || '',
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      datePosted: 0,
      authorName: authorMatch ? authorMatch[1] : '',
      authorId: '',
      scrapedAt: Date.now(),
      source: 'dom'
    });
  }

  return videos;
}

function parseViewCount(text) {
  if (!text) return 0;
  text = text.trim().toUpperCase();
  if (text.endsWith('M')) return parseFloat(text) * 1000000;
  if (text.endsWith('K')) return parseFloat(text) * 1000;
  return parseInt(text.replace(/[,.\s]/g, ''), 10) || 0;
}

// --- Listen for intercepted API data from injected.js (MAIN world) ---

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  if (event.data?.type !== 'TIKTOK_SCRAPER_DATA') return;

  const items = event.data.items || [];
  const parsed = items.map(item => parseVideoMetadata(item, 'api')).filter(Boolean);

  LOG(`Received ${items.length} items via postMessage, parsed ${parsed.length} valid (from ${event.data.endpoint})`);

  if (parsed.length > 0) {
    chrome.runtime.sendMessage({ type: 'NEW_ITEMS', items: parsed });
  }
});

// --- MutationObserver: watch for new video links added to DOM ---

function startMutationObserver() {
  if (mutationObserverActive) return;
  mutationObserverActive = true;

  let debounceTimer = null;

  const observer = new MutationObserver((mutations) => {
    // Debounce: TikTok adds nodes in bursts
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const domVideos = extractFromDOM();
      if (domVideos.length > 0) {
        chrome.runtime.sendMessage({ type: 'NEW_ITEMS', items: domVideos });
      }
    }, 300);
  });

  observer.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
  });

  LOG('MutationObserver active');
}

// --- Auto-scroll ---

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function startAutoScroll() {
  if (isScrolling) return;
  isScrolling = true;
  stopRequested = false;
  scrollCount = 0;
  noNewItemsCount = 0;
  lastItemCount = 0;

  const pageType = detectPageType(location.href);
  const pageId = getPageIdentifier(location.href);
  LOG(`Starting scrape: type=${pageType}, id=${pageId}`);

  chrome.runtime.sendMessage({
    type: 'SET_STATE',
    isScraping: true,
    pageUrl: location.href,
    pageType
  });

  // Step 1: Extract initial data from rehydration JSON
  const initialVideos = extractFromRehydration();
  if (initialVideos.length > 0) {
    const result = await chrome.runtime.sendMessage({ type: 'NEW_ITEMS', items: initialVideos });
    lastItemCount = result?.total || initialVideos.length;
    LOG(`Rehydration: stored ${result?.added || 0} new, ${lastItemCount} total`);
  }

  // Step 2: DOM extraction
  const domVideos = extractFromDOM();
  if (domVideos.length > 0) {
    const result = await chrome.runtime.sendMessage({ type: 'NEW_ITEMS', items: domVideos });
    lastItemCount = result?.total || lastItemCount;
    LOG(`DOM: stored ${result?.added || 0} new, ${lastItemCount} total`);
  }

  // Step 3: Start MutationObserver to catch dynamically added video links
  startMutationObserver();

  // Step 4: Auto-scroll loop
  LOG('Starting auto-scroll...');
  while (!stopRequested) {
    scrollCount++;

    const beforeHeight = document.documentElement.scrollHeight;

    // Simulate real scroll: set scrollTop directly + dispatch events
    // This triggers TikTok's IntersectionObserver unlike window.scrollBy
    const scrollEl = document.scrollingElement || document.documentElement;
    const scrollAmount = window.innerHeight * 2;
    scrollEl.scrollTop += scrollAmount;

    // Dispatch scroll events on all likely targets to trigger lazy loading
    for (const target of [window, document, scrollEl]) {
      target.dispatchEvent(new Event('scroll', { bubbles: true }));
    }

    // Also try scrolling into view the last visible video element (triggers IntersectionObserver)
    const allVideoLinks = document.querySelectorAll('a[href*="/video/"]');
    if (allVideoLinks.length > 0) {
      const lastLink = allVideoLinks[allVideoLinks.length - 1];
      lastLink.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }

    // Wait for content to load
    const jitter = SCROLL_DELAY_MS + Math.floor(Math.random() * 1000);
    await delay(jitter);

    // Extra wait for async data pipeline (postMessage → content script → service worker)
    await delay(800);

    const afterHeight = document.documentElement.scrollHeight;

    // Check current total from service worker
    const stats = await chrome.runtime.sendMessage({ type: 'GET_STATS' });
    const currentCount = stats?.totalItems || 0;

    const pageGrew = afterHeight > beforeHeight;

    if (currentCount > lastItemCount) {
      noNewItemsCount = 0;
      lastItemCount = currentCount;
    } else if (pageGrew) {
      // Page grew but no new items yet — content may still be processing
      noNewItemsCount = Math.max(0, noNewItemsCount - 1);
    } else {
      noNewItemsCount++;
    }

    LOG(`Scroll #${scrollCount}: total=${currentCount}, noNew=${noNewItemsCount}, pageGrew=${pageGrew}, height=${beforeHeight}→${afterHeight}`);

    // Report progress to popup
    chrome.runtime.sendMessage({
      type: 'SCRAPE_PROGRESS',
      scrollCount,
      itemCount: currentCount,
      status: 'scrolling',
      pageType,
      pageId
    });

    // Only stop after enough evidence that we're truly done
    if (scrollCount >= 5 && noNewItemsCount >= MAX_NO_NEW_ITEMS && !pageGrew) {
      LOG('Stop: no new items for 15 scrolls and page stopped growing');
      break;
    }
  }

  // Done
  isScrolling = false;
  const finalStats = await chrome.runtime.sendMessage({ type: 'GET_STATS' });
  LOG(`Complete: ${finalStats?.totalItems || 0} total videos, ${scrollCount} scrolls`);

  chrome.runtime.sendMessage({
    type: 'SET_STATE',
    isScraping: false,
    pageUrl: location.href,
    pageType
  });

  chrome.runtime.sendMessage({
    type: 'SCRAPE_COMPLETE',
    scrollCount,
    itemCount: finalStats?.totalItems || 0,
    status: 'complete'
  });
}

function stopAutoScroll() {
  stopRequested = true;
}

// --- Message listener (from popup) ---

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  switch (msg.type) {
    case 'START_SCRAPING':
      startAutoScroll();
      sendResponse({ started: true, pageType: detectPageType(location.href) });
      return false;

    case 'STOP_SCRAPING':
      stopAutoScroll();
      sendResponse({ stopped: true });
      return false;

    case 'GET_PAGE_INFO':
      sendResponse({
        pageType: detectPageType(location.href),
        pageId: getPageIdentifier(location.href),
        url: location.href,
        isScrolling
      });
      return false;

    default:
      return false;
  }
});

// --- SPA navigation detection ---
let lastUrl = location.href;
setInterval(() => {
  if (location.href !== lastUrl) {
    lastUrl = location.href;
    isScrolling = false;
    stopRequested = true;
    mutationObserverActive = false;
    LOG('SPA navigation detected, reset state');
  }
}, 1000);
