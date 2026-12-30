/** @OnlyCurrentDoc */
const SPREADSHEET_ID = '1jDppgUl2RmqnwlmboIjW7p6qJL78njPvkt-wenz758s';
const ALLOWED_STORE_ID = '6603';

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    if (params.action === 'getSyncReceipt') {
      if (String(params.storeId) !== ALLOWED_STORE_ID || !validRequestId_(params.requestId)) throw new Error('回執識別不正確');
      const receipt = CacheService.getScriptCache().get('syncReceipt:' + params.requestId);
      return output_(receipt ? JSON.parse(receipt) : {requestId:params.requestId,state:'pending'}, params.callback);
    }
    if (params.action !== 'getArrivals') {
      return output_({ ok: true, service: '6603-inventory-sync' }, params.callback);
    }
    if (String(params.storeId) !== ALLOWED_STORE_ID) throw new Error('店別不正確');
    const date = String(params.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期格式不正確');

    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    const target = findArrivalTarget_(spreadsheet, date);
    const result = readArrivalItems_(target.sheet, target.column);
    return output_({
      ok: true,
      date: date,
      sheet: target.sheet.getName(),
      column: columnLetter_(target.column),
      source: 'ordered-arrival',
      items: result.items
    }, params.callback);
  } catch (error) {
    return output_({ ok: false, error: String(error && error.message || error) }, e && e.parameter && e.parameter.callback);
  }
}

function validRequestId_(id) { return /^[A-Za-z0-9_-]{8,100}$/.test(String(id || '')); }

function doPost(e) {
  const lock = LockService.getScriptLock();
  let body = {}, receipt;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    validatePayload_(body);
    lock.waitLock(10000);
    const properties = PropertiesService.getScriptProperties();
    const revisionKey = 'inv2:' + body.date + ':' + body.station;
    const previous = JSON.parse(properties.getProperty(revisionKey) || 'null');
    const fingerprint = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(body.items)));
    if (previous && body.revision < previous.revision) throw new Error('舊版次已拒絕，請重新讀取最新 Kitchen OS 數字');
    if (previous && body.revision === previous.revision && fingerprint !== previous.fingerprint) throw new Error('相同版次的資料不同，停止回寫，請主管確認');

    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    const target = findTarget_(spreadsheet, body.date);
    // Validate every requested cell before changing any; don't overwrite
    // formulas, ambiguous names, unmatched items or the same cell twice.
    const plan = planItems_(target.sheet, target.column, body.items);
    if (plan.missing.length || plan.conflicts.length) throw new Error('找不到或重複對應品項：' + plan.missing.concat(plan.conflicts).join('、'));
    // Fence the newest attempted revision before any write. Even after a
    // partial interruption, a delayed older request cannot overwrite it.
    properties.setProperty(revisionKey, JSON.stringify({revision:body.revision,fingerprint}));
    const result = writeItems_(target.sheet, target.column, plan);
    receipt = {ok:true,verified:true,sheet:target.sheet.getName(),column:columnLetter_(target.column),written:result.written};
  } catch (error) {
    receipt = {ok:false,verified:false,error:String(error && error.message || error)};
  } finally {
    receipt = Object.assign(receipt || {ok:false,verified:false}, {requestId:body.requestId,date:body.date,station:body.station,revision:body.revision,state:'done'});
    try { if (validRequestId_(body.requestId)) CacheService.getScriptCache().put('syncReceipt:' + body.requestId, JSON.stringify(receipt), 600); } catch (ignore) {}
    try { lock.releaseLock(); } catch (ignore) {}
  }
  return json_(receipt);
}

function validatePayload_(body) {
  if (body.action !== 'syncInventory' || body.protocol !== 2) throw new Error('請更新至 V64.11 盤點頁面後重試');
  if (String(body.storeId) !== ALLOWED_STORE_ID) throw new Error('店別不正確');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ''))) throw new Error('日期格式不正確');
  const st = {cold:'冷台',pizza:'PIZZA',s1:'S1',s2:'S2'}[body.station];
  if (!st || !validRequestId_(body.requestId) || !Number.isSafeInteger(body.revision) || body.revision < 0) throw new Error('工作站或版本識別不正確');
  if (!Array.isArray(body.items) || body.items.length > 150) throw new Error('品項數量不正確');
  body.items.forEach(function(item) {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || item.station !== st) throw new Error('品項名稱或工作站不正確');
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
        // A delivery date can be just three columns before the inventory
        // column (e.g. H2 = 12/30, K3 = 12/29 inventory). Only the
        // estimate/date anchor or the inventory header itself identifies a count.
        const heading = normalize_(rows[2][candidate - 1]);
        if (heading !== '預估' && heading !== '盤點庫存') continue;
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
  if (matches.length > 1) throw new Error(dateKey + ' 有多個盤點庫存欄，已停止寫入');
  return matches[0];
}

