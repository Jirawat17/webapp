const { AsyncLocalStorage } = require('async_hooks');
const { google } = require('googleapis');
const { getAuthClient } = require('../config/googleClients');

const SHEET_ID = process.env.SHEET_ID;

// ============================================================
// CACHE ĐỌC — tối ưu tốc độ, đặc biệt cho luồng quét QR (trước đây mỗi lần quét đọc lại
// TOÀN BỘ nhiều tab liên tiếp qua mạng tới Google, cộng dồn vài giây/lần quét).
//
// NGUYÊN TẮC AN TOÀN: cache CHỈ dùng cho mục đích đọc/hiển thị/kiểm tra nhanh. Bất kỳ thao tác
// nào chuẩn bị GHI (updateCells/appendRow) đều tự động xoá cache của tab đó ngay sau khi ghi
// xong, và các nơi cần đọc số dòng thật (_row) trước khi ghi PHẢI gọi readTab() thẳng (bỏ qua
// cache) để không bao giờ ghi nhầm dòng nếu có ai khác vừa thêm/xoá dòng ở nơi khác.
// ============================================================
const _cacheBang = new Map(); // tabName -> { data: {headers, rows}, luc } — luc = lúc BẮT ĐẦU lượt đọc (tuổi dữ liệu xét theo ttl của TỪNG nơi gọi)
const _cacheHeader = new Map(); // tabName -> { headers, hetHan } — KHÔNG xoá khi appendRow, vì thêm 1
                                 // dòng dữ liệu không làm đổi header; chỉ xoá khi updateCells sửa hẳn dòng 1

// Đếm số LẦN xoaCacheBang đã gọi cho từng tab (bổ sung 22/09/2026, theo yêu cầu người dùng) — chống
// race "đọc-đang-chạy ghi đè lại dữ liệu CŨ ngay sau khi 1 lượt GHI khác vừa xoá cache": nếu 1 lượt
// readTabCached() đã đọc DỞ (network) đúng lúc 1 thao tác ghi khác gọi xoaCacheBang() xong, lượt đọc dở
// đó vẫn mang dữ liệu CŨ (đọc trước khi ghi xảy ra) và sẽ tự ghi lại vào _cacheBang khi resolve — vô
// tình phục hồi cache cũ ngay sau khi nó vừa bị xoá vì lý do dữ liệu đã đổi, khiến các lượt đọc SAU đó
// (trong TTL còn lại) thấy dữ liệu cũ dù đã có 1 lượt ghi mới hơn. Không mất dữ liệu (tự hết hạn theo
// TTL như cũ) nhưng vi phạm tính nhất quán "đọc sau ghi phải thấy dữ liệu mới". Chỉ ghi cache nếu KHÔNG
// có lượt xoaCacheBang nào xảy ra trong lúc đang đọc (so thế hệ trước/sau).
const _theHeCache = new Map(); // tabName -> số nguyên tăng dần

// Yêu cầu ĐANG ĐỌC DỞ theo từng tab — gộp các lượt gọi readTabCached/getHeadersCached xảy ra CÙNG
// LÚC (vd nhiều nhân viên cùng mở trang Đơn hàng đúng lúc cache vừa hết hạn) thành 1 request thật
// duy nhất tới Google, thay vì mỗi lượt gọi tự bắn 1 request riêng ("cache stampede") — đây từng là
// 1 trong các nguyên nhân góp phần vượt quota 'Read requests per minute per user'.
const _dangDocBang = new Map(); // tabName -> Promise
const _dangDocHeader = new Map(); // tabName -> Promise

function xoaCacheBang(tabName) {
  _cacheBang.delete(tabName);
  _theHeCache.set(tabName, (_theHeCache.get(tabName) || 0) + 1);
}

