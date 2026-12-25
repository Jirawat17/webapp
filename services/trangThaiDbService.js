const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

// ============================================================
// Lưu các cột APP TỰ GHI của Don_Hang_ALL (trạng thái, hash ảnh, nhóm hàng loạt, tracking...) — TÁCH
// KHỎI Google Sheets, ghi theo SQLite bằng SQLite thay vì số dòng vật lý (bổ sung 18/09/2026, xem
// docs/superpowers/specs/2026-09-18-chuyen-cot-app-ghi-sang-sqlite-design.md).
//
// ROOT CAUSE (đã xác nhận với người dùng — xem
// docs/superpowers/specs/2026-09-17-sua-loi-ghi-lech-dong-vstack-design.md): cột "gốc" của Don_Hang_ALL
// (STT_Key, tên khách, link ảnh...) là công thức QUERY(VSTACK(...)) SỐNG, ghép từ ~19 sheet con — vị
// trí DÒNG VẬT LÝ của 1 đơn có thể đổi bất cứ lúc nào công thức tính lại, kể cả không ai đụng trực tiếp
// vào Don_Hang_ALL. Trước đây các cột app tự ghi (TRANG_THAI_XUONG, HASH_ANH_MAU...) là cột TĨNH nằm
// CHUNG sheet đó — dù app ghi ĐÚNG dòng tại thời điểm ghi (đã sửa 17/09/2026), dữ liệu ĐÃ ghi đúng vẫn
// có thể bị "lạc chủ" SAU ĐÓ nếu dòng xáo trộn (Sheets không có khái niệm "ô này thuộc đơn nào", chỉ có
// số dòng vật lý). Chuyển hẳn sang SQLite, ghi theo KHOÁ (stt_key) — không còn khái niệm "dòng vật lý"
// nên xoá được toàn bộ lớp rủi ro này, không chỉ tại thời điểm ghi mà cả VỀ SAU.
//
// Toàn bộ cột dưới đây đã xác nhận với người dùng là CHỈ app ghi — không cột nào nằm trong vùng công
// thức sống (A:AM của Don_Hang_ALL sau khi người dùng cấu trúc lại Sheet 18/09/2026). DUONG_DAN_URL/
// MOCKUP KHÔNG có trong danh sách này dù trước đây app có ghi (routes/photos.js mốc 'mau'/'mockup') —
// 2 mốc đó đã bị xoá hẳn (người dùng chọn: 2 ảnh này từ giờ CHỈ nhập tay ở sheet RAW lúc lên đơn, app
// chỉ đọc không ghi nữa).
const CAC_COT = [
  'TRANG_THAI_PHOI', 'TRANG_THAI_VE_FILE', 'QUOC_GIA', 'MA_CODE_STT', 'MA_KHACH_HANG', 'NGUOI_VAN_HANH',
  // Anh_File_Theu_URL_2/_3 (bổ sung 24/09/2026, theo yêu cầu người dùng — cho phép tải ảnh file thêu
  // THỨ 2 và THỨ 3, độc lập với nhau, xem routes/photos.js COT_ANH_THEO_MOC) — tự thêm cột qua cơ chế
  // bên dưới, không cần migrate tay.
  'Anh_File_Theu_URL', 'Anh_File_Theu_URL_2', 'Anh_File_Theu_URL_3', 'Anh_Da_San_Xuat_URL', 'TRONG_LUONG', 'TRANG_THAI_XUONG', 'Anh_Da_Dan_Tem_URL',
  // Anh_Da_San_Xuat_URL_2 / THOI_GIAN_ANH_SAN_XUAT (14/10/2026, theo yêu cầu người dùng — tối đa 2 ảnh đã sản xuất mỗi đơn, đơn chỉ
  // chuyển "Đã sản xuất" khi chụp xong cả lượt): ảnh thứ 2 + lúc lưu ẢNH 1 của lượt đang chụp (routes/photos.js#soAnhSanXuatLuotNay).
  'Anh_Da_San_Xuat_URL_2', 'THOI_GIAN_ANH_SAN_XUAT',
  'NGUOI_VE_FILE', 'GHI_CHU_VE_FILE', 'NGUOI_CHAY_MAY', 'GHI_CHU_CHAY_MAY', 'HASH_ANH_MAU', 'NHOM_HANG_LOAT',
  'AUTO_TRACKING', 'THOI_GIAN_IN_MA', 'IN_LABEL', 'THOI_GIAN_IN_LABEL', 'DON_UU_TIEN', 'THOI_GIAN_DANH_UU_TIEN', 'TAM_THOI',
  // THOI_GIAN_SAN_XUAT (29/09/2026) — lần gần nhất đơn chuyển sang "Đã sản xuất"; mốc tính giờ tự động mua
  // tracking (services/trackingAutoService.js). AUTO_TRACKING giữ cột cũ nhưng không còn dùng trong logic.
  // (THOI_GIAN_CHAY_MAY — mốc cũ bản trước, đã bỏ; cột có thể còn trong DB, không ảnh hưởng.)
  'THOI_GIAN_SAN_XUAT',
  // THOI_GIAN_VE_FILE / THOI_GIAN_DAN_TEM (02/10/2026, Tự động quét QC) — lần gần nhất đơn chuyển sang "Đã vẽ file" (cột
  // TRANG_THAI_VE_FILE) / "ĐÃ DÁN TEM"; mốc tính thời gian chờ Auto QC1 / Auto QC3 (services/qc/qcAutoService.js).
  'THOI_GIAN_VE_FILE', 'THOI_GIAN_DAN_TEM',
  // THOI_GIAN_DOI_TRANG_THAI (02/10/2026, theo yêu cầu người dùng — menu QC "Đơn hàng vừa cập nhật trạng thái"): lần gần
  // nhất 1 trong 3 cột TRANG_THAI_XUONG / TRANG_THAI_PHOI / TRANG_THAI_VE_FILE THẬT SỰ đổi giá trị. Tự ghi trong ghiDe()
  // bên dưới (điểm ghi duy nhất) — không ai ghi tay; đơn đổi trước khi có cột này để trống (không suy từ lịch sử cũ).
  'THOI_GIAN_DOI_TRANG_THAI',
  // NGUOI_DOI_TRANG_THAI / TRANG_THAI_TRUOC_DO (02/10/2026): người thực hiện lần đổi đó + giá trị TRƯỚC KHI đổi của các cột trạng thái
  // vừa đổi (JSON {cột: giá trị cũ}). Cùng ghi với THOI_GIAN_DOI_TRANG_THAI trong ghiDe(); đơn đổi trước khi có 2 cột này để trống.
  'NGUOI_DOI_TRANG_THAI', 'TRANG_THAI_TRUOC_DO',
  'HANG_VAN_CHUYEN', 'TRACKING_ID', 'TRANG_THAI_TRACKING', 'THOI_GIAN_CAP_NHAT_TRACKING',
  // MA_NODE_TRACKING/MA_TRANG_THAI_NODE_TRACKING (bổ sung 21/09/2026, theo yêu cầu người dùng — xem
  // services/trackingAutoService.js#daGiaoThanhCongGke): lưu song song mã "order_node"/"node_status"
  // GỐC của GKE (không phải chuỗi mô tả tiếng Việt TRANG_THAI_TRACKING) — dùng để nhận diện đơn đã giao
  // xong THẬT (tránh quét GKE dư), vì node_status="000" một mình KHÔNG có nghĩa "xong" (nhiều bước đầu
  // của pipeline cũng có node_status="000") — phải xét đúng cặp với order_node.
  'MA_NODE_TRACKING', 'MA_TRANG_THAI_NODE_TRACKING', 'KHACH_HANG',
  'XUONG', 'NguoiCapNhatCuoi', 'ThoiGianCapNhatCuoi',
  // TRACKING_CHUNG_CUA (bổ sung 26/09/2026, DonNhieuAo — xem services/donNhieuAoService.js): STT_Key của
  // đơn ".1" đã mua tracking, khi TRACKING_ID của đơn này là bản SAO từ đơn đó. Rỗng = tracking của chính đơn.
  'TRACKING_CHUNG_CUA',
  // DA_MUA_TRACKING (bổ sung 29/09/2026, theo yêu cầu người dùng — lọc "Đã mua Tracking" ở Danh sách đơn hàng):
  // 'YES'/'NO', TÍNH từ TRACKING_ID/TRACKING_CHUNG_CUA/TRACKING_ID2 (orderService.js#tinhDaMuaTracking) — không
  // ai ghi tay; getAll() tự đồng bộ lại mỗi lần đọc, update() ghi ngay khi tracking đổi.
  'DA_MUA_TRACKING',
  // TAI_KHOAN_GKE (bổ sung 27/09/2026) — id tài khoản GKE đã TẠO vận đơn cho đơn này (xem
  // gkeService.js#layCauHinhGkeChoDon) — in lại tem/tra trạng thái luôn dùng đúng tài khoản đó, kể cả khi
  // đơn đổi Xưởng sau khi mua. Rỗng = chưa tạo vận đơn (hoặc tạo trước khi có cột này).
  'TAI_KHOAN_GKE',
  // Giới hạn thử TỰ ĐỘNG mua tracking (30/09/2026, theo yêu cầu người dùng — trackingAutoService.js#ghiNhanLanThuTuDong):
  // số lần job tự động thử mà lỗi riêng của đơn, 'THU_CONG' khi đủ 10 lần (job bỏ qua đơn, chỉ còn mua tay), lỗi +
  // thời điểm thử gần nhất. Mua thành công / "Cho tự động thử lại" -> xoá cả 4.
  'TU_MUA_SO_LAN_THU', 'TU_MUA_CHE_DO', 'TU_MUA_LOI_GAN_NHAT', 'TU_MUA_THOI_GIAN_THU',
  // TU_MUA_HANG (28/10/2026): hãng job tự mua đã chọn cho đơn ('GKE'/'KL'/'HPW') — ghi TRƯỚC lần gọi hãng đầu tiên, các lần thử sau
  // LUÔN dùng lại hãng này (người dùng chốt: lỗi không đổi hãng). Xoá khi mua được.
  'TU_MUA_HANG',
  // TU_MUA_CHUA_RO_TU (28/10/2026): lúc job tự mua KL / HPW gặp lỗi "chưa rõ kết quả" ĐẦU TIÊN (mất kết nối, KL đang cấp mã...) — lỗi loại này
  // không đếm vào 10 lần thử trong 24 giờ đầu, quá 24 giờ thì đếm (trackingAutoService#muaTuDongTheoHang). Xoá cùng các cột theo dõi lần thử.
  'TU_MUA_CHUA_RO_TU',
  // THONG_TIN_GKE_CHO_DON_LOI (01/10/2026, theo yêu cầu người dùng) — JSON {cột: giá trị} người dùng sửa tay ở hộp đỏ
  // "mua thủ công" (vd {"MA_ZIPCODE":"75432"}); CHỈ đè lên dữ liệu đơn trong lượt gửi GKE (trackingAutoService.js#apDungThongTinGke),
  // KHÔNG ghi Google Sheet, không hiển thị thay dữ liệu gốc ở nơi khác.
  'THONG_TIN_GKE_CHO_DON_LOI',
  // THONG_TIN_KL_CHO_DON_LOI (16/11/2026, theo yêu cầu người dùng) — JSON {cột: giá trị} người dùng sửa tay ở hộp đỏ KL
  // "mua thủ công"; CHỈ đè lên dữ liệu đơn trong lượt gửi KL (trackingAutoService.js#apDungThongTinKl), KHÔNG ghi Google Sheet.
  'THONG_TIN_KL_CHO_DON_LOI',
  // GHI_CHU_XUONG_NOI_BO (bổ sung 28/09/2026, theo yêu cầu người dùng) — bản lưu trong app của ô "Ghi chú
  // xưởng" ở Chi tiết đơn, LUÔN ghi mỗi lần bấm Lưu (kể cả khi ghi sang Sheet Seller lỗi). Bản chính là cột
  // GHI_CHU_XUONG (cột Q) trong Sheet của Seller — app ghi ngược vào đó (services/sheetSellerService.js) và
  // đọc lại qua RAW -> Don_Hang_ALL. KHÔNG đặt tên GHI_CHU_XUONG ở đây: cột SQLite cùng tên sẽ ĐÈ giá trị
  // Sheet khi gộp dữ liệu (orderService.js#getAll), che mất ghi chú Seller đã nhập.
  'GHI_CHU_XUONG_NOI_BO',
  // SO_MUI_CHI_NOI_BO / SO_MUI_CHI_LUC (07/10/2026, theo yêu cầu người dùng) — bản trong app của "Số mũi chỉ" + lúc lưu. CHỈ ghi
  // sau khi ghi vào ô GhiChuTinhGia của Sheet Seller THÀNH CÔNG (routes/orders.js POST /:sttKey/so-mui-chi); order.html hiện bản
  // này trong ~30 phút đầu nếu Don_Hang_ALL chưa kịp cập nhật. Không đặt tên GhiChuTinhGia: sẽ đè giá trị Sheet khi gộp dữ liệu.
  'SO_MUI_CHI_NOI_BO',
  'SO_MUI_CHI_LUC',
  // CANH_BAO_TT_LOAI / CANH_BAO_TT_TU (07/10/2026, theo yêu cầu người dùng) — cảnh báo TINH_TRANG HOLD/CANCELLED/REFUNDED chỉ kéo
  // dài 21 ngày: LOAI = loại app đang thấy ('' = bình thường), TU = lúc app PHÁT HIỆN loại đó (Sheet không cho biết lúc khách sửa).
  // Ghi ở orderService.js#dongBoCanhBaoTinhTrang mỗi lần đọc Sheet, chỉ khi đổi.
  'CANH_BAO_TT_LOAI',
  'CANH_BAO_TT_TU',
  // MOC_VAO_TRANG_THAI (07/10/2026, theo yêu cầu người dùng — cảnh báo Vàng/Cam/Đỏ tính giờ từ "trạng thái đầu vào"): JSON
  // {trạng thái TRANG_THAI_XUONG: lúc đơn VÀO trạng thái đó lần gần nhất}. Chỉ ghiDe() tự ghi, xem capNhatMocVaoTrangThai().
  'MOC_VAO_TRANG_THAI',
  // Y6 (11/10/2026): lúc NHẬN vẽ file / chạy máy (orderService.update đóng dấu, kể cả admin chỉ định người khác).
  'THOI_GIAN_NHAN_VE_FILE', 'THOI_GIAN_NHAN_CHAY_MAY',
  // L2 (11/10/2026): lúc mua tracking (TRACKING_ID đổi sang giá trị mới khác rỗng) và lúc TRANG_THAI_TRACKING ĐỔI giá trị — ghiDe() tự
  // đóng dấu (mọi đường ghi đều qua đây). Đơn đang có tracking lúc triển khai: mốc = lúc triển khai (người dùng chốt 11/10/2026).
  'THOI_GIAN_MUA_TRACKING', 'THOI_GIAN_DOI_TRANG_THAI_TRACKING',
  // THOI_GIAN_SU_KIEN_TRACKING (21/11/2026): timestamp sự kiện gần nhất từ chính hãng vận chuyển (KL: eventTime, HPW: date, GKE: chưa rõ).
  // Chính xác hơn THOI_GIAN_DOI_TRANG_THAI_TRACKING cho "đứng yên X ngày". DIA_DIEM_TRACKING: location từ hãng (KL/HPW), ví dụ "Los Angeles, CA, US".
  'THOI_GIAN_SU_KIEN_TRACKING', 'DIA_DIEM_TRACKING',
  // NGUON_TRACKING (11/10/2026, theo yêu cầu người dùng): 'SELLER' = TRACKING_ID chép từ mã Seller điền trong Sheet (TRACKING_ID2) —
  // orderService.js#dongBoTrackingSeller tự ghi/cập nhật/xoá; '' = app mua hoặc nhập tay. BO_QUA_CANH_BAO_THU_CONG: "người|lúc"
  // superadmin bấm "Bỏ qua" ở khung cảnh báo đơn chuyển mua thủ công — đơn không hiện lại ở khung đó (trống = hiện bình thường).
  'NGUON_TRACKING', 'BO_QUA_CANH_BAO_THU_CONG',
  // LOI_TRA_TRACKING (16/10/2026): "lúc|lý do" lần tra trạng thái tracking GKE GẦN NHẤT bị lỗi (trackingAutoService.capNhatTrangThaiTracking
  // ChoDon ghi, tra được thì xoá) — danh sách lỗi dữ liệu gửi Seller hằng ngày (baoCaoVanHanhService) đọc.
  'LOI_TRA_TRACKING',
  // Hãng mua tracking KL (22/10/2026, theo yêu cầu người dùng — services/klService.js, trackingKlService.js). TRACKING_ID/HANG_VAN_CHUYEN
  // DÙNG CHUNG với GKE (1 đơn chỉ 1 tracking); DON_VI_VAN_CHUYEN cho biết tracking đó mua qua hãng nào: '' = GKE / Seller (như cũ),
  // 'KL' = mua qua KL. KL_ORDER_SID = mã đơn bên KL (lấy label / tra đơn); KL_PHI_USD / KL_PHI_VND = phí KL trả về lúc tạo đơn;
  // TAI_KHOAN_KL = id tài khoản KL đã tạo đơn (lấy label về sau dùng đúng tài khoản dù đơn đổi Xưởng).
  'DON_VI_VAN_CHUYEN', 'KL_ORDER_SID', 'KL_PHI_USD', 'KL_PHI_VND', 'TAI_KHOAN_KL',
  // KL_DANG_TAO: lúc (ISO) đã GỬI lệnh tạo đơn KL mà chưa có kết quả ('' = không). Cột RIÊNG — KHÔNG dùng TAM_THOI (nhiều nơi hiểu TAM_THOI
  // là "vận đơn GKE đang chờ tem": danh sách đơn, DonNhieuAo, xuất Excel GKE, lịch sử).
  'KL_DANG_TAO',
  // Hãng HPW / VNEpacket (22/10/2026 — services/hpwService.js, trackingHpwService.js). DON_VI_VAN_CHUYEN = 'HPW'. Mua 2 bước: tạo lô hàng
  // (HPW_REFERENCE_ID = mã lô bên HPW, vd HPW0224123456) -> mua label (TRACKING_ID). HPW_MA_GUI = mã đơn đã gửi HPW (ShippingReferenceId:
  // STT_Key, sau khi huỷ lô thì STT_Key-2, -3... vì HPW không cho trùng); HPW_PHI_USD = phí (total); HPW_LABEL_PATH = link label PDF;
  // TAI_KHOAN_HPW = id tài khoản HPW; HPW_DANG_TAO = lúc gửi lệnh tạo / mua label chưa rõ kết quả; HPW_GOI_Y_DIA_CHI = gợi ý sửa địa chỉ
  // HPW trả lúc tạo lô (đã dừng trước bước mua label).
  'HPW_REFERENCE_ID', 'HPW_MA_GUI', 'HPW_PHI_USD', 'HPW_LABEL_PATH', 'TAI_KHOAN_HPW', 'HPW_DANG_TAO', 'HPW_GOI_Y_DIA_CHI',
  // CanhBaoDaGui: không nằm trong danh sách 31 cột người dùng liệt kê (có thể chỉ là sót khi liệt kê) —
  // nhưng rà code xác nhận đây CŨNG là cột app tự ghi (cờ chống spam Telegram cảnh báo 3 tầng),
  // không thuộc RAW/A:AM lẫn AN:BR người dùng mô tả. Xếp vào đây theo đúng tiêu chí "app tự ghi" đã
  // thống nhất — nếu không đúng ý người dùng, dễ dàng bỏ khỏi danh sách này sau.
  // 16/10/2026: bỏ gửi Telegram cảnh báo (services/canhBaoJob.js đã xoá) — cột KHÔNG còn ai ghi, giữ lại chỉ để không mất dữ liệu cũ.
  'CanhBaoDaGui',
  // DA_XOA (bổ sung 20/09/2026, cho nút "Xoá dữ liệu đơn hàng" CHỈ superadmin — xem
  // services/xoaDuLieuDonService.js): KHÔNG bao giờ tồn tại trong Sheets (cột thuần app-nội-bộ, khác mọi
  // cột khác trong danh sách này vốn từng là cột tĩnh trong Don_Hang_ALL trước 18/09/2026) — dùng để ẨN
  // VĨNH VIỄN 1 đơn khỏi mọi danh sách trong app (orderService.js#getAll lọc bỏ) vì KHÔNG có cách xoá
  // thật dòng RAW gốc trên Sheets (xem services/xoaDuLieuDonService.js để biết lý do đầy đủ).
  'DA_XOA',
];

