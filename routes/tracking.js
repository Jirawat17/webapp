const express = require('express');
const { duocMuaHangKhac } = require('../services/hangVanChuyenKhacService');
const router = express.Router();
const {
  layCauHinh, luuCauHinh, layDanhSachDonAutoTracking, layLogTracking, muaTrackingChoDon, HANG_TU_MUA,
  inLabelChoDon, muaTrackingVaInLabelChoDon, capNhatTrangThaiTrackingChoDon,
  layCauHinhQuetTrangThai, luuCauHinhQuetTrangThai, SO_PHUT_QUET_TRANG_THAI_TOI_THIEU,
  layDonChuyenThuCong, layDonBatThuongTracking, choTuDongThuLai, suaThongTinGke, suaThongTinKl,
  _dungChoHangKhac,
} = require('../services/trackingAutoService');
const caiDatDbService = require('../services/caiDatDbService');
const {
  gopCacTemPdf, layDanhSachTaiKhoanGke, luuTaiKhoanGke, xoaTaiKhoanGke, ganTaiKhoanGkeChoXuong, daNapTienGke, luuSoDuGke,
} = require('../services/gkeService');
const orderService = require('../services/orderService');
const sheetSellerService = require('../services/sheetSellerService');
const { requireLogin, requireExactRole, laAdmin } = require('../middleware/auth');
const klService = require('../services/klService');
const { muaTrackingKlChoDon, muaTrackingKlVaInLabelChoDon, boDauDangMuaKl } = require('../services/trackingKlService');
const hpwService = require('../services/hpwService');
const trackingHpw = require('../services/trackingHpwService');

router.use(requireLogin);

// Mở cho admin/ve_file/san_xuat, CHỈ chặn nguoi_lay_phoi (bổ sung 09/09/2026 lần 2, theo yêu cầu người
// dùng — để 3 vai trò này dùng được 2 nút "IN LABEL"/"MUA TRACKING và IN LABEL" ngay tại trang này).
// Trước đó cả trang admin-only (đây là tính năng có thể phát sinh chi phí thật + có tài khoản API GKE
// thật) — người dùng đã cân nhắc và CHỌN mở luôn toàn trang thay vì chỉ mở riêng phần danh sách/2 nút
// mới, chấp nhận đánh đổi ve_file/san_xuat cũng xem/sửa được cấu hình GKE + bật/tắt tự động mua tracking.
function khongPhaiNguoiLayPhoi(req, res, next) {
  if (req.session.user.vaiTro === 'nguoi_lay_phoi') {
    return res.status(403).json({ error: 'Vai trò này không được dùng tính năng Tracking' });
  }
  next();
}
router.use(khongPhaiNguoiLayPhoi);

router.get('/cau-hinh', async (req, res) => {
  res.json(await layCauHinh());
});

router.post('/cau-hinh', async (req, res) => {
  const { batHang, soPhutCho, soGioSauInMa } = req.body;
  if (!batHang || HANG_TU_MUA.some(h => typeof batHang[h] !== 'boolean')) return res.status(400).json({ error: 'Thiếu giá trị bật/tắt của từng hãng' });
  const soPhut = Number(soPhutCho);
  if (!Number.isFinite(soPhut) || soPhut <= 0) {
    return res.status(400).json({ error: 'Số phút chờ phải là số dương' });
  }
  const soGio = Number(soGioSauInMa);
  if (!Number.isFinite(soGio) || soGio <= 0) {
    return res.status(400).json({ error: 'Số giờ sau "Đã in mã" phải là số dương' });
  }
  await luuCauHinh({ batHang: { GKE: batHang.GKE, KL: batHang.KL, HPW: batHang.HPW }, soPhutCho: soPhut, soGioSauInMa: soGio });
  res.json({ ok: true });
});

// Khoảng cách quét trạng thái tracking thật (bổ sung 21/09/2026, theo yêu cầu người dùng — cho chỉnh
// trực tiếp trên giao diện, xem trackingAutoService.js#layCauHinhQuetTrangThai để biết lý do KHÔNG
// đổi lịch cron trực tiếp theo giá trị này).
router.get('/cau-hinh-quet-trang-thai', (req, res) => {
  res.json(layCauHinhQuetTrangThai());
});

router.post('/cau-hinh-quet-trang-thai', (req, res) => {
  const soPhutQuet = Number(req.body.soPhutQuet);
  if (!Number.isFinite(soPhutQuet) || soPhutQuet < SO_PHUT_QUET_TRANG_THAI_TOI_THIEU) {
    return res.status(400).json({ error: `Khoảng cách quét (giờ + phút) phải từ ${SO_PHUT_QUET_TRANG_THAI_TOI_THIEU} phút trở lên.` });
  }
  luuCauHinhQuetTrangThai({ soPhutQuet });
  res.json({ ok: true });
});

// Vai trò không có menu Tracking (san_xuat — vẫn gọi được API này từ 09/09/2026) không nhận thông tin giới hạn 10 lần thử
// mua (30/09/2026): số lần thử, lỗi gần nhất, trạng thái "Đã chuyển MUA THỦ CÔNG".
router.get('/danh-sach', async (req, res) => {
  const ds = await layDanhSachDonAutoTracking(req.session.user);
  if (orderService.VAI_TRO_MENU_TRACKING.includes(req.session.user.vaiTro)) return res.json(ds);
  // lyDoKhongTuMua / hangTuMua (28/10/2026): có tên tài khoản hãng, "hết tiền"... — cùng nhóm thông tin theo dõi tự mua, ẩn như soLanThu.
  res.json(ds.map(({ soLanThu, loiGanNhat, lyDoKhongTuMua, hangTuMua, canXuLy, ...d }) => (d.trangThai === 'CHUYEN_THU_CONG' ? { ...d, trangThai: 'DEN_HAN_CHO_XU_LY' } : d)));
});

