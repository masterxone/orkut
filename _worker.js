#!/usr/bin/env node

const MAX_REQUESTS = 150;
const WINDOW_MS = 15 * 1000;
const CACHE_TTL_MS = 15 * 1000;
const BLOCK_DURATION_MS = 5 * 60 * 1000;

const mutasiCache = {};
const inFlightRequests = {};
const requestCounts = {};
const blockedIPs = {};

const EXTERNAL_API_URL = "https://app.orderkuota.com:443/api/v2/get";
const EXTERNAL_LOGIN_URL = "https://app.orderkuota.com:443/api/v2/login";
const EXTERNAL_API_HEADERS = {
  "Content-Type": "application/x-www-form-urlencoded",
  "Accept-Encoding": "gzip",
  "User-Agent": "okhttp/4.12.0"
};

const APP_REG_ID = "cBSh2sQfTYijaiEFwJVn0j:APA91bHGtsVACRZKT9gykfsB1jpWselIyEpPlbKqNHz_Qvpqvq8DO9a8SiBndgaQ7C_3xgAktQ_6AIyAOS4NKB964vZzqVjSZ5JGtTQLN88naiTfhUaQhms";
const APP_VERSION_CODE = "250711";
const APP_VERSION_NAME = "25.07.11";

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function getClientIP(request) {
  return request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for") ||
    "unknown";
}

function checkRateLimit(ip) {
  const now = Date.now();
  if (blockedIPs[ip] && blockedIPs[ip] > now) {
    const timeLeftSeconds = Math.ceil((blockedIPs[ip] - now) / 1000);
    return { blocked: true, timeLeft: timeLeftSeconds };
  }
  if (blockedIPs[ip]) delete blockedIPs[ip];
  const windowStart = now - WINDOW_MS;
  requestCounts[ip] = (requestCounts[ip] || []).filter(t => t > windowStart);
  requestCounts[ip].push(now);
  if (requestCounts[ip].length > MAX_REQUESTS) {
    blockedIPs[ip] = now + BLOCK_DURATION_MS;
    return { blocked: true, timeLeft: 300 };
  }
  return { blocked: false };
}

function crc16(str) {
  let c = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    c ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
    }
  }
  return c.toString(16).toUpperCase().padStart(4, '0');
}

function buildQrisString(amount, baseString) {
  if (!baseString) return null;
  try {
    const a = Math.floor(amount).toString();
    const field = '54' + String(a.length).padStart(2, '0') + a;
    const stripped = baseString.replace(/6304.{4}$/, '');
    const raw = stripped + field + '6304';
    return raw + crc16(raw);
  } catch {
    return null;
  }
}

function qrisImageUrl(str) {
  return `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(str)}&ecc=H&qzone=2&color=000000&bgcolor=ffffff&format=png`;
}

async function fetchExternalMutasi(username, token) {
  const userId = token.split(":")[0];
  const MUTASI_URL = `https://app.orderkuota.com/api/v2/qris/mutasi/${userId}`;

  const DATA1 = `app_reg_id=${APP_REG_ID}&phone_android_version=15&app_version_code=${APP_VERSION_CODE}&phone_uuid=cBSh2sQfTYijaiEFwJVn0j&auth_username=${encodeURIComponent(username)}&requests[1]=qris_menu&auth_token=${encodeURIComponent(token)}&app_version_name=${APP_VERSION_NAME}&ui_mode=light&requests[0]=account&phone_model=2312DRA50G`;

  const res1 = await fetch(EXTERNAL_API_URL, {
    method: "POST",
    headers: EXTERNAL_API_HEADERS,
    body: DATA1
  });
  await res1.text();

  const DATA2 = `app_reg_id=${APP_REG_ID}&phone_uuid=cBSh2sQfTYijaiEFwJVn0j&phone_model=2312DRA50G&requests[qris_history][keterangan]=&requests[qris_history][jumlah]=&request_time=${Date.now()}&phone_android_version=15&app_version_code=250811&auth_username=${encodeURIComponent(username)}&requests[qris_history][page]=1&auth_token=${encodeURIComponent(token)}&app_version_name=25.08.11&ui_mode=light&requests[0]=account&requests[qris_history][dari_tanggal]=&requests[qris_history][ke_tanggal]=`;

  const res2 = await fetch(MUTASI_URL, {
    method: "POST",
    headers: EXTERNAL_API_HEADERS,
    body: DATA2
  });

  const result2 = await res2.json();

  if (!result2?.success) {
    throw new Error(result2?.message || "Gagal mengambil data mutasi!");
  }

  const raw = result2?.qris_history?.results || [];
  return raw.filter(item => item.brand?.name !== "Orderkuota" && item.status !== "OUT");
}

