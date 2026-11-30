const crypto = require('crypto');
const etsyDb = require('./etsyDbService');

const BASE_URL = 'https://openapi.etsy.com/v3';
const TOKEN_URL = 'https://api.etsy.com/v3/public/oauth/token';
const AUTH_URL = 'https://www.etsy.com/oauth/connect';

function getKeystring() {
  return process.env.ETSY_KEYSTRING || '';
}
function getCallbackUrl() {
  const base = process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;
  return `${base}/api/etsy/auth/callback`;
}

// PKCE
function taoUrlDangKy() {
  if (!getKeystring()) throw new Error('Chưa cấu hình ETSY_KEYSTRING trong .env');
  const state = crypto.randomBytes(16).toString('hex');
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

  etsyDb.luuPkceState(state, verifier);

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: getKeystring(),
    redirect_uri: getCallbackUrl(),
    scope: 'transactions_r listings_r shops_r',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `${AUTH_URL}?${params}`;
}

async function doiCodeLayToken(code, state) {
  const verifier = etsyDb.layVaXoaPkceState(state);
  if (!verifier) throw new Error('OAuth state không hợp lệ hoặc đã hết hạn');

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: getKeystring(),
      redirect_uri: getCallbackUrl(),
      code,
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new Error(`Etsy token: ${await res.text()}`);
  const data = await res.json();

  // Lấy shop_id: users/me trả user_id, sau đó dùng user_id để tìm shop
  let shopId = '';
  try {
    const me = await fetch(`${BASE_URL}/application/users/me`, {
      signal: AbortSignal.timeout(15000),
      headers: { 'x-api-key': getKeystring(), 'Authorization': `Bearer ${data.access_token}` },
    });
    if (me.ok) {
      const u = await me.json();
      const userId = u.user_id;
      // Etsy users/me không trả shop_id — phải gọi thêm endpoint shops
      if (userId) {
        const shops = await fetch(`${BASE_URL}/application/users/${userId}/shops`, {
          signal: AbortSignal.timeout(15000),
          headers: { 'x-api-key': getKeystring(), 'Authorization': `Bearer ${data.access_token}` },
        });
        if (shops.ok) {
          const sh = await shops.json();
          shopId = String(sh[0]?.shop_id || sh.shop_id || '');
        }
      }
    }
  } catch (e) { console.error('[Etsy] Lỗi lấy shop_id:', e.message); }

  etsyDb.luuToken({
    shop_id: shopId,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
    scope: data.scope || '',
  });
  return { shop_id: shopId, scope: data.scope || '' };
}

let _refreshPromise = null;
async function lamMoiToken() {
  // Dedup: nhiều caller đồng thời dùng chung 1 promise để tránh gửi nhiều refresh request
  if (!_refreshPromise) {
    _refreshPromise = _doRefresh().finally(() => { _refreshPromise = null; });
  }
  return _refreshPromise;
}
async function _doRefresh() {
  const token = etsyDb.layToken();
  if (!token?.refresh_token) throw new Error('Chưa có Etsy token — cần authorize trước');

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: getKeystring(),
      refresh_token: token.refresh_token,
    }),
  });
  if (!res.ok) throw new Error(`Etsy refresh: ${await res.text()}`);
  const data = await res.json();

  etsyDb.luuToken({
    ...token,
    access_token: data.access_token,
    refresh_token: data.refresh_token || token.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
  });
  return data.access_token;
}

async function layAccessToken() {
  const token = etsyDb.layToken();
  if (!token) throw new Error('Chưa authorize Etsy');
  // Làm mới sớm 5 phút trước khi hết hạn
  if (token.expires_at < Math.floor(Date.now() / 1000) + 300) return lamMoiToken();
  return token.access_token;
}

async function goiEtsy(path, opts = {}) {
  const accessToken = await layAccessToken();
  const url = path.startsWith('http') ? path : `${BASE_URL}${path}`;
  const res = await fetch(url, {
    ...opts,
    signal: AbortSignal.timeout(30000),
    headers: {
      'x-api-key': getKeystring(),
      'Authorization': `Bearer ${accessToken}`,
      ...(opts.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`Etsy API ${path} ${res.status}: ${await res.text()}`);
  return res.json();
}

const MAX_PAGES = 50; // 50 × 100 = 5000 items tối đa mỗi lần sync

async function layDonHangMoi(sinceTs) {
  const token = etsyDb.layToken();
  if (!token?.shop_id) return [];
  const all = [];
  let offset = 0;
  for (let p = 0; p < MAX_PAGES; p++) {
    const params = new URLSearchParams({ limit: '100', offset: String(offset), sort_on: 'created', sort_order: 'desc' });
    if (sinceTs) params.set('min_created', String(sinceTs));
    const data = await goiEtsy(`/application/shops/${token.shop_id}/receipts?${params}`);
    const page = data.results || [];
    all.push(...page);
    if (page.length < 100) break;
    offset += 100;
  }
  return all;
}

async function laySanPhamDangBan() {
  const token = etsyDb.layToken();
  if (!token?.shop_id) return [];
  const all = [];
  let offset = 0;
  for (let p = 0; p < MAX_PAGES; p++) {
    const data = await goiEtsy(`/application/shops/${token.shop_id}/listings/active?limit=100&offset=${offset}`);
    const page = data.results || [];
    all.push(...page);
    if (page.length < 100) break;
    offset += 100;
  }
  return all;
}

module.exports = { taoUrlDangKy, doiCodeLayToken, layDonHangMoi, laySanPhamDangBan };
