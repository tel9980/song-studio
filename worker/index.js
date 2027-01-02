/**
 * 一语成歌 · 音频引擎 Worker（v1.13）
 * 协议：
 *   GET  /api/health                  -> {ok, service, suno, lyria, ace, gemini, kv, r2, auth, limits}
 *   GET  /api/file/:key               -> 从 R2 读取永久归档音频（启用 R2 后）
 *   POST /api/generate {title,prompt,lyrics,style,mood,voice,length} -> {taskId, provider} (202) / {audioUrl}
 *   GET  /api/task/:id                -> {status, audioUrl?, error?}
 *   POST /api/lyrics {prompt}         -> {text, model}   （AI 写词的同域代理）
 *   POST /api/tts {text,voice?,model?} -> audio/mpeg     （歌词/文本语音试听，同域代理）
 *   GET  /api/audio?u=<url>           -> 音频代理（白名单域名，带 CORS + Range）
 * 所有 JSON 响应带 X-Request-Id，便于前端报错时与 Cloudflare 日志对齐。
 * 音频后端（在 CF Worker Secrets 里配，不进源码）：
 *   - SUNO_API_KEY + SUNO_API_BASE（默认 https://api.sunoapi.org/api/v1）
 *   - LYRIA_API_KEY + LYRIA_API_BASE（Gemini 兼容端点）
 *   - HF_TOKEN：免费 Hugging Face 账号 token，走公共 ACE-Step Space 出带人声的整首歌（零费用）
 *   - POLLINATIONS_KEY：Pollinations sk_ 密钥，用于 AI 写词与 TTS 语音试听（仅服务端）
 *   - GEMINI_API_KEY：Gemini 反代（OpenAI 兼容 /v1，默认 https://ge.1211.cc.cd/v1）的密钥，配了它写词优先走 Gemini
 *   - GEMINI_BASE / GEMINI_MODEL（可选）：反代地址与默认模型，默认 https://ge.1211.cc.cd/v1 与 models/gemini-3.5-flash-lite
 *   - ACCESS_TOKEN（可选）：给 /api/generate 与 /api/lyrics 加一道 Bearer 口令
 * 任务表存 KV（binding TASKS_KV），没配时退回 isolate 内存 Map；
 * 限流优先走 D1（binding RATE_DB，SQL 原子自增），没配再退 Upstash Redis → 内存+KV。
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Expose-Headers': 'X-RateLimit-Remaining, X-Cache, X-Request-Id',
  'Content-Type': 'application/json; charset=utf-8'
};
let requestId = '';
let aceTokenCoolUntil = 0; // isolate 内记住「账号名额刚被拒」，避免每次都先撞一次 402/429
let metricsCleanDay = ''; // 埋点表按天清一次 30 天前的旧数据
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'X-Request-Id': requestId, ...extra } });
const MEM = new Map();   // 没配 KV 时的兜底任务表
const RL_MEM = new Map(); // 限流计数器（内存为主，跨 isolate 可能轻微少计，保守安全）

const LIMITS = { generate: 12, lyrics: 40, tts: 20 }; // 每 IP 每日上限（防止免费额度被刷）
const GLOBAL_LIMITS = { generate: 200 }; // 全站每日总上限（保护免费 GPU 额度，可用 GLOBAL_DAILY_LIMIT 覆盖）
const METRIC_EVENTS = new Set(['generate', 'lyrics', 'tts', 'mv', 'play', 'download', 'share']); // /api/metrics 只认这几个事件名
const ACE_TIMEOUT_MS = 240000; // ACE 排队 + 生成总时限
const ACE_TOKEN_COOLDOWN_MS = 10 * 60 * 1000; // HF 账号格（GPU 配额）用尽后，这段时间内直接匿名提交
const GEMINI_OFFICIAL_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';
const LYRIC_CACHE_TTL = 86400; // 写词结果缓存 24 小时，减少 Pollinations 429
const TTS_CACHE_TTL = 86400; // 语音试听结果缓存 24 小时，同文本不再计费
const AUDIO_KV_TTL = 30 * 86400; // 没开 R2 时成曲存 KV 的保留天数
const AUDIO_KV_MAX = 8 * 1024 * 1024; // 单首超过 8MB 不进 KV（base64 后仍远低于 25MB 上限）
const SHARE_TTL = 30 * 86400; // 分享链接保留 30 天
const POLLINATIONS_BASE = 'https://gen.pollinations.ai';
const TTS_VOICES = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'];

/**
 * AI 写词的上游通道（按顺序尝试，前一个失败自动落到下一个）：
 * 1) Gemini 官方 OpenAI 兼容端点（默认优先：歌词不再经过第三方反代）
 * 2) Gemini 反代（OpenAI 兼容 /chat/completions，老配置继续可用）
 * 3) Pollinations（免费兜底）
 * 官方端点失败（例如 GEMINI_API_KEY 只对反代有效）会自动落到反代，无需人工切。
 * GEMINI_PROXY_ONLY=1 可跳过官方端点、退回「只用反代」的老行为。
 */
export function lyricProviders(env) {
  const out = [];
  if (env && env.GEMINI_API_KEY) {
    const proxyOnly = String(env.GEMINI_PROXY_ONLY || '') === '1';
    const base = String(env.GEMINI_BASE || 'https://ge.1211.cc.cd/v1').replace(/\/+$/, '');
    const model = env.GEMINI_MODEL || 'models/gemini-3.5-flash-lite';
    if (!proxyOnly) {
      out.push({
        id: 'gemini',
        url: GEMINI_OFFICIAL_BASE + '/chat/completions',
        key: env.GEMINI_API_KEY,
        models: [env.GEMINI_OFFICIAL_MODEL || 'gemini-flash-lite-latest', 'gemini-2.5-flash'],
        extra: { max_tokens: 1500 }, // 歌词够用，防跑飞
      });
    }
    out.push({
      id: 'gemini-proxy',
      url: base + '/chat/completions',
      key: env.GEMINI_API_KEY,
      models: [model],
      extra: { max_tokens: 1500 }, // 歌词够用，防跑飞
    });
  }
  out.push({
    id: 'pollinations',
    url: env && env.POLLINATIONS_KEY ? POLLINATIONS_BASE + '/v1/chat/completions' : 'https://text.pollinations.ai/openai',
    key: (env && env.POLLINATIONS_KEY) || '',
    models: env && env.POLLINATIONS_KEY
      ? ['openai/gpt-5.4-nano', 'tencent/hy4.1-flash']
      : ['openai', 'openai-fast'],
    extra: {},
  });
  return out;
}

// 限流计数器必须覆盖整个自然天：KV TTL 若写成 90 秒，"每日限额"会退化成每 90 秒重置
function secondsUntilEndOfDay() {
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + 86400000);
  return Math.max(1, Math.ceil((end.getTime() - now.getTime()) / 1000));
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** 定期清理内存表中过期的任务 / 限流条目，防止长跑 isolate 内存膨胀 */
function memCleanup() {
  const now = Date.now();
  for (const [k, v] of MEM) {
    if (k.startsWith('task:') && v && typeof v === 'object' && v.exp && v.exp < now) MEM.delete(k);
  }
  for (const [k, v] of RL_MEM) {
    if (v.exp < now) RL_MEM.delete(k);
  }
}
/** 带退避的 fetch：5xx / 网络错误 / 408 重试，402 直接返回，429 首次退避后重试一次 */
async function fetchWithRetry(url, opts, { tries = 2, baseMs = 700 } = {}) {
  let lastErr = '';
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, opts);
      if (r.ok || r.status === 402) return r;
      // 408（上游超时）：直接重试，不计为最终失败
      if (r.status === 408 && i < tries - 1) { lastErr = 'HTTP 408'; await sleep(baseMs); continue; }
      // 429（限流）：退避后重试一次，仍失败则返回让上游处理
      if (r.status === 429 && i === 0) { lastErr = 'HTTP 429'; await sleep(baseMs * 2); continue; }
      lastErr = 'HTTP ' + r.status;
    } catch (e) { lastErr = String(e && e.message || e); }
    if (i < tries - 1) await sleep(baseMs * (i + 1));
  }
  throw new Error('请求失败（已重试 ' + tries + ' 次）：' + lastErr);
}

/* ---------- 简单限流 / 可选口令 ----------
 * 限流策略：内存为主、KV 为辅。
 * 内存 Map 在同一 isolate 内是原子的，没有跨 isolate 竞态；
 * KV 只做 best-effort 同步，即使写失败或被覆盖，也只会让计数偏保守（少计），不会超发。
 * 如需强一致限流，建议接 D1（原子 UPDATE ... SET count = count + 1）。 */
function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() || 'local';
}
function checkAuth(request, env) {
  if (!env.ACCESS_TOKEN) return true;
  return request.headers.get('Authorization') === 'Bearer ' + env.ACCESS_TOKEN;
}
function rateKey(day, kind, ip) { return `rl:${day}:${kind}:${ip}`; }
function isoDay(d = new Date()) { return d.toISOString().slice(0, 10); }
function dayMinus(day, days) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

// 强一致限流（首选）：Cloudflare D1。单条 UPSERT ... RETURNING 在 SQLite 内是原子的，
// 多个 isolate 同时打进来也不会少计；没配 RATE_DB 时返回 null，自动落到后面的后端。
async function checkLimitD1(env, kind, ip, cap, day) {
  const db = env && env.RATE_DB;
  if (!db || typeof db.prepare !== 'function') return null;
  const key = rateKey(day, kind, ip);
  try {
    const row = await db.prepare(
      'INSERT INTO rate_limits (k, n, day) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n'
    ).bind(key, day).first();
    const count = Number(row && row.n) || 1;
    // 每天每个 IP 第一次出歌时顺手清理 7 天前的旧行，表不会无限长（失败无所谓）
    if (count === 1 && kind === 'generate') {
      try { await db.prepare('DELETE FROM rate_limits WHERE day < ?').bind(dayMinus(day, 7)).run(); } catch { /* ignore */ }
    }
    return { ok: count <= cap, remaining: Math.max(0, cap - count), backend: 'd1' };
  } catch {
    return null; // D1 故障时退回后面的本地策略，不阻断用户
  }
}