// Đổi index cột (0-based) thành chữ cột kiểu Sheets (0 -> A, 1 -> B, 26 -> AA...)
function colToLetter(idx) {
  let letter = '';
  idx += 1;
  while (idx > 0) {
    const rem = (idx - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    idx = Math.floor((idx - 1) / 26);
  }
  return letter;
}

// Hạn chờ Google Sheets (16/10/2026): googleapis (gaxios) mặc định KHÔNG có timeout — 1 kết nối treo giữ promise mãi mãi, mà các lượt
// đọc trùng lúc dùng CHUNG 1 promise (gopYeuCauTrung) nên kéo treo theo mọi nơi đang chờ (job, mua tracking, làm mới nền...).
//  - ĐỌC (TUY_CHON_DOC, truyền ở MỌI lượt values.get): 20 giây (log 15/10: đọc cả Don_Hang_ALL 1–3 giây), TẮT tự thử lại của gaxios
//    (mặc định thử lại GET ~4 lần -> treo hẳn mới báo lỗi sau ~80 giây, đo thử: hạn 0,5s -> lỗi sau ~2,1s; tắt -> 0,5s). Lỗi 429/5xx vẫn
//    được goiApiCoThuLai thử lại như cũ — chỉ còn 1 tầng thử lại.
//  - GHI (mặc định của client): 60 giây — dài hơn để hiếm khi "Google đã ghi xong mà app báo lỗi"; vẫn có điểm dừng thay vì treo mãi.
const THOI_GIAN_CHO_GHI_SHEETS_MS = 60000;
const TUY_CHON_DOC = { timeout: 20000, retry: false };
async function getSheetsClient() {
  const auth = await getAuthClient();
  return google.sheets({ version: 'v4', auth, timeout: THOI_GIAN_CHO_GHI_SHEETS_MS });
}

// ============================================================
// THỬ LẠI KHI GOOGLE TRẢ LỖI TẠM THỜI — 429 (vượt quota/rate-limit) hoặc 500/503 (lỗi tạm thời phía
// Google) đều là lỗi CÓ THỂ TỰ KHỎI nếu chờ 1 chút rồi gọi lại (đúng khuyến nghị chính thức của Google
// cho các API này: exponential backoff + jitter, xem
// https://developers.google.com/workspace/sheets/api/limits). KHÔNG thử lại lỗi khác (400 sai tham số,
// 404 không tìm thấy sheet...) vì gọi lại không giúp ích, chỉ làm chậm phản hồi vô ích.
// Trước đây KHÔNG có lớp này — bất kỳ lượt vượt quota nào (dù chỉ thoáng qua vài giây do nhiều người
// dùng cùng lúc) đều rơi thẳng ra người dùng dưới dạng lỗi thô của Google (vd "Không tải được danh
// sách: Quota exceeded for quota metric...").
//
// NÂNG NGƯỠNG 13/09/2026 (theo yêu cầu người dùng — đã THỰC SỰ gặp lỗi "tạm quá tải" ngoài đời, không
// phải phòng ngừa lý thuyết): cấu hình cũ (4 lần, gốc 500ms, KHÔNG có trần mỗi bước) chỉ chờ tối đa
// ~8 giây cộng dồn trước khi bỏ cuộc — ngắn hơn nhiều so với 1 chu kỳ quota (Google tính theo phút).
// Nâng lên 7 lần thử, thêm hẳn DO_TRE_TOI_DA_MS (trần mỗi bước, đúng khái niệm "maximum_backoff" của
// Google) và jitter tới 1000ms (đúng "random_number_milliseconds ≤ 1,000" trong tài liệu) — cộng dồn
// tối đa gần 40 giây trước khi bỏ cuộc, đủ vượt qua phần lớn tình huống dồn quota theo phút. CỐ Ý không
// copy nguyên mẫu 32-64 GIÂY CHO MỖI BƯỚC của Google — các API này chạy TRONG 1 request web đồng bộ có
// người dùng thật đang chờ phản hồi (không phải job nền), mỗi bước quá dài sẽ trông như trang bị treo.
// Ghi log mỗi lần thử lại ra console server — để lần sau có gặp lại thì thấy ngay đang retry (mấy lần,
// đợi bao lâu) thay vì đoán mò, cùng tinh thần "ghi log chi tiết" đã áp dụng cho tích hợp GKE.
//
// NÂNG TIẾP LẦN 2, CÙNG NGÀY (theo yêu cầu người dùng): 7 lần -> 15 lần. DO_TRE_TOI_DA_MS (trần
// 8s/bước) giữ nguyên — chỉ riêng việc tăng SỐ LẦN không kéo dài từng bước chờ, chỉ kéo dài tổng cộng
// dồn (11 trong 15 bước đã chạm trần 8s, xem công thức bên dưới) — tổng thời gian chờ tối đa trước khi
// báo lỗi tăng từ ~40 giây lên KHOẢNG 1 phút 35 GIÂY ĐẾN GẦN 1 phút 50 GIÂY (tuỳ jitter ngẫu nhiên mỗi
// bước), đủ vượt qua gần như mọi tình huống dồn quota theo phút với chi phí là người dùng có thể phải
// chờ lâu hơn hẳn trước khi thấy thông báo lỗi trong tình huống quota vẫn KHÔNG hồi phục kịp.
// ============================================================
const SO_LAN_THU_LAI_TOI_DA = 15;
const DO_TRE_GOC_MS = 500;
const DO_TRE_TOI_DA_MS = 8000; // trần mỗi bước chờ — "maximum_backoff", hạ xuống phù hợp cho request web đồng bộ (Google gợi ý 32-64s vốn nhắm tới job nền)

function maLoiHttp(err) {
  return (err && (err.code || (err.response && err.response.status))) || null;
}

function loiTamThoiCoTheThuLai(err) {
  const ma = maLoiHttp(err);
  return ma === 429 || ma === 500 || ma === 503;
}

// `choPhepThuLai: false` (bổ sung 20/09/2026, phát hiện qua rà soát bảo mật) — dùng cho các lệnh GHI
// KHÔNG idempotent (append — xem appendRow/appendRows bên dưới). Retry mặc định phù hợp với đọc/
// batchUpdate (ghi đè đúng ô, gọi lại nhiều lần vẫn ra cùng 1 kết quả) nhưng NGUY HIỂM với append: nếu
// Google trả lỗi 500/503/429 cho client SAU KHI đã ghi thành công ở phía server (1 dạng lỗi mơ hồ có
// thật của API phân tán), retry sẽ ghi thêm lần nữa — tạo dòng TRÙNG trong Sheet mà không gì phát hiện
// được. Tắt retry cho append: gặp lỗi tạm thời thì báo lỗi ngay (người dùng/nơi gọi tự quyết định thử
// lại thao tác từ đầu), thà chậm còn hơn ghi trùng dữ liệu không thể tự phát hiện.
async function goiApiCoThuLai(goiApi, { choPhepThuLai = true } = {}) {
  for (let lan = 0; ; lan++) {
    try {
      const ketQua = await goiApi();
      if (lan > 0) console.log(`[SheetsAPI] Thành công sau ${lan} lần thử lại.`);
      return ketQua;
    } catch (err) {
      const conThuLaiDuoc = choPhepThuLai && loiTamThoiCoTheThuLai(err) && lan < SO_LAN_THU_LAI_TOI_DA;
      if (!conThuLaiDuoc) {
        if (maLoiHttp(err) === 429) {
          console.error(`[SheetsAPI] Vẫn vượt quota${choPhepThuLai ? ` sau ${lan} lần thử lại` : ' (không thử lại — thao tác ghi không idempotent)'} — bỏ cuộc, báo lỗi cho người dùng.`);
          throw new Error('Google Sheets đang tạm quá tải do có nhiều người thao tác cùng lúc — vui lòng thử lại sau ít phút.');
        }
        throw err;
      }
      // min(gốc × 2^lần, trần) + jitter ngẫu nhiên ≤ 1000ms — đúng công thức "exponential backoff +
      // jitter" của Google, chỉ khác trần tuyệt đối (xem giải thích ở khối comment phía trên).
      const doTreMs = Math.min(DO_TRE_GOC_MS * 2 ** lan, DO_TRE_TOI_DA_MS) + Math.random() * 1000;
      console.warn(`[SheetsAPI] Lỗi ${maLoiHttp(err)} — thử lại lần ${lan + 1}/${SO_LAN_THU_LAI_TOI_DA} sau ${Math.round(doTreMs)}ms...`);
      await new Promise(r => setTimeout(r, doTreMs));
    }
  }
}

// Gộp các lượt gọi hàm đọc (fn) trùng key xảy ra cùng lúc thành 1 lượt gọi thật duy nhất — dùng cho
// readTabCached/getHeadersCached khi cache vừa hết hạn và có nhiều request đang chờ cùng lúc.
function gopYeuCauTrung(mapDangDoc, key, fn) {
  const dangChay = mapDangDoc.get(key);
  if (dangChay) return dangChay;

  const promise = fn().finally(() => mapDangDoc.delete(key));
  mapDangDoc.set(key, promise);
  return promise;
}

// Đọc toàn bộ 1 tab. Trả về { headers, rows } — mỗi row là object {TenCot: giaTri, _row: soDongThat}
// _row dùng để ghi lại đúng dòng đó sau này (dòng 1 là header nên dữ liệu bắt đầu từ dòng 2)
// LUÔN đọc thật (không qua cache) — dùng hàm này khi cần dữ liệu chắc chắn mới nhất (trước khi ghi).
async function readTab(tabName) {
  const sheets = await getSheetsClient();
  const res = await goiApiCoThuLai(() => sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID,
    range: tabName,
  }, TUY_CHON_DOC));

  const values = res.data.values || [];
  if (values.length === 0) return { headers: [], rows: [] };

  const headers = values[0].map(h => String(h).trim());
  const rows = values.slice(1).map((row, i) => {
    const obj = { _row: i + 2 };
    headers.forEach((h, idx) => { obj[h] = row[idx] !== undefined ? row[idx] : ''; });
    return obj;
  });

  return { headers, rows };
}

