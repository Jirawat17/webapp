const nhatKyDbService = require('./nhatKyDbService');
const { thoiGianVNISOString, bienGioiNgayVN } = require('./dateUtils');
const { moTaLichSu, docChiTiet } = require('./moTaLichSu');
const taiKhoanService = require('./taiKhoanService');

// Ghi 1 dòng log — luôn ghi lại AI làm, vai trò gì, lúc nào, làm gì, trên đơn nào. Chuyển sang SQLite
// (bổ sung 19/09/2026, theo yêu cầu người dùng — xem
// docs/superpowers/specs/2026-09-19-nhat-ky-sqlite-design.md, services/nhatKyDbService.js) — không
// còn qua Google Sheets, không cần tối ưu đọc header riêng như trước nữa (SQLite ghi tại chỗ).
async function ghiLog({ nguoiDung, vaiTro, hanhDong, sttKey = '', chiTiet = '' }) {
  nhatKyDbService.ghiLichSuHoatDong({
    ThoiGian: thoiGianVNISOString(),
    NguoiDung: nguoiDung,
    VaiTro: vaiTro,
    HanhDong: hanhDong,
    STT_Key: sttKey,
    ChiTiet: typeof chiTiet === 'string' ? chiTiet : JSON.stringify(chiTiet),
  });
}

// Như ghiLog() cho cả danh sách, 1 giao dịch SQLite (dùng khi hệ thống ghi hàng loạt 1 lượt).
function ghiLogNhieu(dsLog) {
  const thoiGian = thoiGianVNISOString();
  nhatKyDbService.ghiNhieuLichSuHoatDong(dsLog.map(({ nguoiDung, vaiTro, hanhDong, sttKey = '', chiTiet = '' }) => ({
    ThoiGian: thoiGian, NguoiDung: nguoiDung, VaiTro: vaiTro, HanhDong: hanhDong, STT_Key: sttKey,
    ChiTiet: typeof chiTiet === 'string' ? chiTiet : JSON.stringify(chiTiet),
  })));
}

// Gắn mô tả dễ đọc (services/moTaLichSu.js) vào từng dòng log: MoTa, ThayDoi [{nhan, tu, sang}], Mo.
// nguoiXem = user đang xem (hoặc chuỗi vai trò — cách gọi cũ). Admin -> ẩn tên Xưởng (orderService.js#anXuongVoiAdmin),
// TRỪ lịch sử chuyển Xưởng mà cả 2 bên đều là Xưởng admin đó phụ trách (29/09/2026, xem moTaLichSu.js GAN_XUONG).
function ganMoTa(rows, nguoiXem) {
  const vaiTro = typeof nguoiXem === 'string' ? nguoiXem : nguoiXem?.vaiTro;
  const anXuong = vaiTro === 'admin';
  const xuongDuocThay = anXuong && typeof nguoiXem === 'object' ? taiKhoanService.cacXuongCuaNguoiDung(nguoiXem) : [];
  return rows.map(r => {
    const { moTa, thayDoi, mo } = moTaLichSu(r, { anXuong, xuongDuocThay });
    // Admin: bỏ ChiTiet thô (có thể chứa tên Xưởng, vd GAN_XUONG) — giao diện chỉ dùng MoTa/ThayDoi.
    const { ChiTiet, ...conLai } = r;
    return { ...(anXuong ? conLai : r), MoTa: moTa, ThayDoi: thayDoi, Mo: mo };
  });
}

// Lấy lịch sử của 1 đơn hàng, sắp theo thời gian tăng dần (dùng cho timeline chi tiết đơn). Gồm cả thao tác
// trên NHIỀU đơn cùng lúc (tạo/thêm/xoá Đơn hàng loạt, xoá/khôi phục dữ liệu — STT_Key rỗng, danh sách đơn
// nằm trong ChiTiet.sttKeys) có đơn này (bổ sung 27/09/2026).
// Lịch sử giới hạn 10 lần thử tự động mua tracking (30/09/2026) — CHỈ vai trò có menu Tracking được thấy (cùng danh sách
// orderService.VAI_TRO_MENU_TRACKING; không require orderService ở đây để tránh vòng require).
const HANH_DONG_GIOI_HAN_THU = ['TU_DONG_MUA_CHUYEN_THU_CONG', 'CHO_TU_DONG_MUA_LAI', 'SUA_THONG_TIN_GKE', 'XOA_THONG_TIN_GKE', 'XUAT_EXCEL_GKE'];
const VAI_TRO_THAY_GIOI_HAN_THU = ['admin', 'superadmin', 've_file'];

