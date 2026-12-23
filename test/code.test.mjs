// Chạy: node --test test/code.test.mjs
// Mô phỏng dịch vụ Google bằng đối tượng giả. Không thay thế việc kiểm tra trên Trang tính thật.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const CODE = fs.readFileSync(path.join(dir, '..', 'apps-script', 'Code.gs'), 'utf8');
const HEADERS = ['id', 'createdAt', 'name', 'phone', 'email', 'workshop', 'preferredContact', 'message', 'status', 'note', 'contactLog', 'confirmedAt', 'updatedAt'];
const OWNER = 'owner@example.com';

/** setValues phân tích dấu '=' ngay cả trong ô có định dạng văn bản. */
function makeSheet(rows, { header = HEADERS } = {}) {
  const cells = new Map();
  const key = (r, c) => `${r}:${c}`;
  const put = (r, c, v) => cells.set(key(r, c), { v, fmt: '', f: '' });
  header.forEach((h, i) => put(1, i + 1, h));
  rows.forEach((row, ri) => row.forEach((v, ci) => put(ri + 2, ci + 1, v)));
  const get = (r, c) => cells.get(key(r, c)) || { v: '', fmt: '', f: '' };
  const show = (cell) => (cell.v instanceof Date ? `D:${cell.v.toISOString()}` : cell.v === null || cell.v === undefined ? '' : String(cell.v));
  const writes = [];
  let lastRow = rows.length + 1;
  let width = header.length;
  const sheet = {
    getLastRow: () => lastRow,
    getLastColumn: () => width,
    getMaxColumns: () => Math.max(width, 26),
    insertColumnsAfter() {},
    getRange(r, c, nr = 1, nc = 1) {
      const grid = (fn) => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => fn(get(r + i, c + j))));
      return {
        getValues: () => grid((x) => x.v),
        getDisplayValues: () => grid(show),
        getFormulas: () => grid((x) => x.f),
        setNumberFormat(fmt) { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) { const x = get(r + i, c + j); cells.set(key(r + i, c + j), { ...x, fmt }); } },
        setValues(vals) {
          writes.push({ r, c, nr, nc });
          vals.forEach((rowVals, i) => rowVals.forEach((v, j) => {
            const x = get(r + i, c + j);
            const isFormula = typeof v === 'string' && v.startsWith('=');
            const isEscaped = typeof v === 'string' && v.startsWith("'");
            cells.set(key(r + i, c + j), { fmt: x.fmt, f: isFormula ? v : '', v: isFormula ? '#EVAL' : isEscaped ? v.slice(1) : v });
          }));
          lastRow = Math.max(lastRow, r + nr - 1);
          width = Math.max(width, c + nc - 1);
        },
      };
    },
  };
  const snapshot = () => JSON.stringify([...cells.entries()]);
  return { sheet, writes, snapshot, cells, get, setLastRow: (n) => { lastRow = n; } };
}

const emptyTab = () => { const s = makeSheet([], { header: [] }); s.setLastRow(0); return s; };

