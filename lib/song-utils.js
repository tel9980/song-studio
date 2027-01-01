/* 一语成歌 · 纯工具函数（不碰 DOM / 网络 / 状态）
 * 同时供浏览器（window.SongUtils）与 Node/vitest（require）使用。
 * app.js 从这里取函数，tests/ 也测这里，避免"测试里复制一份、代码里改漏"的老问题。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SongUtils = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return Math.abs(h);
  }
  function pick(arr, seed) { return arr[seed % arr.length]; }
  function shuffle(arr, seed) {
    const a = arr.slice(); let s = seed || 1;
    for (let i = a.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) & 0x7fffffff; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  function fmtClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function srtTime(sec) {
    const ms = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000), r = ms % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
  }

  /* ---------- 歌词 → 时间轴 ---------- */
  function parseLyrics(text) {
    const out = []; let section = '';
    for (const raw of String(text || '').split('\n')) {
      const line = raw.trim(); if (!line) continue;
      const m = line.match(/^\[([^\]]+)\]$/);
      if (m) { section = m[1].split('·')[0].trim(); continue; }
      if (/^[（(].*[）)]$/.test(line)) continue;
      out.push({ section, text: line });
    }
    return out;
  }

  function lyricWeight(text) {
    // 中文一个字约 0.4 秒，标点 0.2 秒，英文单词按 0.3 秒/字
    let w = 0;
    for (const ch of String(text == null ? '' : text)) {
      if (ch >= '\u4e00' && ch <= '\u9fff') w += 0.42;
      else if (ch === '，' || ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '：') w += 0.22;
      else if (ch === ',' || ch === '.' || ch === '!' || ch === '?' || ch === '-') w += 0.18;
      else if (ch === ' ' || ch === '\t') w += 0.05;
      else w += 0.28;
    }
    return Math.max(2, w);
  }

  function buildTimeline(lines, total) {
    if (!lines.length) return [];
    const lead = Math.min(6, total * 0.06), tail = Math.min(5, total * 0.05);
    const usable = Math.max(5, total - lead - tail);
    // 段间留 0.18 秒呼吸间隙，句末标点再补一点停顿，唱起来不挤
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

  /** 把解析出来的字幕时间段对到歌词行上（纯函数，不碰 DOM / state）
   *  命中策略：先按前 6 个字互相包含匹配，找不到再按顺序兜底；返回稀疏 ov 数组与命中数 */
  function mapSubtitleOverride(timeline, parsed, total) {
    if (!Array.isArray(timeline) || !timeline.length || !Array.isArray(parsed) || !parsed.length) return { ov: [], used: 0 };
    const ov = []; let used = 0;
    const taken = new Set(); // 字幕已配过哪些行（按解析结果的下标去重，别和 ov 的歌词下标混用）
    timeline.forEach((seg, i) => {
      const key = String(seg.text || '').replace(/[\s，。！？、,.!?]/g, '').slice(0, 6);
      let hit = -1;
      if (key) hit = parsed.findIndex((p, j) => !taken.has(j) && p.text && p.text.replace(/[\s，。！？、,.!?]/g, '').includes(key));
      if (hit < 0 && i < parsed.length && !taken.has(i)) hit = i;
      if (hit >= 0) {
        taken.add(hit);
        const p = parsed[hit];
        ov[i] = {
          start: Math.max(0, Math.min(total - 0.2, p.start)),
          end: Math.max(p.start + 0.2, Math.min(total, p.end))
        };
        used++;
      }
    });
    return { ov, used };
  }

  /** 只有同源 / Worker 代理出来的音频带 CORS 头，才能安全开 crossOrigin 抓音轨 */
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


  // 歌词结构指纹：只看段落标签 + 非空行数，忽略标点/空格变化
  function lyricSignature(text) {
    const lines = String(text || '').split('\n').map(s => s.trim()).filter(Boolean);
    const tags = lines.filter(l => /^\[([^\]]+)\]$/.test(l)).map(l => l.replace(/^\[|[\]·].*$/g, ''));
    return tags.join('|') + ':' + lines.filter(l => !/^\[([^\]]+)\]$/.test(l)).length;
  }

  /** 把引擎/网络的技术报错翻译成小白能看懂的一句话 */
  function friendlyEngineError(raw) {
    const msg = String(raw || '').replace(/^Error:\s*/i, '').trim();
    if (/ACE 上游报错|配额用尽|被占用/.test(msg)) return '免费出歌的公共 GPU 正忙，等一会儿再试（本次不扣次数）';
    if (/ACE 提交失败|ACE 未返回|ACE 取结果失败/.test(msg)) return '免费出歌服务暂时连不上，稍后再试（本次不扣次数）';
    if (/次数已用完|429/.test(msg)) return '今天的免费出歌次数用完了，明天 0 点重置';
    if (/Failed to fetch|NetworkError|Load failed|network/i.test(msg)) return '网络不太稳，连不上出歌服务，稍后再试';
    if (/超时|timeout/i.test(msg)) return '等太久了，免费 GPU 可能排队较长，稍后再试';
    return msg.slice(0, 140) || '出歌没成功';
  }

  return {
    esc, hash, pick, shuffle, fmtClock, srtTime, lyricSignature,
    parseLyrics, lyricWeight, buildTimeline, parseTimestamp, parseSubtitleTimeline,
    mapSubtitleOverride, isCorsSafeAudioUrl, friendlyEngineError
  };
});