// Tài khoản GKE theo Xưởng (bổ sung 27/09/2026, theo yêu cầu người dùng — thay cho /cau-hinh-gke, 1 bộ
// cấu hình chung cũ) — CHỈ superadmin, dùng ở settings.html. Có username/password API GKE THẬT nên giữ
// nguyên phạm vi superadmin như trước. Việc mua tracking/in label của các vai trò khác KHÔNG gọi qua
// đây — trackingAutoService.js tự lấy tài khoản đúng Xưởng của từng đơn trong process.
router.get('/tai-khoan-gke', requireExactRole('superadmin'), (req, res) => {
  res.json(layDanhSachTaiKhoanGke());
});
router.post('/tai-khoan-gke', requireExactRole('superadmin'), (req, res) => {
  try { res.json({ ok: true, id: luuTaiKhoanGke(null, req.body || {}) }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});
router.put('/tai-khoan-gke/:id', requireExactRole('superadmin'), (req, res) => {
  try { res.json({ ok: true, id: luuTaiKhoanGke(req.params.id, req.body || {}) }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});
router.delete('/tai-khoan-gke/:id', requireExactRole('superadmin'), (req, res) => {
  try { xoaTaiKhoanGke(req.params.id); res.json({ ok: true }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});
// "Đã nạp tiền" (22/10/2026): bật lại tự động mua tracking cho tài khoản GKE đã báo hết tiền (gkeService#baoGkeHetTien).
router.post('/tai-khoan-gke/:id/da-nap-tien', requireExactRole('superadmin'), (req, res) => {
  try {
    const coDoi = daNapTienGke(req.params.id, (req.body || {}).soDu);
    if (coDoi) console.log(`[GKE] ${req.session.user.ten} báo đã nạp tiền tài khoản #${req.params.id} — bật lại tự động mua tracking.`);
    res.json({ ok: true });
  } catch (err) { res.status(400).json({ error: err.message }); }
});
// Số dư ước tính (24/10/2026): body { soDu, giaMotDon, nguongSoDu } — xem gkeService#luuSoDuGke.
router.put('/tai-khoan-gke/:id/so-du', requireExactRole('superadmin'), (req, res) => {
  try { luuSoDuGke(req.params.id, req.body || {}); res.json({ ok: true }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});
// Gán (hoặc bỏ gán, taiKhoanId rỗng) tài khoản cho 1 Xưởng.
router.post('/gan-tai-khoan-gke', requireExactRole('superadmin'), (req, res) => {
  try { ganTaiKhoanGkeChoXuong(String(req.body.xuong || ''), req.body.taiKhoanId || ''); res.json({ ok: true }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

// ---- Tài khoản KL theo Xưởng (22/10/2026) — CHỈ superadmin, cùng khuôn tài khoản GKE. Token KHÔNG trả về giao diện (klService). ----
router.get('/tai-khoan-kl', requireExactRole('superadmin'), (req, res) => res.json(klService.layDanhSachTaiKhoanKl()));
router.post('/tai-khoan-kl', requireExactRole('superadmin'), (req, res) => {
  try { res.json({ ok: true, id: klService.luuTaiKhoanKl(null, req.body || {}) }); } catch (err) { res.status(400).json({ error: err.message }); }
});
// SKU KL dự kiến của 1 đơn (28/10/2026 — khối KL ở Chi tiết đơn): chưa bấm mua đã biết đơn nào thiếu SKU. DonNhieuAo: theo cả kiện (đơn ".1"
// + đơn con chưa huỷ), cùng cách taoBodyDonKl. Chặn khác Xưởng.
router.get('/kl/sku/:sttKey', async (req, res) => {
  const { rows } = await orderService.getAll();
  const row = rows.find(r => r.STT_Key === req.params.sttKey);
  if (!row || !orderService.coQuyenTheoXuong(req.session.user, row)) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  const dnaService = require('../services/donNhieuAoService');
  const nhom = dnaService.layNhomCuaDon(row.STT_Key, rows);
  const donMua = nhom ? nhom.donMua : row;
  const dsDon = nhom ? nhom.thanhVien.filter(r => r.TRANG_THAI_XUONG !== dnaService.TRANG_THAI_HUY) : [row];
  res.json(klService.duDoanSkuKl(donMua, dsDon));
});

// Nạp danh sách SKU KL (28/10/2026): file "Item Declarations" (.xlsx, xuất ở trang KL) — thay toàn bộ SKU của tài khoản. CHỈ superadmin.
const uploadSkuKl = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
router.post('/tai-khoan-kl/:id/sku', requireExactRole('superadmin'), (req, res) => uploadSkuKl.single('file')(req, res, async loi => {
  if (loi) return res.status(400).json({ error: loi.code === 'LIMIT_FILE_SIZE' ? 'File quá lớn (tối đa 5MB)' : loi.message });
  if (!req.file) return res.status(400).json({ error: 'Chưa chọn file' });
  try {
    const kq = await klService.luuDanhSachSkuKl(req.params.id, req.file.buffer, req.session.user);
    console.log(`[KL] ${req.session.user.ten} nạp ${kq.soSku} SKU cho tài khoản KL #${req.params.id}.`);
    res.json({ ok: true, ...kq });
  } catch (err) { res.status(400).json({ error: err.message }); }
}));
router.put('/tai-khoan-kl/:id', requireExactRole('superadmin'), (req, res) => {
  try { res.json({ ok: true, id: klService.luuTaiKhoanKl(req.params.id, req.body || {}) }); } catch (err) { res.status(400).json({ error: err.message }); }
});
router.delete('/tai-khoan-kl/:id', requireExactRole('superadmin'), (req, res) => {
  try { klService.xoaTaiKhoanKl(req.params.id); res.json({ ok: true }); } catch (err) { res.status(400).json({ error: err.message }); }
});
router.post('/gan-tai-khoan-kl', requireExactRole('superadmin'), (req, res) => {
  try { klService.ganTaiKhoanKlChoXuong(String(req.body.xuong || ''), req.body.taiKhoanId || ''); res.json({ ok: true }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

// "Mua Tracking KL ngay" (22/10/2026) + "Mua Tracking KL" hàng loạt ở Danh sách đơn hàng (29/10/2026). Quyền: admin / superadmin / vẽ file
// (29/10/2026, người dùng chốt cho nút hàng loạt — trước đó CHỈ admin; nút ở Chi tiết đơn vẫn chỉ hiện với admin). Cùng khuôn /mua-thu-cong:
// chặn khác Xưởng, lỗi 1 đơn không dừng cả lượt. Trả thêm thông tin tracking để giao diện hiện ngay.
router.post('/kl/mua', async (req, res) => {
  const user = req.session.user;
  if (!duocMuaHangKhac(user.vaiTro)) return res.status(403).json({ error: 'Chỉ admin / vẽ file được mua tracking KL thủ công' });
  const { sttKeys, hangLoat } = req.body;
  if (!Array.isArray(sttKeys) || sttKeys.length === 0) return res.status(400).json({ error: 'Danh sách đơn trống' });
  const thanhCong = [], loi = [], loiDaySheetKh = [];
  for (const sttKey of sttKeys) {
    try {
      const { row } = await orderService.getByKey(sttKey);
      if (!row || !orderService.coQuyenTheoXuong(user, row)) { loi.push({ sttKey, lyDo: 'Không tìm thấy đơn hàng' }); continue; }
      // hangLoat (nút hàng loạt, 29/10/2026): đọc Sheet bản ≤ 30 giây — xem trackingKlService#muaTrackingKlChoDon.
      const kq = await muaTrackingKlChoDon(sttKey, user, { docThat: hangLoat !== true });
      // boQua (29/10/2026): không phải lỗi — giao diện hàng loạt tách riêng khỏi danh sách "Không mua được".
      if (!kq) { loi.push({ sttKey, lyDo: 'Đơn này đã có mã tracking — không mua KL.', boQua: true }); continue; }
      loiDaySheetKh.push(...(kq.loiSheetCon || []));
      if (kq.dungChung) { loi.push({ sttKey, lyDo: `Không mua — đơn DonNhieuAo dùng chung tracking ${kq.tracking_num} của ${kq.donMua} (đã gán).`, boQua: true }); continue; }
      thanhCong.push({ sttKey, tracking: kq.tracking_num, hang: kq.delivery_carrier, phiUsd: kq.kl.usd, phiVnd: kq.kl.vnd, canhBao: kq.canhBaoHang || '' });
      if (kq.dayCheKhachHang && !kq.dayCheKhachHang.ok) loiDaySheetKh.push({ sttKey, lyDo: kq.dayCheKhachHang.lyDo });
    } catch (err) {
      if (!err.maLoi) console.error(`[TrackingKL] Lỗi mua tracking KL cho ${sttKey}:`, err.message);
      loi.push({ sttKey, lyDo: err.message, maLoi: err.maLoi });
    }
  }
  res.json({ ok: true, thanhCong, loi, loiDaySheetKh });
});

// ---- HPW (22/10/2026) — cùng khuôn KL. Tài khoản: CHỈ superadmin, password không trả về giao diện. ----
router.get('/tai-khoan-hpw', requireExactRole('superadmin'), (req, res) => res.json(hpwService.layDanhSachTaiKhoanHpw()));
router.post('/tai-khoan-hpw', requireExactRole('superadmin'), (req, res) => {
  try { res.json({ ok: true, id: hpwService.luuTaiKhoanHpw(null, req.body || {}), canhBao: hpwService.canhBaoDichVuHpw(req.body || {}) }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});
router.put('/tai-khoan-hpw/:id', requireExactRole('superadmin'), (req, res) => {
  try { res.json({ ok: true, id: hpwService.luuTaiKhoanHpw(req.params.id, req.body || {}), canhBao: hpwService.canhBaoDichVuHpw(req.body || {}) }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});
router.delete('/tai-khoan-hpw/:id', requireExactRole('superadmin'), (req, res) => {
  try { hpwService.xoaTaiKhoanHpw(req.params.id); res.json({ ok: true }); } catch (err) { res.status(400).json({ error: err.message }); }
});
router.post('/gan-tai-khoan-hpw', requireExactRole('superadmin'), (req, res) => {
  try { hpwService.ganTaiKhoanHpwChoXuong(String(req.body.xuong || ''), req.body.taiKhoanId || ''); res.json({ ok: true }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});
// "Mua Tracking HPW ngay" — CHỈ admin/superadmin (chặn ở máy chủ).
router.post('/hpw/mua', async (req, res) => {
  const user = req.session.user;
  if (!laAdmin(user.vaiTro)) return res.status(403).json({ error: 'Chỉ admin mới được mua tracking HPW thủ công' });
  const { sttKeys } = req.body;
  if (!Array.isArray(sttKeys) || sttKeys.length === 0) return res.status(400).json({ error: 'Danh sách đơn trống' });
  const thanhCong = [], loi = [], loiDaySheetKh = [];
  for (const sttKey of sttKeys) {
    try {
      const { row } = await orderService.getByKey(sttKey);
      if (!row || !orderService.coQuyenTheoXuong(user, row)) { loi.push({ sttKey, lyDo: 'Không tìm thấy đơn hàng' }); continue; }
      const kq = await trackingHpw.muaTrackingHpwChoDon(sttKey, user);
      if (!kq) { loi.push({ sttKey, lyDo: 'Đơn này đã có mã tracking — không mua HPW.' }); continue; }
      loiDaySheetKh.push(...(kq.loiSheetCon || []));
      if (kq.dungChung) { loi.push({ sttKey, lyDo: `Không mua — đơn DonNhieuAo dùng chung tracking ${kq.tracking_num} của ${kq.donMua} (đã gán).` }); continue; }
      thanhCong.push({ sttKey, tracking: kq.tracking_num, hang: kq.delivery_carrier, phiUsd: kq.hpw.usd });
      if (kq.dayCheKhachHang && !kq.dayCheKhachHang.ok) loiDaySheetKh.push({ sttKey, lyDo: kq.dayCheKhachHang.lyDo });
    } catch (err) {
      if (!err.maLoi) console.error(`[TrackingHPW] Lỗi mua tracking HPW cho ${sttKey}:`, err.message);
      loi.push({ sttKey, lyDo: err.message, maLoi: err.maLoi, ...(err.goiYDiaChi ? { goiYDiaChi: err.goiYDiaChi } : {}) });
    }
  }
  res.json({ ok: true, thanhCong, loi, loiDaySheetKh });
});
// Thao tác superadmin cho 1 đơn HPW: huỷ lô (chưa mua label), gắn mã lô tay, bỏ dấu đang mua. Chặn khác Xưởng.
const thaoTacHpw = ham => [requireExactRole('superadmin'), async (req, res) => {
  const sttKey = String((req.body && req.body.sttKey) || '');
  const { row } = await orderService.getByKey(sttKey);
  if (!row || !orderService.coQuyenTheoXuong(req.session.user, row)) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  try { res.json(await ham(sttKey, req)); } catch (err) { res.status(400).json({ error: err.message }); }
}];
router.post('/hpw/huy-lo-hang', ...thaoTacHpw((sttKey, req) => trackingHpw.huyLoHangHpw(sttKey, req.session.user)));
router.post('/hpw/gan-ma-lo-hang', ...thaoTacHpw((sttKey, req) => trackingHpw.ganMaLoHangHpw(sttKey, req.body.maLoHang, req.session.user)));
router.post('/hpw/bo-dau', ...thaoTacHpw((sttKey, req) => trackingHpw.boDauDangMuaHpw(sttKey, req.session.user)));

// "Bỏ dấu đang mua KL" (22/10/2026) — CHỈ superadmin; chặn khác Xưởng như các nút khác.
router.post('/kl/bo-dau', requireExactRole('superadmin'), async (req, res) => {
  const sttKey = String((req.body && req.body.sttKey) || '');
  const { row } = await orderService.getByKey(sttKey);
  if (!row || !orderService.coQuyenTheoXuong(req.session.user, row)) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  try {
    res.json(await boDauDangMuaKl(sttKey, req.session.user, { boQuaKiemTra: req.body.boQuaKiemTra === true, boQuaDonChuaDu: req.body.boQuaDonChuaDu === true }));
  } catch (err) {
    res.status(400).json({ error: err.message, maLoi: err.maLoi || '' });
  }
});

router.get('/logs', (req, res) => {
  const trongPhamVi = orderService.phamViDon(req.session.user); // chỉ đơn Xưởng mình (29/09/2026)
  const coMenu = orderService.VAI_TRO_MENU_TRACKING.includes(req.session.user.vaiTro);
  res.json(layLogTracking().filter(l => trongPhamVi(l.sttKey) && (coMenu || !l.gioiHanThu))); // dòng giới hạn 10 lần: chỉ vai trò có menu Tracking
});

// Mua tracking THỦ CÔNG cho 1 hoặc nhiều đơn — bổ sung 09/09/2026, theo yêu cầu người dùng. Dùng
// CHUNG lõi muaTrackingChoDon() với job tự động (chống trùng vận đơn, không đổi TRANG_THAI_XUONG —
// xem services/trackingAutoService.js) — CHỈ khác ở chỗ truyền người dùng đang đăng nhập thật vào, để
// log/lịch sử ghi đúng người bấm.
//
// Nhận `sttKeys` (MẢNG, kể cả khi chỉ mua 1 đơn) + trả `{ok, thanhCong, loi}` — CÙNG khuôn với
// routes/orders.js POST /chi-dinh-nguoi-chay-may /chi-dinh-nguoi-ve-file, để dùng chung được hàm
// chayHangLoatCoTienDo()/taoThanhTienDo() (public/js/api.js) cho nút "Mua tracking" hàng loạt ở
// orders.html (bổ sung 09/09/2026) — nút đơn lẻ ở tracking.html/order.html gọi CÙNG route này với
// mảng 1 phần tử, không cần route riêng. Lỗi ở 1 đơn (không tìm thấy, đã có tracking, GKE từ chối...)
// rơi vào `loi[]` thay vì làm hỏng cả yêu cầu — khớp đúng "lỗi 1 đơn không dừng cả lượt" đã áp dụng ở
// job tự động.
router.post('/mua-thu-cong', async (req, res) => {
  const { sttKeys, hangLoat } = req.body;
  const user = req.session.user;
  if (!Array.isArray(sttKeys) || sttKeys.length === 0) {
    return res.status(400).json({ error: 'Danh sách đơn trống' });
  }

  const thanhCong = [];
  const loi = [];
  // Đơn đã MUA TRACKING THẬT thành công nhưng KHÔNG ghi được sang Sheet Seller (bổ sung 21/09/2026; từ
  // 28/09/2026 qua services/sheetSellerService.js, không còn bỏ qua im lặng) — TÁCH RIÊNG khỏi `loi` (vốn
  // nghĩa là "không mua được tracking gì cả") vì tracking đã mua thành công, chỉ bước ghi sang Seller lỗi.
  const loiDaySheetKh = [];

  for (const sttKey of sttKeys) {
    try {
      // Chặn mua tracking cho đơn khác Xưởng (bổ sung 13/09/2026) — đọc qua cache, đủ dùng vì chỉ để
      // kiểm tra quyền, muaTrackingChoDon() bên dưới tự đọc thật riêng trước khi ghi (trừ nút hàng loạt — hangLoat, bản ≤ 30 giây).
      const { row } = await orderService.getByKey(sttKey);
      if (!row || !orderService.coQuyenTheoXuong(user, row)) {
        loi.push({ sttKey, lyDo: 'Không tìm thấy đơn hàng' });
        continue;
      }
      // hangLoat (nút hàng loạt, 29/10/2026): đọc Sheet bản ≤ 30 giây — xem trackingAutoService#muaTrackingChoDon.
      const ketQua = await muaTrackingChoDon(sttKey, user, { docThat: hangLoat !== true });
      if (!ketQua) { loi.push({ sttKey, lyDo: 'Đơn này đã có mã tracking thật rồi — không mua lại.', boQua: true }); continue; }
      loiDaySheetKh.push(...(ketQua.loiSheetCon || [])); // đơn con DonNhieuAo chưa ghi được sang Sheet Seller
      if (ketQua.dungChung) {
        loi.push({ sttKey, lyDo: `Không mua — đơn DonNhieuAo dùng chung tracking ${ketQua.tracking_num} của ${ketQua.donMua} (đã gán).`, boQua: true });
        continue;
      }
      thanhCong.push(sttKey);
      if (ketQua.dayCheKhachHang && !ketQua.dayCheKhachHang.ok) {
        loiDaySheetKh.push({ sttKey, lyDo: ketQua.dayCheKhachHang.lyDo });
      }
    } catch (err) {
      if (!err.maLoi) console.error(`[TrackingThuCong] Lỗi mua tracking cho ${sttKey}:`, err.stack || err.message);
      loi.push({ sttKey, lyDo: err.message, maLoi: err.maLoi });
    }
  }

  res.json({ ok: true, thanhCong, loi, loiDaySheetKh });
});

// Đơn đã thử TỰ ĐỘNG mua 10 lần không được -> chuyển mua thủ công (30/09/2026, theo yêu cầu người dùng): cảnh báo lớn ở
// Danh sách đơn hàng + trang Tracking. CHỈ vai trò CÓ menu Tracking (public/js/api.js#renderNav: admin/superadmin/ve_file)
// — chặn cả ở đây, không chỉ ẩn giao diện; admin chỉ thấy đơn Xưởng mình phụ trách (locTheoXuong).
function coMenuTracking(req, res, next) {
  if (!orderService.VAI_TRO_MENU_TRACKING.includes(req.session.user.vaiTro)) return res.status(403).json({ error: 'Không có quyền' });
  next();
}

router.get('/canh-bao-thu-cong', coMenuTracking, async (req, res) => {
  res.json(await layDonChuyenThuCong(req.session.user));
});

router.get('/canh-bao-bat-thuong', coMenuTracking, async (req, res) => {
  res.json(await layDonBatThuongTracking());
});

// "Bỏ qua" cảnh báo đơn chuyển mua thủ công (11/10/2026, theo yêu cầu người dùng) — CHỈ superadmin. boQua=false = "Hiện lại cảnh báo"
// (ở Chi tiết đơn, phòng bấm nhầm). Chỉ ẩn khỏi khung cảnh báo; không đổi trạng thái mua, vẫn mua tay được.
router.post('/bo-qua-canh-bao', requireExactRole('superadmin'), async (req, res) => {
  const { sttKey, boQua } = req.body || {};
  const user = req.session.user;
  const { row } = await orderService.getByKey(String(sttKey || ''), { fresh: true });
  if (!row) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  const giaTri = boQua === false ? '' : `${user.ten}|${require('../services/dateUtils').thoiGianVNISOString()}`;
  require('../services/trangThaiDbService').ghiDe(row.STT_Key, { BO_QUA_CANH_BAO_THU_CONG: giaTri });
  require('../services/logService').ghiLog({
    nguoiDung: user.ten, vaiTro: user.vaiTro, hanhDong: giaTri ? 'BO_QUA_CANH_BAO_MUA_THU_CONG' : 'HIEN_LAI_CANH_BAO_MUA_THU_CONG', sttKey: row.STT_Key,
    chiTiet: { moTa: giaTri ? 'Bỏ qua cảnh báo đơn chuyển mua tracking thủ công' : 'Hiện lại cảnh báo đơn chuyển mua tracking thủ công' },
  }).catch(err => console.error('[Tracking] Lỗi ghi log nền:', err.message));
  res.json({ ok: true });
});

// XUẤT EXCEL MUA TRACKING THỦ CÔNG theo mẫu GKE (02/10/2026) — CHỈ ĐỌC, không đổi trạng thái đơn, không gửi gì sang GKE.
// Logic + quy tắc: services/trackingExcelGkeService.js. Quyền: như menu Tracking; admin chỉ đơn Xưởng mình.
const trackingExcelGke = require('../services/trackingExcelGkeService');
const { ghiLog } = require('../services/logService');
const traLoiLoiExcel = (res, err) => { if (!err.status) throw err; res.status(err.status).json({ error: err.message }); };
router.get('/xuat-excel-gke/goi-y', coMenuTracking, async (req, res) => {
  res.json(await trackingExcelGke.danhSachGoiY(req.session.user));
});
// body: { sttKeys: [..] | "chuỗi nhiều mã" }
router.post('/xuat-excel-gke/kiem-tra', coMenuTracking, async (req, res) => {
  try { res.json(await trackingExcelGke.kiemTra(req.body && req.body.sttKeys, req.session.user)); } catch (err) { traLoiLoiExcel(res, err); }
});
// body: { sttKeys, taiKhoanId } -> file .xlsx (server kiểm tra lại toàn bộ trước khi tạo file)
router.post('/xuat-excel-gke/tai', coMenuTracking, async (req, res) => {
  try {
    const { buffer, tenFile, soDon, cacMa } = await trackingExcelGke.taoFile(req.body && req.body.sttKeys, req.body && req.body.taiKhoanId, req.session.user);
    // Lịch sử từng đơn (chỉ ghi nhận đã xuất file — KHÔNG phải đã mua tracking).
    for (const sttKey of cacMa) {
      ghiLog({ nguoiDung: req.session.user.ten, vaiTro: req.session.user.vaiTro, hanhDong: 'XUAT_EXCEL_GKE', sttKey, chiTiet: { tenFile, soDon } })
        .catch(e => console.error('[Tracking] Lỗi ghi log xuất Excel GKE:', e.message));
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${tenFile}"`);
    res.send(buffer);
  } catch (err) { traLoiLoiExcel(res, err); }
});

// "Cho tự động thử lại" — đặt lại số lần thử cho đơn đã sửa xong thông tin. Cùng khuôn sttKeys/thanhCong/loi.
router.post('/cho-tu-dong-lai', coMenuTracking, async (req, res) => {
  const { sttKeys } = req.body;
  const user = req.session.user;
  if (!Array.isArray(sttKeys) || sttKeys.length === 0) return res.status(400).json({ error: 'Danh sách đơn trống' });
  const { banDoTheoKey } = await orderService.getManyByKeys(sttKeys, { fresh: true });
  const thanhCong = [];
  const loi = [];
  for (const sttKey of sttKeys) {
    const row = banDoTheoKey.get(sttKey);
    if (!row || !orderService.coQuyenTheoXuong(user, row)) { loi.push({ sttKey, lyDo: 'Không tìm thấy đơn hàng' }); continue; }
    if (choTuDongThuLai(row, user)) thanhCong.push(sttKey);
    else loi.push({ sttKey, lyDo: 'Đơn không ở chế độ mua thủ công.' });
  }
  res.json({ ok: true, thanhCong, loi });
});

// Sửa dữ liệu gửi GKE (01/10/2026) — body: { sttKey, truong, giaTri } (giaTri: null = xoá giá trị sửa của trường đó).
// Chỉ ghi cột SQLite THONG_TIN_GKE_CHO_DON_LOI, không đụng Sheet; chỉ khi đơn đang mua thủ công (trackingAutoService#suaThongTinGke).
router.post('/thong-tin-gke', coMenuTracking, async (req, res) => {
  const { sttKey, truong } = req.body;
  const giaTri = req.body.giaTri === null ? null : String(req.body.giaTri ?? '');
  const { rows } = await orderService.getAll({ docThat: true });
  const row = rows.find(r => r.STT_Key === sttKey);
  if (!row || !orderService.coQuyenTheoXuong(req.session.user, row)) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  const loi = suaThongTinGke(row, req.session.user, truong, giaTri);
  if (loi) return res.status(400).json({ error: loi });
  res.json({ ok: true });
});

// Sửa dữ liệu gửi KL (16/11/2026) — body: { sttKey, truong, giaTri } (giaTri: null = xoá). Chỉ KL thủ công.
router.post('/thong-tin-kl', coMenuTracking, async (req, res) => {
  const { sttKey, truong } = req.body;
  const giaTri = req.body.giaTri === null ? null : String(req.body.giaTri ?? '');
  const { rows } = await orderService.getAll({ docThat: true });
  const row = rows.find(r => r.STT_Key === sttKey);
  if (!row || !orderService.coQuyenTheoXuong(req.session.user, row)) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  const loi = suaThongTinKl(row, req.session.user, truong, giaTri);
  if (loi) return res.status(400).json({ error: loi });
  res.json({ ok: true });
});

// USPS User ID: đọc từ DB (ưu tiên) hoặc .env (fallback).
function layUspsUserId() {
  const dong = caiDatDbService.layCauHinhTracking();
  return (dong && dong.UspsApiUserId) || process.env.USPS_API_USER_ID || '';
}

// GET/POST User ID USPS — CHỈ superadmin, dùng ở settings.html.
router.get('/usps-user-id', requireExactRole('superadmin'), (req, res) => {
  res.json({ userId: layUspsUserId() });
});
router.post('/usps-user-id', requireExactRole('superadmin'), (req, res) => {
  const userId = String(req.body.userId || '').trim();
  caiDatDbService.datCauHinhTracking({ UspsApiUserId: userId });
  res.json({ ok: true });
});

// Tra địa chỉ USPS cho đơn KL lỗi AddressVerificationError (16/12/2026, theo yêu cầu người dùng) —
// chỉ đọc, không lưu; trả địa chỉ chuẩn hóa USPS về frontend.
router.get('/tra-usps-kl/:sttKey', coMenuTracking, async (req, res) => {
  const userId = layUspsUserId();
  if (!userId) return res.status(503).json({ error: 'Chưa cấu hình USPS User ID trong Settings → Tài khoản KL — đăng ký miễn phí tại registration.shippingapis.com' });
  const { rows } = await orderService.getAll({ docThat: true });
  const row = rows.find(r => r.STT_Key === req.params.sttKey);
  if (!row || !orderService.coQuyenTheoXuong(req.session.user, row)) return res.status(404).json({ error: 'Không tìm thấy đơn hàng' });
  const r2 = _dungChoHangKhac.apDungThongTinKl(row, []);
  const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  let zip5 = String(r2.MA_ZIPCODE || '').trim();
  if (/^\d{4}(-\d{4})?$/.test(zip5)) zip5 = '0' + zip5;
  const xml = '<AddressValidateRequest USERID="' + esc(userId) + '"><Revision>1</Revision><Address ID="0"><Address1></Address1>'
    + '<Address2>' + esc(String(r2.DIA_CHI_TEN_DUONG || '').trim()) + '</Address2>'
    + '<City>' + esc(String(r2.DIA_CHI_TEN_TP || '').replace(/(\s*,)+$/, '').trim()) + '</City>'
    + '<State>' + esc(String(r2.DIA_CHI_BANG || '').trim().toUpperCase().slice(0, 2)) + '</State>'
    + '<Zip5>' + esc(zip5.slice(0, 5)) + '</Zip5><Zip4></Zip4></Address></AddressValidateRequest>';
  const uspsRes = await fetch('https://production.shippingapis.com/ShippingAPI.dll?API=Verify&XML=' + encodeURIComponent(xml));
  if (!uspsRes.ok) return res.status(502).json({ error: 'USPS trả về HTTP ' + uspsRes.status });
  const text = await uspsRes.text();
  const getTag = name => { const m = text.match(new RegExp('<' + name + '>([^<]*)</' + name + '>')); return m ? m[1].trim() : ''; };
  const loi = getTag('Description');
  if (loi) return res.json({ loi });
  const zip4 = getTag('Zip4');
  res.json({
    diaChi: getTag('Address2'),
    donVi: getTag('Address1'),
    thanhPho: getTag('City'),
    bang: getTag('State'),
    zip: getTag('Zip5') + (zip4 ? '-' + zip4 : ''),
  });
});

// Chạy 1 hàm xử lý (inLabelChoDon hoặc muaTrackingVaInLabelChoDon) cho từng đơn trong sttKeys — lỗi ở
// 1 đơn rơi vào loi[], KHÔNG dừng cả lượt (cùng khuôn /mua-thu-cong). Nhiều tem lấy về thành công sẽ
// được GHÉP thành 1 file PDF duy nhất (gopCacTemPdf) để trình duyệt chỉ cần mở 1 hộp thoại in — bổ
// sung 09/09/2026 lần 2, theo yêu cầu người dùng (chọn mua nhiều đơn cùng lúc ở menu Đơn hàng thì in
// gộp 1 lần thay vì mở lần lượt N hộp thoại in).
async function xuLyInLabelHangLoat(req, res, hamXuLy) {
  const tVao = Date.now();
  const { sttKeys } = req.body;
  const user = req.session.user;
  if (!Array.isArray(sttKeys) || sttKeys.length === 0) {
    return res.status(400).json({ error: 'Danh sách đơn trống' });
  }

  const thanhCong = [];
  const loi = [];
  const loiDaySheetKh = []; // "MUA TRACKING và IN LABEL": đã mua nhưng chưa ghi được sang Sheet Seller
  const cacLabelBase64 = [];

  for (const sttKey of sttKeys) {
    try {
      // Chặn in label cho đơn khác Xưởng (bổ sung 13/09/2026) — cùng lý do với /mua-thu-cong ở trên.
      const { row } = await orderService.getByKey(sttKey);
      if (!row || !orderService.coQuyenTheoXuong(user, row)) {
        loi.push({ sttKey, lyDo: 'Không tìm thấy đơn hàng' });
        continue;
      }
      const ketQua = await hamXuLy(sttKey, user);
      thanhCong.push(sttKey);
      if (ketQua && ketQua.dayCheKhachHang && !ketQua.dayCheKhachHang.ok) loiDaySheetKh.push({ sttKey, lyDo: ketQua.dayCheKhachHang.lyDo });
      if (ketQua && ketQua.loiSheetCon) loiDaySheetKh.push(...ketQua.loiSheetCon);
      if (ketQua && ketQua.label_base64) cacLabelBase64.push(ketQua.label_base64);
    } catch (err) {
      loi.push({ sttKey, lyDo: err.message, maLoi: err.maLoi, ...(err.daMua ? { daMua: true } : {}), ...(err.goiYDiaChi ? { goiYDiaChi: err.goiYDiaChi } : {}),
        // IN LABEL: KL mua được không (trackingAutoService#inLabelChoDon). Lý do có tên tài khoản / cấu hình KL -> chỉ vai trò có menu Tracking
        // (cùng quy tắc GET /danh-sach ẩn lý do không tự mua).
        ...(err.lyDoKhongMuaKl !== undefined && orderService.VAI_TRO_MENU_TRACKING.includes(user.vaiTro) ? { lyDoKhongMuaKl: err.lyDoKhongMuaKl } : {}) });
      if (err.loiDaySheetKh) loiDaySheetKh.push(...err.loiDaySheetKh); // KL: đã mua nhưng label lỗi — lỗi ghi Sheet Seller vẫn báo
    }
  }

  const tGop = Date.now();
  const labelBase64 = cacLabelBase64.length > 0 ? await gopCacTemPdf(cacLabelBase64) : null;
  // Log tách thời gian (16/10/2026) — từng đơn xem dòng "[Tracking] In label <mã>: đọc đơn / GKE / ..." (trackingAutoService.inLabelChoDon).
  console.log(`[Tracking] ${req.path} ${sttKeys.length} đơn (${thanhCong.length} OK): xử lý ${tGop - tVao}ms, ghép PDF ${Date.now() - tGop}ms, TỔNG ${Date.now() - tVao}ms`);
  // Lý do từng đơn không được (22/10/2026, theo yêu cầu người dùng — log 21–22/10: 35/102 lượt "0 OK" mà log không có lý do).
  // Tối đa 20 dòng / lượt (chọn hàng trăm đơn in 1 lần không làm ngập log).
  for (const l of loi.slice(0, 20)) console.warn(`[Tracking] ${req.path} ${l.sttKey} KHÔNG được (${user.ten}): ${l.lyDo}`);
  if (loi.length > 20) console.warn(`[Tracking] ${req.path} ... và ${loi.length - 20} đơn khác không được (${user.ten})`);
  res.json({ ok: true, thanhCong, loi, loiDaySheetKh, labelBase64 });
}

// "IN LABEL" — chỉ in lại tem cho đơn ĐÃ có tracking thật, không mua gì thêm. Dùng tại menu Đơn hàng
// (có thể chọn nhiều đơn), Đơn hàng chi tiết, hoặc ngay tại trang Tracking này (bổ sung 09/09/2026 lần 2).
router.post('/in-label', (req, res) => xuLyInLabelHangLoat(req, res, inLabelChoDon));

// "MUA TRACKING và IN LABEL" — 1 nút làm cả 2 việc, tự bỏ qua bước mua nếu đơn đã có tracking rồi (xem
// services/trackingAutoService.js#muaTrackingVaInLabelChoDon).
// chiLayTem (30/10/2026): nút "Lấy tem GKE và in" — chỉ lấy tem cho đơn đang chờ tem, không bao giờ tạo vận đơn mới (trackingAutoService#muaTrackingChoDon).
router.post('/mua-va-in-label', (req, res) => xuLyInLabelHangLoat(req, res, (sttKey, user) => muaTrackingVaInLabelChoDon(sttKey, user, { chiLayTem: req.body.chiLayTem === true })));

// "Mua Tracking KL và In Label KL" (22/10/2026) — cùng phạm vi vai trò với "MUA TRACKING và IN LABEL" (GKE), ghép PDF như in hàng loạt.
// Bước MUA: admin, superadmin, vẽ file (27/10/2026 — chặn trong trackingKlService#_muaTrackingKl); vai trò khác chỉ in label đơn đã có tracking KL.
// hangLoat: đọc Sheet bản ≤ 30 giây — xem trackingKlService#muaTrackingKlChoDon.
router.post('/kl/mua-va-in-label', (req, res) => xuLyInLabelHangLoat(req, res, (sttKey, user) => muaTrackingKlVaInLabelChoDon(sttKey, user, { docThat: req.body.hangLoat !== true })));
router.post('/hpw/mua-va-in-label', (req, res) => xuLyInLabelHangLoat(req, res, trackingHpw.muaTrackingHpwVaInLabelChoDon)); // HPW (22/10/2026)

// Tra cứu/cập nhật trạng thái tracking THẬT thủ công (bổ sung 14/09/2026, theo yêu cầu người dùng — xem
// docs/superpowers/specs/2026-09-14-cap-nhat-trang-thai-tracking-design.md) — tương đương thủ công của
// lịch tự động mỗi 4 tiếng (services/trackingJob.js), CÙNG khuôn /mua-thu-cong: nhận sttKeys (mảng,
// dùng ô quét ở tracking.html luôn gửi đúng 1 phần tử), chặn khác Xưởng, lỗi 1 đơn rơi vào loi[] không
// dừng cả lượt. Trả THÊM trangThai/thoiGian/diaDiem cho mỗi đơn thành công (khác /mua-thu-cong chỉ cần
// biết có mua được hay không) — để giao diện hiện NGAY kết quả tra được, đúng yêu cầu "hiển thị kết quả
// luôn trong menu Tracking".
router.post('/cap-nhat-trang-thai-thu-cong', async (req, res) => {
  const { sttKeys } = req.body;
  const user = req.session.user;
  if (!Array.isArray(sttKeys) || sttKeys.length === 0) {
    return res.status(400).json({ error: 'Danh sách đơn trống' });
  }

  const thanhCong = [];
  const loi = [];
  const gomDelivered = []; // ô Delivered cần ghi sang Sheet Seller — ghi 1 lần sau vòng lặp (28/09/2026)

  // Đọc 1 lần cho cả lô (bản Sheet ≤ 30 giây; có mã chưa thấy thì tự đọc thật 1 lần) rồi truyền xuống capNhatTrangThaiTrackingChoDon (16/10/2026).
  const duLieuDon = await orderService.getManyByKeys(sttKeys, { fresh: true });
  for (const sttKey of sttKeys) {
    try {
      const row = duLieuDon.banDoTheoKey.get(sttKey);
      if (!row || !orderService.coQuyenTheoXuong(user, row)) {
        loi.push({ sttKey, lyDo: 'Không tìm thấy đơn hàng' });
        continue;
      }
      if (!row.TRACKING_ID) {
        loi.push({ sttKey, lyDo: 'Đơn chưa có mã tracking thật — chưa có gì để tra cứu.' });
        continue;
      }
      const ketQua = await capNhatTrangThaiTrackingChoDon(sttKey, { gomDelivered, duLieuDon });
      if (!ketQua.ok) { loi.push({ sttKey, lyDo: ketQua.lyDo }); continue; }
      thanhCong.push({
        sttKey,
        trangThai: ketQua.suKien.track_name || ketQua.suKien.track_name_en || '',
        thoiGian: ketQua.suKien.actual_time || '',
        diaDiem: ketQua.suKien.location || '',
      });
    } catch (err) {
      console.error(`[TrackingThuCong] Lỗi tra cứu trạng thái tracking cho ${sttKey}:`, err.stack || err.message);
      loi.push({ sttKey, lyDo: err.message });
    }
  }

  const loiDaySheetKh = (await sheetSellerService.ghiHangLoat(gomDelivered, user))
    .filter(k => !k.ok).map(k => ({ sttKey: k.sttKey, lyDo: `Delivered: ${k.lyDo}` }));
  res.json({ ok: true, thanhCong, loi, loiDaySheetKh });
});

// Cấu hình tự mua tracking theo Xưởng (25/11/2026) — CHỈ superadmin.
// GET: { BN: 'GKE', HN: 'KL', ... }. POST: { xuong, hang } — hang rỗng = tắt.
router.get('/tu-mua-theo-xuong', requireExactRole('superadmin'), (req, res) => {
  res.json(caiDatDbService.layTuMuaTheoXuong());
});
router.post('/tu-mua-theo-xuong', requireExactRole('superadmin'), (req, res) => {
  const xuong = String(req.body.xuong || '').trim();
  const hang = String(req.body.hang || '').trim();
  if (!xuong) return res.status(400).json({ error: 'Thiếu tên Xưởng' });
  if (hang && !HANG_TU_MUA.includes(hang)) return res.status(400).json({ error: 'Hãng không hợp lệ' });
  caiDatDbService.datTuMuaTheoXuong(xuong, hang);
  res.json({ ok: true });
});

module.exports = router;