async function layLichSuTheoDon(sttKey, nguoiXem) {
  const vaiTro = nguoiXem && typeof nguoiXem === 'object' ? nguoiXem.vaiTro : nguoiXem;
  // Lịch sử thay đổi của đơn — superadmin + admin xem được (admin bổ sung 01/12/2026, theo yêu cầu người dùng).
  // Chi tiết đơn (routes/orders.js), tra cứu QR (routes/qr.js), chatbot (routes/chatbot.js). Vai trò khác nhận mảng rỗng.
  if (!['superadmin', 'admin'].includes(vaiTro)) return [];
  const rows = nhatKyDbService.layTatCaLichSuHoatDong();
  const duocThayGioiHan = VAI_TRO_THAY_GIOI_HAN_THU.includes(vaiTro);
  const coDon = r => (r.STT_Key === sttKey
    || (!r.STT_Key && r.ChiTiet.includes(JSON.stringify(sttKey)) && (docChiTiet(r.ChiTiet).sttKeys || []).includes(sttKey)))
    && (duocThayGioiHan || !HANH_DONG_GIOI_HAN_THU.includes(r.HanhDong));
  return ganMoTa(rows.filter(coDon), nguoiXem)
    .sort((a, b) => new Date(a.ThoiGian) - new Date(b.ThoiGian));
}

// Ghi vào bảng SQLite nhat_ky_quet_hang_loat (đúng schema cũ của tab Sheet: Thoi_Gian, Nguoi_Quet,
// Ten_Kich_Ban, STT_Key, Trang_Thai_Cu, Trang_Thai_Moi, Ket_Qua, Ghi_Chu) — chuyển sang SQLite cùng đợt
// với LichSuHoatDong/LogsTracking (bổ sung 19/09/2026).
async function ghiNhatKyQuetHangLoat({ nguoiQuet, tenKichBan, sttKey, trangThaiCu, trangThaiMoi, ketQua, ghiChu = '' }) {
  nhatKyDbService.ghiNhatKyQuetHangLoat({
    Thoi_Gian: thoiGianVNISOString(),
    Nguoi_Quet: nguoiQuet,
    Ten_Kich_Ban: tenKichBan,
    STT_Key: sttKey,
    Trang_Thai_Cu: trangThaiCu,
    Trang_Thai_Moi: trangThaiMoi,
    Ket_Qua: ketQua,
    Ghi_Chu: ghiChu,
  });
}

// Lấy N hoạt động gần nhất trong toàn hệ thống, lọc tuỳ chọn theo người dùng/loại hành động —
// dùng cho chatbot (tool tra_cuu_lich_su_gan_day, chỉ mở cho admin/quan_ly, xem routes/chatbot.js).
// gioiHan chặn trần 50 để không dội quá nhiều dữ liệu vào 1 câu trả lời.
// locDon: như layHoatDongCuaToi — chỉ giữ dòng gắn với đơn trong phạm vi Xưởng người hỏi (29/09/2026).
async function layHoatDongGanDay({ nguoiDung, hanhDong, gioiHan = 20, locDon = null } = {}) {
  const rows = nhatKyDbService.layTatCaLichSuHoatDong();
  let list = rows;
  if (nguoiDung) list = list.filter(r => r.NguoiDung === nguoiDung);
  if (hanhDong) list = list.filter(r => r.HanhDong === hanhDong);
  if (locDon) list = list.filter(r => locDon(r.STT_Key));
  return list
    .sort((a, b) => new Date(b.ThoiGian) - new Date(a.ThoiGian))
    .slice(0, Math.min(Number(gioiHan) || 20, 50));
}

