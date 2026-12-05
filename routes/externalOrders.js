const express = require('express');
const router = express.Router();
const { requireExactRole } = require('../middleware/auth');
const externalDb = require('../services/externalOrderDbService');
const orderService = require('../services/orderService');
const { ghiLog } = require('../services/logService');

// ─── Xác thực bằng API key (header X-API-Key) ─────────────────────────────

function requireApiKey() {
  return (req, res, next) => {
    const key = req.headers['x-api-key'];
    if (!key) return res.status(401).json({ error: 'Thiếu API key (header X-API-Key)' });
    const row = externalDb.kiemTraApiKey(key);
    if (!row) return res.status(403).json({ error: 'API key không hợp lệ hoặc đã bị thu hồi' });
    req.apiKey = row;
    next();
  };
}

// ─── Rate limiting: 60 req/phút mỗi API key (sliding window in-memory) ─────
// ponytail: global Map, đủ cho số lượng API key nhỏ (<100) trên 1 process
const _hits = new Map();
const RL_MAX = 60, RL_WIN = 60_000;
function requireRateLimit() {
  return (req, res, next) => {
    const id = req.apiKey.id;
    const now = Date.now();
    const arr = (_hits.get(id) || []).filter(t => now - t < RL_WIN);
    if (arr.length >= RL_MAX) return res.status(429).json({ error: 'Rate limit: tối đa 60 request/phút mỗi API key' });
    arr.push(now);
    _hits.set(id, arr);
    next();
  };
}

// ─── Superadmin: quản lý API keys ─────────────────────────────────────────

router.get('/api-keys', requireExactRole('superadmin'), (req, res) => {
  res.json(externalDb.layApiKeys());
});

router.post('/api-keys', requireExactRole('superadmin'), (req, res) => {
  const { label } = req.body;
  if (!label || !String(label).trim()) return res.status(400).json({ error: 'Thiếu label' });
  const key = externalDb.taoApiKey(String(label).trim());
  res.json({ key, warning: 'Lưu key này ngay — sẽ không hiển thị lại!' });
});

router.delete('/api-keys/:id', requireExactRole('superadmin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID không hợp lệ' });
  if (!externalDb.xoaApiKey(id)) return res.status(404).json({ error: 'Không tìm thấy API key' });
  res.json({ ok: true });
});

router.put('/api-keys/:id/label', requireExactRole('superadmin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID không hợp lệ' });
  const label = req.body.label ? String(req.body.label).trim() : '';
  if (!label) return res.status(400).json({ error: 'Tên team không được để trống' });
  if (!externalDb.suaLabelApiKey(id, label)) return res.status(404).json({ error: 'Không tìm thấy API key' });
  res.json({ ok: true });
});

router.put('/api-keys/:id/restore', requireExactRole('superadmin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID không hợp lệ' });
  if (!externalDb.khoiPhucApiKey(id)) return res.status(404).json({ error: 'Không tìm thấy API key' });
  res.json({ ok: true });
});

router.delete('/api-keys/:id/xoa-han', requireExactRole('superadmin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID không hợp lệ' });
  if (!externalDb.xoaHanApiKey(id)) return res.status(404).json({ error: 'Không tìm thấy API key' });
  res.json({ ok: true });
});

router.post('/api-keys/:id/xoay', requireExactRole('superadmin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID không hợp lệ' });
  const plain = externalDb.xoayApiKey(id);
  if (!plain) return res.status(404).json({ error: 'Không tìm thấy API key' });
  res.json({ ok: true, key: plain });
});

router.put('/api-keys/:id/webhook', requireExactRole('superadmin'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID không hợp lệ' });
  const url = req.body.url ? String(req.body.url).trim() : '';
  if (url && !/^https?:\/\/.+/.test(url)) return res.status(400).json({ error: 'URL phải bắt đầu bằng http:// hoặc https://' });
  if (!externalDb.datWebhookUrl(id, url)) return res.status(404).json({ error: 'Không tìm thấy API key' });
  res.json({ ok: true });
});

// ─── External: tạo đơn & tra cứu ──────────────────────────────────────────

