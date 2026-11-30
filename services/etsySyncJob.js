const crypto = require('crypto');
const etsyDb = require('./etsyDbService');
const etsyApi = require('./etsyApiService');

let lastOrderSyncTs = 0;
let started = false;
let syncing = false;
let syncingCatalog = false;

async function syncOrders() {
  if (syncing) return;
  syncing = true;
  try {
    const orders = await etsyApi.layDonHangMoi(lastOrderSyncTs || undefined);
    const prevTs = lastOrderSyncTs;

    const newOrders = prevTs ? orders.filter(o => o.created_timestamp > prevTs) : orders;
    if (!newOrders.length) { lastOrderSyncTs = Math.floor(Date.now() / 1000); return; }

    newOrders.forEach(o => etsyDb.upsertOrder(o));
    lastOrderSyncTs = Math.floor(Date.now() / 1000);
    console.log(`[Etsy] ${newOrders.length} đơn hàng mới`);
    await guiWebhook('order.created', newOrders);
  } catch (err) {
    console.error('[Etsy] Lỗi sync đơn:', err.message);
  } finally {
    syncing = false;
  }
}

async function syncCatalog() {
  if (syncingCatalog) return;
  syncingCatalog = true;
  try {
    const listings = await etsyApi.laySanPhamDangBan();
    listings.forEach(l => etsyDb.upsertListing(l));
    console.log(`[Etsy] ${listings.length} sản phẩm catalog`);
  } catch (err) {
    console.error('[Etsy] Lỗi sync catalog:', err.message);
  } finally {
    syncingCatalog = false;
  }
}

async function guiWebhook(event, data) {
  const endpoints = etsyDb.layWebhooksHoatDong().filter(e => e.events.split(',').includes(event));
  if (!endpoints.length) return;

  const payload = JSON.stringify({ event, data, timestamp: Date.now() });
  await Promise.allSettled(endpoints.map(async ep => {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (ep.secret) headers['X-Webhook-Signature'] = crypto.createHmac('sha256', ep.secret).update(payload).digest('hex');
      const res = await fetch(ep.url, { method: 'POST', headers, body: payload, signal: AbortSignal.timeout(10000) });
      if (!res.ok) console.error(`[Etsy Webhook] ${ep.url} → ${res.status}`);
    } catch (err) {
      console.error(`[Etsy Webhook] ${ep.url}:`, err.message);
    }
  }));
}

function batDauLichEtsy() {
  if (started) return;
  if (!etsyDb.layToken()) {
    console.log('[Etsy] Chưa authorize — sync sẽ bắt đầu sau khi kết nối Etsy');
    return;
  }
  started = true;
  // Khởi tạo từ DB (restart) hoặc từ now() (lần đầu kết nối) để không bắn webhook cho orders cũ
  if (!lastOrderSyncTs) lastOrderSyncTs = etsyDb.layMaxCreatedTs() || Math.floor(Date.now() / 1000);
  syncOrders();
  setInterval(syncOrders, 5 * 60 * 1000).unref();
  syncCatalog();
  setInterval(syncCatalog, 24 * 60 * 60 * 1000).unref();
  console.log('[Etsy] Sync job đã khởi động (orders mỗi 5 phút, catalog mỗi 24 giờ)');
}

module.exports = { batDauLichEtsy, syncOrders, syncCatalog, guiWebhook };