function findArrivalTarget_(spreadsheet, dateKey) {
  const timeZone = spreadsheet.getSpreadsheetTimeZone() || 'Asia/Taipei';
  const preferredNames = [weekSheetName_(dateKey), weekSheetName_(shiftDateKey_(dateKey, -7))];
  for (let index = 0; index < preferredNames.length; index++) {
    const sheet = spreadsheet.getSheetByName(preferredNames[index]);
    if (!sheet || /PAR|sample|範本|修改/i.test(sheet.getName())) continue;
    const lastColumn = Math.min(sheet.getLastColumn(), 220);
    if (lastColumn < 1 || sheet.getMaxRows() < 3) continue;
    const headers = sheet.getRange(1, 1, 3, lastColumn).getValues();
    const matches = [];
    for (let column = 1; column <= lastColumn; column++) {
      if (normalize_(headers[2][column - 1]) !== normalize_('到貨日')) continue;
      if (dateKey_(headers[1][column - 1], timeZone) === dateKey) matches.push(column);
    }
    if (matches.length > 1) throw new Error(dateKey + ' 在「' + sheet.getName() + '」有多個到貨欄，已停止讀取');
    if (matches.length === 1) return { sheet: sheet, column: matches[0] };
  }
  throw new Error('找不到 ' + dateKey + ' 對應的到貨日欄');
}

function readArrivalItems_(sheet, targetColumn) {
  const firstRow = 4;
  const lastRow = Math.max(firstRow, sheet.getLastRow());
  const names = sheet.getRange(firstRow, 4, lastRow - firstRow + 1, 1).getDisplayValues();
  const values = sheet.getRange(firstRow, targetColumn, lastRow - firstRow + 1, 1).getValues();
  const items = [];
  for (let index = 0; index < names.length; index++) {
    const name = String(names[index][0] || '').trim();
    const value = values[index][0];
    if (!name || typeof value !== 'number' || !isFinite(value) || value < 0) continue;
    items.push({ name: name, value: Number(value) });
  }
  return { items: items };
}

function planItems_(sheet, targetColumn, items) {
  const firstRow = 4;
  const lastRow = Math.max(firstRow, sheet.getLastRow());
  const itemNames = sheet.getRange(firstRow, 4, lastRow-firstRow+1, 1).getDisplayValues();
  const rowMap = Object.create(null);
  itemNames.forEach(function(row,index) {
    const key=normalize_(row[0]);if(!key)return;
    (rowMap[key]||(rowMap[key]=[])).push(firstRow+index);
  });
  const formulas=sheet.getRange(firstRow,targetColumn,lastRow-firstRow+1,1).getFormulas();
  const missing=[],conflicts=[],writes=[],used=new Set();
  items.forEach(function(item){
    const aliases=[item.name].concat(Array.isArray(item.aliases)?item.aliases:[]).map(normalize_).filter(Boolean);
    const rows=new Set();
    aliases.forEach(alias=>(rowMap[alias]||[]).forEach(row=>rows.add(row)));
    if(!rows.size)aliases.forEach(alias=>Object.keys(rowMap).forEach(key=>{
      if(key.indexOf(alias)===0||alias.indexOf(key)===0)rowMap[key].forEach(row=>rows.add(row));
    }));
    if(!rows.size){missing.push(item.name);return}
    const row=Array.from(rows)[0];
    if(rows.size!==1||used.has(row)||formulas[row-firstRow][0]){conflicts.push(item.name);return}
    used.add(row);writes.push({row,value:item.value,name:item.name});
  });
  return {writes,missing,conflicts};
}

function writeItems_(sheet, targetColumn, plan) {
  // Write only matched cells. Previously the entire column was overwritten,
  // including unrelated stations and any concurrent edits.
  plan.writes.forEach(item=>sheet.getRange(item.row,targetColumn).setValue(item.value));
  SpreadsheetApp.flush();
  const mismatches=plan.writes.filter(item=>sheet.getRange(item.row,targetColumn).getValue()!==item.value);
  if(mismatches.length)throw new Error('回填反查不一致：'+mismatches.map(item=>item.name).join('、'));
  return {written:plan.writes.length};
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

function output_(payload, callback) {
  const callbackName = String(callback || '');
  if (/^[A-Za-z_$][0-9A-Za-z_$]*$/.test(callbackName)) {
    return ContentService.createTextOutput(callbackName + '(' + JSON.stringify(payload) + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return json_(payload);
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

function shiftDateKey_(dateKey, days) {
  const parts = String(dateKey).split('-').map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return Utilities.formatDate(date, 'UTC', 'yyyy-MM-dd');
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

function testReadArrivals() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const date = '2026-12-09';
  const target = findArrivalTarget_(spreadsheet, date);
  const result = readArrivalItems_(target.sheet, target.column);
  const output = {
    ok: true,
    mode: 'read-only-arrivals',
    date: date,
    sheet: target.sheet.getName(),
    column: columnLetter_(target.column),
    itemCount: result.items.length,
    nonZero: result.items.filter(function(item) { return item.value > 0; }).slice(0, 8)
  };
  console.log(JSON.stringify(output));
  return output;
}

// Read-only production diagnostic: no inventory or order data is modified.
function testCrossWeekInventoryTarget() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  const dates = ['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-01', '2027-01-04'];
  const result = dates.map(function(date) {
    const target = findTarget_(spreadsheet, date);
    return {date: date, sheet: target.sheet.getName(), column: columnLetter_(target.column)};
  });
  console.log(JSON.stringify(result));
  return result;
}
