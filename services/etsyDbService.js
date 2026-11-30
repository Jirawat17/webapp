const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DB_PATH = process.env.ETSY_DB_PATH || path.join(__dirname, '..', 'data', 'etsy.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS etsy_tokens (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    shop_id TEXT,
    access_token TEXT,
    refresh_token TEXT,
    expires_at INTEGER,
    scope TEXT
  );

  CREATE TABLE IF NOT EXISTS etsy_orders (
    receipt_id TEXT PRIMARY KEY,
    shop_id TEXT,
    buyer_email TEXT,
    buyer_name TEXT,
    status TEXT,
    total_price TEXT,
    currency_code TEXT,
    created_ts INTEGER,
    raw_json TEXT,
    synced_at INTEGER DEFAULT (unixepoch()),
    internal_order_id TEXT
  );

  CREATE TABLE IF NOT EXISTS etsy_listings (
    listing_id TEXT PRIMARY KEY,
    title TEXT,
    price TEXT,
    currency_code TEXT,
    quantity INTEGER,
    state TEXT,
    raw_json TEXT,
    synced_at INTEGER DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    secret TEXT DEFAULT '',
    events TEXT DEFAULT 'order.created,order.status_changed',
    active INTEGER DEFAULT 1,
    created_at INTEGER DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS api_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    permissions TEXT DEFAULT 'read',
    active INTEGER DEFAULT 1,
    created_at INTEGER DEFAULT (unixepoch()),
    last_used_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS pkce_state (
    state TEXT PRIMARY KEY,
    code_verifier TEXT NOT NULL,
    created_at INTEGER DEFAULT (unixepoch())
  );

  CREATE INDEX IF NOT EXISTS idx_orders_synced_at ON etsy_orders(synced_at DESC);
  CREATE INDEX IF NOT EXISTS idx_orders_created_ts ON etsy_orders(created_ts);
  CREATE INDEX IF NOT EXISTS idx_listings_state ON etsy_listings(state);
`);

// Tokens
function layToken() {
  return db.prepare('SELECT * FROM etsy_tokens WHERE id = 1').get();
}
function luuToken({ shop_id, access_token, refresh_token, expires_at, scope }) {
  db.prepare(`
    INSERT INTO etsy_tokens (id, shop_id, access_token, refresh_token, expires_at, scope)
    VALUES (1, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET shop_id=excluded.shop_id, access_token=excluded.access_token,
      refresh_token=excluded.refresh_token, expires_at=excluded.expires_at, scope=excluded.scope
  `).run(shop_id, access_token, refresh_token, expires_at, scope);
}

// Orders
function upsertOrder(order) {
  db.prepare(`
    INSERT INTO etsy_orders (receipt_id, shop_id, buyer_email, buyer_name, status, total_price, currency_code, created_ts, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(receipt_id) DO UPDATE SET status=excluded.status, raw_json=excluded.raw_json, synced_at=unixepoch()
  `).run(
    String(order.receipt_id),
    String(order.shop_id || ''),
    order.buyer_email || '',
    order.name || '',
    order.status || '',
    String(order.grandtotal?.amount != null ? order.grandtotal.amount : (order.total_price ?? '')),
    order.grandtotal?.currency_code || order.currency_code || '',
    order.created_timestamp || order.created_ts || 0,
    JSON.stringify(order)
  );
}
function layOrder(receiptId) {
  return db.prepare('SELECT * FROM etsy_orders WHERE receipt_id = ?').get(String(receiptId));
}
function layTatCaOrder(limit = 100) {
  return db.prepare('SELECT * FROM etsy_orders ORDER BY synced_at DESC LIMIT ?').all(limit);
}
function demOrder() {
  return db.prepare('SELECT COUNT(*) as n FROM etsy_orders').get().n;
}
function layMaxCreatedTs() {
  return db.prepare('SELECT MAX(created_ts) as ts FROM etsy_orders').get()?.ts || 0;
}

// Listings
function upsertListing(listing) {
  db.prepare(`
    INSERT INTO etsy_listings (listing_id, title, price, currency_code, quantity, state, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(listing_id) DO UPDATE SET title=excluded.title, price=excluded.price,
      quantity=excluded.quantity, state=excluded.state, raw_json=excluded.raw_json, synced_at=unixepoch()
  `).run(
    String(listing.listing_id),
    listing.title || '',
    String(listing.price?.amount != null ? listing.price.amount : ''),
    listing.price?.currency_code || '',
    listing.quantity || 0,
    listing.state || '',
    JSON.stringify(listing)
  );
}
function layTatCaListing(limit = 100) {
  return db.prepare("SELECT * FROM etsy_listings WHERE state = 'active' ORDER BY listing_id LIMIT ?").all(limit);
}
function demListing() {
  return db.prepare("SELECT COUNT(*) as n FROM etsy_listings WHERE state = 'active'").get().n;
}
function demApiKeyHoatDong() {
  return db.prepare('SELECT COUNT(*) as n FROM api_keys WHERE active = 1').get().n;
}

function demWebhook() {
  return db.prepare('SELECT COUNT(*) as n FROM webhook_endpoints WHERE active = 1').get().n;
}

// Webhooks
function layWebhooks() {
  return db.prepare('SELECT id, url, events, active, created_at FROM webhook_endpoints').all();
}
function layWebhooksHoatDong() {
  return db.prepare('SELECT * FROM webhook_endpoints WHERE active = 1').all();
}
function themWebhook(url, secret, events) {
  db.prepare('INSERT INTO webhook_endpoints (url, secret, events) VALUES (?, ?, ?)').run(url, secret, events);
}
function xoaWebhook(id) {
  db.prepare('DELETE FROM webhook_endpoints WHERE id = ?').run(id);
}

// API keys — lưu hash SHA-256, không lưu key gốc
function hashKey(key) {
  return crypto.createHash('sha256').update(key).digest('hex');
}
function taoApiKey(label, permissions = 'read') {
  const key = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO api_keys (key_hash, label, permissions) VALUES (?, ?, ?)').run(hashKey(key), label, permissions);
  return key; // chỉ trả về 1 lần duy nhất
}
function kiemTraApiKey(key) {
  const row = db.prepare('SELECT * FROM api_keys WHERE key_hash = ? AND active = 1').get(hashKey(key));
  if (row) db.prepare('UPDATE api_keys SET last_used_at = unixepoch() WHERE id = ?').run(row.id);
  return row || null;
}
function layApiKeys() {
  return db.prepare('SELECT id, label, permissions, active, created_at, last_used_at FROM api_keys').all();
}
function xoaApiKey(id) {
  db.prepare('UPDATE api_keys SET active = 0 WHERE id = ?').run(id);
}

// PKCE state (OAuth flow)
function luuPkceState(state, codeVerifier) {
  db.prepare('INSERT OR REPLACE INTO pkce_state (state, code_verifier) VALUES (?, ?)').run(state, codeVerifier);
}
function layVaXoaPkceState(state) {
  db.prepare('DELETE FROM pkce_state WHERE created_at < unixepoch() - 600').run();
  const row = db.prepare('DELETE FROM pkce_state WHERE state = ? RETURNING code_verifier').get(state);
  return row ? row.code_verifier : null;
}

module.exports = {
  layToken, luuToken,
  upsertOrder, layOrder, layTatCaOrder, demOrder, layMaxCreatedTs,
  upsertListing, layTatCaListing, demListing, demApiKeyHoatDong,
  demWebhook, layWebhooks, layWebhooksHoatDong, themWebhook, xoaWebhook,
  taoApiKey, kiemTraApiKey, layApiKeys, xoaApiKey,
  luuPkceState, layVaXoaPkceState,
};
