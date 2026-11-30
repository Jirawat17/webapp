const express = require('express');
const router = express.Router();
const { requireExactRole } = require('../middleware/auth');
const etsyDb = require('../services/etsyDbService');
const etsyApi = require('../services/etsyApiService');
const { batDauLichEtsy, syncOrders, syncCatalog } = require('../services/etsySyncJob');

function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// =====================================================================
// Internal routes — CHỈ superadmin
// =====================================================================

// Bắt đầu OAuth: redirect sang Etsy
router.get('/auth/start', requireExactRole('superadmin'), (req, res) => {
  try {
    res.redirect(etsyApi.taoUrlDangKy());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// OAuth callback từ Etsy
router.get('/auth/callback', async (req, res) => {
  const { code, state, error } = req.query;
  if (error) return res.status(400).send(`<h2>Lỗi OAuth Etsy</h2><p>${escHtml(error)}</p>`);
  if (!code || !state) return res.status(400).send('<h2>Thiếu code hoặc state</h2>');

  try {
    const result = await etsyApi.doiCodeLayToken(code, state);
    if (!result.shop_id) {
      console.error('[Etsy] OAuth thành công nhưng không lấy được shop_id — sync sẽ không hoạt động');
    }
    batDauLichEtsy();
    const shopWarning = result.shop_id
      ? `<p>Shop ID: <strong>${escHtml(result.shop_id)}</strong></p>`
      : `<p style="color:red"><strong>Cảnh báo:</strong> Không lấy được Shop ID — đơn hàng sẽ không được đồng bộ. Hãy vào Etsy Developer và kiểm tra lại quyền truy cập.</p>`;
    res.send(`
      <h2>Kết nối Etsy thành công!</h2>
      ${shopWarning}
      <p>Scope: ${escHtml(result.scope)}</p>
      <p><a href="/">Quay về trang chủ</a></p>
    `);
  } catch (err) {
    res.status(400).send(`<h2>Lỗi kết nối</h2><p>${escHtml(err.message)}</p>`);
  }
});

// Trạng thái kết nối + thống kê
router.get('/status', requireExactRole('superadmin'), (req, res) => {
  const token = etsyDb.layToken();
  res.json({
    authorized: !!token,
    shop_id: token?.shop_id || null,
    token_expires_at: token?.expires_at || null,
    order_count: etsyDb.demOrder(),
    listing_count: etsyDb.demListing(),
    webhook_count: etsyDb.demWebhook(),
    api_key_count: etsyDb.demApiKeyHoatDong(),
  });
});

// Đồng bộ thủ công
router.post('/sync-now', requireExactRole('superadmin'), async (req, res) => {
  Promise.allSettled([syncOrders(), syncCatalog()]);
  res.json({ ok: true, message: 'Đang đồng bộ nền' });
});

// API keys
router.get('/api-keys', requireExactRole('superadmin'), (req, res) => {
  res.json(etsyDb.layApiKeys());
});

router.post('/api-keys', requireExactRole('superadmin'), (req, res) => {
  const { label, permissions } = req.body;
  if (!label) return res.status(400).json({ error: 'Thiếu label' });
  if (permissions && !['read', 'write'].includes(permissions)) return res.status(400).json({ error: 'permissions phải là read hoặc write' });
  const key = etsyDb.taoApiKey(label, permissions || 'read');
  res.json({ key, warning: 'Lưu key này ngay — sẽ không hiển thị lại!' });
});

router.delete('/api-keys/:id', requireExactRole('superadmin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID không hợp lệ' });
  etsyDb.xoaApiKey(id);
  res.json({ ok: true });
});

// Webhook endpoints
router.get('/webhooks', requireExactRole('superadmin'), (req, res) => {
  res.json(etsyDb.layWebhooks());
});

router.post('/webhooks', requireExactRole('superadmin'), (req, res) => {
  const { url, secret, events } = req.body;
  if (!url) return res.status(400).json({ error: 'Thiếu URL' });
  // Chặn SSRF: chỉ cho phép HTTPS tới host bên ngoài
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return res.status(400).json({ error: 'Webhook URL phải dùng HTTPS' });
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u.hostname) ||
        u.hostname === '::1' || u.hostname === '0:0:0:0:0:0:0:1')
      return res.status(400).json({ error: 'Webhook URL không được trỏ vào mạng nội bộ' });
  } catch {
    return res.status(400).json({ error: 'URL không hợp lệ' });
  }
  etsyDb.themWebhook(url, secret || '', events || 'order.created,order.status_changed');
  res.json({ ok: true });
});

router.delete('/webhooks/:id', requireExactRole('superadmin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID không hợp lệ' });
  etsyDb.xoaWebhook(id);
  res.json({ ok: true });
});

// =====================================================================
// External API — xác thực bằng API key (header X-API-Key)
// =====================================================================

function requireApiKey(needWrite = false) {
  return (req, res, next) => {
    const key = req.headers['x-api-key'];
    if (!key) return res.status(401).json({ error: 'Thiếu API key (header X-API-Key)' });
    const row = etsyDb.kiemTraApiKey(key);
    if (!row) return res.status(403).json({ error: 'API key không hợp lệ hoặc đã bị thu hồi' });
    if (needWrite && row.permissions !== 'write') return res.status(403).json({ error: 'API key chỉ có quyền read' });
    req.apiKey = row;
    next();
  };
}

// Kiểm tra kết nối
router.get('/external/status', requireApiKey(), (req, res) => {
  res.json({ ok: true, timestamp: Date.now() });
});

// Lấy danh sách đơn hàng đã sync từ Etsy
router.get('/external/orders', requireApiKey(), (req, res) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 500));
  res.json({ orders: etsyDb.layTatCaOrder(limit) });
});

// Lấy chi tiết 1 đơn hàng
router.get('/external/orders/:receiptId', requireApiKey(), (req, res) => {
  const order = etsyDb.layOrder(req.params.receiptId);
  if (!order) return res.status(404).json({ error: 'Không tìm thấy' });
  res.json(order);
});

// Lấy catalog sản phẩm Etsy
router.get('/external/catalog', requireApiKey(), (req, res) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 1000));
  res.json({ listings: etsyDb.layTatCaListing(limit) });
});

// Nhận đơn hàng từ hệ thống ngoài (write key)
router.post('/external/orders', requireApiKey(true), (req, res) => {
  const order = req.body;
  if (!order.receipt_id) return res.status(400).json({ error: 'Thiếu receipt_id' });
  etsyDb.upsertOrder(order);
  res.json({ ok: true });
});

module.exports = router;
