/* 一语成歌 · 前端体验版逻辑（零依赖） */
(function () {
  'use strict';

  const STYLES = ['华语流行', '民谣', 'R&B', '说唱', '电子舞曲', '摇滚', '古风', '爵士', 'Lo-fi', 'City Pop', '抒情慢歌', '国风'];
  const PRESETS = [
    '毕业那天下着雨，站台等一班再也不会来的车',
    '凌晨两点加班回家，城市还亮着灯，想给未来的自己打气',
    '和旧友在海边重逢，笑着聊起那些没实现的约定',
    '第一次偷偷喜欢一个人，连风都变温柔了',
    '离开打工五年的城市，把青春留在了地铁口'
  ];
  const IMAGES = ['雨','雪','海','风','灯','夜','车站','街角','咖啡','地铁','晚霞','月亮','窗','信','旧照片','路口','凌晨','夏天','海边','站台','钟','背影','伞','烟'];
  const FEELINGS = ['遗憾','温柔','想念','不甘','释怀','勇敢','孤单','心动','疲惫','自由','安静','滚烫'];

  const $ = (id) => document.getElementById(id);
  const state = { styles: new Set(['华语流行', '抒情慢歌']), songs: loadSongs(), current: null };

  // 后端引擎配置：部署后写入 <script>window.SONG_STUDIO_CONFIG={apiBase:''}</script> 即可自动切换
  const cfg = window.SONG_STUDIO_CONFIG || {};
  const API_BASE = (cfg.apiBase === undefined ? 'https://song-studio-api.tel9980-fb9.workers.dev' : cfg.apiBase || '').replace(/\/$/, '');
  const LYRIC_API = cfg.lyricApi || 'https://text.pollinations.ai/openai';
  const AI_MODELS = ['openai', 'openai-fast'];

  function loadSongs() {
    try { return JSON.parse(localStorage.getItem('song_studio_songs') || '[]'); } catch { return []; }
  }
  function saveSongs() {
    try { localStorage.setItem('song_studio_songs', JSON.stringify(state.songs.slice(0, 30))); } catch {}
  }
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(t._timer); t._timer = setTimeout(() => t.classList.remove('show'), 2400);
  }
  function pick(arr, seed) { return arr[seed % arr.length]; }
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return Math.abs(h); }
  function shuffle(arr, seed) {
    const a = arr.slice(); let s = seed || 1;
    for (let i = a.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) & 0x7fffffff; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  function init() {
    $('styles').innerHTML = STYLES.map(s => `<span class="chip${state.styles.has(s) ? ' on' : ''}" data-s="${s}">${s}</span>`).join('');
    $('presets').innerHTML = PRESETS.map((p, i) => `<span class="preset" data-p="${i}">💡 ${p.slice(0, 18)}…</span>`).join('');

    $('styles').addEventListener('click', e => {
      const el = e.target.closest('.chip'); if (!el) return;
      const s = el.dataset.s;
      if (state.styles.has(s)) state.styles.delete(s); else state.styles.add(s);
      el.classList.toggle('on');
    });
    $('presets').addEventListener('click', e => {
      const el = e.target.closest('.preset'); if (!el) return;
      $('idea').value = PRESETS[Number(el.dataset.p)];
      $('idea').focus();
    });
    $('genBtn').addEventListener('click', generate);
    $('regenBtn').addEventListener('click', () => generate(true));
    $('copyLyrics').addEventListener('click', () => copy($('lyrics').textContent, '歌词已复制'));
    $('copyPrompt').addEventListener('click', () => copy($('prompt').value, '提示词已复制'));
    $('exportBtn').addEventListener('click', exportTxt);

    if (API_BASE) {
      $('modeBadge').textContent = '已接入引擎 · 一键出歌';
      $('statusBox').classList.add('ready');
      $('statusText').textContent = '免费 AI 写词 + 音频引擎已连接 · 生成歌词后自动出歌';
      $('genBtn').textContent = '✨ 生成整首歌（含歌词 + 音频）';
    } else {
      $('statusBox').classList.add('ready');
    }
    initMv();
    renderSongs();
  }

  function buildLyricPrompt(title, idea, styles, mood, voice, length) {
    const mins = length === 'short' ? '约1分钟，主歌1段+副歌1段+桥段+尾奏' : length === 'long' ? '约3分半，主歌2段+预副歌+副歌2段+桥段+尾奏' : '约2分半，主歌2段+预副歌+副歌2段+桥段+尾奏';
    return [
      '你是专业的华语流行歌曲作词人。请根据下面的灵感写一首完整、可演唱的中文歌词。',
      '要求：句子口语自然、有画面感和情绪递进，押韵顺口，每句不超过18个字；不要解释、不要附注、不要给乐理说明。',
      `歌名：《${title}》`,
      `灵感：${idea.trim()}`,
      `曲风：${styles.join('、')}｜情绪：${mood}｜演唱：${voice}｜篇幅：${mins}`,
      '严格按以下结构输出，段落标签单独一行：',
      '[Intro]\n（一句简短氛围描述）\n\n[Verse 1]\n4–6句\n\n[Pre-Chorus]\n2–4句\n\n[Chorus]\n4–6句，要抓耳、点题，重复歌名或核心意象\n\n[Verse 2]\n4–6句\n\n[Chorus]\n4–6句\n\n[Bridge]\n2–4句，情绪转折\n\n[Outro]\n2–3句，收束余味'
    ].join('\n');
  }

  async function askAI(userPrompt) {
    let lastErr;
    for (const model of AI_MODELS) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 45000);
        const res = await fetch(LYRIC_API, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: userPrompt }] }),
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (!text || text.length < 20) throw new Error('返回内容过短');
        return text.replace(/^```[\w]*\s*/m, '').replace(/\s*```$/m, '').trim();
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('AI 不可用');
  }

  async function aiLyrics(title, idea, styles, mood, voice, length) {
    const text = await askAI(buildLyricPrompt(title, idea, styles, mood, voice, length));
    if (text.length < 60) throw new Error('返回内容过短');
    return text;
  }

  function copy(text, ok) {
    if (!text) return toast('还没有内容可复制');
    navigator.clipboard?.writeText(text).then(() => toast(ok)).catch(() => toast('复制失败，请手动选中'));
  }

  function extractParts(idea) {
    const found = (arr) => shuffle(arr, hash(idea)).filter(w => idea.includes(w));
    return { images: found(IMAGES), feelings: found(FEELINGS) };
  }

  function makeTitle(idea, seed) {
    const custom = $('title').value.trim();
    if (custom) return custom;
    const { images, feelings } = extractParts(idea);
    const core = idea.replace(/[，。！？,.!?；;：:\s]/g, ' ').split(' ').filter(Boolean);
    const tokens = [...images, ...feelings];
    if (tokens.length >= 2) return tokens.slice(0, 2).join('与');
    if (tokens.length === 1) {
      const extra = pick(['那天', '以后', '之间', '未寄出的', '还在等', '的回响'], seed);
      return tokens[0] + extra;
    }
    const w = core.filter(x => x.length >= 2 && x.length <= 5);
    if (w.length) return pick(w, seed) + pick(['的夜', '来信', '以后', '那天', '回声'], seed);
    return '写给' + pick(['那一夜', '还未说出口的话', '路过的风', '未来的自己'], seed);
  }

  function buildLyrics(idea, title, style, mood, voice, seed) {
    const { images, feelings } = extractParts(idea);
    const img = (i) => images.length ? images[i % images.length] : pick(IMAGES, seed + i);
    const feel = (i) => feelings.length ? feelings[i % feelings.length] : pick(FEELINGS, seed + i);
    const clean = idea.trim().replace(/[。！？.!?]+$/, '');
    const short = clean.length > 26 ? clean.slice(0, 26) + '…' : clean;

    const v1 = [
      `${img(0)}还留在${pick(['昨夜','巷口','掌心','记忆里'], seed)}没走`,
      `我把${feel(0)}折进一句没说完的话`,
      `${short}`,
      `像${pick(['旧电影','一封慢信','没关的灯'], seed + 3)}反复重播啊`
    ];
    const pre = [
      `人潮来来往往，谁都不是答案`,
      `可${img(1)}一经过，心就软了一半`,
      `如果时间肯慢一点，慢到${feel(1)}能落款`,
      `我是否还敢，把那句喜欢讲完`
    ];
    const chorus = [
      `${title}，是我${feel(0)}时最轻的呼喊`,
      `穿过${img(2)}，落在没抵达的彼岸`,
      `就算明天要把${pick(['故事','背影','约定'], seed + 5)}吹散`,
      `此刻的我，仍愿意为这一秒${pick(['认真','勇敢','停留'], seed + 2)}买单`
    ];
    const v2 = [
      `${img(3)}把${pick(['影子','温度','日期'], seed + 7)}拉得很长`,
      `我学着把${feel(2)}，藏进${pick(['微笑','沉默','晚风'], seed + 1)}里放`,
      `那些来不及${pick(['告别','出发','兑现'], seed + 4)}的章节`,
      `都在${pick(['某个路口','那页日记','下一场雨'], seed + 9)}悄悄收场`
    ];
    const bridge = [
      `也许往后${pick(['某一天','某个秋天','很久以后'], seed + 6)}`,
      `我们会把${feel(1)}，听成一首歌`,
      `不用谁先开口，也不用谁记得`,
      `只愿${voice.includes('纯音乐') ? '这段旋律' : '这声吟唱'}，替我轻轻说过`
    ];
    const outro = [
      `${img(0)}慢慢淡了，${title}还没唱完`,
      `就把${feel(0)}，留给下一段${pick(['风','天亮','远方'], seed + 8)}`
    ];

    const tag = (name, lines) => `[${name}]\n${lines.join('\n')}`;
    return [
      tag('Intro · ' + style + ' / ' + mood, ['（前奏渐入，' + pick(['钢琴','木吉他','合成器','轻鼓点'], seed) + '铺底）']),
      tag('Verse 1', v1),
      tag('Pre-Chorus', pre),
      tag('Chorus', chorus),
      tag('Verse 2', v2),
      tag('Chorus', chorus),
      tag('Bridge', bridge),
      tag('Outro', outro)
    ].join('\n\n');
  }

  function buildPrompt(title, idea, styles, mood, voice, length) {
    const mins = length === 'short' ? '1:00' : length === 'long' ? '3:30' : '2:30';
    return [
      `Style: ${styles.join(', ')} | Mood: ${mood} | Duration: ${mins}`,
      `Vocals: ${voice} | Tempo: ${mood.includes('燃') || mood.includes('史诗') ? '118 BPM' : mood.includes('松弛') || mood.includes('治愈') ? '76 BPM' : '92 BPM'}`,
      `Song title: ${title}`,
      `Inspiration: ${idea.trim()}`,
      `Structure: Intro - Verse 1 - Pre-Chorus - Chorus - Verse 2 - Chorus - Bridge - Outro`,
      `Production: warm, clean mix, memorable melody, clear Chinese diction, studio quality`
    ].join('\n');
  }

  async function generate(forceRegen) {
    const idea = $('idea').value.trim();
    if (!idea) { toast('先写一句话灵感吧 ✍️'); $('idea').focus(); return; }
    const btn = $('genBtn');
    const styles = [...state.styles];
    const mood = $('mood').value;
    const voice = $('voice').value;
    const length = $('length').value;
    const seed = hash(idea + styles.join() + (forceRegen ? Date.now() : ''));
    const title = makeTitle(idea, seed);
    const prompt = buildPrompt(title, idea, styles, mood, voice, length);

    btn.disabled = true;
    let lyrics, source = 'template';
    if ($('lyricMode').value === 'ai') {
      $('statusText').textContent = '免费 AI 正在写词，请稍候…';
      try {
        lyrics = await aiLyrics(title, idea, styles, mood, voice, length);
        source = 'ai';
      } catch (e) {
        lyrics = buildLyrics(idea, title, styles.join(' / '), mood, voice, seed);
        toast('AI 写词暂时连不上，已自动用本地模板 🎶');
      }
    } else {
      lyrics = buildLyrics(idea, title, styles.join(' / '), mood, voice, seed);
    }

    $('songTitle').value = title;
    $('prompt').value = prompt;
    $('lyrics').textContent = lyrics;
    delete $('lyrics').dataset.placeholder;
    mvRefreshTimeline(); mv.story = [];
    $('storyboard').innerHTML = '<div class="empty">歌词已更新，点「生成 MV 分镜脚本」🎬</div>';
    drawMv(0);
    state.current = { id: Date.now(), title, idea, styles, mood, voice, lyrics, prompt, source, createdAt: new Date().toLocaleString('zh-CN') };

    if (!API_BASE) {
      $('statusText').textContent = source === 'ai'
        ? '免费 AI 写词完成 · 接入音频引擎后可一键出歌'
        : '本地模板写词完成 · 接入音频引擎后可一键出歌';
    }
    if (API_BASE) {
      try {
        await callEngine(state.current);
      } catch (e) {
        const msg = String(e.message || e);
        $('statusText').textContent = /未配置|503/.test(msg)
          ? '免费 AI 写词完成 · Worker 尚未配置音频密钥'
          : '歌词已生成 · 音频生成失败：' + msg.slice(0, 80);
        toast(/未配置|503/.test(msg) ? '歌词已生成；音频引擎待配 Key 🎶' : '音频生成失败：' + msg.slice(0, 60));
      } finally { btn.disabled = false; }
    } else {
      toast(source === 'ai' ? 'AI 写词完成 🎶' : '歌词与方案已生成 🎶');
      btn.disabled = false;
    }
    state.songs.unshift(state.current);
    saveSongs();
    renderSongs();
  }

  async function callEngine(song) {
    $('statusText').textContent = '正在生成音频，请稍候…';
    const res = await fetch(API_BASE + '/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: song.title, prompt: song.prompt, lyrics: song.lyrics, style: song.styles, mood: song.mood, voice: song.voice, length: $('length').value })
    });
    if (!res.ok) throw new Error('引擎返回 ' + res.status);
    const data = await res.json();
    let url = data.audioUrl || data.url;
    if (!url && data.taskId) {
      for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 3000));
        const q = await fetch(`${API_BASE}/api/task/${encodeURIComponent(data.taskId)}`);
        const j = await q.json();
        if (j.audioUrl || j.url) { url = j.audioUrl || j.url; break; }
        if (j.status === 'failed') throw new Error(j.error || '生成失败');
      }
    }
    if (!url) throw new Error('引擎未返回音频地址');
    $('audio').src = url;
    $('player').classList.add('show');
    song.audioUrl = url;
    $('statusText').textContent = '生成完成 · 可直接试听与下载';
    toast('歌曲生成完成 🎧');
  }

  function exportTxt() {
    if (!state.current) return toast('先生成一首歌吧');
    const s = state.current;
    const text = `${s.title}\n曲风：${s.styles.join(' / ')}｜情绪：${s.mood}｜演唱：${s.voice}\n灵感：${s.idea}\n\n${s.prompt}\n\n${s.lyrics}\n`;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = s.title.replace(/[\\/:*?"<>|]/g, '') + '.txt'; a.click();
    URL.revokeObjectURL(a.href);
    toast('已导出歌词文件');
  }

  function renderSongs() {
    const box = $('songList');
    if (!state.songs.length) { box.innerHTML = '<div class="empty">还没有作品，先写第一首吧 🎶</div>'; return; }
    box.innerHTML = state.songs.map((s, i) =>
      `<div class="songitem"><div><b>🎵 ${esc(s.title)}</b><span>${esc(s.createdAt)} · ${esc(s.styles.join('/'))} · ${esc(s.mood)}</span></div>
       <div style="display:flex;gap:6px;flex:none">
         ${s.audioUrl ? `<button class="btn btn-ghost" data-play="${i}">试听</button>` : ''}
         <button class="btn btn-ghost" data-load="${i}">载入</button>
         <button class="btn btn-ghost" data-del="${i}">删除</button>
       </div></div>`).join('');
  }

  function esc(s) { return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  $('songList').addEventListener('click', e => {
    const load = e.target.closest('[data-load]'), del = e.target.closest('[data-del]'), play = e.target.closest('[data-play]');
    if (load) {
      const s = state.songs[Number(load.dataset.load)];
      state.current = s; $('songTitle').value = s.title; $('prompt').value = s.prompt; $('lyrics').textContent = s.lyrics;
      delete $('lyrics').dataset.placeholder;
      mvRefreshTimeline(); mv.story = [];
      $('storyboard').innerHTML = '<div class="empty">歌词已更新，点「生成 MV 分镜脚本」🎬</div>';
      drawMv(0);
      $('idea').value = s.idea;
      $('statusText').textContent = s.audioUrl ? '已载入 · 可直接试听' : '已载入《' + s.title + '》· 音频引擎未配置';
      toast('已载入《' + s.title + '》');
    } else if (del) {
      state.songs.splice(Number(del.dataset.del), 1); saveSongs(); renderSongs(); toast('已删除');
    } else if (play) {
      const s = state.songs[Number(play.dataset.play)];
      $('audio').src = s.audioUrl; $('player').classList.add('show'); $('audio').play();
    }
  });

  /* ================= 3. 歌词 MV 工坊 ================= */
  const MV_SEC = { short: 60, normal: 150, long: 210 };
  const mv = { lines: [], timeline: [], story: [], duration: 150, playing: false, simStart: 0, raf: 0 };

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

  function buildTimeline(lines, total) {
    if (!lines.length) return [];
    const lead = Math.min(6, total * 0.06), tail = Math.min(5, total * 0.05);
    const usable = Math.max(5, total - lead - tail);
    const weights = lines.map(l => Math.max(4, Array.from(l.text.replace(/\s/g, '')).length));
    const sum = weights.reduce((a, b) => a + b, 0);
    let t = lead;
    return lines.map((l, i) => {
      const d = usable * weights[i] / sum;
      const seg = { ...l, start: t, end: t + d };
      t += d; return seg;
    });
  }

  function mvHasAudioSrc() {
    const a = $('mvAudio');
    return !!(a && a.getAttribute('src'));
  }

  function mvDuration() {
    const a = $('mvAudio');
    if (mvHasAudioSrc() && isFinite(a.duration) && a.duration > 0) return a.duration;
    return MV_SEC[$('length').value] || 150;
  }

  function mvRefreshTimeline() {
    mv.duration = mvDuration();
    const ly = $('lyrics');
    mv.lines = parseLyrics(ly.dataset.placeholder ? '' : ly.textContent);
    mv.timeline = buildTimeline(mv.lines, mv.duration);
  }

  function mvStopLoop() {
    if (mv.raf) cancelAnimationFrame(mv.raf);
    mv.raf = 0; mv.playing = false;
  }

  function mvEnsureLoop() {
    if (mv.raf) return;
    mv.playing = true;
    mv.raf = requestAnimationFrame(mvLoop);
  }

  function mvLoop() {
    mv.raf = 0;
    const a = $('mvAudio');
    const useAudio = mvHasAudioSrc();
    const t = useAudio ? a.currentTime : (performance.now() - mv.simStart) / 1000;
    drawMv(t);
    if (t >= mvDuration() - 0.02 || (useAudio && a.ended)) { mv.playing = false; return; }
    mv.raf = requestAnimationFrame(mvLoop);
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

  function drawMv(t) {
    const c = $('mvCanvas'); if (!c) return;
    const ctx = c.getContext('2d'); const W = c.width, H = c.height;
    ctx.clearRect(0, 0, W, H);
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#0b0d17'); g.addColorStop(1, '#191d3a');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

    const ox = W / 2 + Math.sin(t * 0.33) * 280, oy = H * 0.42 + Math.cos(t * 0.27) * 90;
    const rg = ctx.createRadialGradient(ox, oy, 0, ox, oy, 380);
    rg.addColorStop(0, 'rgba(139,92,246,.38)'); rg.addColorStop(1, 'rgba(139,92,246,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
    const ox2 = W * 0.78 - Math.sin(t * 0.21) * 200, oy2 = H * 0.66;
    const rg2 = ctx.createRadialGradient(ox2, oy2, 0, ox2, oy2, 300);
    rg2.addColorStop(0, 'rgba(236,72,153,.22)'); rg2.addColorStop(1, 'rgba(236,72,153,0)');
    ctx.fillStyle = rg2; ctx.fillRect(0, 0, W, H);

    const title = $('songTitle').value || '未命名';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '600 26px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = 'rgba(196,181,253,.55)';
    ctx.fillText('♪ ' + title, W / 2, 56);

    const tl = mv.timeline;
    if (!tl.length) {
      ctx.font = '600 34px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillStyle = 'rgba(226,232,255,.45)';
      ctx.fillText('先写好歌词，歌词会在播放时逐字点亮', W / 2, H / 2);
      return;
    }
    let idx = tl.findIndex(s => t >= s.start && t < s.end);
    if (idx < 0) idx = t < tl[0].start ? 0 : tl.length - 1;
    const seg = tl[idx];

    ctx.textAlign = 'left';
    ctx.font = '600 22px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillStyle = 'rgba(34,211,238,.75)';
    ctx.fillText(seg.section || '', 42, 44);

    const chars = Array.from(seg.text);
    const fs = Math.max(34, Math.min(64, Math.floor(1120 / Math.max(6, chars.length))));
    ctx.font = `800 ${fs}px "PingFang SC","Microsoft YaHei",sans-serif`;
    const widths = chars.map(ch => ctx.measureText(ch).width);
    const total = widths.reduce((a, b) => a + b, 0);
    const p = Math.min(1, Math.max(0, (t - seg.start) / Math.max(0.1, seg.end - seg.start)));
    const active = Math.floor(p * chars.length);
    let x = (W - total) / 2;
    const y = H / 2;
    chars.forEach((ch, i) => {
      if (i < active) {
        ctx.shadowColor = 'rgba(236,72,153,.55)'; ctx.shadowBlur = 18;
        ctx.fillStyle = '#fff';
      } else {
        ctx.shadowBlur = 0; ctx.fillStyle = 'rgba(226,232,255,.32)';
      }
      ctx.fillText(ch, x, y);
      x += widths[i];
    });
    ctx.shadowBlur = 0;

    const next = tl[idx + 1];
    if (next) {
      ctx.textAlign = 'center';
      ctx.font = '600 26px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillStyle = 'rgba(226,232,255,.30)';
      ctx.fillText(next.text, W / 2, H / 2 + fs * 0.95 + 44);
    }

    const bw = W * 0.72, bx = (W - bw) / 2, by = H - 64;
    ctx.fillStyle = 'rgba(255,255,255,.10)'; ctx.fillRect(bx, by, bw, 4);
    const prog = Math.min(1, Math.max(0, t / mvDuration()));
    const pg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    pg.addColorStop(0, '#8b5cf6'); pg.addColorStop(1, '#ec4899');
    ctx.fillStyle = pg; ctx.fillRect(bx, by, bw * prog, 4);
  }

  const MV_SCENES = [
    ['雨夜站台，湿漉漉的灯光倒影', '35mm 电影镜头，浅景深，暖色调'],
    ['城市夜色，车流拉成光轨', '广角远景，逆光，冷暖对比'],
    ['旧房间逆光，尘埃在光柱里漂浮', '特写镜头，柔焦，环境光'],
    ['海边黄昏，浪慢慢推上岸', '广角远景，逆光，低饱和'],
    ['地铁车窗，倒影一掠而过', '中景，浮动镜头，霓虹反光'],
    ['书桌台灯下，信纸与钢笔', '俯拍特写，暖黄台灯，胶片颗粒'],
    ['空荡的马路，一个人背影走远', '长焦镜头，雨夜，冷色调'],
    ['夏日午后，窗帘被风轻轻吹起', '中景，逆光，明亮通透'],
    ['清晨厨房，水汽慢慢升腾', '特写，逆光，日常生活感'],
    ['山顶云海，日出刚露头', '广角航拍，金色晨光，大气'],
    ['老街巷口，路灯刚亮起', '中景，暖色路灯，怀旧'],
    ['雪夜窗边，玻璃起了一层雾', '特写，冷蓝光线，静物感']
  ];

  function localStoryboard(lines, styleName) {
    return lines.map((l, i) => {
      const [scene, shot] = MV_SCENES[i % MV_SCENES.length];
      return {
        ...l,
        scene: scene + '（' + ['远景', '中景', '特写', '空镜'][i % 4] + '）',
        prompt: `${styleName}，${scene}，画面情绪对应歌词「${l.text}」，${shot}，16:9 横屏`
      };
    });
  }

  async function aiStoryboard(lines, styleName) {
    const list = lines.map((l, i) => `${i + 1}. [${l.section || '主歌'}] ${l.text}`).join('\n');
    const prompt = [
      '你是 MV 分镜导演。为下面每一句歌词设计一个镜头。',
      `画面风格：${styleName}。`,
      '严格输出：每句一行，用 | 分隔三个字段，不要编号、不要解释、不要空行：',
      '歌词原句 | 画面描述（20字以内） | 即梦AI文生图提示词（中文，含主体、场景、光线、镜头，50字以内）',
      '歌词如下：',
      list
    ].join('\n');
    const raw = await askAI(prompt);
    const rows = raw.split('\n').map(s => s.trim()).filter(s => s.includes('|'))
      .map(s => s.split('|').map(x => x.trim())).filter(r => r.length >= 3);
    return lines.map((l, i) => {
      const r = rows.find(x => x[0] && (x[0].includes(l.text) || l.text.includes(x[0]))) || rows[i];
      if (r && r[1] && r[2]) return { ...l, scene: r[1], prompt: r[2] };
      const fb = localStoryboard([l], styleName)[0];
      return { ...l, scene: fb.scene, prompt: fb.prompt };
    });
  }

  function renderStoryboard(tl) {
    mv.story = tl;
    const box = $('storyboard');
    if (!tl.length) { box.innerHTML = '<div class="empty">没有可用的歌词行</div>'; return; }
    box.innerHTML = tl.map((s, i) => `
      <div class="storyitem">
        <div class="ln"><span>${i + 1}. ${esc(s.text)}</span><time>${fmtClock(s.start)}–${fmtClock(s.end)}</time></div>
        <div class="sc">🎞️ ${esc(s.scene)}</div>
        <div class="pm">🖼️ 即梦AI提示词：${esc(s.prompt)}<span class="cp" data-copy="${i}">复制</span></div>
      </div>`).join('');
  }

  function playThrough() {
    return new Promise(resolve => {
      const a = $('mvAudio');
      mvRefreshTimeline();
      let done = false;
      const finish = () => { if (done) return; done = true; resolve(); };
      if (mvHasAudioSrc()) {
        a.currentTime = 0;
        const onEnd = () => { a.removeEventListener('ended', onEnd); finish(); };
        a.addEventListener('ended', onEnd);
        mvEnsureLoop();
        a.play().catch(() => { a.removeEventListener('ended', onEnd); finish(); });
        setTimeout(() => { a.removeEventListener('ended', onEnd); finish(); }, (mv.duration + 8) * 1000);
      } else {
        mv.simStart = performance.now();
        mvEnsureLoop();
        const iv = setInterval(() => { if (!mv.playing) { clearInterval(iv); finish(); } }, 200);
      }
    });
  }

  async function recordMv() {
    if (!window.MediaRecorder) return toast('当前浏览器不支持 MediaRecorder，请换 Chrome/Edge');
    mvRefreshTimeline();
    if (!mv.lines.length) return toast('先写好歌词再录制 🎬');
    const canvas = $('mvCanvas'), a = $('mvAudio');
    let stream;
    try {
      stream = canvas.captureStream(30);
    } catch (e) { return toast('浏览器不支持 canvas 录制'); }
    let hasAudio = false;
    try {
      if (mvHasAudioSrc() && a.captureStream) {
        const tr = a.captureStream().getAudioTracks()[0];
        if (tr) { stream.addTrack(tr); hasAudio = true; }
      }
    } catch (e) { /* 跨域音频无法捕获 */ }
    const types = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    const mimeType = types.find(t => MediaRecorder.isTypeSupported(t));
    if (!mimeType) return toast('浏览器不支持 WebM 录制');
    const chunks = [];
    const rec = new MediaRecorder(stream, { mimeType });
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: 'video/webm' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = ($('songTitle').value || 'song') + '_MV.webm';
      link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 8000);
      toast(hasAudio ? 'MV 录制完成 🎬（含音轨）' : 'MV 录制完成 🎬（无声，可在剪映配乐）');
    };
    const btn = $('mvRec');
    btn.disabled = true; btn.textContent = '录制中…';
    rec.start();
    await playThrough();
    if (rec.state !== 'inactive') rec.stop();
    btn.disabled = false; btn.textContent = '⏺ 录制导出 WebM';
  }

  function downloadSrt() {
    mvRefreshTimeline();
    const tl = mv.story.length ? mv.story : mv.timeline;
    if (!tl.length) return toast('先把歌词写出来');
    const srt = tl.map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`).join('\n');
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = ($('songTitle').value || 'song') + '.srt';
    link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 8000);
    toast('SRT 已下载，可导入剪映 / OpenFilm');
  }

  function copyStory() {
    if (!mv.story.length) return toast('先生成 MV 分镜脚本');
    copy(mv.story.map((s, i) => `${i + 1}. ${s.text}\n画面：${s.scene}\n即梦提示词：${s.prompt}`).join('\n\n'), '分镜脚本已复制');
  }

  async function makeStoryboard() {
    mvRefreshTimeline();
    if (!mv.lines.length) return toast('先写好歌词再来 🎬');
    const btn = $('mvStory');
    const styleName = $('mvStyle').value || '电影感写实';
    btn.disabled = true; btn.textContent = '生成中…';
    let tl;
    try {
      tl = await aiStoryboard(mv.lines, styleName);
    } catch (e) {
      tl = localStoryboard(mv.lines, styleName);
      toast('AI 分镜暂时连不上，已用本地模板 🎬');
    }
    tl = tl.map((x, i) => ({ ...x, start: mv.timeline[i]?.start ?? 0, end: mv.timeline[i]?.end ?? 0 }));
    renderStoryboard(tl);
    btn.disabled = false; btn.textContent = '🎬 生成 MV 分镜脚本';
    toast('分镜已生成，可复制提示词去即梦AI');
  }

  function initMv() {
    mvRefreshTimeline();
    drawMv(0);
    const a = $('mvAudio');
    a.addEventListener('play', () => { mvRefreshTimeline(); mvEnsureLoop(); });
    a.addEventListener('pause', () => { mvStopLoop(); });
    a.addEventListener('ended', () => { mvStopLoop(); });
    a.addEventListener('loadedmetadata', () => { mvRefreshTimeline(); drawMv(a.currentTime || 0); });

    $('mvUseSong').addEventListener('click', () => {
      const url = state.current && state.current.audioUrl;
      if (!url) return toast('还没有成曲音频：先接入音频引擎，或选本机音频文件');
      a.src = url; a.load(); mvRefreshTimeline();
      toast('已载入成曲音频，点「播放预览」🎧');
    });
    $('mvFile').addEventListener('change', e => {
      const f = e.target.files[0]; if (!f) return;
      a.src = URL.createObjectURL(f); a.load(); mvRefreshTimeline();
      toast('已载入本机音频：' + f.name);
    });
    $('mvPlay').addEventListener('click', () => {
      if (mvHasAudioSrc()) {
        if (a.paused) { mvRefreshTimeline(); a.play().catch(() => toast('音频播放被浏览器拦截，请再点一次')); } else a.pause();
      } else {
        if (mv.playing) { mvStopLoop(); } else { mvRefreshTimeline(); mv.simStart = performance.now(); mvEnsureLoop(); }
      }
    });
    $('mvRec').addEventListener('click', recordMv);
    $('mvStory').addEventListener('click', makeStoryboard);
    $('mvSrt').addEventListener('click', downloadSrt);
    $('mvCopyStory').addEventListener('click', copyStory);
    $('length').addEventListener('change', () => { if (!mv.playing) { mvRefreshTimeline(); drawMv(0); } });
    $('storyboard').addEventListener('click', e => {
      const el = e.target.closest('[data-copy]'); if (!el) return;
      const s = mv.story[Number(el.dataset.copy)];
      if (s) copy(s.prompt, '即梦AI提示词已复制');
    });
  }

  init();
})();