// Bản có cache của readTab — dùng cho các trường hợp chỉ đọc để hiển thị/kiểm tra nhanh
// (danh sách đơn, tra cứu, kiểm tra kịch bản...). Dữ liệu có thể cũ hơn thực tế tối đa `ttlMs`,
// nhưng KHÔNG ảnh hưởng độ chính xác cuối cùng vì bước ghi thật luôn đọc lại tươi (xem orderService.update).
// Tuổi dữ liệu xét theo ttlMs của NƠI GỌI (16/10/2026) — trước đây hạn được chốt lúc GHI cache theo ttl của lượt đọc đó: 1 màn hình
// xem (ttl 10s) ghi cache thì nơi chấp nhận 30s (upload ảnh) cũng phải đọc lại sau 10s.
async function readTabCached(tabName, ttlMs = 5000) {
  const cached = _cacheBang.get(tabName);
  if (cached && Date.now() - cached.luc < ttlMs) return cached.data;
  const docThat = docThatVaGhiCache(tabName);
  // Được dùng tạm + đang có bản < 5 phút: chờ lượt đọc thật TỐI ĐA 5 giây (đọc cả Don_Hang_ALL bình thường 1–3 giây) — Google lỗi 503
  // được goiApiCoThuLai thử lại tới ~1 phút 50 giây, treo thì tới 20 giây: không bắt người đang xem chờ hết mới dùng bản cũ. Lượt đọc
  // vẫn chạy tiếp và tự ghi cache khi xong.
  if (_choPhepDungTam.getStore() && cached && Date.now() - cached.luc < DUNG_TAM_KHI_LOI_MS) {
    docThat.catch(() => {}); // không thành "unhandled rejection" khi đã trả bản cũ trước
    let hen;
    const CHAM = Symbol('cham');
    try {
      const kq = await Promise.race([docThat, new Promise(r => { hen = setTimeout(r, CHO_DOC_TOI_DA_MS, CHAM); })]);
      return kq !== CHAM ? kq : dungTamBanCu(tabName, new Error(`Google Sheets chưa trả lời sau ${CHO_DOC_TOI_DA_MS / 1000} giây`));
    } catch (err) {
      return dungTamBanCu(tabName, err);
    } finally {
      clearTimeout(hen);
    }
  }
  try {
    return await docThat;
  } catch (err) {
    return dungTamBanCu(tabName, err);
  }
}

