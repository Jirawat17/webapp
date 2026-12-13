// Backup toàn bộ SQLite DB lên Google Drive mỗi 2 tiếng.
// Mỗi lần backup tạo file MỚI có timestamp (trang_thai_don-20261213-1500.db),
// sau đó xoay vòng: giữ SO_BAN_GIU_TREN_DRIVE bản mới nhất mỗi file, xóa cũ hơn.
// File cũ không có timestamp (từ trước khi đổi) tự động xóa khi đã có bản mới.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const fs = require('fs');
const { google } = require('googleapis');
const Database = require('better-sqlite3');
const { getDriveAuthClient } = require('../config/googleClients');

const DRIVE_FOLDER_ID = process.env.DRIVE_CREDENTIALS_FOLDER_ID;
const DATA_DIR = path.join(__dirname, '..', 'data');
const SO_BAN_GIU_TREN_DRIVE = 3;

function taoMocThoi() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}

async function layDsFile(drive) {
  const res = await drive.files.list({
    q: `'${DRIVE_FOLDER_ID}' in parents and trashed=false`,
    fields: 'files(id,name)',
    spaces: 'drive',
    pageSize: 500,
  });
  return res.data.files || [];
}

async function uploadMotFile(drive, filePath, moc) {
  const tenGoc = path.basename(filePath);
  const tenMoi = `${tenGoc.replace(/\.db$/, '')}-${moc}.db`;
  const tmpPath = `${filePath}.drive-tmp`;

  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(tmpPath);
  } catch (err) {
    db.close();
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    throw err;
  }
  db.close();

  try {
    await drive.files.create({
      requestBody: { name: tenMoi, parents: [DRIVE_FOLDER_ID] },
      media: { mimeType: 'application/octet-stream', body: fs.createReadStream(tmpPath) },
      fields: 'id',
    });
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
}

// Giữ SO_BAN_GIU_TREN_DRIVE bản mới nhất mỗi file; xóa cũ hơn + file không có timestamp (từ phiên bản cũ).
async function xoayVong(drive, dsFile, tenGocFiles) {
  for (const tenFile of tenGocFiles) {
    const prefix = tenFile.replace(/\.db$/, '') + '-';
    const banMoi = dsFile
      .filter(f => f.name.startsWith(prefix) && f.name.endsWith('.db'))
      .sort((a, b) => b.name.localeCompare(a.name)); // mới nhất trước

    if (banMoi.length > 0) {
      // Xóa file không timestamp (từ trước khi đổi chiến lược)
      for (const f of dsFile.filter(f => f.name === tenFile)) {
        try { await drive.files.delete({ fileId: f.id }); } catch (e) {
          console.error(`[backup-drive] Lỗi xóa file cũ ${f.name}:`, e.message);
        }
      }
    }

    for (const f of banMoi.slice(SO_BAN_GIU_TREN_DRIVE)) {
      try { await drive.files.delete({ fileId: f.id }); } catch (e) {
        console.error(`[backup-drive] Lỗi xóa phiên bản cũ ${f.name}:`, e.message);
      }
    }
  }
}

let _lucCanhBaoDrive = 0;
async function chayBackupDrive() {
  if (!DRIVE_FOLDER_ID) {
    console.error('[backup-drive] Chưa set DRIVE_CREDENTIALS_FOLDER_ID');
    return;
  }

  const dbFiles = fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.db'))
    .map(f => path.join(DATA_DIR, f));

  if (dbFiles.length === 0) return;

  let auth;
  try {
    auth = getDriveAuthClient();
  } catch (err) {
    console.error('[backup-drive] Lỗi xác thực:', err.message);
    guiCanhBao(`🔴 <b>Backup Drive lỗi xác thực</b>: ${err.message}`);
    return;
  }

  const drive = google.drive({ version: 'v3', auth });
  const moc = taoMocThoi();

  let ok = 0;
  const loi = [];
  for (const fp of dbFiles) {
    try {
      await uploadMotFile(drive, fp, moc);
      ok++;
    } catch (err) {
      loi.push(`${path.basename(fp)}: ${err.message}`);
    }
  }

  if (ok > 0) console.log(`[backup-drive] ✅ ${ok}/${dbFiles.length} file DB`);
  if (loi.length > 0) console.error('[backup-drive] ❌', loi.join(' | '));

  // Xoay vòng: chỉ giữ SO_BAN_GIU_TREN_DRIVE bản mới nhất
  try {
    const dsFile = await layDsFile(drive);
    await xoayVong(drive, dsFile, dbFiles.map(fp => path.basename(fp)));
  } catch (err) {
    console.error('[backup-drive] Lỗi xoay vòng phiên bản cũ:', err.message);
  }

  if (loi.length > 0) {
    guiCanhBao(`🔴 <b>Backup Drive lỗi</b>: ${loi.length}/${dbFiles.length} file thất bại — xem log server.`);
  }
}

function guiCanhBao(tin) {
  if (Date.now() - _lucCanhBaoDrive < 3600000) return; // cooldown 1 giờ
  _lucCanhBaoDrive = Date.now();
  try { require('./vanHanhService').guiTinVanHanh(tin); } catch (e) {}
}

function batDauLichBackupDrive() {
  const cron = require('node-cron');
  cron.schedule('0 */2 * * *', () => {
    console.log('[backup-drive] Bắt đầu backup DB → Google Drive...');
    chayBackupDrive().catch(err => console.error('[backup-drive] Lỗi:', err.message));
  }, { recoverMissedExecutions: true });
  console.log('[backup-drive] Đặt lịch backup DB → Drive mỗi 2 tiếng (vào giờ chẵn)');
}

module.exports = { batDauLichBackupDrive, chayBackupDrive };