const DUONG_DAN_DB = process.env.SQLITE_DB_PATH || path.join(__dirname, '..', 'data', 'trang_thai_don.db');

fs.mkdirSync(path.dirname(DUONG_DAN_DB), { recursive: true });

const db = new Database(DUONG_DAN_DB);
db.pragma('journal_mode = WAL');
db.pragma('cache_size = -20480');

db.exec(`CREATE TABLE IF NOT EXISTS trang_thai_don (
  stt_key TEXT PRIMARY KEY,
  ${CAC_COT.map(c => `${c} TEXT NOT NULL DEFAULT ''`).join(',\n  ')}
)`);

// Tự thêm cột MỚI vào bảng ĐÃ TỒN TẠI (bổ sung 20/09/2026, khi thêm cột DA_XOA) — CREATE TABLE IF NOT
// EXISTS ở trên là NO-OP nếu bảng đã tồn tại (trường hợp DB thật trên VPS, đã tạo từ lần migrate
// 18/09/2026), KHÔNG tự thêm cột mới cho bảng cũ. Thiếu bước này, thêm 1 cột vào CAC_COT mà chưa xoá +
// tạo lại DB thật sẽ khiến MỌI câu SELECT/INSERT tham chiếu CAC_COT lỗi "no such column" ngay khi
// deploy. Tự dò + ALTER TABLE cho từng cột còn thiếu — an toàn/idempotent, tự chạy lại vô hại nếu cột
// đã có sẵn, và tự lo cho MỌI cột mới thêm sau này, không chỉ riêng DA_XOA.
const cacCotHienCo = new Set(db.prepare(`PRAGMA table_info(trang_thai_don)`).all().map(c => c.name));
for (const cot of CAC_COT) {
  if (!cacCotHienCo.has(cot)) {
    db.exec(`ALTER TABLE trang_thai_don ADD COLUMN ${cot} TEXT NOT NULL DEFAULT ''`);
  }
}