// 强一致限流（可选备选）：配了 UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN 时
// 用 Redis INCR/EXPIRE 原子自增，跨 isolate 不会少计；没配则保持内存优先 + KV 兜底
async function checkLimitAtomic(env, kind, ip, cap) {
  const day = isoDay();
  const key = rateKey(day, kind, ip);
  const base = String(env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!base || !token) return null;
  const cmd = async (...args) => {
    const r = await fetch(base + '/pipeline', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(args.map(a => Array.from(a)))
    });
    if (!r.ok) throw new Error('Redis HTTP ' + r.status);
    return (await r.json()).map(x => x.result);
  };
  try {
    const [n] = await cmd(['INCR', key]);
    const count = Number(n) || 1;
    if (count === 1) await cmd(['EXPIRE', key, secondsUntilEndOfDay()]);
    return { ok: count <= cap, remaining: Math.max(0, cap - count), backend: 'redis', day };
  } catch {
    return null; // 外部限流故障时退回本地策略，不阻断用户
  }
}

/**
 * 失败退次数：把当天这个 IP 的计数减 1（出歌失败 / 用户取消 / 上游报错时调用）。
 * 各后端都尽量退；退不动就算了，不能让"退款"把请求搞挂。
 */
async function refundLimit(env, kind, ip, day) {
  if (!ip) return false;
  day = day || isoDay();
  const key = rateKey(day, kind, ip);
  let done = false;
  if (env && env.RATE_DB && typeof env.RATE_DB.prepare === 'function') {
    try {
      const r = await env.RATE_DB.prepare('UPDATE rate_limits SET n = n - 1 WHERE k = ? AND n > 0').bind(key).run();
      if (r && (r.meta?.changes ?? r.changes ?? 0) > 0) done = true;
    } catch { /* ignore */ }
  }
  const rbase = String((env && env.UPSTASH_REDIS_REST_URL) || '').replace(/\/$/, '');
  const rtoken = env && env.UPSTASH_REDIS_REST_TOKEN;
  if (rbase && rtoken) {
    try {
      const r = await fetch(rbase + '/decr/' + encodeURIComponent(key), { headers: { Authorization: 'Bearer ' + rtoken } });
      if (r.ok) done = true;
    } catch { /* ignore */ }
  }
  const m = RL_MEM.get(key);
  if (m && m.count > 0) { m.count -= 1; done = true; }
  if (env && env.TASKS_KV) {
    try {
      const cur = Number(await env.TASKS_KV.get(key)) || 0;
      if (cur > 0) { await env.TASKS_KV.put(key, String(cur - 1), { expirationTtl: secondsUntilEndOfDay() }); done = true; }
    } catch { /* ignore */ }
  }
  return done;
}

/** 只读当天已用次数（不 +1），给 /api/quota 展示用；读不到按 0 算（偏保守） */
async function peekLimit(env, kind, ip) {
  const day = isoDay();
  const key = rateKey(day, kind, ip);
  if (env && env.RATE_DB && typeof env.RATE_DB.prepare === 'function') {
    try {
      const row = await env.RATE_DB.prepare('SELECT n FROM rate_limits WHERE k = ?').bind(key).first();
      return row ? (Number(row.n) || 0) : 0;
    } catch { /* 落到后面的后端 */ }
  }
  const rbase = String((env && env.UPSTASH_REDIS_REST_URL) || '').replace(/\/$/, '');
  const rtoken = env && env.UPSTASH_REDIS_REST_TOKEN;
  if (rbase && rtoken) {
    try {
      const r = await fetch(rbase + '/get/' + encodeURIComponent(key), { headers: { Authorization: 'Bearer ' + rtoken } });
      if (r.ok) { const j = await r.json(); return Number(j && j.result) || 0; }
    } catch { /* ignore */ }
  }
  const m = RL_MEM.get(key);
  if (m && m.day === day) return m.count;
  if (env && env.TASKS_KV) {
    try { return Number(await env.TASKS_KV.get(key)) || 0; } catch { /* ignore */ }
  }
  return 0;
}

async function checkLimit(env, kind, ip) {
  const cap = LIMITS[kind] || 20;
  const day = isoDay();
  const d1 = await checkLimitD1(env, kind, ip, cap, day);
  if (d1) return { ...d1, day };
  const atomic = await checkLimitAtomic(env, kind, ip, cap);
  if (atomic) return atomic;
  const key = rateKey(day, kind, ip);
  const now = Date.now();

  // 1) 内存优先：同一 isolate 内原子读写，无竞态
  const m = RL_MEM.get(key);
  if (m && m.day === day && m.exp > now) {
    if (m.count >= cap) return { ok: false, remaining: 0, backend: 'mem' };
    m.count += 1;
    // best-effort 同步到 KV，不阻塞
    if (env.TASKS_KV) { try { await env.TASKS_KV.put(key, String(m.count), { expirationTtl: secondsUntilEndOfDay() }); } catch { /* ignore */ } }
    return { ok: true, remaining: Math.max(0, cap - m.count), backend: 'mem' };
  }

  // 2) 新一天或内存过期：从 KV 拉一次，取较大值作为起点
  let kvCount = 0;
  if (env.TASKS_KV) {
    try { kvCount = Number(await env.TASKS_KV.get(key)) || 0; } catch { /* ignore */ }
  }
  const startCount = Math.max(kvCount, m ? m.count : 0);
  if (startCount >= cap) {
    RL_MEM.set(key, { count: startCount, day, exp: now + 86400000 });
    return { ok: false, remaining: 0, backend: 'kv' };
  }
  RL_MEM.set(key, { count: startCount + 1, day, exp: now + 86400000 });
  if (env.TASKS_KV) { try { await env.TASKS_KV.put(key, String(startCount + 1), { expirationTtl: secondsUntilEndOfDay() }); } catch { /* ignore */ } }
  return { ok: true, remaining: Math.max(0, cap - startCount - 1), backend: 'kv' };
}

/* ---------- 全站每日总上限：所有 IP 共用一份计数，防止免费 GPU 被刷爆 ----------
 * 与 checkLimit 同一套后端顺序（D1 原子 → 内存 + KV）。返回 null 表示该 kind 未启用总上限。 */
async function checkGlobalLimit(env, kind, day) {
  const cap = Number(env && env.GLOBAL_DAILY_LIMIT) || GLOBAL_LIMITS[kind] || 0;
  if (!cap) return null;
  day = day || isoDay();
  const key = `rl:${day}:global:${kind}`;
  const db = env && env.RATE_DB;
  if (db && typeof db.prepare === 'function') {
    try {
      const row = await db.prepare(
        'INSERT INTO rate_limits (k, n, day) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n'
      ).bind(key, day).first();
      const count = Number(row && row.n) || 1;
      // 超限的请求不该继续把总计数往上堆（否则越拒越多，退款也退不回来）
      if (count > cap) {
        try { await db.prepare('UPDATE rate_limits SET n = n - 1 WHERE k = ? AND n > 0').bind(key).run(); } catch { /* ignore */ }
      }
      return { ok: count <= cap, remaining: Math.max(0, cap - count), backend: 'd1', day };
    } catch { /* 落到内存 + KV */ }
  }
  const now = Date.now();
  const m = RL_MEM.get(key);
  let count;
  if (m && m.day === day && m.exp > now) {
    count = m.count + 1;
  } else {
    let kvCount = 0;
    if (env && env.TASKS_KV) {
      try { kvCount = Number(await env.TASKS_KV.get(key)) || 0; } catch { /* ignore */ }
    }
    count = kvCount + 1;
  }
  // 超限的请求把刚加的这一笔退掉，计数停在 cap（否则越拒越多，退款也退不回来）
  const stored = count > cap ? cap : count;
  RL_MEM.set(key, { count: stored, day, exp: now + 86400000 });
  if (env && env.TASKS_KV) {
    try { await env.TASKS_KV.put(key, String(stored), { expirationTtl: secondsUntilEndOfDay() }); } catch { /* ignore */ }
  }
  return { ok: count <= cap, remaining: Math.max(0, cap - count), backend: 'kv', day };
}

/** 全站总上限的退款（与 refundLimit 同策略，退不动就算了） */
async function refundGlobalLimit(env, kind, day) {
  day = day || isoDay();
  const key = `rl:${day}:global:${kind}`;
  let done = false;
  if (env && env.RATE_DB && typeof env.RATE_DB.prepare === 'function') {
    try {
      const r = await env.RATE_DB.prepare('UPDATE rate_limits SET n = n - 1 WHERE k = ? AND n > 0').bind(key).run();
      if (r && (r.meta?.changes ?? r.changes ?? 0) > 0) done = true;
    } catch { /* ignore */ }
  }
  const m = RL_MEM.get(key);
  if (m && m.count > 0) { m.count -= 1; done = true; }
  if (env && env.TASKS_KV) {
    try {
      const cur = Number(await env.TASKS_KV.get(key)) || 0;
      if (cur > 0) { await env.TASKS_KV.put(key, String(cur - 1), { expirationTtl: secondsUntilEndOfDay() }); done = true; }
    } catch { /* ignore */ }
  }
  return done;
}

/* ---------- 任务表 ---------- */
async function taskSet(env, id, data, ttl = 7200) {
  if (env && env.TASKS_KV) {
    try { await env.TASKS_KV.put('task:' + id, JSON.stringify(data), { expirationTtl: ttl }); return; } catch { /* 落到内存 */ }
  }
  // 内存兜底也记过期时间，避免 isolate 长期挂着占内存
  MEM.set('task:' + id, ttl ? { data, exp: Date.now() + ttl * 1000 } : data);
}
async function taskGet(env, id) {
  if (env && env.TASKS_KV) {
    try {
      const s = await env.TASKS_KV.get('task:' + id);
      if (s) return JSON.parse(s);
    } catch { /* 落到内存 */ }
  }
  const entry = MEM.get('task:' + id);
  if (entry == null) return null;
  if (entry && typeof entry === 'object' && entry.exp && entry.exp < Date.now()) { MEM.delete('task:' + id); return null; }
  return entry && typeof entry === 'object' && entry.exp ? entry.data : entry;
}
/* 取消标记独立于任务记录：避免 KV 最终一致 / 多 isolate 下 acePoll 把 cancelled 覆盖回 failed */
async function isCancelled(env, id) {
  if (env && env.TASKS_KV) {
    try { if (await env.TASKS_KV.get('cancel:' + id)) return true; } catch { /* 落到内存 */ }
  }
  return MEM.get('cancel:' + id) === true;
}
async function markCancelled(env, id) {
  MEM.set('cancel:' + id, true);
  if (env && env.TASKS_KV) {
    try { await env.TASKS_KV.put('cancel:' + id, '1', { expirationTtl: 7200 }); } catch { /* 内存标记仍生效 */ }
  }
}