// Tìm mọi lần có đơn được chuyển SANG đúng 1 (hoặc nhiều — truyền mảng) trạng thái cụ thể — quét cả
// 4 loại hành động có thể đổi TRANG_THAI_XUONG (QUET_KICH_BAN, QUET_KICH_BAN_HANG_LOAT,
// CHUYEN_TRANG_THAI_HANG_LOAT ghi {tu, sang}; CAP_NHAT_DON ghi nguyên object các trường đã sửa, có
// thể có TRANG_THAI_XUONG). Dùng để dựng báo cáo tỷ lệ lỗi B4.3_ĐƠN LỖI CẦN LÀM LẠI — KHÔNG thể lấy từ
// TRANG_THAI_XUONG hiện tại của đơn vì B4.3 là trạng thái thoáng qua (đơn sẽ được xác nhận làm lại và quay
// về B1.1 sau đó), phải tính từ lịch sử mới đủ.
//
// LƯU Ý QUAN TRỌNG: cho phép truyền MẢNG tên trạng thái (không chỉ 1 chuỗi) — vì khi đổi tên pipeline
// (vd "ĐƠN LỖI CẦN LÀM LẠI" cũ -> "B4.3_ĐƠN LỖI CẦN LÀM LẠI" mới), các dòng lịch sử ĐÃ GHI TỪ TRƯỚC
// vẫn giữ nguyên TÊN CŨ vĩnh viễn (script migrate chỉ đổi TRANG_THAI_XUONG hiện tại của đơn trong Sheet,
// không sửa lại lịch sử cũ) — nếu chỉ so khớp đúng 1 tên mới, mọi lần lỗi xảy ra TRƯỚC khi đổi
// pipeline sẽ bị bỏ sót hoàn toàn, khiến báo cáo báo thiếu/báo 0 dù thực tế có lỗi (lỗi thật đã xảy
// ra, xem routes/reports.js — TRANG_THAI_LOI giờ truyền cả tên cũ lẫn tên mới).
// UPLOAD_ANH, CHI_DINH_NGUOI_CHAY_MAY, CHI_DINH_NGUOI_VE_FILE thêm vào 22/09/2026, theo yêu cầu người
// dùng — cả 3 đều CÓ THỂ đổi 1 cột trạng thái (UPLOAD_ANH: chụp ảnh bắt buộc tự chuyển "Đã sản xuất",
// xem routes/photos.js; 2 cái sau: admin chỉ định người chạy máy/vẽ file tự chuyển "Đang chạy máy"/
// "Đang vẽ file", xem routes/orders.js) nhưng TRƯỚC ĐÓ không nằm trong danh sách này — báo cáo lỗi/thời
// gian chạy máy (routes/reports.js, dùng layLichSuChuyenSangTrangThai() bên dưới) bỏ sót hoàn toàn các
// lượt chuyển trạng thái qua 2 luồng này, dù log đã ghi đầy đủ (báo sai "không xác định"/thiếu số liệu).
const HANH_DONG_CO_THE_DOI_TRANG_THAI = [
  'QUET_KICH_BAN', 'QUET_KICH_BAN_HANG_LOAT', 'CHUYEN_TRANG_THAI_HANG_LOAT', 'CAP_NHAT_DON',
  'UPLOAD_ANH', 'CHI_DINH_NGUOI_CHAY_MAY', 'CHI_DINH_NGUOI_VE_FILE',
];

async function layLichSuChuyenSangTrangThai(trangThaiDich) {
  const dsTrangThaiDich = Array.isArray(trangThaiDich) ? trangThaiDich : [trangThaiDich];
  const rows = nhatKyDbService.layTatCaLichSuHoatDong();
  const ketQua = [];
  for (const r of rows) {
    if (!HANH_DONG_CO_THE_DOI_TRANG_THAI.includes(r.HanhDong)) continue;
    let chiTiet;
    try { chiTiet = JSON.parse(r.ChiTiet); } catch (e) { continue; } // ChiTiet không phải JSON hợp lệ — bỏ qua dòng này
    const sang = chiTiet && (chiTiet.sang || chiTiet.TRANG_THAI_XUONG);
    if (dsTrangThaiDich.includes(sang)) {
      ketQua.push({ sttKey: r.STT_Key, nguoiDung: r.NguoiDung, thoiGian: r.ThoiGian });
    }
  }
  return ketQua;
}

