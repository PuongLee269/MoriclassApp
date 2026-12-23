/*
 * MORI Admin: Apps Script độc lập, chỉ chủ lớp dùng.
 * Cấu hình trong Script Properties (không ghi vào mã):
 *   SPREADSHEET_ID  ID Trang tính nhận đăng ký
 *   OWNER_EMAIL     email tài khoản chủ lớp, duy nhất được đọc và ghi
 * Không có API công khai. Mọi hàm đọc và ghi đều kiểm tra chủ lớp ở phía máy chủ.
 * App chỉ ghi cột I đến M của một dòng, xác định theo id. Không đụng cột A đến H và N đến P.
 * Cột N đến P của DangKy chỉ đọc, thiếu vẫn chạy.
 * Tab Workshop (A đến H) và CaiDat (tài khoản nhận tiền) do chủ lớp sửa ngay trong app; không có xóa.
 * Thư xác nhận chỉ gửi khi chủ lớp bấm nút, tới email đọc từ Trang tính.
 */
var HEADERS = ['id', 'createdAt', 'name', 'phone', 'email', 'workshop', 'preferredContact', 'message', 'status', 'note', 'contactLog', 'confirmedAt', 'updatedAt'];
var EXTRA_HEADERS = ['intent', 'amount', 'paidClaimedAt']; // cột N đến P, website ghi
var SHEET_NAME = 'DangKy';
var WORKSHOP_SHEET_NAME = 'Workshop';
var WORKSHOP_HEADERS = ['code', 'title', 'schedule', 'price', 'capacity', 'open', 'description', 'location'];
var WORKSHOP_CODE_PATTERN = /^[A-Za-z0-9_-]{1,20}$/;
var RESERVED_CODE = 'f2'; // form F2 cũ
var TITLE_MAX = 200;
var DESCRIPTION_MAX = 2000;
var LOCATION_MAX = 200;
var BANK_SHEET_NAME = 'CaiDat';
var BANK_KEYS = { name: 'bank_name', account: 'bank_account', holder: 'bank_holder' };
var BANK_ACCOUNT_PATTERN = /^[0-9A-Za-z .-]{1,34}$/;
var BANK_TEXT_MAX = 100;
var EMAIL_PATTERN = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/; // đúng một địa chỉ
var SENT_MARK = 'Đã gửi thư xác nhận';
var SENT_PATTERN = /^(\d{4}-\d\d-\d\d \d\d:\d\d \| )?Đã gửi thư xác nhận/m;
var LOG_RESERVE = 600; // chừa chỗ cho dòng đổi trạng thái và dòng đã gửi thư
var SENDER_NAME = 'ME.MORI Class';
var STATUSES = ['new', 'contacted', 'confirmed', 'cancelled'];
var STATUS_LABEL = { new: 'Mới', contacted: 'Đang tư vấn', confirmed: 'Đã xác nhận', cancelled: 'Đã hủy' };
var TZ = 'Asia/Ho_Chi_Minh';
var FIRST_APP_COL = 9; // cột I
var APP_COLS = 5; // I đến M
var NOTE_MAX = 2000;
var LOG_ENTRY_MAX = 1000;
var LOG_CELL_MAX = 45000; // ô Trang tính tối đa 50.000 ký tự
var LOCK_WAIT_MS = 15000;
var ID_PATTERN = /^DK\d{4,}$/;

