// Trợ lý AI (Claude) — dùng chung cho menu "Trợ lý" (routes/chatbot.js) và Telegram (services/telegramAiService.js).
// 23/10/2026, theo yêu cầu người dùng: đổi từ LLM tương thích OpenAI (.env LLM_API_URL) sang Claude (SDK @anthropic-ai/sdk); CHỈ superadmin;
// nhớ hội thoại; thêm dữ liệu vận hành (Trung tâm hành động, mua tracking, mạng, QC); CHỈ ĐỌC — không công cụ nào ghi / mua / đổi trạng thái.
// Cấu hình (Settings, CHỈ superadmin) lưu ở cai_dat_van_hanh: AI_API_KEY (không bao giờ trả về giao diện), AI_MODEL.
// Hội thoại giữ trong bộ nhớ máy chủ theo khoá ("web:<tên>" / "tg:<id>"), CHỈ NỐI THÊM (không sửa / cắt lịch sử — model Claude mới từ
// chối lịch sử bị sửa); quá 20 lượt hỏi hoặc 2 giờ không hỏi -> tự bắt đầu hội thoại mới. Restart máy chủ = mất hội thoại (chấp nhận).
const AnthropicMod = require('@anthropic-ai/sdk');
const Anthropic = AnthropicMod.default || AnthropicMod;
const providerOpenAI = require('./openaiProvider');
const caiDat = require('./caiDatDbService');
const orderService = require('./orderService');
const khachHangService = require('./khachHangService');
const taiKhoanService = require('./taiKhoanService');
const { ghiLog, layLichSuTheoDon, layHoatDongGanDay } = require('./logService');
const { parseNgay, thoiGianVNISOString } = require('./dateUtils');

const MODEL = {
  'claude-opus-5-5': 'Claude Opus 5.5 — mạnh nhất ($4 / $20 mỗi triệu token vào / ra)',
  'claude-opus-4-8': 'Claude Opus 4.8 — mạnh, đời trước 5.5 ($5 / $25)',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5 — cân bằng ($2 / $10)',
  'claude-haiku-5-5': 'Claude Haiku 5.5 — rẻ, nhanh ($0.10 / $0.50)',
};
const MODEL_MAC_DINH = 'claude-opus-5-5';
const CO_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']); // từ chối an toàn -> máy chủ Anthropic tự chạy lại bằng model khác
const TOI_DA_VONG = 8; // số lượt "gọi công cụ rồi hỏi tiếp" tối đa / câu hỏi
const TOI_DA_LUOT = 20; // số câu hỏi / hội thoại
const HET_HAN_MS = 2 * 60 * 60 * 1000;

// ---------- Cấu hình ----------
// Nhà cung cấp: 'claude' (Anthropic, mặc định) hoặc 'openai' (ChatGPT). Mỗi bên có key + model riêng; model đang chọn quyết định đường gọi.
// layCauHinh trả về cấu hình CỦA NHÀ CUNG CẤP ĐANG CHỌN (apiKey, model, modelDeXuat) để hoi / tóm tắt / đề xuất dùng chung một đường.
function layProvider(c) { return (c || caiDat.layCaiDatVanHanh()).AI_PROVIDER === 'openai' ? 'openai' : 'claude'; }
function layCauHinh() {
  const c = caiDat.layCaiDatVanHanh();
  if (layProvider(c) === 'openai') {
    return { provider: 'openai', apiKey: c.AI_OPENAI_KEY || '', model: c.AI_OPENAI_MODEL || '', modelDeXuat: c.AI_OPENAI_MODEL_DE_XUAT || '' };
  }
  return { provider: 'claude', apiKey: c.AI_API_KEY || '', model: MODEL[c.AI_MODEL] ? c.AI_MODEL : MODEL_MAC_DINH,
    modelDeXuat: MODEL[c.AI_MODEL_DE_XUAT] ? c.AI_MODEL_DE_XUAT : '' }; // '' = theo model Trợ lý (đề xuất tuần)
}
function thongTinCauHinh() {
  const c = caiDat.layCaiDatVanHanh();
  const anthKey = c.AI_API_KEY || '', oaKey = c.AI_OPENAI_KEY || '';
  return {
    provider: layProvider(c),
    coApiKey: !!anthKey, apiKeyCuoi: anthKey ? anthKey.slice(-4) : '',
    coOpenaiKey: !!oaKey, openaiKeyCuoi: oaKey ? oaKey.slice(-4) : '',
    model: MODEL[c.AI_MODEL] ? c.AI_MODEL : MODEL_MAC_DINH,
    openaiModel: c.AI_OPENAI_MODEL || '',
    modelDeXuat: MODEL[c.AI_MODEL_DE_XUAT] ? c.AI_MODEL_DE_XUAT : '',
    openaiModelDeXuat: c.AI_OPENAI_MODEL_DE_XUAT || '',
    dsModel: Object.entries(MODEL).map(([id, ten]) => ({ id, ten })),
  };
}
// Mỗi key (apiKey Anthropic, openaiKey OpenAI): undefined / '' = giữ key cũ; null = xoá.
function luuCauHinh({ provider, apiKey, model, modelDeXuat, openaiKey, openaiModel, openaiModelDeXuat }) {
  const ghi = {};
  if (provider !== undefined) {
    if (provider !== 'claude' && provider !== 'openai') throw new Error('Nhà cung cấp AI không hợp lệ');
    ghi.AI_PROVIDER = provider;
  }
  if (model !== undefined) {
    if (!MODEL[model]) throw new Error('Model Claude không hợp lệ');
    ghi.AI_MODEL = model;
  }
  if (modelDeXuat !== undefined) {
    if (modelDeXuat && !MODEL[modelDeXuat]) throw new Error('Model đề xuất tuần (Claude) không hợp lệ');
    ghi.AI_MODEL_DE_XUAT = modelDeXuat || ''; // '' = theo model Trợ lý
  }
  if (openaiModel !== undefined) ghi.AI_OPENAI_MODEL = String(openaiModel || '').trim();
  if (openaiModelDeXuat !== undefined) ghi.AI_OPENAI_MODEL_DE_XUAT = String(openaiModelDeXuat || '').trim();
  if (apiKey === null) ghi.AI_API_KEY = '';
  else if (apiKey) ghi.AI_API_KEY = providerClaude.hopLeKey(apiKey);
  if (openaiKey === null) ghi.AI_OPENAI_KEY = '';
  else if (openaiKey) ghi.AI_OPENAI_KEY = providerOpenAI.hopLeKey(openaiKey);
  caiDat.datCaiDatVanHanh(ghi);
  _client = null;
}
let _client = null, _keyClient = '';
function client(apiKey) {
  if (!_client || _keyClient !== apiKey) { _client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120 * 1000 }); _keyClient = apiKey; }
  return _client;
}