// Mốc "đã khởi tạo cảnh báo TINH_TRANG 21 ngày" (07/10/2026) — LƯU TRONG DB (không phải cờ trong bộ nhớ: script chạy riêng hay lần ghi
// lỗi sẽ làm mất). Chưa có mốc = lần đồng bộ đầu tiên kể từ khi bật tính năng -> đơn ĐANG sẵn HOLD/CANCELLED/REFUNDED coi như đã cảnh
// báo đủ (người dùng chốt). Mốc chỉ được ghi CÙNG GIAO DỊCH với lần ghi đó (ghiCanhBaoTinhTrang) — ghi lỗi thì lần sau vẫn là "lần đầu".
db.exec(`CREATE TABLE IF NOT EXISTS meta_he_thong (khoa TEXT PRIMARY KEY, gia_tri TEXT NOT NULL DEFAULT '')`);
const KHOA_MOC_CANH_BAO_TT = 'CANH_BAO_TT_DA_KHOI_TAO';
const cauDaKhoiTaoCanhBao = db.prepare(`SELECT 1 FROM meta_he_thong WHERE khoa = ?`);
function daKhoiTaoCanhBaoTinhTrang() {
  return !!cauDaKhoiTaoCanhBao.get(KHOA_MOC_CANH_BAO_TT);
}
const ghiCanhBaoTinhTrang = db.transaction((ds, ghiMocKhoiTao) => {
  ds.forEach(([sttKey, updates]) => ghiDe(sttKey, updates));
  if (ghiMocKhoiTao) {
    db.prepare(`INSERT OR REPLACE INTO meta_he_thong (khoa, gia_tri) VALUES (?, ?)`).run(KHOA_MOC_CANH_BAO_TT, new Date().toISOString());
  }
});