/** 对外返回任务时去掉内部字段（IP、重试用的原始请求、日键） */
function taskOut(t) {
  if (!t || typeof t !== 'object') return t;
  const { ip, rlDay, req, ...rest } = t;
  return rest;
}
/** ACE 偶发错误值得重来一次（免费 GPU 被占用 / 瞬时 5xx）；超时和取消不在其中 */
function aceRetryable(err) {
  const s = String(err && err.message || err);
  return /ACE 上游报错|ACE 取结果失败 HTTP 5|ACE 完成但未返回音频|ACE 返回解析失败/.test(s);
}
/** 任务失败 / 取消时把这次额度退回去（只退一次） */
async function refundTask(env, t) {
  if (!t || t.refunded || !t.ip) return false;
  t.refunded = true;
  const ok = await refundLimit(env, 'generate', t.ip, t.rlDay);
  await refundGlobalLimit(env, 'generate', t.rlDay); // 总上限也退回一次，退不动就算了
  return ok;
}

/* ---------- 任务轮询租约：同一任务同一时间只允许一个请求真的去上游取结果 ----------
 * 前端每 3 秒轮询一次，多标签页 / 慢网络重试会叠出并发请求；没有租约时它们会同时
 * acePoll，甚至各自触发「自动重提」（重复排队 + 重复退额度）。
 * D1 里一条 upsert 原子抢锁，meta.changes=1 表示抢到；没配 D1 时退化为不保护（老行为）。 */
async function leaseAcquire(env, key, ms) {
  if (!env || !env.RATE_DB) return true;
  const now = Date.now();
  try {
    const r = await env.RATE_DB.prepare(
      'INSERT INTO task_leases (id, until) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET until = excluded.until WHERE task_leases.until < ?'
    ).bind(key, now + ms, now).run();
    return !!(r && r.meta && r.meta.changes > 0);
  } catch { return true; }
}
async function leaseRelease(env, key) {
  if (!env || !env.RATE_DB) return;
  try { await env.RATE_DB.prepare('DELETE FROM task_leases WHERE id = ?').bind(key).run(); } catch { /* ignore */ }
}