router.post('/orders', requireApiKey(), requireRateLimit(), async (req, res) => {
  const b = req.body;
  if (!b.SO_LUONG || isNaN(Number(b.SO_LUONG)) || Number(b.SO_LUONG) <= 0 || !Number.isInteger(Number(b.SO_LUONG)))
    return res.status(400).json({ error: 'SO_LUONG bắt buộc và phải là số nguyên dương' });
  if (!b.MA_KHACH_HANG && !b.TEN)
    return res.status(400).json({ error: 'Cần ít nhất MA_KHACH_HANG (mã/tên khách) hoặc TEN (tên người nhận)' });

  const sttKeyNguoi = b.STT_Key ? String(b.STT_Key).trim() : null;
  if (sttKeyNguoi && !/^[A-Za-z0-9_\-]{1,64}$/.test(sttKeyNguoi))
    return res.status(400).json({ error: 'STT_Key chỉ được chứa chữ cái, số, dấu gạch ngang/dưới, tối đa 64 ký tự' });

  const truong = {
    MA_KHACH_HANG: b.MA_KHACH_HANG,
    SO_LUONG: Number(b.SO_LUONG),
    LOAI: b.LOAI, KICH_THUOC: b.KICH_THUOC, MAU_SAC: b.MAU_SAC, VI_TRI_1: b.VI_TRI_1,
    MA_DON_HANG_ORDERID: b.MA_DON_HANG_ORDERID, GHI_CHU: b.GHI_CHU,
    NGAY_LEN_DON: b.NGAY_LEN_DON || new Date().toISOString().slice(0, 10),
    TEN: b.TEN, SDT: b.SDT,
    DIA_CHI_TEN_DUONG: b.DIA_CHI_TEN_DUONG, DIA_CHI_TEN_DUONG_2: b.DIA_CHI_TEN_DUONG_2,
    DIA_CHI_TEN_TP: b.DIA_CHI_TEN_TP, DIA_CHI_BANG: b.DIA_CHI_BANG,
    MA_ZIPCODE: b.MA_ZIPCODE, DIA_CHI_NUOC: b.DIA_CHI_NUOC,
  };

  let sttKey;
  try {
    sttKey = externalDb.taoOrder(truong, req.apiKey.id, sttKeyNguoi);
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE constraint failed')) {
      return res.status(409).json({ error: `STT_Key "${sttKeyNguoi}" đã tồn tại — mỗi đơn phải có mã duy nhất` });
    }
    throw err;
  }
  ghiLog({ nguoiDung: req.apiKey.label, vaiTro: 'api_external', hanhDong: 'TAO_DON_NGOAI', sttKey,
    chiTiet: { apiKeyId: req.apiKey.id, soLuong: truong.SO_LUONG } }).catch(() => {});
  res.status(201).json({ ok: true, sttKey });
});

router.get('/orders/:sttKey', requireApiKey(), requireRateLimit(), async (req, res) => {
  const { sttKey } = req.params;
  // Tra trong đơn ngoài trước (không cần đọc lại Sheet)
  const local = externalDb.layOrder(sttKey);
  if (!local && !String(sttKey).startsWith('EXT')) {
    // Có thể là đơn Sheet bình thường — đọc qua orderService
    try {
      const { row } = await orderService.getByKey(sttKey);
      if (!row) return res.status(404).json({ error: 'Không tìm thấy đơn' });
      return res.json({
        sttKey: row.STT_Key, trangThai: row.TRANG_THAI_XUONG, soLuong: row.SO_LUONG,
        tracking: row.TRACKING_ID || null, hangVanChuyen: row.HANG_VAN_CHUYEN || null,
        trangThaiTracking: row.TRANG_THAI_TRACKING || null,
      });
    } catch {
      return res.status(404).json({ error: 'Không tìm thấy đơn' });
    }
  }
  if (!local) return res.status(404).json({ error: 'Không tìm thấy đơn' });

  // Lấy trạng thái app từ SQLite (trangThaiDbService không expose getOne, dùng orderService)
  let trangThai = 'Chưa in mã', tracking = null, hangVanChuyen = null, trangThaiTracking = null;
  try {
    const { row } = await orderService.getByKey(sttKey);
    if (row) {
      trangThai = row.TRANG_THAI_XUONG || 'Chưa in mã';
      tracking = row.TRACKING_ID || null;
      hangVanChuyen = row.HANG_VAN_CHUYEN || null;
      trangThaiTracking = row.TRANG_THAI_TRACKING || null;
    }
  } catch { /* đơn chưa có row trong trangThaiDbService — vẫn ở "Chưa in mã" */ }

  res.json({
    sttKey: local.stt_key, trangThai, soLuong: local.SO_LUONG,
    khach: local.MA_KHACH_HANG || local.TEN, maDonRef: local.MA_DON_HANG_ORDERID || null,
    tracking, hangVanChuyen, trangThaiTracking,
  });
});

module.exports = router;