// 2 cột "trạng thái 2 nấc" (TRANG_THAI_PHOI/TRANG_THAI_VE_FILE) LUÔN có 1 giá trị nghiệp vụ thật theo
// pipeline (data/pipelineTinhTrang.js) — không có khái niệm "chưa biết"/trống hợp lệ như các cột khác
// trong CAC_COT (vd GHI_CHU_VE_FILE, NGUOI_VAN_HANH... trống nghĩa là "chưa có", vẫn hợp lệ). '' cho
// riêng 2 cột này CHỈ phát sinh do kỹ thuật lưu trữ — SQL DEFAULT '' khi cột chưa từng được ghi (đơn đã
// có dòng trong bảng vì lý do khác nhưng chưa từng đụng tới cột này), hoặc đơn CHƯA TỪNG có dòng nào
// (RONG_MAC_DINH bên dưới) — KHÔNG PHẢI 1 trạng thái nghiệp vụ thật.
//
// Bổ sung 22/09/2026, theo yêu cầu người dùng — trước đây route quét QR (routes/qr.js) so khớp CHÍNH
// XÁC requireStatus === 'Chưa lấy phôi', nên đơn có TRANG_THAI_PHOI === '' (đơn cũ từ trước ngày
// chuyển cột này sang SQLite 18/09/2026, hoặc đơn có dòng SQLite vì lý do khác nhưng chưa từng đụng
// TRANG_THAI_PHOI) bị từ chối OAN dù bản chất nghiệp vụ đúng là "chưa lấy phôi". Sửa TẬN GỐC ở tầng đọc
// (layTheoKey/layTatCa dưới đây) thay vì vá riêng từng route đang so khớp requireStatus — mọi nơi đọc
// qua 2 hàm này (và getAll() dùng RONG_MAC_DINH khi đơn chưa từng có dòng nào) đều thấy đúng giá trị
// nghiệp vụ, không cần sửa lại nếu sau này có route/kịch bản mới cũng đọc 2 cột này.
// orderService.js#tinhPhoiVeFileTuDongKhiInMa() vẫn giữ nguyên, không bị thay thế — hàm đó GHI tường
// minh 2 giá trị này vào SQLite đúng lúc đơn chuyển "Đã in mã" (bổ trợ, không trùng lặp): lớp ở ĐÂY chỉ
// xử lý tầng ĐỌC, không ghi gì, nên không giúp được cho ai đọc thẳng SQLite mà không qua 2 hàm dưới đây.
// TRANG_THAI_XUONG (bổ sung 28/09/2026, theo yêu cầu người dùng) — cùng lỗi: từ 18/09 cột này ở SQLite, đơn mới chưa
// ai thao tác mang '' thay vì 'Chưa in mã' -> không lọc được ở trang Đơn hàng, mọi quy tắc viết cho "Chưa in mã"
// (orderService.js#kiemTraTinhHopLy, lọc canVeFile ở routes/orders.js...) bị bỏ qua lặng lẽ với đơn mới.
const MAC_DINH_THAT_THEO_COT = { TRANG_THAI_XUONG: 'Chưa in mã', TRANG_THAI_PHOI: 'Chưa lấy phôi', TRANG_THAI_VE_FILE: 'Chưa vẽ file' };
function apDungMacDinhThat(row) {
  for (const cot in MAC_DINH_THAT_THEO_COT) {
    if (row[cot] === '') row[cot] = MAC_DINH_THAT_THEO_COT[cot];
  }
  return row;
}