async function lyricCacheKey(prompt) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prompt));
  return 'lyric:' + [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function ttsCacheKey(text, voice, model) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('tts|' + voice + '|' + model + '|' + text));
  return 'tts:' + [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
/** Workers 里 Buffer 不是可靠全局，用 Uint8Array + btoa/atob 做 base64 */
function arrayToBase64(arr) {
  const bytes = new Uint8Array(arr);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function base64ToArray(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/* ---------- 成曲归档：R2（永久）/ KV（30 天，≤8MB）/ 天翼云盘（长期底稿）----------
 * 流式管道：R2 直接用上游响应体 put，不先全量下载到内存。
 * 没开 R2（免费额度常见）时先落 KV（≤8MB，读得快），再往天翼云盘（OpenList WebDAV）
 * 存一份长期底稿——以前 >8MB 的 wav 到这里就丢了，2–3 分钟的歌基本全是这个体积。
 * 天翼云盘的读走 /api/file/ol/audio/…（服务端转存，凭据不出 Worker）。 */
const OPENLIST_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const OPENLIST_URL_DEFAULT = 'https://ol.1211.cc.cd';
const OPENLIST_DIR_DEFAULT = '天翼云盘/cf/song-studio';
async function openListConfig(env) {
  // URL 有默认值（本机这台 OpenList），没有账号密码才视为未配置。
  // 凭据优先读 Worker secret；secret 没绑上时退到 KV 的 cfg:openlist（{user,pass}），
  // 这样改凭据不用重新部署，也不会把账号密码写进公开仓库。
  if (!env) return null;
  let user = env.OPENLIST_USER, pass = env.OPENLIST_PASS;
  if (!user || !pass) {
    try {
      const kv = env.TASKS_KV ? await env.TASKS_KV.get('cfg:openlist', 'json') : null;
      if (kv && kv.user && kv.pass) { user = kv.user; pass = kv.pass; }
    } catch { /* 读 KV 失败就当没配 */ }
  }
  if (!user || !pass) return null;
  const base = String(env.OPENLIST_URL || OPENLIST_URL_DEFAULT).replace(/\/+$/, '');
  const dir = String(env.OPENLIST_DIR || OPENLIST_DIR_DEFAULT).replace(/^\/+|\/+$/g, '');
  return { base, dir, auth: 'Basic ' + btoa(String(user) + ':' + String(pass)) };
}
function openListUrl(cfg, rel) {
  const segs = [cfg.dir, rel].filter(Boolean).join('/').split('/').filter(Boolean).map(encodeURIComponent);
  return `${cfg.base}/dav/${segs.join('/')}`;
}
/** 逐级 MKCOL；已存在会回 405，忽略 */
async function openListEnsureDir(cfg, rel) {
  const dirs = String(rel).split('/').slice(0, -1);
  for (let i = 1; i <= dirs.length; i++) {
    try {
      await fetch(openListUrl(cfg, dirs.slice(0, i).join('/')), {
        method: 'MKCOL',
        headers: { Authorization: cfg.auth, 'User-Agent': OPENLIST_UA },
        signal: AbortSignal.timeout(15000),
      });
    } catch { /* 目录在不在都继续 */ }
  }
}
/** 上传到天翼云盘（key 形如 audio/xxx.wav）；成功返回 true */
async function openListPut(env, rel, buf, contentType) {
  const cfg = await openListConfig(env);
  if (!cfg) return false;
  try {
    await openListEnsureDir(cfg, rel);
    const r = await fetch(openListUrl(cfg, rel), {
      method: 'PUT',
      headers: { Authorization: cfg.auth, 'User-Agent': OPENLIST_UA, 'Content-Type': contentType || 'application/octet-stream' },
      body: buf,
      signal: AbortSignal.timeout(Math.min(240000, 60000 + Math.round(buf.byteLength / 1024) * 8)),
    });
    return r.ok;
  } catch { return false; }
}
function audioMimeByExt(ext) { return ext === 'mp3' ? 'audio/mpeg' : ext === 'ogg' ? 'audio/ogg' : 'audio/wav'; }
function audioExtOf(ct) { return /mpeg|mp3/i.test(ct) ? 'mp3' : /ogg/i.test(ct) ? 'ogg' : 'wav'; }
/** 存一份已拿到的音频字节：KV（≤8MB）优先，其次天翼云盘；返回浏览器可用的地址（都没有为 null） */
async function storeAudioBuffer(env, id, buf, ct, origin) {
  const ext = audioExtOf(ct);
  const key = `audio/${id}.${ext}`;
  let kvUrl = '';
  if (env && env.TASKS_KV && buf.byteLength <= AUDIO_KV_MAX) {
    try {
      await env.TASKS_KV.put(key, arrayToBase64(buf), { expirationTtl: AUDIO_KV_TTL });
      kvUrl = `${origin}/api/file/${key}`;
    } catch { /* 落 KV 失败继续试云盘 */ }
  }
  let olUrl = '';
  if (await openListPut(env, key, buf, ct || audioMimeByExt(ext))) olUrl = `${origin}/api/file/ol/${key}`;
  return kvUrl || olUrl || null;
}
async function archiveAudio(env, id, rawUrl, origin) {
  if (!env || !/^https:/i.test(rawUrl || '')) return null;
  const useR2 = !!env.AUDIO_BUCKET;
  if (!useR2 && !env.TASKS_KV && !(await openListConfig(env))) return null;
  let r;
  try {
    r = await fetch(rawUrl, { signal: AbortSignal.timeout(120000) });
  } catch { return null; }
  if (!r.ok || !r.body) return null;
  const ct = r.headers.get('Content-Type') || 'audio/wav';
  if (!/^(audio\/|application\/octet-stream)/i.test(ct)) return null;
  const key = `audio/${id}.${audioExtOf(ct)}`;
  if (useR2) {
    try {
      await env.AUDIO_BUCKET.put(key, r.body, { httpMetadata: { contentType: ct } });
      return `${origin}/api/file/${key}`;
    } catch { return null; } // 归档失败不影响出歌
  }
  let buf;
  try { buf = await r.arrayBuffer(); } catch { return null; }
  try { return await storeAudioBuffer(env, id, buf, ct, origin); } catch { return null; }
}

/** 从本站已归档的音频里取回字节（分享转存用，不走自请求） */
async function ownAudioBytes(env, pathname) {
  const m = String(pathname || '').match(/^\/api\/file\/(ol\/)?audio\/([A-Za-z0-9_-]+\.(?:wav|mp3|ogg))$/);
  if (!m) return null;
  const key = 'audio/' + m[2];
  try {
    if (m[1]) {
      const cfg = await openListConfig(env);
      if (!cfg) return null;
      const r = await fetch(openListUrl(cfg, key), { headers: { Authorization: cfg.auth, 'User-Agent': OPENLIST_UA }, signal: AbortSignal.timeout(120000) });
      if (!r.ok) return null;
      return await r.arrayBuffer();
    }
    if (env && env.AUDIO_BUCKET) {
      const o = await env.AUDIO_BUCKET.get(key);
      if (o) return await o.arrayBuffer();
    }
    if (env && env.TASKS_KV) {
      const b = await env.TASKS_KV.get(key);
      if (b) return base64ToArray(b).buffer;
    }
  } catch { /* 读不到就当没有 */ }
  return null;
}

/* ---------- 音频代理白名单 ---------- */
function proxyAllowed(env, target) {
  if (!target || target.protocol !== 'https:') return false;
  const h = target.hostname.toLowerCase();
  // 只放行本项目真正会用到的域：ACE Space 主机 + Suno 兼容 API 主机 + Suno 音频 CDN。
  // 不再整体放行 *.hf.space / *.sunoapi.org，避免被当成任意翻墙代理。
  const exact = new Set();
  if (env && env.HF_TOKEN) {
    for (const s of aceSpaces(env)) {
      try { exact.add(new URL(s).hostname.toLowerCase()); } catch { /* ignore */ }
    }
  }
  if (env && env.SUNO_API_BASE) {
    try { exact.add(new URL(env.SUNO_API_BASE).hostname.toLowerCase()); } catch { /* ignore */ }
  }
  if (exact.has(h)) return true;
  // Suno 生成结果的音频 CDN（cdn*.suno.ai / audiopipe.suno.ai 等）
  return /(^|\.)suno\.ai$/.test(h);
}
function toProxyUrl(env, raw, origin) {
  if (!raw || !/^https:/i.test(raw)) return raw; // data: 音频直接用，无需代理
  try {
    if (!proxyAllowed(env, new URL(raw))) return raw; // 未知域名不强行代理，避免 400
    return `${origin}/api/audio?u=${encodeURIComponent(raw)}`;
  } catch { return raw; }
}

/* ---------- 免费 ACE-Step（Hugging Face Space，异步任务）---------- */
// 主 Space + 备用 Space（同一个 ACE-Step 1.5 模型，另一个公开复刻）：
// 主 Space 排队卡死/报错时自动换到备用，不用手动改配置
const ACE_SPACE_DEFAULT = 'https://dlayy-ace-step-15-demo.hf.space,https://yfc-daniel-ace-step-1-5-demo.hf.space';
/** ACE_SPACE 支持逗号分隔的候选 Space 池，按顺序尝试；留空用默认 Space */
function aceSpaces(env) {
  const raw = (env && env.ACE_SPACE) || ACE_SPACE_DEFAULT;
  const list = String(raw).split(/[,，\s]+/).map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  const uniq = [...new Set(list)];
  return uniq.length ? uniq : [ACE_SPACE_DEFAULT];
}
const ACE_SPACE = (env) => aceSpaces(env)[0];
const STYLE_EN = {
  '华语流行': 'chinese pop', '民谣': 'folk', 'R&B': 'r&b', '说唱': 'hip hop', '电子舞曲': 'electronic dance',
  '摇滚': 'rock', '古风': 'guofeng chinese traditional', '爵士': 'jazz', 'Lo-fi': 'lo-fi',
  'City Pop': 'city pop', '抒情慢歌': 'slow ballad', '国风': 'chinese traditional'
};
const MOOD_EN = {
  '温柔治愈': 'warm, healing', '遗憾怀旧': 'nostalgic, melancholic', '热血燃向': 'energetic, anthem',
  '轻快甜蜜': 'sweet, upbeat', '孤独深夜': 'lonely, late night', '松弛慵懒': 'relaxed, laid-back',
  '史诗宏大': 'epic, cinematic'
};
function aceBpm(mood) {
  if (mood && (mood.includes('燃') || mood.includes('史诗'))) return 118;
  if (mood && (mood.includes('松弛') || mood.includes('治愈'))) return 76;
  return 92;
}
function aceCaption(body) {
  const styles = (Array.isArray(body.style) ? body.style : String(body.style || '').split(/[,，、]/))
    .map(s => String(s).trim()).filter(Boolean);
  const tags = styles.map(s => STYLE_EN[s] || s);
  const mood = MOOD_EN[body.mood] || body.mood || '';
  const voice = String(body.voice || '');
  const vocal = /纯音乐|无人声|instrumental/.test(voice) ? '' :
    (/对唱/.test(voice) ? 'male and female duet' : /男声/.test(voice) ? 'deep male vocal' : /童声/.test(voice) ? 'child vocal' : 'clear female vocal');
  return [tags.join(', '), mood, vocal, `${aceBpm(body.mood)} BPM`, body.title ? `song titled ${body.title}` : '', 'emotional', 'well-produced']
    .filter(Boolean).join(', ');
}
function aceDuration(length) {
  return length === 'short' ? 60 : length === 'long' ? 210 : 150; // Space 上限 240 秒
}
function cleanLyricsForAce(lyrics) {
  return String(lyrics || '').split('\n').map(line => {
    const s = line.trim();
    if (!s || /^[（(].*[）)]$/.test(s)) return ''; // 去掉「（前奏渐入，钢琴铺底）」这类舞台说明
    const tag = s.match(/^\[([^\]]+)\]$/);
    if (tag) return '[' + tag[1].split('·')[0].trim() + ']'; // [Intro · 曲风 / 情绪] -> [Intro]
    return s;
  }).filter(Boolean).join('\n').trim();
}
/** 这些报错说明「带账号提交」这条路暂时走不通（GPU 配额用尽 / ZeroGPU 限流），该冷却了 */
function aceQuotaError(msg) {
  return /quota|zerogpu|gpu|rate.?limit|exceeded|429|402|配额|额度|频率/i.test(String(msg || ''));
}
/** 账号格冷却中？冷却期内直接匿名提交，省掉一次注定失败的往返 */
async function aceTokenCooled(env) {
  if (Date.now() < aceTokenCoolUntil) return true;
  if (env && env.TASKS_KV) {
    try { if (Number(await env.TASKS_KV.get('ace:token_cool')) > Date.now()) return true; } catch { /* ignore */ }
  }
  return false;
}
async function coolAceToken(env) {
  const until = Date.now() + ACE_TOKEN_COOLDOWN_MS;
  aceTokenCoolUntil = until;
  if (env && env.TASKS_KV) {
    try { await env.TASKS_KV.put('ace:token_cool', String(until), { expirationTtl: Math.ceil(ACE_TOKEN_COOLDOWN_MS / 1000) + 60 }); } catch { /* ignore */ }
  }
}
async function aceSubmit(env, body, opts) {
  const tries = (opts && opts.tries) || 2;
  const instrumental = /纯音乐|无人声|instrumental/.test(String(body.voice || ''));
  const lyrics = instrumental ? '' : cleanLyricsForAce(body.lyrics);
  const lang = !lyrics ? 'unknown' : /[\u4e00-\u9fff]/.test(lyrics) ? 'zh' : 'en';
  // 不同 ACE-Step Space 的 /generate 入参顺序不一样（备用 Space 就少了 vocal_language，
  // batch_size 提前到第 5 位），按 Space 自报的参数表拼数组，对不上再退回默认 11 参顺序。
  const overrides = {
    caption: aceCaption(body), lyrics, instrumental, duration: aceDuration(body.length),
    bpm: 0, keyscale: '', timesignature: '', vocal_language: lang,
    thinking: false, inference_steps: 8, seed: -1, batch_size: 1,
  };
  const legacyData = [overrides.caption, lyrics, instrumental, overrides.duration, 0, '', '', lang, false, 8, -1];
  // 这个 Space 公开可用：带 token 时按该 HF 账号的 GPU 配额计，配额用尽会直接回 error。
  // opts.anon 走匿名提交，作为 token 配额用尽时的兜底。
  const auth = (opts && opts.anon) ? {} : { 'X-HF-Authorization': 'Bearer ' + env.HF_TOKEN };

  let lastErr = '';
  const spaces = aceSpaces(env);
  for (const space of spaces) {
    const params = await aceSpaceParams(space);
    const data = aceBuildData(params, overrides, legacyData);
    const callBase = space + '/gradio_api/call/generate';
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(callBase, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...auth },
          body: JSON.stringify({ data })
        });
        const text = await r.text().catch(() => '');
        if (!r.ok) { lastErr = `ACE 提交失败 HTTP ${r.status}: ${text.slice(0, 200)}`; if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; } break; }
        let eventId = '';
        try { eventId = JSON.parse(text).event_id || ''; } catch { /* 下面报错 */ }
        if (!eventId) { lastErr = 'ACE 未返回 event_id: ' + text.slice(0, 200); if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; } break; }
        return { eventId, space, callBase, auth, anon: !!(opts && opts.anon) };
      } catch (e) {
        lastErr = String(e && e.message || e);
        if (i < tries - 1) await sleep(1000 * (i + 1));
      }
    }
    // 这个 Space 提交不上，换下一个候选 Space
  }
  throw new Error('ACE 提交失败（已重试）：' + lastErr);
}
const ACE_SPACE_PARAMS = new Map(); // space -> 参数表（每个 isolate 只问一次）
/** 读 Space 的 /gradio_api/info，拿 /generate 的参数名/默认值/枚举；拿不到返回 null */
async function aceSpaceParams(space) {
  if (ACE_SPACE_PARAMS.has(space)) return ACE_SPACE_PARAMS.get(space);
  let params = null;
  try {
    const r = await fetch(space + '/gradio_api/info', { signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => null);
    const g = j && j.named_endpoints && j.named_endpoints['/generate'];
    if (g && Array.isArray(g.parameters) && g.parameters.length) {
      params = g.parameters.map(p => ({
        name: String((p && p.parameter_name) || '').toLowerCase(),
        def: p && p.parameter_default,
        enum: p && p.type && Array.isArray(p.type.enum) ? p.type.enum : null,
      }));
    }
  } catch { /* 读不到就用默认顺序 */ }
  ACE_SPACE_PARAMS.set(space, params);
  return params;
}
/** 按参数表拼 data：有值用值（枚举对不上就用它自己的默认值），没值用它声明的默认 */
function aceBuildData(params, over, legacy) {
  if (!params || !params.length) return legacy;
  return params.map(p => {
    if (Object.prototype.hasOwnProperty.call(over, p.name)) {
      const v = over[p.name];
      if (p.enum && p.enum.length && !p.enum.includes(v)) return p.def !== undefined && p.def !== null ? p.def : p.enum[0];
      return v;
    }
    if (p.def !== undefined && p.def !== null) return p.def;
    if (p.enum && p.enum.length) return p.enum[0];
    return '';
  });
}
/** 读一次 SSE 事件流；已完成返回音频地址，仍在排队/生成返回 null（由 /api/task/:id 下次继续读） */
async function acePoll(env, task) {
  const callBase = (task.space || ACE_SPACE(env)) + '/gradio_api/call/generate';
  const auth = task.anon ? {} : { 'X-HF-Authorization': 'Bearer ' + env.HF_TOKEN };
  let rr;
  try {
    rr = await fetch(`${callBase}/${encodeURIComponent(task.eventId)}`, {
      headers: auth,
      signal: AbortSignal.timeout(45000)
    });
  } catch (e) {
    if (e && e.name === 'TimeoutError') return null; // 排队中，继续等
    throw e;
  }
  if (!rr.ok) throw new Error(`ACE 取结果失败 HTTP ${rr.status}`);
  const reader = rr.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const blocks = buf.split(/\n\n/);
      buf = blocks.pop() || '';
      for (const block of blocks) {
        const lines = block.split(/\n/);
        const ev = (lines.find(l => l.startsWith('event:')) || '').slice(6).trim();
        const payload = lines.filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
        if (ev === 'error') throw new Error('ACE 上游报错：' + (payload ? payload.slice(0, 300) : '免费 GPU 可能被占用或配额用尽，稍后再试'));
        if (ev === 'complete' && payload) {
          let arr;
          try { arr = JSON.parse(payload); } catch { throw new Error('ACE 返回解析失败: ' + payload.slice(0, 200)); }
          const audio = (Array.isArray(arr) ? arr : []).find(x => x && (x.url || x.path));
          if (!audio || !audio.url) throw new Error('ACE 完成但未返回音频: ' + JSON.stringify(arr).slice(0, 200));
          return audio.url;
        }
      }
    }
  } finally {
    try { reader.cancel(); } catch { /* noop */ }
  }
  return null; // 流结束但还没有 complete，继续轮询
}