// Tuổi (ms) của bản cache tab hiện có, hoặc null nếu chưa có — để nơi gọi biết TRƯỚC lượt đọc là sẽ
// trúng cache hay phải đọc thật Sheets (chẩn đoán khâu chậm, 19/12/2026). KHÔNG đụng cache: chỉ đọc luc.
// An toàn không bị lệch: readTabCached kiểm tra cùng điều kiện (Date.now()-luc < ttlMs) NGAY dòng đầu
// (đồng bộ, không await trước đó) nên nơi gọi peek rồi gọi readTabCached trong cùng tick cho kết quả khớp.
function tuoiBanCache(tabName) {
  const c = _cacheBang.get(tabName);
  return c ? Date.now() - c.luc : null;
}

// Google lỗi thoáng qua (16/10/2026, theo yêu cầu người dùng — log 16/10 09:59: Google trả 502, người đang mở đơn nhận lỗi 500 dù app vừa
// có bản đọc vài chục giây trước): đọc lỗi mà còn bản sao < 5 phút thì DÙNG TẠM bản đó + ghi cảnh báo log (tối đa 1 dòng/30 giây/tab).
// Chỉ áp dụng lượt đọc qua cache (xem/tra cứu); lượt đọc THẬT (docThat / getByKey fresh / readTab) vẫn báo lỗi như cũ.
// CHỈ trong lượt request GET /api (server.js bọc bằng choPhepDungTamKhiLoi): lượt ghi (POST...) có thể dựa vào dữ liệu đọc để quyết định
// ghi, job nền tự chạy lại sau — không nhận bản cũ mà không biết.
const DUNG_TAM_KHI_LOI_MS = 5 * 60 * 1000;
const CHO_DOC_TOI_DA_MS = 5000;
const _choPhepDungTam = new AsyncLocalStorage();
const choPhepDungTamKhiLoi = fn => _choPhepDungTam.run(true, fn);
const _lucCanhBaoDungTam = new Map(); // tabName -> lúc ghi log gần nhất
function dungTamBanCu(tabName, err) {
  const cu = _cacheBang.get(tabName);
  const tuoiMs = cu ? Date.now() - cu.luc : Infinity;
  if (tuoiMs >= DUNG_TAM_KHI_LOI_MS || !_choPhepDungTam.getStore()) throw err;
  if (Date.now() - (_lucCanhBaoDungTam.get(tabName) || 0) >= 30000) {
    _lucCanhBaoDungTam.set(tabName, Date.now());
    console.warn(`[SheetsAPI] Đọc tab "${tabName}" lỗi (${tomTatLoi(err)}) — dùng tạm bản đọc ${Math.round(tuoiMs / 1000)} giây trước.`);
  }
  return cu.data;
}