function doGet() {
  if (!currentUser_().allowed) {
    return HtmlService.createHtmlOutput(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>MORI Admin</title><p style="font:16px system-ui;padding:24px">Bạn không có quyền truy cập ứng dụng này.</p>');
  }
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('MORI Admin')
    .setFaviconUrl('https://moriclass.com/assets/mori-admin-icon.png')
    .addMetaTag('mobile-web-app-capable', 'yes')
    .addMetaTag('apple-mobile-web-app-capable', 'yes')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Tải toàn bộ đăng ký. Chỉ đọc. */
function apiLoad() {
  var user = currentUser_();
  if (!user.allowed) return fail_('forbidden');
  try {
    var book = openBook_();
    var sheet = openSheet_(book);
    return { ok: true, data: { rows: readAllRows_(sheet), workshops: readWorkshops_(book), bank: readBank_(book), user: user.email, loadedAt: nowIso_(), sheetName: SHEET_NAME } };
  } catch (err) {
    return failFrom_(err, 'apiLoad');
  }
}

/**
 * Cập nhật một đăng ký.
 * payload: { id, expectedUpdatedAt, status?, note?, logEntry? }
 */
function apiUpdate(payload) {
  var user = currentUser_();
  if (!user.allowed) return fail_('forbidden');
  var req = validateUpdate_(payload);
  if (!req) return fail_('invalid');

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (_) {
    return fail_('busy');
  }
  try {
    var sheet = openSheet_(openBook_());
    var rowNumber = findRowNumber_(sheet, req.id);
    if (!rowNumber) return fail_('not_found');

    var before = readRow_(sheet, rowNumber);
    if (before.id !== req.id) return fail_('not_found'); // dòng đã dịch chuyển giữa hai lần đọc
    if (before.updatedAt !== req.expectedUpdatedAt) return { ok: false, error: 'conflict', row: before };

    var next = applyChanges_(before, req);
    if (!next) return { ok: true, unchanged: true, row: before };
    if (next.error) return fail_(next.error);

    var after = writeApp_(sheet, rowNumber, before, next);
    return after ? { ok: true, row: after } : fail_('verify_failed');
  } catch (err) {
    return failFrom_(err, 'apiUpdate');
  } finally {
    lock.releaseLock();
  }
}

/**
 * Đặt "confirmed" rồi gửi thư xác nhận tới email trong Trang tính.
 * payload: { id, expectedUpdatedAt, resend? }. Đã gửi rồi thì chỉ gửi lại khi resend === true.
 * Nội dung và người nhận đều lấy từ Trang tính, không nhận từ trình duyệt.
 */
function apiSendConfirmation(payload) {
  var user = currentUser_();
  if (!user.allowed) return fail_('forbidden');
  if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string' || !ID_PATTERN.test(payload.id) ||
      typeof payload.expectedUpdatedAt !== 'string' || payload.expectedUpdatedAt.length > 40) return fail_('invalid');

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (_) {
    return fail_('busy');
  }
  try {
    var book = openBook_();
    var sheet = openSheet_(book);
    var rowNumber = findRowNumber_(sheet, payload.id);
    if (!rowNumber) return fail_('not_found');

    var before = readRow_(sheet, rowNumber);
    if (before.id !== payload.id) return fail_('not_found');
    if (before.updatedAt !== payload.expectedUpdatedAt) return { ok: false, error: 'conflict', row: before };
    if (before.status === 'cancelled') return { ok: false, error: 'cancelled_row', row: before };
    var email = before.email.trim();
    if (email.length > 254 || !EMAIL_PATTERN.test(email)) return { ok: false, error: 'no_email', row: before };
    if (SENT_PATTERN.test(before.contactLog) && payload.resend !== true) return { ok: false, error: 'already_sent', row: before };
    if (before.contactLog.length + LOG_RESERVE > LOG_CELL_MAX) return fail_('log_full');

    var mail = buildMail_(before, readWorkshops_(book));
    var current = before;
    if (before.status !== 'confirmed') {
      current = writeApp_(sheet, rowNumber, before, applyChanges_(before, { status: 'confirmed' }));
      if (!current) return fail_('verify_failed');
    }

    try {
      MailApp.sendEmail({ to: email, subject: mail.subject, body: mail.body, name: SENDER_NAME });
    } catch (_) {
      console.error('apiSendConfirmation: send failed'); // không ghi nội dung lỗi, có thể chứa email
      return { ok: false, error: 'mail_failed', row: current };
    }

    // Thư đã đi: từ đây mọi lỗi phải báo là "đã gửi nhưng chưa ghi" để chủ lớp không gửi lại nhầm.
    try {
      var after = writeApp_(sheet, rowNumber, current, applyChanges_(current, { logEntry: SENT_MARK + ' đến ' + email }));
      if (after) return { ok: true, row: after, sentTo: email };
    } catch (_) {
      console.error('apiSendConfirmation: log write failed');
    }
    return { ok: false, error: 'sent_not_logged', row: current };
  } catch (err) {
    return failFrom_(err, 'apiSendConfirmation');
  } finally {
    lock.releaseLock();
  }
}

/**
 * Thêm hoặc sửa một workshop. Không có xóa, không đổi mã.
 * payload: { mode: 'create'|'update', code, title, schedule, price, capacity, open, description, location, expectedVersion? }
 * expectedVersion là bản trình duyệt đã đọc; khác bản hiện tại thì báo xung đột, không ghi.
 */
function apiSaveWorkshop(payload) {
  var user = currentUser_();
  if (!user.allowed) return fail_('forbidden');
  var req = validateWorkshop_(payload);
  if (!req) return fail_('invalid');
  if (req.open && !req.title) return fail_('need_title');
  if (req.mode === 'create' && req.code.toLowerCase() === RESERVED_CODE) return fail_('code_reserved');

  return locked_('apiSaveWorkshop', function () {
    var book = openBook_();
    var sheet = openWorkshopSheet_(book);
    var last = sheet.getLastRow();
    var codes = last < 2 ? [] : sheet.getRange(2, 1, last - 1, 1).getDisplayValues().map(function (r) { return String(r[0]).trim(); });
    var values = [req.code, req.title, req.schedule, req.price, req.capacity, req.open ? 'yes' : 'no', req.description, req.location];

    if (req.mode === 'create') {
      var taken = codes.some(function (c) { return c.toLowerCase() === req.code.toLowerCase(); });
      if (taken) return fail_('code_taken');
      if (!writeText_(sheet, last + 1, 1, values)) return fail_('verify_failed');
      return { ok: true, workshops: readWorkshops_(book) };
    }

    var index = codes.indexOf(req.code);
    if (index < 0) return fail_('ws_not_found');
    if (codes.lastIndexOf(req.code) !== index) return fail_('ws_duplicate');
    var current = readWorkshops_(book).filter(function (w) { return w.code === req.code; })[0];
    if (!current) return fail_('ws_not_found');
    if (current.version !== req.expectedVersion) return { ok: false, error: 'ws_conflict', workshops: readWorkshops_(book) };

    // Chỉ ghi ô thật sự đổi: ô app không hiểu (ví dụ giá ghi bằng chữ) được giữ nguyên.
    var changed = 0;
    for (var i = 1; i < WORKSHOP_HEADERS.length; i++) {
      var key = WORKSHOP_HEADERS[i];
      var same = key === 'open' ? req.open === current.open : values[i] === current[key];
      if (same) continue;
      if (!writeText_(sheet, index + 2, i + 1, [values[i]])) return fail_('verify_failed');
      changed++;
    }
    return { ok: true, unchanged: !changed, workshops: readWorkshops_(book) };
  });
}

/**
 * Lưu tài khoản nhận tiền vào tab CaiDat (cột A khóa, cột B giá trị).
 * payload: { name, account, holder, expected: { name, account, holder } }
 */
function apiSaveBank(payload) {
  var user = currentUser_();
  if (!user.allowed) return fail_('forbidden');
  var req = validateBank_(payload);
  if (!req) return fail_('invalid');

  return locked_('apiSaveBank', function () {
    var book = openBook_();
    var sheet = book.getSheetByName(BANK_SHEET_NAME) || book.insertSheet(BANK_SHEET_NAME);
    var found = findBankRows_(sheet);
    var current = readBank_(book);
    var fields = Object.keys(BANK_KEYS);
    if (fields.some(function (f) { return current[f] !== req.expected[f]; })) return { ok: false, error: 'bank_conflict', bank: current };

    for (var i = 0; i < fields.length; i++) {
      var key = BANK_KEYS[fields[i]];
      var row = found[key];
      if (!row) {
        row = sheet.getLastRow() + 1;
        if (!writeText_(sheet, row, 1, [key])) return fail_('verify_failed');
      }
      if (!writeText_(sheet, row, 2, [req[fields[i]]])) return fail_('verify_failed');
    }
    return { ok: true, bank: readBank_(book) };
  });
}

function locked_(where, work) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (_) {
    return fail_('busy');
  }
  try {
    return work();
  } catch (err) {
    return failFrom_(err, where);
  } finally {
    lock.releaseLock();
  }
}