function load({ sheetState, email = OWNER, props, lockFails = false, mutateOnWrite, workshopState, mailFails = false, onSend, tabs = {} } = {}) {
  const mails = [];
  const properties = props || { SPREADSHEET_ID: 'sheet-1', OWNER_EMAIL: OWNER };
  const logs = [];
  const ctx = {
    console: { error: (m) => logs.push(m), log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in properties ? properties[k] : null) }) },
    Session: { getActiveUser: () => ({ getEmail: () => email }) },
    LockService: { getScriptLock: () => ({ waitLock() { if (lockFails) throw new Error('timeout'); }, releaseLock() {} }) },
    SpreadsheetApp: {
      openById: () => ({
        getSheetByName: (n) => (n === 'DangKy' ? sheetState.sheet : n === 'Workshop' && workshopState ? workshopState.sheet : tabs[n] ? tabs[n].sheet : null),
        insertSheet: (n) => { tabs[n] = emptyTab(); return tabs[n].sheet; },
      }),
      flush() {},
    },
    MailApp: { sendEmail(m) { if (mailFails) throw new Error('quota'); mails.push({ ...m }); if (onSend) onSend(); } },
    HtmlService: { createHtmlOutput: (h) => ({ html: h }), createHtmlOutputFromFile: (f) => ({ file: f, setTitle() { return this; }, setFaviconUrl() { return this; }, addMetaTag() { return this; } }) },
    Utilities: {
      formatDate(d, tz, fmt) {
        const p = new Date(d.getTime() + 7 * 3600000).toISOString();
        const [date, time] = p.split('T');
        const hms = time.slice(0, 8);
        if (fmt === 'yyyy-MM-dd HH:mm') return `${date} ${hms.slice(0, 5)}`;
        if (fmt === "yyyy-MM-dd'T'HH:mm:ssXXX") return `${date}T${hms}+07:00`;
        throw new Error('format không hỗ trợ: ' + fmt);
      },
    },
  };
  if (mutateOnWrite) {
    const orig = sheetState.sheet.getRange;
    sheetState.sheet.getRange = (...a) => { const r = orig(...a); const sv = r.setValues; r.setValues = (v) => { mutateOnWrite(); sv(v); }; return r; };
  }
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return { ctx, logs, mails };
}

const reg = (n, over = {}) => ({
  id: `DK000${n}`, createdAt: '2026-11-14T20:41:53+07:00', name: `Học viên ${n}`, phone: `090000000${n}`, email: '', workshop: 'F2',
  preferredContact: 'zalo', message: '', status: 'new', note: '', contactLog: '', confirmedAt: '', updatedAt: '', ...over,
});
const toRow = (o) => HEADERS.map((h) => o[h]);
const fixture = () => makeSheet([toRow(reg(1, { name: '[KIỂM TRA HỆ THỐNG] F2 01' })), toRow(reg(2)), toRow(reg(3, { phone: '0912778004' }))]);

test('từ chối khi người dùng không phải chủ lớp', () => {
  for (const email of ['other@example.com', '', 'OWNER@example.com.evil.com']) {
    const s = fixture();
    const before = s.snapshot();
    const { ctx } = load({ sheetState: s, email });
    assert.deepEqual({ ...ctx.apiLoad() }, { ok: false, error: 'forbidden' });
    assert.equal(ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: '', status: 'contacted' }).error, 'forbidden');
    assert.equal(s.snapshot(), before);
  }
});

test('từ chối khi chưa cấu hình OWNER_EMAIL, kể cả khi email rỗng', () => {
  const s = fixture();
  const { ctx } = load({ sheetState: s, email: '', props: { SPREADSHEET_ID: 'x' } });
  assert.equal(ctx.apiLoad().error, 'forbidden');
});

test('doGet chỉ trả trang giao diện cho chủ lớp', () => {
  const s = fixture();
  assert.match(load({ sheetState: s, email: 'x@y.com' }).ctx.doGet().html, /không có quyền/);
  assert.equal(load({ sheetState: s }).ctx.doGet().file, 'Index');
});

test('đọc đúng dữ liệu, giữ số 0 đầu của điện thoại', () => {
  const s = fixture();
  const { ctx } = load({ sheetState: s });
  const r = ctx.apiLoad();
  assert.equal(r.ok, true);
  assert.equal(r.data.rows.length, 3);
  assert.equal(r.data.rows[2].phone, '0912778004');
  assert.equal(r.data.rows[0].name, '[KIỂM TRA HỆ THỐNG] F2 01');
  assert.equal(typeof r.data.rows[1].phone, 'string');
});

test('ô ngày được đổi về ISO +07:00', () => {
  const s = makeSheet([toRow(reg(1, { createdAt: new Date('2026-11-14T13:41:53Z') }))]);
  const row = load({ sheetState: s }).ctx.apiLoad().data.rows[0];
  assert.equal(row.createdAt, '2026-11-14T20:41:53+07:00');
});

