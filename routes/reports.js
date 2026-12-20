const express = require('express');
const router = express.Router();
const path = require('path');
const crypto = require('crypto');
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const orderService = require('../services/orderService');
const { layDanhSachKhachHang, layBanDoTenKhachHang } = require('../services/khachHangService');
const { layLichSuChuyenSangTrangThai, tinhChiTieuCongViec, trongKhoangThoiGian, ghiLogNhieu } = require('../services/logService');
const { taoPdfThueTeamKhac, taoCsvThueTeamKhac, taoXlsxThueTeamKhac, MAC_DINH_THU_MUC_DRIVE, ghiChuXuongHienThi } = require('../services/thueTeamKhacService');
const { docMaDonTuPdf } = require('../services/docMaDonTuPdf');
const multer = require('multer');
const taiKhoanService = require('../services/taiKhoanService');
const nhatKyDbService = require('../services/nhatKyDbService');
const { laAdmin, laSuperAdmin } = require('../middleware/auth');
const { parseNgay, dinhDangNgay, dinhDangNgayGioVN, dinhDangNgayGioNgan, bienGioiNgayVN, thoiGianVNISOString } = require('../services/dateUtils');
const { taoQRCodeBuffer, KICH_THUOC_QR_CHUAN_DPI_MM } = require('../services/qrService');
const { taiDsAnh } = require('../services/anhNguonService');
const { chayVoiMaDon, uploadPdfChiaSe, layFolderIdTuLinkDrive } = require('../services/driveService');
const caiDat = require('../services/caiDatDbService');
const { layAnhThietKeTuThuVien } = require('../services/thuVien/anhInDonService');
const { DANH_SACH_TRANG_THAI_BAO_CAO, GIA_TRI_LOC_TRONG, khopGiaTriLoc } = require('../data/pipelineTinhTrang');
const { requireLogin } = require('../middleware/auth');

router.use(requireLogin); // mọi vai trò đăng nhập đều dùng được trang Báo cáo

const FONT_REGULAR = path.join(__dirname, '..', 'fonts', 'NotoSans-Regular.ttf');
const FONT_BOLD = path.join(__dirname, '..', 'fonts', 'NotoSans-Bold.ttf');

// 3 mẫu xuất RIÊNG — 3 nút in nhanh ở trang Đơn hàng LUÔN gửi kèm đúng các ô lọc đang hiển thị trên
// trang (trạng thái, phôi, vẽ file, ngày, từ khoá...). Cả 3 mẫu ('phoi_ao_gop', 'don_can_in',
// 'tracking') giờ dùng CHUNG ĐÚNG 1 cách lọc — layDonDaLoc() chỉ còn gọi locDon(rows, query), không
// còn ép thêm điều kiện riêng nào cho từng mẫu nữa (CẬP NHẬT 04/09/2026, theo yêu cầu người dùng —
// trước đó 'phoi_ao_gop'/'tracking' có mặc định riêng khi không lọc gì, nhưng người dùng muốn LUÔN
// in đúng 100% theo bộ lọc đang hiển thị, kể cả khi không lọc gì thì in TOÀN BỘ đơn). 'mau' giờ CHỈ
// còn quyết định ĐỊNH DẠNG file xuất (cột, tiêu đề, nhóm — xem xayDungBaoCaoDangBang()/veTheDonPdf()),
// không còn ảnh hưởng gì tới việc đơn nào được đưa vào danh sách in nữa.
// Đổi từ 'Đã đóng gói' sang 'Đã sản xuất' (09/09/2026 lần 3, XOÁ "Đã đóng gói" khỏi hệ thống — xem
// data/pipelineTinhTrang.js): đây vẫn là trạng thái NGAY TRƯỚC "ĐÃ DÁN TEM" (chỉ đổi tên trạng thái
// dùng để suy mẫu — không liên quan gì tới việc "ĐÃ DÁN TEM" đạt được bằng cách nào, xem routes/photos.js).
const TRANG_THAI_TRACKING = 'Đã sản xuất'; // chỉ còn dùng để TỰ SUY mẫu 'tracking' khi không truyền 'mau' (xem xacDinhMau)

function locDon(rows, { stt, sttKeys, giuThuTu, tuNgay, denNgay, khachHang, trangThai, trangThaiPhoi, trangThaiVeFile, tuKhoa }) {
  // 'stt' — dùng riêng cho nút "IN ĐƠN" ở trang chi tiết 1 đơn (order.html): khớp CHÍNH XÁC theo
  // STT_Key, bỏ qua mọi điều kiện lọc khác kể cả yêu cầu phải có ngày lên đơn hợp lệ ở nhánh dưới.
  // Không dùng lại 'tuKhoa' (so khớp CHUỖI CON) vì có thể khớp nhầm sang đơn khác có STT_Key
  // chứa STT_Key này làm chuỗi con (vd "DH100" nằm trong "DH1000").
  if (stt) return rows.filter(r => r.STT_Key === stt);

  // 'sttKeys' — dùng cho các nút "IN ... ĐANG CHỌN" ở trang Đơn hàng: khớp CHÍNH XÁC theo danh sách
  // STT_Key đã tick chọn, bỏ qua MỌI bộ lọc khác đang hiển thị trên trang (giống tinh thần của 'stt'
  // ở trên, chỉ khác là nhiều đơn thay vì 1). Chuẩn hoá về mảng vì 2 nơi gọi truyền khác kiểu: body
  // JSON (POST /don-can-in/bat-dau) luôn là mảng, còn query string (GET /pdf, ?sttKeys=...&sttKeys=...)
  // qua Express chỉ ra mảng khi có TỪ 2 GIÁ TRỊ TRỞ LÊN — chỉ tick 1 đơn thì ra chuỗi đơn lẻ.
  if (sttKeys) {
    const ds = Array.isArray(sttKeys) ? sttKeys : [sttKeys];
    if (ds.length > 0) {
      // giuThuTu (29/09/2026) — "IN ĐƠN TỪ FILE PHÔI": in đúng thứ tự mã trong file DSPhoiAoTongHop thay vì thứ tự Sheet.
      if (giuThuTu) {
        const theoKey = new Map(rows.map(r => [r.STT_Key, r]));
        return [...new Set(ds)].map(k => theoKey.get(k)).filter(Boolean);
      }
      const set = new Set(ds);
      return rows.filter(r => set.has(r.STT_Key));
    }
  }

  return rows.filter(r => {
    const ngay = parseNgay(r.NGAY_LEN_DON);
    if (!ngay) return false;
    if (tuNgay && ngay < parseNgay(tuNgay)) return false;
    if (denNgay && ngay > parseNgay(denNgay)) return false;
    if (khachHang && r.MA_KHACH_HANG !== khachHang) return false;
    if (trangThai && !khopGiaTriLoc(r.TRANG_THAI_XUONG, trangThai)) return false;
    if (trangThaiPhoi && !khopGiaTriLoc(r.TRANG_THAI_PHOI, trangThaiPhoi)) return false;
    if (trangThaiVeFile && !khopGiaTriLoc(r.TRANG_THAI_VE_FILE, trangThaiVeFile)) return false;
    if (tuKhoa) {
      const tk = tuKhoa.toLowerCase();
      const khop = (r.MA_KHACH_HANG || '').toLowerCase().includes(tk) || (r.STT_Key || '').toLowerCase().includes(tk);
      if (!khop) return false;
    }
    return true;
  });
}

// Chọn mẫu file xuất. Ưu tiên tham số 'mau' nếu có (nút in nhanh ở trang Đơn hàng ép cứng đúng mẫu).
// Không có 'mau' thì chỉ còn suy được mẫu 'tracking' theo TRANG_THAI_XUONG như cũ — 'phoi_ao_gop' và
// 'don_can_in' không còn suy tự động được nữa (xem chú thích ở khai báo hằng số phía trên).
function xacDinhMau(query) {
  const { mau, trangThai } = query;
  if (mau === 'don_can_in' || mau === 'phoi_ao_gop' || mau === 'tracking' || mau === 'hai_quan') return mau;
  if (trangThai === TRANG_THAI_TRACKING) return 'tracking';
  return 'chi_tiet';
}

async function layDonDaLoc(query, user) {
  const { rows } = await orderService.getAll();
  // Lọc theo Xưởng (bổ sung 13/09/2026) — admin xuất báo cáo/in ấn được toàn bộ, vai trò khác chỉ với
  // đơn cùng Xưởng (xem services/orderService.js#locTheoXuong).
  return locDon(orderService.locTheoXuong(rows, user), query);
}

// SỬA LẠI 24/09/2026, theo yêu cầu người dùng — bản sửa trước (hễ có sttKeys thì đổi hẳn dòng chữ
// thành "Danh sách: N đơn đã chọn thủ công") bị từ chối, chuyển sang hướng (a): CLIENT tự gửi kèm
// tuNgay/denNgay đang lọc trên trang khi in "...ĐANG CHỌN" (xem public/orders.html#inPhoiDangChon/
// inHaiQuanDangChon/inDonHangLoatCoTienDo) — hàm này KHÔNG cần biết gì về sttKeys nữa, chỉ việc đọc
// đúng tuNgay/denNgay như trước giờ vẫn làm cho luồng lọc thường.
//
// MỞ RỘNG THÊM 24/09/2026 (cùng ngày, người dùng test tiếp thấy trường Trạng thái/Kích thước vẫn hiện
// sai) — bản trên chỉ gửi/đọc đúng tuNgay+denNgay, bỏ sót MỌI bộ lọc khác đang hiển thị trên trang
// (Phôi/Vẽ file/Kích thước/Loại/Màu sắc/...). Giờ CLIENT gửi kèm TOÀN BỘ bộ lọc đang dùng (xem
// layBoLocDangDung() ở public/orders.html), hàm này liệt kê ĐỘNG đúng các bộ lọc THỰC SỰ có giá trị —
// tránh dòng thông tin dài lê thê với "Tất cả..." lặp lại cho mọi bộ lọc có thể có khi không lọc gì.
const NHAN_LOC_PHU = [
  ['trangThaiPhoi', 'Phôi'],
  ['trangThaiVeFile', 'Vẽ file'],
  ['canhBao', 'Mức cảnh báo'],
  ['xuong', 'Xưởng'],
  ['uuTien', 'Ưu tiên'],
  ['donNhieuAo', 'DonNhieuAo'],
  ['daMuaTracking', 'Đã mua Tracking'],
  ['maTracking', 'Mã Tracking'],
  ['nhomHang', 'Nhóm hàng'],
  ['tongQuat', 'Lọc tổng quát'],
  ['timDonHangLoat', 'Đơn hàng loạt'],
  ['loai', 'Loại'],
  ['kichThuoc', 'Kích thước'],
  ['mauSac', 'Màu sắc'],
  ['hangVanChuyen', 'Hãng vận chuyển'],
  ['quocGiaTracking', 'Quốc gia Tracking'],
  ['tinhTrang', 'Tình trạng'],
];

// Bộ lọc dạng cờ '1'/'0' -> chữ dễ đọc trên dòng thông tin lọc của file xuất.
const GIA_TRI_HIEN_THI_LOC = {
  uuTien: { 1: 'Đơn ưu tiên', 0: 'Đơn thường' },
  donNhieuAo: { 1: 'Chỉ DonNhieuAo', 0: 'Đơn lẻ' },
  nhomHang: { 1: 'NHÓM 1 - QUẦN ÁO', 2: 'NHÓM 2 - KHÔNG PHẢI QUẦN ÁO', CHUA: 'CHƯA PHÂN LOẠI' },
  tongQuat: { DA_SAN_XUAT: 'Đơn đã sản xuất', CHUA_SAN_XUAT: 'Đơn chưa sản xuất', GIAO_HOAN_HUY: 'Đơn đã giao/hoàn/hủy' },
};

function dongThongTinLoc(query, kieu) {
  const { tuNgay, denNgay, khachHang, trangThai, tuKhoa } = query;
  const khHienThi = khachHang || 'Tất cả khách hàng';
  const ttHienThi = trangThai === GIA_TRI_LOC_TRONG ? '(Trống)' : (trangThai || 'Tất cả trạng thái');
  const dongTuKhoa = tuKhoa ? ` · Từ khoá tìm kiếm: ${tuKhoa}` : '';
  const dongLocPhu = NHAN_LOC_PHU
    .filter(([key]) => query[key])
    .map(([key, nhan]) => `${nhan}: ${GIA_TRI_HIEN_THI_LOC[key] ? GIA_TRI_HIEN_THI_LOC[key][query[key]] || query[key] : query[key]}`)
    .join(' · ');
  const dongLocPhuHienThi = dongLocPhu ? ` · ${dongLocPhu}` : '';

  const dongThoiGian = kieu === 'tracking'
    ? `Khoảng thời gian: ${tuNgay || '(không giới hạn)'} ${denNgay || '(không giới hạn)'}`
    : `Khoảng thời gian: Từ ngày ${tuNgay || '(không giới hạn)'} đến ngày ${denNgay || '(không giới hạn)'}`;
  return `${dongThoiGian} · Khách hàng: ${khHienThi} · Trạng thái: ${ttHienThi}${dongTuKhoa}${dongLocPhuHienThi}`;
}

function dongNguoiXuatChuoi(tenNguoiXuat) {
  return `Người thực hiện trích xuất thông tin: ${tenNguoiXuat} · Thời gian trích xuất thông tin: ${dinhDangNgayGioVN()}`;
}

