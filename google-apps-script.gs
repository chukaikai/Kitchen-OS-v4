/** @OnlyCurrentDoc */
const SPREADSHEET_ID = '1jDppgUl2RmqnwlmboIjW7p6qJL78njPvkt-wenz758s';
const ALLOWED_STORE_ID = '6603';

function doGet() {
  return json_({ ok: true, service: '6603-inventory-sync' });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    validatePayload_(body);

    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    const target = findTarget_(spreadsheet, body.date);
    const result = writeItems_(target.sheet, target.column, body.items);
    SpreadsheetApp.flush();

    return json_({
      ok: true,
      sheet: target.sheet.getName(),
      column: columnLetter_(target.column),
      written: result.written,
      missing: result.missing,
      conflicts: result.conflicts
    });
  } catch (error) {
    return json_({ ok: false, error: String(error && error.message || error) });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function validatePayload_(body) {
  if (body.action !== 'syncInventory') throw new Error('不支援的操作');
  if (String(body.storeId) !== ALLOWED_STORE_ID) throw new Error('店別不正確');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ''))) throw new Error('日期格式不正確');
  if (!Array.isArray(body.items) || !body.items.length) throw new Error('沒有可寫入的盤點資料');
  if (body.items.length > 150) throw new Error('品項數量超過限制');
  body.items.forEach(function(item) {
    if (!item || typeof item.name !== 'string') throw new Error('品項名稱缺漏');
    if (typeof item.value !== 'number' || !isFinite(item.value) || item.value < 0) throw new Error('盤點數字不正確：' + item.name);
  });
}

function findTarget_(spreadsheet, dateKey) {
  const timeZone = spreadsheet.getSpreadsheetTimeZone() || 'Asia/Taipei';
  const matches = [];
  spreadsheet.getSheets().forEach(function(sheet) {
    if (sheet.getName() !== weekSheetName_(dateKey)) return;
    if (/PAR|sample|範本|修改/i.test(sheet.getName())) return;
    const lastColumn = Math.min(sheet.getLastColumn(), 220);
    if (lastColumn < 1 || sheet.getMaxRows() < 3) return;
    const rows = sheet.getRange(1, 1, 3, lastColumn).getValues();
    for (let column = 1; column <= lastColumn; column++) {
      if (normalize_(rows[2][column - 1]).indexOf('盤點庫存') === -1) continue;
      for (let candidate = Math.max(1, column - 3); candidate <= column; candidate++) {
        if (dateKey_(rows[1][candidate - 1], timeZone) === dateKey) {
          matches.push({ sheet: sheet, column: column });
          break;
        }
      }
    }
  });
  if (!matches.length) throw new Error('找不到 ' + dateKey + ' 對應的盤點庫存欄');
  const visible = matches.filter(function(match) { return !match.sheet.isSheetHidden(); });
  if (visible.length === 1) return visible[0];
  if (matches.length > 1) throw new Error(dateKey + ' 在多個工作表中重複，已停止寫入');
  return matches[0];
}

function writeItems_(sheet, targetColumn, items) {
  const firstRow = 4;
  const lastRow = Math.max(firstRow, sheet.getLastRow());
  const itemNames = sheet.getRange(firstRow, 4, lastRow - firstRow + 1, 1).getDisplayValues();
  const rowMap = {};
  itemNames.forEach(function(row, index) {
    const key = normalize_(row[0]);
    if (!key) return;
    if (!rowMap[key]) rowMap[key] = [];
    rowMap[key].push(firstRow + index);
  });

  const range = sheet.getRange(firstRow, targetColumn, lastRow - firstRow + 1, 1);
  const values = range.getValues();
  const formulas = range.getFormulas();
  const missing = [];
  const conflicts = [];
  let written = 0;

  items.forEach(function(item) {
    const aliases = [item.name].concat(Array.isArray(item.aliases) ? item.aliases : []);
    const rows = [];
    aliases.forEach(function(alias) {
      (rowMap[normalize_(alias)] || []).forEach(function(row) {
        if (rows.indexOf(row) === -1) rows.push(row);
      });
    });
    // 少數表格品名會多一行叫貨備註，或省略包裝尾碼；只在完全沒有
    // 精確結果時使用唯一的前綴配對，避免排序變動後寫錯列。
    if (!rows.length) {
      aliases.forEach(function(alias) {
        const aliasKey = normalize_(alias);
        Object.keys(rowMap).forEach(function(sheetKey) {
          if (sheetKey.indexOf(aliasKey) !== 0 && aliasKey.indexOf(sheetKey) !== 0) return;
          rowMap[sheetKey].forEach(function(row) {
            if (rows.indexOf(row) === -1) rows.push(row);
          });
        });
      });
    }
    if (!rows.length) { missing.push(item.name); return; }
    if (rows.length > 1) { conflicts.push(item.name); return; }
    values[rows[0] - firstRow][0] = Number(item.value);
    formulas[rows[0] - firstRow][0] = '';
    written++;
  });

  const output = values.map(function(row, index) {
    return [formulas[index][0] || row[0]];
  });
  range.setValues(output);
  return { written: written, missing: missing, conflicts: conflicts };
}