test('báo lỗi khi tiêu đề sai hoặc thiếu cấu hình', () => {
  const bad = makeSheet([], { header: [...HEADERS.slice(0, 12), 'sai'] });
  assert.equal(load({ sheetState: bad }).ctx.apiLoad().error, 'schema');
  assert.equal(load({ sheetState: fixture(), props: { OWNER_EMAIL: OWNER } }).ctx.apiLoad().error, 'not_configured');
});

test('Trang tính không có dữ liệu trả về danh sách rỗng', () => {
  const r = load({ sheetState: makeSheet([]) }).ctx.apiLoad();
  assert.equal(r.ok, true);
  assert.equal(r.data.rows.length, 0);
});

test('đi qua new → contacted → confirmed → cancelled, A đến H không đổi', () => {
  const s = fixture();
  const { ctx } = load({ sheetState: s });
  const snapAH = (n) => HEADERS.slice(0, 8).map((_, i) => s.get(n, i + 1).v);
  const a = snapAH(3);
  let row = ctx.apiLoad().data.rows[1];
  for (const status of ['contacted', 'confirmed', 'cancelled']) {
    const r = ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: row.updatedAt, status });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.row.status, status);
    assert.match(r.row.updatedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/);
    row = r.row;
  }
  assert.match(row.confirmedAt, /\+07:00$/);
  assert.equal(row.contactLog.split('\n').length, 3);
  assert.match(row.contactLog, /Mới → Đang tư vấn/);
  assert.deepEqual(snapAH(3), a);
});

test('chỉ ghi vào cột I đến M của đúng một dòng, không động dòng khác', () => {
  const s = fixture();
  const { ctx } = load({ sheetState: s });
  const others = [2, 4].map((n) => JSON.stringify(HEADERS.map((_, i) => s.get(n, i + 1))));
  const row = ctx.apiLoad().data.rows[1];
  ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: row.updatedAt, note: 'Gọi lại chiều nay', logEntry: 'Đã gọi, hẹn 17h' });
  assert.equal(s.writes.length, 1);
  assert.deepEqual(s.writes[0], { r: 3, c: 9, nr: 1, nc: 5 });
  assert.deepEqual([2, 4].map((n) => JSON.stringify(HEADERS.map((_, i) => s.get(n, i + 1)))), others);
  assert.equal(s.get(1, 1).v, 'id');
});

test('xác định dòng theo id, kể cả khi thứ tự dòng đổi', () => {
  const s = makeSheet([toRow(reg(3)), toRow(reg(2)), toRow(reg(1))]);
  const { ctx } = load({ sheetState: s });
  const r = ctx.apiUpdate({ id: 'DK0001', expectedUpdatedAt: '', status: 'contacted' });
  assert.equal(r.ok, true);
  assert.equal(s.get(4, 9).v, 'contacted');
  assert.equal(s.get(2, 9).v, 'new');
  assert.equal(ctx.apiUpdate({ id: 'DK0999', expectedUpdatedAt: '', status: 'contacted' }).error, 'not_found');
});

test('phát hiện xung đột giữa hai phiên và không ghi đè', () => {
  const s = fixture();
  const { ctx } = load({ sheetState: s });
  const stale = ctx.apiLoad().data.rows[1];
  assert.equal(ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: stale.updatedAt, note: 'Phiên A' }).ok, true);
  const second = ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: stale.updatedAt, note: 'Phiên B' });
  assert.equal(second.ok, false);
  assert.equal(second.error, 'conflict');
  assert.equal(second.row.note, 'Phiên A');
  assert.equal(s.get(3, 10).v, 'Phiên A');
});

test('báo bận khi không lấy được khóa, không ghi gì', () => {
  const s = fixture();
  const before = s.snapshot();
  const r = load({ sheetState: s, lockFails: true }).ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: '', note: 'x' });
  assert.equal(r.error, 'busy');
  assert.equal(s.snapshot(), before);
});

test('ghi chú bắt đầu bằng = không thành công thức', () => {
  const s = fixture();
  const { ctx } = load({ sheetState: s });
  const r = ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: '', note: '=HYPERLINK("http://evil","x")', logEntry: '=1+1' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.row.note, '=HYPERLINK("http://evil","x")');
  for (let c = 9; c <= 13; c++) assert.equal(s.get(3, c).f, '');
});

