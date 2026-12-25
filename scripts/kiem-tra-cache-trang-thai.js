// Test bản trạng thái đơn giữ trong RAM (services/trangThaiDbService.js#layTatCa) trên CODE THẬT — DB tạm, Google Sheet giả, KHÔNG đụng data/.
// CÁCH CHẠY: node scripts/kiem-tra-cache-trang-thai.js [số đơn, mặc định 3000]
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const tam = fs.mkdtempSync(path.join(os.tmpdir(), 'test-cache-tt-'));
for (const k of ['SQLITE', 'CAI_DAT', 'CHI_PHI', 'DON_HANG_LOAT', 'ETSY', 'EXTERNAL', 'KICH_BAN', 'NHAT_KY', 'TAI_KHOAN', 'THU_VIEN'])
  process.env[`${k}_DB_PATH`] = path.join(tam, `${k}.db`);
Object.assign(process.env, { BACKUP_DIR: tam, NHA_MANG_PATH: path.join(tam, 'nm.json'), SERVER_LOG_PATH: path.join(tam, 'sv.log') });

const N = Number(process.argv[2]) || 3000;
const Database = require('better-sqlite3');
const sheets = require('../services/sheetsService');
const rows = Array.from({ length: N }, (_, i) => ({ STT_Key: `12LH${i + 1}`, MA_DON_HANG_ORDERID: String(4200000000 + i), TEN: `Khách ${i}`, TINH_TRANG: '' }));
const duLieu = { headers: Object.keys(rows[0]), rows };
sheets.readTabCached = async () => duLieu;
sheets.docThatVaGhiCache = async () => duLieu;
sheets.tuoiBanCache = () => 1000;

const tt = require('../services/trangThaiDbService');
const orderService = require('../services/orderService');
const ngoai = new Database(process.env.SQLITE_DB_PATH); // kết nối thứ 2 = script chạy riêng

// Bản RAM phải GIỐNG HỆT đọc thẳng DB bằng kết nối khác.
function khopDb(buoc) {
  const mongDoi = new Map(ngoai.prepare(`SELECT stt_key, ${tt.CAC_COT.join(', ')} FROM trang_thai_don`).all().map(({ stt_key, ...r }) => {
    for (const c of ['TRANG_THAI_XUONG', 'TRANG_THAI_PHOI', 'TRANG_THAI_VE_FILE']) if (r[c] === '') r[c] = tt.RONG_MAC_DINH[c];
    return [stt_key, r];
  }));
  const ram = tt.layTatCa();
  assert.strictEqual(ram.size, mongDoi.size, `${buoc}: số đơn`);
  for (const [k, r] of mongDoi) assert.deepStrictEqual({ ...ram.get(k) }, r, `${buoc}: đơn ${k}`);
  console.log('  đạt:', buoc);
}
const cot = (ma, c) => tt.layTatCa().get(ma)?.[c];

(async () => {
  khopDb('bảng rỗng');
  tt.ghiDeNhieu(rows.map((r, i) => [r.STT_Key, { XUONG: i % 2 ? 'HN' : 'BN', GHI_CHU_VE_FILE: `gc ${i}` }]));
  khopDb('ghi hàng loạt đơn mới');
  tt.ghiDe(' 12LH1 ', { TRANG_THAI_XUONG: 'Đã in mã' }, { nguoi: 'test' });
  khopDb('ghi 1 đơn (kèm các cột mốc tự ghi, mã có dấu cách)');
  tt.ghiCanhBaoTinhTrang([['12LH2', { CANH_BAO_TT_LOAI: 'HOLD' }]], true);
  khopDb('ghi cảnh báo tình trạng');
  tt.doiTenXuongHangLoat('HN', 'HN_MOI');
  assert.strictEqual(cot('12LH2', 'XUONG'), 'HN_MOI');
  khopDb('đổi tên Xưởng hàng loạt');

  // Giao dịch lỗi giữa chừng: cả đơn cũ lẫn đơn mới phải về như trước.
  assert.throws(() => tt.ghiDeNhieu([['12LH3', { GHI_CHU_VE_FILE: 'HỎNG' }], ['99MA1', { XUONG: 'BN' }], ['12LH4', null]]));
  assert.strictEqual(cot('12LH3', 'GHI_CHU_VE_FILE'), 'gc 2');
  assert.ok(!tt.layTatCa().has('99MA1'), 'đơn của giao dịch bị huỷ không được xuất hiện');
  khopDb('giao dịch bị huỷ (rollback)');

  ngoai.prepare(`UPDATE trang_thai_don SET GHI_CHU_VE_FILE = 'TỪ SCRIPT' WHERE stt_key = '12LH5'`).run();
  tt.ghiDe('12LH6', { GHI_CHU_VE_FILE: 'TỪ APP' });
  assert.strictEqual(cot('12LH5', 'GHI_CHU_VE_FILE'), 'TỪ SCRIPT');
  khopDb('script ngoài ghi DB xen với app ghi');

  // Qua orderService thật: ghi xong đọc lại phải thấy ngay (lỗi của bản "trả bản cũ" đã gỡ 25/12/2026).
  const user = { ten: 'test', vaiTro: 'superadmin' };
  await orderService.getAll();
  for (const giaTri of ['lần 1', 'lần 2', 'lần 3']) {
    await orderService.update('12LH7', { GHI_CHU_VE_FILE: giaTri }, user);
    assert.strictEqual((await orderService.getByKey('12LH7')).row.GHI_CHU_VE_FILE, giaTri);
  }
  const { rows: ds } = await orderService.getAll();
  const nhinThay = ds.find(r => r.STT_Key === '12LH8');
  nhinThay.GHI_CHU_VE_FILE = 'sửa trên bản sao';
  assert.strictEqual(cot('12LH8', 'GHI_CHU_VE_FILE'), 'gc 7', 'sửa dòng getAll() trả về không được dính vào bản RAM');
  khopDb('orderService: ghi xong đọc lại thấy ngay, bản RAM không bị sửa ké');

  // Tốc độ: sau 1 lượt ghi không được đọc lại cả bảng.
  const doMs = f => { const t = performance.now(); f(); return performance.now() - t; };
  tt.doiTenXuongHangLoat('không có', 'x'); // buộc đọc cả bảng
  const caBang = doMs(() => tt.layTatCa());
  tt.ghiDe('12LH9', { GHI_CHU_VE_FILE: 'x' });
  const motDon = doMs(() => tt.layTatCa());
  console.log(`  ${N} đơn: đọc cả bảng ${caBang.toFixed(1)}ms, sau khi ghi 1 đơn ${motDon.toFixed(2)}ms`);
  assert.ok(motDon < caBang / 5, 'ghi 1 đơn mà vẫn đọc lại cả bảng');
  console.log('TẤT CẢ ĐẠT');
  process.exit(0);
})().catch(err => { console.error('LỖI:', err); process.exit(1); });