// Hậu tố ngày cho tên file tải về — ưu tiên dùng ngày đang lọc, không thì dùng ngày thực xuất file.
function ngayChoTenFile(query) {
  const ddmmyyyy = (d) => `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
  const tu = parseNgay(query.tuNgay);
  const den = parseNgay(query.denNgay);
  if (tu && den && tu.getTime() !== den.getTime()) return `${ddmmyyyy(tu)}_den_${ddmmyyyy(den)}`;
  if (tu) return ddmmyyyy(tu);
  return ddmmyyyy(new Date());
}

router.get('/khach-hang', async (req, res) => {
  const list = await layDanhSachKhachHang();
  res.json(list);
});

router.get('/trang-thai-theo-loc', async (req, res) => {
  const { tuNgay, denNgay, khachHang } = req.query;
  const { rows } = await orderService.getAll();
  const list = locDon(orderService.locTheoXuong(rows, req.session.user), { tuNgay, denNgay, khachHang });

  const dem = {};
  list.forEach(r => {
    const t = r.TRANG_THAI_XUONG || '(Trống)';
    dem[t] = (dem[t] || 0) + 1;
  });

  const ketQua = DANH_SACH_TRANG_THAI_BAO_CAO.map(trangThai => ({ trangThai, soDon: dem[trangThai] || 0 }));

  res.json({ tongSoDon: list.length, trangThai: ketQua });
});

// Tên trạng thái lỗi HIỆN TẠI, cộng thêm tên CŨ trước khi đổi pipeline (xem data/pipelineTinhTrang.js
// — script migrate không sửa lại lịch sử cũ, nên vẫn cần so khớp cả 2 tên mới không bỏ sót lỗi cũ).
// Tên trạng thái lỗi qua 3 thế hệ đặt tên (cũ nhất trước, mới nhất sau) — script migrate không sửa
// lại lịch sử cũ nên vẫn cần so khớp đủ cả 3 mới không bỏ sót lỗi xảy ra ở các bản pipeline trước.
const TRANG_THAI_LOI = ['ĐƠN LỖI CẦN LÀM LẠI', 'B4.3_ĐƠN LỖI CẦN LÀM LẠI', 'LỖI SẢN XUẤT CẦN LÀM LẠI'];

// Tên trạng thái "Đã sản xuất" hiện tại + tên cũ (xem data/pipelineTinhTrang.js), dùng để tra
// "người sản xuất" từ lịch sử — dùng chung cho cả bảng lỗi sản xuất và bảng hoàn đơn.
const TINH_TRANG_SAN_XUAT = ['Đã sản xuất', 'B4.1_Đơn đã sản xuất', 'B5.2_Đơn chưa đóng gói'];
const KHONG_XAC_DINH_NGUOI_SAN_XUAT = 'Không xác định do đã sửa trên GGSheet không qua app';

// "Người sản xuất": đơn hàng không lưu trực tiếp trường này — tra LỊCH SỬ (LichSuHoatDong) tìm lần
// GẦN NHẤT đơn được chuyển sang "Đã sản xuất" TÍNH ĐẾN HIỆN TẠI (không phân biệt theo từng lần lỗi
// nếu đơn lỗi rồi sản xuất lại nhiều lần — lấy đơn giản 1 lần gần nhất chung cho mọi mục đích hiển
// thị). Không tìm được (log bị xoá, hoặc sửa trực tiếp trên Sheet không qua app) thì trả về null —
// nơi gọi tự thay bằng KHONG_XAC_DINH_NGUOI_SAN_XUAT.
async function layNguoiSanXuatTheoDon() {
  const lanSanXuat = await layLichSuChuyenSangTrangThai(TINH_TRANG_SAN_XUAT);
  const ketQua = {};
  for (const l of lanSanXuat) {
    const hienTai = ketQua[l.sttKey];
    if (!hienTai || new Date(l.thoiGian) > new Date(hienTai.thoiGian)) ketQua[l.sttKey] = l;
  }
  return ketQua;
}

// Số tuần trong năm theo lịch — dùng thống nhất với cách tính "theo tuần" đã có ở Dashboard
function soTuanTrongNam(d) {
  const dauNam = new Date(d.getFullYear(), 0, 1);
  return Math.ceil(((d - dauNam) / 86400000 + dauNam.getDay() + 1) / 7);
}

// Thống kê tỷ lệ lỗi sản xuất (LỖI SẢN XUẤT CẦN LÀM LẠI) theo loại sản phẩm / tuần.
// LƯU Ý QUAN TRỌNG: đây là trạng thái THOÁNG QUA — đơn lỗi được set tay làm lại từ phôi/file, nên
// sau 1 thời gian sẽ không còn ở trạng thái này nữa. KHÔNG thể đếm bằng cách lọc TRANG_THAI_XUONG hiện tại
// (hầu hết đơn từng lỗi trong quá khứ giờ đã không còn ở trạng thái lỗi nữa). Phải tính từ LỊCH SỬ
// (mỗi lần có đơn được CHUYỂN SANG trạng thái lỗi tính là 1 lần lỗi, dù sau đó đã được làm lại hay chưa).
// "Người sản xuất" (khác với "Người chuyển" — người bấm chuyển đơn SANG trạng thái lỗi): người đã
// thực hiện lần "Đã sản xuất" gần nhất của đơn đó — cho biết vấn đề chất lượng là ở khâu sản xuất nào.
router.get('/thong-ke-loi', async (req, res) => {
  const { tuNgay, denNgay } = req.query;
  const user = req.session.user;

  const lanLoi = await layLichSuChuyenSangTrangThai(TRANG_THAI_LOI);
  // Dùng bienGioiNgayVN() thay vì new Date(ngay + 'T00:00:00') trần (bổ sung 20/09/2026, phát hiện qua
  // rà soát bảo mật) — l.thoiGian LUÔN có hậu tố +07:00 (thời điểm tuyệt đối đúng), biên trần bị đọc
  // theo giờ server (UTC) thay vì giờ VN, lệch nguyên 7 tiếng — xem services/dateUtils.js#bienGioiNgayVN.
  const locTheoNgayTruocXuong = lanLoi.filter(l => {
    const d = new Date(l.thoiGian);
    if (isNaN(d)) return false;
    if (tuNgay && d < bienGioiNgayVN(tuNgay, false)) return false;
    if (denNgay && d > bienGioiNgayVN(denNgay, true)) return false;
    return true;
  });

  const { rows: donHang } = await orderService.getAll();
  const banDoDon = {};
  donHang.forEach(r => { banDoDon[r.STT_Key] = r; });
  // Lọc theo Xưởng (bổ sung 13/09/2026) — bỏ các lượt lỗi thuộc đơn KHÔNG cùng Xưởng với người xem
  // (kể cả đơn không còn tìm thấy trong Sheet, coi như không rõ quyền = ẩn với người thường). Phải lọc
  // SAU khi có banDoDon (tra cứu order theo sttKey) vì log lịch sử không tự có sẵn XUONG.
  const locTheoNgay = locTheoNgayTruocXuong.filter(l => {
    const don = banDoDon[l.sttKey];
    return don ? orderService.coQuyenTheoXuong(user, don) : laSuperAdmin(user.vaiTro);
  });

  const nguoiSanXuatTheoDon = await layNguoiSanXuatTheoDon();

  // theoTeam ĐÃ BỎ 23/09/2026, theo yêu cầu người dùng (không dùng dữ liệu Team nữa, xem
  // services/taiKhoanService.js#CAC_COT) — cùng lúc bỏ cột "Team" ở bảng chi tiết bên dưới.
  const theoLoai = {}, theoTuan = {};
  const chiTiet = [];
  // theoDon (05/10/2026, theo yêu cầu người dùng — bấm ô "Tỷ lệ lỗi sản xuất" ở BĐK): mỗi đơn 1 dòng, số lần bị chuyển
  // sang lỗi TRONG KỲ + lần gần nhất (vòng lặp đi từ mới -> cũ nên lần gặp đầu tiên là gần nhất). Không cắt 200 như chiTiet.
  const theoDon = new Map();
  const locTheoNgaySapXep = [...locTheoNgay].sort((a, b) => (a.thoiGian < b.thoiGian ? 1 : -1)); // sắp theo chuỗi ISO gốc — mới nhất trước
  for (const l of locTheoNgaySapXep) {
    const don = banDoDon[l.sttKey];
    const loai = (don && don.LOAI) || '(Không rõ loại)';
    const d = new Date(l.thoiGian);
    const nhanTuan = `${d.getFullYear()}-T${String(soTuanTrongNam(d)).padStart(2, '0')}`;

    theoLoai[loai] = (theoLoai[loai] || 0) + 1;
    theoTuan[nhanTuan] = (theoTuan[nhanTuan] || 0) + 1;

    const daCo = theoDon.get(l.sttKey);
    if (daCo) daCo.soLan++;
    else {
      theoDon.set(l.sttKey, {
        sttKey: l.sttKey, soLan: 1, lanCuoi: dinhDangNgayGioNgan(d),
        tieuDe: don ? orderService.tieuDeSanPham(don) : '', trangThai: don ? (don.TRANG_THAI_XUONG || '') : '',
        khachHang: don ? (don.MA_KHACH_HANG || '') : '',
      });
    }

    chiTiet.push({
      sttKey: l.sttKey, loai, nguoiDung: l.nguoiDung || '(Không rõ)',
      thoiGian: dinhDangNgayGioNgan(d), khachHang: don ? (don.MA_KHACH_HANG || '') : '',
      nguoiSanXuat: (nguoiSanXuatTheoDon[l.sttKey] && nguoiSanXuatTheoDon[l.sttKey].nguoiDung) || KHONG_XAC_DINH_NGUOI_SAN_XUAT,
    });
  }

  res.json({
    tongSoLoi: locTheoNgay.length,
    theoLoai, theoTuan,
    chiTiet: chiTiet.slice(0, 200),
    theoDon: [...theoDon.values()],
  });
});

// Thống kê đơn HOÀN (REFUNDED_Hoàn đơn) — danh sách từ trạng thái HIỆN TẠI (khác với lỗi sản xuất:
// REFUNDED là trạng thái CUỐI CÙNG, đơn giữ nguyên ở đó mãi nên không cần tra lịch sử). Tổng hợp
// theo khách hàng/loại sản phẩm/tuần, kèm GHI_CHU của từng đơn để xem nguyên nhân hoàn.
router.get('/thong-ke-hoan-don', async (req, res) => {
  const { tuNgay, denNgay } = req.query;
  const { rows } = await orderService.getAll();
  const dsDonHoan = await orderService.ganTenKhachHang(
    orderService.locTheoXuong(rows, req.session.user).filter(r => r.TRANG_THAI_XUONG === 'REFUNDED_Hoàn đơn')
  );

  const locTheoNgay = dsDonHoan.filter(r => {
    const ngay = parseNgay(r.NGAY_LEN_DON);
    if (!ngay) return false;
    if (tuNgay && ngay < parseNgay(tuNgay)) return false;
    if (denNgay && ngay > parseNgay(denNgay)) return false;
    return true;
  });

  const nguoiSanXuatTheoDon = await layNguoiSanXuatTheoDon();

  const theoKhachHang = {}, theoLoai = {}, theoTuan = {};
  const chiTiet = [];

  for (const don of [...locTheoNgay].sort((a, b) => {
    const da = parseNgay(a.NGAY_LEN_DON), db = parseNgay(b.NGAY_LEN_DON);
    return (db || 0) - (da || 0); // mới nhất trước
  })) {
    const kh = don.TenKhachHang || don.MA_KHACH_HANG || '(Không rõ)';
    const loai = don.LOAI || '(Không rõ loại)';
    const ngay = parseNgay(don.NGAY_LEN_DON);
    const nhanTuan = ngay ? `${ngay.getFullYear()}-T${String(soTuanTrongNam(ngay)).padStart(2, '0')}` : '(Không rõ)';

    theoKhachHang[kh] = (theoKhachHang[kh] || 0) + 1;
    theoLoai[loai] = (theoLoai[loai] || 0) + 1;
    theoTuan[nhanTuan] = (theoTuan[nhanTuan] || 0) + 1;

    chiTiet.push({
      sttKey: don.STT_Key,
      khachHang: kh,
      loai,
      kichThuoc: don.KICH_THUOC || '',
      mauSac: don.MAU_SAC || '',
      ngayLenDon: dinhDangNgay(don.NGAY_LEN_DON),
      ghiChu: don.GHI_CHU || '(Không có ghi chú)',
      nguoiSanXuat: (nguoiSanXuatTheoDon[don.STT_Key] && nguoiSanXuatTheoDon[don.STT_Key].nguoiDung) || KHONG_XAC_DINH_NGUOI_SAN_XUAT,
    });
  }

  res.json({ tongSoHoan: locTheoNgay.length, theoKhachHang, theoLoai, theoTuan, chiTiet });
});

// ============================================================
// THỐNG KÊ THỜI GIAN CHẠY MÁY (Đang chạy máy -> Đã sản xuất)
// ============================================================
const TRANG_THAI_BAT_DAU_CHAY_MAY = 'Đang chạy máy';

// Định dạng số mili-giây thành chuỗi dễ đọc kiểu "1 ngày 3 giờ 20 phút" — bỏ đơn vị bằng 0, luôn
// hiện ít nhất 1 đơn vị (vd "0 phút" nếu chưa tới 1 phút).
function dinhDangThoiLuong(ms) {
  if (ms === null || ms === undefined || isNaN(ms)) return '';
  const tongPhut = Math.max(0, Math.round(ms / 60000));
  const ngay = Math.floor(tongPhut / 1440);
  const gio = Math.floor((tongPhut % 1440) / 60);
  const phut = tongPhut % 60;
  const phan = [];
  if (ngay > 0) phan.push(`${ngay} ngày`);
  if (gio > 0) phan.push(`${gio} giờ`);
  if (phut > 0 || phan.length === 0) phan.push(`${phut} phút`);
  return phan.join(' ');
}

// Ghép mỗi lần chuyển sang "Đang chạy máy" (điểm bắt đầu) với lần chuyển sang "Đã sản xuất" KẾ TIẾP
// ngay sau đó của CÙNG 1 đơn (điểm kết thúc) — không phải lần gần nhất, vì 1 đơn có thể chạy máy
// nhiều lần nếu bị lỗi rồi làm lại (mỗi lần chạy máy hoàn chỉnh là 1 dòng riêng trong kết quả).
// 2 trường hợp CỐ Ý bỏ qua (đã xác nhận với người dùng — chỉ tính lần chạy đã xong):
//   - "Đang chạy máy" chưa có "Đã sản xuất" theo sau (đơn còn đang chạy dở, hoặc bị chuyển sang lỗi
//     sản xuất thay vì hoàn thành bình thường).
//   - "Đã sản xuất" không tìm được điểm bắt đầu tương ứng — dữ liệu cũ trước 26/08/2026 (lúc chưa
//     bắt buộc phải qua "Đang chạy máy" mới được "Đã sản xuất", xem orderService.kiemTraTinhHopLy
//     quy tắc 3) có thể rơi vào trường hợp này. Không suy đoán thời lượng cho các trường hợp này.
async function layThoiGianChayMayTheoDon() {
  const [dsBatDau, dsKetThuc] = await Promise.all([
    layLichSuChuyenSangTrangThai(TRANG_THAI_BAT_DAU_CHAY_MAY),
    layLichSuChuyenSangTrangThai(TINH_TRANG_SAN_XUAT),
  ]);

  const theoDon = {};
  dsBatDau.forEach(e => (theoDon[e.sttKey] = theoDon[e.sttKey] || []).push({ ...e, loai: 'BAT_DAU' }));
  dsKetThuc.forEach(e => (theoDon[e.sttKey] = theoDon[e.sttKey] || []).push({ ...e, loai: 'KET_THUC' }));

  const lanChay = [];
  Object.entries(theoDon).forEach(([sttKey, events]) => {
    events.sort((a, b) => new Date(a.thoiGian) - new Date(b.thoiGian));
    let dangCho = null; // lần "Đang chạy máy" đang chờ ghép với "Đã sản xuất" kế tiếp
    for (const ev of events) {
      if (ev.loai === 'BAT_DAU') {
        // Nếu đang có 1 BẮT ĐẦU chưa khớp được KẾT THÚC nào (chạy dở/bị chuyển sang lỗi giữa
        // chừng) thì bỏ nó, thay bằng lần BẮT ĐẦU mới nhất này — chỉ tính lần chạy có đủ cặp.
        dangCho = ev;
      } else if (ev.loai === 'KET_THUC' && dangCho) {
        const soMs = new Date(ev.thoiGian) - new Date(dangCho.thoiGian);
        if (soMs > 0) {
          lanChay.push({
            sttKey, nguoiVanHanh: dangCho.nguoiDung || '(Không rõ)',
            batDau: dangCho.thoiGian, ketThuc: ev.thoiGian, soMs,
          });
        }
        dangCho = null;
      }
    }
  });

  return lanChay;
}

router.get('/thoi-gian-chay-may', async (req, res) => {
  const { tuNgay, denNgay } = req.query;
  const user = req.session.user;

  // Lọc theo NGÀY BẮT ĐẦU chạy máy (không phải ngày lên đơn) — đúng ý nghĩa "trong khoảng thời gian
  // này xưởng chạy máy như thế nào".
  const tatCaLanChay = await layThoiGianChayMayTheoDon();
  // bienGioiNgayVN() — cùng lý do đã sửa ở /thong-ke-loi phía trên (l.batDau cũng là ThoiGian +07:00).
  const lanChayTruocXuong = tatCaLanChay.filter(l => {
    const d = new Date(l.batDau);
    if (isNaN(d)) return false;
    if (tuNgay && d < bienGioiNgayVN(tuNgay, false)) return false;
    if (denNgay && d > bienGioiNgayVN(denNgay, true)) return false;
    return true;
  });

  const { rows: donHang } = await orderService.getAll();
  const banDoDon = {};
  donHang.forEach(r => { banDoDon[r.STT_Key] = r; });
  // Lọc theo Xưởng (bổ sung 13/09/2026) — cùng cách /thong-ke-loi ở trên (log không tự có XUONG, phải
  // tra qua banDoDon).
  const lanChay = lanChayTruocXuong.filter(l => {
    const don = banDoDon[l.sttKey];
    return don ? orderService.coQuyenTheoXuong(user, don) : laSuperAdmin(user.vaiTro);
  });
  const banDoTenKH = await layBanDoTenKhachHang();

  const theoNguoiVanHanh = {}, theoLoai = {}, theoTuan = {};
  let tongMs = 0;

  const chiTiet = lanChay.map(l => {
    const don = banDoDon[l.sttKey];
    const loai = (don && don.LOAI) || '(Không rõ loại)';
    const d = new Date(l.batDau);
    const nhanTuan = `${d.getFullYear()}-T${String(soTuanTrongNam(d)).padStart(2, '0')}`;

    tongMs += l.soMs;

    if (!theoNguoiVanHanh[l.nguoiVanHanh]) theoNguoiVanHanh[l.nguoiVanHanh] = { soLan: 0, tongMs: 0 };
    theoNguoiVanHanh[l.nguoiVanHanh].soLan++;
    theoNguoiVanHanh[l.nguoiVanHanh].tongMs += l.soMs;

    if (!theoLoai[loai]) theoLoai[loai] = { soLan: 0, tongMs: 0 };
    theoLoai[loai].soLan++;
    theoLoai[loai].tongMs += l.soMs;

    if (!theoTuan[nhanTuan]) theoTuan[nhanTuan] = { soLan: 0, tongMs: 0 };
    theoTuan[nhanTuan].soLan++;
    theoTuan[nhanTuan].tongMs += l.soMs;

    return {
      sttKey: l.sttKey,
      khachHang: don ? (banDoTenKH[don.MA_KHACH_HANG] || don.MA_KHACH_HANG || '') : '',
      loai,
      nguoiVanHanh: l.nguoiVanHanh,
      batDau: dinhDangNgayGioNgan(l.batDau),
      ketThuc: dinhDangNgayGioNgan(l.ketThuc),
      thoiLuong: dinhDangThoiLuong(l.soMs),
      soMs: l.soMs,
    };
  }).sort((a, b) => b.soMs - a.soMs); // lâu nhất lên đầu — dễ thấy đơn bất thường ngay

  const gomNhom = (obj) => Object.fromEntries(
    Object.entries(obj)
      .sort((a, b) => b[1].soLan - a[1].soLan)
      .map(([k, v]) => [k, { soLan: v.soLan, trungBinh: dinhDangThoiLuong(v.tongMs / v.soLan) }])
  );

  res.json({
    tongSoLanChay: lanChay.length,
    trungBinhChung: lanChay.length ? dinhDangThoiLuong(tongMs / lanChay.length) : '',
    theoNguoiVanHanh: gomNhom(theoNguoiVanHanh),
    theoLoai: gomNhom(theoLoai),
    theoTuan: gomNhom(theoTuan),
    chiTiet: chiTiet.slice(0, 200),
  });
});

// ============================================================
// "HIỆU SUẤT THEO NGƯỜI" (bổ sung 08/09/2026, CHỈ ADMIN — xem
// docs/superpowers/specs/2026-09-08-hieu-suat-theo-nguoi-design.md) — bản "Hoạt động của tôi" (1
// người) mở rộng cho MỌI người thuộc 3 vai trò san_xuat/ve_file/nguoi_lay_phoi cùng lúc. Chặn THẬT ở
// server (không chỉ ẩn UI) vì đây là dữ liệu hiệu suất cá nhân từng nhân viên — khác các báo cáo khác
// trên trang này vốn mở cho mọi vai trò đăng nhập.
// ============================================================
const VAI_TRO_HIEU_SUAT = ['san_xuat', 've_file', 'nguoi_lay_phoi'];
const HANH_DONG_QUET_THANH_CONG_HS = ['QUET_KICH_BAN', 'QUET_KICH_BAN_HANG_LOAT'];
const COT_TRANG_THAI_CUA_DON_HS = ['TRANG_THAI_XUONG', 'TRANG_THAI_PHOI', 'TRANG_THAI_VE_FILE'];

router.get('/hieu-suat-theo-nguoi', async (req, res) => {
  if (!laAdmin(req.session.user.vaiTro)) {
    return res.status(403).json({ error: 'Chỉ admin mới được xem báo cáo hiệu suất theo người' });
  }

  const { tuNgay, denNgay } = req.query;

  const { rows: donRows } = await orderService.getAll();
  const logRows = nhatKyDbService.layTatCaLichSuHoatDong();
  // Phạm vi Xưởng (29/09/2026, theo yêu cầu người dùng — Bảng điều khiển): admin chỉ thấy nhân viên cùng Xưởng mình
  // phụ trách, và chỉ tính việc làm trên đơn thuộc các Xưởng đó (việc cho Xưởng khác không lộ qua con số).
  const trongPhamVi = taiKhoanService.phamViNhanVien(req.session.user);
  const nhanVienRows = taiKhoanService.layTatCa().filter(r => trongPhamVi(r.Xuong));
  // superadmin: null = giữ nguyên cách tính cũ (kể cả log của đơn đã xoá/không còn trong Sheet).
  const donTrongPhamVi = laSuperAdmin(req.session.user.vaiTro) ? null
    : new Set(orderService.locTheoXuong(donRows, req.session.user).map(r => r.STT_Key));

  const slTheoStt = new Map(donRows.map(r => [r.STT_Key, Number(r.SO_LUONG) || 0]));

  // Khởi tạo SẴN 1 giỏ rỗng cho MỌI tài khoản đang hoạt động thuộc 3 vai trò liên quan — kể cả người
  // CHƯA có hoạt động nào trong kỳ, để vẫn hiện đúng 0 thay vì thiếu hẳn khỏi báo cáo.
  const theoNguoi = new Map(); // ten -> { vaiTro, doiTrangThai: [], uploadAnh: [], tongSoLuongPhoiDaLay }
  nhanVienRows
    .filter(r => VAI_TRO_HIEU_SUAT.includes(r.VaiTro) && String(r.KichHoat).toUpperCase() === 'TRUE')
    .forEach(r => theoNguoi.set(r.Ten, { vaiTro: r.VaiTro, doiTrangThai: [], uploadAnh: [], tongSoLuongPhoiDaLay: 0 }));

  // Quét MỘT LƯỢT DUY NHẤT toàn bộ log, phân vào đúng giỏ của người ghi ra dòng đó — tránh đọc lại
  // tab LichSuHoatDong riêng cho từng người (N lượt đọc nếu làm vậy, lãng phí). Cùng cách nhận diện
  // hành động như layHoatDongCuaToi() (services/logService.js), rút gọn vì chỉ cần đủ trường cho
  // tinhChiTieuCongViec() dùng, không cần đủ chi tiết hiển thị timeline.
  for (const r of logRows) {
    const bucket = theoNguoi.get(r.NguoiDung);
    if (!bucket || (donTrongPhamVi && !donTrongPhamVi.has(r.STT_Key)) || !trongKhoangThoiGian(r.ThoiGian, tuNgay, denNgay)) continue;

    let chiTiet;
    try { chiTiet = JSON.parse(r.ChiTiet); } catch (e) { chiTiet = {}; }
    if (!chiTiet || typeof chiTiet !== 'object') chiTiet = {};

    if (HANH_DONG_QUET_THANH_CONG_HS.includes(r.HanhDong) || r.HanhDong === 'CHUYEN_TRANG_THAI_HANG_LOAT') {
      bucket.doiTrangThai.push({ sttKey: r.STT_Key, cot: chiTiet.cot || 'TRANG_THAI_XUONG', sang: chiTiet.sang || '' });
    } else if (r.HanhDong === 'CAP_NHAT_DON') {
      COT_TRANG_THAI_CUA_DON_HS.filter(cot => chiTiet[cot] !== undefined).forEach(cot => {
        bucket.doiTrangThai.push({ sttKey: r.STT_Key, cot, sang: chiTiet[cot] });
      });
    } else if (r.HanhDong === 'UPLOAD_ANH') {
      bucket.uploadAnh.push({ sttKey: r.STT_Key, moc: chiTiet.moc || '' });
    } else if (r.HanhDong === 'TRU_KHO_PHOI_TU_DON') {
      bucket.tongSoLuongPhoiDaLay += Number(chiTiet.soLuong) || 0;
    }
  }

  const ketQua = { san_xuat: [], ve_file: [], nguoi_lay_phoi: [] };
  for (const [ten, bucket] of theoNguoi) {
    ketQua[bucket.vaiTro].push({ ten, ...tinhChiTieuCongViec(bucket, slTheoStt) });
  }

  // Sắp mỗi nhóm theo đúng chỉ tiêu đếm CHÍNH của vai trò đó, giảm dần — người làm nhiều nhất lên đầu
  ketQua.san_xuat.sort((a, b) => b.soDonDaChayMay - a.soDonDaChayMay);
  ketQua.ve_file.sort((a, b) => b.soFileDaVe - a.soFileDaVe);
  ketQua.nguoi_lay_phoi.sort((a, b) => (b.soDonDaLayPhoi + b.soDonDaDongGoi) - (a.soDonDaLayPhoi + a.soDonDaDongGoi));

  // Thống kê hiện tại (16/11/2026, theo yêu cầu người dùng): đơn ĐANG chạy máy / đã vẽ file tính đến thời điểm này.
  const donXem = donTrongPhamVi ? orderService.locTheoXuong(donRows, req.session.user) : donRows;
  const dangChayMay = new Map();
  const daVeFile = new Map();
  for (const r of donXem) {
    if (r.DA_XOA === 'YES') continue;
    if (r.TRANG_THAI_XUONG === 'Đang chạy máy' && r.NGUOI_CHAY_MAY)
      dangChayMay.set(r.NGUOI_CHAY_MAY, (dangChayMay.get(r.NGUOI_CHAY_MAY) || 0) + 1);
    if (r.TRANG_THAI_VE_FILE === 'Đã vẽ file' && r.NGUOI_VE_FILE)
      daVeFile.set(r.NGUOI_VE_FILE, (daVeFile.get(r.NGUOI_VE_FILE) || 0) + 1);
  }
  ketQua.hienTai = {
    dangChayMay: [...dangChayMay.entries()].map(([ten, soDon]) => ({ ten, soDon })).sort((a, b) => b.soDon - a.soDon),
    daVeFile: [...daVeFile.entries()].map(([ten, soDon]) => ({ ten, soDon })).sort((a, b) => b.soDon - a.soDon),
  };

  res.json(ketQua);
});

// ============================================================
// MẪU "ĐƠN CẦN IN" (TRANG_THAI_PHOI = 'Đã lấy phôi') — mỗi đơn 1 thẻ có QR + 2 ảnh thật, khổ giấy 100x150mm
// (bằng khổ tem in phổ biến), 2 đơn/trang để đỡ tốn giấy khi in.
// ============================================================
const MM_TO_PT = 2.834645669;
function mmToPt(mm) { return mm * MM_TO_PT; }
const KHO_GIAY_MM = { rong: 100, cao: 150 };

function nhanDangDinhDangAnh(buffer) {
  if (!buffer || buffer.length < 4) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return 'jpeg';
  return null;
}

// Đo thời gian TỪNG BƯỚC riêng (QR / ảnh mẫu / ảnh mockup) — bổ sung 08/09/2026 để xác định ĐÚNG chỗ
// chậm thật khi người dùng báo "IN ĐƠN chậm": đã đo tay taoQRCodeBuffer() ~5ms/mã (không đáng kể) —
// nghi ngờ chính là 2 lượt TẢI ẢNH chạy song song (mạng thật tới MinIO/Google Drive/link ngoài, có
// thể tới cả trình duyệt ảo cho link Gemini — xem services/anhNguonService.js) chứ không phải QR.
// Log này CHỦ ĐỘNG giữ lại (không phải tạm thời) — chi phí gần như 0, giúp chẩn đoán nhanh nếu về
// sau lại có đơn/nguồn ảnh nào đó gây chậm.
async function doThoiGian(nhan, fn) {
  const t0 = Date.now();
  const ketQua = await fn();
  console.log(`[IN ĐƠN]   - ${nhan}: ${Date.now() - t0}ms`);
  return ketQua;
}

const taiAnhChoDon = don => chayVoiMaDon(don.STT_Key, () => _taiAnhChoDon(don)); // mã đơn vào log lỗi Drive
async function _taiAnhChoDon(don) {
  const t0 = Date.now();
  const [qr, dsMau, dsMockup] = await Promise.all([
    doThoiGian('QR ' + don.STT_Key, () => taoQRCodeBuffer(don.STT_Key || '', 300)),
    // B2 (11/10/2026): thư viện Tìm ảnh trước (đủ mọi link hiện tại), không thì tải như cũ. MOCKUP giữ cách cũ (thư viện không lưu).
    doThoiGian('DUONG_DAN_URL ' + don.STT_Key, async () => {
      const tuThuVien = await layAnhThietKeTuThuVien(don);
      return tuThuVien ? tuThuVien.map(a => a.buffer) : taiDsAnh(don.DUONG_DAN_URL);
    }),
    doThoiGian('MOCKUP ' + don.STT_Key, () => taiDsAnh(don.MOCKUP)),
  ]);
  console.log(`[IN ĐƠN] ${don.STT_Key}: tổng ${Date.now() - t0}ms`);

  // Ảnh ĐẦU TIÊN (theo tên file nếu là thư mục) dùng cho đúng 2 ô ảnh cố định của thẻ chính — giữ
  // nguyên bố cục thẻ như trước, không đổi gì khi url chỉ trỏ tới đúng 1 ảnh (trường hợp thường gặp).
  const mauChinh = dsMau[0] || null;
  const mockupChinh = dsMockup[0] || null;
  const dinhDangMau = nhanDangDinhDangAnh(mauChinh);
  const dinhDangMockup = nhanDangDinhDangAnh(mockupChinh);

  // Ảnh DƯ (thư mục có nhiều hơn 1 ảnh) — KHÔNG vẽ vào thẻ chính (không đủ chỗ). Trước đây gộp lại in
  // bổ sung ở 1 trang A4 riêng cuối file (veTrangAnhDuPdf, đã bỏ 05/09/2026 theo yêu cầu người dùng —
  // trang đó không cần nữa); giờ chỉ dùng để BIẾT có ảnh dư hay không (anh.anhDu.length > 0) và ghi 1
  // dòng nhắc trên chính thẻ đơn đó (xem veTheDonPdf) — chỉ giữ ảnh đúng định dạng PNG/JPEG nhận diện được.
  const anhDu = [...dsMau.slice(1), ...dsMockup.slice(1)].filter(buf => nhanDangDinhDangAnh(buf));

  return {
    qr,
    mau: dinhDangMau ? mauChinh : null,
    mockup: dinhDangMockup ? mockupChinh : null,
    mauDinhDang: dinhDangMau,
    mockupDinhDang: dinhDangMockup,
    anhDu,
  };
}

function veOTrongPdf(doc, x, y, kichThuoc, chuThich) {
  doc.rect(x, y, kichThuoc, kichThuoc).stroke('#d1d5db');
  doc.font('NotoSans').fontSize(5).fillColor('#9ca3af')
    .text(chuThich, x + 2, y + kichThuoc / 2 - 6, { width: kichThuoc - 4, align: 'center' });
  doc.fillColor('#000000');
}

// Nhãn "ƯU TIÊN"/"HÀNG LOẠT" (bổ sung 14/09/2026 — xem docs/superpowers/specs/2026-09-14-bang-uu-tien-hang-loat-tren-the-in-
// design.md; vẽ hình chữ nhật PDFKit thuần vector). Từ 30/09/2026 (theo hình mẫu + xác nhận của người dùng): nhãn đen NHỎ ở
// GÓC DƯỚI PHẢI thẻ, chữ trắng đậm 10pt; đơn vừa ưu tiên vừa hàng loạt thì gộp 1 nhãn "ƯU TIÊN · HÀNG LOẠT". Trả chiều cao.
const CO_CHU_NHAN_NHO = 10;
const DEM_NHAN_NHO = 3;
function caoNhanNho(doc) {
  doc.font('NotoSans-Bold').fontSize(CO_CHU_NHAN_NHO);
  return doc.currentLineHeight(true) + DEM_NHAN_NHO * 2;
}
function veNhanNho(doc, chu, xPhai, yDay) {
  const cao = caoNhanNho(doc);
  const rong = doc.widthOfString(chu) + 12;
  doc.rect(xPhai - rong, yDay - cao, rong, cao).fill('#000000');
  doc.fillColor('#ffffff').text(chu, xPhai - rong + 6, yDay - cao + DEM_NHAN_NHO, { lineBreak: false });
  doc.fillColor('#000000'); // .fill() đổi fillColor hiện tại của doc — phải trả lại màu chữ mặc định
  return cao;
}

// Vẽ chữ 1 dòng sao cho ĐỈNH chữ hoa/số nằm đúng yDinh (bỏ khoảng trống phía trên chữ hoa của khung dòng) — trả về
// đường chân chữ (baseline). Dùng cho số to (SL) để khối gọn, không chừa khoảng trắng thừa.
function veChuTheoDinh(doc, chu, x, yDinh) {
  const f = doc._font;
  const co = doc._fontSize;
  doc.text(chu, x, yDinh - (f.ascender - f.capHeight) / 1000 * co, { lineBreak: false });
  return yDinh + f.capHeight / 1000 * co;
}
// Vẽ chữ 1 dòng có đường chân chữ đúng `chanChu` — căn thẳng hàng các cỡ chữ khác nhau trên cùng 1 hàng.
function veChuTheoChanChu(doc, chu, x, chanChu) {
  doc.text(chu, x, chanChu - doc._font.ascender / 1000 * doc._fontSize, { lineBreak: false });
}

// Thẻ in 1 đơn (khổ 100x150mm, KHÔNG còn dòng chân trang) — bố cục theo HÌNH MẪU người dùng gửi 30/09/2026 (lần 2):
//   MÃ ĐƠN (26pt đậm)                                             [ QR ]
//   Tên người nhận (9pt đậm, 1 dòng, dài thì "…")                  [ QR ]
//   SL: n (30pt đậm)              dd/mm (ngày lên đơn, 10pt)      [ QR ]
//   Quốc gia (DIA_CHI_NUOC nguyên văn, 14pt đậm, 1 dòng; trống thì không vẽ — 02/10/2026, theo yêu cầu người dùng)
//   [ Ảnh mẫu ] [ Ảnh mockup ]
//   Loại · Size · Màu (14pt) — dời xuống dưới ảnh 02/10/2026 (theo yêu cầu người dùng)
//   Vị trí thêu (chỉ giá trị, 10pt)
//   (Còn ảnh chưa hiển thị hết ...) — chỉ khi có ảnh dư
//   Áo/đơn: n (số 30pt đậm)   Ghi chú: ... (15pt đậm, chảy tiếp xuống các dòng dưới, hết chỗ thì "…")
//   Ghi chú xưởng: ... (dòng mới ngay sau Ghi chú, cùng cỡ — thêm 30/09/2026, luôn giữ ít nhất 1 dòng)
//                                                   [ ƯU TIÊN · HÀNG LOẠT ] — nhãn nhỏ góc dưới phải, chỉ khi có
// Dữ liệu giữ nguyên như trước: SL = SO_LUONG (trống -> "—"), Áo/đơn = SO_LUONG_AO_TREN_DON (trống -> để trống), tên = TEN
// (cột "Người nhận" dùng tạo vận đơn GKE, KHÁC TenKhachHang), vị trí = VI_TRI_1, ghi chú = GHI_CHU, ngày = NGAY_LEN_DON.
const CO_CHU_GHI_CHU = 15;
function veTheDonPdf(doc, don, anh, offsetY, caoThe) {
  const rong = mmToPt(KHO_GIAY_MM.rong);
  const leTrong = 5;
  const x0 = leTrong;
  const rongTrong = rong - leTrong * 2;
  const yDau = offsetY + leTrong;
  const yGioiHanDuoi = offsetY + caoThe - leTrong;

  // QR (~26.3mm, vẫn đủ quét bằng điện thoại/máy QR) — góc trên phải thẻ
  // Viền trắng + khung đen quanh mã VẼ BẰNG HÌNH CHỮ NHẬT PDFKit (vector, cực nhanh, không qua ảnh
  // raster) — KHÔNG dùng sharp nữa (từng gây treo/rất chậm thật trên production khi raster hoá qua
  // sharp, xem docs/superpowers/specs/2026-09-07-khung-den-qr-code-design.md). Mã QR thật dùng đúng
  // KICH_THUOC_QR_CHUAN_DPI_MM (qrService.js) — kích thước đã tính sẵn để mỗi module QR khớp số
  // nguyên chấm in của máy in nhiệt 203 DPI đang dùng, tránh module mờ/lệch biên khi in — thay vì
  // 26mm tròn trước đây. Viền/khung cộng thêm ra ngoài — cùng tỉ lệ (10%/8%) như trước.
  const qrThatKichThuoc = mmToPt(KICH_THUOC_QR_CHUAN_DPI_MM);
  const doDayVienTrang = qrThatKichThuoc * 0.10;
  const doDayKhungDen = qrThatKichThuoc * 0.08;
  const qrKichThuoc = qrThatKichThuoc + 2 * (doDayVienTrang + doDayKhungDen); // tổng cả viền + khung
  const qrY = yDau;
  const qrX = x0 + rongTrong - qrKichThuoc; // góc trên PHẢI (hình mẫu 30/09/2026)
  if (anh.qr) {
    doc.rect(qrX, qrY, qrKichThuoc, qrKichThuoc).fill('#000000'); // khung đen ngoài cùng
    doc.rect(qrX + doDayKhungDen, qrY + doDayKhungDen, qrKichThuoc - doDayKhungDen * 2, qrKichThuoc - doDayKhungDen * 2).fill('#ffffff'); // viền trắng
    doc.image(anh.qr, qrX + doDayKhungDen + doDayVienTrang, qrY + doDayKhungDen + doDayVienTrang, { width: qrThatKichThuoc, height: qrThatKichThuoc });
    doc.fillColor('#000000'); // .fill() đổi fillColor hiện tại của doc — phải trả lại màu chữ mặc định trước khi vẽ chữ tiếp theo
  } else {
    veOTrongPdf(doc, qrX, qrY, qrKichThuoc, 'Không có QR');
  }

  // KHỐI TRÊN TRÁI (cạnh QR): mã đơn / tên người nhận / SL + ngày / quốc gia.
  const rongTrai = qrX - x0 - 6;
  let y = yDau;
  const maDon = don.STT_Key || '';
  doc.font('NotoSans-Bold').fontSize(26);
  doc.fontSize(Math.min(26, 26 * rongTrai / (doc.widthOfString(maDon) || 1))); // mã dài tự thu nhỏ, không lấn sang QR
  y = veChuTheoDinh(doc, maDon, x0, y) + 5;
  if (don.TEN) { // trống thì không vẽ dòng trống
    doc.font('NotoSans-Bold').fontSize(9);
    const caoDong = doc.currentLineHeight(true);
    doc.text(don.TEN, x0, y, { width: rongTrai, height: caoDong + 0.5, ellipsis: true }); // đúng 1 dòng, dài thì "…"
    y += caoDong;
  }
  // SL 30pt đậm + ngày dd/mm (10pt) sát mép phải khối, cùng đường chân chữ; SL dài bất thường tự thu nhỏ cho khỏi đè ngày.
  const ngayDay = dinhDangNgay(don.NGAY_LEN_DON);
  const ngayNgan = /^\d{2}\/\d{2}\/\d{4}$/.test(ngayDay) ? ngayDay.slice(0, 5) : ngayDay;
  doc.font('NotoSans').fontSize(10);
  const rongNgay = ngayNgan ? doc.widthOfString(ngayNgan) : 0;
  const chuSl = `SL: ${don.SO_LUONG || '—'}`;
  doc.font('NotoSans-Bold').fontSize(30);
  doc.fontSize(Math.min(30, 30 * (rongTrai - rongNgay - 8) / doc.widthOfString(chuSl)));
  const chanChuSl = veChuTheoDinh(doc, chuSl, x0, y);
  if (ngayNgan) {
    doc.font('NotoSans').fontSize(10);
    veChuTheoChanChu(doc, ngayNgan, x0 + rongTrai - rongNgay, chanChuSl);
  }
  // Quốc gia ngay dưới SL, cạnh QR (chỗ trống sẵn có vì khối trên cao theo QR) — đúng 1 dòng, tên dài tự thu nhỏ, không lấn QR.
  let dayKhoiTrai = chanChuSl + 4;
  const quocGia = String(don.DIA_CHI_NUOC || '').trim();
  if (quocGia) {
    doc.font('NotoSans-Bold').fontSize(14);
    doc.fontSize(Math.min(14, 14 * rongTrai / (doc.widthOfString(quocGia) || 1)));
    dayKhoiTrai = veChuTheoDinh(doc, quocGia, x0, chanChuSl + 8) + 4;
  }
  y = Math.max(dayKhoiTrai, qrY + qrKichThuoc) + 6;

  // 2 ẢNH to xếp cạnh nhau, hết chiều ngang thẻ.
  const khoangCachAnh = 4;
  const anhKichThuoc = (rongTrong - khoangCachAnh) / 2;
  const anhY = y;
  if (anh.mau) {
    try { doc.image(anh.mau, x0, anhY, { fit: [anhKichThuoc, anhKichThuoc] }); }
    catch (e) { veOTrongPdf(doc, x0, anhY, anhKichThuoc, 'Không tải được ảnh mẫu'); }
  } else {
    veOTrongPdf(doc, x0, anhY, anhKichThuoc, 'Không có ảnh mẫu');
  }
  const anhX2 = x0 + anhKichThuoc + khoangCachAnh;
  if (anh.mockup) {
    try { doc.image(anh.mockup, anhX2, anhY, { fit: [anhKichThuoc, anhKichThuoc] }); }
    catch (e) { veOTrongPdf(doc, anhX2, anhY, anhKichThuoc, 'Không tải được ảnh mockup'); }
  } else {
    veOTrongPdf(doc, anhX2, anhY, anhKichThuoc, 'Không có ảnh mockup');
  }
  y = anhY + anhKichThuoc + 6;

  // Loại · Size · Màu — ngay dưới ảnh (02/10/2026), cùng cỡ 14pt như trước, trải cả chiều ngang thẻ.
  const chuLoai = `${don.LOAI || ''} · ${don.KICH_THUOC || ''} · ${don.MAU_SAC || ''}`;
  doc.font('NotoSans').fontSize(14).text(chuLoai, x0, y, { width: rongTrong });
  y = doc.y + 2;

  // Vị trí thêu — chỉ giá trị (hình mẫu bỏ nhãn "Vị trí thêu:").
  doc.font('NotoSans').fontSize(10).text(don.VI_TRI_1 || '—', x0, y, { width: rongTrong });
  y = doc.y + 3;

  // Đơn có ẢNH DƯ (nguồn ảnh là thư mục Drive nhiều hơn 1 ảnh — bổ sung 05/09/2026): 1 dòng nhắc xem thêm ở trang chi tiết.
  if (anh.anhDu && anh.anhDu.length > 0) {
    const NOI_DUNG_ANH_DU = 'Còn ảnh chưa hiển thị hết, xem thêm tại trang chi tiết đơn (quét QR hoặc tìm theo mã đơn).';
    doc.font('NotoSans-Bold').fontSize(7.5);
    const caoAnhDu = doc.heightOfString(NOI_DUNG_ANH_DU, { width: rongTrong });
    doc.text(NOI_DUNG_ANH_DU, x0, y, { width: rongTrong });
    y += caoAnhDu + 3;
  }

  // Hàng Áo/đơn: nhãn 13pt + số 30pt đậm, chung 1 đường chân chữ; GHI CHÚ bắt đầu ngay bên phải trên cùng hàng.
  doc.font('NotoSans-Bold').fontSize(30);
  const chanChu = y + doc._font.capHeight / 1000 * 30;
  const nhanAoDon = 'Áo/đơn: ';
  doc.font('NotoSans').fontSize(13);
  const rongNhanAoDon = doc.widthOfString(nhanAoDon);
  veChuTheoChanChu(doc, nhanAoDon, x0, chanChu);
  doc.font('NotoSans-Bold').fontSize(30);
  const soAoTrenDon = String(don.SO_LUONG_AO_TREN_DON ?? '').trim(); // trống -> để trống như trước
  const rongSoAo = soAoTrenDon ? doc.widthOfString(soAoTrenDon) : 0;
  if (soAoTrenDon) veChuTheoChanChu(doc, soAoTrenDon, x0 + rongNhanAoDon, chanChu);
  y = chanChu + 8;

  // Nhãn ƯU TIÊN / HÀNG LOẠT góc dưới phải — giữ chỗ TRƯỚC để Ghi chú không bao giờ đè lên.
  const nhanNoiBat = [orderService.laUuTien(don) && 'ƯU TIÊN', don.NHOM_HANG_LOAT && 'HÀNG LOẠT'].filter(Boolean).join(' · ');
  const yDayGhiChu = nhanNoiBat ? yGioiHanDuoi - caoNhanNho(doc) - 3 : yGioiHanDuoi;

  // Ghi chú rồi Ghi chú xưởng (30/09/2026 — cùng giá trị trang Chi tiết đơn đang hiện), 15pt đậm: đoạn ĐẦU bắt đầu bên
  // phải Áo/đơn (cùng đường chân chữ), phần còn lại chảy xuống các dòng dưới trải cả chiều ngang; đoạn sau xuống dòng
  // mới. Có cả 2 -> đoạn đầu chừa lại ít nhất 1 dòng cho Ghi chú xưởng. Hết chỗ thì cắt "…" — không tràn xuống nhãn/khổ giấy.
  const doanGhiChu = [don.GHI_CHU && `Ghi chú: ${don.GHI_CHU}`, ghiChuXuongHienThi(don) && `Ghi chú xưởng: ${ghiChuXuongHienThi(don)}`].filter(Boolean);
  if (doanGhiChu.length) {
    doc.font('NotoSans-Bold').fontSize(CO_CHU_GHI_CHU);
    const caoDong = doc.currentLineHeight(true);
    const xDau = x0 + rongNhanAoDon + rongSoAo + 10;
    const rongDau = x0 + rongTrong - xDau;
    const cacTu = doanGhiChu[0].split(/\s+/).filter(Boolean);
    let soTuDau = 0;
    while (soTuDau < cacTu.length && doc.widthOfString(cacTu.slice(0, soTuDau + 1).join(' ')) <= rongDau) soTuDau++;
    let dongDau = cacTu.slice(0, soTuDau).join(' ');
    const phanCon = cacTu.slice(soTuDau).join(' ');
    const yDayDoanDau = yDayGhiChu - (doanGhiChu.length > 1 ? caoDong : 0);
    const conCho = yDayDoanDau - y >= caoDong;
    if (phanCon && !conCho && dongDau) { // hết chỗ cho phần sau -> cắt ngay dòng đầu bằng "…"
      while (dongDau && doc.widthOfString(dongDau + '…') > rongDau) dongDau = dongDau.replace(/\s*\S+$/, '');
      dongDau += '…';
    }
    if (dongDau) veChuTheoChanChu(doc, dongDau, xDau, chanChu);
    let yTiep = y;
    if (phanCon && conCho) {
      doc.text(phanCon, x0, y, { width: rongTrong, height: yDayDoanDau - y, ellipsis: true });
      yTiep = doc.y;
    }
    if (doanGhiChu[1] && yDayGhiChu - yTiep >= caoDong) {
      doc.text(doanGhiChu[1], x0, yTiep, { width: rongTrong, height: yDayGhiChu - yTiep, ellipsis: true });
    }
  }
  if (nhanNoiBat) veNhanNho(doc, nhanNoiBat, x0 + rongTrong, yGioiHanDuoi);
}

// onTienDo (tuỳ chọn) — gọi lại SAU MỖI đơn đã xử lý xong (đã tải ảnh xong), dùng để báo tiến độ ra
// ngoài cho luồng tạo file chạy nền + polling (xem router.post('/don-can-in/bat-dau') bên dưới).
// kiemTraHuy (tuỳ chọn) — gọi TRƯỚC MỖI đơn, trả true thì dừng ngay (không xử lý tiếp các đơn còn
// lại) — cùng cơ chế 'kiemTraHuy' đã dùng ở chayHangLoatCoTienDo() bên public/js/api.js: đơn đang xử
// lý dở vẫn hoàn tất bình thường, chỉ không bắt đầu đơn kế tiếp.
// dongNguoiXuat: KHÔNG còn in (bỏ dòng chân trang 30/09/2026, theo hình mẫu người dùng) — giữ tham số cho nơi gọi.
async function veTrangDonCanInPdf(doc, list, dongNguoiXuat, onTienDo, kiemTraHuy) {
  const rong = mmToPt(KHO_GIAY_MM.rong);
  const cao = mmToPt(KHO_GIAY_MM.cao);

  for (let i = 0; i < list.length; i++) {
    if (kiemTraHuy && kiemTraHuy()) break;
    if (i > 0) doc.addPage({ size: [rong, cao], margin: 0 }); // 1 đơn 1 trang

    const anh = await taiAnhChoDon(list[i]);
    veTheDonPdf(doc, list[i], anh, 0, cao);

    if (onTienDo) onTienDo();
  }
}

// PDF nhãn 1 ĐƠN (THUÊ TEAM KHÁC XLSX, 20/12/2026) — dùng lại veTrangDonCanInPdf cho [don] -> ra đúng file "Mã đơn hàng" như nút IN ĐƠN.
async function taoPdfMotDon(don) {
  const doc = new PDFDocument({ size: [mmToPt(KHO_GIAY_MM.rong), mmToPt(KHO_GIAY_MM.cao)], margin: 0 });
  doc.registerFont('NotoSans', FONT_REGULAR);
  doc.registerFont('NotoSans-Bold', FONT_BOLD);
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  const xong = new Promise(r => doc.on('end', r));
  await veTrangDonCanInPdf(doc, [don], '', null, null);
  doc.end();
  await xong;
  return Buffer.concat(chunks);
}

// onTienDo/kiemTraHuy (tuỳ chọn) — xem chú thích ở veTrangDonCanInPdf(), cùng mục đích.
async function veSheetDonCanInExcel(wb, list, dongThongTin, dongNguoiXuat, onTienDo, kiemTraHuy) {
  const sheet = wb.addWorksheet('DonCanIn');
  [16, 16, 16, 16, 16, 16].forEach((w, i) => { sheet.getColumn(i + 1).width = w; });

  sheet.mergeCells(1, 1, 1, 6);
  sheet.getCell(1, 1).value = 'PHIẾU THÔNG TIN ĐƠN CẦN IN';
  sheet.getCell(1, 1).font = { bold: true, size: 13 };

  sheet.mergeCells(2, 1, 2, 6);
  sheet.getCell(2, 1).value = dongThongTin;
  sheet.getCell(2, 1).font = { italic: true, size: 10, color: { argb: 'FF52525B' } };

  sheet.mergeCells(3, 1, 3, 6);
  sheet.getCell(3, 1).value = dongNguoiXuat;
  sheet.getCell(3, 1).font = { italic: true, size: 9, color: { argb: 'FF9CA3AF' } };

  let hang = 5;

  if (list.length === 0) {
    sheet.getCell(hang, 1).value = 'Không có đơn nào khớp bộ lọc.';
    return;
  }

  for (const don of list) {
    if (kiemTraHuy && kiemTraHuy()) break;
    const anh = await taiAnhChoDon(don);

    sheet.mergeCells(hang, 1, hang, 6);
    sheet.getCell(hang, 1).value = `Mã đơn: ${don.STT_Key || ''}`;
    sheet.getCell(hang, 1).font = { bold: true, size: 12 };
    hang += 1;

    // "Người nhận" (bổ sung 20/09/2026, theo yêu cầu người dùng) — đồng bộ với PDF cùng mẫu "Đơn cần
    // in" (xem veTheDonPdf() ở trên) — cùng vị trí ngay dưới mã đơn, cùng bỏ qua nếu trống.
    if (don.TEN) {
      sheet.mergeCells(hang, 1, hang, 6);
      sheet.getCell(hang, 1).value = `Người nhận: ${don.TEN}`;
      hang += 1;
    }

    sheet.mergeCells(hang, 1, hang, 6);
    sheet.getCell(hang, 1).value = `${don.LOAI || ''} · ${don.KICH_THUOC || ''} · ${don.MAU_SAC || ''} · Ngày lên đơn: ${dinhDangNgay(don.NGAY_LEN_DON)}`;
    hang += 1;

    const hangAnh = hang;
    for (let i = 0; i < 7; i++) sheet.getRow(hang + i).height = 16;

    if (anh.qr) {
      const id = wb.addImage({ buffer: anh.qr, extension: 'png' });
      sheet.addImage(id, { tl: { col: 0, row: hangAnh - 1 }, ext: { width: 110, height: 110 } });
    }
    if (anh.mau) {
      const id = wb.addImage({ buffer: anh.mau, extension: anh.mauDinhDang });
      sheet.addImage(id, { tl: { col: 2, row: hangAnh - 1 }, ext: { width: 110, height: 110 } });
    } else {
      sheet.getCell(hangAnh, 3).value = 'Không tải được ảnh mẫu';
    }
    if (anh.mockup) {
      const id = wb.addImage({ buffer: anh.mockup, extension: anh.mockupDinhDang });
      sheet.addImage(id, { tl: { col: 4, row: hangAnh - 1 }, ext: { width: 110, height: 110 } });
    } else {
      sheet.getCell(hangAnh, 5).value = 'Không tải được ảnh mockup';
    }
    hang += 7;

    const viTri = don.VI_TRI_1 || '';
    sheet.mergeCells(hang, 1, hang, 6);
    sheet.getCell(hang, 1).value = `Vị trí thêu: ${viTri || '—'}`;
    hang += 1;

    sheet.mergeCells(hang, 1, hang, 6);
    sheet.getCell(hang, 1).value = `Số lượng: ${don.SO_LUONG ?? ''} · SL áo/đơn: ${don.SO_LUONG_AO_TREN_DON ?? ''}`;
    hang += 1;

    if (don.GHI_CHU) {
      sheet.mergeCells(hang, 1, hang, 6);
      sheet.getCell(hang, 1).value = `Ghi chú: ${don.GHI_CHU}`;
      hang += 1;
    }

    hang += 2;
    if (onTienDo) onTienDo();
  }
}

const COT_PHOI_AO_CHI_TIET = [
  { header: 'STT_Key', key: 'STT_Key', width: 14 },
  { header: 'MA_CODE_STT', key: 'MA_CODE_STT', width: 14 },
  { header: 'TRANG_THAI_XUONG', key: 'TRANG_THAI_XUONG', width: 24 },
  { header: 'NGAY_LEN_DON', key: 'NGAY_LEN_DON', width: 14, laNgay: true },
  { header: 'LOAI', key: 'LOAI', width: 12 },
  { header: 'KICH_THUOC', key: 'KICH_THUOC', width: 12 },
  { header: 'MAU_SAC', key: 'MAU_SAC', width: 18 },
];

const COT_PHOI_AO_GOP = [
  // Cũng như NGAY_LEN_DON bên dưới — 1 dòng gộp có thể đại diện NHIỀU đơn, nên STT_Key liệt kê ĐẦY
  // ĐỦ mọi mã đơn đã gộp vào dòng đó, cách nhau dấu phẩy (xem gomNhomPhoiAo).
  { header: 'STT_Key (MÃ ĐƠN)', key: 'STT_Key', width: 40 },
  // KHÔNG đánh dấu laNgay — cột này có thể chứa NHIỀU ngày gộp lại (xem gomNhomPhoiAo), đã được
  // định dạng sẵn thành chuỗi hiển thị, không phải 1 giá trị ngày đơn để tự format nữa.
  { header: 'NGAY_LEN_DON', key: 'NGAY_LEN_DON', width: 26 },
  { header: 'LOAI', key: 'LOAI', width: 12 },
  { header: 'KICH_THUOC', key: 'KICH_THUOC', width: 12 },
  { header: 'MAU_SAC', key: 'MAU_SAC', width: 18 },
  { header: 'SO_LUONG', key: 'SO_LUONG', width: 10 },
];

const COT_TRACKING = [
  { header: 'STT_Key', key: 'STT_Key', width: 14 },
  { header: 'MA_CODE_STT', key: 'MA_CODE_STT', width: 14 },
  { header: 'MA_KHACH_HANG', key: 'MA_KHACH_HANG', width: 16 },
  { header: 'TRACKING_ID', key: 'TRACKING_ID', width: 18 },
  { header: 'QUOC_GIA', key: 'QUOC_GIA', width: 12 },
  { header: 'LOAI', key: 'LOAI', width: 12 },
  { header: 'SO_LUONG', key: 'SO_LUONG', width: 10 },
];

// "IN KÊ KHAI HẢI QUAN ĐƠN ĐANG CHỌN" (bổ sung 08/09/2026, theo yêu cầu người dùng) — CỐ Ý dùng
// DIA_CHI_NUOC (cột thật, dùng nhất quán ở mọi nơi khác — README, order.html, gkeService.js) cho
// "Quốc gia", KHÔNG copy theo QUOC_GIA của COT_TRACKING ở trên — cột đó không khớp tên cột thật nào
// trong Sheet (nhiều khả năng là lỗi cũ, COT_TRACKING hiện không gắn với nút nào ở giao diện nên
// chưa ai phát hiện ra). "Mã đơn" dùng STT_Key (mã nội bộ xưởng, đã xác nhận với người dùng — không
// phải MA_DON_HANG_ORDERID của sàn TMĐT).
const COT_HAI_QUAN = [
  { header: 'Mã đơn', key: 'STT_Key', width: 16 },
  { header: 'Loại', key: 'LOAI', width: 16 },
  { header: 'Số lượng', key: 'SO_LUONG', width: 10 },
  { header: 'Mã tracking', key: 'TRACKING_ID', width: 20 },
  { header: 'Quốc gia', key: 'DIA_CHI_NUOC', width: 14 },
];

// Chuẩn hoá LOAI/KICH_THUOC/MAU_SAC để gộp nhóm ở gomNhomPhoiAo() KHÔNG phân biệt hoa/thường (vd
// "SWEAT"/"Sweat"/"sweat" tính là CÙNG 1 dòng, không tách lẻ vì lỗi gõ hoa/thường) — cắt khoảng
// trắng thừa 2 đầu, luôn IN HOA để hiển thị đồng nhất trong file PDF/Excel xuất ra, bất kể dữ liệu
// gốc trên Sheet viết kiểu gì. Không sửa dữ liệu gốc trên Sheet, chỉ chuẩn hoá lúc gộp/hiển thị.
function chuanHoaPhoiAo(str) {
  return String(str || '').trim().toUpperCase();
}

// Thứ tự cỡ áo CHUẨN, nhỏ -> lớn (xác nhận với người dùng 04/09/2026) — dùng để sắp cột KICH_THUOC ở
// danh sách phôi áo theo đúng cỡ, không phải theo bảng chữ cái (bảng chữ cái sẽ ra sai thứ tự, vd
// "L" đứng trước "M" trước "S" trước "XL"). Giá trị KHÔNG khớp danh sách này (gõ sai/lạ, hiếm gặp)
// bị ĐẨY XUỐNG CUỐI — sau mọi cỡ hợp lệ — rồi tự sắp với nhau theo bảng chữ cái (xem soSanhKichThuoc).
const THU_TU_KICH_THUOC = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL'];

function soSanhKichThuoc(a, b) {
  const idxA = THU_TU_KICH_THUOC.indexOf(a);
  const idxB = THU_TU_KICH_THUOC.indexOf(b);
  if (idxA !== -1 && idxB !== -1) return idxA - idxB;
  if (idxA !== -1) return -1;
  if (idxB !== -1) return 1;
  return a.localeCompare(b, 'vi');
}

// Gộp TẤT CẢ đơn khớp LOAI+KICH_THUOC+MAU_SAC vào 1 dòng DUY NHẤT, KHÔNG phân biệt ngày lên đơn khác
// nhau (cập nhật 04/09/2026, theo yêu cầu người dùng — trước đó còn gộp riêng theo từng ngày, cùng
// loại/kích/màu nhưng khác ngày bị tách thành nhiều dòng). Cột NGAY_LEN_DON của dòng gộp liệt kê ĐẦY
// ĐỦ mọi ngày khác nhau có góp mặt trong nhóm đó, mỗi ngày chỉ hiện 1 lần (nhiều đơn cùng ngày không
// lặp lại), sắp theo thời gian tăng dần, cách nhau bằng dấu phẩy. Cột STT_Key (bổ sung 05/09/2026,
// theo yêu cầu người dùng) cũng liệt kê ĐẦY ĐỦ mọi mã đơn đã gộp vào dòng đó, cách nhau dấu phẩy —
// KHÔNG loại trùng/sắp xếp lại (mỗi đơn 1 STT_Key riêng biệt, không trùng nhau như ngày), giữ đúng
// thứ tự đơn xuất hiện trong danh sách đầu vào.
function gomNhomPhoiAo(list) {
  const nhom = new Map();
  list.forEach(r => {
    const loai = chuanHoaPhoiAo(r.LOAI);
    const kichThuoc = chuanHoaPhoiAo(r.KICH_THUOC);
    const mauSac = chuanHoaPhoiAo(r.MAU_SAC);
    const khoa = [loai, kichThuoc, mauSac].join('|');
    if (!nhom.has(khoa)) {
      nhom.set(khoa, { cacNgay: new Map(), dsSttKey: [], LOAI: loai, KICH_THUOC: kichThuoc, MAU_SAC: mauSac, SO_LUONG: 0 });
    }
    const n = nhom.get(khoa);
    n.SO_LUONG += Number(r.SO_LUONG) || 0;
    if (r.STT_Key) n.dsSttKey.push(r.STT_Key);

    const ngay = parseNgay(r.NGAY_LEN_DON);
    if (ngay) {
      const khoaNgay = `${ngay.getFullYear()}-${ngay.getMonth()}-${ngay.getDate()}`; // để loại trùng ngày, không dùng làm khoá gộp nhóm nữa
      if (!n.cacNgay.has(khoaNgay)) n.cacNgay.set(khoaNgay, ngay);
    }
  });

  const ketQua = Array.from(nhom.values()).map(n => ({
    STT_Key: n.dsSttKey.join(', '),
    LOAI: n.LOAI, KICH_THUOC: n.KICH_THUOC, MAU_SAC: n.MAU_SAC, SO_LUONG: n.SO_LUONG,
    NGAY_LEN_DON: Array.from(n.cacNgay.values()).sort((a, b) => a - b).map(d => dinhDangNgay(d)).join(', '),
  }));

  // Sắp theo thứ tự ưu tiên giảm dần: LOAI -> KICH_THUOC (theo cỡ nhỏ -> lớn, xem THU_TU_KICH_THUOC,
  // KHÔNG phải theo bảng chữ cái) -> MAU_SAC -> SO_LUONG (theo yêu cầu người dùng 04/09/2026) — cùng
  // LOAI đứng gần nhau, trong cùng LOAI thì cỡ nhỏ đứng trước cỡ lớn..., SO_LUONG chỉ để phân định
  // khi 3 cột trên đã giống hệt nhau (không còn xảy ra nữa vì giờ chỉ có đúng 1 dòng cho mỗi tổ hợp
  // LOAI+KICH_THUOC+MAU_SAC, nhưng vẫn giữ lại cho chắc).
  return ketQua.sort((a, b) =>
    a.LOAI.localeCompare(b.LOAI, 'vi') ||
    soSanhKichThuoc(a.KICH_THUOC, b.KICH_THUOC) ||
    a.MAU_SAC.localeCompare(b.MAU_SAC, 'vi') ||
    b.SO_LUONG - a.SO_LUONG
  );
}

function xayDungBaoCaoDangBang(list, query, tenNguoiXuat) {
  const dongNguoiXuat = dongNguoiXuatChuoi(tenNguoiXuat);
  const mau = xacDinhMau(query);

  if (mau === 'hai_quan') {
    return {
      tenFileGoc: 'KeKhaiHaiQuan',
      bang: [{
        tenSheet: 'KeKhaiHaiQuan',
        tieuDe: 'KÊ KHAI HẢI QUAN ĐƠN ĐANG CHỌN',
        dongThongTin: dongThongTinLoc(query, 'hai_quan'),
        dongNguoiXuat,
        cot: COT_HAI_QUAN,
        rows: list,
      }],
    };
  }

  if (mau === 'tracking') {
    return {
      tenFileGoc: 'ThongTinChoTracking',
      bang: [{
        tenSheet: 'ThongTinChoTracking',
        tieuDe: 'TỔNG HỢP THÔNG TIN ĐƠN HÀNG CHO TRACKING',
        dongThongTin: dongThongTinLoc(query, 'tracking'),
        dongNguoiXuat,
        cot: COT_TRACKING,
        rows: list,
      }],
    };
  }

  if (mau === 'phoi_ao_gop') {
    const rowsGop = gomNhomPhoiAo(list);
    return {
      tenFileGoc: 'DSPhoiAoTongHop',
      bang: [{
        tenSheet: 'DSPhoiAoTongHop',
        tieuDe: 'TỔNG HỢP DANH SÁCH PHÔI ÁO CẦN CHUẨN BỊ',
        dongThongTin: dongThongTinLoc(query, 'phoi_ao'),
        dongNguoiXuat,
        cot: COT_PHOI_AO_GOP,
        rows: rowsGop,
        // "Tổng số dòng" (số dòng ĐÃ GỘP theo Loại+Kích+Màu) không hữu ích với người dùng (24/09/2026,
        // theo yêu cầu người dùng) — thay bằng tổng số lượng phôi thật (cộng dồn TRƯỚC khi gộp, tức
        // list.length đơn gốc, không phải rowsGop.length) và tổng số lượng phôi cần lấy.
        tongSoLuong: list.reduce((tong, don) => tong + (Number(don.SO_LUONG) || 0), 0),
        tongSoDon: list.length,
      }],
    };
  }

  return {
    tenFileGoc: 'DSPhoiAoTongHop',
    bang: [{
      tenSheet: 'DSPhoiAoTongHop',
      tieuDe: 'TỔNG HỢP DANH SÁCH PHÔI ÁO CẦN CHUẨN BỊ',
      dongThongTin: dongThongTinLoc(query, 'phoi_ao'),
      dongNguoiXuat,
      cot: COT_PHOI_AO_CHI_TIET,
      rows: list,
    }],
  };
}

router.get('/xem-truoc', async (req, res) => {
  const list = await layDonDaLoc(req.query, req.session.user);

  if (xacDinhMau(req.query) === 'don_can_in') {
    const dongNguoiXuat = dongNguoiXuatChuoi(req.session.user.ten);
    const the = [];
    for (const don of list) {
      const anh = await taiAnhChoDon(don);
      the.push({
        sttKey: don.STT_Key,
        dongTom: `${don.LOAI || ''} · ${don.KICH_THUOC || ''} · ${don.MAU_SAC || ''}`,
        viTri: don.VI_TRI_1 || '',
        soLuong: don.SO_LUONG,
        soLuongAoTrenDon: don.SO_LUONG_AO_TREN_DON,
        ngayLenDon: dinhDangNgay(don.NGAY_LEN_DON),
        ghiChu: don.GHI_CHU || '',
        qr: anh.qr ? `data:image/png;base64,${anh.qr.toString('base64')}` : null,
        mau: anh.mau ? `data:image/${anh.mauDinhDang};base64,${anh.mau.toString('base64')}` : null,
        mockup: anh.mockup ? `data:image/${anh.mockupDinhDang};base64,${anh.mockup.toString('base64')}` : null,
      });
    }
    return res.json({ kieu: 'don_can_in', dongThongTin: dongThongTinLoc(req.query, 'phoi_ao'), dongNguoiXuat, the });
  }

  const baoCao = xayDungBaoCaoDangBang(list, req.query, req.session.user.ten);
  const ketQua = baoCao.bang.map(b => ({
    tieuDe: b.tieuDe,
    dongThongTin: b.dongThongTin,
    dongNguoiXuat: b.dongNguoiXuat,
    cot: b.cot.map(c => c.header),
    rows: b.rows.map(r => b.cot.map(c => (c.laNgay ? dinhDangNgay(r[c.key]) : (r[c.key] ?? '')))),
  }));
  res.json({ kieu: 'bang', tenFileGoc: baoCao.tenFileGoc, bang: ketQua });
});

function veSheetExcel(wb, bang) {
  const { tenSheet, tieuDe, dongThongTin, dongNguoiXuat, cot, rows, tongSoLuong, tongSoDon } = bang;
  const sheet = wb.addWorksheet(tenSheet);
  cot.forEach((c, i) => { sheet.getColumn(i + 1).width = c.width; });

  sheet.mergeCells(1, 1, 1, cot.length);
  sheet.getCell(1, 1).value = tieuDe;
  sheet.getCell(1, 1).font = { bold: true, size: 13 };

  sheet.mergeCells(2, 1, 2, cot.length);
  sheet.getCell(2, 1).value = dongThongTin;
  sheet.getCell(2, 1).font = { italic: true, size: 10, color: { argb: 'FF52525B' } };

  sheet.mergeCells(3, 1, 3, cot.length);
  sheet.getCell(3, 1).value = dongNguoiXuat;
  sheet.getCell(3, 1).font = { italic: true, size: 9, color: { argb: 'FF9CA3AF' } };

  sheet.addRow([]);

  const dongHeader = sheet.addRow(cot.map(c => c.header));
  dongHeader.font = { bold: true };
  dongHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE5E7EB' } };

  rows.forEach(r => {
    const dong = sheet.addRow(cot.map(c => (c.laNgay ? parseNgay(r[c.key]) : (r[c.key] ?? ''))));
    cot.forEach((c, i) => { if (c.laNgay) dong.getCell(i + 1).numFmt = 'dd/mm/yyyy'; });
  });

  sheet.addRow([]);
  // "Tổng số dòng" (số dòng bảng, đã gộp theo Loại+Kích+Màu với mẫu phôi áo gộp) không hữu ích với
  // người dùng (24/09/2026, theo yêu cầu người dùng) — mẫu 'phoi_ao_gop' có tongSoLuong/tongSoDon
  // (xem xayDungBaoCaoDangBang) thì hiện 2 dòng tổng có ý nghĩa hơn; mẫu khác vẫn giữ "Tổng số dòng".
  if (tongSoLuong !== undefined) {
    sheet.addRow([`TỔNG SỐ LƯỢNG TẤT CẢ CÁC PHÔI CẦN LẤY: ${tongSoLuong}`]).font = { bold: true };
    sheet.addRow([`TỔNG SỐ LƯỢNG ĐƠN: ${tongSoDon}`]).font = { bold: true };
  } else {
    sheet.addRow([`Tổng số dòng: ${rows.length}`]).font = { bold: true };
  }
}

router.get('/excel', async (req, res) => {
  const list = await layDonDaLoc(req.query, req.session.user);

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

  const wb = new ExcelJS.Workbook();

  if (xacDinhMau(req.query) === 'don_can_in') {
    await veSheetDonCanInExcel(wb, list, dongThongTinLoc(req.query, 'phoi_ao'), dongNguoiXuatChuoi(req.session.user.ten));
    res.setHeader('Content-Disposition', `attachment; filename="DonCanIn_${ngayChoTenFile(req.query)}.xlsx"`);
  } else {
    const baoCao = xayDungBaoCaoDangBang(list, req.query, req.session.user.ten);
    baoCao.bang.forEach(b => veSheetExcel(wb, b));
    res.setHeader('Content-Disposition', `attachment; filename="${baoCao.tenFileGoc}_${ngayChoTenFile(req.query)}.xlsx"`);
  }

  await wb.xlsx.write(res);
  res.end();
});

function veBangPdf(doc, bang, canTrangMoi) {
  const { tieuDe, dongThongTin, dongNguoiXuat, cot, rows, tongSoLuong, tongSoDon } = bang;
  if (canTrangMoi) doc.addPage();

  doc.font('NotoSans-Bold').fontSize(15).text(tieuDe, { align: 'center' });
  doc.moveDown(0.3);
  doc.font('NotoSans').fontSize(9.5).text(dongThongTin, { align: 'center' });
  doc.moveDown(0.15);
  doc.font('NotoSans').fontSize(8).fillColor('#6b7280').text(dongNguoiXuat, { align: 'center' });
  doc.fillColor('#000000');
  doc.moveDown(1);

  const startX = doc.page.margins.left;
  const usableWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const colWidth = usableWidth / cot.length;
  let y = doc.y;
  const caoHangToiThieu = 16;

  function veDuongKeNgang(yHang, cao) {
    doc.moveTo(startX, yHang + cao - 4).lineTo(startX + usableWidth, yHang + cao - 4)
      .lineWidth(0.5).strokeColor('#e5e7eb').stroke();
    doc.strokeColor('#000000');
  }

  // ĐỔI 24/09/2026, theo yêu cầu người dùng — "bắt buộc phải hiển thị đủ tên của tất cả các đơn hàng",
  // không được cắt bớt (…) như trước (ô gộp nhiều mã đơn ở bảng "phôi áo gộp" — vd 1 dòng gộp 10+ đơn
  // cùng loại/kích/màu — hay bị cắt vì trước đây MỌI hàng đều cố định cao caoHangToiThieu=16, ellipsis
  // cắt bớt chữ cho vừa đúng 1 dòng). Giờ ĐO TRƯỚC chiều cao thật cần cho hàng (lấy max qua mọi ô, ô
  // nào cần bọc nhiều dòng hơn thì hàng đó cao hơn) bằng heightOfString() RỒI MỚI vẽ — khác hẳn cách cũ
  // (vẽ luôn với chiều cao cố định) vốn là nguyên nhân phải cần đến ellipsis ngay từ đầu (bỏ ellipsis
  // mà không đo trước sẽ tái diễn đúng lỗi cũ đã ghi chú ở đây trước khi sửa: pdfkit tự xuống dòng, đè
  // chồng lên hàng kế tiếp vì y vẫn tăng đúng caoHangToiThieu bất kể nội dung cao hơn).
  function veHang(values, dam) {
    doc.font(dam ? 'NotoSans-Bold' : 'NotoSans').fontSize(9);
    const caoNoiDung = Math.max(
      caoHangToiThieu - 4,
      ...values.map(v => doc.heightOfString(String(v ?? ''), { width: colWidth - 4 }))
    );
    const caoHangThat = caoNoiDung + 4;

    // Sang trang MỚI nếu hàng này (đúng chiều cao thật) không còn đủ chỗ — kiểm tra TRƯỚC khi vẽ (khác
    // trước đây kiểm tra SAU, dựa trên giả định mọi hàng cao bằng nhau). Chỉ sang trang khi ĐÃ có nội
    // dung trên trang hiện tại (y > margins.top) — hàng cao bất thường (nhiều chục mã đơn gộp 1 dòng)
    // vẫn phải vẽ ngay trên trang mới thay vì lặp vô hạn việc sang trang vì không bao giờ đủ chỗ.
    if (y > doc.page.margins.top && y + caoHangThat > doc.page.height - doc.page.margins.bottom - 20) {
      doc.addPage();
      y = doc.page.margins.top;
    }

    // KHÔNG truyền 'height' ở đây (khác lúc ĐO ở heightOfString() phía trên) — đã dành đủ chỗ theo
    // đúng caoHangThat rồi (qua y += bên dưới + kiểm tra sang trang ở trên), còn nếu vẫn ép thêm
    // 'height' vào đúng lúc VẼ thì rủi ro pdfkit tính wrap hơi khác lúc ĐO (sai số làm tròn dòng cuối)
    // sẽ lặng lẽ CẮT MẤT vài dòng cuối — đã thấy lỗi thật này khi test (10 mã đơn gộp chỉ hiện 8, mất
    // "9LH579.1, 9LH579.2, 9LH580" dù không có dấu "…" báo hiệu, còn nguy hiểm hơn ellipsis cũ).
    values.forEach((v, i) => {
      doc.text(String(v ?? ''), startX + i * colWidth, y, { width: colWidth - 4 });
    });
    veDuongKeNgang(y, caoHangThat);
    y += caoHangThat;
  }

  veHang(cot.map(c => c.header), true);
  rows.forEach(r => veHang(cot.map(c => (c.laNgay ? dinhDangNgay(r[c.key]) : r[c.key]))));

  y += 10;
  if (y > doc.page.height - doc.page.margins.bottom - 20) { doc.addPage(); y = doc.page.margins.top; }
  doc.font('NotoSans-Bold').fontSize(10);
  // Xem chú thích ở veSheetExcel() — cùng quy tắc: có tongSoLuong (mẫu 'phoi_ao_gop') thì hiện 2 dòng
  // tổng có ý nghĩa hơn "Tổng số dòng" (đếm dòng đã gộp, không phải số phôi/số đơn thật).
  if (tongSoLuong !== undefined) {
    const dong1 = `TỔNG SỐ LƯỢNG TẤT CẢ CÁC PHÔI CẦN LẤY: ${tongSoLuong}`;
    doc.text(dong1, startX, y);
    y += doc.heightOfString(dong1) + 4;
    if (y > doc.page.height - doc.page.margins.bottom - 20) { doc.addPage(); y = doc.page.margins.top; }
    doc.text(`TỔNG SỐ LƯỢNG ĐƠN: ${tongSoDon}`, startX, y);
  } else {
    doc.text(`Tổng số dòng: ${rows.length}`, startX, y);
  }
}

router.get('/pdf', async (req, res) => {
  const batDau = Date.now();
  const list = await layDonDaLoc(req.query, req.session.user);

  res.setHeader('Content-Type', 'application/pdf');

  if (xacDinhMau(req.query) === 'don_can_in') {
    res.setHeader('Content-Disposition', `attachment; filename="DonCanIn_${ngayChoTenFile(req.query)}.pdf"`);

    const rong = mmToPt(KHO_GIAY_MM.rong);
    const cao = mmToPt(KHO_GIAY_MM.cao);
    const doc = new PDFDocument({ size: [rong, cao], margin: 0 });
    doc.registerFont('NotoSans', FONT_REGULAR);
    doc.registerFont('NotoSans-Bold', FONT_BOLD);
    doc.pipe(res);
    // Đo (15/10/2026 — có lần IN ĐƠN 91–127 giây dù dựng từng đơn chỉ ~2 giây): dung lượng file + lúc dựng xong + lúc gửi xong / người
    // dùng bỏ đi, để biết chậm ở dựng PDF hay ở đường truyền tới máy người dùng. "Dựng xong" lấy NGAY khi vẽ xong đơn cuối — KHÔNG lấy
    // sự kiện 'end' của doc: doc đang pipe vào res nên 'end' chờ cả lúc máy người dùng nhận hết dữ liệu (đường truyền chậm lẫn vào).
    let soByte = 0, dungXongMs = null, soDaVe = 0;
    doc.on('data', c => { soByte += c.length; });
    res.on('close', () => console.log(`[IN ĐƠN] PDF vẽ ${soDaVe}/${list.length} đơn: ${Math.round(soByte / 1024)}KB, dựng xong ${dungXongMs ?? '(chưa — dừng)'}ms, `
      + `${res.writableFinished ? 'gửi xong' : 'NGƯỜI DÙNG BỎ ĐI'} lúc ${Date.now() - batDau}ms`));

    if (list.length === 0) {
      doc.font('NotoSans').fontSize(9).text('Không có đơn nào khớp bộ lọc.', 10, 10);
    } else {
      // Người dùng bỏ đi (kết nối đóng) -> dừng ngay, không tải ảnh/vẽ tiếp các đơn còn lại cho không ai nhận (15/10/2026).
      await veTrangDonCanInPdf(doc, list, dongNguoiXuatChuoi(req.session.user.ten), () => { soDaVe++; }, () => res.destroyed);
    }
    dungXongMs = Date.now() - batDau;
    doc.end();
    return;
  }

  const baoCao = xayDungBaoCaoDangBang(list, req.query, req.session.user.ten);
  res.setHeader('Content-Disposition', `attachment; filename="${baoCao.tenFileGoc}_${ngayChoTenFile(req.query)}.pdf"`);

  const doc = new PDFDocument({ margin: 24, size: 'A4', layout: 'landscape' });
  doc.registerFont('NotoSans', FONT_REGULAR);
  doc.registerFont('NotoSans-Bold', FONT_BOLD);
  doc.pipe(res);

  baoCao.bang.forEach((b, i) => veBangPdf(doc, b, i > 0));

  doc.end();
});

// ============================================================
// TẠO FILE "IN ĐƠN" CÓ TIẾN ĐỘ — chạy nền + client hỏi tiến độ định kỳ (polling), bổ sung 04/09/2026
// theo yêu cầu người dùng. Khác với luồng quét QR/đổi trạng thái hàng loạt (chayHangLoatCoTienDo
// trong public/js/api.js — tách được thành nhiều lệnh gọi API độc lập từ trình duyệt), tạo file
// PDF/Excel là 1 tiến trình LIÊN TỤC ngay trên server (build 1 file duy nhất, không tách nhỏ được từ
// phía trình duyệt) nên phải dùng mô hình: server tạo "công việc" (job) chạy nền, trả về jobId ngay;
// client hỏi lại tiến độ mỗi vài trăm ms tới khi xong rồi mới tải file về qua 1 URL riêng.
// CHỈ áp dụng cho mẫu 'don_can_in' (IN ĐƠN) — đây là mẫu DUY NHẤT phải tải ảnh từng đơn một
// (taiAnhChoDon) nên mới chậm; 'phoi_ao_gop'/'tracking' không đụng ảnh, đã đủ nhanh, vẫn dùng
// nguyên route /pdf và /excel ở trên như cũ.
// ============================================================
const _congViecInDon = new Map(); // jobId -> { tongSo, daXong, trangThai: 'dang_chay'|'xong'|'huy'|'loi', daHuy, buffer, contentType, tenFile, loi, capNhatLucNao }
const THOI_GIAN_GIU_JOB_MS = 15 * 60 * 1000; // dọn job cũ hơn 15 phút — phòng người dùng bỏ dở không tải về, tránh rò rỉ bộ nhớ

function donDepJobCu() {
  const gioiHan = Date.now() - THOI_GIAN_GIU_JOB_MS;
  for (const [id, job] of _congViecInDon) {
    if (job.capNhatLucNao < gioiHan) _congViecInDon.delete(id);
  }
}

router.post('/don-can-in/bat-dau', async (req, res) => {
  donDepJobCu();

  const dinhDang = req.body.dinhDang === 'excel' ? 'excel' : 'pdf';
  const list = await layDonDaLoc(req.body, req.session.user);

  const jobId = crypto.randomUUID();
  const job = {
    tongSo: list.length, daXong: 0, trangThai: 'dang_chay', daHuy: false,
    buffer: null, contentType: null, tenFile: null, loi: null,
    capNhatLucNao: Date.now(), batDau: Date.now(),
  };
  _congViecInDon.set(jobId, job);

  res.json({ jobId, tongSo: list.length });

  // Xử lý THẬT chạy nền sau khi đã trả response — KHÔNG await ở trên.
  (async () => {
    try {
      const onTienDo = () => { job.daXong += 1; job.capNhatLucNao = Date.now(); };
      const kiemTraHuy = () => job.daHuy;
      const tenNguoiDung = req.session.user.ten;

      if (dinhDang === 'excel') {
        const wb = new ExcelJS.Workbook();
        await veSheetDonCanInExcel(wb, list, dongThongTinLoc(req.body, 'phoi_ao'), dongNguoiXuatChuoi(tenNguoiDung), onTienDo, kiemTraHuy);
        if (!job.daHuy) {
          job.buffer = Buffer.from(await wb.xlsx.writeBuffer());
          job.contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
          job.tenFile = `DonCanIn_${ngayChoTenFile(req.body)}.xlsx`;
        }
      } else {
        const rong = mmToPt(KHO_GIAY_MM.rong);
        const cao = mmToPt(KHO_GIAY_MM.cao);
        const doc = new PDFDocument({ size: [rong, cao], margin: 0 });
        doc.registerFont('NotoSans', FONT_REGULAR);
        doc.registerFont('NotoSans-Bold', FONT_BOLD);

        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        const daGhiXong = new Promise(resolve => doc.on('end', resolve));

        if (list.length === 0) {
          doc.font('NotoSans').fontSize(9).text('Không có đơn nào khớp bộ lọc.', 10, 10);
        } else {
          await veTrangDonCanInPdf(doc, list, dongNguoiXuatChuoi(tenNguoiDung), onTienDo, kiemTraHuy);
        }
        // Vẫn phải đóng doc dù đã bị hủy giữa chừng — nếu không, sự kiện 'end' không bao giờ bắn,
        // 'daGhiXong' treo mãi, job không bao giờ cập nhật xong trạng thái.
        doc.end();
        await daGhiXong;

        if (!job.daHuy) {
          job.buffer = Buffer.concat(chunks);
          console.log(`[IN ĐƠN] File PDF ${list.length} đơn (chạy nền): ${Math.round(job.buffer.length / 1024)}KB, dựng ${Date.now() - job.batDau}ms`);
          job.contentType = 'application/pdf';
          job.tenFile = `DonCanIn_${ngayChoTenFile(req.body)}.pdf`;
        }
      }
      job.trangThai = job.daHuy ? 'huy' : 'xong';
    } catch (err) {
      console.error('[Reports] Lỗi tạo file IN ĐƠN (chạy nền):', err.message);
      job.trangThai = 'loi';
      job.loi = err.message;
    }
    job.capNhatLucNao = Date.now();
  })();
});

// "IN ĐƠN TỪ FILE PHÔI" (29/09/2026, theo yêu cầu người dùng) — nhận file DSPhoiAoTongHop.pdf, đọc các mã đơn trong
// đó (services/docMaDonTuPdf.js) và trả về: sttKeys = mã tìm được trong phạm vi Xưởng người dùng (ĐÚNG thứ tự trong
// file), khongThay = mã không có / ngoài Xưởng. Giao diện báo khongThay rồi gọi /don-can-in/bat-dau (giuThuTu) như IN
// ĐƠN ĐANG CHỌN — cùng file DonCanIn, không đổi trạng thái đơn nào.
// 5MB: file phôi thật chỉ vài chục KB — giới hạn chặt để 1 PDF nén bất thường không làm phình bộ nhớ máy chủ.
const nhanFilePdf = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('file');
router.post('/don-can-in/doc-file-phoi', (req, res, next) => nhanFilePdf(req, res, err => {
  if (!err) return next();
  res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File quá lớn (tối đa 5MB) — hãy dùng file DSPhoiAoTongHop.pdf do hệ thống xuất.' : `Không nhận được file (${err.message}).` });
}), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Chưa chọn file PDF.' });
  if (!req.file.buffer.subarray(0, 1024).toString('latin1').includes('%PDF')) return res.status(400).json({ error: 'File tải lên không phải PDF.' });
  const { rows } = await orderService.getAll();
  const tatCa = new Set(rows.map(r => r.STT_Key));
  const trongPhamVi = new Set(orderService.locTheoXuong(rows, req.session.user).map(r => r.STT_Key));
  let dsMa;
  try {
    dsMa = await docMaDonTuPdf(req.file.buffer, ma => tatCa.has(ma));
  } catch (err) {
    return res.status(400).json({ error: `Không đọc được file PDF (${err.message}).` });
  }
  if (dsMa.length === 0) {
    return res.status(400).json({ error: 'Không tìm thấy mã đơn nào trong bảng của file — hãy dùng đúng file DSPhoiAoTongHop.pdf do hệ thống xuất (file scan/ảnh chụp không đọc được chữ).' });
  }
  res.json({ sttKeys: dsMa.filter(k => trongPhamVi.has(k)), khongThay: dsMa.filter(k => !trongPhamVi.has(k)) });
});

router.get('/don-can-in/tien-do/:jobId', (req, res) => {
  const job = _congViecInDon.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Không tìm thấy tiến trình (có thể đã hết hạn)' });
  res.json({ tongSo: job.tongSo, daXong: job.daXong, trangThai: job.trangThai, loi: job.loi, loiAnh: job.loiAnh || [] });
});

// Nút "DỪNG" ở public/orders.html gọi route này — chỉ đặt cờ 'daHuy', KHÔNG xoá job ngay (job vẫn
// đang chạy nền, cần tự đọc cờ này ở kiemTraHuy() rồi mới dừng đúng chỗ — xem router.post('/bat-dau')).
router.post('/don-can-in/huy/:jobId', (req, res) => {
  const job = _congViecInDon.get(req.params.jobId);
  if (job && job.trangThai === 'dang_chay') job.daHuy = true;
  res.json({ ok: true });
});

router.get('/don-can-in/tai-ve/:jobId', (req, res) => {
  const job = _congViecInDon.get(req.params.jobId);
  if (!job || job.trangThai !== 'xong') {
    return res.status(404).json({ error: 'File chưa sẵn sàng hoặc đã hết hạn' });
  }
  res.setHeader('Content-Type', job.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${job.tenFile}"`);
  res.send(job.buffer);
  _congViecInDon.delete(req.params.jobId); // đã tải về xong, dọn ngay không cần đợi hết hạn
});