test('nhật ký nối thêm vào dữ liệu cũ, không chuyển đổi định dạng cũ', () => {
  const legacy = 'Gọi hôm qua, chưa nghe máy';
  const s = makeSheet([toRow(reg(2, { contactLog: legacy }))]);
  const { ctx } = load({ sheetState: s });
  const r = ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: '', logEntry: 'Đã nhắn Zalo\nhẹn mai' });
  const lines = r.row.contactLog.split('\n');
  assert.equal(lines[0], legacy);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^\d{4}-\d\d-\d\d \d\d:\d\d \| Đã nhắn Zalo \/ hẹn mai$/);
});

test('không có thay đổi thì không ghi', () => {
  const s = fixture();
  const { ctx } = load({ sheetState: s });
  const r = ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: '', status: 'new' });
  assert.equal(r.unchanged, true);
  assert.equal(s.writes.length, 0);
});

test('từ chối đầu vào không hợp lệ', () => {
  const { ctx } = load({ sheetState: fixture() });
  const bad = [
    null, {}, { id: '2', expectedUpdatedAt: '', status: 'new' }, { id: 'DK0002', expectedUpdatedAt: '' },
    { id: 'DK0002', expectedUpdatedAt: '', status: 'paid' }, { id: 'DK0002', expectedUpdatedAt: 5, status: 'new' },
    { id: 'DK0002', expectedUpdatedAt: '', note: 'x'.repeat(2001) }, { id: 'DK0002', expectedUpdatedAt: '', logEntry: 'x'.repeat(1001) },
    { id: 'DK0002', expectedUpdatedAt: '', note: 7 },
  ];
  for (const b of bad) assert.equal(ctx.apiUpdate(b).error, 'invalid', JSON.stringify(b));
});

test('từ chối khi nhật ký quá dài', () => {
  const s = makeSheet([toRow(reg(2, { contactLog: 'x'.repeat(44990) }))]);
  const r = load({ sheetState: s }).ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: '', logEntry: 'thêm một dòng' });
  assert.equal(r.error, 'log_full');
});

test('đọc lại thấy A đến H bị đổi giữa chừng thì báo verify_failed', () => {
  const s = fixture();
  const { ctx, logs } = load({ sheetState: s, mutateOnWrite: () => { s.get(3, 3).v = 'ĐÃ BỊ ĐỔI'; } });
  const r = ctx.apiUpdate({ id: 'DK0002', expectedUpdatedAt: '', note: 'x' });
  assert.equal(r.error, 'verify_failed');
  assert.ok(logs.length > 0);
});

test('nhật ký lỗi không chứa dữ liệu học viên', () => {
  const s = fixture();
  s.sheet.getRange = () => { throw new Error('Service unavailable'); };
  const { ctx, logs } = load({ sheetState: s });
  assert.equal(ctx.apiLoad().error, 'server_error');
  assert.ok(logs.every((l) => !/Học viên|0900/.test(l)));
});

/* ---------- Workshop và thư xác nhận ---------- */

const FULL = [...HEADERS, 'intent', 'amount', 'paidClaimedAt'];
const fullRow = (o) => FULL.map((h) => (h in o ? o[h] : ''));
const workshops = () => makeSheet([['AI-1', 'Video AI', 'Thứ Bảy 09:00', '990.000', 12, 'yes', '']], { header: ['code', 'title', 'schedule', 'price', 'capacity', 'open', 'description'] });
const buyer = (over = {}) => fullRow(reg(2, { workshop: 'AI-1', email: 'hv@example.com', intent: 'register', amount: 890000, paidClaimedAt: '2026-11-15T09:00:00+07:00', ...over }));
const setup = (over = {}, opts = {}) => {
  const s = makeSheet([buyer(over)], { header: FULL });
  return { s, ...load({ sheetState: s, workshopState: workshops(), ...opts }) };
};
const send = (ctx, over = {}) => ctx.apiSendConfirmation({ id: 'DK0002', expectedUpdatedAt: '', ...over });
const appAtoH = (s) => JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 14, 15, 16].map((c) => s.get(2, c).v));

