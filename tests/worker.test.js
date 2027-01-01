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

describe('checkLimitAtomic', () => {
  it('未配置 Upstash 时返回 null，回落本地策略', async () => {
    const fn = loadWorkerFn('checkLimitAtomic');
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
    const fn = loadWorkerFn('checkLimitAtomic', fakeFetch);
    const env = { UPSTASH_REDIS_REST_URL: 'https://example.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'tok' };
    const r1 = await fn(env, 'generate', '1.2.3.4', 2);
    const r2 = await fn(env, 'generate', '1.2.3.4', 2);
    const r3 = await fn(env, 'generate', '1.2.3.4', 2);
    expect(r1).toEqual({ ok: true, remaining: 1, backend: 'redis' });
    expect(r2).toEqual({ ok: true, remaining: 0, backend: 'redis' });
    expect(r3).toEqual({ ok: false, remaining: 0, backend: 'redis' });
    expect([...store.keys()].some(k => k.endsWith(':ttl'))).toBe(true);
  });
  it('Redis 故障时返回 null 不阻断请求', async () => {
    const fn = loadWorkerFn('checkLimitAtomic', async () => { throw new Error('network down'); });
    expect(await fn({ UPSTASH_REDIS_REST_URL: 'https://x', UPSTASH_REDIS_REST_TOKEN: 't' }, 'generate', '1.2.3.4', 12)).toBe(null);
  });
});

describe('lyricProviders（写词通道顺序）', () => {
  const fn = loadWorkerFn('lyricProviders', fetch, { POLLINATIONS_BASE: 'https://gen.pollinations.ai' });

  it('配了 GEMINI_API_KEY：Gemini 反代排第一，Pollinations 兜底', () => {
    const p = fn({ GEMINI_API_KEY: 'g', POLLINATIONS_KEY: 'p' });
    expect(p.map(x => x.id)).toEqual(['gemini', 'pollinations']);
    expect(p[0].url).toBe('https://ge.1211.cc.cd/v1/chat/completions');
    expect(p[0].key).toBe('g');
    expect(p[0].models).toEqual(['models/gemini-3.5-flash-lite']);
    expect(p[0].extra.max_tokens).toBe(1500);
    expect(p[1].url).toBe('https://gen.pollinations.ai/v1/chat/completions');
    expect(p[1].models).toEqual(['openai/gpt-5.4-nano', 'tencent/hy4.1-flash']);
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
    expect(p[0].url).toBe('https://x.example/v1/chat/completions');
    expect(p[0].models).toEqual(['models/foo']);
  });

  it('env 为空也不炸', () => {
    expect(fn(undefined).map(x => x.id)).toEqual(['pollinations']);
    expect(fn(null).map(x => x.id)).toEqual(['pollinations']);
  });
});
