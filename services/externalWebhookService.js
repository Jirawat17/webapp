const https = require('https');
const http = require('http');

// Gửi webhook đến URL của team khách hàng khi trạng thái đơn EXT thay đổi.
// Fire-and-forget: retry tối đa 3 lần (5s, 30s, 60s). Lỗi sau 3 lần chỉ log warn.
function guiWebhookNeuCanDo(sttKey, trangThai) {
  try {
    const url = require('./externalOrderDbService').layWebhookUrlCuaDon(sttKey);
    if (!url) return;
    const payload = JSON.stringify({ sttKey, trangThai, timestamp: new Date().toISOString() });
    _retry(url, payload, [5000, 30000, 60000]);
  } catch {}
}

function _retry(url, payload, delays) {
  _post(url, payload).catch(err => {
    if (!delays.length) { console.warn(`[Webhook] Hết lần thử: ${url} — ${err.message}`); return; }
    const [wait, ...rest] = delays;
    setTimeout(() => _retry(url, payload, rest), wait);
  });
}

const net = require('net');
// Chặn SSRF: loopback, link-local, RFC-1918, metadata endpoint
function _laNoiBoKhong(hostname) {
  if (/^localhost$/i.test(hostname)) return true;
  if (net.isIPv4(hostname)) {
    const p = hostname.split('.').map(Number);
    return (p[0] === 127) ||
           (p[0] === 10) ||
           (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
           (p[0] === 192 && p[1] === 168) ||
           (p[0] === 169 && p[1] === 254);
  }
  if (net.isIPv6(hostname)) return /^::1$|^fe80:/i.test(hostname);
  return false;
}

function _post(url, payload) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch { return reject(new Error('URL không hợp lệ')); }
    if (_laNoiBoKhong(parsed.hostname)) return reject(new Error('Webhook URL không được trỏ đến địa chỉ nội bộ'));
    const isHttps = parsed.protocol === 'https:';
    const opts = {
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'User-Agent': 'XuongTheu-Webhook/1.0',
      },
      timeout: 10000,
    };
    const req = (isHttps ? https : http).request(opts, res => {
      res.resume();
      res.statusCode < 500 ? resolve(res.statusCode) : reject(new Error(`HTTP ${res.statusCode}`));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.write(payload);
    req.end();
  });
}

module.exports = { guiWebhookNeuCanDo };
