/**
 * Worker 单元测试 —— 只测纯函数（不涉及真实网络请求）
 * 用法：npx vitest run tests/worker.test.js
 */

import { describe, it, expect } from 'vitest';

// ---- 从 worker/index.js 导出的纯函数 ----
// 实际部署时这些函数在 Worker isolate 内，这里用 copy 测试逻辑

// 复制自 worker/index.js 的纯函数（保持同步）
function secondsUntilEndOfDay() {
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + 86400000);
  return Math.max(1, Math.ceil((end.getTime() - now.getTime()) / 1000));
}

function aceBpm(mood) {
  if (mood && (mood.includes('燃') || mood.includes('史诗'))) return 118;
  if (mood && (mood.includes('松弛') || mood.includes('治愈'))) return 76;
  return 92;
}

function aceDuration(length) {
  return length === 'short' ? 60 : length === 'long' ? 210 : 150;
}

function cleanLyricsForAce(lyrics) {
  return String(lyrics || '').split('\n').map(line => {
    const s = line.trim();
    if (!s || /^[（(].*[）)]$/.test(s)) return '';
    const tag = s.match(/^\[([^\]]+)\]$/);
    if (tag) return '[' + tag[1].split('·')[0].trim() + ']';
    return s;
  }).filter(Boolean).join('\n').trim();
}

function proxyAllowed(suffixes, target) {
  if (!target || target.protocol !== 'https:') return false;
  const h = target.hostname.toLowerCase();
  return suffixes.some(s => h === s || h.endsWith('.' + s));
}

function toProxyUrl(raw, origin, suffixes) {
  if (!raw || !/^https:/i.test(raw)) return raw;
  try {
    if (!proxyAllowed(suffixes, new URL(raw))) return raw;
    return `${origin}/api/audio?u=${encodeURIComponent(raw)}`;
  } catch { return raw; }
}

describe('secondsUntilEndOfDay', () => {
  it('返回正整数', () => {
    const s = secondsUntilEndOfDay();
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThanOrEqual(86400);
  });
});

describe('aceBpm', () => {
  it('燃系返回 118', () => { expect(aceBpm('热血燃向')).toBe(118); });
  it('史诗返回 118', () => { expect(aceBpm('史诗宏大')).toBe(118); });
  it('松弛返回 76', () => { expect(aceBpm('松弛慵懒')).toBe(76); });
  it('治愈返回 76', () => { expect(aceBpm('温柔治愈')).toBe(76); });
  it('默认返回 92', () => { expect(aceBpm('遗憾怀旧')).toBe(92); });
});

describe('aceDuration', () => {
  it('short 返回 60', () => { expect(aceDuration('short')).toBe(60); });
  it('normal 返回 150', () => { expect(aceDuration('normal')).toBe(150); });
  it('long 返回 210', () => { expect(aceDuration('long')).toBe(210); });
  it('未知返回 150', () => { expect(aceDuration('unknown')).toBe(150); });
});

describe('cleanLyricsForAce', () => {
  it('去掉舞台说明', () => {
    const input = '[Intro · 曲风 / 情绪]\n（前奏渐入，钢琴铺底）\n第一句\n\n第二句';
    const out = cleanLyricsForAce(input);
    expect(out).toBe('[Intro]\n第一句\n第二句');
  });
  it('空输入返回空', () => { expect(cleanLyricsForAce('')).toBe(''); });
  it('null 安全', () => { expect(cleanLyricsForAce(null)).toBe(''); });
});

describe('proxyAllowed', () => {
  const suffixes = ['hf.space', 'suno.ai', 'sunoapi.org'];
  it('允许 hf.space', () => { expect(proxyAllowed(suffixes, new URL('https://xxx.hf.space/api'))).toBe(true); });
  it('拒绝未知域名', () => { expect(proxyAllowed(suffixes, new URL('https://evil.com'))).toBe(false); });
  it('拒绝 http', () => { expect(proxyAllowed(suffixes, new URL('http://hf.space'))).toBe(false); });
});