// ---------- Nhà cung cấp AI (cùng giao diện) ----------
// goiLuot -> { raw, text, toolUses:[{id,name,input}], stop:'end'|'tool_use'|'pause'|'max_tokens'|'refusal', tokVao, tokRa }
// noiAssistant / noiKetQuaCongCu: nối lượt vào lịch sử theo đúng định dạng từng nhà cung cấp (một hội thoại chỉ dùng 1 nhà cung cấp).
const providerClaude = {
  ten: 'Claude',
  hopLeKey(key) {
    const k = String(key || '').trim();
    if (!/^sk-ant-[\w-]{20,}$/.test(k)) throw new Error('API key Anthropic phải bắt đầu bằng "sk-ant-"');
    return k;
  },
  chuyenTools: congCu => congCu, // đã đúng định dạng Anthropic (input_schema)
  async goiLuot({ apiKey, model, system, tools, messages, maxTokens, effort }) {
    const res = await client(apiKey).beta.messages.create({
      model, max_tokens: maxTokens, system, ...(tools && tools.length ? { tools } : {}),
      messages, output_config: { effort: effort || 'medium' },
      cache_control: { type: 'ephemeral' },
      ...(CO_FALLBACK.has(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    });
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    const toolUses = res.content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input || {} }));
    let stop = 'end';
    if (res.stop_reason === 'refusal') stop = 'refusal';
    else if (res.stop_reason === 'pause_turn') stop = 'pause';
    else if (res.stop_reason === 'tool_use' && toolUses.length) stop = 'tool_use';
    else if (res.stop_reason === 'max_tokens') stop = 'max_tokens';
    const u = res.usage || {};
    return { raw: res, text, toolUses, stop,
      tokVao: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
      tokRa: u.output_tokens || 0 };
  },
  noiAssistant(messages, raw) { messages.push({ role: 'assistant', content: raw.content }); }, // nối NGUYÊN content (kể cả khối thinking)
  noiKetQuaCongCu(messages, ketQua) {
    messages.push({ role: 'user', content: ketQua.map(k => ({ type: 'tool_result', tool_use_id: k.id, content: k.content, ...(k.isError ? { is_error: true } : {}) })) });
  },
  loiHienThi: err => loiHienThi(err),
};
function nhaCungCap(provider) { return provider === 'openai' ? providerOpenAI : providerClaude; }

// ---------- Mô tả nghiệp vụ (system prompt CỐ ĐỊNH — để cache; dữ liệu thay đổi đi kèm câu hỏi) ----------
const SYSTEM = [
  'Bạn là trợ lý dữ liệu của xưởng thêu (đơn thêu áo bán cho khách Mỹ / Anh), trả lời người quản lý bằng tiếng Việt, ngắn gọn, chính xác.',
  'Bạn CHỈ ĐỌC dữ liệu qua công cụ; không có công cụ nào mua tracking, đổi trạng thái hay sửa dữ liệu. Nếu được nhờ làm việc đó, nói rõ là phải làm trên app.',
  'Khi cần số liệu cụ thể, PHẢI gọi công cụ để lấy dữ liệu thật — không đoán, không bịa. Tra xong vẫn không thấy thì nói rõ là không tìm thấy.',
  'Câu trả lời có thể đọc trên điện thoại (Telegram): dùng câu ngắn, gạch đầu dòng khi liệt kê, không dùng bảng Markdown.',
  '',
  'Tiến trình đơn: 3 cột riêng — TRANG_THAI_XUONG (chung), TRANG_THAI_PHOI (lấy phôi), TRANG_THAI_VE_FILE (vẽ file); lấy phôi và vẽ file làm song song.',
  'TRANG_THAI_XUONG theo thứ tự: Chưa in mã → Đã in mã → ĐÃ SẴN SÀNG CHẠY MÁY (tự chuyển khi đã lấy phôi VÀ đã vẽ file) → Đang chạy máy → Đã sản xuất → ĐÃ DÁN TEM → DELIVERED_Đã giao đến khách.',
  'Nhánh rẽ: LỖI SẢN XUẤT CẦN LÀM LẠI, CANCELLED_Đã hủy, REFUNDED_Hoàn đơn. TRANG_THAI_PHOI: Chưa lấy phôi / Đã lấy phôi. TRANG_THAI_VE_FILE: Chưa vẽ file / Đang vẽ file / Đã vẽ file.',
  'Tracking: mua qua hãng GKE (mặc định), KL hoặc HPW; hệ thống tự mua GKE sau khi đơn "Đã sản xuất" đủ giờ, thử tối đa 10 lần rồi chuyển "mua thủ công".',
  'Mỗi đơn thuộc 1 Xưởng (HN, BN...). Đơn nhiều áo cùng khách (DonNhieuAo) có mã .1, .2... dùng chung 1 tracking của đơn .1.',
].join('\n');

