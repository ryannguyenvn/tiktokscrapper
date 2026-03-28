// ============================================================
// TikTok Link Scraper - Network Interceptor
// Runs in MAIN world at document_start (before TikTok's JS)
// Intercepts both fetch() and XMLHttpRequest
// ============================================================

(function () {
  if (window.__TIKTOK_SCRAPER_INJECTED) return;
  window.__TIKTOK_SCRAPER_INJECTED = true;

  const API_PATTERNS = [
    '/api/post/item_list',
    '/api/search/general/full',
    '/api/search/item/full',
    '/api/search/general/preview',
    '/api/search/channel/full',
    '/api/search/live/full',
    '/api/search/',
    '/api/recommend/item_list',
    '/api/related/item_list',
    '/api/explore/',
    '/api/tiktok/v1/item_list',
  ];

  function matchesApi(url) {
    if (!url) return false;
    return API_PATTERNS.some(pattern => url.includes(pattern));
  }

  function extractItems(data) {
    if (!data || typeof data !== 'object') return [];

    // Try all known item array locations
    const candidates = [
      data.itemList,
      data.item_list,
      data.items,
      data.data,                  // search results: data.data is array of {type, item, common}
      data.data?.items,
      data.data?.itemList,
      data.data?.item_list,
      data.data?.videoList,
    ];

    for (const candidate of candidates) {
      if (Array.isArray(candidate) && candidate.length > 0) {
        return candidate;
      }
    }

    return [];
  }

  function postItems(items, url) {
    if (items.length === 0) return;

    const hasMore = true; // Conservative: let content script decide when to stop
    window.postMessage({
      type: 'TIKTOK_SCRAPER_DATA',
      items: items,
      hasMore: hasMore,
      endpoint: url ? url.split('?')[0] : 'unknown'
    }, '*');
  }

  function tryParseAndPost(text, url) {
    try {
      const data = JSON.parse(text);
      const items = extractItems(data);
      if (items.length > 0) {
        console.log(`[TikTok Scraper] Intercepted ${items.length} items from: ${url.split('?')[0]}`);
        postItems(items, url);
      }
    } catch (e) {
      // Not JSON or parse error - ignore
    }
  }

  // ==================== FETCH INTERCEPTION ====================
  const originalFetch = window.fetch;

  window.fetch = async function (...args) {
    const response = await originalFetch.apply(this, args);

    try {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      if (matchesApi(url)) {
        const clone = response.clone();
        clone.text().then(text => tryParseAndPost(text, url)).catch(() => {});
      }
    } catch (e) { /* ignore */ }

    return response;
  };

  // ==================== XHR INTERCEPTION ====================
  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__tiktok_scraper_url = url;
    return originalXHROpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    const url = this.__tiktok_scraper_url || '';

    if (matchesApi(url)) {
      this.addEventListener('load', function () {
        try {
          if (this.readyState === 4 && this.status === 200) {
            tryParseAndPost(this.responseText, url);
          }
        } catch (e) { /* ignore */ }
      });
    }

    return originalXHRSend.apply(this, args);
  };

  console.log('[TikTok Scraper] Network interceptor active (fetch + XHR), watching:', API_PATTERNS.length, 'patterns');
})();