describe('toProxyUrl', () => {
  const suffixes = ['hf.space'];
  const origin = 'https://song-studio-api.example';
  it('白名单域名走代理', () => {
    expect(toProxyUrl('https://xxx.hf.space/audio.wav', origin, suffixes))
      .toBe(`${origin}/api/audio?u=${encodeURIComponent('https://xxx.hf.space/audio.wav')}`);
  });
  it('未知域名不代理', () => {
    expect(toProxyUrl('https://evil.com/audio.wav', origin, suffixes))
      .toBe('https://evil.com/audio.wav');
  });
  it('data: 不代理', () => {
    expect(toProxyUrl('data:audio/wav;base64,...', origin, suffixes))
      .toBe('data:audio/wav;base64,...');
  });
});

// ---- v1.10 原子限流：直接把 worker/index.js 的函数抠出来真跑 ----
import { readFileSync } from 'node:fs';

function loadWorkerFn(name, fetchImpl = fetch, extra = {}) {
  const src = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  let start = src.indexOf('async function ' + name + '(');
  if (start < 0) start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('missing ' + name);
  let depth = 0, i = src.indexOf('{', start), bodyStart = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  const code = src.slice(start, i + 1);
  const extraNames = Object.keys(extra);
  return new Function('secondsUntilEndOfDay', 'fetch', ...extraNames, code + '; return ' + name + ';')(
    secondsUntilEndOfDay, fetchImpl, ...extraNames.map(k => extra[k])
  );
}

// v1.13：checkLimitAtomic / checkLimitD1 / refundLimit 现在引用这些模块级小函数，测试时显式传入
const RATE_DEPS = {
  isoDay: (d = new Date()) => d.toISOString().slice(0, 10),
  rateKey: (day, kind, ip) => `rl:${day}:${kind}:${ip}`,
  dayMinus: (day, days) => { const x = new Date(day + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - days); return x.toISOString().slice(0, 10); }
};