test('đọc cột N đến P và tab Workshop', () => {
  const { ctx } = setup();
  const { data } = ctx.apiLoad();
  assert.equal(data.rows[0].intent, 'register');
  assert.equal(data.rows[0].amount, '890000');
  assert.equal(data.rows[0].paidClaimedAt, '2026-11-15T09:00:00+07:00');
  assert.deepEqual(JSON.parse(JSON.stringify(data.workshops)), [{ code: 'AI-1', title: 'Video AI', schedule: 'Thứ Bảy 09:00', price: '990000', capacity: '12', open: true, description: '', location: '',
    version: JSON.stringify(['AI-1', 'Video AI', 'Thứ Bảy 09:00', '990.000', '12', 'yes', '', '']) }]);
});

test('thiếu cột N đến P và tab Workshop vẫn chạy', () => {
  const { data, ok } = load({ sheetState: fixture() }).ctx.apiLoad();
  assert.equal(ok, true);
  assert.equal(data.rows[0].intent, '');
  assert.equal(data.rows[0].amount, '');
  assert.equal(data.workshops.length, 0);
});

test('gửi thư: đặt confirmed, gửi tới email trong Trang tính, ghi nhật ký, chỉ đổi I đến M', () => {
  const { s, ctx, mails } = setup();
  const before = appAtoH(s);
  const r = send(ctx, { email: 'ke-gian@example.com', amount: 1 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'hv@example.com');
  for (const part of ['Học viên 2', 'Video AI', 'Thứ Bảy 09:00', '890.000 đ']) assert.ok(mails[0].body.includes(part), part);
  assert.equal(r.row.status, 'confirmed');
  assert.match(r.row.contactLog, /Đã gửi thư xác nhận đến hv@example\.com$/);
  assert.equal(appAtoH(s), before);
  assert.ok(s.writes.every((w) => w.c === 9 && w.nc === 5));
});

test('không tự gửi lại, chỉ gửi lại khi resend === true', () => {
  const { ctx, mails } = setup();
  const first = send(ctx);
  const again = send(ctx, { expectedUpdatedAt: first.row.updatedAt });
  assert.equal(again.error, 'already_sent');
  assert.equal(send(ctx, { expectedUpdatedAt: first.row.updatedAt, resend: 'yes' }).error, 'already_sent');
  assert.equal(mails.length, 1);
  assert.equal(send(ctx, { expectedUpdatedAt: first.row.updatedAt, resend: true }).ok, true);
  assert.equal(mails.length, 2);
});

test('gửi lỗi: báo mail_failed và không ghi là đã gửi', () => {
  const { ctx, logs } = setup({}, { mailFails: true });
  const r = send(ctx);
  assert.equal(r.error, 'mail_failed');
  assert.equal(r.row.status, 'confirmed');
  assert.doesNotMatch(r.row.contactLog, /Đã gửi thư/);
  assert.ok(logs.every((l) => !l.includes('hv@example.com')));
});

test('gửi được nhưng không ghi được nhật ký: báo sent_not_logged', () => {
  const s = makeSheet([buyer()], { header: FULL });
  const { ctx, mails } = load({ sheetState: s, onSend: () => { s.sheet.getRange = () => { throw new Error('down'); }; } });
  assert.equal(send(ctx).error, 'sent_not_logged');
  assert.equal(mails.length, 1);
});

test('không gửi khi: không phải chủ lớp, thiếu email, nhiều địa chỉ, đã hủy, xung đột, bận', () => {
  const cases = [
    [{}, { email: 'x@y.com' }, 'forbidden'],
    [{ email: '' }, {}, 'no_email'],
    [{ email: 'a@b.com, c@d.com' }, {}, 'no_email'],
    [{ status: 'cancelled' }, {}, 'cancelled_row'],
    [{ updatedAt: '2026-11-15T10:00:00+07:00' }, {}, 'conflict'],
    [{}, { lockFails: true }, 'busy'],
  ];
  for (const [over, opts, error] of cases) {
    const { s, ctx, mails } = setup(over, opts);
    const before = s.snapshot();
    assert.equal(send(ctx).error, error);
    assert.equal(mails.length, 0);
    assert.equal(s.snapshot(), before);
  }
});

/* ---------- Cài đặt workshop và tài khoản ---------- */

const WS = ['code', 'title', 'schedule', 'price', 'capacity', 'open', 'description', 'location'];
const wsInput = (over = {}) => ({ mode: 'create', code: 'PHIM-1', title: 'Làm phim', schedule: 'CN 09:00', price: '990000', capacity: '12', open: true, description: 'Dòng 1\nDòng 2', location: 'Hà Nội', ...over });
const config = (tabs = {}, opts = {}) => ({ tabs, ...load({ sheetState: fixture(), tabs, ...opts }) });
const cellsOf = (tab, row, n = 8) => Array.from({ length: n }, (_, i) => tab.get(row, i + 1).v);
const listed = (ctx, code) => ctx.apiLoad().data.workshops.find((w) => w.code === code);

test('tạo workshop: tự tạo tab và tiêu đề, ghi văn bản, không đụng DangKy', () => {
  const s = fixture();
  const before = s.snapshot();
  const tabs = {};
  const { ctx } = load({ sheetState: s, tabs });
  const r = ctx.apiSaveWorkshop(wsInput());
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(cellsOf(tabs.Workshop, 1), WS);
  assert.deepEqual(cellsOf(tabs.Workshop, 2), ['PHIM-1', 'Làm phim', 'CN 09:00', '990000', '12', 'yes', 'Dòng 1\nDòng 2', 'Hà Nội']);
  assert.equal(tabs.Workshop.get(2, 4).fmt, '@');
  assert.equal(s.snapshot(), before);
});

test('mã: không trùng (không phân biệt hoa thường), không F2, đúng mẫu; không mở khi thiếu tên', () => {
  const { ctx, tabs } = config();
  assert.equal(ctx.apiSaveWorkshop(wsInput()).ok, true);
  const before = tabs.Workshop.snapshot();
  assert.equal(ctx.apiSaveWorkshop(wsInput({ code: 'phim-1' })).error, 'code_taken');
  for (const code of ['F2', 'f2']) assert.equal(ctx.apiSaveWorkshop(wsInput({ code })).error, 'code_reserved');
  assert.equal(ctx.apiSaveWorkshop(wsInput({ code: 'B', title: '  ' })).error, 'need_title');
  const bad = [{ code: 'có dấu' }, { code: 'A'.repeat(21) }, { price: '-1' }, { price: '1.5' }, { capacity: 'nhiều' }, { price: 5 }, { open: 'yes' },
    { title: 'x'.repeat(201) }, { description: 'x'.repeat(2001) }, { mode: 'delete' }];
  for (const over of bad) assert.equal(ctx.apiSaveWorkshop(wsInput({ code: 'C', ...over })).error, 'invalid', JSON.stringify(over));
  assert.equal(tabs.Workshop.snapshot(), before);
});

test('sửa workshop: chỉ ghi ô đổi của đúng dòng; phát hiện xung đột', () => {
  const tabs = { Workshop: makeSheet([['AI-1', 'Video AI', 'T7', 'Liên hệ', '', 'no', ''], ['B', 'Khác', '', '', '', 'no', '']], { header: WS }) };
  const { ctx } = config(tabs);
  const version = listed(ctx, 'AI-1').version;
  const edit = wsInput({ mode: 'update', code: 'AI-1', title: 'Video AI', schedule: 'CN', price: '', capacity: '', open: true, description: '', location: '', expectedVersion: version });
  const r = ctx.apiSaveWorkshop(edit);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(tabs.Workshop.writes.map((w) => [w.r, w.c]), [[2, 3], [2, 6]]);
  assert.equal(tabs.Workshop.get(2, 4).v, 'Liên hệ');
  assert.equal(ctx.apiSaveWorkshop({ ...edit, title: 'Đè' }).error, 'ws_conflict');
  assert.equal(tabs.Workshop.get(2, 2).v, 'Video AI');
  assert.equal(ctx.apiSaveWorkshop({ ...edit, code: 'ai-1' }).error, 'ws_not_found');
  assert.equal(tabs.Workshop.writes.length, 2);
});

test('giá trị bắt đầu bằng = hoặc \' không thành công thức', () => {
  const { ctx, tabs } = config();
  const r = ctx.apiSaveWorkshop(wsInput({ title: '=1+1', description: "'trích" }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(tabs.Workshop.get(2, 2).f, '');
  assert.equal(listed(ctx, 'PHIM-1').title, '=1+1');
  assert.equal(listed(ctx, 'PHIM-1').description, "'trích");
});

test('tiêu đề lạ thì dừng; tiêu đề thiếu thì bổ sung', () => {
  const odd = { Workshop: makeSheet([], { header: ['mã', 'tên'] }) };
  const before = odd.Workshop.snapshot();
  assert.equal(config(odd).ctx.apiSaveWorkshop(wsInput()).error, 'ws_schema');
  assert.equal(odd.Workshop.snapshot(), before);
  const short = { Workshop: makeSheet([], { header: WS.slice(0, 6) }) };
  assert.equal(config(short).ctx.apiSaveWorkshop(wsInput()).ok, true);
  assert.deepEqual(cellsOf(short.Workshop, 1), WS);
});

test('cài đặt: chỉ chủ lớp, khóa bận thì không ghi', () => {
  for (const [opts, error] of [[{ email: 'x@y.com' }, 'forbidden'], [{ lockFails: true }, 'busy']]) {
    const { ctx, tabs } = config({}, opts);
    assert.equal(ctx.apiSaveWorkshop(wsInput()).error, error);
    assert.equal(ctx.apiSaveBank({ name: 'N', account: '1', holder: 'H', expected: { name: '', account: '', holder: '' } }).error, error);
    assert.deepEqual(Object.keys(tabs), []);
  }
});

test('tài khoản nhận tiền: tạo tab, giữ số 0 đầu, giữ dòng khác, chống xung đột và khóa lặp', () => {
  const empty = { name: '', account: '', holder: '' };
  const bank = { name: 'NH', account: '0012345', holder: 'NGUYEN A' };
  const { ctx, tabs } = config();
  const r = ctx.apiSaveBank({ ...bank, expected: empty });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual({ ...r.bank }, bank);
  assert.equal(tabs.CaiDat.get(2, 2).v, '0012345');
  assert.equal(tabs.CaiDat.get(2, 2).fmt, '@');
  assert.equal(ctx.apiSaveBank({ ...bank, name: 'Khác', expected: empty }).error, 'bank_conflict');
  assert.equal(ctx.apiSaveBank({ ...bank, account: '=1', expected: bank }).error, 'invalid');
  assert.equal(ctx.apiSaveBank({ ...bank, holder: '', expected: bank }).error, 'invalid');
  assert.equal(tabs.CaiDat.get(1, 2).v, 'NH');

  const other = { CaiDat: makeSheet([['bank_account', '1']], { header: ['ghi chú', 'giữ'] }) };
  assert.equal(config(other).ctx.apiSaveBank({ ...bank, expected: { ...empty, account: '1' } }).ok, true);
  assert.deepEqual(cellsOf(other.CaiDat, 1, 2), ['ghi chú', 'giữ']);
  assert.equal(other.CaiDat.get(2, 2).v, '0012345');

  const dup = { CaiDat: makeSheet([['bank_name', 'b']], { header: ['bank_name', 'a'] }) };
  assert.equal(config(dup).ctx.apiSaveBank({ ...bank, expected: { ...empty, name: 'b' } }).error, 'bank_schema');
});

/* ---------- Địa điểm và nút chọn lịch ---------- */

test('tab cũ 7 cột: đọc được, lưu thì thêm tiêu đề location ở cột H, A đến G giữ nguyên', () => {
  const old = ['AI-1', 'Video AI', 'T7', '200000', '', 'no', ''];
  const tabs = { Workshop: makeSheet([old], { header: WS.slice(0, 7) }) };
  const { ctx } = config(tabs);
  const before = listed(ctx, 'AI-1');
  assert.equal(before.location, '');
  const r = ctx.apiSaveWorkshop(wsInput({ mode: 'update', code: 'AI-1', title: 'Video AI', schedule: 'T7', price: '200000', capacity: '', open: false, description: '', location: '=1+1', expectedVersion: before.version }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(cellsOf(tabs.Workshop, 1), WS);
  assert.deepEqual(cellsOf(tabs.Workshop, 2), [...old, '=1+1']);
  assert.equal(tabs.Workshop.get(2, 8).f, '');
});

test('cột H đã có nội dung lạ thì không ghi', () => {
  const tabs = { Workshop: makeSheet([], { header: [...WS.slice(0, 7), 'ghi chú'] }) };
  const before = tabs.Workshop.snapshot();
  assert.equal(config(tabs).ctx.apiSaveWorkshop(wsInput()).error, 'ws_schema');
  assert.equal(tabs.Workshop.snapshot(), before);
});

test('đổi địa điểm ở nơi khác thì báo xung đột; địa điểm quá dài hoặc thiếu bị từ chối', () => {
  const { ctx, tabs } = config();
  assert.equal(ctx.apiSaveWorkshop(wsInput()).ok, true);
  const version = listed(ctx, 'PHIM-1').version;
  tabs.Workshop.get(2, 8).v = 'Nơi khác';
  assert.equal(ctx.apiSaveWorkshop(wsInput({ mode: 'update', expectedVersion: version })).error, 'ws_conflict');
  for (const location of ['x'.repeat(201), undefined]) assert.equal(ctx.apiSaveWorkshop(wsInput({ code: 'C', location })).error, 'invalid');
});

test('thư xác nhận có địa điểm', () => {
  const sheet = makeSheet([['AI-1', 'Video AI', 'Tối Thứ 7', '990000', '', 'yes', '', '44 Triều Khúc']], { header: WS });
  const { ctx, mails } = setup({}, { workshopState: sheet });
  assert.equal(send(ctx).ok, true);
  assert.ok(mails[0].body.includes('Địa điểm: 44 Triều Khúc'));
});

test('lịch nhiều buổi: sinh, tách, nối, không trùng, giữ mục gõ tay cũ', () => {
  const html = fs.readFileSync(path.join(dir, '..', 'apps-script', 'Index.html'), 'utf8');
  const ctx = vm.createContext({});
  vm.runInContext(html.split('/* schedule:start */')[1].split('/* schedule:end */')[0], ctx);
  assert.equal(ctx.buildSchedule(['Tối'], ['Chủ nhật', 'Thứ 7']), 'Tối Thứ 7, Chủ nhật');
  assert.equal(ctx.buildSchedule(['Tối', 'Chiều'], ['Thứ 4']), 'Chiều, tối Thứ 4');
  let items = ctx.addSchedule(ctx.splitSchedule(''), { sessions: ['Tối'], days: ['Thứ 2'] });
  items = ctx.addSchedule(items, { sessions: ['Chiều'], days: ['Thứ 3'] });
  assert.equal(items.join('; '), 'Tối Thứ 2; Chiều Thứ 3');
  assert.equal(ctx.addSchedule(items, { sessions: ['Tối'], days: ['Thứ 2'] }).join('; '), 'Tối Thứ 2; Chiều Thứ 3');
  for (const pick of [{ sessions: ['Tối'], days: [] }, { sessions: [], days: ['Thứ 2'] }]) assert.equal(ctx.addSchedule(items, pick).length, 2);
  for (const text of ['', 'Thứ Bảy 09:00, 16/01', 'Tối thứ Ba;thứ Năm', 'Tối Thứ 2; khai giảng 16/01']) assert.equal(ctx.splitSchedule(text).join('; '), text);
  assert.equal(ctx.splitSchedule('Tối Thứ 2; khai giảng 16/01').length, 2);
});
