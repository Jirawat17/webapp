const crypto = require('crypto');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.EXTERNAL_DB_PATH || path.join(__dirname, '../data/external.db');
let _db;
function db() {
  if (_db) return _db;
  _db = new Database(DB_PATH);
  _db.pragma('journal_mode = WAL');
  _db.exec(`
    CREATE TABLE IF NOT EXISTS external_api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS don_hang_ngoai (
      stt_key TEXT PRIMARY KEY,
      MA_KHACH_HANG TEXT,
      SO_LUONG INTEGER,
      LOAI TEXT,
      KICH_THUOC TEXT,
      MAU_SAC TEXT,
      VI_TRI_1 TEXT,
      MA_DON_HANG_ORDERID TEXT,
      NGAY_LEN_DON TEXT,
      GHI_CHU TEXT,
      TEN TEXT,
      SDT TEXT,
      DIA_CHI_TEN_DUONG TEXT,
      DIA_CHI_TEN_DUONG_2 TEXT,
      DIA_CHI_TEN_TP TEXT,
      DIA_CHI_BANG TEXT,
      MA_ZIPCODE TEXT,
      DIA_CHI_NUOC TEXT,
      api_key_id INTEGER,
      created_at TEXT NOT NULL
    );
  `);
  try { _db.exec(`ALTER TABLE external_api_keys ADD COLUMN webhook_url TEXT`); } catch {}
  try { _db.exec(`ALTER TABLE external_api_keys ADD COLUMN key_plain TEXT`); } catch {}
  return _db;
}

// ─── API Keys ──────────────────────────────────────────────────────────────

function taoApiKey(label) {
  const plain = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(plain).digest('hex');
  db().prepare(
    'INSERT INTO external_api_keys (label, key_hash, key_plain, created_at) VALUES (?, ?, ?, ?)'
  ).run(label, hash, plain, new Date().toISOString());
  return plain;
}

function kiemTraApiKey(plain) {
  const hash = crypto.createHash('sha256').update(plain).digest('hex');
  const row = db().prepare('SELECT * FROM external_api_keys WHERE key_hash = ? AND active = 1').get(hash);
  if (!row) return null;
  db().prepare('UPDATE external_api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
  return row;
}

function layApiKeys() {
  return db().prepare('SELECT id, label, active, created_at, last_used_at, webhook_url, key_plain FROM external_api_keys ORDER BY id DESC').all();
}

function datWebhookUrl(id, url) {
  const { changes } = db().prepare('UPDATE external_api_keys SET webhook_url = ? WHERE id = ? AND active = 1').run(url || null, id);
  return changes > 0;
}

function layWebhookUrlCuaDon(sttKey) {
  const row = db().prepare(
    'SELECT k.webhook_url FROM don_hang_ngoai d JOIN external_api_keys k ON k.id = d.api_key_id WHERE d.stt_key = ?'
  ).get(sttKey);
  return row ? row.webhook_url : null;
}

function xoaApiKey(id) {
  const { changes } = db().prepare('UPDATE external_api_keys SET active = 0 WHERE id = ?').run(id);
  return changes > 0;
}
function xoayApiKey(id) {
  const plain = require('crypto').randomBytes(32).toString('hex');
  const hash = require('crypto').createHash('sha256').update(plain).digest('hex');
  const { changes } = db().prepare('UPDATE external_api_keys SET key_hash = ?, key_plain = ?, active = 1 WHERE id = ?').run(hash, plain, id);
  return changes > 0 ? plain : null;
}
function suaLabelApiKey(id, label) {
  const { changes } = db().prepare('UPDATE external_api_keys SET label = ? WHERE id = ?').run(label, id);
  return changes > 0;
}
function khoiPhucApiKey(id) {
  const { changes } = db().prepare('UPDATE external_api_keys SET active = 1 WHERE id = ?').run(id);
  return changes > 0;
}
function xoaHanApiKey(id) {
  const { changes } = db().prepare('DELETE FROM external_api_keys WHERE id = ?').run(id);
  return changes > 0;
}

// ─── Orders ────────────────────────────────────────────────────────────────

const TRUONG_DON = [
  'MA_KHACH_HANG', 'SO_LUONG', 'LOAI', 'KICH_THUOC', 'MAU_SAC', 'VI_TRI_1',
  'MA_DON_HANG_ORDERID', 'NGAY_LEN_DON', 'GHI_CHU',
  'TEN', 'SDT', 'DIA_CHI_TEN_DUONG', 'DIA_CHI_TEN_DUONG_2',
  'DIA_CHI_TEN_TP', 'DIA_CHI_BANG', 'MA_ZIPCODE', 'DIA_CHI_NUOC',
];

function taoSttKey() {
  return 'EXT' + crypto.randomBytes(4).toString('hex').toUpperCase();
}

function taoOrder(truong, apiKeyId, sttKeyNguoi) {
  const sttKey = sttKeyNguoi || taoSttKey();
  const cols = ['stt_key', 'api_key_id', 'created_at', ...TRUONG_DON];
  const vals = [sttKey, apiKeyId, new Date().toISOString(), ...TRUONG_DON.map(f => truong[f] ?? null)];
  db().prepare(
    `INSERT INTO don_hang_ngoai (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
  ).run(...vals);
  return sttKey;
}

function layOrder(sttKey) {
  return db().prepare('SELECT * FROM don_hang_ngoai WHERE stt_key = ?').get(sttKey) || null;
}

// Trả mảng các row ở định dạng giống Sheet row để orderService.getAll() gộp vào.
function layTatCaDonHangNgoai() {
  const rows = db().prepare('SELECT * FROM don_hang_ngoai').all();
  return rows.map(r => ({
    STT_Key: r.stt_key,
    MA_KHACH_HANG: r.MA_KHACH_HANG || '',
    SO_LUONG: r.SO_LUONG ? String(r.SO_LUONG) : '',
    LOAI: r.LOAI || '',
    KICH_THUOC: r.KICH_THUOC || '',
    MAU_SAC: r.MAU_SAC || '',
    VI_TRI_1: r.VI_TRI_1 || '',
    MA_DON_HANG_ORDERID: r.MA_DON_HANG_ORDERID || '',
    NGAY_LEN_DON: r.NGAY_LEN_DON || r.created_at?.slice(0, 10) || '',
    GHI_CHU: r.GHI_CHU || '',
    TEN: r.TEN || '',
    SDT: r.SDT || '',
    DIA_CHI_TEN_DUONG: r.DIA_CHI_TEN_DUONG || '',
    DIA_CHI_TEN_DUONG_2: r.DIA_CHI_TEN_DUONG_2 || '',
    DIA_CHI_TEN_TP: r.DIA_CHI_TEN_TP || '',
    DIA_CHI_BANG: r.DIA_CHI_BANG || '',
    MA_ZIPCODE: r.MA_ZIPCODE || '',
    DIA_CHI_NUOC: r.DIA_CHI_NUOC || 'United States',
    _NGUON_NGOAI: 'API', // marker — không phải cột Sheet thật, dùng để UI biết đây là đơn ngoài
  }));
}

module.exports = { taoApiKey, kiemTraApiKey, layApiKeys, xoaApiKey, xoayApiKey, suaLabelApiKey, khoiPhucApiKey, xoaHanApiKey, datWebhookUrl, layWebhookUrlCuaDon, taoOrder, layOrder, layTatCaDonHangNgoai };
