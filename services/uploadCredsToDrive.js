// One-time script: backup .env và service-account.json lên Google Drive.
// Chạy trên VPS (từ thư mục project):
//   docker compose run --rm -v "$(pwd)/.env:/app/.env.backup:ro" webapp node services/uploadCredsToDrive.js
// Lần sau chạy lại sẽ ghi đè (Drive giữ version history tự động).
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const fs = require('fs');
const { google } = require('googleapis');
const { getDriveAuthClient } = require('../config/googleClients');

const DRIVE_FOLDER_ID = process.env.DRIVE_CREDENTIALS_FOLDER_ID;
const BASE = path.join(__dirname, '..');

// Tìm file theo tên trong folder (trả về { id, name } hoặc null)
async function timFile(drive, tenFile) {
  const res = await drive.files.list({
    q: `name='${tenFile}' and '${DRIVE_FOLDER_ID}' in parents and trashed=false`,
    fields: 'files(id,name)',
    spaces: 'drive',
  });
  return (res.data.files || [])[0] || null;
}

async function uploadFile(drive, tenFile, noiDung, mimeType) {
  const media = { mimeType, body: noiDung };
  const fileHienCo = await timFile(drive, tenFile);

  if (fileHienCo) {
    await drive.files.update({ fileId: fileHienCo.id, media, fields: 'id' });
    return 'cập nhật (Drive giữ version history)';
  }
  await drive.files.create({
    requestBody: { name: tenFile, parents: [DRIVE_FOLDER_ID] },
    media,
    fields: 'id',
  });
  return 'tạo mới';
}

async function main() {
  if (!DRIVE_FOLDER_ID) {
    console.error('❌ Chưa set DRIVE_CREDENTIALS_FOLDER_ID trong .env');
    process.exit(1);
  }

  const envPath = path.join(BASE, '.env.backup');
  const saPath = path.join(BASE, 'service-account.json');

  if (!fs.existsSync(envPath)) {
    console.error('❌ Không tìm thấy .env.backup\n   Cần mount khi chạy:\n   docker compose run --rm -v "$(pwd)/.env:/app/.env.backup:ro" webapp node services/uploadCredsToDrive.js');
    process.exit(1);
  }
  if (!fs.existsSync(saPath)) {
    console.error('❌ Không tìm thấy /app/service-account.json trong container');
    process.exit(1);
  }

  console.log('⏳ Kết nối Google Drive...');
  const auth = getDriveAuthClient();
  const drive = google.drive({ version: 'v3', auth });

  const r1 = await uploadFile(drive, '.env', fs.readFileSync(envPath, 'utf8'), 'text/plain');
  console.log(`✅ .env — ${r1}`);

  const r2 = await uploadFile(drive, 'service-account.json', fs.readFileSync(saPath, 'utf8'), 'application/json');
  console.log(`✅ service-account.json — ${r2}`);

  console.log(`\n✅ Xong! ${new Date().toISOString()}`);
}

main().catch(err => {
  console.error('❌ Lỗi:', err.message);
  process.exit(1);
});