function dateKey_(value, timeZone) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value)) {
    return Utilities.formatDate(value, timeZone, 'yyyy-MM-dd');
  }
  const text = String(value || '').trim();
  const full = text.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
  if (full) return full[1] + '-' + pad2_(full[2]) + '-' + pad2_(full[3]);
  return '';
}

function normalize_(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&nbsp;|&#x20;/g, '')
    .replace(/[\s　]/g, '')
    .replace(/[－–—]/g, '-');
}

function pad2_(value) {
  return ('0' + Number(value)).slice(-2);
}

function columnLetter_(column) {
  let result = '';
  while (column > 0) {
    const remainder = (column - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    column = Math.floor((column - 1) / 26);
  }
  return result;
}

function json_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function weekSheetName_(dateKey) {
  const parts = String(dateKey).split('-').map(Number);
  const start = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const delta = (start.getUTCDay() + 5) % 7;
  start.setUTCDate(start.getUTCDate() - delta);
  const end = new Date(start.getTime() + 6 * 86400000);
  return pad2_(start.getUTCMonth() + 1) + pad2_(start.getUTCDate()) + '-' +
    pad2_(end.getUTCMonth() + 1) + pad2_(end.getUTCDate());
}

function testDryRun() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const date = '2026-12-07';
  const target = findTarget_(spreadsheet, date);
  const lastRow = Math.max(4, target.sheet.getLastRow());
  const names = target.sheet.getRange(4, 4, lastRow - 3, 1).getDisplayValues()
    .map(function(row) { return row[0]; })
    .filter(String);
  const result = {
    ok: true,
    mode: 'read-only',
    date: date,
    sheet: target.sheet.getName(),
    column: columnLetter_(target.column),
    itemCount: names.length,
    sampleItems: names.slice(0, 5)
  };
  console.log(JSON.stringify(result));
  return result;
}

function testSameValueWrite() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const date = '2026-12-07';
  const target = findTarget_(spreadsheet, date);
  const lastRow = Math.max(4, target.sheet.getLastRow());
  const values = target.sheet.getRange(4, target.column, lastRow - 3, 1).getValues();
  const formulas = target.sheet.getRange(4, target.column, lastRow - 3, 1).getFormulas();
  const names = target.sheet.getRange(4, 4, lastRow - 3, 1).getDisplayValues();
  for (let index = 0; index < values.length; index++) {
    if (!formulas[index][0] && typeof values[index][0] === 'number' && isFinite(values[index][0])) {
      const cell = target.sheet.getRange(index + 4, target.column);
      const original = values[index][0];
      cell.setValue(original);
      SpreadsheetApp.flush();
      const verified = cell.getValue();
      const result = {
        ok: verified === original,
        mode: 'same-value-write',
        sheet: target.sheet.getName(),
        cell: columnLetter_(target.column) + (index + 4),
        item: names[index][0],
        before: original,
        after: verified
      };
      console.log(JSON.stringify(result));
      return result;
    }
  }
  throw new Error('找不到可安全進行原值回寫測試的數字儲存格');
}