/** Ghi các ô liền nhau dạng văn bản thuần, đọc lại xác nhận đúng giá trị và không ô nào thành công thức. */
function writeText_(sheet, rowNumber, column, values) {
  var target = sheet.getRange(rowNumber, column, 1, values.length);
  target.setNumberFormat('@');
  target.setValues([values.map(function (value) {
    return /^[=']/.test(value) ? "'" + value : value;
  })]);
  SpreadsheetApp.flush();
  var shown = target.getDisplayValues()[0];
  var formulas = target.getFormulas()[0];
  var ok = values.every(function (value, i) { return shown[i] === value && !formulas[i]; });
  if (!ok) console.error('write verification failed');
  return ok;
}

/** Mở tab Workshop để ghi: tạo tab hoặc tiêu đề còn thiếu, dừng nếu tiêu đề lạ. */
function openWorkshopSheet_(book) {
  var sheet = book.getSheetByName(WORKSHOP_SHEET_NAME) || book.insertSheet(WORKSHOP_SHEET_NAME);
  var missingColumns = WORKSHOP_HEADERS.length - sheet.getMaxColumns();
  if (missingColumns > 0) sheet.insertColumnsAfter(sheet.getMaxColumns(), missingColumns);
  var last = sheet.getLastRow();
  var cells = last ? sheet.getRange(1, 1, last, WORKSHOP_HEADERS.length).getDisplayValues() : [];
  var missing = [];
  WORKSHOP_HEADERS.forEach(function (header, i) {
    var found = cells.length ? String(cells[0][i]).trim() : '';
    if (found === header) return;
    var empty = cells.every(function (row) { return String(row[i]).trim() === ''; });
    if (found || !empty) throw coded_('ws_schema');
    missing.push(i);
  });
  missing.forEach(function (i) {
    if (!writeText_(sheet, 1, i + 1, [WORKSHOP_HEADERS[i]])) throw coded_('ws_schema');
  });
  return sheet;
}

/** Số dòng của từng khóa ngân hàng trong CaiDat. Khóa lặp lại: dừng, vì không rõ website đọc dòng nào. */
function findBankRows_(sheet) {
  var last = sheet.getLastRow();
  var found = {};
  if (!last) return found;
  var keys = Object.keys(BANK_KEYS).map(function (f) { return BANK_KEYS[f]; });
  sheet.getRange(1, 1, last, 1).getDisplayValues().forEach(function (row, i) {
    var key = String(row[0]).trim();
    if (keys.indexOf(key) < 0) return;
    if (found[key]) throw coded_('bank_schema');
    found[key] = i + 1;
  });
  return found;
}

function readBank_(book) {
  var bank = { name: '', account: '', holder: '' };
  try {
    var sheet = book.getSheetByName(BANK_SHEET_NAME);
    if (!sheet || !sheet.getLastRow()) return bank;
    var shown = sheet.getRange(1, 1, sheet.getLastRow(), 2).getDisplayValues();
    shown.forEach(function (row) {
      Object.keys(BANK_KEYS).forEach(function (f) {
        if (String(row[0]).trim() === BANK_KEYS[f]) bank[f] = String(row[1]).trim();
      });
    });
  } catch (err) {
    console.error('readBank failed: ' + (err && err.message ? err.message : 'unknown'));
  }
  return bank;
}

function validateWorkshop_(p) {
  if (!p || typeof p !== 'object') return null;
  if (p.mode !== 'create' && p.mode !== 'update') return null;
  if (typeof p.code !== 'string' || !WORKSHOP_CODE_PATTERN.test(p.code)) return null;
  if (typeof p.open !== 'boolean') return null;
  var req = { mode: p.mode, code: p.code, open: p.open };
  var limits = { title: TITLE_MAX, schedule: TITLE_MAX, description: DESCRIPTION_MAX, location: LOCATION_MAX };
  var names = Object.keys(limits);
  for (var i = 0; i < names.length; i++) {
    var text = cleanText_(p[names[i]], names[i] === 'description');
    if (text === null || text.length > limits[names[i]]) return null;
    req[names[i]] = text;
  }
  if (typeof p.price !== 'string' || !/^\d{0,12}$/.test(p.price)) return null;
  if (typeof p.capacity !== 'string' || !/^\d{0,6}$/.test(p.capacity)) return null;
  req.price = p.price;
  req.capacity = p.capacity;
  if (p.mode === 'update') {
    if (typeof p.expectedVersion !== 'string') return null;
    req.expectedVersion = p.expectedVersion;
  }
  return req;
}

function validateBank_(p) {
  if (!p || typeof p !== 'object' || !p.expected || typeof p.expected !== 'object') return null;
  var req = { expected: p.expected };
  var fields = Object.keys(BANK_KEYS);
  for (var i = 0; i < fields.length; i++) {
    var text = cleanText_(p[fields[i]], false);
    if (!text || text.length > BANK_TEXT_MAX || typeof p.expected[fields[i]] !== 'string') return null;
    req[fields[i]] = text;
  }
  return BANK_ACCOUNT_PATTERN.test(req.account) ? req : null;
}

/** Ghi I đến M rồi đọc lại. Trả về dòng mới, hoặc null nếu đọc lại không khớp. */
function writeApp_(sheet, rowNumber, before, next) {
  var target = sheet.getRange(rowNumber, FIRST_APP_COL, 1, APP_COLS);
  target.setNumberFormat('@');
  var values = [next.status, next.note, next.contactLog, next.confirmedAt, next.updatedAt];
  // setValues vẫn phân tích dấu '=' trong ô có định dạng văn bản.
  target.setValues([values.map(function (value) {
    return /^[=']/.test(value) ? "'" + value : value;
  })]);
  SpreadsheetApp.flush();

  var after = readRow_(sheet, rowNumber);
  if (!verifyWrite_(before, after, next, target)) {
    console.error('write verification failed');
    return null;
  }
  return after;
}

/** Thư văn bản thuần: tên, workshop, lịch, địa điểm, số tiền. */
function buildMail_(row, workshops) {
  var found = workshops.filter(function (w) { return w.code === row.workshop; })[0];
  var title = (found && found.title) || (row.workshop === 'F2' ? 'Lớp F2' : row.workshop) || 'lớp học';
  var amount = row.amount || (found && found.price) || '';
  var oneLine = function (s) { return String(s).replace(/[\u0000-\u001F\u007F]+/g, ' ').trim(); };
  var lines = [
    'Chào ' + (oneLine(row.name).slice(0, 100) || 'bạn') + ',',
    '',
    'ME.MORI Class xác nhận đăng ký của bạn.',
    '',
    'Workshop: ' + oneLine(title),
    'Lịch học: ' + (oneLine((found && found.schedule) || '') || 'ME.MORI sẽ báo bạn sau')
  ];
  var location = oneLine((found && found.location) || '');
  if (location) lines.push('Địa điểm: ' + location);
  if (amount) lines.push('Số tiền: ' + String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' đ');
  lines.push('', 'Nếu cần hỗ trợ, bạn trả lời thư này nhé.', '', 'ME.MORI Class', 'https://moriclass.com');
  return { subject: 'Xác nhận đăng ký: ' + oneLine(title), body: lines.join('\n') };
}

/* ---------- Xác thực ---------- */

function currentUser_() {
  var owner = String(PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL') || '').trim().toLowerCase();
  var email = '';
  try {
    email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  } catch (_) {
    email = '';
  }
  return { email: email, allowed: !!owner && !!email && email === owner }; // thiếu cấu hình hoặc không rõ người dùng: từ chối
}

/* ---------- Trang tính ---------- */

function openBook_() {
  var id = String(PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || '').trim();
  if (!id) throw coded_('not_configured');
  return SpreadsheetApp.openById(id);
}

function openSheet_(book) {
  var sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) throw coded_('no_sheet');
  if (sheet.getLastColumn() < HEADERS.length) throw coded_('schema');
  var header = sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0];
  for (var i = 0; i < HEADERS.length; i++) {
    if (header[i] !== HEADERS[i]) throw coded_('schema');
  }
  return sheet;
}

function readAllRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var header = readHeader_(sheet);
  var range = sheet.getRange(2, 1, last - 1, header.length);
  var values = range.getValues();
  var shown = range.getDisplayValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var row = toRow_(values[i], shown[i], header);
    if (row.id) rows.push(row);
  }
  return rows;
}

