// Backup toàn bộ SQLite DB lên Google Drive mỗi 2 tiếng.
// Drive tự giữ version history — mỗi lần upload là 1 phiên bản mới.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const fs = require('fs');
const { google } = require('googleapis');
const Database = require('better-sqlite3');
const { getDriveAuthClient } = require('../config/googleClients');

const DRIVE_FOLDER_ID = process.env.DRIVE_CREDENTIALS_FOLDER_ID;
const DATA_DIR = path.join(__dirname, '..', 'data');

// Lấy map { tên file → Drive file ID } trong folder (1 lần per backup run)
async function layBanDoFileId(drive) {
  const res = await drive.files.list({
    q: `'${DRIVE_FOLDER_ID}' in parents and trashed=false`,
    fields: 'files(id,name)',
    spaces: 'drive',
    pageSize: 200,
  });
  return new Map((res.data.files || []).map(f => [f.name, f.id]));
}

async function uploadMotFile(drive, banDo, filePath) {
  const tenFile = path.basename(filePath);
  const tmpPath = `${filePath}.drive-tmp`;

  // db.backup() = SQLite Online Backup API: snapshot nhất quán dù DB đang ở WAL mode và đang được ghi
  // (fs.createReadStream trực tiếp trên .db sẽ bắt snapshot thiếu WAL → restore bị thiếu dữ liệu)
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(tmpPath);
  } catch (err) {
    db.close();
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); // dọn file tạm nếu backup lỗi giữa chừng
    throw err;
  }
  db.close();

  try {
    const media = { mimeType: 'application/octet-stream', body: fs.createReadStream(tmpPath) };
    if (banDo.has(tenFile)) {
      await drive.files.update({ fileId: banDo.get(tenFile), media, fields: 'id' });
    } else {
      const r = await drive.files.create({
        requestBody: { name: tenFile, parents: [DRIVE_FOLDER_ID] },
        media,
        fields: 'id',
      });
      banDo.set(tenFile, r.data.id);
    }
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
}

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
    return;
  }

  const drive = google.drive({ version: 'v3', auth });
  const banDo = await layBanDoFileId(drive);

  let ok = 0;
  const loi = [];
  for (const fp of dbFiles) {
    try {
      await uploadMotFile(drive, banDo, fp);
      ok++;
    } catch (err) {
      loi.push(`${path.basename(fp)}: ${err.message}`);
    }
  }

  if (ok > 0) console.log(`[backup-drive] ✅ ${ok}/${dbFiles.length} file DB`);
  if (loi.length > 0) console.error('[backup-drive] ❌', loi.join(' | '));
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