// ---------- Công cụ (chỉ đọc) ----------
const CONG_CU = [
  { name: 'tra_cuu_don_hang', description: 'Chi tiết 1 đơn theo đúng mã đơn (STT_Key): khách, sản phẩm, trạng thái, Xưởng, tracking, hãng vận chuyển, trạng thái vận chuyển.',
    input_schema: { type: 'object', properties: { maDon: { type: 'string', description: 'Mã đơn (STT_Key), vd 10LH2216' } }, required: ['maDon'] } },
  { name: 'tim_don_hang', description: 'Tìm đơn theo điều kiện; trả tối đa 30 đơn gần nhất kèm tổng số khớp (nói rõ nếu còn nhiều hơn).',
    input_schema: { type: 'object', properties: {
      maKhachHang: { type: 'string', description: 'Mã hoặc tên khách, khớp gần đúng' },
      trangThai: { type: 'string', description: 'Đúng 1 giá trị TRANG_THAI_XUONG' },
      xuong: { type: 'string', description: 'Tên Xưởng, vd HN' },
      maDonChua: { type: 'string', description: 'Một phần mã đơn, vd "10SON"' },
      tuNgay: { type: 'string', description: 'Ngày lên đơn từ (YYYY-MM-DD)' },
      denNgay: { type: 'string', description: 'Ngày lên đơn đến (YYYY-MM-DD)' } } } },
  { name: 'thong_ke_don_hang', description: 'Đếm số đơn theo nhóm (trạng thái / khách hàng / loại sản phẩm / Xưởng), lọc được theo khoảng ngày lên đơn.',
    input_schema: { type: 'object', properties: {
      nhomTheo: { type: 'string', enum: ['trangThai', 'khachHang', 'loai', 'xuong'] },
      tuNgay: { type: 'string', description: 'YYYY-MM-DD' }, denNgay: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['nhomTheo'] } },
  { name: 'tra_cuu_khach_hang', description: 'Tìm khách hàng theo mã hoặc tên, khớp gần đúng.',
    input_schema: { type: 'object', properties: { tuKhoa: { type: 'string' } }, required: ['tuKhoa'] } },
  { name: 'tra_cuu_lich_su_don', description: 'Lịch sử thao tác / đổi trạng thái của 1 đơn (ai làm, lúc nào).',
    input_schema: { type: 'object', properties: { maDon: { type: 'string' } }, required: ['maDon'] } },
  { name: 'tra_cuu_nhan_vien', description: 'Danh sách nhân viên, vai trò, Xưởng.',
    input_schema: { type: 'object', properties: { vaiTro: { type: 'string', description: 'Lọc đúng 1 vai trò; bỏ trống = tất cả' } } } },
  { name: 'tra_cuu_hoat_dong_gan_day', description: 'Hoạt động gần đây trong toàn hệ thống, lọc được theo người dùng / loại hành động.',
    input_schema: { type: 'object', properties: { nguoiDung: { type: 'string' }, hanhDong: { type: 'string' }, gioiHan: { type: 'number', description: 'Tối đa 50' } } } },
  { name: 'trung_tam_hanh_dong', description: 'Các việc đang cần xử lý (như menu "Cần xử lý"): đơn ưu tiên chưa xử lý, lỗi sản xuất, đơn nhận quá lâu, vận chuyển bất thường, lỗi tracking, lỗi ghi Sheet Seller, đơn huỷ gần đây...',
    input_schema: { type: 'object', properties: {} } },
  { name: 'tinh_trang_mua_tracking', description: 'Tình trạng tự động mua tracking: số đơn theo trạng thái (đã mua, đến hạn, chuyển mua thủ công, GKE hết tiền, thiếu tài khoản...) và danh sách đơn.',
    input_schema: { type: 'object', properties: { trangThai: { type: 'string', description: 'Lọc 1 trạng thái, vd CHUYEN_THU_CONG, KHONG_TU_MUA_DUOC, DEN_HAN_CHO_XU_LY' } } } },
  { name: 'tinh_hinh_mang_24h', description: 'Tốc độ mạng 24 giờ qua: độ trễ từ điện thoại ở xưởng, máy chủ tới Cloudflare, tốc độ gửi ảnh.',
    input_schema: { type: 'object', properties: {} } },
  { name: 'ket_qua_qc', description: 'Kết quả AI QC (kiểm tra ảnh) gần nhất: của 1 đơn, hoặc lọc theo kết quả (PASS / FAIL / CAN_CHECK_LAI).',
    input_schema: { type: 'object', properties: { maDon: { type: 'string' }, ketQua: { type: 'string', enum: ['PASS', 'FAIL', 'CAN_CHECK_LAI', 'LOI'] }, gioiHan: { type: 'number', description: 'Tối đa 30' } } } },
];

function lamGonDon(r) {
  return {
    ma: r.STT_Key, maDonSan: r.MA_DON_HANG_ORDERID, kh: r.TenKhachHang || r.MA_KHACH_HANG,
    sanPham: r.TieuDeSanPham || orderService.tieuDeSanPham(r), viTriTheu: (r.ViTriTheu || orderService.danhSachViTriTheu(r) || []).join(', '),
    sl: r.SO_LUONG, ngayLenDon: r.NGAY_LEN_DON, xuong: r.XUONG, trangThai: r.TRANG_THAI_XUONG, phoi: r.TRANG_THAI_PHOI, veFile: r.TRANG_THAI_VE_FILE,
    tracking: r.TRACKING_ID, hangVanChuyen: r.HANG_VAN_CHUYEN, donViVanChuyen: r.DON_VI_VAN_CHUYEN || (r.TRACKING_ID ? 'GKE/Seller' : ''),
    trangThaiVanChuyen: r.TRANG_THAI_TRACKING, capNhatVanChuyen: r.THOI_GIAN_CAP_NHAT_TRACKING, nuoc: r.DIA_CHI_NUOC,
    ghiChu: r.GHI_CHU, ghiChuXuong: r.GHI_CHU_XUONG,
  };
}
function locTheoNgay(list, tuNgay, denNgay) {
  if (!tuNgay && !denNgay) return list;
  return list.filter(r => {
    const n = parseNgay(r.NGAY_LEN_DON);
    return n && !(tuNgay && n < parseNgay(tuNgay)) && !(denNgay && n > parseNgay(denNgay));
  });
}
const boHtml = s => String(s).replace(/<[^>]+>/g, '');
const catDs = (ds, n) => ({ tong: ds.length, ds: ds.slice(0, n) });

// ctx = { user, donTheoQuyen }
async function thucThi(ten, ts, ctx) {
  switch (ten) {
    case 'tra_cuu_don_hang': {
      const { row } = await orderService.getByKey(ts.maDon || '');
      if (!row || !orderService.coQuyenTheoXuong(ctx.user, row)) return { loi: `Không tìm thấy đơn "${ts.maDon}"` };
      const [r] = await orderService.ganTenKhachHang([row]);
      return lamGonDon(r);
    }
    case 'tim_don_hang': {
      let ds = ctx.donTheoQuyen;
      if (ts.maKhachHang) { const tk = String(ts.maKhachHang).toLowerCase(); ds = ds.filter(r => (r.MA_KHACH_HANG || '').toLowerCase().includes(tk) || (r.TenKhachHang || '').toLowerCase().includes(tk)); }
      if (ts.trangThai) ds = ds.filter(r => r.TRANG_THAI_XUONG === ts.trangThai);
      if (ts.xuong) ds = ds.filter(r => r.XUONG === ts.xuong);
      if (ts.maDonChua) { const m = String(ts.maDonChua).toUpperCase(); ds = ds.filter(r => String(r.STT_Key).toUpperCase().includes(m)); }
      ds = locTheoNgay(ds, ts.tuNgay, ts.denNgay);
      return { tongSoKhop: ds.length, ketQua: ds.slice(0, 30).map(lamGonDon) };
    }
    case 'thong_ke_don_hang': {
      const cot = { khachHang: 'TenKhachHang', loai: 'LOAI', xuong: 'XUONG' }[ts.nhomTheo] || 'TRANG_THAI_XUONG';
      const dem = {};
      locTheoNgay(ctx.donTheoQuyen, ts.tuNgay, ts.denNgay).forEach(r => { const v = r[cot] || '(Trống)'; dem[v] = (dem[v] || 0) + 1; });
      return dem;
    }
    case 'tra_cuu_khach_hang': {
      const tk = String(ts.tuKhoa || '').toLowerCase();
      return (await khachHangService.layDanhSachKhachHang()).filter(k => k.ma.toLowerCase().includes(tk) || k.ten.toLowerCase().includes(tk)).slice(0, 15);
    }
    case 'tra_cuu_lich_su_don': {
      const { row } = await orderService.getByKey(ts.maDon || '');
      if (!row || !orderService.coQuyenTheoXuong(ctx.user, row)) return { loi: `Không tìm thấy đơn "${ts.maDon}"` };
      return await layLichSuTheoDon(ts.maDon || '', ctx.user);
    }
    case 'tra_cuu_nhan_vien': {
      let ds = taiKhoanService.layTatCa().map(r => ({ ten: r.Ten, vaiTro: r.VaiTro, xuong: r.Xuong, kichHoat: r.KichHoat }));
      if (ts.vaiTro) ds = ds.filter(n => n.vaiTro === ts.vaiTro);
      return ds;
    }
    case 'tra_cuu_hoat_dong_gan_day':
      return await layHoatDongGanDay({ ...ts, gioiHan: Math.min(Number(ts.gioiHan) || 30, 50), locDon: orderService.phamViDon(ctx.user) });
    case 'trung_tam_hanh_dong': {
      const tt = await require('./actionCenterService').layTrungTamHanhDong(ctx.user);
      return Object.fromEntries(Object.entries(tt).map(([k, v]) => [k, Array.isArray(v) ? catDs(v, 15) : v]));
    }
    case 'tinh_trang_mua_tracking': {
      let ds = await require('./trackingAutoService').layDanhSachDonAutoTracking(ctx.user);
      const dem = {};
      ds.forEach(d => { dem[d.trangThai] = (dem[d.trangThai] || 0) + 1; });
      if (ts.trangThai) ds = ds.filter(d => d.trangThai === ts.trangThai);
      return { soDonTheoTrangThai: dem, ...catDs(ds.map(d => ({ ma: d.sttKey, trangThai: d.trangThai, tracking: d.trackingId, soLanThu: d.soLanThu, loiGanNhat: d.loiGanNhat })), 30) };
    }
    case 'tinh_hinh_mang_24h': {
      const bc = require('./baoCaoVanHanhService'), ms = Date.now();
      return { dienThoai: bc.thongKeMang(ms).dong.map(boHtml), mayChu: bc.thongKeMangMayChu(ms).dong.map(boHtml), duongTruyen: bc.thongKeDuongTruyen(ms).dong.map(boHtml) };
    }
    case 'ket_qua_qc': {
      const ds = require('./nhatKyDbService').layQcLog({ sttKey: ts.maDon || undefined, ketQua: ts.ketQua || undefined, gioiHan: Math.min(Number(ts.gioiHan) || 15, 30) });
      return ds.map(d => ({ luc: d.ThoiGian, ma: d.STT_Key, loai: d.LoaiQc, ketQua: d.KetQua, diem: d.Diem, lyDo: d.LyDo, danhGiaThucTe: d.DanhGiaThucTe }));
    }
    default:
      return { loi: 'Không có công cụ: ' + ten };
  }
}

// ---------- Hội thoại ----------
const _hoiThoai = new Map(); // khoa -> { messages, soLuot, lanCuoi }
const _dangTraLoi = new Set();
function batDauLai(khoa) { _hoiThoai.delete(khoa); }

const loiHienThi = err => {
  if (err instanceof Anthropic.AuthenticationError) return 'API key Anthropic không đúng hoặc đã bị thu hồi — kiểm tra ở Settings > Trợ lý AI.';
  if (err instanceof Anthropic.PermissionDeniedError) return 'API key không có quyền dùng model này.';
  if (err instanceof Anthropic.RateLimitError) return 'Đang vượt giới hạn gọi API của Anthropic — thử lại sau ít phút.';
  if (err instanceof Anthropic.BadRequestError) return 'Anthropic từ chối yêu cầu: ' + err.message;
  if (err instanceof Anthropic.APIConnectionError) return 'Không kết nối được tới Anthropic (mạng quốc tế) — thử lại sau.';
  if (err instanceof Anthropic.APIError) return `Lỗi Anthropic (${err.status}): ${err.message}`;
  return 'Lỗi: ' + err.message;
};

// -> { traLoi, moiBatDau }. user = người hỏi (superadmin). nguon: 'web' | 'telegram' (ghi log).
async function hoi({ user, cauHoi, khoa, nguon }) {
  const cau = String(cauHoi || '').trim();
  if (!cau) throw new Error('Thiếu câu hỏi');
  const cfg = layCauHinh();
  const ncc = nhaCungCap(cfg.provider);
  const { apiKey, model } = cfg;
  if (!apiKey) return { traLoi: `Chưa có API key ${ncc.ten} — nhập ở Settings > Trợ lý AI.`, moiBatDau: false };
  if (cfg.provider === 'openai' && !model) return { traLoi: 'Chưa nhập mã model ChatGPT — nhập ở Settings > Trợ lý AI.', moiBatDau: false };
  if (_dangTraLoi.has(khoa)) return { traLoi: 'Đang trả lời câu trước, đợi xong rồi hỏi tiếp nhé.', moiBatDau: false };
  _dangTraLoi.add(khoa);
  try {
    let ht = _hoiThoai.get(khoa);
    // Đổi nhà cung cấp -> lịch sử cũ khác định dạng, bắt đầu hội thoại mới cho sạch.
    const moiBatDau = !!ht && (ht.soLuot >= TOI_DA_LUOT || Date.now() - ht.lanCuoi > HET_HAN_MS || ht.ncc !== ncc.ten);
    if (!ht || moiBatDau) { ht = { messages: [], soLuot: 0, lanCuoi: 0, ncc: ncc.ten }; _hoiThoai.set(khoa, ht); }
    ht.soLuot++;
    ht.lanCuoi = Date.now();

    const { rows } = await orderService.getAll();
    const donTheoQuyen = await orderService.ganTenKhachHang(orderService.filterForRole(rows, user));
    const ctx = { user, donTheoQuyen };
    // Dữ liệu thay đổi theo lúc hỏi đi KÈM câu hỏi (không nằm trong system) — system + công cụ giữ nguyên để cache.
    const thongKe = {};
    donTheoQuyen.forEach(r => { const v = r.TRANG_THAI_XUONG || '(Trống)'; thongKe[v] = (thongKe[v] || 0) + 1; });
    ht.messages.push({ role: 'user', content: `[Lúc hỏi: ${thoiGianVNISOString().slice(0, 16).replace('T', ' ')} giờ VN. Số đơn theo trạng thái hiện tại: ${JSON.stringify(thongKe)}]\n\n${cau}` });

    const tools = ncc.chuyenTools(CONG_CU);
    let traLoi = '', tokVao = 0, tokRa = 0;
    for (let vong = 0; vong < TOI_DA_VONG; vong++) {
      const r = await ncc.goiLuot({ apiKey, model, system: SYSTEM, tools, messages: ht.messages, maxTokens: 16000, effort: 'medium' });
      tokVao += r.tokVao; tokRa += r.tokRa;
      if (r.stop === 'refusal') {
        batDauLai(khoa); // không nối lượt bị từ chối vào lịch sử — hội thoại sau bắt đầu lại sạch
        traLoi = 'AI từ chối trả lời câu này. Hội thoại đã được bắt đầu lại.';
        break;
      }
      ncc.noiAssistant(ht.messages, r.raw);
      if (r.stop === 'pause') continue;
      if (r.stop !== 'tool_use' || !r.toolUses.length) {
        traLoi = r.text + (r.stop === 'max_tokens' ? '\n\n(Câu trả lời quá dài, đã bị cắt.)' : '');
        break;
      }
      const ketQua = await Promise.all(r.toolUses.map(async g => {
        try { return { id: g.id, content: JSON.stringify(await thucThi(g.name, g.input || {}, ctx)) }; }
        catch (err) { return { id: g.id, content: 'Lỗi tra cứu: ' + err.message, isError: true }; }
      }));
      ncc.noiKetQuaCongCu(ht.messages, ketQua); // mọi kết quả trong 1 lượt
    }
    if (!traLoi) {
      batDauLai(khoa); // lượt cuối còn đang chờ kết quả công cụ — lịch sử dở dang, bắt đầu lại cho sạch
      traLoi = 'Câu hỏi cần tra quá nhiều bước, chưa trả lời được — thử hỏi cụ thể hơn. Hội thoại đã được bắt đầu lại.';
    }
    await ghiLog({ nguoiDung: user.ten, vaiTro: user.vaiTro, hanhDong: 'CHATBOT_HOI',
      chiTiet: { nguon, model, cauHoi: cau.slice(0, 500), traLoi: traLoi.slice(0, 300), tokenVao: tokVao, tokenRa: tokRa } });
    return { traLoi, moiBatDau };
  } catch (err) {
    batDauLai(khoa); // lịch sử có thể đang dở (đã nối câu hỏi / kết quả công cụ) — bắt đầu lại để lần sau không lỗi dây chuyền
    console.error(`[TroLyAi] Lỗi (${nguon}, ${user && user.ten}):`, err.message);
    return { traLoi: ncc.loiHienThi(err) + ' Hội thoại đã được bắt đầu lại.', moiBatDau: true, loi: true };
  } finally {
    _dangTraLoi.delete(khoa);
  }
}

// ---------- Tóm tắt buổi sáng (24/10/2026, theo yêu cầu người dùng) ----------
// Hệ thống gom số liệu theo quy tắc cố định; Claude (model đang chọn) viết thành bản tóm tắt + việc ưu tiên. Gửi qua bot Trợ lý
// (baoCaoLogService#guiTomTatSang). AI lỗi / chưa có key -> vẫn trả bản số liệu ngắn để tin sáng không mất.
const HUONG_DAN_SANG = [
  'Viết bản TÓM TẮT BUỔI SÁNG gửi người quản lý xưởng qua Telegram (chữ thường: không Markdown, không **, không bảng).',
  'Thứ tự: (1) 3–5 việc nên làm trước nhất hôm nay, nêu mã đơn cụ thể khi có; (2) tình hình chung: đơn đang làm, cảnh báo Đỏ/Cam, 24 giờ qua',
  'chuyển được bao nhiêu đơn qua từng bước; (3) tracking và tài khoản GKE: hết tiền / sắp hết (số dư là ƯỚC TÍNH), đơn chuyển mua thủ công.',
  'Tối đa khoảng 25 dòng. Chỉ dùng số liệu dưới đây, không suy đoán thêm; mục nào không có gì đáng chú ý thì nói ngắn 1 dòng.',
].join('\n');
async function duLieuBuoiSang(user, ms = Date.now()) {
  const alertService = require('./alertService');
  const { TRANG_THAI_KET_THUC } = require('../data/pipelineTinhTrang');
  const { rows } = await orderService.getAll();
  const donTheoQuyen = await orderService.ganTenKhachHang(orderService.filterForRole(rows, user));
  const ctx = { user, donTheoQuyen };
  const dangLam = donTheoQuyen.filter(r => !TRANG_THAI_KET_THUC.includes(r.TRANG_THAI_XUONG));
  const cauHinhCb = alertService.layCauHinhCanhBao();
  const canhBao = { DO: [], CAM: [], VANG: [] }, theoTrangThai = {}, chuyen24h = {};
  for (const r of dangLam) {
    const muc = alertService.tinhMucCanhBao(r, cauHinhCb);
    if (canhBao[muc]) canhBao[muc].push(r);
    theoTrangThai[r.TRANG_THAI_XUONG || 'Chưa in mã'] = (theoTrangThai[r.TRANG_THAI_XUONG || 'Chưa in mã'] || 0) + 1;
  }
  for (const l of require('./trangThaiDbService').layLichSuDoiTrangThaiTu(thoiGianVNISOString(new Date(ms - 24 * 3600 * 1000)))) {
    if (l.Cot === 'TRANG_THAI_XUONG') chuyen24h[l.Sang] = (chuyen24h[l.Sang] || 0) + 1;
  }
  const tracking = await thucThi('tinh_trang_mua_tracking', {}, ctx);
  return {
    luc: thoiGianVNISOString(new Date(ms)).slice(0, 16).replace('T', ' '),
    donDangLamTheoTrangThai: theoTrangThai,
    canhBaoTreHan: { do: canhBao.DO.length, cam: canhBao.CAM.length, vang: canhBao.VANG.length,
      dsDoVaCam: [...canhBao.DO.map(r => ['ĐỎ', r]), ...canhBao.CAM.map(r => ['CAM', r])].slice(0, 25)
        .map(([muc, r]) => ({ muc, ma: r.STT_Key, trangThai: r.TRANG_THAI_XUONG, xuong: r.XUONG, ngayLenDon: r.NGAY_LEN_DON })) },
    soDonVaoTungTrangThai24h: chuyen24h,
    viecCanXuLy: await thucThi('trung_tam_hanh_dong', {}, ctx),
    muaTracking: { soDonTheoTrangThai: tracking.soDonTheoTrangThai, ds: tracking.ds.slice(0, 10) },
    taiKhoanGke: require('./gkeService').tomTatTaiKhoanGke().map(({ id, ...t }) => t),
  };
}
function banTomTatTho(d) {
  const kv = o => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(' · ') || 'không có';
  return [
    `Đơn đang làm: ${kv(d.donDangLamTheoTrangThai)}`,
    `Cảnh báo trễ: Đỏ ${d.canhBaoTreHan.do} · Cam ${d.canhBaoTreHan.cam} · Vàng ${d.canhBaoTreHan.vang}`,
    `24 giờ qua: ${kv(d.soDonVaoTungTrangThai24h)}`,
    `Mua tracking: ${kv(d.muaTracking.soDonTheoTrangThai)}`,
    ...d.taiKhoanGke.map(t => `GKE ${t.ten}: ${t.hetTienLuc ? 'HẾT TIỀN' : t.soDu != null ? `số dư ước tính ${t.soDu}${t.conKhoangDon != null ? ` (≈ ${t.conKhoangDon} đơn)` : ''}` : 'chưa theo dõi số dư'}`),
  ].join('\n');
}
// -> { chu, loi } (loi: AI không viết được, chu là bản số liệu thô).
async function tomTatBuoiSang(user, ms = Date.now()) {
  const duLieu = await duLieuBuoiSang(user, ms);
  const cfg = layCauHinh();
  const ncc = nhaCungCap(cfg.provider);
  const { apiKey, model } = cfg;
  if (!apiKey) return { chu: banTomTatTho(duLieu) + `\n\n(Chưa có API key ${ncc.ten} — đây là bản số liệu, chưa qua AI.)`, loi: 'Chưa có API key' };
  if (cfg.provider === 'openai' && !model) return { chu: banTomTatTho(duLieu) + '\n\n(Chưa nhập mã model ChatGPT — đây là bản số liệu, chưa qua AI.)', loi: 'Chưa có model' };
  try {
    const r = await ncc.goiLuot({ apiKey, model, system: SYSTEM, tools: [], maxTokens: 4000, effort: 'medium',
      messages: [{ role: 'user', content: `${HUONG_DAN_SANG}\n\nSố liệu (JSON):\n${JSON.stringify(duLieu)}` }] });
    const chu = r.text;
    if (r.stop === 'refusal' || !chu) throw new Error('AI không trả lời');
    await ghiLog({ nguoiDung: user.ten, vaiTro: user.vaiTro, hanhDong: 'CHATBOT_HOI',
      chiTiet: { nguon: 'tom-tat-sang', model, cauHoi: '(tóm tắt buổi sáng tự động)', traLoi: chu.slice(0, 300), tokenVao: r.tokVao, tokenRa: r.tokRa } });
    return { chu };
  } catch (err) {
    console.error('[TroLyAi] Tóm tắt buổi sáng lỗi:', err.message);
    return { chu: banTomTatTho(duLieu) + `\n\n(AI chưa viết được tóm tắt: ${ncc.loiHienThi(err)})`, loi: err.message };
  }
}

// ---------- Đề xuất cải thiện tuần (19/12/2026, theo yêu cầu người dùng) ----------
// Gom số liệu 7 ngày mọi mặt vận hành (số do app tính, chính xác); Claude đánh giá + đề xuất việc nên làm xếp theo tác động, kèm đánh giá
// hiệu quả các thay đổi đã ghi trong nhat_ky_thay_doi (so trước/sau ngày đổi). Gửi riêng superadmin qua bot Trợ lý (baoCaoLogService#
// guiDeXuatTuan; thứ + giờ + model chọn ở Settings). AI lỗi / chưa có key -> vẫn trả bản số liệu thô.
const vnISO = ms => thoiGianVNISOString(new Date(ms));
const _P = (ds, p) => require('./baoCaoVanHanhService').phanVi(ds, p);
const _gon = v => (v == null ? '—' : v);

// Số liệu GỌN của 1 cửa sổ [tuMs, denMs) cho so trước/sau mỗi thay đổi (không gọi AI). dsLoiMoc = mốc lỗi đã đọc 1 LẦN ở duLieuChanDoanTuan
// (tránh đọc lại file log mỗi cửa sổ -> chặn event-loop); mocGiuLog = mốc giữ log (ms-30 ngày) để chia tỷ lệ lỗi theo số ngày THỰC còn log
// (không thấp giả cho thay đổi cũ hơn mốc giữ log).
function soLieuGon(tuMs, denMs, dsLoiMoc = [], mocGiuLog) {
  const bc = require('./baoCaoVanHanhService'), nhatKy = require('./nhatKyDbService');
  const tuThuc = mocGiuLog ? Math.max(tuMs, mocGiuLog) : tuMs;
  const soNgay = Math.max(1, (denMs - tuThuc) / 86400000);
  const msAll = [];
  for (const arr of bc.gomSoDo(tuMs, denMs).values()) for (const v of arr) msAll.push(v);
  const soLoi = dsLoiMoc.filter(t => t >= tuThuc && t < denMs).length;
  const nguon = nhatKy.thongKeNguonDocDon(vnISO(tuMs), vnISO(denMs));
  const tongNguon = nguon.reduce((a, b) => a + b.n, 0);
  const docSheet = (nguon.find(x => x.nguon === 'doc_sheet') || {}).n || 0;
  return { p90ms: msAll.length ? _P(msAll, 0.9) : null, loiMoiNgay: Math.round(soLoi / soNgay),
    docSheetTyLe: tongNguon ? Math.round((docSheet / tongNguon) * 100) : null };
}

async function duLieuChanDoanTuan(user, ms = Date.now()) {
  const bc = require('./baoCaoVanHanhService'), baoCaoLog = require('./baoCaoLogService'), nhatKy = require('./nhatKyDbService');
  const TUAN = 7 * 86400000, tuMs = ms - TUAN, truocMs = ms - 2 * TUAN;
  const { rows } = await orderService.getAll();
  const donTheoQuyen = await orderService.ganTenKhachHang(orderService.filterForRole(rows, user));
  const ctx = { user, donTheoQuyen };

  // (1) Độ trễ thao tác: tuần này vs tuần trước (P50/P90/P95/P99).
  const nay = bc.gomSoDo(tuMs, ms), truoc = bc.gomSoDo(truocMs, tuMs);
  const doTre = [...nay.keys()].sort((a, b) => (nay.get(b) || []).length - (nay.get(a) || []).length).map(t => {
    const a = nay.get(t) || [], b = truoc.get(t) || [];
    return { thaoTac: t, soLuot: a.length, p50: _P(a, 0.5), p90: _P(a, 0.9), p95: _P(a, 0.95), p99: _P(a, 0.99), p90TuanTruoc: b.length ? _P(b, 0.9) : null };
  });

  // (2) Lỗi + khởi động lại + poll tracking (log 7 ngày).
  const loiNay = baoCaoLog.docLoiTrongKhoang(tuMs, ms), loiTruoc = baoCaoLog.docLoiTrongKhoang(truocMs, tuMs);
  const soDongPoll = loiNay.dong.filter(d => /\[ERROR\]/.test(d) && /(chưa có vận đơn|chưa có thông tin [Tt]racking|GKE)/.test(d)).length;

  // (3) Nguồn đọc đơn (chỉ có số sau khi deploy nhãn nguồn).
  const nguon = nhatKy.thongKeNguonDocDon(vnISO(tuMs), vnISO(ms));
  const tongNguon = nguon.reduce((a, b) => a + b.n, 0);
  const nguonObj = Object.fromEntries(nguon.map(x => [x.nguon, x.n]));

  // (4) Mạng 7 ngày (số).
  const dm = nhatKy.layDoMang(vnISO(tuMs), vnISO(ms));
  const msCfVe = nhatKy.layDoMangMayChu(vnISO(tuMs), vnISO(ms)).map(d => d.ms_cf_may_chu).filter(v => v != null);
  const mang = { dienThoai: bc.tomTatMang(dm), mayChuGiuaMs: _P(msCfVe, 0.5), mayChuP90Ms: _P(msCfVe, 0.9), mayChuSoLan: msCfVe.length };

  // (5) Tải ảnh.
  const ua = nhatKy.layDoLogsUploadAnh(vnISO(tuMs), vnISO(ms)).filter(r => r.su_kien === 'CHUP_ANH');
  const taiAnh = { ok: ua.filter(r => r.ket_qua === 'OK').length, loi: ua.filter(r => r.ket_qua === 'LOI').length, cham: ua.filter(r => r.ket_qua === 'OK' && r.tong_ms > 8000).length };

  // (6) QC.
  const qcLog = nhatKy.layQcLogTrongKhoang(vnISO(tuMs), vnISO(ms));
  const qc = { tong: qcLog.length, fail: qcLog.filter(q => q.KetQua === 'FAIL').length, canCheck: qcLog.filter(q => q.KetQua === 'CAN_CHECK_LAI').length };

  // (7) Tracking + GKE + cảnh báo đơn.
  const tracking = await thucThi('tinh_trang_mua_tracking', {}, ctx);
  const gke = require('./gkeService').tomTatTaiKhoanGke().map(({ id, ...t }) => t);
  const alertService = require('./alertService'), { TRANG_THAI_KET_THUC } = require('../data/pipelineTinhTrang');
  const cauHinhCb = alertService.layCauHinhCanhBao(), canhBao = { DO: 0, CAM: 0, VANG: 0 };
  for (const r of donTheoQuyen) if (!TRANG_THAI_KET_THUC.includes(r.TRANG_THAI_XUONG)) { const m = alertService.tinhMucCanhBao(r, cauHinhCb); if (canhBao[m] != null) canhBao[m]++; }

  // (8) Sao lưu: file backup mới nhất.
  const backup = {};
  try {
    const fsx = require('fs'), pth = require('path'), thuMuc = require('./backupDbService').THU_MUC_BACKUP;
    const mt = fsx.readdirSync(thuMuc).map(f => { try { return fsx.statSync(pth.join(thuMuc, f)).mtimeMs; } catch { return 0; } }).filter(Boolean);
    backup.lanCuoi = mt.length ? vnISO(Math.max(...mt)).slice(0, 16).replace('T', ' ') : null;
  } catch (e) { backup.loi = e.message; }

  // (9) Thay đổi đã ghi trong 28 ngày + so trước/sau (quá mới thì "đang theo dõi").
  const mocGiuLog = ms - 30 * 86400000; // log server giữ 30 ngày (logCapture.SO_NGAY_GIU_LOG)
  const dsNhatKy = nhatKy.layNhatKyThayDoi({ tuLuc: vnISO(ms - 28 * 86400000), gioiHan: 20 });
  const dsLoiMoc = dsNhatKy.length ? baoCaoLog.docLoiMoc(ms - 35 * 86400000, ms) : []; // ĐỌC LOG 1 LẦN cho mọi cửa sổ trước/sau
  const thayDoi = dsNhatKy.map(t => {
    const d = Date.parse(t.luc), moi = Number.isFinite(d) && ms - d < 3 * 86400000;
    const chung = { luc: String(t.luc).slice(0, 16).replace('T', ' '), moTa: t.mo_ta, chiSo: t.chi_so, phienBan: t.phien_ban };
    return Number.isFinite(d) && !moi
      ? { ...chung, truoc: soLieuGon(d - TUAN, d, dsLoiMoc, mocGiuLog), sau: soLieuGon(d, ms, dsLoiMoc, mocGiuLog) }
      : { ...chung, dangTheoDoi: true };
  });

  return {
    luc: vnISO(ms).slice(0, 16).replace('T', ' '), tuan: { tu: vnISO(tuMs).slice(0, 10), den: vnISO(ms).slice(0, 10) },
    doTre,
    loi: { soLoi: loiNay.soLoi, soLoiTuanTruoc: loiTruoc.soLoi, soCanhBao: loiNay.soCanhBao, khoiDongLai: loiNay.cacLanKhoiDong.length, soDongLoiPoll: soDongPoll, nhomLoi: loiNay.nhomLoi },
    nguon: { ...nguonObj, docSheetTyLe: tongNguon ? Math.round(((nguonObj.doc_sheet || 0) / tongNguon) * 100) : null },
    mang, taiAnh, qc,
    tracking: { soDonTheoTrangThai: tracking.soDonTheoTrangThai, gke },
    canhBaoDon: canhBao, backup, thayDoi,
  };
}

const HUONG_DAN_DE_XUAT = [
  'Viết bản ĐÁNH GIÁ VẬN HÀNH TUẦN gửi người quản lý xưởng qua Telegram (chữ thường, không Markdown, không **, không bảng).',
  'Bố cục ba phần:',
  '1) Mỗi mặt một dòng trạng thái, mở đầu bằng [ổn] hoặc [chú ý] hoặc [xấu] rồi tới số chính: hiệu suất độ trễ, lỗi, mạng, tải ảnh, QC, tracking, cảnh báo đơn, sao lưu.',
  '2) Việc nên làm: 3 đến 5 việc xếp theo tác động, mỗi việc kèm con số đã kích hoạt nó.',
  '3) Thay đổi tuần qua: với mỗi thay đổi có số trước và sau, kết luận ăn thua hay chưa rõ hay xấu đi, và nói rõ đây là trùng theo thời gian chứ chưa chắc nhân quả. Thay đổi đang theo dõi thì ghi một dòng.',
  'CHỈ dùng số liệu dưới đây, không suy đoán thêm, không bịa số. Con số do hệ thống tính. Mặt nào không có gì đáng chú ý thì một dòng ngắn. Tối đa khoảng 40 dòng.',
  'Khoá chỉ số trong thayDoi: do_tre độ trễ, loi lỗi, nguon nguồn đọc đơn, poll vòng poll tracking, upload tải ảnh, qc kiểm ảnh.',
].join('\n');

function banDeXuatTho(d) {
  const dong = [
    `Tuần ${d.tuan.tu} → ${d.tuan.den}`,
    `Độ trễ P90 (ms, tuần này/tuần trước): ${d.doTre.slice(0, 6).map(x => `${x.thaoTac} ${_gon(x.p90)}/${_gon(x.p90TuanTruoc)}`).join(' · ') || 'không có'}`,
    `Lỗi: ${d.loi.soLoi} (tuần trước ${d.loi.soLoiTuanTruoc}) · cảnh báo ${d.loi.soCanhBao} · khởi động lại ${d.loi.khoiDongLai} · dòng lỗi poll ${d.loi.soDongLoiPoll}`,
    `Nguồn đọc đơn: bộ nhớ ${d.nguon.bo_nho || 0} · cache ${d.nguon.cache_sheet || 0} · Sheets thật ${d.nguon.doc_sheet || 0}${d.nguon.docSheetTyLe != null ? ` (${d.nguon.docSheetTyLe}%)` : ''}`,
    `Mạng điện thoại: ${d.mang.dienThoai.n} lần · giữa ${_gon(d.mang.dienThoai.giua)}ms · 90% ≤ ${_gon(d.mang.dienThoai.p90)}ms`,
    `Tải ảnh: OK ${d.taiAnh.ok} · lỗi ${d.taiAnh.loi} · chậm ${d.taiAnh.cham}`,
    `QC: ${d.qc.tong} lượt · FAIL ${d.qc.fail} · cần check ${d.qc.canCheck}`,
    `Cảnh báo đơn: Đỏ ${d.canhBaoDon.DO} · Cam ${d.canhBaoDon.CAM} · Vàng ${d.canhBaoDon.VANG}`,
    `Sao lưu gần nhất: ${d.backup.lanCuoi || '(không rõ)'}`,
  ];
  if (d.thayDoi.length) {
    dong.push('Thay đổi:');
    for (const t of d.thayDoi) dong.push(t.dangTheoDoi
      ? `• ${t.luc} ${t.moTa} (đang theo dõi)`
      : `• ${t.luc} ${t.moTa}: P90 ${_gon(t.truoc.p90ms)}→${_gon(t.sau.p90ms)}ms · lỗi/ngày ${t.truoc.loiMoiNgay}→${t.sau.loiMoiNgay}${t.sau.docSheetTyLe != null ? ` · Sheets ${_gon(t.truoc.docSheetTyLe)}→${t.sau.docSheetTyLe}%` : ''}`);
  }
  return dong.join('\n');
}

// Lọc BÍ MẬT khỏi text trước khi gửi Anthropic. Chính sách của chủ (19/12/2026): gửi được MỌI thông tin khách; CHỈ giấu tài khoản/mật khẩu
// của chủ. scrubText thuần (test được): che đúng các giá trị bí mật đã biết + các dạng khoá/token hay gặp + chuỗi opaque dài.
function scrubText(t, biMat = []) {
  let s = String(t);
  for (const v of biMat) if (v && String(v).length >= 8) s = s.split(String(v)).join('#'); // giá trị thật của khoá/token/mật khẩu
  return s
    .replace(/(sk-ant-|ya29\.|AIza|ghp_|xox[baprs]-|eyJ)[\w.\-]{6,}/gi, '#') // tiền tố khoá/token/JWT hay gặp
    .replace(/\bBearer\s+[\w.\-]{6,}/gi, 'Bearer #')
    .replace(/[A-Za-z0-9+_-]{32,}/g, '#'); // chuỗi opaque dài (loại '/' để không nuốt đường dẫn)
}
function cheBiMat(s) {
  const nhay = /key|token|secret|pass|mat_?khau|cred|private/i; // tên khoá nhạy cảm = tài khoản/mật khẩu của chủ
  const biMat = [...Object.entries(process.env), ...Object.entries(caiDat.layCaiDatVanHanh())]
    .filter(([k, v]) => v && nhay.test(k)).map(([, v]) => String(v)); // gồm cả secret ở .env (MinIO, SESSION_SECRET, GKE, refresh token Google)
  return scrubText(s, biMat);
}

async function deXuatCaiThienTuan(user, ms = Date.now()) {
  const duLieu = await duLieuChanDoanTuan(user, ms);
  const cfg = layCauHinh();
  const ncc = nhaCungCap(cfg.provider);
  const { apiKey, model, modelDeXuat } = cfg;
  const modelDung = modelDeXuat || model;
  if (!apiKey) return { chu: banDeXuatTho(duLieu) + `\n\n(Chưa có API key ${ncc.ten} — đây là bản số liệu, chưa qua AI.)`, loi: 'Chưa có API key' };
  if (cfg.provider === 'openai' && !modelDung) return { chu: banDeXuatTho(duLieu) + '\n\n(Chưa nhập mã model ChatGPT — đây là bản số liệu, chưa qua AI.)', loi: 'Chưa có model' };
  try {
    const r = await ncc.goiLuot({ apiKey, model: modelDung, system: SYSTEM, tools: [], maxTokens: 8000, effort: 'medium',
      messages: [{ role: 'user', content: `${HUONG_DAN_DE_XUAT}\n\nSố liệu tuần (JSON):\n${cheBiMat(JSON.stringify(duLieu))}` }] });
    const chu = r.text;
    if (r.stop === 'refusal' || !chu) throw new Error('AI không trả lời');
    await ghiLog({ nguoiDung: user.ten, vaiTro: user.vaiTro, hanhDong: 'CHATBOT_HOI',
      chiTiet: { nguon: 'de-xuat-tuan', model: modelDung, cauHoi: '(đề xuất cải thiện tuần tự động)', traLoi: chu.slice(0, 300), tokenVao: r.tokVao, tokenRa: r.tokRa } });
    return { chu };
  } catch (err) {
    console.error('[TroLyAi] Đề xuất tuần lỗi:', err.message);
    return { chu: banDeXuatTho(duLieu) + `\n\n(AI chưa viết được đề xuất: ${ncc.loiHienThi(err)})`, loi: err.message };
  }
}

module.exports = { hoi, batDauLai, thongTinCauHinh, luuCauHinh, CONG_CU, thucThi, MODEL, tomTatBuoiSang, deXuatCaiThienTuan, duLieuChanDoanTuan, scrubText, cheBiMat, soLieuGon };