/** Tiêu đề A đến M, thêm N đến P nếu Trang tính có. */
function readHeader_(sheet) {
  var width = Math.max(HEADERS.length, Math.min(sheet.getLastColumn(), HEADERS.length + EXTRA_HEADERS.length));
  return sheet.getRange(1, 1, 1, width).getValues()[0];
}

function readRow_(sheet, rowNumber) {
  var header = readHeader_(sheet);
  var range = sheet.getRange(rowNumber, 1, 1, header.length);
  return toRow_(range.getValues()[0], range.getDisplayValues()[0], header);
}

function findRowNumber_(sheet, id) {
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var ids = sheet.getRange(2, 1, last - 1, 1).getDisplayValues();
  for (var i = 0; i < ids.length; i++) {
    if (ids[i][0] === id) return i + 2;
  }
  return 0;
}

/** Chuẩn hóa mọi ô thành chuỗi. Ô ngày được đổi về ISO +07:00, ô văn bản giữ nguyên (không mất số 0 đầu). */
function toRow_(values, shown, header) {
  var row = {};
  for (var i = 0; i < HEADERS.length; i++) row[HEADERS[i]] = cellText_(values[i], shown[i]);
  for (var j = 0; j < EXTRA_HEADERS.length; j++) {
    var col = HEADERS.length + j;
    var present = header[col] === EXTRA_HEADERS[j]; // thiếu cột hoặc khác tiêu đề: coi như trống
    var name = EXTRA_HEADERS[j];
    row[name] = !present ? '' : name === 'amount' ? money_(values[col], shown[col]) : cellText_(values[col], shown[col]);
  }
  return row;
}