// Object rỗng mặc định cho STT_Key chưa từng có dòng nào trong DB (đơn mới) — TRẢ VỀ DẠNG GIỐNG HỆT 1
// dòng SQLite thật (mọi cột = '', trừ TRANG_THAI_PHOI/TRANG_THAI_VE_FILE ở trên) để nơi gọi
// (orderService.js#getAll) gộp vào row Sheets mà không cần phân biệt "có/chưa có trong DB" — đúng hành
// vi hiện tại của Sheets (ô trống = '', không phải undefined) cho MỌI cột trừ 2 cột nghiệp vụ ở trên.
const RONG_MAC_DINH = Object.freeze({ ...Object.fromEntries(CAC_COT.map(c => [c, ''])), ...MAC_DINH_THAT_THEO_COT });

function chuanHoaKey(sttKey) {
  return String(sttKey).trim();
}

// CHỈ SELECT đúng CAC_COT (không SELECT *) — tránh lẫn cột khoá kỹ thuật `stt_key` (chữ thường) vào
// object trả về, nơi gọi (orderService.js) gộp thẳng object này vào row Sheets nên không được lẫn field lạ.
const DS_COT_SELECT = CAC_COT.join(', ');

const cauLayTheoKey = db.prepare(`SELECT ${DS_COT_SELECT} FROM trang_thai_don WHERE stt_key = ?`);
function layTheoKey(sttKey) {
  const row = cauLayTheoKey.get(chuanHoaKey(sttKey));
  return apDungMacDinhThat(row ? { ...RONG_MAC_DINH, ...row } : { ...RONG_MAC_DINH });
}

// STT_Key các đơn đang dùng chung tracking của keyTra (DonNhieuAo) — trackingAutoService.js#capNhatTrangThaiTrackingChoDon (15/10/2026).
db.exec(`CREATE INDEX IF NOT EXISTS idx_tracking_chung_cua ON trang_thai_don (TRACKING_CHUNG_CUA)`); // tra mỗi đơn của lượt quét tracking
db.exec(`CREATE INDEX IF NOT EXISTS idx_tt_xuong ON trang_thai_don(XUONG)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_tt_thoi_gian_doi ON trang_thai_don(THOI_GIAN_DOI_TRANG_THAI)`);
const cauKeyDungChungTracking = db.prepare(`SELECT stt_key FROM trang_thai_don WHERE TRACKING_CHUNG_CUA = ?`);
const dsKeyDungChungTracking = keyTra => cauKeyDungChungTracking.all(chuanHoaKey(keyTra)).map(r => r.stt_key);

