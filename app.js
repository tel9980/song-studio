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

  async function aiLyrics(title, idea, styles, mood, voice, length) {
    const userPrompt = buildLyricPrompt(title, idea, styles, mood, voice, length);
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
        if (!text || text.length < 60) throw new Error('返回内容过短');
        return text.replace(/^```[\w]*\s*/m, '').replace(/\s*```$/m, '').trim();
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('AI 写词不可用');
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

  init();
})();
