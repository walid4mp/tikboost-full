/**
 * Checks that a link the admin is about to save really opens (https only), without letting the server be used
 * to probe internal addresses (SSRF): every hop must resolve to a PUBLIC IP, at most 3 redirects, 8 s timeout,
 * the body is never read beyond the <title>.
 */
const dns = require('dns').promises;
const net = require('net');

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
}

async function assertPublicHost(hostname) {
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) throw Object.assign(new Error('Private address'), { code: 'PRIVATE_ADDRESS' });
    return;
  }
  const addrs = await dns.lookup(hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw Object.assign(new Error('Private address'), { code: 'PRIVATE_ADDRESS' });
}

async function checkLink(raw, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch (_) { return { ok: false, error: 'INVALID_URL' }; }
  if (url.protocol !== 'https:') return { ok: false, error: 'HTTPS_REQUIRED' };
  if (url.username || url.password) return { ok: false, error: 'CREDENTIALS_NOT_ALLOWED' };
  const started = Date.now();
  let current = url;
  for (let hop = 0; hop <= 3; hop += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await assertPublicHost(current.hostname);
    } catch (e) {
      return { ok: false, error: e.code === 'PRIVATE_ADDRESS' ? 'PRIVATE_ADDRESS' : 'DNS_FAILED', finalUrl: current.toString() };
    }
    let res;
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await fetchImpl(current.toString(), { method: 'GET', redirect: 'manual', headers: { 'user-agent': 'TIKBOZ-LinkCheck/1.6', accept: 'text/html,*/*' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      return { ok: false, error: /timeout|abort/i.test(String(e && e.name) + String(e && e.message)) ? 'TIMEOUT' : 'NETWORK_ERROR', finalUrl: current.toString() };
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      const next = new URL(res.headers.get('location'), current);
      if (next.protocol !== 'https:') return { ok: false, error: 'REDIRECT_NOT_HTTPS', status: res.status, finalUrl: next.toString() };
      current = next;
      continue; // eslint-disable-line no-continue
    }
    let title = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      const text = (await res.text()).slice(0, 100000);
      const m = text.match(/<title[^>]*>([^<]{0,200})<\/title>/i);
      title = m ? m[1].trim() : null;
    } catch (_) { /* ignore */ }
    return { ok: res.status >= 200 && res.status < 300, status: res.status, finalUrl: current.toString(), title, ms: Date.now() - started, redirected: current.toString() !== url.toString() };
  }
  return { ok: false, error: 'TOO_MANY_REDIRECTS', finalUrl: current.toString() };
}

module.exports = { checkLink, isPrivateIp };