// Lỗi Google đôi khi là NGUYÊN trang HTML (vd 502) — rút gọn cho dòng log: "HTTP 502 · Error 502 (Server Error)!!1".
function tomTatLoi(err) {
  const ma = maLoiHttp(err);
  const msg = String((err && err.message) || err || '');
  const tieuDe = /<title>([^<]*)<\/title>/i.exec(msg);
  const gon = tieuDe ? tieuDe[1] : msg.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
  return ma ? `HTTP ${ma} · ${gon}` : gon;
}

// Đọc THẬT 1 tab rồi ghi vào cache — dùng chung cho readTabCached (hết hạn) và nơi cần đọc thật (orderService docThat / làm mới nền
// Don_Hang_ALL, 16/10/2026). CÙNG map gộp lượt trùng với readTabCached: lượt hết hạn cache và lượt đọc thật trùng lúc chỉ tốn 1 request.
function docThatVaGhiCache(tabName) {
  return gopYeuCauTrung(_dangDocBang, tabName, async () => {
    const theHeLucBatDau = _theHeCache.get(tabName) || 0;
    const batDau = Date.now();
    const data = await readTab(tabName);
    // Chỉ ghi cache nếu KHÔNG có lượt xoaCacheBang() nào chạy xen giữa lúc đang đọc — nếu có, dữ liệu
    // vừa đọc được đã CŨ hơn 1 lượt ghi khác, ghi vào cache lúc này sẽ phục hồi nhầm dữ liệu cũ.
    // Không đè bản mới hơn (luc = lúc BẮT ĐẦU đọc).
    const cu = _cacheBang.get(tabName);
    if ((_theHeCache.get(tabName) || 0) === theHeLucBatDau && (!cu || cu.luc <= batDau)) _cacheBang.set(tabName, { data, luc: batDau });
    return data;
  });
}

// Chỉ đọc DÒNG HEADER (dòng 1) — dùng khi appendRow chỉ cần biết thứ tự cột, không cần load toàn
// bộ dữ liệu bên dưới. Quan trọng cho các tab nhật ký (LichSuHoatDong, NhatKyQuetHangLoat) vì các
// tab này ngày càng dài theo thời gian sử dụng — đọc cả tab chỉ để lấy header sẽ ngày càng chậm dần.
async function getHeadersCached(tabName, ttlMs = 10 * 60 * 1000) {
  const cached = _cacheHeader.get(tabName);
  const now = Date.now();
  if (cached && cached.hetHan > now) return cached.headers;

  return gopYeuCauTrung(_dangDocHeader, tabName, async () => {
    const sheets = await getSheetsClient();
    const res = await goiApiCoThuLai(() => sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `${tabName}!1:1` }, TUY_CHON_DOC));
    const headers = (res.data.values && res.data.values[0] || []).map(h => String(h).trim());

    _cacheHeader.set(tabName, { headers, hetHan: Date.now() + ttlMs });
    return headers;
  });
}