/* ---------- AI 写词：文本清洗 + SSE 流式转发 ---------- */
function cleanLyricText(text) {
  return String(text || '').replace(/^```[\w]*\s*/m, '').replace(/```$/m, '').trim();
}
function sseHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'X-RateLimit-Remaining, X-Cache, X-Request-Id',
    'Cache-Control': 'no-cache, no-transform',
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
    'X-Request-Id': requestId,
    ...extra
  };
}
/** 非流式场景（缓存命中 / 上游不支持流式）也按同一套 SSE 协议回一帧 */
function sseOnce(text, model, extra = {}) {
  const payload = `event: done\ndata: ${JSON.stringify({ text, model })}\n\n`;
  return new Response(payload, { headers: sseHeaders(extra) });
}
/** 把上游 OpenAI 风格的 SSE 转成前端约定的 {t:增量} + done 事件 */
function sseLyrics(env, upstream, model, ck, extra = {}) {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let buf = '', full = '';
  const ts = new TransformStream({
    transform(chunk, controller) {
      buf += dec.decode(chunk, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let j;
        try { j = JSON.parse(payload); } catch { continue; }
        const delta = j?.choices?.[0]?.delta?.content ?? j?.choices?.[0]?.message?.content ?? '';
        if (delta) { full += delta; controller.enqueue(enc.encode(`data: ${JSON.stringify({ t: delta })}\n\n`)); }
      }
    },
    async flush(controller) {
      const clean = cleanLyricText(full);
      if (clean && clean.length >= 20) {
        if (env.TASKS_KV) {
          try { await env.TASKS_KV.put(ck, JSON.stringify({ text: clean, model }), { expirationTtl: LYRIC_CACHE_TTL }); } catch { /* ignore */ }
        }
        controller.enqueue(enc.encode(`event: done\ndata: ${JSON.stringify({ text: clean, model })}\n\n`));
      } else {
        controller.enqueue(enc.encode(`event: error\ndata: ${JSON.stringify({ error: '返回内容过短' })}\n\n`));
      }
    }
  });
  return new Response(upstream.body.pipeThrough(ts), { headers: sseHeaders(extra) });
}

/** 解析单段 Range：返回 {start,end} / 'invalid'(416) / null(忽略，按 200 全量返回) */
function parseRange(header, total) {
  if (!header || !total || total <= 0) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m) return null; // 多段或写法非法：降级成全量 200，浏览器仍可播放
  let start, end;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (!Number.isFinite(n) || n <= 0) return 'invalid';
    start = Math.max(0, total - n); end = total - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
  }
  if (!Number.isFinite(start) || start >= total || start > end) return 'invalid';
  return { start, end };
}

/** 分享快照：只留展示需要的字段，音频只接受 https 链接 */
function sharePayload(d) {
  const title = String((d && d.title) || '').slice(0, 80);
  const lyrics = String((d && d.lyrics) || '').slice(0, 5000);
  if (!title || !lyrics) return null;
  return {
    title,
    lyrics,
    styles: Array.isArray(d.styles) ? d.styles.slice(0, 6).map(String) : [],
    mood: String(d.mood || '').slice(0, 20),
    voice: String(d.voice || '').slice(0, 20),
    audioUrl: /^https:/i.test(d.audioUrl || '') ? String(d.audioUrl).slice(0, 500) : '',
    at: Date.now()
  };
}

