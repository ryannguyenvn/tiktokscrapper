// ============================================================
// Google Apps Script - TikTok Link Scraper Sheet Sync
//
// SETUP:
// 1. Open your Google Sheet
// 2. Go to Extensions > Apps Script
// 3. Paste this entire code
// 4. Click Deploy > New deployment > Web app
//    - Execute as: Me
//    - Who has access: Anyone
// 5. Copy the Web App URL and paste into the extension popup
// ============================================================

const SHEET_NAME = 'TikTok Videos';
const HEADERS = ['ID', 'URL', 'Caption', 'Views', 'Likes', 'Comments', 'Shares', 'DatePosted', 'Author', 'ScrapedAt', 'Source', 'SyncedAt'];

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents);
    const items = payload.items || [];

    if (items.length === 0) {
      return buildResponse({ success: true, added: 0, duplicates: 0, total: 0 });
    }

    const sheet = getOrCreateSheet();
    const existingIds = getExistingIds(sheet);

    let added = 0;
    let duplicates = 0;
    const now = new Date().toISOString();

    for (const item of items) {
      if (!item.id) continue;

      if (existingIds.has(String(item.id))) {
        duplicates++;
        continue;
      }

      sheet.appendRow([
        String(item.id),
        item.url || '',
        item.caption || '',
        item.views || 0,
        item.likes || 0,
        item.comments || 0,
        item.shares || 0,
        item.datePosted ? new Date(item.datePosted * 1000).toISOString() : '',
        item.authorName || '',
        item.scrapedAt ? new Date(item.scrapedAt).toISOString() : '',
        item.source || '',
        now
      ]);

      existingIds.add(String(item.id));
      added++;
    }

    const total = sheet.getLastRow() - 1; // minus header

    return buildResponse({ success: true, added, duplicates, total });
  } catch (error) {
    return buildResponse({ success: false, error: error.message });
  }
}

function doGet(e) {
  try {
    const action = e.parameter.action;

    if (action === 'stats') {
      const sheet = getOrCreateSheet();
      const total = Math.max(0, sheet.getLastRow() - 1);
      return buildResponse({ success: true, total });
    }

    if (action === 'ids') {
      const sheet = getOrCreateSheet();
      const ids = getExistingIds(sheet);
      return buildResponse({ success: true, ids: Array.from(ids) });
    }

    return buildResponse({ success: true, message: 'TikTok Link Scraper API ready' });
  } catch (error) {
    return buildResponse({ success: false, error: error.message });
  }
}

function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);

  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }

  return sheet;
}

function getExistingIds(sheet) {
  const ids = new Set();
  const lastRow = sheet.getLastRow();

  if (lastRow <= 1) return ids; // only header

  const idColumn = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (const row of idColumn) {
    if (row[0]) ids.add(String(row[0]));
  }

  return ids;
}

function buildResponse(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