function cellText_(value, shown) {
  if (Object.prototype.toString.call(value) === '[object Date]') return formatIso_(value);
  return String(shown === undefined ? '' : shown);
}

/** Số tiền VND thành chuỗi chữ số; đọc được cả "990.000". Không hiểu được thì để trống. */
function money_(value, shown) {
  if (typeof value === 'number') return value > 0 && isFinite(value) ? String(Math.round(value)) : '';
  var text = String(shown === undefined ? '' : shown).replace(/\s|đ|vnđ|vnd/gi, '');
  return /^(\d+|\d{1,3}([.,]\d{3})+)$/.test(text) ? text.replace(/[.,]/g, '') : '';
}

/** Đọc tab Workshop. Thiếu tab, thiếu cột code hoặc lỗi đọc: trả danh sách rỗng, app vẫn chạy. */
function readWorkshops_(book) {
  try {
    var sheet = book.getSheetByName(WORKSHOP_SHEET_NAME);
    if (!sheet || sheet.getLastRow() < 2) return [];
    var range = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn());
    var values = range.getValues();
    var shown = range.getDisplayValues();
    var col = {};
    WORKSHOP_HEADERS.forEach(function (h) { col[h] = shown[0].indexOf(h); });
    if (col.code < 0) return [];
    var list = [];
    for (var i = 1; i < values.length; i++) {
      var text = function (h) { return col[h] < 0 ? '' : String(shown[i][col[h]]).trim(); };
      var num = function (h) { return col[h] < 0 ? '' : money_(values[i][col[h]], shown[i][col[h]]); };
      if (!WORKSHOP_CODE_PATTERN.test(text('code'))) continue;
      list.push({ code: text('code'), title: text('title'), schedule: text('schedule'), price: num('price'), capacity: num('capacity'), open: text('open').toLowerCase() === 'yes', description: text('description'), location: text('location'),
        version: JSON.stringify(WORKSHOP_HEADERS.map(function (h) { return col[h] < 0 ? '' : String(shown[i][col[h]]); })) });
    }
    return list;
  } catch (err) {
    console.error('readWorkshops failed: ' + (err && err.message ? err.message : 'unknown'));
    return [];
  }
}

