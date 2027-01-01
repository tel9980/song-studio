/**
 * 前端单元测试 —— 测纯工具函数（不依赖 DOM / 网络）
 * 用法：npx vitest run tests/frontend.test.js
 */

import { describe, it, expect } from 'vitest';

// 复制自 app.js 的纯函数（保持同步）
function lyricWeight(text) {
  let w = 0;
  for (const ch of text) {
    if (ch >= '\u4e00' && ch <= '\u9fff') w += 0.42;
    else if (ch === '，' || ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '：') w += 0.22;
    else if (ch === ',' || ch === '.' || ch === '!' || ch === '?' || ch === '-') w += 0.18;
    else if (ch === ' ' || ch === '\t') w += 0.05;
    else w += 0.28;
  }
  return Math.max(2, w);
}

function lyricSignature(text) {
  const lines = String(text || '').split('\n').map(s => s.trim()).filter(Boolean);
  const tags = lines.filter(l => /^\[([^\]]+)\]$/.test(l)).map(l => l.replace(/^\[|[\]·].*$/g, ''));
  return tags.join('|') + ':' + lines.filter(l => !/^\[([^\]]+)\]$/.test(l)).length;
}

function fmtClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function srtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000), r = ms % 1000;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(r).padStart(3,'0')}`;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}

describe('lyricWeight', () => {
  it('中文权重高于英文', () => {
    expect(lyricWeight('你好你好你好')).toBeGreaterThan(lyricWeight('hihihi'));
  });
  it('标点权重低', () => {
    expect(lyricWeight('，。！？；：')).toBeLessThan(lyricWeight('你你你你你你'));
  });
  it('空字符串返回最小值 2', () => {
    expect(lyricWeight('')).toBe(2);
  });
  it('长文本权重大', () => {
    expect(lyricWeight('一二三四五六七八九十')).toBeGreaterThan(lyricWeight('一'));
  });
});

describe('lyricSignature', () => {
  it('相同结构返回相同签名', () => {
    const a = '[Verse 1]\n第一句\n第二句';
    const b = '[Verse 1]\n第一句改了\n第二句';
    expect(lyricSignature(a)).toBe(lyricSignature(b));
  });
  it('不同结构返回不同签名', () => {
    const a = '[Verse 1]\n第一句\n第二句';
    const b = '[Verse 1]\n[Chorus]\n第一句\n第二句';
    expect(lyricSignature(a)).not.toBe(lyricSignature(b));
  });
  it('空输入安全', () => {
    expect(lyricSignature('')).toBe(':0');
    expect(lyricSignature(null)).toBe(':0');
  });
});

describe('fmtClock', () => {
  it('0 秒格式化', () => { expect(fmtClock(0)).toBe('0:00'); });
  it('65 秒格式化', () => { expect(fmtClock(65)).toBe('1:05'); });
  it('负数钳制', () => { expect(fmtClock(-10)).toBe('0:00'); });
});

describe('srtTime', () => {
  it('0 秒', () => { expect(srtTime(0)).toBe('00:00:00,000'); });
  it('65.5 秒', () => { expect(srtTime(65.5)).toBe('00:01:05,500'); });
  it('3661 秒 (1h+1m+1s)', () => { expect(srtTime(3661)).toBe('01:01:01,000'); });
});

describe('esc', () => {
  it('转义 HTML 特殊字符', () => {
    expect(esc('<script>')).toBe('&lt;script&gt;');
    expect(esc('a & b "c"')).toBe('a &amp; b &quot;c&quot;');
  });
  it('null 安全', () => { expect(esc(null)).toBe(''); });
});

describe('hash', () => {
  it('相同输入相同输出', () => { expect(hash('hello')).toBe(hash('hello')); });
  it('不同输入不同输出', () => { expect(hash('hello')).not.toBe(hash('world')); });
  it('返回非负整数', () => { expect(hash('test')).toBeGreaterThanOrEqual(0); });
});
// ---- v1.10 新增：时间轴、字幕解析、CORS 音频判定 ----

function buildTimeline(lines, total) {
  if (!lines.length) return [];
  const lead = Math.min(6, total * 0.06), tail = Math.min(5, total * 0.05);
  const usable = Math.max(5, total - lead - tail);
  const gap = lines.length > 1 ? Math.min(0.18, usable / (lines.length * 8)) : 0;
  const weights = lines.map((l, i) => {
    const w = lyricWeight(l.text);
    const last = i === lines.length - 1 ? '' : String(l.text || '').trim().slice(-1);
    return w + (/[，、；：,;:]$/.test(last) ? 0.35 : /[。！？.!?]$/.test(last) ? 0.75 : 0);
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  const speech = Math.max(1, usable - gap * (lines.length - 1));
  let t = lead;
  return lines.map((l, i) => {
    const d = speech * weights[i] / sum;
    const seg = Object.assign({}, l, { start: t, end: t + d });
    t += d + gap; return seg;
  });
}

function parseTimestamp(s) {
  const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
  const n = String(s || '').trim().match(/^(\d+):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (n) return Number(n[1]) * 60 + Number(n[2]) + Number((n[3] || '0').padEnd(3, '0')) / 1000;
  return null;
}

function parseSubtitleTimeline(text, total) {
  const raw = String(text || '').replace(/\r/g, '').trim();
  if (!raw) return [];
  const out = [];
  if (raw.includes('-->')) {
    for (const block of raw.split(/\n\s*\n/)) {
      const ls = block.split('\n').map(x => x.trim()).filter(Boolean);
      const ti = ls.findIndex(l => l.includes('-->'));
      if (ti < 0) continue;
      const [a, b] = ls[ti].split('-->').map(x => parseTimestamp((x || '').trim().split(/\s+/)[0]));
      const body = ls.slice(ti + 1).join(' ').trim();
      if (a != null && b != null && b > a && body) out.push({ text: body, start: a, end: b });
    }
  } else {
    for (const line of raw.split('\n')) {
      const m = line.trim().match(/^\[(\d+:\d{2}(?:[.,]\d{1,3})?)\](.*)$/);
      if (!m) continue;
      const a = parseTimestamp(m[1]);
      if (a != null) out.push({ text: m[2].trim(), start: a, end: null });
    }
    for (let i = 0; i < out.length; i++) {
      out[i].end = i + 1 < out.length ? out[i + 1].start : Math.max(out[i].start + 1, total);
    }
    out.filter(s => s.text && s.end > s.start);
  }
  return out.filter(s => s.end > s.start);
}

function isCorsSafeAudioUrl(url, base, locationOrigin) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const u = new URL(url, locationOrigin);
    const b = new URL(base || locationOrigin, locationOrigin);
    if (u.origin === locationOrigin) return true;
    if (base && u.origin === b.origin) {
      return u.pathname.startsWith('/api/audio') || u.pathname.startsWith('/api/file/audio/');
    }
    return false;
  } catch { return false; }
}

describe('buildTimeline v1.10', () => {
  const lines = [{ text: '第一句，' }, { text: '第二句。' }, { text: '第三句' }];
  it('首尾留出前奏/尾奏，句间留呼吸间隙', () => {
    const tl = buildTimeline(lines, 100);
    expect(tl[0].start).toBeGreaterThan(0);
    expect(tl[2].end).toBeLessThan(100);
    expect(tl[1].start - tl[0].end).toBeGreaterThan(0.1);
  });
  it('句末标点获得额外停顿时长', () => {
    const withPause = buildTimeline([{ text: '第一句，' }, { text: '第二句' }, { text: '第三句' }], 100);
    const noPause = buildTimeline([{ text: '第一句' }, { text: '第二句' }, { text: '第三句' }], 100);
    expect(withPause[0].end - withPause[0].start).toBeGreaterThan(noPause[0].end - noPause[0].start);
  });
  it('空输入安全', () => { expect(buildTimeline([], 100)).toEqual([]); });
});

describe('parseSubtitleTimeline', () => {
  it('解析 SRT 毫秒时间戳', () => {
    const out = parseSubtitleTimeline('1\n00:00:01,250 --> 00:00:03,500\n你好\n\n2\n00:00:04,000 --> 00:00:06,000\n世界', 100);
    expect(out).toHaveLength(2);
    expect(out[0].start).toBe(1.25);
    expect(out[0].end).toBe(3.5);
    expect(out[0].text).toBe('你好');
    expect(out[1].start).toBe(4);
  });
  it('解析 LRC 并补末句结束时间', () => {
    const out = parseSubtitleTimeline('[00:01.20]第一句\n[00:04.50]第二句', 100);
    expect(out).toHaveLength(2);
    expect(out[0].start).toBe(1.2);
    expect(out[0].end).toBe(4.5);
    expect(out[1].end).toBe(100);
  });
  it('空文本返回空数组', () => { expect(parseSubtitleTimeline('', 100)).toEqual([]); });
});

describe('parseTimestamp', () => {
  it('mm:ss.ms', () => { expect(parseTimestamp('01:02.50')).toBe(62.5); });
  it('hh:mm:ss,ms', () => { expect(parseTimestamp('01:02:03,500')).toBe(3723.5); });
  it('非法返回 null', () => { expect(parseTimestamp('abc')).toBe(null); });
});

describe('isCorsSafeAudioUrl', () => {
  const origin = 'https://mc.1211.cc.cd';
  const api = 'https://song-studio-api.tel9980-fb9.workers.dev';
  it('同源音频安全', () => {
    expect(isCorsSafeAudioUrl('/audio/a.wav', api, origin)).toBe(true);
    expect(isCorsSafeAudioUrl(origin + '/x.mp3', api, origin)).toBe(true);
  });
  it('Worker 代理与归档音频安全', () => {
    expect(isCorsSafeAudioUrl(api + '/api/audio?u=xxx', api, origin)).toBe(true);
    expect(isCorsSafeAudioUrl(api + '/api/file/audio/abc.wav', api, origin)).toBe(true);
  });
  it('第三方直链不安全', () => {
    expect(isCorsSafeAudioUrl('https://xxx.hf.space/audio.wav', api, origin)).toBe(false);
    expect(isCorsSafeAudioUrl(null, api, origin)).toBe(false);
  });
});
