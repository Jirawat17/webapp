// Trợ lý AI (menu "Trợ lý") — 23/10/2026, theo yêu cầu người dùng: CHỈ superadmin; Claude (services/troLyAiService.js), hội thoại nhớ ở máy
// chủ; cấu hình API key / model + bot Telegram (services/telegramAiService.js) ở Settings > Trợ lý AI.
const express = require('express');
const router = express.Router();
const { requireExactRole } = require('../middleware/auth');
const troLy = require('../services/troLyAiService');
const telegramAi = require('../services/telegramAiService');
const nhatKy = require('../services/nhatKyDbService');

router.use(requireExactRole('superadmin'));

router.post('/hoi', async (req, res) => {
  const cauHoi = String((req.body && req.body.cauHoi) || '').trim();
  if (!cauHoi) return res.status(400).json({ error: 'Thiếu câu hỏi' });
  const u = req.session.user;
  res.json(await troLy.hoi({ user: u, cauHoi, khoa: 'web:' + u.ten, nguon: 'web' }));
});
router.post('/moi', (req, res) => { troLy.batDauLai('web:' + req.session.user.ten); res.json({ ok: true }); });

// ---- Settings ----
const baoCaoLog = () => require('../services/baoCaoLogService');
const cauHinh = () => ({ ai: troLy.thongTinCauHinh(), telegram: telegramAi.trangThai(), sang: baoCaoLog().cauHinhSang(), deXuat: baoCaoLog().cauHinhDeXuat() });
router.get('/cau-hinh', (req, res) => res.json(cauHinh()));
// body: { apiKey ('' = giữ, null = xoá), model, tgToken ('' = giữ, null = xoá), sangBat, sangGio (tóm tắt buổi sáng, 24/10/2026) }
router.put('/cau-hinh', (req, res) => {
  const b = req.body || {};
  try {
    if (b.sangBat !== undefined || b.sangGio !== undefined) baoCaoLog().luuCauHinhSang({ bat: b.sangBat, gio: b.sangGio });
    if (b.deXuatBat !== undefined || b.deXuatThu !== undefined || b.deXuatGio !== undefined) baoCaoLog().luuCauHinhDeXuat({ bat: b.deXuatBat, thu: b.deXuatThu, gio: b.deXuatGio });
    troLy.luuCauHinh({ provider: b.provider, apiKey: b.apiKey, model: b.model, modelDeXuat: b.modelDeXuat,
      openaiKey: b.openaiKey, openaiModel: b.openaiModel, openaiModelDeXuat: b.openaiModelDeXuat }); telegramAi.luuToken(b.tgToken);
  }
  catch (err) { return res.status(400).json({ error: err.message }); }
  res.json(cauHinh());
});
router.post('/telegram/ma-lien-ket', (req, res) => {
  if (!telegramAi.trangThai().coToken) return res.status(400).json({ error: 'Lưu bot token trước' });
  res.json({ ...cauHinh(), telegram: telegramAi.taoMaLienKet(req.session.user.ten) });
});
router.post('/telegram/huy-lien-ket', (req, res) => { telegramAi.huyLienKet(); res.json(cauHinh()); });
// Gửi thử ngay qua bot Trợ lý (24/10/2026): tóm tắt buổi sáng / báo cáo tuần theo người -> { ok, loi }.
router.post('/gui-thu/:loai', async (req, res) => {
  const gui = { sang: baoCaoLog().guiTomTatSang, 'theo-nguoi': baoCaoLog().guiBaoCaoTheoNguoi, 'de-xuat': baoCaoLog().guiDeXuatTuan }[req.params.loai];
  if (!gui) return res.status(400).json({ error: 'Loại không hợp lệ' });
  try { res.json(await gui()); } catch (err) { res.json({ ok: false, loi: err.message }); }
});

// ---- Nhật ký thay đổi hệ thống (19/12/2026) — ghi lại thay đổi đã làm để đề xuất tuần so trước/sau ----
router.get('/nhat-ky-thay-doi', (req, res) => res.json(nhatKy.layNhatKyThayDoi({ gioiHan: 100 })));
router.post('/nhat-ky-thay-doi', (req, res) => {
  const b = req.body || {};
  const moTa = String(b.moTa || '').trim();
  if (!moTa) return res.status(400).json({ error: 'Thiếu mô tả thay đổi' });
  const { thoiGianVNISOString } = require('../services/dateUtils');
  const id = nhatKy.themNhatKyThayDoi({ luc: thoiGianVNISOString(), phienBan: require('../services/phienBanService').moTa,
    moTa, chiSo: String(b.chiSo || ''), ghiChu: String(b.ghiChu || '') });
  res.json({ ok: true, id });
});
router.delete('/nhat-ky-thay-doi/:id', (req, res) => { nhatKy.xoaNhatKyThayDoi(Number(req.params.id)); res.json({ ok: true }); });

module.exports = router;