/* ---------- Thay đổi ---------- */

function validateUpdate_(p) {
  if (!p || typeof p !== 'object') return null;
  if (typeof p.id !== 'string' || !ID_PATTERN.test(p.id)) return null;
  if (typeof p.expectedUpdatedAt !== 'string' || p.expectedUpdatedAt.length > 40) return null;
  var req = { id: p.id, expectedUpdatedAt: p.expectedUpdatedAt };
  if (p.status !== undefined) {
    if (STATUSES.indexOf(p.status) < 0) return null;
    req.status = p.status;
  }
  if (p.note !== undefined) {
    var note = cleanText_(p.note, true);
    if (note === null || note.length > NOTE_MAX) return null;
    req.note = note;
  }
  if (p.logEntry !== undefined) {
    var entry = cleanText_(p.logEntry, false);
    if (entry === null || entry.length > LOG_ENTRY_MAX) return null;
    if (entry) req.logEntry = entry;
  }
  if (req.status === undefined && req.note === undefined && req.logEntry === undefined) return null;
  return req;
}

/** Bỏ ký tự điều khiển. Nhật ký: gộp xuống dòng để mỗi mục luôn là một dòng. */
function cleanText_(value, keepNewlines) {
  if (typeof value !== 'string') return null;
  var text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return keepNewlines ? text : text.replace(/\s*\n+\s*/g, ' / ');
}