// ============================================================
// "HOẠT ĐỘNG CỦA TÔI" — trang tự đối soát cuối ngày/tuần cho từng người dùng (đặc biệt hữu ích
// cho san_xuat/nguoi_lay_phoi). Gồm 4 nhóm, đã thống nhất với người dùng phạm vi tính từng nhóm:
//   - "quét": CHỈ tính lượt quét QR THÀNH CÔNG (đã thật sự đổi trạng thái) — không tính lượt quét
//     lỗi/sai trạng thái (QUET_LOI, QUET_SAI_TRANG_THAI...) hay lượt "kiểm tra" trước khi xác nhận
//     (QUET_KIEM_TRA_*), vì đó chỉa là dò/xem trước, chưa ghi gì vào đơn.
//   - "doiTrangThai": GỘP mọi nguồn khiến 1 trong 3 cột trạng thái (TRANG_THAI_XUONG/TRANG_THAI_PHOI/
//     TRANG_THAI_VE_FILE) đổi giá trị — quét QR (đơn lẻ + hàng loạt), sửa hàng loạt ở trang Đơn
//     hàng, và sửa tay từng đơn ở trang Chi tiết đơn.
//   - "uploadAnh": mọi lần UPLOAD_ANH (routes/photos.js).
//   - "quetBiTuChoi" (bổ sung 12/09/2026, theo yêu cầu người dùng — trước đây các lượt quét "Sai
//     trạng thái"/"Không tìm thấy" hoàn toàn KHÔNG xuất hiện ở tab Lịch sử, dù đã được ghi log đầy đủ,
//     khiến người dùng không đối soát lại được ai đã quét nhầm đơn nào): các lượt "kiểm tra" (quét
//     kịch bản, TRƯỚC bước xác nhận hàng loạt) bị từ chối vì sai trạng thái hoặc không tìm thấy đơn —
//     KHÔNG tính vào "quét" (không đổi gì thật cả) nhưng vẫn cần hiện ra để người dùng biết mình vừa
//     quét nhầm/quét hỏng đơn nào.
// LƯU Ý: nhánh CAP_NHAT_DON (sửa tay) chỉ có sẵn giá trị MỚI trong ChiTiet (là nguyên `updates` gửi
// lên), KHÔNG có giá trị CŨ trước khi sửa (log không lưu lại state trước đó) — khác với quét QR/sửa
// hàng loạt vốn có sẵn cả {tu, sang}. Vì vậy mục "sửa tay" trong kết quả trả về chỉ hiện "sang", để
// trống "tu" — nơi gọi (routes/hoatDong.js) tự hiển thị phù hợp, không suy đoán giá trị cũ.
const HANH_DONG_QUET_THANH_CONG = ['QUET_KICH_BAN', 'QUET_KICH_BAN_HANG_LOAT'];
const HANH_DONG_QUET_BI_TU_CHOI = ['QUET_KIEM_TRA_SAI_TRANG_THAI', 'QUET_KIEM_TRA_CHAN_DON_KET_THUC', 'QUET_KIEM_TRA_KHONG_TIM_THAY'];
const COT_TRANG_THAI_CUA_DON = ['TRANG_THAI_XUONG', 'TRANG_THAI_PHOI', 'TRANG_THAI_VE_FILE'];

// Dùng bienGioiNgayVN() thay vì new Date(`${ngay}T00:00:00`) trần (bổ sung 20/09/2026, phát hiện qua
// rà soát bảo mật) — isoThoiGian LUÔN có hậu tố +07:00 (ghi bởi thoiGianVNISOString()), là 1 thời điểm
// tuyệt đối đúng bất kể múi giờ server; nhưng biên tuNgay/denNgay trước đây không có offset nên bị đọc
// theo giờ SERVER (UTC trên container không set TZ) thay vì giờ Việt Nam, lệch nguyên 7 tiếng.
function trongKhoangThoiGian(isoThoiGian, tuNgay, denNgay) {
  const d = new Date(isoThoiGian);
  if (isNaN(d)) return false;
  if (tuNgay && d < bienGioiNgayVN(tuNgay, false)) return false;
  if (denNgay && d > bienGioiNgayVN(denNgay, true)) return false;
  return true;
}