// "THUÊ TEAM KHÁC" (bổ sung 28/09/2026, theo yêu cầu người dùng) — PDF bàn giao các đơn ĐANG CHỌN cho team thêu bên
// ngoài (services/thueTeamKhacService.js). admin/superadmin/ve_file. Chạy nền chung kho _congViecInDon với IN ĐƠN —
// giao diện hỏi tiến độ/dừng/tải về qua đúng 3 route /don-can-in/... ở trên (tien-do trả thêm loiAnh: ảnh thiếu).
// Đơn không tìm thấy/khác Xưởng -> từ chối cả lượt (không bỏ sót đơn nào mà vẫn xuất). Tên file theo giờ VN lúc bấm.
router.post('/thue-team-khac/bat-dau', async (req, res) => {
  const user = req.session.user;
  if (!laAdmin(user.vaiTro) && user.vaiTro !== 've_file') return res.status(403).json({ error: 'Vai trò này không dùng được THUÊ TEAM KHÁC' });
  const sttKeys = [...new Set((Array.isArray(req.body.sttKeys) ? req.body.sttKeys : []).map(k => String(k).trim()).filter(Boolean))];
  if (sttKeys.length === 0) return res.status(400).json({ error: 'Hãy chọn ít nhất 1 đơn hàng.' });
  const { rows } = await orderService.getManyByKeys(sttKeys, { fresh: true });
  const theoKey = new Map(orderService.locTheoXuong(rows, user).map(r => [r.STT_Key, r]));
  const khongThay = sttKeys.filter(k => !theoKey.has(k));
  if (khongThay.length) return res.status(404).json({ error: `Không tìm thấy đơn: ${khongThay.join(', ')} — bỏ chọn đơn này rồi xuất lại.` });

  const DINH_DANG = {
    pdf: { ext: 'pdf', ct: 'application/pdf', ham: taoPdfThueTeamKhac },
    csv: { ext: 'csv', ct: 'text/csv; charset=utf-8', ham: taoCsvThueTeamKhac },
    xlsx: { ext: 'xlsx', ct: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ham: taoXlsxThueTeamKhac },
  };
  const dinhDang = DINH_DANG[String(req.body.dinhDang || 'pdf').toLowerCase()] ? String(req.body.dinhDang || 'pdf').toLowerCase() : 'pdf';
  const cfg = DINH_DANG[dinhDang];

  donDepJobCu();
  const vn = thoiGianVNISOString(); // "2026-09-28T15:30:25.123+07:00"
  const tenFile = `THUE_TEAM_KHAC_${vn.slice(0, 10).replace(/-/g, '')}_${vn.slice(11, 19).replace(/:/g, '')}.${cfg.ext}`;
  const thoiGianXuat = `${vn.slice(8, 10)}/${vn.slice(5, 7)}/${vn.slice(0, 4)} ${vn.slice(11, 19)}`;
  const jobId = crypto.randomUUID();
  const job = {
    tongSo: sttKeys.length, daXong: 0, trangThai: 'dang_chay', daHuy: false,
    buffer: null, contentType: cfg.ct, tenFile, loi: null, loiAnh: [], capNhatLucNao: Date.now(),
  };
  _congViecInDon.set(jobId, job);
  res.json({ jobId, tongSo: sttKeys.length, tenFile });

  (async () => {
    try {
      const opt = {
        thoiGianXuat, nguoiXuat: user.ten,
        onTienDo: () => { job.daXong += 1; job.capNhatLucNao = Date.now(); },
        kiemTraHuy: () => job.daHuy,
      };
      if (dinhDang === 'xlsx') { // cột "MÃ ĐƠN HÀNG": dựng PDF nhãn đơn + upload Drive (thư mục ở Settings) -> link anyone-view
        const raw = caiDat.layCaiDatVanHanh().THUE_TEAM_DRIVE_FOLDER || MAC_DINH_THU_MUC_DRIVE;
        const thuMuc = layFolderIdTuLinkDrive(raw) || raw; // chấp nhận lưu dạng ID hoặc link
        opt.layLinkMaDon = async (don) => uploadPdfChiaSe(thuMuc, `${don.STT_Key}.pdf`, await taoPdfMotDon(don));
      }
      const ketQua = await cfg.ham(sttKeys.map(k => theoKey.get(k)), opt);
      if (!ketQua) {
        job.trangThai = 'huy';
      } else {
        Object.assign(job, { buffer: ketQua.buffer, loiAnh: ketQua.dsLoi, trangThai: 'xong' });
        try { // lỗi ghi lịch sử không được làm mất file PDF đã tạo xong
          ghiLogNhieu(sttKeys.map(sttKey => {
            const loi = ketQua.dsLoi.filter(l => l.sttKey === sttKey);
            return {
              nguoiDung: user.ten, vaiTro: user.vaiTro, hanhDong: 'XUAT_PDF_THUE_TEAM_KHAC', sttKey,
              chiTiet: { tenFile, dinhDang: dinhDang.toUpperCase(), soDon: sttKeys.length, soAnhLoi: loi.length, anhLoi: loi.map(l => `${l.nhan}: ${l.loi}${l.link ? ` (${l.link})` : ''}`) },
            };
          }));
        } catch (err) {
          console.error('[Reports] Lỗi ghi lịch sử THUÊ TEAM KHÁC:', err.message);
        }
      }
    } catch (err) {
      console.error('[Reports] Lỗi tạo PDF THUÊ TEAM KHÁC:', err.stack || err.message);
      job.trangThai = 'loi';
      job.loi = err.message;
    }
    job.capNhatLucNao = Date.now();
  })();
});

module.exports = router;