// Toàn bộ dòng trong DB, kèm stt_key riêng để làm khoá Map — dùng cho orderService.js#getAll() gộp vào
// TOÀN BỘ Don_Hang_ALL đọc từ Sheets.
// GIỮ TRONG RAM (25/12/2026): đọc cả bảng 86 cột mất ~1,1s với 15.000 đơn (đo máy dev, đơn giả) và là việc ĐỒNG BỘ — chặn mọi request, mà mỗi lần ghi
// đơn lại làm getAll() dựng lại. Nay chỉ đọc cả bảng lần đầu; sau đó đọc lại ĐÚNG các đơn vừa ghi (_keyVuaGhi). MỌI lệnh ghi bảng này PHẢI
// ở trong file này và đánh dấu _keyVuaGhi (theo đơn) hoặc đặt _banDoRam = null (hàng loạt). Kết nối KHÁC ghi vào DB (script chạy riêng)
// -> data_version đổi -> đọc lại cả bảng. Map và các dòng trả về DÙNG CHUNG: nơi gọi chỉ đọc / trải ra bản sao, KHÔNG sửa trực tiếp.
// Test: node scripts/kiem-tra-cache-trang-thai.js
const cauLayTatCa = db.prepare(`SELECT stt_key, ${DS_COT_SELECT} FROM trang_thai_don`);
const cauPhienBanDb = db.prepare('PRAGMA data_version').pluck();
let _banDoRam = null; // Map stt_key -> dòng
let _phienBanRam = null;
const _keyVuaGhi = new Set();
function layTatCa() {
  const phienBan = cauPhienBanDb.get(); // lấy TRƯỚC khi đọc: ai ghi xen giữa thì lượt sau thấy số khác và đọc lại
  if (!_banDoRam || phienBan !== _phienBanRam) {
    const moi = new Map();
    for (const { stt_key, ...conLai } of cauLayTatCa.iterate()) moi.set(stt_key, apDungMacDinhThat(conLai));
    _banDoRam = moi;
    _phienBanRam = phienBan;
  } else {
    for (const key of _keyVuaGhi) {
      const row = cauLayTheoKey.get(key);
      if (row) _banDoRam.set(key, apDungMacDinhThat(row));
      else _banDoRam.delete(key); // lượt ghi đơn mới đã bị rollback
    }
  }
  _keyVuaGhi.clear();
  return _banDoRam;
}

// Cache prepared statement theo TỔ HỢP CỘT (bổ sung 22/09/2026, theo yêu cầu người dùng cải thiện hiệu
// năng) — ghiDe() là hàm ghi TRUNG TÂM cho MỌI cập nhật trạng thái đơn (mỗi lượt quét QR, mỗi đơn trong
// vòng lặp hàng loạt, job cảnh báo...), nhưng câu SQL phụ thuộc DANH SÁCH CỘT trong `updates` nên trước
// đây phải biên dịch lại (db.prepare()) MỖI LẦN gọi. Số TỔ HỢP CỘT thực tế mà app dùng là CỐ ĐỊNH/nhỏ
// (mỗi nơi gọi luôn truyền đúng 1 bộ cột quen thuộc) nên cache theo tổ hợp không phình bộ nhớ.
// QUAN TRỌNG: `cot` PHẢI được SẮP XẾP trước khi dùng làm khoá cache VÀ trước khi build câu SQL/tham số
// — nếu không, 2 lệnh gọi truyền CÙNG 1 bộ cột nhưng KHÁC thứ tự (thứ tự khoá trong object `updates`
// không đảm bảo cố định) sẽ tra trúng CHUNG 1 prepared statement đã biên dịch theo thứ tự của lệnh gọi
// ĐẦU TIÊN, trong khi tham số truyền vào lại theo thứ tự MỚI — ghi nhầm giá trị sang cột khác.
const _cachePreparedGhiDe = new Map(); // "cot1,cot2,..." (đã sort) -> Statement đã prepare sẵn
function layPreparedGhiDe(cotDaSort) {
  const khoa = cotDaSort.join(',');
  let stmt = _cachePreparedGhiDe.get(khoa);
  if (!stmt) {
    stmt = db.prepare(`
      INSERT INTO trang_thai_don (stt_key, ${cotDaSort.join(', ')})
      VALUES (?, ${cotDaSort.map(() => '?').join(', ')})
      ON CONFLICT(stt_key) DO UPDATE SET ${cotDaSort.map(c => `${c} = excluded.${c}`).join(', ')}
    `);
    _cachePreparedGhiDe.set(khoa, stmt);
  }
  return stmt;
}