async function handleLogin(request) {
  const ip = getClientIP(request);
  const rl = checkRateLimit(ip);
  if (rl.blocked) {
    return jsonResponse({ success: false, message: `Terlalu banyak request. IP Anda diblokir sementara. Silakan coba lagi dalam ${rl.timeLeft} detik.`, ip }, 429);
  }

  const formData = await request.formData();
  const username = formData.get("username");
  const password = formData.get("password");

  if (!username || !password) {
    return jsonResponse({ success: false, message: "Username dan password diperlukan!" }, 400);
  }

  const payload = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}&app_reg_id=${APP_REG_ID}&app_version_code=${APP_VERSION_CODE}&app_version_name=${APP_VERSION_NAME}`;

  try {
    const res = await fetch(EXTERNAL_LOGIN_URL, { method: "POST", headers: EXTERNAL_API_HEADERS, body: payload });
    const data = await res.json();
    return jsonResponse(data);
  } catch (error) {
    return jsonResponse({ success: false, message: `Login error: ${error.message}` }, 500);
  }
}

async function handleVerifyOtp(request) {
  const ip = getClientIP(request);
  const rl = checkRateLimit(ip);
  if (rl.blocked) {
    return jsonResponse({ success: false, message: `Terlalu banyak request. IP Anda diblokir sementara. Silakan coba lagi dalam ${rl.timeLeft} detik.`, ip }, 429);
  }

  const formData = await request.formData();
  const username = formData.get("username");
  const otp = formData.get("otp");

  if (!username || !otp) {
    return jsonResponse({ success: false, message: "Username dan OTP diperlukan!" }, 400);
  }

  const payload = `username=${encodeURIComponent(username)}&password=${encodeURIComponent(otp)}&app_reg_id=${APP_REG_ID}&app_version_code=${APP_VERSION_CODE}&app_version_name=${APP_VERSION_NAME}`;

  try {
    const res = await fetch(EXTERNAL_LOGIN_URL, { method: "POST", headers: EXTERNAL_API_HEADERS, body: payload });
    const data = await res.json();
    return jsonResponse(data);
  } catch (error) {
    return jsonResponse({ success: false, message: `OTP error: ${error.message}` }, 500);
  }
}

async function handleGenerateQris(request) {
  const ip = getClientIP(request);
  const rl = checkRateLimit(ip);
  if (rl.blocked) {
    return jsonResponse({ success: false, message: `Terlalu banyak request. IP Anda diblokir sementara. Silakan coba lagi dalam ${rl.timeLeft} detik.`, ip }, 429);
  }

  const body = await request.json();
  const { amount, static_qr } = body;
  if (!amount || !static_qr) {
    return jsonResponse({ success: false, message: 'amount dan static_qr wajib diisi!' }, 400);
  }

  const qrisString = buildQrisString(amount, static_qr);
  if (!qrisString) {
    return jsonResponse({ success: false, message: 'Gagal generate QRIS.' }, 400);
  }

  return jsonResponse({
    success: true,
    amount: Math.floor(amount),
    qris_string: qrisString,
    qr_url: qrisImageUrl(qrisString),
  });
}

async function handleMutasi(request) {
  const ip = getClientIP(request);
  const rl = checkRateLimit(ip);
  if (rl.blocked) {
    return jsonResponse({ success: false, message: `Terlalu banyak request. IP Anda diblokir sementara. Silakan coba lagi dalam ${rl.timeLeft} detik.`, ip }, 429);
  }

  const formData = await request.formData();
  const username = formData.get("username");
  const token = formData.get("token");

  if (!username || !token) {
    return jsonResponse({ success: false, message: "Username dan token diperlukan!" }, 400);
  }

  const cacheKey = `${username}:${token}`;
  const now = Date.now();
  const cacheEntry = mutasiCache[cacheKey];

  if (cacheEntry && (now - cacheEntry.timestamp) < CACHE_TTL_MS) {
    return jsonResponse({
      success: true,
      results: cacheEntry.data,
      source: "cache",
      cached_at: new Date(cacheEntry.timestamp).toISOString(),
    });
  }

  if (inFlightRequests[cacheKey]) {
    try {
      const freshData = await inFlightRequests[cacheKey];
      return jsonResponse({
        success: true,
        results: freshData,
        source: "locked_wait_success",
        cached_at: new Date(mutasiCache[cacheKey].timestamp).toISOString(),
      });
    } catch (_) {}
  }

  const apiCallPromise = (async () => {
    try {
      const data = await fetchExternalMutasi(username, token);
      mutasiCache[cacheKey] = { data, timestamp: Date.now() };
      return data;
    } finally {
      delete inFlightRequests[cacheKey];
    }
  })();

  inFlightRequests[cacheKey] = apiCallPromise;

  try {
    const freshData = await apiCallPromise;
    return jsonResponse({
      success: true,
      results: freshData,
      source: "external_api",
      cached_at: new Date(mutasiCache[cacheKey].timestamp).toISOString(),
    });
  } catch (error) {
    if (cacheEntry) {
      return jsonResponse({
        success: true,
        results: cacheEntry.data,
        source: "stale_cache_fallback",
        message: "Gagal memperbarui data dari API eksternal, mengembalikan data cache lama.",
        cached_at: new Date(cacheEntry.timestamp).toISOString(),
      });
    }
    return jsonResponse({ success: false, message: `Internal server error: ${error.message}` }, 500);
  }
}

// --- DATABASE BINDING HELPERS ---
async function getDb(env) {
  if (env && env.ORKUT_DB) {
    try {
      const data = await env.ORKUT_DB.get("database");
      return JSON.parse(data || "{}");
    } catch (_) {}
  }
  if (!globalThis.ORKUT_MEM_DB) {
    globalThis.ORKUT_MEM_DB = { API_KEYS: {} };
  }
  return globalThis.ORKUT_MEM_DB;
}

async function saveDb(env, dbData) {
  if (env && env.ORKUT_DB) {
    try {
      await env.ORKUT_DB.put("database", JSON.stringify(dbData));
      return;
    } catch (_) {}
  }
  globalThis.ORKUT_MEM_DB = dbData;
}

// --- API KEY VALIDATOR FOR ROUTE PROTECTION ---
async function validateApiKey(request, env) {
  if (checkAdminAuth(request)) {
    return { valid: true, isAdmin: true };
  }
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return { valid: false, message: "Missing X-API-Key header" };
  }

  const db = await getDb(env);
  const keyInfo = db.API_KEYS ? db.API_KEYS[apiKey] : null;

  if (!keyInfo) {
    return { valid: false, message: "Invalid API Key" };
  }

  if (keyInfo.status !== "ACTIVE") {
    return { valid: false, message: "API Key status is inactive" };
  }

  if (keyInfo.expiresAt && keyInfo.expiresAt < Date.now()) {
    return { valid: false, message: "API Key has expired" };
  }

  // Whitelist IP Check (jika IP di-set dan bukan *)
  if (keyInfo.ip && keyInfo.ip !== "*") {
    const clientIp = getClientIP(request);
    if (clientIp !== keyInfo.ip) {
      return { valid: false, message: `IP Address ${clientIp} not whitelisted for this API Key` };
    }
  }

  return { valid: true, keyInfo, apiKey };
}

// --- ADMIN HANDLERS (Protected by Admin Secret) ---
const ADMIN_SECRET = "OrkutAdminSecretKey123!";

function checkAdminAuth(request) {
  const auth = request.headers.get("X-Admin-Secret");
  return auth === ADMIN_SECRET;
}

async function handleCreateKey(request, env) {
  if (!checkAdminAuth(request)) {
    return jsonResponse({ success: false, message: "Unauthorized Admin Access" }, 401);
  }

  try {
    const body = await request.json();
    const { userId, ip, durationDays } = body;
    if (!durationDays) {
      return jsonResponse({ success: false, message: "Missing durationDays parameter" }, 400);
    }

    const apiKey = 'orkut_' + crypto.randomUUID().replace(/-/g, '').substring(0, 16);
    const db = await getDb(env);
    db.API_KEYS = db.API_KEYS || {};

    const now = Date.now();
    db.API_KEYS[apiKey] = {
      userId: userId || "unknown",
      ip: ip || "*",
      expiresAt: now + parseInt(durationDays, 10) * 24 * 60 * 60 * 1000,
      status: "ACTIVE",
      createdAt: now
    };

    await saveDb(env, db);
    return jsonResponse({ success: true, apiKey, keyInfo: db.API_KEYS[apiKey] });
  } catch (e) {
    return jsonResponse({ success: false, message: e.message }, 500);
  }
}

async function handleRenewKey(request, env) {
  if (!checkAdminAuth(request)) {
    return jsonResponse({ success: false, message: "Unauthorized Admin Access" }, 401);
  }

  try {
    const body = await request.json();
    const { apiKey, durationDays } = body;
    if (!apiKey || !durationDays) {
      return jsonResponse({ success: false, message: "Missing apiKey or durationDays parameters" }, 400);
    }

    const db = await getDb(env);
    if (!db.API_KEYS || !db.API_KEYS[apiKey]) {
      return jsonResponse({ success: false, message: "API Key not found" }, 404);
    }

    const now = Date.now();
    const currentExp = db.API_KEYS[apiKey].expiresAt || now;
    const baseExp = currentExp > now ? currentExp : now;

    db.API_KEYS[apiKey].expiresAt = baseExp + parseInt(durationDays, 10) * 24 * 60 * 60 * 1000;
    db.API_KEYS[apiKey].status = "ACTIVE";

    await saveDb(env, db);
    return jsonResponse({ success: true, apiKey, keyInfo: db.API_KEYS[apiKey] });
  } catch (e) {
    return jsonResponse({ success: false, message: e.message }, 500);
  }
}

async function handleUpdateKeyIp(request, env) {
  if (!checkAdminAuth(request)) {
    return jsonResponse({ success: false, message: "Unauthorized Admin Access" }, 401);
  }

  try {
    const body = await request.json();
    const { apiKey, ip } = body;
    if (!apiKey || ip === undefined) {
      return jsonResponse({ success: false, message: "Missing apiKey or ip parameters" }, 400);
    }

    const db = await getDb(env);
    if (!db.API_KEYS || !db.API_KEYS[apiKey]) {
      return jsonResponse({ success: false, message: "API Key not found" }, 404);
    }

    db.API_KEYS[apiKey].ip = ip || "*";

    await saveDb(env, db);
    return jsonResponse({ success: true, apiKey, keyInfo: db.API_KEYS[apiKey] });
  } catch (e) {
    return jsonResponse({ success: false, message: e.message }, 500);
  }
}

async function handleDeleteKey(request, env) {
  if (!checkAdminAuth(request)) {
    return jsonResponse({ success: false, message: "Unauthorized Admin Access" }, 401);
  }

  try {
    const body = await request.json();
    const { apiKey } = body;
    if (!apiKey) {
      return jsonResponse({ success: false, message: "Missing apiKey parameter" }, 400);
    }

    const db = await getDb(env);
    if (!db.API_KEYS || !db.API_KEYS[apiKey]) {
      return jsonResponse({ success: false, message: "API Key not found" }, 404);
    }

    delete db.API_KEYS[apiKey];
    await saveDb(env, db);
    return jsonResponse({ success: true, message: "API Key deleted successfully" });
  } catch (e) {
    return jsonResponse({ success: false, message: e.message }, 500);
  }
}

async function handleListKeys(request, env) {
  if (!checkAdminAuth(request)) {
    return jsonResponse({ success: false, message: "Unauthorized Admin Access" }, 401);
  }

  try {
    const db = await getDb(env);
    return jsonResponse({ success: true, keys: db.API_KEYS || {} });
  } catch (e) {
    return jsonResponse({ success: false, message: e.message }, 500);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // --- ADMIN API KEY MANAGEMENT ROUTES ---
    if (url.pathname === '/api/admin/keys/create' && request.method === 'POST') {
      return handleCreateKey(request, env);
    }
    if (url.pathname === '/api/admin/keys/renew' && request.method === 'POST') {
      return handleRenewKey(request, env);
    }
    if (url.pathname === '/api/admin/keys/update-ip' && request.method === 'POST') {
      return handleUpdateKeyIp(request, env);
    }
    if (url.pathname === '/api/admin/keys/delete' && request.method === 'POST') {
      return handleDeleteKey(request, env);
    }
    if (url.pathname === '/api/admin/keys/list' && request.method === 'GET') {
      return handleListKeys(request, env);
    }

    // --- PUBLIC LOGIN & OTP ---
    if (url.pathname === '/api/login' && request.method === 'POST') {
      return handleLogin(request);
    }
    if (url.pathname === '/api/verify-otp' && request.method === 'POST') {
      return handleVerifyOtp(request);
    }

    // --- PROTECTED TRANSACTION GATEWAY ROUTES ---
    if (url.pathname === '/api/qris/generate' && request.method === 'POST') {
      const auth = await validateApiKey(request, env);
      if (!auth.valid) {
        return jsonResponse({ success: false, message: auth.message }, 403);
      }
      return handleGenerateQris(request);
    }
    if (url.pathname === '/api/orderkuota' && request.method === 'POST') {
      const auth = await validateApiKey(request, env);
      if (!auth.valid) {
        return jsonResponse({ success: false, message: auth.message }, 403);
      }
      return handleMutasi(request);
    }

    if (url.pathname === '/') {
      const indexRequest = new Request(url.origin + '/public/index.html', {
        method: request.method,
        headers: request.headers,
      });
      return env.ASSETS.fetch(indexRequest);
    }

    const newUrl = new URL(url);
    newUrl.pathname = '/public' + url.pathname;
    const newRequest = new Request(newUrl, {
      method: request.method,
      headers: request.headers,
    });
    return env.ASSETS.fetch(newRequest);
  },
};
