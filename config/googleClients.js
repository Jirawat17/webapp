const { google } = require('googleapis');
const path = require('path');

const SERVICE_ACCOUNT_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.readonly', // đọc ảnh Drive cũ (driveService.js)
];

let cachedServiceAccountAuth = null;
let cachedDriveAuth = null;

// Dùng cho Google Sheets và đọc ảnh Drive cũ
async function getAuthClient() {
  if (cachedServiceAccountAuth) return cachedServiceAccountAuth;

  const keyPath = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH;
  if (!keyPath) throw new Error('Thiếu GOOGLE_SERVICE_ACCOUNT_KEY_PATH trong file .env');

  const auth = new google.auth.GoogleAuth({
    keyFile: path.resolve(keyPath),
    scopes: SERVICE_ACCOUNT_SCOPES,
  });

  cachedServiceAccountAuth = await auth.getClient();
  return cachedServiceAccountAuth;
}

// Dùng cho Drive backup — OAuth2 cá nhân (file thuộc quota của user, không phải service account)
function getDriveAuthClient() {
  if (cachedDriveAuth) return cachedDriveAuth;

  const { GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_DRIVE_REFRESH_TOKEN } = process.env;
  if (!GOOGLE_OAUTH_CLIENT_ID || !GOOGLE_OAUTH_CLIENT_SECRET || !GOOGLE_DRIVE_REFRESH_TOKEN) {
    throw new Error('Thiếu GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_DRIVE_REFRESH_TOKEN trong .env');
  }

  const client = new google.auth.OAuth2(GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET);
  client.setCredentials({ refresh_token: GOOGLE_DRIVE_REFRESH_TOKEN });
  cachedDriveAuth = client;
  return cachedDriveAuth;
}

module.exports = { getAuthClient, getDriveAuthClient };