// Ghi đè MỘT PHẦN (chỉ các cột thực sự có trong `updates`, đúng ngữ nghĩa updateCells cũ) — UPSERT
// theo stt_key, không quan tâm dòng đã tồn tại trong DB hay chưa (đơn mới tự động INSERT).
const COT_TRANG_THAI_THEO_DOI = Object.keys(MAC_DINH_THAT_THEO_COT);
// Lịch sử đổi trạng thái (03/10/2026, AdminAI): 1 dòng / 1 cột trạng thái THẬT SỰ đổi, ghi cùng chỗ với mốc ở ghiDe() -> đủ mọi
// đường đổi (quét, sửa tay, hàng loạt, tự chuyển...) kèm giá trị CŨ — nhật ký "sửa đơn" không có giá trị cũ. Chỉ có từ khi deploy.
db.exec(`CREATE TABLE IF NOT EXISTS lich_su_doi_trang_thai (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ThoiGian TEXT NOT NULL, STT_Key TEXT NOT NULL, Cot TEXT NOT NULL,
  Tu TEXT NOT NULL DEFAULT '', Sang TEXT NOT NULL DEFAULT '', Nguoi TEXT NOT NULL DEFAULT ''
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_lsdtt_thoi_gian ON lich_su_doi_trang_thai(ThoiGian)`);
const cauGhiLichSuDoi = db.prepare(`INSERT INTO lich_su_doi_trang_thai (ThoiGian, STT_Key, Cot, Tu, Sang, Nguoi) VALUES (?, ?, ?, ?, ?, ?)`);
// Dựng MOC_VAO_TRANG_THAI từ nhật ký trên (07/10/2026, người dùng chốt) cho đơn CHƯA có mốc nhưng đã đổi TRANG_THAI_XUONG từ khi
// có nhật ký — phát lại đúng thứ tự, cùng quy tắc với ghiDe(). Chạy mỗi lần nạp module nhưng chỉ đụng đơn MOC rỗng: từ khi có cột này
// mọi lần đổi đều qua ghiDe() ghi mốc luôn, nên sau lần đầu gần như không còn gì để dựng.
db.transaction(() => {
  const ds = db.prepare(`SELECT l.STT_Key, l.Tu, l.Sang, l.ThoiGian FROM lich_su_doi_trang_thai l
    JOIN trang_thai_don t ON t.stt_key = l.STT_Key
    WHERE l.Cot = 'TRANG_THAI_XUONG' AND t.MOC_VAO_TRANG_THAI = '' ORDER BY l.id`).all();
  const theoMa = new Map();
  for (const d of ds) theoMa.set(d.STT_Key, capNhatMocVaoTrangThai(theoMa.get(d.STT_Key) || '', d.Tu, d.Sang, d.ThoiGian));
  const ghi = db.prepare(`UPDATE trang_thai_don SET MOC_VAO_TRANG_THAI = ? WHERE stt_key = ?`);
  for (const [k, v] of theoMa) ghi.run(v, k);
})();
// Khởi tạo mốc 1 LẦN khi triển khai Y6/L2 (11/10/2026), đánh dấu trong meta_he_thong (cùng giao dịch):
//  - L2: đơn đang có tracking mà chưa có mốc -> mốc = lúc triển khai (người dùng chốt: kiện kẹt từ trước được báo sau N ngày).
//  - Y6: đơn đang "Đang vẽ file"/"Đang chạy máy" mà chưa có mốc nhận -> lần chuyển sang trạng thái đó GẦN NHẤT trong nhật ký đổi trạng
//    thái (có từ 03/10/2026); không có -> để trống = "không rõ lúc nhận".
db.transaction(() => {
  const KHOA = 'Y6_L2_DA_KHOI_TAO';
  if (db.prepare(`SELECT 1 FROM meta_he_thong WHERE khoa = ?`).get(KHOA)) return;
  const bayGio = require('./dateUtils').thoiGianVNISOString();
  db.prepare(`UPDATE trang_thai_don SET THOI_GIAN_MUA_TRACKING = ? WHERE TRACKING_ID != '' AND THOI_GIAN_MUA_TRACKING = ''`).run(bayGio);
  db.prepare(`UPDATE trang_thai_don SET THOI_GIAN_DOI_TRANG_THAI_TRACKING = ? WHERE TRACKING_ID != '' AND THOI_GIAN_DOI_TRANG_THAI_TRACKING = ''`).run(bayGio);
  for (const [cotTT, giaTri, cotMoc] of [['TRANG_THAI_VE_FILE', 'Đang vẽ file', 'THOI_GIAN_NHAN_VE_FILE'], ['TRANG_THAI_XUONG', 'Đang chạy máy', 'THOI_GIAN_NHAN_CHAY_MAY']]) {
    db.prepare(`UPDATE trang_thai_don SET ${cotMoc} = COALESCE((SELECT l.ThoiGian FROM lich_su_doi_trang_thai l
        WHERE l.STT_Key = trang_thai_don.stt_key AND l.Cot = ? AND l.Sang = ? ORDER BY l.id DESC LIMIT 1), '')
      WHERE ${cotTT} = ? AND ${cotMoc} = ''`).run(cotTT, giaTri, giaTri);
  }
  db.prepare(`INSERT OR REPLACE INTO meta_he_thong (khoa, gia_tri) VALUES (?, ?)`).run(KHOA, bayGio);
})();
// -> [{ ThoiGian, STT_Key, Cot, Tu, Sang, Nguoi }] từ mốc `tu` (ISO giờ VN), cũ trước.
const idLichSuDoiMoiNhat = () => db.prepare(`SELECT COALESCE(MAX(id), 0) FROM lich_su_doi_trang_thai`).pluck().get();
const layLichSuDoiTrangThaiTu = tu => db.prepare(`SELECT ThoiGian, STT_Key, Cot, Tu, Sang, Nguoi FROM lich_su_doi_trang_thai WHERE ThoiGian >= ? ORDER BY id`).all(tu);
// tuyChon.nguoi: tên người thực hiện (orderService.update truyền user.ten); không truyền thì lấy NguoiCapNhatCuoi trong updates.
function ghiDe(sttKey, updates, tuyChon = {}) {
  const key = chuanHoaKey(sttKey);
  // L2: mốc mua tracking / đổi trạng thái tracking (chỉ khi giá trị THẬT SỰ đổi).
  if (updates.TRACKING_ID !== undefined || updates.TRANG_THAI_TRACKING !== undefined) {
    const cu = layTheoKey(key);
    const bayGio = require('./dateUtils').thoiGianVNISOString();
    const tid = updates.TRACKING_ID === undefined ? undefined : String(updates.TRACKING_ID ?? '');
    if (tid && tid !== cu.TRACKING_ID && updates.THOI_GIAN_MUA_TRACKING === undefined) updates = { ...updates, THOI_GIAN_MUA_TRACKING: bayGio };
    const tt = updates.TRANG_THAI_TRACKING === undefined ? undefined : String(updates.TRANG_THAI_TRACKING ?? '');
    if (tt !== undefined && tt !== cu.TRANG_THAI_TRACKING) updates = { ...updates, THOI_GIAN_DOI_TRANG_THAI_TRACKING: bayGio };
  }
  // Mốc đổi trạng thái: so với giá trị đang lưu (đã áp mặc định thật — '' và 'Chưa in mã' là CÙNG 1 trạng thái).
  let lichSu = [];
  if (COT_TRANG_THAI_THEO_DOI.some(c => updates[c] !== undefined)) {
    const cu = layTheoKey(key);
    const moi = apDungMacDinhThat(Object.fromEntries(COT_TRANG_THAI_THEO_DOI.map(c => [c, updates[c] === undefined ? cu[c] : String(updates[c] ?? '')])));
    const daDoi = COT_TRANG_THAI_THEO_DOI.filter(c => moi[c] !== cu[c]);
    if (daDoi.length) {
      updates = { ...updates, THOI_GIAN_DOI_TRANG_THAI: require('./dateUtils').thoiGianVNISOString(),
        NGUOI_DOI_TRANG_THAI: tuyChon.nguoi || updates.NguoiCapNhatCuoi || '',
        TRANG_THAI_TRUOC_DO: JSON.stringify(Object.fromEntries(daDoi.map(c => [c, cu[c]]))) };
      lichSu = daDoi.map(c => [updates.THOI_GIAN_DOI_TRANG_THAI, key, c, cu[c], moi[c], updates.NGUOI_DOI_TRANG_THAI]);
      if (daDoi.includes('TRANG_THAI_XUONG')) {
        updates.MOC_VAO_TRANG_THAI = capNhatMocVaoTrangThai(cu.MOC_VAO_TRANG_THAI, cu.TRANG_THAI_XUONG, moi.TRANG_THAI_XUONG, updates.THOI_GIAN_DOI_TRANG_THAI);
      }
    }
  }
  // .sort() — xem lý do bắt buộc ở comment layPreparedGhiDe() trên.
  const cot = Object.keys(updates).filter(c => CAC_COT.includes(c)).sort();
  if (cot.length === 0) return; // updates chỉ đụng cột KHÔNG thuộc bảng này (vd cột RAW) — không có gì để ghi ở đây

  const giaTri = cot.map(c => (updates[c] === undefined || updates[c] === null) ? '' : String(updates[c]));
  layPreparedGhiDe(cot).run(key, ...giaTri);
  _keyVuaGhi.add(key); // layTatCa() đọc lại đơn này
  for (const d of lichSu) cauGhiLichSuDoi.run(...d);
  if (key.startsWith('EXT') && lichSu.some(h => h[2] === 'TRANG_THAI_XUONG')) {
    const moiTrangThai = lichSu.find(h => h[2] === 'TRANG_THAI_XUONG')[4];
    setImmediate(() => { try { require('./externalWebhookService').guiWebhookNeuCanDo(key, moiTrangThai); } catch {} });
  }
}