// locDon (tuỳ chọn, 29/09/2026): hàm (sttKey) -> boolean — admin xem hoạt động người KHÁC chỉ thấy việc trên đơn
// thuộc Xưởng mình (orderService.phamViDon); dòng không gắn đơn nào cũng bị ẩn khi có locDon.
async function layHoatDongCuaToi({ nguoiDung, tuNgay, denNgay, nguoiXem, locDon = null }) {
  const rows = nhatKyDbService.layTatCaLichSuHoatDong();
  const cuaToi = rows.filter(r => r.NguoiDung === nguoiDung && trongKhoangThoiGian(r.ThoiGian, tuNgay, denNgay)
    && (!locDon || locDon(r.STT_Key)));
  const { quet, doiTrangThai, uploadAnh, quetBiTuChoi, truKhoPhoi } = phanLoaiHoatDong(cuaToi);

  // Toàn bộ thao tác (bổ sung 27/09/2026, theo yêu cầu người dùng) — MỌI hành động của người này trong khoảng
  // thời gian, mới nhất trước, kèm mô tả đầy đủ "trước -> sau" (menu "Lịch sử", phần "Toàn bộ thao tác").
  const toanBo = ganMoTa(cuaToi, nguoiXem).sort((a, b) => new Date(b.ThoiGian) - new Date(a.ThoiGian));

  return {
    toanBo,
    tongSoQuet: quet.length,
    tongSoDoiTrangThai: doiTrangThai.length,
    tongSoUpload: uploadAnh.length,
    tongSoQuetBiTuChoi: quetBiTuChoi.length,
    tongSoLuongPhoiDaLay: truKhoPhoi.reduce((tong, x) => tong + x.soLuong, 0),
    quet, doiTrangThai, uploadAnh, truKhoPhoi, quetBiTuChoi,
  };
}