describe('checkLimitAtomic', () => {
  it('未配置 Upstash 时返回 null，回落本地策略', async () => {
    const fn = loadWorkerFn('checkLimitAtomic', fetch, RATE_DEPS);
    expect(await fn({}, 'generate', '1.2.3.4', 12)).toBe(null);
  });
  it('Redis INCR 原子自增，跨 isolate 严格计数', async () => {
    const store = new Map();
    const fakeFetch = async (url, opts) => {
      const cmds = JSON.parse(opts.body);
      for (const [op, key, ttl] of cmds) {
        if (op === 'INCR') store.set(key, (store.get(key) || 0) + 1);
        if (op === 'EXPIRE') store.set(key + ':ttl', ttl);
      }
      return { ok: true, json: async () => cmds.map(([op, key]) => ({ result: op === 'INCR' ? store.get(key) : 1 })) };
    };
    const fn = loadWorkerFn('checkLimitAtomic', fakeFetch, RATE_DEPS);
    const env = { UPSTASH_REDIS_REST_URL: 'https://example.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'tok' };
    const r1 = await fn(env, 'generate', '1.2.3.4', 2);
    const r2 = await fn(env, 'generate', '1.2.3.4', 2);
    const r3 = await fn(env, 'generate', '1.2.3.4', 2);
    expect(r1).toEqual({ ok: true, remaining: 1, backend: 'redis', day: expect.any(String) });
    expect(r2).toEqual({ ok: true, remaining: 0, backend: 'redis', day: expect.any(String) });
    expect(r3).toEqual({ ok: false, remaining: 0, backend: 'redis', day: expect.any(String) });
    expect([...store.keys()].some(k => k.endsWith(':ttl'))).toBe(true);
  });
  it('Redis 故障时返回 null 不阻断请求', async () => {
    const fn = loadWorkerFn('checkLimitAtomic', async () => { throw new Error('network down'); }, RATE_DEPS);
    expect(await fn({ UPSTASH_REDIS_REST_URL: 'https://x', UPSTASH_REDIS_REST_TOKEN: 't' }, 'generate', '1.2.3.4', 12)).toBe(null);
  });
});

describe('lyricProviders（写词通道顺序）', () => {
  const fn = loadWorkerFn('lyricProviders', fetch, {
    POLLINATIONS_BASE: 'https://gen.pollinations.ai',
    GEMINI_OFFICIAL_BASE: 'https://generativelanguage.googleapis.com/v1beta/openai'
  });

  it('配了 GEMINI_API_KEY：官方 Gemini 排第一，反代第二，Pollinations 兜底', () => {
    const p = fn({ GEMINI_API_KEY: 'g', POLLINATIONS_KEY: 'p' });
    expect(p.map(x => x.id)).toEqual(['gemini', 'gemini-proxy', 'pollinations']);
    expect(p[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(p[0].models).toEqual(['gemini-flash-lite-latest', 'gemini-2.5-flash']);
    expect(p[0].key).toBe('g');
    expect(p[0].extra.max_tokens).toBe(1500);
    expect(p[1].url).toBe('https://ge.1211.cc.cd/v1/chat/completions');
    expect(p[1].models).toEqual(['models/gemini-3.5-flash-lite']);
    expect(p[2].url).toBe('https://gen.pollinations.ai/v1/chat/completions');
    expect(p[2].models).toEqual(['openai/gpt-5.4-nano', 'tencent/hy4.1-flash']);
  });

  it('没配 Gemini：只有 Pollinations；没配 POLLINATIONS_KEY 走匿名端点', () => {
    const p = fn({});
    expect(p.map(x => x.id)).toEqual(['pollinations']);
    expect(p[0].url).toBe('https://text.pollinations.ai/openai');
    expect(p[0].key).toBe('');
    expect(p[0].models).toEqual(['openai', 'openai-fast']);
  });

  it('GEMINI_BASE / GEMINI_MODEL 可覆盖，地址尾斜杠会去掉', () => {
    const p = fn({ GEMINI_API_KEY: 'g', GEMINI_BASE: 'https://x.example/v1/', GEMINI_MODEL: 'models/foo' });
    expect(p[1].url).toBe('https://x.example/v1/chat/completions');
    expect(p[1].models).toEqual(['models/foo']);
  });

  it('GEMINI_PROXY_ONLY=1：只走反代，不打官方端点', () => {
    const p = fn({ GEMINI_API_KEY: 'g', GEMINI_PROXY_ONLY: '1' });
    expect(p.map(x => x.id)).toEqual(['gemini-proxy', 'pollinations']);
    expect(p[0].url).toBe('https://ge.1211.cc.cd/v1/chat/completions');
  });

  it('env 为空也不炸', () => {
    expect(fn(undefined).map(x => x.id)).toEqual(['pollinations']);
    expect(fn(null).map(x => x.id)).toEqual(['pollinations']);
  });
});

// ---- v1.13 限流退次数 / 内部字段剥离 / ACE 瞬时错误重试 ----
describe('taskOut / aceRetryable（v1.13）', () => {
  it('taskOut 剥掉 ip / rlDay / req，其余字段原样保留', () => {
    const fn = loadWorkerFn('taskOut');
    const t = fn({ id: 't1', status: 'running', ip: '1.2.3.4', rlDay: '2027-01-01', req: { title: 'x' }, audioUrl: 'u' });
    expect(t).toEqual({ id: 't1', status: 'running', audioUrl: 'u' });
  });
  it('aceRetryable 只认瞬时错误，超时和取消不算', () => {
    const fn = loadWorkerFn('aceRetryable');
    expect(fn(new Error('ACE 上游报错（免费 GPU 可能被占用或配额用尽），稍后再试'))).toBe(true);
    expect(fn(new Error('ACE 取结果失败 HTTP 502'))).toBe(true);
    expect(fn(new Error('ACE 生成超时（免费 GPU 排队），稍后再试'))).toBe(false);
    expect(fn('已取消等待')).toBe(false);
    expect(fn(null)).toBe(false);
  });
});

describe('checkLimitD1（v1.13 强一致限流）', () => {
  it('UPSERT ... RETURNING n 原子计数，第 3 次超限', async () => {
    let n = 0;
    const db = { prepare: () => ({ bind: () => ({ first: async () => ({ n: ++n }), run: async () => ({ meta: { changes: 0 } }) }) }) };
    const fn = loadWorkerFn('checkLimitD1', fetch, RATE_DEPS);
    const env = { RATE_DB: db };
    expect(await fn(env, 'generate', '1.2.3.4', 2, '2027-01-01')).toEqual({ ok: true, remaining: 1, backend: 'd1' });
    expect(await fn(env, 'generate', '1.2.3.4', 2, '2027-01-01')).toEqual({ ok: true, remaining: 0, backend: 'd1' });
    expect(await fn(env, 'generate', '1.2.3.4', 2, '2027-01-01')).toEqual({ ok: false, remaining: 0, backend: 'd1' });
  });
  it('每天第一次出歌顺手清理 7 天前旧行', async () => {
    const calls = [];
    const db = { prepare: (sql) => ({ bind: (...a) => ({ first: async () => ({ n: 1 }), run: async () => { calls.push([sql, ...a]); return { meta: { changes: 1 } }; } }) }) };
    const fn = loadWorkerFn('checkLimitD1', fetch, RATE_DEPS);
    await fn({ RATE_DB: db }, 'generate', '1.2.3.4', 12, '2027-01-08');
    expect(calls.length).toBe(1);
    expect(calls[0][0]).toMatch(/DELETE FROM rate_limits WHERE day </);
    expect(calls[0][1]).toBe('2027-01-01');
  });
  it('没配 RATE_DB 或 D1 报错时返回 null，让后面后端兜底', async () => {
    const fn = loadWorkerFn('checkLimitD1', fetch, RATE_DEPS);
    expect(await fn({}, 'generate', '1.2.3.4', 12, '2027-01-01')).toBe(null);
    expect(await fn(null, 'generate', '1.2.3.4', 12, '2027-01-01')).toBe(null);
    const boom = { prepare: () => { throw new Error('D1 down'); } };
    expect(await fn({ RATE_DB: boom }, 'generate', '1.2.3.4', 12, '2027-01-01')).toBe(null);
  });
});

describe('refundLimit（v1.13 失败退次数）', () => {
  it('D1 后端把当日计数减 1', async () => {
    const calls = [];
    const db = { prepare: (sql) => ({ bind: (...a) => ({ run: async () => { calls.push([sql, ...a]); return { meta: { changes: 1 } }; } }) }) };
    const fn = loadWorkerFn('refundLimit', fetch, { ...RATE_DEPS, RL_MEM: new Map() });
    const ok = await fn({ RATE_DB: db }, 'generate', '1.2.3.4', '2027-01-01');
    expect(ok).toBe(true);
    expect(calls[0][0]).toMatch(/UPDATE rate_limits SET n = n - 1/);
    expect(calls[0][1]).toBe('rl:2027-01-01:generate:1.2.3.4');
  });
  it('内存计数也能退回去', async () => {
    const mem = new Map([['rl:2027-01-01:generate:1.2.3.4', { count: 3, day: '2027-01-01', exp: Date.now() + 60000 }]]);
    const fn = loadWorkerFn('refundLimit', fetch, { ...RATE_DEPS, RL_MEM: mem });
    expect(await fn({}, 'generate', '1.2.3.4', '2027-01-01')).toBe(true);
    expect(mem.get('rl:2027-01-01:generate:1.2.3.4').count).toBe(2);
  });
});

describe('ACE 备用 Space 池（v1.14）', () => {
  const DEPS = { ACE_SPACE_DEFAULT: 'https://a.hf.space' };
  it('没配 ACE_SPACE 时用默认 Space', () => {
    const fn = loadWorkerFn('aceSpaces', fetch, DEPS);
    expect(fn({})).toEqual(['https://a.hf.space']);
    expect(fn(null)).toEqual(['https://a.hf.space']);
  });
  it('支持逗号/中文逗号/空白分隔，去掉尾部斜杠并去重', () => {
    const fn = loadWorkerFn('aceSpaces', fetch, DEPS);
    expect(fn({ ACE_SPACE: 'https://a.hf.space/, https://b.hf.space，https://a.hf.space' }))
      .toEqual(['https://a.hf.space', 'https://b.hf.space']);
    expect(fn({ ACE_SPACE: '  ,  ' })).toEqual(['https://a.hf.space']);
  });
  it('第一个 Space 提交失败时自动换下一个', async () => {
    const calls = [];
    const fakeFetch = async (url) => {
      calls.push(url);
      if (url.startsWith('https://a.hf.space')) {
        return { ok: false, status: 503, text: async () => 'busy' };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ event_id: 'evt-1' }) };
    };
    const fn = loadWorkerFn('aceSubmit', fakeFetch, {
      aceSpaces: () => ['https://a.hf.space', 'https://b.hf.space'],
      aceCaption: () => 'cap',
      cleanLyricsForAce: (x) => x,
      aceDuration: () => 60,
      sleep: async () => {},
      aceSpaceParams: async () => null,
      aceBuildData: (p, o, legacy) => legacy,
      ACE_SPACE_PARAMS: new Map()
    });
    const r = await fn({ HF_TOKEN: 't' }, { voice: '女声', lyrics: 'hello', length: 'short' });
    expect(r.eventId).toBe('evt-1');
    expect(r.space).toBe('https://b.hf.space');
    expect(calls[0]).toContain('a.hf.space');
    expect(calls.some(u => u.includes('b.hf.space'))).toBe(true);
  });
});

// ---- v1.14 全站每日总上限 ----
describe('checkGlobalLimit / refundGlobalLimit（v1.14 全站总名额）', () => {
  const GLOBAL_DEPS = {
    ...RATE_DEPS,
    RL_MEM: new Map(),
    GLOBAL_LIMITS: { generate: 200 }
  };

  it('D1 原子计数：第 3 次超全站上限', async () => {
    let n = 0;
    const db = { prepare: () => ({ bind: () => ({ first: async () => ({ n: ++n }), run: async () => ({ meta: { changes: 0 } }) }) }) };
    const fn = loadWorkerFn('checkGlobalLimit', fetch, GLOBAL_DEPS);
    const env = { RATE_DB: db, GLOBAL_DAILY_LIMIT: '2' };
    expect(await fn(env, 'generate', '2027-01-01')).toEqual({ ok: true, remaining: 1, backend: 'd1', day: '2027-01-01' });
    expect(await fn(env, 'generate', '2027-01-01')).toEqual({ ok: true, remaining: 0, backend: 'd1', day: '2027-01-01' });
    expect(await fn(env, 'generate', '2027-01-01')).toEqual({ ok: false, remaining: 0, backend: 'd1', day: '2027-01-01' });
  });

  it('没配 D1 时走内存 + KV，仍能拦住超限', async () => {
    const store = new Map();
    const kv = { get: async k => store.get(k), put: async (k, v) => store.set(k, v) };
    const fn = loadWorkerFn('checkGlobalLimit', fetch, { ...GLOBAL_DEPS, RL_MEM: new Map() });
    const env = { TASKS_KV: kv, GLOBAL_DAILY_LIMIT: '2' };
    expect((await fn(env, 'generate', '2027-01-01')).ok).toBe(true);
    expect((await fn(env, 'generate', '2027-01-01')).ok).toBe(true);
    const third = await fn(env, 'generate', '2027-01-01');
    expect(third.ok).toBe(false);
    expect(third.backend).toBe('kv');
  });

  it('该 kind 没启用总上限时返回 null', async () => {
    const fn = loadWorkerFn('checkGlobalLimit', fetch, GLOBAL_DEPS);
    expect(await fn({}, 'lyrics', '2027-01-01')).toBe(null);
  });

  it('refundGlobalLimit 能把多扣的一次退回去', async () => {
    const store = new Map();
    const kv = { get: async k => store.get(k), put: async (k, v) => store.set(k, v) };
    const mem = new Map();
    const fn = loadWorkerFn('checkGlobalLimit', fetch, { ...GLOBAL_DEPS, RL_MEM: mem });
    const refund = loadWorkerFn('refundGlobalLimit', fetch, { ...GLOBAL_DEPS, RL_MEM: mem });
    const env = { TASKS_KV: kv, GLOBAL_DAILY_LIMIT: '1' };
    expect((await fn(env, 'generate', '2027-01-01')).ok).toBe(true);
    expect((await fn(env, 'generate', '2027-01-01')).ok).toBe(false);
    await refund(env, 'generate', '2027-01-01');
    expect((await fn(env, 'generate', '2027-01-01')).ok).toBe(true);
  });
});

// ---- v1.17：/api/quota 与 /api/share 背后的纯函数 ----
const QUOTA_DEPS = {
  isoDay: () => '2027-01-01',
  rateKey: (day, kind, ip) => `rl:${day}:${kind}:${ip}`,
  RL_MEM: new Map()
};

describe('peekLimit（只读已用次数）', () => {
  it('优先读 D1 的 rate_limits 行', async () => {
    const fn = loadWorkerFn('peekLimit', fetch, QUOTA_DEPS);
    const env = {
      RATE_DB: {
        prepare: () => ({ bind: () => ({ first: async () => ({ n: 3 }) }) })
      }
    };
    expect(await fn(env, 'generate', '1.2.3.4')).toBe(3);
  });

  it('D1 查询报错时回落到内存计数', async () => {
    const mem = new Map([['rl:2027-01-01:generate:1.2.3.4', { day: '2027-01-01', count: 5 }]]);
    const fn = loadWorkerFn('peekLimit', fetch, { ...QUOTA_DEPS, RL_MEM: mem });
    const env = { RATE_DB: { prepare: () => ({ bind: () => ({ first: async () => { throw new Error('d1 down'); } }) }) } };
    expect(await fn(env, 'generate', '1.2.3.4')).toBe(5);
  });

  it('内存里是昨天的计数就按 0 算', async () => {
    const mem = new Map([['rl:2027-01-01:generate:1.2.3.4', { day: '2026-12-31', count: 9 }]]);
    const fn = loadWorkerFn('peekLimit', fetch, { ...QUOTA_DEPS, RL_MEM: mem });
    expect(await fn({}, 'generate', '1.2.3.4')).toBe(0);
  });

  it('没有 D1/内存时读 KV', async () => {
    const fn = loadWorkerFn('peekLimit', fetch, { ...QUOTA_DEPS, RL_MEM: new Map() });
    const env = { TASKS_KV: { get: async () => '7' } };
    expect(await fn(env, 'lyrics', '1.2.3.4')).toBe(7);
  });
});

describe('parseRange', () => {
  it('普通区间', () => {
    const fn = loadWorkerFn('parseRange');
    expect(fn('bytes=0-99', 200)).toEqual({ start: 0, end: 99 });
  });
  it('后缀区间取最后 N 字节', () => {
    const fn = loadWorkerFn('parseRange');
    expect(fn('bytes=-50', 200)).toEqual({ start: 150, end: 199 });
  });
  it('没有总长度就退回全量 200', () => {
    const fn = loadWorkerFn('parseRange');
    expect(fn('bytes=0-10', 0)).toBe(null);
    expect(fn('', 100)).toBe(null);
  });
  it('越界区间判为 invalid', () => {
    const fn = loadWorkerFn('parseRange');
    expect(fn('bytes=500-', 200)).toBe('invalid');
  });
});

describe('sharePayload', () => {
  it('缺标题或歌词返回 null', () => {
    const fn = loadWorkerFn('sharePayload');
    expect(fn({ title: 'x' })).toBe(null);
    expect(fn({ lyrics: 'x' })).toBe(null);
  });
  it('只接受 https 音频链接，非 https 清空', () => {
    const fn = loadWorkerFn('sharePayload');
    expect(fn({ title: 't', lyrics: 'l', audioUrl: 'javascript:alert(1)' }).audioUrl).toBe('');
    expect(fn({ title: 't', lyrics: 'l', audioUrl: 'https://a.example/x.mp3' }).audioUrl).toBe('https://a.example/x.mp3');
  });
  it('风格最多留 6 个、歌词截到 5000 字', () => {
    const fn = loadWorkerFn('sharePayload');
    const out = fn({ title: 't', lyrics: 'a'.repeat(6000), styles: ['1', '2', '3', '4', '5', '6', '7', '8'] });
    expect(out.styles).toHaveLength(6);
    expect(out.lyrics.length).toBe(5000);
  });
});

describe('shareIdOk', () => {
  it('接受正常短 id', () => {
    const fn = loadWorkerFn('shareIdOk');
    expect(fn('a1B2c3D4')).toBe(true);
    expect(fn('ab_12')).toBe(true);
  });
  it('拒绝路径穿越和过长 id', () => {
    const fn = loadWorkerFn('shareIdOk');
    expect(fn('../etc')).toBe(false);
    expect(fn('abc')).toBe(false);
    expect(fn('a'.repeat(33))).toBe(false);
  });
});