// Ghi lúc đơn vào trạng thái mới; đơn đi LÙI (vd làm lại sau lỗi) thì xoá mốc của các trạng thái phía SAU trạng thái mới —
// đó là mốc của lượt trước, để lại sẽ làm đồng hồ cảnh báo tính từ lượt cũ. Trạng thái ngoài pipeline (LỖI...) không xoá gì.
// Chưa có mốc nào = lần đổi ĐẦU TIÊN được biết -> trạng thái cũ đã vào từ trước, không rõ lúc nào: ghi '' (alertService tính từ ngày
// lên đơn, người dùng chốt 07/10/2026).
function capNhatMocVaoTrangThai(jsonCu, trangThaiCu, trangThaiMoi, luc) {
  const { chiSoTinhTrang } = require('../data/pipelineTinhTrang');
  let moc = null;
  try { moc = jsonCu ? JSON.parse(jsonCu) : null; } catch (e) { /* dữ liệu hỏng -> làm lại từ đầu */ }
  if (!moc || typeof moc !== 'object') moc = trangThaiCu ? { [trangThaiCu]: '' } : {};
  const idxMoi = chiSoTinhTrang(trangThaiMoi);
  if (idxMoi !== null) {
    for (const tt of Object.keys(moc)) {
      const i = chiSoTinhTrang(tt);
      if (i !== null && i > idxMoi) delete moc[tt];
    }
  }
  moc[trangThaiMoi] = luc;
  return JSON.stringify(moc);
}

// [[sttKey, updates], ...] trong 1 giao dịch — dùng khi hệ thống tự ghi hàng loạt (orderService.js#tuGanXuongTheoTeam).
const ghiDeNhieu = db.transaction(ds => ds.forEach(([sttKey, updates]) => ghiDe(sttKey, updates)));

// Đếm/đổi tên hàng loạt theo XUONG (bổ sung 24/09/2026, theo yêu cầu người dùng — CRUD Xưởng qua
// Settings, xem services/caiDatDbService.js#layDanhSachXuong/routes/orders.js). demTheoXuong() dùng để
// CHẶN xoá 1 Xưởng còn đơn đang gán (an toàn hơn xoá liều); doiTenXuongHangLoat() cascade đổi tên để
// đơn không bị "mất kết nối" với Xưởng sau khi đổi tên (đã xác nhận với người dùng).
const cauDemTheoXuong = db.prepare(`SELECT COUNT(*) AS c FROM trang_thai_don WHERE XUONG = ?`);
function demTheoXuong(xuong) {
  return cauDemTheoXuong.get(xuong).c;
}
// Mọi stt_key thuộc các Xưởng cho trước (03/10/2026, thư viện "Tìm ảnh"): phạm vi của admin lấy 1 lần cho cả yêu cầu thay vì
// layTheoKey từng mã (~16µs/mã — tìm kiếm của admin Xưởng nhỏ phải xét cả thư viện). Cùng điều kiện với orderService#phamViDon:
// XUONG đã lưu khớp đúng tên 1 Xưởng được phân công (đơn chưa có dòng trong DB / XUONG rỗng -> không thuộc Xưởng nào).
function dsKeyTheoXuong(cacXuong) {
  if (!cacXuong.length) return [];
  return db.prepare(`SELECT stt_key FROM trang_thai_don WHERE XUONG IN (${cacXuong.map(() => '?').join(',')})`).pluck().all(...cacXuong);
}
function doiTenXuongHangLoat(tenCu, tenMoi) {
  db.prepare(`UPDATE trang_thai_don SET XUONG = ? WHERE XUONG = ?`).run(tenMoi, tenCu);
  _banDoRam = null; // đổi nhiều đơn 1 lúc -> layTatCa() đọc lại cả bảng
}

// Đơn có trạng thái đổi từ mốc `tu` (chuỗi ISO giờ VN như thoiGianVNISOString) — menu QC "Đơn hàng vừa cập nhật trạng thái".
const cauLayDonDoiTrangThaiTu = db.prepare(`SELECT stt_key, ${DS_COT_SELECT} FROM trang_thai_don WHERE THOI_GIAN_DOI_TRANG_THAI >= ? ORDER BY THOI_GIAN_DOI_TRANG_THAI DESC`);
function layDonDoiTrangThaiTu(tu) {
  return cauLayDonDoiTrangThaiTu.all(tu).map(({ stt_key, ...r }) => ({ STT_Key: stt_key, ...apDungMacDinhThat(r) }));
}

module.exports = { CAC_COT, RONG_MAC_DINH, layTheoKey, layTatCa, dsKeyDungChungTracking, ghiDe, ghiDeNhieu, daKhoiTaoCanhBaoTinhTrang, ghiCanhBaoTinhTrang, demTheoXuong, dsKeyTheoXuong, doiTenXuongHangLoat, layDonDoiTrangThaiTu, layLichSuDoiTrangThaiTu, idLichSuDoiMoiNhat };