// Phân loại các dòng LichSuHoatDong của 1 người thành quét / đổi trạng thái / upload ảnh... (tách 17/10/2026 khỏi
// layHoatDongCuaToi để biểu đồ "Tất cả mọi người" — bieuDoHoatDongNhom — đếm ĐÚNG cùng quy tắc). Mỗi mảng mới nhất trước.
function phanLoaiHoatDong(cuaToi) {
  const quet = [];
  const doiTrangThai = [];
  const uploadAnh = [];
  const quetBiTuChoi = [];
  // Bổ sung 08/09/2026 (xem docs/superpowers/specs/2026-09-08-chi-tieu-hoat-dong-theo-vai-tro-design.md)
  // — dùng để tính chỉ tiêu "tổng số lượng phôi đã lấy" cho nguoi_lay_phoi ở routes/hoatDong.js. Log
  // này (services/taiSanService.js truKhoTheoDon) đã ghi sẵn ĐÚNG số lượng phôi trừ kho theo từng đơn
  // — chính xác hơn hẳn so với suy luận từ SO_LUONG (đơn vị) của đơn hàng.
  const truKhoPhoi = [];

  for (const r of cuaToi) {
    let chiTiet;
    try { chiTiet = JSON.parse(r.ChiTiet); } catch (e) { chiTiet = {}; }
    if (!chiTiet || typeof chiTiet !== 'object') chiTiet = {};

    if (HANH_DONG_QUET_THANH_CONG.includes(r.HanhDong)) {
      const cot = chiTiet.cot || 'TRANG_THAI_XUONG';
      quet.push({ sttKey: r.STT_Key, thoiGian: r.ThoiGian, kichBan: chiTiet.scenario || '', cot, tu: chiTiet.tu || '', sang: chiTiet.sang || '' });
      doiTrangThai.push({ sttKey: r.STT_Key, thoiGian: r.ThoiGian, nguon: 'Quét QR', cot, tu: chiTiet.tu || '', sang: chiTiet.sang || '' });
      continue;
    }
    if (HANH_DONG_QUET_BI_TU_CHOI.includes(r.HanhDong)) {
      quetBiTuChoi.push({
        sttKey: r.STT_Key, thoiGian: r.ThoiGian, kichBan: chiTiet.scenario || '',
        nhom: r.HanhDong === 'QUET_KIEM_TRA_KHONG_TIM_THAY' ? 'KHONG_TIM_THAY' : 'SAI_TRANG_THAI',
        lyDo: chiTiet.lyDo || '',
      });
      continue;
    }
    if (r.HanhDong === 'CHUYEN_TRANG_THAI_HANG_LOAT') {
      doiTrangThai.push({ sttKey: r.STT_Key, thoiGian: r.ThoiGian, nguon: 'Sửa hàng loạt', cot: chiTiet.cot || 'TRANG_THAI_XUONG', tu: chiTiet.tu || '', sang: chiTiet.sang || '' });
      continue;
    }
    if (r.HanhDong === 'CAP_NHAT_DON') {
      // _truocKhiSua (bổ sung 07/09/2026, xem routes/orders.js PUT /:sttKey) chứa giá trị TRƯỚC khi
      // sửa CHO ĐÚNG những cột trạng thái THỰC SỰ đổi giá trị (route đã tự so sánh updates[cot] !==
      // row[cot] trước khi đưa vào _truocKhiSua). Trước 22/09/2026, dòng dưới đây đếm mọi cột trạng
      // thái CÓ MẶT trong `updates` gửi lên — nhưng trang Chi tiết đơn luôn gửi cả 3 cột trạng thái
      // (kể cả cột không đổi giá trị), nên 1 lượt sửa tay chỉ đổi 1 cột vẫn bị đếm thành 3 lượt "đổi
      // trạng thái", làm phồng sai số liệu báo cáo hiệu suất. Log MỚI (có _truocKhiSua): chỉ đếm đúng
      // cột có trong _truocKhiSua (thật sự đổi). Log CŨ (ghi trước 07/09/2026, chưa từng có trường
      // này) không phân biệt được đổi thật hay không — GIỮ NGUYÊN hành vi cũ (đếm theo cột có mặt
      // trong updates) để không làm sai lệch số liệu lịch sử đã có từ trước.
      const coTruocKhiSua = chiTiet._truocKhiSua && typeof chiTiet._truocKhiSua === 'object';
      const truoc = coTruocKhiSua ? chiTiet._truocKhiSua : {};
      const cacCotThatSuDoi = coTruocKhiSua
        ? COT_TRANG_THAI_CUA_DON.filter(cot => truoc[cot] !== undefined)
        : COT_TRANG_THAI_CUA_DON.filter(cot => chiTiet[cot] !== undefined);
      cacCotThatSuDoi.forEach(cot => {
        doiTrangThai.push({ sttKey: r.STT_Key, thoiGian: r.ThoiGian, nguon: 'Sửa tay', cot, tu: truoc[cot] || '', sang: chiTiet[cot] });
      });
      continue;
    }
    if (r.HanhDong === 'UPLOAD_ANH') {
      uploadAnh.push({ sttKey: r.STT_Key, thoiGian: r.ThoiGian, moc: chiTiet.moc || '', tuDongChuyenSang: chiTiet.sang || '' });
      continue;
    }
    if (r.HanhDong === 'TRU_KHO_PHOI_TU_DON') {
      truKhoPhoi.push({ sttKey: r.STT_Key, thoiGian: r.ThoiGian, soLuong: Number(chiTiet.soLuong) || 0, loai: chiTiet.loai || '', kichThuoc: chiTiet.kichThuoc || '', mauSac: chiTiet.mauSac || '' });
    }
  }

  const moiNhatTruoc = (a, b) => new Date(b.thoiGian) - new Date(a.thoiGian);
  quet.sort(moiNhatTruoc);
  doiTrangThai.sort(moiNhatTruoc);
  uploadAnh.sort(moiNhatTruoc);
  truKhoPhoi.sort(moiNhatTruoc);
  quetBiTuChoi.sort(moiNhatTruoc);
  return { quet, doiTrangThai, uploadAnh, quetBiTuChoi, truKhoPhoi };
}