// Thêm 1 dòng mới vào cuối tab, ghi theo đúng thứ tự cột thật của sheet (truyền vào qua headers)
async function appendRow(tabName, headers, rowObject) {
  const sheets = await getSheetsClient();
  const values = [headers.map(h => (rowObject[h] !== undefined ? rowObject[h] : ''))];

  await goiApiCoThuLai(() => sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: tabName,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values },
  }), { choPhepThuLai: false }); // append không idempotent — xem chú thích ở goiApiCoThuLai()

  xoaCacheBang(tabName); // dòng vừa thêm phải xuất hiện ngay ở lần đọc kế tiếp, kể cả đọc qua cache
}

// Thêm NHIỀU dòng cùng lúc, gộp thành ĐÚNG 1 lượt gọi Sheets API — dùng khi 1 thao tác của người
// dùng cần ghi nhiều dòng cùng lúc (vd xác nhận 1 "Đơn hàng loạt" gồm nhiều đơn), tránh lặp lại đúng
// nguyên nhân đã gây vượt quota mà getManyByKeys/gopYeuCauTrung đang giải quyết ở phía ĐỌC — đây là
// bản tương ứng phía GHI.
async function appendRows(tabName, headers, rowObjects) {
  if (rowObjects.length === 0) return;
  const sheets = await getSheetsClient();
  const values = rowObjects.map(rowObject => headers.map(h => (rowObject[h] !== undefined ? rowObject[h] : '')));

  await goiApiCoThuLai(() => sheets.spreadsheets.values.append({
    spreadsheetId: SHEET_ID,
    range: tabName,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values },
  }), { choPhepThuLai: false }); // append không idempotent — xem chú thích ở goiApiCoThuLai()

  xoaCacheBang(tabName);
}

// Cập nhật một số ô của 1 dòng đã biết số dòng thật — chỉ ghi đúng cột cần đổi, không đụng cột khác
async function updateCells(tabName, headers, rowNumber, updates) {
  const sheets = await getSheetsClient();

  const data = Object.keys(updates).map(colName => {
    const idx = headers.indexOf(colName);
    if (idx === -1) {
      throw new Error(`Không tìm thấy cột '${colName}' trong tab '${tabName}'`);
    }
    return {
      range: `${tabName}!${colToLetter(idx)}${rowNumber}`,
      values: [[updates[colName]]],
    };
  });

  if (data.length === 0) return;

  await goiApiCoThuLai(() => sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: { valueInputOption: 'USER_ENTERED', data },
  }));

  xoaCacheBang(tabName); // đảm bảo lần đọc kế tiếp (kể cả qua cache) thấy đúng giá trị vừa ghi
}

// Bản tương ứng của updateCells nhưng cho NHIỀU dòng cùng lúc, gộp thành ĐÚNG 1 lượt gọi Sheets API —
// dùng khi 1 thao tác người dùng ảnh hưởng nhiều dòng cùng lúc (vd đổi tên/xoá cả 1 "Đơn hàng loạt"
// gồm nhiều đơn) thay vì gọi updateCells lặp lại cho từng dòng.
async function updateCellsManyRows(tabName, headers, danhSachCapNhat) {
  const sheets = await getSheetsClient();

  const data = [];
  for (const { rowNumber, updates } of danhSachCapNhat) {
    for (const colName of Object.keys(updates)) {
      const idx = headers.indexOf(colName);
      if (idx === -1) {
        throw new Error(`Không tìm thấy cột '${colName}' trong tab '${tabName}'`);
      }
      data.push({ range: `${tabName}!${colToLetter(idx)}${rowNumber}`, values: [[updates[colName]]] });
    }
  }
  if (data.length === 0) return;

  await goiApiCoThuLai(() => sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: { valueInputOption: 'USER_ENTERED', data },
  }));

  xoaCacheBang(tabName);
}

module.exports = {
  readTab, readTabCached, tuoiBanCache, getHeadersCached, appendRow, appendRows, updateCells, updateCellsManyRows,
  colToLetter, xoaCacheBang, docThatVaGhiCache, tomTatLoi, choPhepDungTamKhiLoi,
  // getSheetsClient/goiApiCoThuLai (bổ sung 21/09/2026, theo yêu cầu người dùng) — cho phép
  // services/sheetSellerService.js tái dùng ĐÚNG xác thực Google + cơ chế retry đã có ở đây, khi ghi
  // vào spreadsheet KHÁC (Sheet của Seller, không phải SHEET_ID cố định của file này).
  getSheetsClient, goiApiCoThuLai, TUY_CHON_DOC,
};