/** 分享 id 只允许短横线/下划线/字母数字，避免拼进 KV key 时被构造 */
function shareIdOk(id) {
  return /^[A-Za-z0-9_-]{4,32}$/.test(String(id || ''));
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    requestId = crypto.randomUUID().slice(0, 8); // 与 Cloudflare 日志对齐用

    if (url.pathname === '/' || url.pathname === '/api/health') {
      // smoke test：真实 ping KV / R2，而不只是检查绑定是否存在
      let kvOk = !!env.TASKS_KV, kvErr = '';
      if (env.TASKS_KV) {
        try { await env.TASKS_KV.get('health'); kvOk = true; } catch (e) { kvOk = false; kvErr = String(e && e.message || e).slice(0, 80); }
      }
      let r2Ok = !!env.AUDIO_BUCKET, r2Err = '';
      if (env.AUDIO_BUCKET) {
        try { await env.AUDIO_BUCKET.head('health'); r2Ok = true; } catch (e) { r2Ok = false; r2Err = String(e && e.message || e).slice(0, 80); }
      }
      memCleanup();
      return json({
        ok: true,
        service: 'song-studio-api',
        version: '1.20+20270102011410',
        suno: !!env.SUNO_API_KEY,
        lyria: !!env.LYRIA_API_KEY,
        ace: !!env.HF_TOKEN,
        gemini: !!env.GEMINI_API_KEY,
        geminiOfficial: !!env.GEMINI_API_KEY && String(env.GEMINI_PROXY_ONLY || '') !== '1',
        pollinations: !!env.POLLINATIONS_KEY,
        openlist: !!(await openListConfig(env)),
        aceSpaces: aceSpaces(env).length,
        kv: kvOk,
        r2: r2Ok,
        auth: !!env.ACCESS_TOKEN,
        rateLimitBackend: env.RATE_DB ? 'd1' : (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN ? 'redis' : 'mem+kv'),
        limits: LIMITS,
        kvError: kvErr || undefined,
        r2Error: r2Err || undefined,
        note: env.SUNO_API_KEY || env.LYRIA_API_KEY || env.HF_TOKEN ? '音频引擎已就绪' : '未配置音频密钥，前端写词仍可正常使用'
      });
    }

    /* ---- 当天剩余额度：页面一打开就能显示准确数字（不消耗次数） ---- */
    if (url.pathname === '/api/quota' && request.method === 'GET') {
      const ip = clientIp(request);
      const remaining = {};
      for (const kind of Object.keys(LIMITS)) {
        const used = await peekLimit(env, kind, ip);
        remaining[kind] = Math.max(0, LIMITS[kind] - used);
      }
      return json({ ok: true, day: isoDay(), limits: LIMITS, remaining });
    }

    /* ---- 音频代理：白名单域名 + Range + CORS，让浏览器能播放、能录 MV 音轨 ---- */
    if (url.pathname === '/api/audio' && request.method === 'GET') {
      let target;
      try { target = new URL(url.searchParams.get('u') || ''); } catch { return json({ error: '不支持的音频地址' }, 400); }
      if (!proxyAllowed(env, target)) return json({ error: '不支持的音频地址' }, 400);
      const range = request.headers.get('Range');
      let up;
      try {
        up = await fetch(target.toString(), { headers: range ? { Range: range } : {} });
      } catch (e) {
        return json({ error: '音频获取失败：' + String(e.message || e) }, 502);
      }
      if (!up.ok && up.status !== 206) return json({ error: '音频获取失败 HTTP ' + up.status }, 502);
      const ct = up.headers.get('Content-Type') || 'audio/wav';
      if (!/^(audio\/|application\/octet-stream)/i.test(ct)) return json({ error: '上游返回的不是音频文件' }, 502);
      const h = new Headers();
      h.set('Content-Type', ct);
      h.set('Accept-Ranges', 'bytes');
      h.set('Cache-Control', 'public, max-age=3600');
      h.set('Access-Control-Allow-Origin', '*');
      h.set('X-Request-Id', requestId);
      h.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      const cl = up.headers.get('Content-Length'); if (cl) h.set('Content-Length', cl);
      const cr = up.headers.get('Content-Range'); if (cr) h.set('Content-Range', cr);
      return new Response(up.body, { status: up.status, headers: h });
    }

    /* ---- AI 写词的代理：让浏览器不必直连第三方 ---- */
    if (url.pathname === '/api/lyrics' && request.method === 'POST') {
      if (!checkAuth(request, env)) return json({ error: '访问口令不对' }, 401);
      let body;
      try { body = await request.json(); } catch { return json({ error: '请求体需为 JSON' }, 400); }
      const prompt = body && body.prompt;
      // 先校验再计次：无效请求不扣当日额度
      if (!prompt || typeof prompt !== 'string') return json({ error: '缺少 prompt' }, 400);
      if (String(prompt).length > 4000) return json({ error: 'prompt 过长（最多 4000 字）' }, 400);
      const wantsStream = !!(body && body.stream) ||
        (request.headers.get('Accept') || '').includes('text/event-stream');
      const ck = await lyricCacheKey(prompt);
      // 缓存命中同样不计次数（同一句 prompt 反复问不该吃掉额度）
      if (env.TASKS_KV) {
        try {
          const hit = await env.TASKS_KV.get(ck);
          if (hit) {
            const d = JSON.parse(hit);
            if (d && d.text) {
              if (wantsStream) return sseOnce(d.text, d.model || 'cache', { 'X-Cache': 'HIT' });
              return json({ text: d.text, model: d.model || 'cache', cached: true }, 200, { 'X-Cache': 'HIT' });
            }
          }
        } catch { /* 缓存失败则继续正常请求 */ }
      }
      const ip = clientIp(request);
      const rl = await checkLimit(env, 'lyrics', ip);
      if (!rl.ok) return json({ error: '今日 AI 写词次数已用完，明天再试或改用本地模板' }, 429, { 'X-RateLimit-Remaining': '0' });
      const rlHeader = { 'X-RateLimit-Remaining': String(rl.remaining) };
      let lastErr = '';
      for (const prov of lyricProviders(env)) {
        for (const model of prov.models) {
          try {
            const headers = { 'Content-Type': 'application/json' };
            if (prov.key) headers.Authorization = 'Bearer ' + prov.key;
            const r = await fetchWithRetry(prov.url, {
              method: 'POST',
              headers,
              body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], ...(wantsStream ? { stream: true } : {}), ...(prov.extra || {}) })
            });
            if (!r.ok) {
              const detail = (await r.text().catch(() => '')).slice(0, 200);
              lastErr = prov.id + ' HTTP ' + r.status + ' ' + detail;
              if (r.status === 401 || r.status === 403) continue; // 密钥问题换下一个通道
              if (r.status === 402 || r.status === 429) continue; // 被限流：换通道（Gemini 429 → Pollinations 兜底）
              continue;
            }
            // 上游真的开始流式输出：边收边转发，首字延迟从 ~20s 降到 1–2s
            const ctype = String(r.headers.get('content-type') || '').toLowerCase();
            if (wantsStream && r.body && ctype.includes('text/event-stream')) {
              return sseLyrics(env, r, model, ck, rlHeader);
            }
            const d = await r.json().catch(() => null);
            const text = d?.choices?.[0]?.message?.content?.trim();
            if (text && text.length >= 20) {
              const clean = cleanLyricText(text);
              if (env.TASKS_KV) {
                try { await env.TASKS_KV.put(ck, JSON.stringify({ text: clean, model }), { expirationTtl: LYRIC_CACHE_TTL }); } catch { /* ignore */ }
              }
              if (wantsStream) return sseOnce(clean, model, rlHeader);
              return json({ text: clean, model }, 200, rlHeader);
            }
            lastErr = '返回内容过短';
          } catch (e) { lastErr = String(e && e.message || e); }
        }
      }
      await refundLimit(env, 'lyrics', ip, rl.day); // 一条都没写出来，不扣次数
      return json({ error: 'AI 写词暂时不可用：' + lastErr }, 502);
    }

    /* ---- 语音试听（TTS）：key 只在 Worker 侧使用，浏览器不接触第三方 ---- */
    if (url.pathname === '/api/tts' && request.method === 'POST') {
      if (!checkAuth(request, env)) return json({ error: '访问口令不对' }, 401);
      if (!env.POLLINATIONS_KEY) return json({ error: '未配置 POLLINATIONS_KEY，语音试听不可用' }, 503);
      let body;
      try { body = await request.json(); } catch { return json({ error: '请求体需为 JSON' }, 400); }
      const text = body && typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return json({ error: '缺少 text' }, 400);
      if (text.length > 2000) return json({ error: '文本过长（最多 2000 字）' }, 400);
      const voice = TTS_VOICES.includes(body.voice) ? body.voice : 'nova';
      const model = ['openai/tts-1', 'openai/tts-1-hd'].includes(body.model) ? body.model : 'openai/tts-1';
      // 同一文本+音色走缓存：命中时不计次数、不调上游，与写词缓存同策略
      const ck = await ttsCacheKey(text, voice, model);
      if (env.TASKS_KV) {
        try {
          const hit = await env.TASKS_KV.get(ck);
          if (hit) {
            const h = new Headers();
            h.set('Content-Type', 'audio/mpeg');
            h.set('X-Cache', 'HIT');
            h.set('X-Request-Id', requestId);
            h.set('Access-Control-Allow-Origin', '*');
            h.set('Access-Control-Expose-Headers', 'X-RateLimit-Remaining, X-Cache, X-Request-Id');
            return new Response(base64ToArray(hit), { status: 200, headers: h });
          }
        } catch { /* 缓存失败则继续正常请求 */ }
      }
      const ip = clientIp(request);
      const rl = await checkLimit(env, 'tts', ip);
      if (!rl.ok) return json({ error: '今日语音试听次数已用完，明天再试' }, 429, { 'X-RateLimit-Remaining': '0' });
      let up;
      try {
        up = await fetchWithRetry(POLLINATIONS_BASE + '/v1/audio/speech', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + env.POLLINATIONS_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, voice, input: text })
        });
      } catch (e) {
        await refundLimit(env, 'tts', ip, rl.day);
        return json({ error: '语音服务连接失败：' + String(e && e.message || e) }, 502);
      }
      if (!up.ok || !up.body) {
        const detail = (await up.text().catch(() => '')).slice(0, 200);
        await refundLimit(env, 'tts', ip, rl.day);
        return json({ error: '语音生成失败 HTTP ' + up.status + ' ' + detail }, 502);
      }
      const buf = await up.arrayBuffer(); // 先取字节：缓存要写，响应也要用同一份
      if (env.TASKS_KV) {
        try {
          if (buf && buf.byteLength > 0) await env.TASKS_KV.put(ck, arrayToBase64(buf), { expirationTtl: TTS_CACHE_TTL });
        } catch { /* 缓存失败不影响试听 */ }
      }
      const h = new Headers();
      h.set('Content-Type', up.headers.get('Content-Type') || 'audio/mpeg');
      h.set('Cache-Control', 'private, max-age=3600');
      h.set('X-Cache', 'MISS');
      h.set('X-Request-Id', requestId);
      h.set('Access-Control-Allow-Origin', '*');
      h.set('Access-Control-Expose-Headers', 'X-RateLimit-Remaining, X-Cache, X-Request-Id');
      h.set('X-RateLimit-Remaining', String(rl.remaining));
      return new Response(buf, { status: 200, headers: h });
    }

    if (url.pathname === '/api/generate' && request.method === 'POST') {
      if (!checkAuth(request, env)) return json({ error: '访问口令不对' }, 401);
      let body;
      try { body = await request.json(); } catch { return json({ error: '请求体需为 JSON' }, 400); }
      // 先校验入参再计次：参数不对不该扣掉当天出歌额度
      if (!body?.prompt && !body?.lyrics) return json({ error: '缺少 prompt 或 lyrics' }, 400);
      if (body?.lyrics && String(body.lyrics).length > 5000) return json({ error: 'lyrics 过长（最多 5000 字）' }, 400);
      if (body?.prompt && String(body.prompt).length > 2000) return json({ error: 'prompt 过长（最多 2000 字）' }, 400);
      if (body?.title && String(body.title).length > 100) return json({ error: 'title 过长（最多 100 字）' }, 400);
      const ip = clientIp(request);
      const rl = await checkLimit(env, 'generate', ip);
      if (!rl.ok) return json({ error: '今日出歌次数已用完，明天再来（写词和 MV 仍可正常使用）' }, 429, { 'X-RateLimit-Remaining': '0' });
      // 全站每日总名额：个人次数还有，但全站额度用完时不再放行
      const gl = await checkGlobalLimit(env, 'generate', rl.day || isoDay());
      if (gl && !gl.ok) {
        await refundLimit(env, 'generate', ip, rl.day || isoDay()); // 把刚扣的个人次数退回
        return json({ error: '今天全站免费出歌名额用完了，明天再来（写词和 MV 仍可正常使用）' }, 429, { 'X-RateLimit-Remaining': String(rl.remaining) });
      }

      const taskId = crypto.randomUUID();
      const h = { 'X-RateLimit-Remaining': String(rl.remaining) };
      // ip / rlDay 只用于失败退次数，对外返回前由 taskOut 剥掉
      const meta = { createdAt: Date.now(), title: body.title || '未命名', ip, rlDay: rl.day || isoDay() };
      await taskSet(env, taskId, { status: 'queued', ...meta });

      try {
        if (env.SUNO_API_KEY) {
          const base = (env.SUNO_API_BASE || 'https://api.sunoapi.org/api/v1').replace(/\/$/, '');
          const r = await fetch(base + '/generate/music', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + env.SUNO_API_KEY },
            body: JSON.stringify({
              prompt: body.prompt,
              lyrics: body.lyrics,
              instrumental: false,
              model: env.SUNO_MODEL || 'V4_5',
              custom_mode: true,
              title: body.title,
              style: Array.isArray(body.style) ? body.style.join(', ') : body.style,
              call_response: false
            })
          });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(`Suno HTTP ${r.status}: ${JSON.stringify(d).slice(0, 300)}`);
          const id = d?.data?.[0]?.id || d?.taskId || d?.id;
          if (!id) throw new Error('Suno 未返回任务 ID: ' + JSON.stringify(d).slice(0, 300));
          await taskSet(env, taskId, { ...meta, status: 'running', provider: 'suno', remoteId: id });
          return json({ taskId, provider: 'suno' }, 202, h);
        }
        if (env.LYRIA_API_KEY) {
          const base = (env.LYRIA_API_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
          const r = await fetch(`${base}/models/${env.LYRIA_MODEL || 'lyria-3.5'}:generateContent?key=${encodeURIComponent(env.LYRIA_API_KEY)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: `Song title: ${body.title || ''}\nStyle: ${body.prompt || ''}\nLyrics:\n${body.lyrics || ''}` }] }]
            })
          });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(`Lyria HTTP ${r.status}: ${JSON.stringify(d).slice(0, 300)}`);
          const part = d?.candidates?.[0]?.content?.parts?.find(p => p?.inlineData?.data);
          if (!part) throw new Error('Lyria 未返回音频数据: ' + JSON.stringify(d).slice(0, 300));
          const audioUrl = 'data:audio/wav;base64,' + part.inlineData.data;
          await taskSet(env, taskId, { ...meta, status: 'succeeded', provider: 'lyria', audioUrl });
          return json({ taskId, audioUrl, provider: 'lyria' }, 200, h);
        }
        if (env.HF_TOKEN) {
          // 异步：只提交排队拿 event_id，结果由 /api/task/:id 轮询，避免 Worker 长请求超时
          // 账号格（HF GPU 配额）刚被拒过就跳过 token，直接匿名排队
          const sub = await aceSubmit(env, body, { anon: await aceTokenCooled(env) });
          await taskSet(env, taskId, {
            ...meta, status: 'running', provider: 'ace', eventId: sub.eventId, space: sub.space, anon: !!sub.anon,
            // 存一份出歌参数：上游偶发出错时自动重提，不用用户重新点一次
            req: { title: body.title, prompt: body.prompt, lyrics: body.lyrics, style: body.style, mood: body.mood, voice: body.voice, length: body.length }
          });
          return json({ taskId, provider: 'ace', status: 'running' }, 202, h);
        }
        await refundLimit(env, 'generate', ip, meta.rlDay); // 没配引擎，不该扣额度
        return json({ error: '音频引擎未配置：请先在 Worker Settings → Secrets 添加 SUNO_API_KEY / LYRIA_API_KEY / HF_TOKEN。免费 AI 写词仍可直接使用。' }, 503);
      } catch (e) {
        const msg = String(e.message || e);
        if (aceQuotaError(msg) && /ACE 提交失败/.test(msg)) await coolAceToken(env);
        await refundLimit(env, 'generate', ip, meta.rlDay); // 提交失败，退回这次额度
        await taskSet(env, taskId, { ...meta, status: 'failed', error: msg, refunded: true });
        return json({ taskId, status: 'failed', error: msg, quotaRefunded: true }, 502, h);
      }
    }

    const m = url.pathname.match(/^\/api\/task\/([^/]+)$/);
    if (m && request.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      const t = await taskGet(env, id);
      if (!t) return json({ status: 'failed', error: '任务不存在或已过期' }, 404);
      if (t.status === 'cancelled' || await isCancelled(env, id)) {
        if (t.status !== 'cancelled') { t.status = 'cancelled'; t.error = '已取消等待'; await refundTask(env, t); await taskSet(env, id, t); }
        return json(taskOut(t));
      }
      if (t.status === 'running' && t.provider === 'ace') {
        // 同一任务同一时间只让一个请求真的去上游取结果（多标签页 / 慢网络重试会叠出并发轮询）
        const leaseKey = 'task:' + id;
        if (!(await leaseAcquire(env, leaseKey, 90000))) return json({ ...taskOut(t), polling: true });
        try {
        try {
          const remoteUrl = await acePoll(env, t);
          if (await isCancelled(env, id)) {
            t.status = 'cancelled'; t.error = '已取消等待'; await taskSet(env, id, t);
            return json(taskOut(t));
          }
          if (remoteUrl) {
            t.status = 'succeeded';
            t.audioUrl = (await archiveAudio(env, id, remoteUrl, url.origin)) || toProxyUrl(env, remoteUrl, url.origin);
            await taskSet(env, id, t);
            return json(taskOut(t));
          }
          if (Date.now() - (t.createdAt || 0) > ACE_TIMEOUT_MS) {
            t.status = 'failed';
            t.error = 'ACE 生成超时（免费 GPU 排队），稍后再试';
            await refundTask(env, t); // 没出歌，退回当天额度
            await taskSet(env, id, t);
          }
        } catch (e) {
          if (await isCancelled(env, id)) {
            t.status = 'cancelled'; t.error = '已取消等待'; await taskSet(env, id, t);
            return json(taskOut(t));
          }
          // 免费 GPU 偶发被占用：自动重新排队提交一次，用户不用重新点
          if (aceRetryable(e) && (t.aceRetries || 0) < 1 && t.req) {
            try {
              // 首次带 token 提交；上游报错多半是该 HF 账号的 GPU 配额用尽，重试改走匿名
              const sub = await aceSubmit(env, t.req, { anon: true });
              t.aceRetries = 1;
              t.eventId = sub.eventId;
              t.space = sub.space;
              t.anon = true;
              t.status = 'running';
              await taskSet(env, id, t);
              return json(taskOut(t));
            } catch { /* 重提也失败，走下面的失败分支 */ }
          }
          if (!t.anon && aceQuotaError(e && e.message)) await coolAceToken(env);
          t.status = 'failed';
          t.error = String(e.message || e);
          await refundTask(env, t);
          await taskSet(env, id, t);
        }
        } finally {
          await leaseRelease(env, leaseKey);
        }
        return json(taskOut(t));
      }
      if (t.status !== 'running' || t.provider !== 'suno') return json(taskOut(t));
      // 轮询上游 Suno 兼容任务状态
      try {
        const base = (env.SUNO_API_BASE || 'https://api.sunoapi.org/api/v1').replace(/\/$/, '');
        const r = await fetch(`${base}/generate/record-info?taskId=${encodeURIComponent(t.remoteId)}`, {
          headers: { 'Authorization': 'Bearer ' + env.SUNO_API_KEY }
        });
        const d = await r.json().catch(() => ({}));
        const item = d?.data?.response?.sunoData?.[0] || d?.data?.[0];
        const audioUrl = item?.audio_url || item?.audioUrl || item?.stream_url || d?.audioUrl;
        if (audioUrl) { t.status = 'succeeded'; t.audioUrl = (await archiveAudio(env, id, audioUrl, url.origin)) || toProxyUrl(env, audioUrl, url.origin); await taskSet(env, id, t); return json(taskOut(t)); }
        if (d?.data?.status === 'FAILED' || d?.status === 'FAILED') { t.status = 'failed'; t.error = '上游生成失败'; await refundTask(env, t); await taskSet(env, id, t); }
        if (d?.data?.status === 'SUCCESS' && !audioUrl) { t.status = 'failed'; t.error = '上游完成但未返回音频地址'; await refundTask(env, t); await taskSet(env, id, t); }
        return json(taskOut(t));
      } catch (e) {
        return json({ ...taskOut(t), pollError: String(e.message || e) });
      }
    }

    const mc = url.pathname.match(/^\/api\/task\/([^/]+)\/cancel$/);
    if (mc && request.method === 'POST') {
      const id = decodeURIComponent(mc[1]);
      const t = await taskGet(env, id);
      if (!t) return json({ status: 'failed', error: '任务不存在或已过期' }, 404);
      if (t.status === 'running' || t.status === 'queued') {
        t.status = 'cancelled';
        t.error = '已取消等待';
        await refundTask(env, t); // 用户自己取消，不算用掉一次
        await markCancelled(env, id);
        await taskSet(env, id, t);
      }
      return json({ status: t.status, note: '已停止轮询；ACE 远端任务可能仍会跑完，但结果不再保存' });
    }

    /* ---- 轻量埋点：前端上报使用数据，用于监控引擎可用性 ---- */
    if (url.pathname === '/api/metrics' && request.method === 'POST') {
      // 公开端点：只收固定事件名、限 1KB 请求体、不落 IP，避免被当成 KV 写入器刷爆
      const rawBody = await request.text().catch(() => '');
      if (!rawBody || rawBody.length > 1024) return json({ ok: false, error: '请求体为空或过大' }, 400);
      let d;
      try { d = JSON.parse(rawBody); } catch { return json({ ok: false }, 400); }
      const event = String(d && d.event || '');
      if (!METRIC_EVENTS.has(event)) return json({ ok: false, error: '未知事件' }, 400);
      const entry = {
        at: new Date().toISOString(),
        event,
        provider: String(d.provider || '').slice(0, 20),
        ok: !!d.ok,
        ms: Math.max(0, Math.min(600000, Number(d.ms) || 0)),
        error: String(d.error || '').slice(0, 120) // 失败时带上原因，方便看公共 GPU 到底卡在哪
      };
      const mday = entry.at.slice(0, 10);
      // 优先写 D1（append-only，不会像 KV 的读-改-写那样被并发覆盖、超过 500 条还丢最老的）
      if (env.RATE_DB) {
        try {
          await env.RATE_DB.prepare('INSERT INTO metrics (at, day, event, provider, ok, ms, error) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .bind(entry.at, mday, entry.event, entry.provider, entry.ok ? 1 : 0, entry.ms, entry.error).run();
          if (metricsCleanDay !== mday) {
            metricsCleanDay = mday;
            const cutoff = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
            await env.RATE_DB.prepare('DELETE FROM metrics WHERE day < ?').bind(cutoff).run().catch(() => {});
          }
          return json({ ok: true });
        } catch { /* D1 写失败退回 KV */ }
      }
      if (env.TASKS_KV) {
        try {
          const key = `metric:${mday}:${event}`;
          const raw = await env.TASKS_KV.get(key);
          const arr = raw ? JSON.parse(raw) : [];
          arr.push(entry);
          if (arr.length > 500) arr.splice(0, arr.length - 500);
          await env.TASKS_KV.put(key, JSON.stringify(arr), { expirationTtl: 86400 });
        } catch { /* ignore */ }
      }
      return json({ ok: true });
    }

    /* ---- 埋点读取端（管理用，需 ACCESS_TOKEN）：按天汇总各事件成功率和错误分布 ---- */
    if (url.pathname === '/api/stats' && request.method === 'GET') {
      if (!env.ACCESS_TOKEN || request.headers.get('Authorization') !== 'Bearer ' + env.ACCESS_TOKEN) {
        return json({ error: '需要管理口令：Authorization: Bearer <ACCESS_TOKEN>' }, 403);
      }
      const day = String(url.searchParams.get('day') || isoDay()).slice(0, 10);
      // D1 里按天取（失败再退回 KV）
      let d1rows = null;
      if (env.RATE_DB) {
        try {
          const res = await env.RATE_DB.prepare('SELECT event, provider, ok, ms, error FROM metrics WHERE day = ? LIMIT 20000').bind(day).all();
          d1rows = res.results || [];
        } catch { d1rows = null; }
      }
      const events = {};
      for (const ev of METRIC_EVENTS) {
        let arr = [];
        if (d1rows) {
          arr = d1rows.filter(r => r && r.event === ev).map(r => ({ ok: !!r.ok, ms: r.ms, error: r.error }));
        } else {
          let raw = null;
          if (env.TASKS_KV) { try { raw = await env.TASKS_KV.get(`metric:${day}:${ev}`); } catch { /* ignore */ } }
          try { arr = raw ? JSON.parse(raw) || [] : []; } catch { arr = []; }
        }
        const errs = new Map();
        let ok = 0, msSum = 0;
        for (const e of arr) {
          if (e && e.ok) ok++;
          msSum += Number(e && e.ms) || 0;
          if (e && !e.ok && e.error) {
            const k = String(e.error).slice(0, 80);
            errs.set(k, (errs.get(k) || 0) + 1);
          }
        }
        events[ev] = {
          total: arr.length,
          ok,
          failed: arr.length - ok,
          avgMs: arr.length ? Math.round(msSum / arr.length) : 0,
          topErrors: [...errs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([error, count]) => ({ error, count }))
        };
      }
      return json({ ok: true, day, events });
    }

    /* ---- 作品分享：存一份只读快照到 KV，30 天有效 ---- */
    if (url.pathname === '/api/share' && request.method === 'POST') {
      if (!env.TASKS_KV) return json({ error: '分享需要 KV 存储，当前未配置' }, 503);
      const rawBody = await request.text().catch(() => '');
      if (!rawBody || rawBody.length > 8192) return json({ error: '内容为空或过大' }, 400);
      let d;
      try { d = JSON.parse(rawBody); } catch { return json({ error: '内容不是合法 JSON' }, 400); }
      const song = sharePayload(d);
      if (!song) return json({ error: '缺少标题或歌词' }, 400);
      // 先校验再计次；分享是公开写 KV 的入口，按 IP 限流（20 次/天，避免被当成免费图床刷）
      const rl = await checkLimit(env, 'share', clientIp(request));
      if (!rl.ok) return json({ error: '今天分享次数已用完，明天再试' }, 429, { 'X-RateLimit-Remaining': '0' });
      const id = crypto.randomUUID().slice(0, 8);
      // 分享前把音频再存一份（share-<id>）：原来的临时链接会过期，朋友隔天打开就播不了
      if (song.audioUrl) {
        try {
          let u = null;
          try { u = new URL(song.audioUrl, url.origin); } catch { u = null; }
          let archived = null;
          if (u && u.origin === url.origin && /^\/api\/file\/(ol\/)?audio\//.test(u.pathname)) {
            const buf = await ownAudioBytes(env, u.pathname);
            if (buf) archived = await storeAudioBuffer(env, 'share-' + id, buf, audioMimeByExt(u.pathname.split('.').pop()), url.origin);
          } else if (u) {
            // /api/audio?u=…（代理地址）或上游直链：取出真实来源再转存
            const raw = u.origin === url.origin && u.pathname === '/api/audio'
              ? String(u.searchParams.get('u') || '')
              : u.toString();
            try {
              const src = new URL(raw);
              if (proxyAllowed(env, src)) archived = await archiveAudio(env, 'share-' + id, src.toString(), url.origin);
            } catch { /* ignore */ }
          }
          if (archived) song.audioUrl = archived;
        } catch { /* 转存失败不影响分享，音轨可能过期满 */ }
      }
      try {
        await env.TASKS_KV.put('share:' + id, JSON.stringify(song), { expirationTtl: SHARE_TTL });
        // 创建者凭证只存在服务端：撤销时比对，别人拿到分享 id 也删不了
        const revokeToken = String(d && d.revokeToken || '');
        if (/^[A-Za-z0-9_-]{16,64}$/.test(revokeToken)) {
          await env.TASKS_KV.put('share-owner:' + id, revokeToken, { expirationTtl: SHARE_TTL });
        }
      } catch { return json({ error: '分享保存失败，请稍后再试' }, 503); }
      return json({ ok: true, id, url: `${url.origin}/?song=${id}` });
    }

    /* ---- 撤销自己的分享：必须带创建时给的那串 revokeToken ---- */
    const mrev = url.pathname.match(/^\/api\/share\/([A-Za-z0-9_-]{4,32})\/revoke$/);
    if (mrev && request.method === 'POST') {
      if (!env.TASKS_KV) return json({ error: '分享需要 KV 存储，当前未配置' }, 503);
      const id = mrev[1];
      if (!shareIdOk(id)) return json({ error: '分享链接无效' }, 400);
      const body = await request.json().catch(() => null);
      const token = String(body && body.token || '');
      const owner = await env.TASKS_KV.get('share-owner:' + id).catch(() => null);
      if (!owner || !token || owner !== token) return json({ error: '只有创建者能撤销这条分享' }, 403);
      await env.TASKS_KV.delete('share:' + id).catch(() => {});
      await env.TASKS_KV.delete('share-owner:' + id).catch(() => {});
      return json({ ok: true });
    }

    if (url.pathname.startsWith('/api/share/') && request.method === 'GET') {
      const id = url.pathname.slice('/api/share/'.length);
      if (!shareIdOk(id)) return json({ error: '分享链接无效' }, 400);
      let raw = null;
      if (env.TASKS_KV) { try { raw = await env.TASKS_KV.get('share:' + id); } catch { /* ignore */ } }
      if (!raw) return json({ error: '分享已过期或不存在' }, 404);
      try {
        return json({ ok: true, song: JSON.parse(raw) });
      } catch {
        return json({ error: '分享内容损坏' }, 500);
      }
    }

    const mf = url.pathname.match(/^\/api\/file\/(audio\/[A-Za-z0-9_-]+\.(wav|mp3|ogg))$/);
    if (mf && request.method === 'GET') {
      const key = mf[1];
      const ext = mf[2];
      const h = new Headers();
      h.set('Content-Type', ext === 'mp3' ? 'audio/mpeg' : ext === 'ogg' ? 'audio/ogg' : 'audio/wav');
      h.set('Cache-Control', 'public, max-age=31536000, immutable');
      h.set('Access-Control-Allow-Origin', '*');
      h.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      h.set('Accept-Ranges', 'bytes');

      // 优先 R2（永久归档），没开 R2 时读 KV 兜底（30 天）
      let total = null;
      let readRange = null;
      if (env.AUDIO_BUCKET) {
        // 先 head 拿总长度，再按 Range 只取需要的片段（Safari / iOS 拖动进度条必须 206）
        let meta = null;
        try { meta = await env.AUDIO_BUCKET.head(key); } catch { /* ignore */ }
        total = meta ? Number(meta.size) : null;
        if (meta && meta.httpMetadata?.contentType) h.set('Content-Type', meta.httpMetadata.contentType);
        readRange = async (rg) => {
          const obj = rg
            ? await env.AUDIO_BUCKET.get(key, { range: { offset: rg.start, length: rg.end - rg.start + 1 } })
            : await env.AUDIO_BUCKET.get(key);
          return obj ? obj.body : null;
        };
      } else if (env.TASKS_KV) {
        let raw = null;
        try { raw = await env.TASKS_KV.get(key); } catch { /* ignore */ }
        if (!raw) return json({ error: '音频不存在' }, 404);
        const bytes = base64ToArray(raw);
        total = bytes.length;
        readRange = async (rg) => (rg ? bytes.subarray(rg.start, rg.end + 1) : bytes);
      } else {
        return json({ error: '音频不存在' }, 404);
      }

      const rg = parseRange(request.headers.get('Range'), total);
      if (rg === 'invalid') {
        h.set('Content-Range', `bytes */${total}`);
        return new Response(null, { status: 416, headers: h });
      }
      if (rg) {
        const body = await readRange(rg);
        if (!body) return json({ error: '音频不存在' }, 404);
        h.set('Content-Range', `bytes ${rg.start}-${rg.end}/${total}`);
        h.set('Content-Length', String(rg.end - rg.start + 1));
        return new Response(body, { status: 206, headers: h });
      }
      const body = await readRange(null);
      if (!body) return json({ error: '音频不存在' }, 404);
      if (total) h.set('Content-Length', String(total));
      return new Response(body, { headers: h });
    }

    /* ---- 天翼云盘里的成曲（OpenList WebDAV 转存）：凭据只在 Worker 里，浏览器只能读 audio/ 下的文件 ---- */
    const mol = url.pathname.match(/^\/api\/file\/ol\/(audio\/[A-Za-z0-9_-]+\.(wav|mp3|ogg))$/);
    if (mol && request.method === 'GET') {
      const cfg = await openListConfig(env);
      if (!cfg) return json({ error: '音频不存在' }, 404);
      const key = mol[1];
      const h = new Headers();
      h.set('Content-Type', audioMimeByExt(mol[2]));
      h.set('Cache-Control', 'public, max-age=86400');
      h.set('Accept-Ranges', 'bytes');
      h.set('Access-Control-Allow-Origin', '*');
      h.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      const range = request.headers.get('Range');
      let up;
      try {
        const hdrs = { Authorization: cfg.auth, 'User-Agent': OPENLIST_UA };
        if (range) hdrs.Range = range;
        up = await fetch(openListUrl(cfg, key), { headers: hdrs });
      } catch { return json({ error: '云盘音频读取失败' }, 502); }
      if (!up.ok && up.status !== 206) return json({ error: '云盘音频不存在' }, up.status === 404 ? 404 : 502);
      const cl = up.headers.get('Content-Length');
      if (cl) h.set('Content-Length', cl);
      const cr = up.headers.get('Content-Range');
      if (cr) h.set('Content-Range', cr);
      return new Response(up.body, { status: up.status === 206 ? 206 : 200, headers: h });
    }

    return json({ error: 'Not Found' }, 404);
  }
};