// Biểu đồ "Tất cả mọi người" ở menu Lịch sử (17/10/2026, theo yêu cầu người dùng — admin/superadmin). Mỗi người 1 đường:
//   veFile      — người VẼ FILE: số file đã vẽ (đơn chuyển "Đã vẽ file", mỗi đơn đếm 1 lần ở lần đầu) — cùng quy tắc chỉ tiêu "File đã vẽ"
//   doiTrangThai — người SẢN XUẤT: mọi lượt đổi trạng thái (cùng danh sách "Đổi trạng thái đơn" của trang)
//   chayMayXong — người SẢN XUẤT: số đơn chạy máy xong (ảnh "đã sản xuất", mỗi đơn 1 lần) — cùng chỉ tiêu "Đơn đã chạy máy"
// Trục thời gian TỰ ĐỘNG (người dùng chốt): 1 ngày -> theo giờ; tới 62 ngày -> theo ngày; dài hơn -> theo tuần (bắt đầu thứ Hai).
// Giờ / ngày tính theo giờ Việt Nam. dsNguoi: [{ ten, vaiTro }]; locDon như layHoatDongCuaToi.
const MOT_NGAY_MS = 86400000;
const ngayVN = d => new Date(d.getTime() + 7 * 3600000).toISOString().slice(0, 10); // 'YYYY-MM-DD' theo giờ VN
const soNgay = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / MOT_NGAY_MS;
const tuNgaySo = n => new Date(n * MOT_NGAY_MS).toISOString().slice(0, 10);
function bieuDoHoatDongNhom({ dsNguoi, tuNgay, denNgay, locDon = null, bayGio = new Date() }) {
  const theoTen = new Map(dsNguoi.map(n => [n.ten, []]));
  for (const r of nhatKyDbService.layTatCaLichSuHoatDong()) {
    const ds = theoTen.get(r.NguoiDung);
    if (ds && trongKhoangThoiGian(r.ThoiGian, tuNgay, denNgay) && (!locDon || locDon(r.STT_Key))) ds.push(r);
  }
  // Sự kiện (thời điểm) theo người + chỉ số
  const lanDauTheoDon = (list, dk) => { // mỗi đơn 1 lần — lấy lần SỚM nhất trong khoảng
    const m = new Map();
    for (const x of list) if (dk(x) && (!m.has(x.sttKey) || x.thoiGian < m.get(x.sttKey))) m.set(x.sttKey, x.thoiGian);
    return [...m.values()];
  };
  const suKien = dsNguoi.map(n => {
    const hd = phanLoaiHoatDong(theoTen.get(n.ten));
    return {
      ten: n.ten, vaiTro: n.vaiTro,
      veFile: lanDauTheoDon(hd.doiTrangThai, x => x.cot === 'TRANG_THAI_VE_FILE' && x.sang === 'Đã vẽ file'),
      doiTrangThai: hd.doiTrangThai.map(x => x.thoiGian),
      chayMayXong: lanDauTheoDon(hd.uploadAnh, x => x.moc === 'da_san_xuat'),
    };
  });
  // Khoảng ngày: theo bộ lọc; "Toàn bộ" (không có tuNgay) -> từ sự kiện sớm nhất
  // reduce thay vì Math.min(...) — "Toàn bộ" có thể rất nhiều mốc, spread quá lớn sẽ lỗi RangeError
  const somNhat = suKien.flatMap(s => [...s.veFile, ...s.doiTrangThai, ...s.chayMayXong])
    .reduce((min, t) => { const ms = new Date(t).getTime(); return ms < min ? ms : min; }, Infinity);
  const homNay = ngayVN(bayGio);
  const tu = /^\d{4}-\d{2}-\d{2}$/.test(tuNgay || '') ? tuNgay : (somNhat < Infinity ? ngayVN(new Date(somNhat)) : homNay);
  let den = /^\d{4}-\d{2}-\d{2}$/.test(denNgay || '') ? denNgay : homNay;
  if (den > homNay && tu <= homNay) den = homNay; // "Tuần này"/"Tháng này": không vẽ các ngày chưa tới (toàn số 0, dễ hiểu nhầm)
  const nTu = soNgay(tu), nDen = Math.max(soNgay(den), nTu);
  const soNgayKhoang = nDen - nTu + 1;
  const donVi = soNgayKhoang === 1 ? 'gio' : soNgayKhoang <= 62 ? 'ngay' : 'tuan';
  const nThuHaiDau = nTu - ((new Date(nTu * MOT_NGAY_MS).getUTCDay() + 6) % 7); // thứ Hai của tuần chứa ngày đầu
  const nhan = [];
  if (donVi === 'gio') for (let h = 0; h < 24; h++) nhan.push(`${h}h`);
  else if (donVi === 'ngay') for (let n = nTu; n <= nDen; n++) { const s = tuNgaySo(n); nhan.push(`${+s.slice(8, 10)}/${+s.slice(5, 7)}`); }
  else for (let n = nThuHaiDau; n <= nDen; n += 7) { const s = tuNgaySo(n); nhan.push(`Tuần ${+s.slice(8, 10)}/${+s.slice(5, 7)}`); }
  const viTri = t => {
    const d = new Date(t);
    if (isNaN(d)) return -1;
    const vn = new Date(d.getTime() + 7 * 3600000);
    if (donVi === 'gio') return vn.getUTCHours();
    const n = soNgay(vn.toISOString().slice(0, 10));
    return donVi === 'ngay' ? n - nTu : Math.floor((n - nThuHaiDau) / 7);
  };
  const dem = ds => {
    const so = new Array(nhan.length).fill(0);
    for (const t of ds) { const i = viTri(t); if (i >= 0 && i < so.length) so[i]++; }
    return so;
  };
  const duong = (vaiTro, k) => suKien.filter(s => s.vaiTro === vaiTro).map(s => ({ ten: s.ten, so: dem(s[k]) }));
  return {
    donVi, tuNgay: tu, denNgay: den, nhan,
    veFile: duong('ve_file', 'veFile'),
    doiTrangThai: duong('san_xuat', 'doiTrangThai'),
    chayMayXong: duong('san_xuat', 'chayMayXong'),
  };
}

