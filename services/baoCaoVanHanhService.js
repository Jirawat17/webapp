// Báo cáo vận hành qua Telegram (16/10/2026, theo yêu cầu người dùng) — gửi vào chat "Báo cáo logs hằng ngày" (Settings), dùng chung
// Chat ID + Bot Token. 3 phần:
//   (2) thongKeTocDo     — số đo tốc độ các thao tác chính trong 24 giờ (giữa / 90%), so với 24 giờ trước — nằm trong tin tóm tắt hằng ngày.
//   (7) loi dữ liệu      — danh sách lỗi dữ liệu cần Seller sửa, chia theo Team (tin tóm tắt + file Excel mỗi Team 1 sheet) — hằng ngày.
//                          CHỈ LIỆT KÊ, app không tự sửa dữ liệu.
//   (6) báo cáo tuần     — thời gian từng khâu sản xuất, số đơn qua các mốc, đơn kẹt, QC, mua tracking thủ công; toàn xưởng + từng Xưởng.
// Lịch gửi: services/baoCaoLogService.js.
const ExcelJS = require('exceljs');
const nhatKy = require('./nhatKyDbService');
const trangThaiDbService = require('./trangThaiDbService');
const orderService = require('./orderService');
const donNhieuAoService = require('./donNhieuAoService');
const { thoiGianVNISOString } = require('./dateUtils');
const { TRANG_THAI_KET_THUC } = require('../data/pipelineTinhTrang');

