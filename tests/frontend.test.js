/**
 * 前端单元测试 —— 测纯工具函数（不依赖 DOM / 网络）
 * 用法：npx vitest run tests/frontend.test.js
 */

import { describe, it, expect } from 'vitest';

// 直接测真实实现（lib/song-utils.js），不再在这里复制一份
import { lyricWeight, lyricSignature, fmtClock, srtTime, esc, hash,
  buildTimeline, parseTimestamp, parseSubtitleTimeline, mapSubtitleOverride,
  isCorsSafeAudioUrl, friendlyEngineError } from '../lib/song-utils.js';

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
  it('blob: 本机缓存要带上页面 origin 才判为安全（MV 音轨就靠这个）', () => {
    const blob = 'blob:https://mc.1211.cc.cd/6f1c2e00-1111-2222-3333-444455556666';
    expect(isCorsSafeAudioUrl(blob, api, origin)).toBe(true);
    // 不传 locationOrigin 时会把 blob 判成第三方——setMvCrossOrigin 必须传 location.origin
    expect(isCorsSafeAudioUrl(blob, api)).toBe(false);
  });
});

describe('mapSubtitleOverride（v1.10 + 下标去重修复）', () => {
  const tl = [{ text: '雨打在窗台' }, { text: '灯还亮着' }];
  it('按字面命中字幕', () => {
    const r = mapSubtitleOverride(tl, [{ text: '雨打在窗台上', start: 3, end: 6 }, { text: '灯还亮着', start: 7, end: 9 }], 30);
    expect(r.used).toBe(2);
    expect(r.ov[0]).toEqual({ start: 3, end: 6 });
    expect(r.ov[1]).toEqual({ start: 7, end: 9 });
  });
  it('字面对不上时按顺序兜底', () => {
    const r = mapSubtitleOverride(tl, [{ text: '完全无关的一句', start: 1, end: 2 }], 30);
    expect(r.used).toBe(1);
    expect(r.ov[0]).toEqual({ start: 1, end: 2 });
  });
  it('同一段字幕不会被两行歌词重复使用', () => {
    const r = mapSubtitleOverride([{ text: '同一句' }, { text: '同一句' }], [{ text: '同一句', start: 1, end: 2 }], 30);
    expect(r.used).toBe(1);
    expect(r.ov[1]).toBeUndefined();
  });
  it('时间超出歌曲时长时钳到 total', () => {
    const r = mapSubtitleOverride(tl, [{ text: '雨打在窗台', start: 28, end: 99 }], 30);
    expect(r.ov[0].start).toBeLessThanOrEqual(29.8);
    expect(r.ov[0].end).toBe(30);
  });
  it('空输入返回空结果', () => {
    expect(mapSubtitleOverride([], [], 10)).toEqual({ ov: [], used: 0 });
    expect(mapSubtitleOverride(null, null, 10)).toEqual({ ov: [], used: 0 });
  });
});


describe('friendlyEngineError（v1.14 报错翻成人话）', () => {
  it('免费 GPU 被占用', () => {
    expect(friendlyEngineError('ACE 上游报错（免费 GPU 可能被占用或配额用尽），稍后再试'))
      .toContain('公共 GPU 正忙');
  });
  it('提交/取结果失败', () => {
    expect(friendlyEngineError('ACE 提交失败（已重试）：HTTP 503')).toContain('暂时连不上');
    expect(friendlyEngineError('ACE 取结果失败 HTTP 502')).toContain('暂时连不上');
  });
  it('次数用完', () => {
    expect(friendlyEngineError('今日出歌次数已用完，明天再来')).toContain('明天 0 点重置');
    expect(friendlyEngineError('HTTP 429')).toContain('明天 0 点重置');
  });
  it('网络错误', () => {
    expect(friendlyEngineError('TypeError: Failed to fetch')).toContain('网络不太稳');
  });
  it('超时', () => {
    expect(friendlyEngineError('AbortSignal timeout')).toContain('等太久');
  });
  it('未知错误原样保留并截断，空值兜底', () => {
    expect(friendlyEngineError('Error: 奇怪的错误')).toBe('奇怪的错误');
    expect(friendlyEngineError('')).toBe('出歌没成功');
  });
});