// Đếm số ĐƠN DUY NHẤT khớp điều kiện trong 1 mảng log (Set theo STT_Key) — tránh đếm trùng 1 đơn
// nhiều lần nếu có nhiều lượt ghi log cho cùng đơn trong cùng khoảng thời gian (vd vẽ lại file sau
// khi bị lỗi sản xuất cần làm lại).
function demSoDonDuyNhat(list, dieuKien) {
  return new Set(list.filter(dieuKien).map(x => x.sttKey)).size;
}

function tongSoLuongTheoDon(list, dieuKien, slTheoStt) {
  const cacStt = new Set(list.filter(dieuKien).map(x => x.sttKey));
  return [...cacStt].reduce((tong, stt) => tong + (slTheoStt.get(stt) || 0), 0);
}

// Chỉ tiêu công việc theo vai trò (bổ sung 08/09/2026, xem
// docs/superpowers/specs/2026-09-08-chi-tieu-hoat-dong-theo-vai-tro-design.md) — dùng chung cho CẢ
// "Hoạt động của tôi" (routes/hoatDong.js, 1 người) LẪN báo cáo "Hiệu suất theo người" (routes/reports.js,
// nhiều người — xem docs/superpowers/specs/2026-09-08-hieu-suat-theo-nguoi-design.md). Nhận `hoatDong`
// đúng hình dạng trả về từ layHoatDongCuaToi() (hoặc bucket tương đương tự dựng cho từng người ở
// reports.js) + `slTheoStt` (Map STT_Key -> SO_LUONG, bên gọi tự đọc orderService.getAll() rồi truyền
// vào) — KHÔNG tự đọc orderService ở đây để logService.js không phụ thuộc ngược orderService.
function tinhChiTieuCongViec(hoatDong, slTheoStt) {
  const laDaSanXuat = x => x.moc === 'da_san_xuat';
  const laDongGoi = x => x.moc === 'dong_goi';
  const laDaLayPhoi = x => x.cot === 'TRANG_THAI_PHOI' && x.sang === 'Đã lấy phôi';
  const laDaVeFile = x => x.cot === 'TRANG_THAI_VE_FILE' && x.sang === 'Đã vẽ file';

  return {
    soDonDaChayMay: demSoDonDuyNhat(hoatDong.uploadAnh, laDaSanXuat),
    tongSlDaChayMay: tongSoLuongTheoDon(hoatDong.uploadAnh, laDaSanXuat, slTheoStt),
    soFileDaVe: demSoDonDuyNhat(hoatDong.doiTrangThai, laDaVeFile),
    tongSlDaVe: tongSoLuongTheoDon(hoatDong.doiTrangThai, laDaVeFile, slTheoStt),
    soDonDaLayPhoi: demSoDonDuyNhat(hoatDong.doiTrangThai, laDaLayPhoi),
    tongSlPhoiDaLay: hoatDong.tongSoLuongPhoiDaLay || 0,
    soDonDaDongGoi: demSoDonDuyNhat(hoatDong.uploadAnh, laDongGoi),
    tongSlDaDongGoi: tongSoLuongTheoDon(hoatDong.uploadAnh, laDongGoi, slTheoStt),
  };
}

module.exports = {
  ghiLog, ghiLogNhieu, layLichSuTheoDon, ghiNhatKyQuetHangLoat, layHoatDongGanDay, layLichSuChuyenSangTrangThai,
  layHoatDongCuaToi, tinhChiTieuCongViec, trongKhoangThoiGian, bieuDoHoatDongNhom,
};