/** Trả về giá trị I đến M mới, null nếu không có gì đổi, hoặc {error}. */
function applyChanges_(before, req) {
  var now = new Date();
  var stamp = Utilities.formatDate(now, TZ, 'yyyy-MM-dd HH:mm');
  var next = { status: before.status, note: before.note, contactLog: before.contactLog, confirmedAt: before.confirmedAt, updatedAt: formatIso_(now) };
  var lines = [];
  var changed = false;

  if (req.status !== undefined && req.status !== before.status) {
    lines.push('Trạng thái: ' + (STATUS_LABEL[before.status] || before.status || '(trống)') + ' → ' + STATUS_LABEL[req.status]);
    next.status = req.status;
    if (req.status === 'confirmed') next.confirmedAt = next.updatedAt;
    changed = true;
  }
  if (req.note !== undefined && req.note !== before.note) {
    next.note = req.note;
    changed = true;
  }
  if (req.logEntry) {
    lines.push(req.logEntry);
    changed = true;
  }
  if (!changed) return null;

  for (var i = 0; i < lines.length; i++) {
    var line = stamp + ' | ' + lines[i];
    if ((next.contactLog + '\n' + line).length > LOG_CELL_MAX) return { error: 'log_full' };
    next.contactLog = next.contactLog ? next.contactLog + '\n' + line : line; // chỉ nối thêm, không chuyển đổi dữ liệu cũ
  }
  return next;
}

/** Đọc lại sau khi ghi: A đến H không đổi, I đến M đúng giá trị định ghi, không ô nào thành công thức. */
function verifyWrite_(before, after, next, target) {
  for (var i = 0; i < FIRST_APP_COL - 1; i++) {
    if (before[HEADERS[i]] !== after[HEADERS[i]]) return false;
  }
  var expected = [next.status, next.note, next.contactLog, next.confirmedAt, next.updatedAt];
  for (var j = 0; j < APP_COLS; j++) {
    if (after[HEADERS[FIRST_APP_COL - 1 + j]] !== expected[j]) return false;
  }
  var formulas = target.getFormulas()[0];
  for (var k = 0; k < formulas.length; k++) {
    if (formulas[k]) return false;
  }
  return true;
}

/* ---------- Tiện ích ---------- */

function formatIso_(date) {
  return Utilities.formatDate(date, TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function nowIso_() {
  return formatIso_(new Date());
}

function fail_(code) {
  return { ok: false, error: code };
}

function coded_(code) {
  var err = new Error(code);
  err.code = code;
  return err;
}

function failFrom_(err, where) {
  var known = ['not_configured', 'no_sheet', 'schema', 'ws_schema', 'bank_schema'];
  if (err && known.indexOf(err.code) >= 0) return fail_(err.code);
  console.error(where + ' failed: ' + (err && err.message ? err.message : 'unknown'));
  return fail_('server_error');
}