const MOT_NGAY_MS = 24 * 3600 * 1000;
const vn = ms => thoiGianVNISOString(new Date(ms));
const ngayGio = ms => { const v = vn(ms); return `${v.slice(8, 10)}/${v.slice(5, 7)} ${v.slice(11, 16)}`; }; // "15/10 22:30"
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const phanVi = (ds, p) => { if (!ds.length) return null; const s = [...ds].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const giay = ms => (ms == null ? '—' : `${(ms / 1000).toFixed(1).replace('.', ',')}s`);
const thoiLuong = ms => {
  if (ms == null) return '—';
  const gio = ms / 3600000;
  if (gio < 1) return `${Math.max(1, Math.round(ms / 60000))} phút`;
  if (gio < 48) return `${gio.toFixed(1).replace('.', ',')} giờ`;
  return `${(gio / 24).toFixed(1).replace('.', ',')} ngày`;
};
const daKetThuc = r => TRANG_THAI_KET_THUC.includes(r.TRANG_THAI_XUONG);
const teamCua = sttKey => donNhieuAoService.layTeam(sttKey) || '(không rõ Team)';

// ======================= (2) Tốc độ thao tác =======================
// Máy chủ: bảng thoi_gian_api (logCapture.js đo mọi lượt của vài thao tác chính, chỉ tính lượt thành công < 400).
// Điện thoại (Logs_UploadAnh): cả lượt chụp + tải ảnh, mở camera — đo phía người dùng, gồm cả mạng.
const SU_KIEN_UA = { CHUP_ANH: 'Chụp + tải ảnh (cả lượt, đo trên điện thoại)', MO_CAMERA: 'Mở camera quét (đo trên điện thoại)' };
function gomSoDo(tuMs, denMs) {
  const m = new Map();
  const them = (ten, ms) => { if (Number.isFinite(ms)) (m.get(ten) || m.set(ten, []).get(ten)).push(ms); };
  for (const r of nhatKy.layThoiGianApi(vn(tuMs), vn(denMs))) if (r.ma < 400) them(r.thao_tac, r.ms);
  for (const r of nhatKy.layDoLogsUploadAnh(vn(tuMs), vn(denMs))) if (r.ket_qua === 'OK' && SU_KIEN_UA[r.su_kien]) them(SU_KIEN_UA[r.su_kien], Number(r.tong_ms));
  return m;
}
// -> các dòng HTML cho tin tóm tắt hằng ngày (mỗi thao tác 1 dòng, nhiều lượt trước).
function thongKeTocDo(ms) {
  const nay = gomSoDo(ms - MOT_NGAY_MS, ms), truoc = gomSoDo(ms - 2 * MOT_NGAY_MS, ms - MOT_NGAY_MS);
  const ten = [...new Set([...nay.keys(), ...truoc.keys()])].sort((a, b) => (nay.get(b) || []).length - (nay.get(a) || []).length);
  return ten.map(t => {
    const a = nay.get(t) || [], b = truoc.get(t) || [];
    const soNay = a.length ? `${a.length} lượt · giữa ${giay(phanVi(a, 0.5))} · 90% ≤ ${giay(phanVi(a, 0.9))}` : 'không có lượt nào';
    return `• ${esc(t)}: ${soNay}${b.length ? ` <i>(hôm trước ${giay(phanVi(b, 0.5))} / ${giay(phanVi(b, 0.9))})</i>` : ''}`;
  });
}
// Dọn số đo cũ (gọi mỗi ngày từ lịch báo cáo) — giữ 35 ngày, đủ so sánh tuần/tháng.
const donSoDoCu = (ms = Date.now()) => {
  const moc = vn(ms - 35 * MOT_NGAY_MS);
  nhatKy.xoaThoiGianApiTruoc(moc); nhatKy.xoaDoMangTruoc(moc); nhatKy.xoaDoMangMayChuTruoc(moc); nhatKy.xoaTocDoTruoc(moc);
};

// ======================= Mạng tới máy chủ (đo từ trình duyệt mỗi 30 giây — routes/doMang.js) =======================
const msChu = ms => (ms == null ? '—' : ms < 1000 ? `${ms}ms` : giay(ms));
function tomTatMang(ds) {
  const coSo = ds.filter(d => d.ms != null).map(d => d.ms);
  return { n: ds.length, giua: phanVi(coSo, 0.5), p90: phanVi(coSo, 0.9), soLoi: ds.length - coSo.length };
}
const dongMang = t => `${t.n} lần · giữa ${msChu(t.giua)} · 90% ≤ ${msChu(t.p90)} · mất kết nối ${tyLe(t.soLoi, t.n)}`;
// -> { dong: [HTML], ds: các lần đo 24 giờ (cho file CSV chi tiết) }. Theo người + máy: 6 nhóm chậm nhất (≥ 10 lần đo).
// Lượt đo "mở sẵn kết nối trước khi gửi ảnh" (21/10/2026, api.js#nenAnhTruocKhiTaiLen — trang có đuôi #truoc-gui-anh): đo đúng lúc vừa quay
// lại từ app camera (thường phải mở kết nối mới) -> TÁCH khỏi số đo định kỳ 30 giây, báo riêng 1 dòng. File CSV vẫn giữ đủ mọi dòng.
const NHAN_TRUOC_GUI_ANH = '#truoc-gui-anh';
const laTruocGuiAnh = d => String(d.trang || '').endsWith(NHAN_TRUOC_GUI_ANH);
function thongKeMang(ms) {
  const tatCa = nhatKy.layDoMang(vn(ms - MOT_NGAY_MS), vn(ms));
  if (!tatCa.length) return { dong: [], ds: tatCa };
  const ds = tatCa.filter(d => !laTruocGuiAnh(d));
  const truocGuiAnh = tatCa.filter(laTruocGuiAnh);
  const truoc = nhatKy.layDoMang(vn(ms - 2 * MOT_NGAY_MS), vn(ms - MOT_NGAY_MS)).filter(d => !laTruocGuiAnh(d));
  const tTruoc = tomTatMang(truoc);
  const dong = [`<b>Mạng tới máy chủ</b> (trình duyệt đo mỗi 30 giây): ${dongMang(tomTatMang(ds))}${truoc.length ? ` <i>(hôm trước giữa ${msChu(tTruoc.giua)} / 90% ${msChu(tTruoc.p90)})</i>` : ''}`];
  if (truocGuiAnh.length) {
    dong.push(`• Đo ngay trước khi gửi ảnh (vừa quay lại từ camera): ${dongMang(tomTatMang(truocGuiAnh))} · mở kết nối mới ${giuaP90(cot(truocGuiAnh, 'ms_ket_noi'))}`);
  }
  const nhom = new Map();
  for (const d of ds) {
    const k = [d.nguoi, [d.he_dieu_hanh, d.may || d.trinh_duyet].filter(Boolean).join(' · ')].filter(Boolean).join(' — ');
    (nhom.get(k) || nhom.set(k, []).get(k)).push(d);
  }
  const xep = [...nhom].map(([k, v]) => [k, tomTatMang(v)]).filter(([, t]) => t.n >= 10)
    .sort((a, b) => ((b[1].giua ?? Infinity) - (a[1].giua ?? Infinity)) || (b[1].soLoi / b[1].n - a[1].soLoi / a[1].n));
  for (const [k, t] of xep.slice(0, 6)) dong.push(`• ${esc(k)}: ${dongMang(t)}`);
  dong.push(...dongTachDoan(ds));
  dong.push(...dongTheoNhom(ds, 'nha_mang', 'Theo nhà mạng'), ...dongTheoNhom(ds, 'kieu_ket_noi', 'Theo kiểu kết nối (Chrome Android)'));
  return { dong, ds: tatCa };
}

// Nhóm trạm Cloudflare (21/10/2026): gần (VN / Singapore / Hồng Kông) · châu Á khác (Nhật, Hàn, Đài, Thái, Malaysia...) · xa (châu Âu / Mỹ...).
// Tách riêng châu Á khác để thấy rõ nhà mạng nào bị đẩy sang châu Âu / Mỹ (log 19–20/10: MRS, CDG, MXP, MAD, SJC...).
const TRAM_GAN = new Set(['HAN', 'SGN', 'SIN', 'HKG']);
const TRAM_CHAU_A = new Set(['NRT', 'KIX', 'FUK', 'OKA', 'ICN', 'TPE', 'KHH', 'BKK', 'KUL', 'CGK', 'MNL', 'MFM', 'PNH', 'RGN', 'DAC', 'BOM', 'DEL', 'MAA']);
function tyLeNhomTram(v) {
  const coTram = v.filter(d => d.colo);
  if (!coTram.length) return '';
  const gan = coTram.filter(d => TRAM_GAN.has(d.colo)).length;
  const chauA = coTram.filter(d => TRAM_CHAU_A.has(d.colo)).length;
  return ` · trạm gần ${tyLe(gan, coTram.length)} / châu Á khác ${tyLe(chauA, coTram.length)} / xa (Âu, Mỹ...) ${tyLe(coTram.length - gan - chauA, coTram.length)}`;
}
// Theo nhà mạng / kiểu kết nối (21/10/2026): mỗi nhóm (≥ 10 lần đo, tối đa 6 nhóm đông nhất) — tổng giữa / 90%, Máy→Cloudflare giữa,
// tỉ lệ theo nhóm trạm Cloudflare. Chưa có dữ liệu cột này (bản cũ / chưa tải được dữ liệu nhà mạng) -> không in.
function dongTheoNhom(ds, k, tieuDe) {
  const nhom = new Map();
  for (const d of ds) if (d[k]) (nhom.get(d[k]) || nhom.set(d[k], []).get(d[k])).push(d);
  const xep = [...nhom].filter(([, v]) => v.length >= 10).sort((a, b) => b[1].length - a[1].length).slice(0, 6);
  if (!xep.length) return [];
  return [`<b>${tieuDe}</b>:`, ...xep.map(([ten, v]) => {
    return `• ${esc(ten)}: ${dongMang(tomTatMang(v))} · Máy→Cloudflare ${giuaP90(cot(v, 'ms_cf'))}${tyLeNhomTram(v)}`;
  })];
}

// ---- Tách đoạn (17/10/2026): trình duyệt (cột ms_cf...) + máy chủ tự đo mỗi phút (bảng do_mang_may_chu) ----
const giuaP90 = v => (v.length ? `${msChu(phanVi(v, 0.5))} / ${msChu(phanVi(v, 0.9))}` : '—');
const cot = (ds, k) => ds.map(d => d[k]).filter(v => v != null);
const tramCF = ds => {
  const dem = new Map();
  for (const d of ds) if (d.colo) dem.set(d.colo, (dem.get(d.colo) || 0) + 1);
  const tong = [...dem.values()].reduce((a, b) => a + b, 0);
  return [...dem].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${tyLe(n, tong)}`).join(', ');
};
// Giờ chậm nhất (giữa lớn nhất, ≥ 10 lần đo) + tách đoạn của giờ đó — thấy ngay buổi tối chậm vì đoạn nào.
function gioChamNhat(ds, kTong) {
  const theoGio = new Map();
  for (const d of ds) { const g = String(d.luc).slice(11, 13); (theoGio.get(g) || theoGio.set(g, []).get(g)).push(d); }
  let tot = null;
  for (const [g, v] of theoGio) {
    const t = cot(v, kTong);
    if (t.length >= 10 && (!tot || phanVi(t, 0.5) > tot.giua)) tot = { g, v, giua: phanVi(t, 0.5) };
  }
  return tot;
}
function dongTachDoan(ds) {
  const dong = [];
  const coDoan = ds.filter(d => d.ms_cf != null || d.ms_xep_hang != null);
  if (coDoan.length) {
    const moTa = v => `Máy→Cloudflare ${giuaP90(cot(v, 'ms_cf'))} · Cloudflare→máy chủ ${giuaP90(cot(v, 'ms_cf_may_chu'))} · máy chủ xử lý ${giuaP90(cot(v, 'ms_app'))}`
      + ` · chờ trong trình duyệt ${giuaP90(cot(v, 'ms_xep_hang'))}`;
    dong.push(`<b>Tách đoạn</b> (trình duyệt, giữa / 90%): ${moTa(coDoan)}${tramCF(coDoan) ? ` · trạm Cloudflare: ${esc(tramCF(coDoan))}` : ''}`);
    const g = gioChamNhat(coDoan, 'ms');
    if (g) dong.push(`• Giờ chậm nhất ${g.g}h (giữa ${msChu(g.giua)}): ${moTa(g.v)}`);
  }
  return dong;
}
// -> { dong: [HTML], ds } — số đo máy chủ tự làm mỗi phút trong 24 giờ.
function thongKeMangMayChu(ms) {
  const ds = nhatKy.layDoMangMayChu(vn(ms - MOT_NGAY_MS), vn(ms));
  if (!ds.length) return { dong: [], ds };
  // Lần đo lúc tên miền "đi thẳng" (DNS only, 23/10/2026 — doMangMayChuService.js) không có đoạn Cloudflare để đo: không tính vào số
  // đo / tỷ lệ lỗi Cloudflare, chỉ báo số lần; số trong nước / quốc tế / CPU vẫn tính cả ngày.
  const dsCF = ds.filter(d => d.duong_di !== 'thang');
  const soThang = ds.length - dsCF.length;
  const soLoi = dsCF.filter(d => d.loi).length;
  const moTa = v => `Máy chủ→Cloudflare ${giuaP90(cot(v, 'ms_cf'))} · Cloudflare→máy chủ ${giuaP90(cot(v, 'ms_cf_may_chu'))}`;
  const ghiThang = soThang ? ` · ${soThang} lần tên miền đi thẳng (không qua Cloudflare, không đo đoạn này)` : '';
  const dong = [dsCF.length
    ? `<b>Máy chủ tự đo mỗi phút</b> (${dsCF.length} lần qua Cloudflare, lỗi ${tyLe(soLoi, dsCF.length)}): ${moTa(dsCF)}${tramCF(dsCF) ? ` · trạm Cloudflare: ${esc(tramCF(dsCF))}` : ''}${ghiThang}`
    : `<b>Máy chủ tự đo mỗi phút</b> (${ds.length} lần): tên miền đi thẳng cả ngày, không qua Cloudflare — không có đoạn Cloudflare để đo`];
  // Đích tham chiếu KHÔNG qua Cloudflare + tài nguyên máy chủ (21/10/2026) — cả ngày và đúng giờ chậm nhất.
  const thamChieu = v => (cot(v, 'ms_tcp_trong_nuoc').length || cot(v, 'ms_tcp_quoc_te').length
    ? ` · kết nối không qua Cloudflare: trong nước ${giuaP90(cot(v, 'ms_tcp_trong_nuoc'))}, quốc tế ${giuaP90(cot(v, 'ms_tcp_quoc_te'))}` : '');
  const so = (v, dv) => (v.length ? `${phanVi(v, 0.5)}${dv} / ${phanVi(v, 0.9)}${dv}` : '—'); // giữa / 90% cho số không phải ms
  const heThong = v => (cot(v, 'cpu_ban').length
    ? ` · CPU bận ${so(cot(v, 'cpu_ban'), '%')}, steal tối đa ${cot(v, 'cpu_steal').reduce((a, b) => Math.max(a, b), 0)}%`
      + ` · card mạng máy chủ (gồm cả LAN/MinIO) vào ${so(cot(v, 'mang_vao_kbs'), ' KB/s')}, ra ${so(cot(v, 'mang_ra_kbs'), ' KB/s')}` : '');
  if (thamChieu(ds) || heThong(ds)) dong.push(`• Cả ngày (giữa / 90%)${thamChieu(ds)}${heThong(ds)}`);
  const g = gioChamNhat(dsCF, 'ms_cf_may_chu');
  if (g) dong.push(`• Giờ chậm nhất ${g.g}h: ${moTa(g.v)}${thamChieu(g.v)}${heThong(g.v)}`);
  const loiNhieu = new Map();
  for (const d of dsCF) if (d.loi) loiNhieu.set(d.loi, (loiNhieu.get(d.loi) || 0) + 1);
  for (const [l, n] of [...loiNhieu].sort((a, b) => b[1] - a[1]).slice(0, 3)) dong.push(`• ${n}× ${esc(l)}`);
  return { dong, ds };
}
// ---- Tốc độ đường truyền (22/10/2026): máy chủ ở nhà vs điện thoại ở xưởng, CÙNG đích speed.cloudflare.com (bảng do_toc_do) ----
// So theo GIỜ: giờ nào điện thoại chậm mà máy chủ nhanh -> đường mạng xưởng; ngược lại -> đường mạng nhà; cả 2 chậm -> đường quốc tế chung.
const kbsChu = v => (v == null ? '—' : `${v} KB/s`);
const giuaThap = v => (v.length ? `${kbsChu(phanVi(v, 0.5))} (10% chậm nhất ≤ ${kbsChu(phanVi(v, 0.1))})` : '—');
function thongKeDuongTruyen(ms) {
  const ds = nhatKy.layTocDo(vn(ms - MOT_NGAY_MS), vn(ms));
  if (!ds.length) return { dong: [], ds };
  const loc = (nguon, huong) => ds.filter(d => d.nguon === nguon && d.huong === huong);
  const mcXuong = loc('may_chu', 'xuong'), mcLen = loc('may_chu', 'len'), dtLen = loc('dien_thoai', 'len'), nhanAnh = loc('nhan_anh', 'len');
  const soLoi = v => v.filter(d => d.loi).length;
  const dong = ['<b>Tốc độ đường truyền</b> (tới speed.cloudflare.com, không qua app; giữa · 10% chậm nhất):'];
  if (mcXuong.length || mcLen.length) {
    dong.push(`• Máy chủ (mạng nhà): tải xuống ${giuaThap(cot(mcXuong, 'kbs'))} · tải lên ${giuaThap(cot(mcLen, 'kbs'))} · lỗi ${soLoi(mcXuong) + soLoi(mcLen)}/${mcXuong.length + mcLen.length}`);
  }
  if (dtLen.length) {
    dong.push(`• Điện thoại (mạng xưởng) tải lên: ${giuaThap(cot(dtLen, 'kbs'))} · 1 vòng tới Cloudflare ${giuaP90(cot(dtLen, 'ms_rtt'))} · lỗi ${soLoi(dtLen)}/${dtLen.length}`);
    const theoXuong = new Map();
    for (const d of dtLen) { const k = d.xuong || '(chưa gán Xưởng)'; (theoXuong.get(k) || theoXuong.set(k, []).get(k)).push(d); }
    for (const [x, v] of [...theoXuong].sort((a, b) => b[1].length - a[1].length).slice(0, 4)) {
      const nm = [...new Set(v.map(d => d.nha_mang).filter(Boolean))].slice(0, 2).join(', ');
      dong.push(`  ◦ Xưởng ${esc(x)}${nm ? ` (${esc(nm)})` : ''}: ${v.length} lần · ${giuaThap(cot(v, 'kbs'))}`);
    }
  }
  if (nhanAnh.length) {
    dong.push(`• Máy chủ nhận ảnh thật (từ lúc yêu cầu tới máy chủ đến khi nhận đủ ảnh): ${nhanAnh.length} ảnh · ${giuaThap(cot(nhanAnh, 'kbs'))} · thời gian ${giuaP90(cot(nhanAnh, 'ms'))}`);
  }
  // Theo giờ: giữa KB/s máy chủ lên / máy chủ xuống / điện thoại lên / nhận ảnh thật — chỉ giờ có số đo.
  const theoGio = new Map();
  for (const d of ds) { const g = String(d.luc).slice(11, 13); (theoGio.get(g) || theoGio.set(g, []).get(g)).push(d); }
  const o = (v, nguon, huong) => { const x = cot(v.filter(d => d.nguon === nguon && d.huong === huong), 'kbs'); return x.length ? phanVi(x, 0.5) : '–'; };
  const dongGio = [...theoGio].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([g, v]) => `${g}h ${o(v, 'may_chu', 'len')}/${o(v, 'may_chu', 'xuong')}/${o(v, 'dien_thoai', 'len')}/${o(v, 'nhan_anh', 'len')}`);
  if (dongGio.length) dong.push(`• Theo giờ (KB/s: máy chủ lên / máy chủ xuống / điện thoại lên / nhận ảnh thật): ${dongGio.join(' · ')}`);
  return { dong, ds };
}
const COT_CSV_TOC_DO = ['luc', 'nguon', 'huong', 'kb', 'ms', 'kbs', 'ms_rtt', 'colo', 'nha_mang', 'kieu_ket_noi', 'nguoi', 'xuong', 'may', 'loi'];
const taoCsvTocDo = ds => taoCsv(COT_CSV_TOC_DO, ds);

const COT_CSV_MANG_MAY_CHU = ['luc', 'colo', 'ms_dns', 'ms_tcp', 'ms_tls', 'ms_cf', 'ms_cf_may_chu', 'ms_app', 'loi',
  'ms_tcp_trong_nuoc', 'ms_tcp_quoc_te', 'tai_cpu', 'cpu_ban', 'cpu_steal', 'mang_vao_kbs', 'mang_ra_kbs', 'duong_di'];
const taoCsvDoMangMayChu = ds => taoCsv(COT_CSV_MANG_MAY_CHU, ds);
const COT_CSV_MANG = ['luc', 'nguoi', 'vai_tro', 'xuong', 'trang', 'ms', 'loi', 'loai_mang', 'mbps', 'rtt', 'he_dieu_hanh', 'trinh_duyet', 'may',
  'ms_cf', 'ms_cf_may_chu', 'ms_app', 'ms_xep_hang', 'ms_ket_noi', 'colo', 'nha_mang', 'kieu_ket_noi'];
// CSV có BOM (Excel đọc đúng tiếng Việt); ô bắt đầu bằng = + - @ thêm ' (chống công thức Excel) — cùng quy tắc file Logs_UploadAnh.
const oCsv = v => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
const taoCsv = (cot, ds) => '﻿' + [cot.join(','), ...ds.map(r => cot.map(k => oCsv(r[k])).join(','))].join('\r\n');
const taoCsvDoMang = ds => taoCsv(COT_CSV_MANG, ds);

// ======================= (7) Lỗi dữ liệu cần Seller sửa =======================
// Phân loại lỗi mua tracking GKE — CHỈ lỗi do dữ liệu đơn (lỗi kỹ thuật: mạng, token... không thuộc việc của Seller -> bỏ).
// Thứ tự = ưu tiên (mẫu đầu tiên khớp). 16/10/2026: "[chuẩn bị dữ liệu] ... thiếu cột MA_ZIPCODE" (ô ZIP TRỐNG) và "city, zip code, and state
// verification failed" (ZIP hợp lệ nhưng không khớp thành phố/bang) từng bị xếp nhầm vào "ZIP sai định dạng" vì chứa chữ "zip".
const LOI_MUA_THEO_MAU = [
  [/\[chuẩn bị dữ liệu\]|thiếu cột/i, 'Mua tracking GKE: thiếu thông tin người nhận', 'Seller bổ sung đủ tên / thành phố / ZIP / quốc gia.'],
  [/p\.?\s*o\.?\s*box/i, 'Mua tracking GKE: địa chỉ PO Box', 'GKE không nhận PO Box — Seller xin khách địa chỉ nhận hàng khác.'],
  [/postal code not in service|无服务|未匹配到路由/i, 'Mua tracking GKE: ZIP / quốc gia ngoài vùng phục vụ', 'GKE không phục vụ ZIP này — Seller kiểm tra lại ZIP + địa chỉ; nếu đúng thì cần gửi bằng hãng khác.'],
  [/city, zip code,? and state|城市、邮编、州/i, 'Mua tracking GKE: ZIP / thành phố / bang không khớp', 'Seller kiểm tra lại ZIP, thành phố và bang có khớp nhau không rồi sửa ô sai.'],
  [/postcode|邮编|zip/i, 'Mua tracking GKE: ZIP sai định dạng', 'ZIP Mỹ phải đủ 5 số (vd 03217), postcode UK đúng dạng (vd TR15 2SX) — Seller sửa ô ZIP.'],
];
// gkeService báo "thiếu cột X" cả khi cột CÓ mà ô TRỐNG (!donHang[X]) — trong báo cáo ghi đúng là ô trống.
const chiTietLoiMua = s => String(s).replace(/thiếu cột ([A-Z0-9_, ]+?) —/, 'để trống ô $1 —').slice(0, 300);
const TRUONG_DIA_CHI = { TEN: 'Tên', DIA_CHI_TEN_DUONG: 'Địa chỉ 1', DIA_CHI_TEN_DUONG_2: 'Địa chỉ 2', DIA_CHI_TEN_TP: 'Thành phố', DIA_CHI_BANG: 'Bang', MA_ZIPCODE: 'ZIP' };
const hienKyTu = s => String(s).replace(/\r/g, '').replace(/\n/g, '⏎').replace(/\t/g, '⇥').replace(/^ +| +$/g, m => '·'.repeat(m.length)); // cho thấy ký tự ẩn
const laUS = r => /^(us|usa|united states( of america)?)$/i.test(String(r.DIA_CHI_NUOC || '').trim());
const NHAN_LOAI_SELLER = { GHI_CHU: 'Ghi chú xưởng', TRACKING: 'Tracking', DELIVERED: 'Delivered', SO_MUI: 'Số mũi chỉ' };

// -> [{ team, sttKey, loai, nhom (nhãn ngắn để đếm), chiTiet, giaTri, cachSua }]
async function danhSachLoiDuLieu() {
  const { rows } = await orderService.getAll();
  const ds = [];
  const them = (r, nhom, loai, chiTiet, giaTri, cachSua) => ds.push({ team: teamCua(r.STT_Key), sttKey: r.STT_Key, nhom, loai, chiTiet, giaTri, cachSua });
  const chuaXong = rows.filter(r => !daKetThuc(r));

  // a. Mua tracking GKE lỗi do dữ liệu (đang thử tự động lại hoặc đã chuyển mua thủ công)
  for (const r of chuaXong) {
    if (r.TRACKING_ID || !r.TU_MUA_LOI_GAN_NHAT) continue;
    const mau = LOI_MUA_THEO_MAU.find(([re]) => re.test(r.TU_MUA_LOI_GAN_NHAT));
    if (mau) them(r, 'Mua tracking', mau[1], chiTietLoiMua(r.TU_MUA_LOI_GAN_NHAT), `ZIP "${r.MA_ZIPCODE || ''}" · ${r.DIA_CHI_NUOC || ''}`, mau[2]);
  }
  // b. Ghi Sheet Seller lỗi (đang chờ, chưa bị "Bỏ qua")
  for (const d of nhatKy.layLoiDongBoDangCho()) {
    const thieuCot = String(d.LyDo || '').match(/thiếu cột:\s*([^.]+)/i);
    const cachSua = thieuCot ? `Thêm cột "${thieuCot[1].trim()}" vào DÒNG 1 của tab "${d.Tab}", rồi báo xưởng bấm "Đẩy lại" ở Trung tâm hành động.`
      : /quyền|permission|403/i.test(d.LyDo || '') ? 'Chia sẻ quyền CHỈNH SỬA Sheet cho email dịch vụ của app (xem Settings > Sheet Seller).'
      : 'Kiểm tra tab / tiêu đề cột trong Sheet Seller.';
    // gop: lỗi CÙNG nguyên nhân (cùng loại + tab + lý do không nhắc mã đơn — vd tab thiếu cột, Sheet chưa có tab tháng) -> file Excel gộp 1 dòng.
    const lyDo = String(d.LyDo || '');
    ds.push({ team: teamCua(d.STT_Key), sttKey: d.STT_Key, nhom: 'Sheet Seller', loai: `Ghi Sheet Seller lỗi (${NHAN_LOAI_SELLER[d.Loai] || d.Loai})`,
      chiTiet: lyDo.slice(0, 300), giaTri: d.Tab ? `Tab ${d.Tab}` : '', cachSua, gop: lyDo.includes(d.STT_Key) ? '' : `${d.Loai}|${d.Tab || ''}|${lyDo}` });
  }
  // c. Tên / địa chỉ có ký tự lạ, ZIP Mỹ 4 số, PO Box — đơn CHƯA có tracking (dữ liệu còn dùng để mua tracking)
  for (const r of chuaXong) {
    if (r.TRACKING_ID) continue;
    const loiTruong = [];
    for (const [cot, nhan] of Object.entries(TRUONG_DIA_CHI)) {
      const v = String(r[cot] ?? '');
      if (!v) continue;
      const loai = [/[\r\n\t]/.test(v) && 'xuống dòng/tab', (/^\s|\s$/.test(v.replace(/[\r\n\t]/g, '')) || / {2,}/.test(v)) && 'dấu cách thừa'].filter(Boolean);
      if (loai.length) loiTruong.push({ nhan, loai, v });
    }
    if (loiTruong.length) {
      them(r, 'Ký tự lạ', 'Tên/địa chỉ có ký tự lạ', loiTruong.map(x => `${x.nhan}: ${x.loai.join(', ')}`).join('; '),
        loiTruong.map(x => `${x.nhan} "${hienKyTu(x.v)}"`).join(' | '), 'Xoá ký tự xuống dòng (⏎) / dấu cách thừa (·) trong các ô tương ứng.');
    }
    const zip = String(r.MA_ZIPCODE || '').trim();
    if (laUS(r) && /^\d{4}(-\d{4})?$/.test(zip)) {
      them(r, 'ZIP 4 số', 'ZIP Mỹ thiếu số 0 đầu', 'ZIP Mỹ chỉ có 4 số', `ZIP "${zip}"`,
        `Định dạng ô ZIP là Văn bản (Text) rồi nhập đủ 5 số (vd 0${zip}) — app đã tự thêm số 0 khi gửi GKE nhưng Sheet vẫn sai.`);
    }
    if (/\bp\.?\s*o\.?\s*box\b/i.test(`${r.DIA_CHI_TEN_DUONG || ''} ${r.DIA_CHI_TEN_DUONG_2 || ''}`)) {
      them(r, 'PO Box', 'Địa chỉ PO Box', 'GKE từng báo "Po Box not supported"', `${r.DIA_CHI_TEN_DUONG || ''} ${r.DIA_CHI_TEN_DUONG_2 || ''}`.trim(),
        'Seller xin khách địa chỉ nhận hàng không phải PO Box.');
    }
  }
  // d. Tra tracking GKE lỗi (LOI_TRA_TRACKING — trackingAutoService.capNhatTrangThaiTrackingChoDon): tracking Seller GKE không tra được,
  //    hoặc vận đơn GKE "không có thông tin / đã huỷ". Lỗi kỹ thuật (mạng...) bỏ qua.
  for (const r of chuaXong) {
    if (!r.TRACKING_ID || !r.LOI_TRA_TRACKING) continue;
    const [luc, ...phan] = String(r.LOI_TRA_TRACKING).split('|');
    const lyDo = phan.join('|');
    if (!/Không có thông tin|bị hủy|không có vận đơn/i.test(lyDo)) continue;
    const laSeller = r.NGUON_TRACKING === orderService.NGUON_TRACKING_SELLER;
    them(r, 'Tra tracking', laSeller ? 'Tracking Seller: GKE không tra được' : 'Tracking GKE: không có thông tin / đã huỷ', `${lyDo.slice(0, 250)} (lần tra ${luc.slice(0, 16).replace('T', ' ')})`,
      `Tracking ${r.TRACKING_ID}${r.HANG_VAN_CHUYEN ? ' · ' + r.HANG_VAN_CHUYEN : ''}`,
      laSeller ? 'Seller kiểm tra lại mã tracking / hãng vận chuyển đã điền.' : 'Kiểm tra vận đơn trên trang GKE (có thể đã bị huỷ) — báo xưởng nếu cần mua lại.');
  }
  return ds;
}

const tenSheet = team => String(team).replace(/[[\]*?/\\:]/g, '').slice(0, 31) || 'Khac';
// Gộp các dòng cùng `gop` (≥ 2 đơn) thành 1 dòng: "Mã đơn" = "N đơn", "Giá trị hiện tại" = tab + danh sách mã đơn (16/10/2026, theo yêu cầu
// người dùng — file 16/10: Team V 80 dòng thực chất chỉ là 2 cột thiếu ở tab T9.2026).
function gopDongCungNguyenNhan(ds) {
  const theoKhoa = new Map();
  for (const d of ds) if (d.gop) (theoKhoa.get(d.gop) || theoKhoa.set(d.gop, []).get(d.gop)).push(d);
  const daGop = new Set();
  const kq = [];
  for (const d of ds) {
    const nhom = d.gop ? theoKhoa.get(d.gop) : null;
    if (!nhom || nhom.length < 2) { kq.push(d); continue; }
    if (daGop.has(d.gop)) continue;
    daGop.add(d.gop);
    const ma = [...new Set(nhom.map(x => x.sttKey))].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
    kq.push({ ...d, sttKey: `${ma.length} đơn`, giaTri: `${d.giaTri ? d.giaTri + ' — ' : ''}đơn: ${ma.join(', ')}` });
  }
  return kq;
}
async function taoFileLoiDuLieu(ds) {
  const wb = new ExcelJS.Workbook();
  const theoTeam = new Map();
  for (const d of ds) (theoTeam.get(d.team) || theoTeam.set(d.team, []).get(d.team)).push(d);
  for (const [team, dsTeam] of [...theoTeam].sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
    const sh = wb.addWorksheet(tenSheet(team));
    sh.columns = [
      { header: 'Mã đơn', key: 'sttKey', width: 14 }, { header: 'Loại lỗi', key: 'loai', width: 38 }, { header: 'Chi tiết', key: 'chiTiet', width: 60 },
      { header: 'Giá trị hiện tại', key: 'giaTri', width: 45 }, { header: 'Cách sửa', key: 'cachSua', width: 60 },
    ];
    sh.getRow(1).font = { bold: true };
    sh.views = [{ state: 'frozen', ySplit: 1 }];
    gopDongCungNguyenNhan(dsTeam).sort((a, b) => a.loai.localeCompare(b.loai) || String(a.sttKey).localeCompare(String(b.sttKey))).forEach(d => sh.addRow(d));
    sh.eachRow(row => { row.alignment = { vertical: 'top', wrapText: true }; });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// Gửi danh sách lỗi dữ liệu (không có lỗi -> không gửi gì). -> { ok, loi, soLoi }
async function guiLoiDuLieu({ chat, token, guiTinNhan, guiFile }, ms = Date.now()) {
  const ds = await danhSachLoiDuLieu();
  if (!ds.length) return { ok: true, soLoi: 0 };
  const theoTeam = new Map();
  for (const d of ds) {
    const t = theoTeam.get(d.team) || theoTeam.set(d.team, { don: new Set(), nhom: new Map() }).get(d.team);
    t.don.add(d.sttKey); t.nhom.set(d.nhom, (t.nhom.get(d.nhom) || 0) + 1);
  }
  const soDon = new Set(ds.map(d => d.sttKey)).size;
  const dong = [`🧾 <b>Lỗi dữ liệu cần Seller sửa</b> (${ngayGio(ms)}) — ${soDon} đơn / ${ds.length} lỗi`];
  for (const [team, t] of [...theoTeam].sort((a, b) => b[1].don.size - a[1].don.size)) {
    dong.push(`• <b>${esc(team)}</b>: ${t.don.size} đơn (${[...t.nhom].map(([n, c]) => `${esc(n)} ${c}`).join(' · ')})`);
  }
  dong.push('File Excel kèm theo: mỗi Team 1 sheet (mã đơn, loại lỗi, giá trị hiện tại, cách sửa) — chuyển cho từng Seller.');
  const kqTin = await guiTinNhan(chat, dong.join('\n'), token);
  if (!kqTin.ok) return { ...kqTin, soLoi: ds.length };
  const kqFile = await guiFile(chat, `LoiDuLieu_${vn(ms).slice(0, 10).replace(/-/g, '')}.xlsx`, await taoFileLoiDuLieu(ds), token);
  return { ...kqFile, soLoi: ds.length };
}

// ======================= (6) Báo cáo vận hành tuần =======================
const KHAU = [
  { ten: 'Chuẩn bị (in mã → sẵn sàng chạy máy)', tu: 'Đã in mã', den: 'ĐÃ SẴN SÀNG CHẠY MÁY' },
  { ten: 'Chờ máy (sẵn sàng → bắt đầu chạy)', tu: 'ĐÃ SẴN SÀNG CHẠY MÁY', den: 'Đang chạy máy' },
  { ten: 'Chạy máy (→ đã sản xuất)', tu: 'Đang chạy máy', den: 'Đã sản xuất' },
  { ten: 'Dán tem (đã sản xuất → dán tem)', tu: 'Đã sản xuất', den: 'ĐÃ DÁN TEM' },
];
const TONG = { ten: 'Tổng (in mã → dán tem)', tu: 'Đã in mã', den: 'ĐÃ DÁN TEM' };
const MOC_DEM = [['Đã in mã', 'in mã'], ['Đã sản xuất', 'sản xuất'], ['ĐÃ DÁN TEM', 'dán tem'], ['LỖI SẢN XUẤT CẦN LÀM LẠI', 'làm lại'], ['CANCELLED_Đã hủy', 'huỷ']];
const TONG_XUONG = '__TOAN_XUONG__';

// -> { tuMs, denMs, nhom: Map(xưởng -> { vao, khau, keT, qc }) } — tính thuần từ dữ liệu (dễ kiểm thử).
function tinhBaoCaoTuan({ ms, rows, lichSu, qcLog, mucCanhBao, donNhanQuaLau, donMuaThuCong }) {
  const tuMs = ms - 7 * MOT_NGAY_MS;
  const xuongCua = new Map(rows.map(r => [r.STT_Key, r.XUONG || '(chưa gán Xưởng)']));
  const nhom = new Map();
  const lay = x => nhom.get(x) || nhom.set(x, { vao: {}, khau: {}, ket: { DO: 0, CAM: 0, VANG: 0, nhanLau: 0, muaThuCong: 0 }, qc: {} }).get(x);
  const cacNhom = key => [lay(TONG_XUONG), lay(xuongCua.get(key) || '(không rõ Xưởng)')];

  // Thời gian từng khâu: phát lại nhật ký đổi TRANG_THAI_XUONG (cũ trước); mỗi lần đơn VÀO trạng thái đích trong tuần, lấy mốc đơn vào
  // trạng thái nguồn GẦN NHẤT trước đó. Nhật ký lấy từ trước tuần 30 ngày để có mốc nguồn của đơn vào khâu từ tuần trước.
  const mocVao = new Map();
  for (const l of lichSu) {
    if (l.Cot !== 'TRANG_THAI_XUONG') continue;
    const t = Date.parse(l.ThoiGian);
    if (!Number.isFinite(t) || t >= ms) continue;
    const m = mocVao.get(l.STT_Key) || mocVao.set(l.STT_Key, {}).get(l.STT_Key);
    if (t >= tuMs) {
      for (const g of cacNhom(l.STT_Key)) {
        g.vao[l.Sang] = (g.vao[l.Sang] || 0) + 1;
        for (const k of [...KHAU, TONG]) if (k.den === l.Sang && m[k.tu] != null && m[k.tu] <= t) (g.khau[k.ten] = g.khau[k.ten] || []).push(t - m[k.tu]);
      }
    }
    m[l.Sang] = t;
  }
  for (const r of rows) {
    const muc = mucCanhBao(r);
    if (muc) for (const g of cacNhom(r.STT_Key)) g.ket[muc]++;
  }
  for (const k of donNhanQuaLau) for (const g of cacNhom(k)) g.ket.nhanLau++;
  for (const k of donMuaThuCong) for (const g of cacNhom(k)) g.ket.muaThuCong++;
  for (const q of qcLog) {
    for (const g of cacNhom(q.STT_Key)) {
      const c = g.qc[q.LoaiQc] || (g.qc[q.LoaiQc] = { tong: 0, FAIL: 0, CAN_CHECK_LAI: 0 });
      c.tong++;
      if (c[q.KetQua] !== undefined) c[q.KetQua]++;
    }
  }
  return { tuMs, denMs: ms, nhom };
}

const tyLe = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
function dongQc(qc) {
  const ds = Object.entries(qc).sort((a, b) => a[0].localeCompare(b[0]));
  return ds.length ? ds.map(([loai, c]) => `${esc(loai)} ${c.tong} lượt · FAIL ${tyLe(c.FAIL, c.tong)} · cần check lại ${tyLe(c.CAN_CHECK_LAI, c.tong)}`).join('\n   ') : 'không có lượt QC nào';
}
const dongVao = g => MOC_DEM.map(([tt, nhan]) => `${nhan} ${g.vao[tt] || 0}`).join(' · ');
const dongKhau = (k, ds) => `${k}: ${ds && ds.length ? `giữa ${thoiLuong(phanVi(ds, 0.5))} · 90% ≤ ${thoiLuong(phanVi(ds, 0.9))} (${ds.length} đơn)` : '—'}`;
const dongKet = k => `Đỏ ${k.DO} · Cam ${k.CAM} · Vàng ${k.VANG} · nhận quá lâu ${k.nhanLau} · chờ mua tracking thủ công ${k.muaThuCong}`;

function vanBanBaoCaoTuan({ tuMs, denMs, nhom }, moTaPhienBan) {
  const tong = nhom.get(TONG_XUONG) || { vao: {}, khau: {}, ket: { DO: 0, CAM: 0, VANG: 0, nhanLau: 0, muaThuCong: 0 }, qc: {} };
  const dong = [
    `📊 <b>Báo cáo vận hành tuần</b> (${ngayGio(tuMs)} → ${ngayGio(denMs)})`,
    `<i>Phiên bản: ${esc(moTaPhienBan)}</i>`,
    '',
    '<b>TOÀN XƯỞNG</b>',
    `• Đơn vào các mốc trong tuần: ${dongVao(tong)}`,
    '• Thời gian từng khâu (giữa / 90% đơn xong trong khoảng):',
    ...[...KHAU, TONG].map(k => `   ${dongKhau(esc(k.ten), tong.khau[k.ten])}`),
    `• Đang kẹt lúc gửi: ${dongKet(tong.ket)}`,
    `• QC trong tuần:\n   ${dongQc(tong.qc)}`,
  ];
  const cacXuong = [...nhom.keys()].filter(x => x !== TONG_XUONG).sort((a, b) => String(a).localeCompare(String(b)));
  for (const x of cacXuong) {
    const g = nhom.get(x);
    dong.push('', `<b>${esc(x)}</b>`, `• ${dongVao(g)}`, `• ${dongKhau(esc(TONG.ten), g.khau[TONG.ten])}`, `• Kẹt: ${dongKet(g.ket)}`, `• QC: ${dongQc(g.qc)}`);
  }
  return dong.join('\n');
}

// Nhật ký đổi trạng thái 37 ngày (tuần báo cáo + 30 ngày trước để có mốc đầu khâu) — báo cáo tuần nhóm và theo người chạy CÙNG phút sáng
// thứ 7: đọc 1 lần dùng chung (mốc làm tròn theo phút để 2 lượt gọi cách nhau vài mili-giây vẫn trúng). Có dòng nhật ký mới (id lớn nhất
// đổi) thì đọc lại — "Gửi ngay" lần 2 luôn thấy thay đổi mới.
let _lichSu37 = null;
function lichSu37Ngay(ms) {
  const tu = vn(Math.floor((ms - 37 * MOT_NGAY_MS) / 60000) * 60000);
  const idMoi = trangThaiDbService.idLichSuDoiMoiNhat();
  if (!_lichSu37 || _lichSu37.tu !== tu || _lichSu37.idMoi !== idMoi) _lichSu37 = { tu, idMoi, ds: trangThaiDbService.layLichSuDoiTrangThaiTu(tu) };
  return _lichSu37.ds;
}

async function taoBaoCaoTuan(ms = Date.now()) {
  const { rows } = await orderService.getAll();
  const alertService = require('./alertService');
  const vanHanhService = require('./vanHanhService');
  const trackingAutoService = require('./trackingAutoService');
  const cauHinhCanhBao = alertService.layCauHinhCanhBao();
  const conLai = rows.filter(r => !daKetThuc(r));
  const duLieu = tinhBaoCaoTuan({
    ms, rows,
    lichSu: lichSu37Ngay(ms),
    qcLog: nhatKy.layQcLogTrongKhoang(vn(ms - 7 * MOT_NGAY_MS), vn(ms)),
    mucCanhBao: r => (daKetThuc(r) ? null : alertService.tinhMucCanhBao(r, cauHinhCanhBao)),
    donNhanQuaLau: vanHanhService.donDangNhan(conLai, vanHanhService.layCauHinh().y6).filter(d => d.quaHan).map(d => d.sttKey),
    donMuaThuCong: (await trackingAutoService.layDonChuyenThuCong({ vaiTro: 'superadmin' })).map(d => d.sttKey),
  });
  return vanBanBaoCaoTuan(duLieu, require('./phienBanService').moTa);
}

// ======================= (7) Báo cáo tuần THEO NGƯỜI (24/10/2026, theo yêu cầu người dùng) =======================
// Gửi RIÊNG superadmin qua bot Trợ lý AI (baoCaoLogService#guiBaoCaoTheoNguoi) — số liệu nhân viên không lộ cho cả nhóm.
// Việc = số lần người đó đưa đơn vào trạng thái (nhật ký đổi trạng thái); thời gian khâu tính cho người làm bước KẾT THÚC khâu;
// quét sai / ảnh lấy từ Logs_UploadAnh. Tên "Hệ thống..." (tự chuyển) không tính.
const VIEC_THEO_NGUOI = [
  ['TRANG_THAI_XUONG', 'Đã in mã', 'in mã'], ['TRANG_THAI_PHOI', 'Đã lấy phôi', 'lấy phôi'], ['TRANG_THAI_VE_FILE', 'Đã vẽ file', 'vẽ file'],
  ['TRANG_THAI_XUONG', 'Đang chạy máy', 'nhận chạy máy'], ['TRANG_THAI_XUONG', 'Đã sản xuất', 'sản xuất'], ['TRANG_THAI_XUONG', 'ĐÃ DÁN TEM', 'dán tem'],
];
const KHAU_THEO_NGUOI = [
  { ten: 'Vẽ file (đang vẽ → đã vẽ)', cot: 'TRANG_THAI_VE_FILE', tu: 'Đang vẽ file', den: 'Đã vẽ file' },
  { ten: 'Chạy máy (đang chạy → đã sản xuất)', cot: 'TRANG_THAI_XUONG', tu: 'Đang chạy máy', den: 'Đã sản xuất' },
];
const laHeThong = ten => !ten || /^Hệ thống/.test(ten);
const BUOC_CHAY_MAY = ['Đang chạy máy', 'Đã sản xuất'];

// -> { tuMs, denMs, nguoi: Map(tên -> { viec, khau, quet, sai, manDo, lapBiChan, anh: { ok, loi, cham, ms[] } }) } — thuần, dễ kiểm thử.
// nguoiChayMay(sttKey): người chạy máy đang ghi ở đơn (NGUOI_CHAY_MAY) — "nhận chạy máy" do admin chỉ định thì người đổi trạng thái là admin,
// "đã sản xuất" thường do người chụp ảnh (lấy phôi / admin) bấm: cả 2 bước + thời gian khâu Chạy máy tính cho người chạy máy. ponytail: lấy người chạy máy HIỆN TẠI của đơn — đơn chạy lại lượt 2 bằng người khác thì lượt 1 tính nhầm sang
// người lượt 2 (hiếm); muốn chính xác thì đọc CHI_DINH_NGUOI_CHAY_MAY trong lịch sử hoạt động.
function tinhBaoCaoTheoNguoi({ ms, lichSu, quetChup, nguoiChayMay = () => '' }) {
  const tuMs = ms - 7 * MOT_NGAY_MS;
  const nguoi = new Map();
  const lay = t => nguoi.get(t) || nguoi.set(t, { viec: {}, khau: {}, quet: 0, sai: 0, manDo: 0, lapBiChan: 0, anh: { ok: 0, loi: 0, cham: 0, ms: [] } }).get(t);
  const moc = new Map(); // `${key}|${cot}` -> { giá trị -> lúc vào }
  for (const l of lichSu) {
    const t = Date.parse(l.ThoiGian);
    if (!Number.isFinite(t) || t >= ms) continue;
    const k = `${l.STT_Key}|${l.Cot}`;
    const m = moc.get(k) || moc.set(k, {}).get(k);
    if (t >= tuMs) {
      const ai = (l.Cot === 'TRANG_THAI_XUONG' && BUOC_CHAY_MAY.includes(l.Sang) && nguoiChayMay(l.STT_Key)) || l.Nguoi;
      if (!laHeThong(ai)) {
        const g = lay(ai);
        for (const [cot, sang, nhan] of VIEC_THEO_NGUOI) if (l.Cot === cot && l.Sang === sang) g.viec[nhan] = (g.viec[nhan] || 0) + 1;
        // Chỉ tính khi đơn đi THẲNG từ trạng thái đầu khâu (l.Tu) — mốc đầu khâu luôn là lần vào gần nhất, không lấy nhầm mốc của lượt trước.
        for (const kh of KHAU_THEO_NGUOI) {
          if (l.Cot === kh.cot && l.Sang === kh.den && l.Tu === kh.tu && m[kh.tu] != null && m[kh.tu] <= t) (g.khau[kh.ten] = g.khau[kh.ten] || []).push(t - m[kh.tu]);
        }
      }
    }
    m[l.Sang] = t;
  }
  for (const q of quetChup) {
    if (laHeThong(q.nguoi)) continue;
    const g = lay(q.nguoi);
    if (q.lap_bi_chan) g.lapBiChan += Number(q.lap_bi_chan) || 0; // dòng tổng đọc lặp bị chặn — không phải lượt quét riêng
    else if (q.su_kien === 'QUET_QR') {
      g.quet++;
      if (nhatKy.phanLoaiLoiQuet(q.ket_qua, q.loi) === 'SAI_TRANG_THAI') g.sai++; // không tính "không tìm thấy đơn" / "chưa có Tracking"
      if (q.man_do) g.manDo++;
    } else if (q.ket_qua === 'OK') {
      g.anh.ok++;
      if (q.cham) g.anh.cham++;
      if (q.tong_ms != null) g.anh.ms.push(q.tong_ms);
    } else if (q.ket_qua === 'LOI' || q.su_kien === 'THOAT_GIUA_CHUNG') g.anh.loi++; // lỗi kỹ thuật / bỏ dở giữa chừng
  }
  return { tuMs, denMs: ms, nguoi };
}
function vanBanBaoCaoTheoNguoi({ tuMs, denMs, nguoi }) {
  const tongViec = g => Object.values(g.viec).reduce((a, b) => a + b, 0);
  const ds = [...nguoi].filter(([, g]) => tongViec(g) || g.quet || g.anh.ok || g.anh.loi)
    .sort((a, b) => tongViec(b[1]) - tongViec(a[1]) || a[0].localeCompare(b[0]));
  const dong = [`📋 Báo cáo tuần theo người (${ngayGio(tuMs)} → ${ngayGio(denMs)})`, 'Số đơn = số lần người đó chuyển đơn sang bước đó.'];
  if (!ds.length) dong.push('', 'Không có hoạt động nào trong tuần.');
  for (const [ten, g] of ds) {
    dong.push('', `• ${ten}: ${tongViec(g) ? VIEC_THEO_NGUOI.filter(([, , n]) => g.viec[n]).map(([, , n]) => `${n} ${g.viec[n]}`).join(' · ') : 'không chuyển trạng thái đơn nào'}`);
    for (const kh of KHAU_THEO_NGUOI) if (g.khau[kh.ten]) dong.push(`   ${dongKhau(kh.ten, g.khau[kh.ten])}`);
    if (g.quet) dong.push(`   Quét QR ${g.quet} lần · sai trạng thái ${g.sai} (${tyLe(g.sai, g.quet)})${g.manDo ? ` · hiện màn đỏ ${g.manDo} lần` : ''}`
      + (g.lapBiChan ? ` · để camera đọc lặp mã vừa lỗi ${g.lapBiChan} lần` : ''));
    const a = g.anh, tongAnh = a.ok + a.loi;
    if (tongAnh) dong.push(`   Ảnh: ${a.ok} ảnh tải xong · giữa ${giay(phanVi(a.ms, 0.5))} · 90% ≤ ${giay(phanVi(a.ms, 0.9))} · chậm (>8s) ${tyLe(a.cham, a.ok)} · lỗi / bỏ dở ${a.loi}`);
  }
  return dong.join('\n');
}
async function taoBaoCaoTheoNguoi(ms = Date.now()) {
  const nguoiChayMay = new Map(); // chỉ tra đơn có bước chạy máy trong tuần (không đọc cả bảng trạng thái)
  return vanBanBaoCaoTheoNguoi(tinhBaoCaoTheoNguoi({
    ms,
    lichSu: lichSu37Ngay(ms),
    quetChup: nhatKy.dsQuetVaChupTrongKhoang(vn(ms - 7 * MOT_NGAY_MS), vn(ms)),
    nguoiChayMay: k => (nguoiChayMay.has(k) ? nguoiChayMay : nguoiChayMay.set(k, trangThaiDbService.layTheoKey(k).NGUOI_CHAY_MAY || '')).get(k),
  }));
}

// Tin dài hơn giới hạn Telegram (4096 ký tự) -> tách theo dòng thành nhiều tin.
async function guiTinDai(guiTinNhan, chat, text, token) {
  const phan = [];
  let hienTai = '';
  for (const d of text.split('\n')) {
    if (hienTai && (hienTai.length + d.length + 1) > 3800) { phan.push(hienTai); hienTai = ''; }
    hienTai += (hienTai ? '\n' : '') + d;
  }
  if (hienTai) phan.push(hienTai);
  for (const p of phan) {
    const kq = await guiTinNhan(chat, p, token);
    if (!kq.ok) return kq;
  }
  return { ok: true };
}

module.exports = { thongKeTocDo, gomSoDo, phanVi, tomTatMang, donSoDoCu, thongKeMang, taoCsvDoMang, thongKeMangMayChu, taoCsvDoMangMayChu, thongKeDuongTruyen, taoCsvTocDo, taoCsv, danhSachLoiDuLieu, taoFileLoiDuLieu, guiLoiDuLieu, tinhBaoCaoTuan, vanBanBaoCaoTuan, taoBaoCaoTuan, guiTinDai,
  tinhBaoCaoTheoNguoi, vanBanBaoCaoTheoNguoi, taoBaoCaoTheoNguoi };
