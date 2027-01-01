/* 一语成歌 · 前端逻辑 v1.10（CCapture MP4 + MV 动效模板 + 时间轴对齐） */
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
  const IMAGES = ['雨', '雪', '海', '风', '灯', '夜', '车站', '街角', '咖啡', '地铁', '晚霞', '月亮', '窗', '信', '旧照片', '路口', '凌晨', '夏天', '海边', '站台', '钟', '背影', '伞', '烟'];
  const FEELINGS = ['遗憾', '温柔', '想念', '不甘', '释怀', '勇敢', '孤单', '心动', '疲惫', '自由', '安静', '滚烫'];

  const $ = (id) => document.getElementById(id);
  const state = { styles: new Set(['华语流行', '抒情慢歌']), songs: loadSongs(), current: null, engineReady: false };

  // 引擎地址：部署后写入 <script>window.SONG_STUDIO_CONFIG={apiBase:'…'}</script> 即可切换
  const cfg = window.SONG_STUDIO_CONFIG || {};
  const API_BASE = (cfg.apiBase === undefined ? 'https://song-studio-api.tel9980-fb9.workers.dev' : cfg.apiBase || '').replace(/\/$/, '');
  const LYRIC_API = cfg.lyricApi || 'https://text.pollinations.ai/openai';
  const AI_MODELS = ['openai', 'openai-fast'];
  const AUTH_TOKEN = cfg.token || '';
  function apiHeaders() {
    return Object.assign({ 'Content-Type': 'application/json' }, AUTH_TOKEN ? { Authorization: 'Bearer ' + AUTH_TOKEN } : {});
  }

  // 只有同源 Worker 代理出来的音频带 CORS 头，可以安全启用 crossOrigin 以捕获音轨
  function isCorsSafeAudioUrl(url, base) {
    if (typeof url !== 'string' || !url) return false;
    try {
      const u = new URL(url, location.href);
      const b = new URL(base || API_BASE || location.origin, location.href);
      if (u.origin === location.origin) return true;
      if (base && u.origin === b.origin) {
        return u.pathname.startsWith('/api/audio') || u.pathname.startsWith('/api/file/audio/');
      }
      return false;
    } catch { return false; }
  }

  function setMvCrossOrigin(el, url) {
    if (!el) return;
    if (isCorsSafeAudioUrl(url, API_BASE)) el.crossOrigin = 'anonymous';
    else el.removeAttribute('crossorigin');
  }

  function loadSongs() {
    try { return JSON.parse(localStorage.getItem('song_studio_songs') || '[]'); } catch { return []; }
  }
  const MAX_SONGS = 30;
  const MAX_LYRIC_CHARS = 5000; // 单首歌词上限，防止单首撑爆 localStorage
  function saveSongs() {
    try {
      // LRU：新生成的排前面，超出上限从尾部淘汰
      let list = state.songs.slice(0, MAX_SONGS);
      // 歌词截断，防止单首过大
      list = list.map(s => Object.assign({}, s, {
        lyrics: String(s.lyrics || '').slice(0, MAX_LYRIC_CHARS),
        prompt: String(s.prompt || '').slice(0, 2000)
      }));
      localStorage.setItem('song_studio_songs', JSON.stringify(list));
    } catch (e) {
      // 空间不足：砍掉最老的一半再试
      try {
        const half = Math.max(1, Math.floor(state.songs.length / 2));
        localStorage.setItem('song_studio_songs', JSON.stringify(state.songs.slice(0, half).map(s => Object.assign({}, s, { lyrics: String(s.lyrics || '').slice(0, MAX_LYRIC_CHARS) }))));
      } catch { /* 放弃 */ }
    }
  }
  const DRAFT_KEY = 'song_studio_draft';
  function loadDraft() { try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { return null; } }
  function saveDraft() {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        idea: $('idea').value, title: $('title').value, songTitle: $('songTitle').value,
        styles: [...state.styles], mood: $('mood').value, voice: $('voice').value,
        length: $('length').value, lyricMode: $('lyricMode').value,
        lyrics: $('lyrics').value, prompt: $('prompt').value,
        mvStyle: $('mvStyle').value, mvRatio: $('mvRatio') ? $('mvRatio').value : '16:9',
        ts: Date.now()
      }));
    } catch { /* 空间满则忽略 */ }
  }
  function applyDraft(d) {
    if (!d) return;
    if (typeof d.idea === 'string') $('idea').value = d.idea;
    if (typeof d.title === 'string') $('title').value = d.title;
    if (typeof d.songTitle === 'string') $('songTitle').value = d.songTitle;
    if (Array.isArray(d.styles) && d.styles.length) {
      state.styles = new Set(d.styles);
      $('styles').querySelectorAll('.chip').forEach(el => el.classList.toggle('on', state.styles.has(el.dataset.s)));
    }
    if (d.mood && [...$('mood').options].some(o => o.value === d.mood)) $('mood').value = d.mood;
    if (d.voice && [...$('voice').options].some(o => o.value === d.voice)) $('voice').value = d.voice;
    if (d.length && [...$('length').options].some(o => o.value === d.length)) $('length').value = d.length;
    if (d.lyricMode && [...$('lyricMode').options].some(o => o.value === d.lyricMode)) $('lyricMode').value = d.lyricMode;
    if (typeof d.lyrics === 'string') $('lyrics').value = d.lyrics;
    if (typeof d.prompt === 'string') $('prompt').value = d.prompt;
    if (d.mvStyle && [...$('mvStyle').options].some(o => o.value === d.mvStyle)) $('mvStyle').value = d.mvStyle;
    if ($('mvRatio') && ['16:9', '9:16'].includes(d.mvRatio)) $('mvRatio').value = d.mvRatio;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function toast(msg, action) {
    const t = $('toast');
    t.innerHTML = esc(msg) + (action ? ` <span class="act" id="toastAct">${esc(action.label)}</span>` : '');
    t.classList.toggle('has-act', !!action);
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), action ? 5200 : 2400);
    if (action) {
      const a = $('toastAct');
      if (a) a.onclick = () => { t.classList.remove('show'); try { action.fn(); } catch (e) {} };
    }
  }
  function pick(arr, seed) { return arr[seed % arr.length]; }
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return Math.abs(h); }
  function shuffle(arr, seed) {
    const a = arr.slice(); let s = seed || 1;
    for (let i = a.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) & 0x7fffffff; const j = s % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  function copy(text, ok) {
    if (!text) return toast('还没有内容可复制');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => toast(ok)).catch(() => toast('复制失败，请手动选中'));
    else toast('这个浏览器不支持一键复制，请手动选中');
  }

  /* ---------- 首屏状态：按引擎的真实情况说话 ---------- */
  function setNeedKey() {
    $('modeBadge').textContent = 'AI 写词已就绪 · 出歌待配 Key';
    $('modeBadge').classList.remove('ok');
    $('statusBox').classList.add('ready');
    $('statusText').textContent = '歌词、MV 和字幕都能免费用 · 配一次密钥后这里会自动出歌';
  }
  function setEngineReady() {
    state.engineReady = true;
    $('modeBadge').textContent = '出歌已就绪 · 写好词就能唱';
    $('modeBadge').classList.add('ok');
    $('statusBox').classList.add('ready');
    $('statusText').textContent = 'AI 写词和音频引擎都就绪了 · 写好词就能直接出歌';
  }
  function setFreeReady() {
    state.engineReady = true;
    $('modeBadge').textContent = '免费出歌已就绪 · 写好词就能唱';
    $('modeBadge').classList.add('ok');
    $('statusBox').classList.add('ready');
    $('statusText').textContent = '免费出歌引擎已就绪 · 写好词直接出成曲（通常几十秒）';
    const gh = $('genHint');
    if (gh) gh.textContent = 'AI 写词免费；免费出歌已就绪 —— 写好词就会直接唱出来（公共免费 GPU，约几十秒）';
  }
  function setOffline() {
    $('modeBadge').textContent = '写词用本地模板 · 离线也能用';
    $('modeBadge').classList.remove('ok');
    $('statusBox').classList.add('ready');
    $('statusText').textContent = '网络不太顺：写词先用本地模板，MV 和字幕照常';
  }

  async function checkHealth() {
    if (!API_BASE) { setNeedKey(); return; }
    try {
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(API_BASE + '/api/health', { signal: ctrl.signal });
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      if (d && d.auth && !AUTH_TOKEN) {
        state.engineReady = false;
        $('modeBadge').textContent = '需要访问口令';
        $('statusText').textContent = '这个站点开启了访问口令，请联系站主获取';
        return;
      }
      if (d && (d.suno || d.lyria)) setEngineReady();
      else if (d && d.ace) setFreeReady();
      else setNeedKey();
    } catch (e) {
      state.engineReady = false;
      setOffline();
    }
  }

  function showSource(source) {
    const el = $('lyrSource');
    if (!el) return;
    if (!source) { el.hidden = true; $('retryAi').hidden = true; return; }
    el.hidden = false;
    el.textContent = source === 'ai' ? 'AI 写词' : '本地模板';
    el.className = 'src ' + (source === 'ai' ? 'src-ai' : 'src-tpl');
    $('retryAi').hidden = source === 'ai';
  }

  function syncNextSteps() {
    const btn = $('nextSteps').querySelector('[data-go="player"]');
    if (btn) btn.hidden = !(state.current && state.current.audioUrl);
  }

  /* ---------- 初始化 ---------- */
  function init() {
    $('styles').innerHTML = STYLES.map(s => `<span class="chip${state.styles.has(s) ? ' on' : ''}" data-s="${s}">${s}</span>`).join('');
    $('presets').innerHTML = PRESETS.map((p, i) => `<span class="preset" data-p="${i}">💡 ${esc(p)}</span>`).join('');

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
    $('randomIdea').addEventListener('click', () => {
      const p = PRESETS[Math.floor(Math.random() * PRESETS.length)];
      $('idea').value = (p === $('idea').value && PRESETS.length > 1) ? PRESETS[(PRESETS.indexOf(p) + 1) % PRESETS.length] : p;
      $('idea').focus();
    });

    $('genBtn').addEventListener('click', () => generate(false));
    $('regenBtn').addEventListener('click', () => generate(true));
    $('retryAi').addEventListener('click', () => { $('lyricMode').value = 'ai'; generate(true); });
    $('copyLyrics').addEventListener('click', () => copy($('lyrics').value, '歌词已复制'));
    $('copyPrompt').addEventListener('click', () => copy($('prompt').value, '提示词已复制'));
    $('exportBtn').addEventListener('click', exportTxt);
    let ttsUrl = null;
    const ttsAudio = $('ttsAudio');
    const ttsMem = new Map(); // 同一文本+音色在本机复用，避免重复请求 Worker
    function stopTts() {
      ttsAudio.pause();
      if (ttsUrl) { URL.revokeObjectURL(ttsUrl); ttsUrl = null; }
      ttsAudio.removeAttribute('src');
      $('ttsStop').hidden = true;
    }
    ttsAudio.addEventListener('ended', stopTts);
    $('ttsStop').addEventListener('click', stopTts);
    $('ttsBtn').addEventListener('click', async () => {
      if (!API_BASE) { toast('未配置音频引擎地址'); return; }
      const text = $('lyrics').value.trim();
      if (!text) { toast('请先生成或填写歌词'); return; }
      const voice = $('ttsVoice').value;
      const memKey = text + '|' + voice;
      const btn = $('ttsBtn');
      // 同一文本+音色直接用本机缓存，不再请求 Worker（也不再计次数）
      if (ttsMem.has(memKey)) {
        stopTts();
        ttsUrl = ttsMem.get(memKey);
        ttsAudio.src = ttsUrl;
        $('ttsBox').hidden = false;
        $('ttsStop').hidden = false;
        await ttsAudio.play().catch(() => {});
        toast('已使用本机缓存的试听');
        return;
      }
      if (!btn.disabled) {
        stopTts();
        btn.disabled = true;
        btn.textContent = '⏳ 生成中…';
        try {
          const r = await fetch(API_BASE + '/api/tts', {
            method: 'POST', headers: apiHeaders(),
            body: JSON.stringify({ text, voice })
          });
          if (!r.ok) {
            const d = await r.json().catch(() => ({}));
            const rid = r.headers.get('x-request-id');
            throw new Error((d.error || 'HTTP ' + r.status) + (rid ? '（请求号 ' + rid + '）' : ''));
          }
          const blob = await r.blob();
          ttsUrl = URL.createObjectURL(blob);
          ttsMem.set(memKey, ttsUrl);
          ttsAudio.src = ttsUrl;
          $('ttsBox').hidden = false;
          $('ttsStop').hidden = false;
          await ttsAudio.play();
          toast('语音试听已就绪（朗读，非演唱）');
        } catch (e) {
          toast('语音试听失败：' + (e && e.message || e));
        } finally {
          btn.disabled = false;
          btn.textContent = '🗣 语音试听';
        }
      } else {
        stopTts();
      }
    });
    $('cancelAudio').addEventListener('click', () => {
      if (engineCtl) engineCtl.abort();
      const id = state.lastTaskId;
      if (id && API_BASE) {
        state.lastTaskId = null;
        fetch(`${API_BASE}/api/task/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: apiHeaders() }).catch(() => {});
      }
    });

    $('nextSteps').addEventListener('click', e => {
      const b = e.target.closest('[data-go]'); if (!b) return;
      const go = b.dataset.go;
      if (go === 'player') { $('player').classList.add('show'); $('player').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      else if (go === 'mv') { const el = document.querySelector('.mv'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      else if (go === 'srt') downloadSrt();
      else if (go === 'shareCard') makeShareCard();
      else if (go === 'shareCopy') shareCopyText();
    });

    // 歌词可以直接改：改完 MV 时间轴跟着变
    // 只在段落结构（行数 / 段落标签）变化时才清空分镜，局部改字不动分镜
    let lyricsTimer = 0;
    let lastLyricSig = lyricSignature($('lyrics').value);
    function lyricSignature(text) {
      // 只看段落标签 + 非空行数，忽略标点、空格变化
      const lines = String(text || '').split('\n').map(s => s.trim()).filter(Boolean);
      const tags = lines.filter(l => /^\[([^\]]+)\]$/.test(l)).map(l => l.replace(/^\[|[\]·].*$/g, ''));
      return tags.join('|') + ':' + lines.filter(l => !/^\[([^\]]+)\]$/.test(l)).length;
    }
    $('lyrics').addEventListener('input', () => {
      clearTimeout(lyricsTimer);
      lyricsTimer = setTimeout(() => {
        if (state.current) state.current.lyrics = $('lyrics').value;
        if (mv.playing) return;
        const sig = lyricSignature($('lyrics').value);
        if (sig !== lastLyricSig && mv.story.length) {
          mv.story = [];
          $('storyboard').innerHTML = '<div class="empty">歌词结构变了，点「生成 MV 分镜脚本」重新生成 🎬</div>';
        }
        lastLyricSig = sig;
        mvRefreshTimeline(); drawMv(0);
        renderTlEditor();
      }, 250);
    });
    $('length').addEventListener('change', () => { if (!mv.playing) { mvRefreshTimeline(); renderTlEditor(); drawMv(0); } });

    $('expAll').addEventListener('click', exportAll);
    $('impAll').addEventListener('change', importAll);

    // 快捷键：Ctrl/Cmd+Enter 生成歌词，Space 播放/暂停，Esc 取消出歌
    document.addEventListener('keydown', e => {
      if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); $('genBtn').click(); return; }
      }
      if (e.key === ' ' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'INPUT' && e.target.tagName !== 'SELECT') {
        e.preventDefault();
        if (state.current && state.current.audioUrl) { $('audio').play().catch(() => {}); }
        else if ($('mvAudio').src) { $('mvPlay').click(); }
        else { $('mvPlay').click(); }
      }
      if (e.key === 'Escape' && engineCtl) { $('cancelAudio').click(); }
    });

    initMv();
    renderSongs();
    if (state.songs.length) loadSong(state.songs[0], true);
    const draft = loadDraft();
    if (draft && draft.ts) {
      applyDraft(draft);
      applyMvRatio();
      mvRefreshTimeline(); renderTlEditor(); drawMv(0);
      toast('已恢复上次未完成的草稿');
    }
    let draftTimer = 0;
    const queueDraft = () => { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 400); };
    ['idea', 'title', 'songTitle', 'mood', 'voice', 'length', 'lyricMode', 'lyrics', 'prompt', 'mvStyle', 'mvRatio']
      .forEach(id => { const el = $(id); if (el) { el.addEventListener('input', queueDraft); el.addEventListener('change', queueDraft); } });
    $('styles').addEventListener('click', queueDraft);
    checkHealth();
    $('downloadAudio').addEventListener('click', downloadAudio);
    $('useSongMv').addEventListener('click', () => {
      $('mvUseSong').click();
      document.querySelector('.mv').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /* ---------- 写词 ---------- */
  function buildLyricPrompt(title, idea, styles, mood, voice, length) {
    const mins = length === 'short' ? '约1分钟，主歌1段+副歌1段+尾奏' : length === 'long' ? '约3分半，主歌2段+预副歌+副歌2段+桥段+尾奏' : '约2分半，主歌2段+预副歌+副歌2段+桥段+尾奏';
    const structure = length === 'short'
      ? '[Intro]\n（一句简短氛围描述）\n\n[Verse 1]\n4–6句\n\n[Chorus]\n4–6句，要抓耳、点题，重复歌名或核心意象\n\n[Outro]\n2句收束余味'
      : '[Intro]\n（一句简短氛围描述）\n\n[Verse 1]\n4–6句\n\n[Pre-Chorus]\n2–4句\n\n[Chorus]\n4–6句，要抓耳、点题，重复歌名或核心意象\n\n[Verse 2]\n4–6句\n\n[Chorus]\n4–6句\n\n[Bridge]\n2–4句，情绪转折\n\n[Outro]\n2–3句，收束余味';
    return [
      '你是专业的华语流行歌曲作词人。请根据下面的灵感写一首完整、可演唱的中文歌词。',
      '要求：句子口语自然、有画面感和情绪递进，押韵顺口，每句不超过18个字；不要解释、不要附注、不要给乐理说明。',
      `歌名：《${title}》`,
      `灵感：${idea.trim()}`,
      `曲风：${styles.join('、')}｜情绪：${mood}｜演唱：${voice}｜篇幅：${mins}`,
      '严格按以下结构输出，段落标签单独一行：',
      structure
    ].join('\n');
  }

  // AI 写词被限流时，记住冷却时间，别让按钮一直转圈
  // 阶梯冷却：连续失败时冷却越来越久，避免用户狂点按钮反复撞 429
  let aiDownUntil = 0;
  let aiFailStreak = 0;
  function aiLimited(text) {
    return /402|429|FREE_LIMIT|Free limit|限流|too many/i.test(String(text || ''));
  }
  function aiCoolDown() {
    const base = 60000; // 1 分钟起步
    const cooldown = base * Math.pow(2, Math.min(aiFailStreak, 4)); // 1m → 2m → 4m → 8m → 16m
    aiDownUntil = Date.now() + cooldown;
  }
  function fetchTimed(url, opts, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, Object.assign({ signal: ctrl.signal }, opts)).finally(() => clearTimeout(timer));
  }

  async function askAI(userPrompt) {
    if (Date.now() < aiDownUntil) throw new Error('AI 暂时被限流');
    let lastErr;
    // 先走自家同域代理，网络环境不对的浏览器也能用
    if (API_BASE) {
      try {
        const res = await fetchTimed(API_BASE + '/api/lyrics', {
          method: 'POST', headers: apiHeaders(),
          body: JSON.stringify({ prompt: userPrompt })
        }, 20000);
        const d = await res.json().catch(() => null);
        const text = (d && d.text || '').trim();
        if (res.ok && text.length >= 20) { aiFailStreak = 0; return text; }
        if (aiLimited((d && d.error) || res.status)) { aiCoolDown(); throw new Error('AI 暂时被限流'); }
      } catch (e) { lastErr = e; if (aiDownUntil > Date.now()) throw lastErr; }
    }
    for (const model of AI_MODELS) {
      try {
        const res = await fetchTimed(LYRIC_API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: userPrompt }] })
        }, 25000);
          if (!res.ok) {
            if (res.status === 402 || res.status === 429) { aiCoolDown(); throw new Error('AI 暂时被限流'); }
            throw new Error('HTTP ' + res.status);
          }
          const data = await res.json();
          const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
          const clean = (text || '').trim();
          if (!clean || clean.length < 20) throw new Error('返回内容过短');
          aiFailStreak = 0;
          return clean.replace(/^```[\w]*\s*/m, '').replace(/\s*```$/m, '').trim();
        } catch (e) { lastErr = e; aiFailStreak++; if (aiDownUntil > Date.now()) break; }
    }
    throw lastErr || new Error('AI 不可用');
  }

  async function aiLyrics(title, idea, styles, mood, voice, length) {
    const text = await askAI(buildLyricPrompt(title, idea, styles, mood, voice, length));
    if (text.length < 60) throw new Error('返回内容过短');
    return text;
  }

  function extractParts(idea) {
    const found = (arr) => shuffle(arr, hash(idea)).filter(w => idea.includes(w));
    return { images: found(IMAGES), feelings: found(FEELINGS) };
  }

  function makeTitle(idea, seed) {
    const custom = $('title').value.trim();
    if (custom) return custom;
    const { images, feelings } = extractParts(idea);
    const tokens = [...images, ...feelings];
    if (tokens.length >= 2) return tokens.slice(0, 2).join('与');
    if (tokens.length === 1) {
      const extra = pick(['那天', '以后', '之间', '未寄出的', '还在等', '的回响'], seed);
      return tokens[0] + extra;
    }
    const words = idea.replace(/[，。！？,.!?；;：:\s]/g, ' ').split(' ').filter(x => x.length >= 2 && x.length <= 5);
    if (words.length) return pick(words, seed) + pick(['的夜', '来信', '以后', '那天', '回声'], seed);
    return '写给' + pick(['那一夜', '还未说出口的话', '路过的风', '未来的自己'], seed);
  }

  function buildLyrics(idea, title, style, mood, voice, seed, length) {
    const { images, feelings } = extractParts(idea);
    const img = (i) => images.length ? images[i % images.length] : pick(IMAGES, seed + i);
    const feel = (i) => feelings.length ? feelings[i % feelings.length] : pick(FEELINGS, seed + i);
    const clean = idea.trim().replace(/[。！？.!?]+$/, '');
    const short = clean.length > 26 ? clean.slice(0, 26) + '…' : clean;

    const v1 = [
      `${img(0)}还留在${pick(['昨夜', '巷口', '掌心', '记忆里'], seed)}没走`,
      `我把${feel(0)}折进一句没说完的话`,
      `${short}`,
      `像${pick(['旧电影', '一封慢信', '没关的灯'], seed + 3)}反复重播啊`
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
      `就算明天要把${pick(['故事', '背影', '约定'], seed + 5)}吹散`,
      `此刻的我，仍愿意为这一秒${pick(['认真', '勇敢', '停留'], seed + 2)}买单`
    ];
    const v2 = [
      `${img(3)}把${pick(['影子', '温度', '日期'], seed + 7)}拉得很长`,
      `我学着把${feel(2)}，藏进${pick(['微笑', '沉默', '晚风'], seed + 1)}里放`,
      `那些来不及${pick(['告别', '出发', '兑现'], seed + 4)}的章节`,
      `都在${pick(['某个路口', '那页日记', '下一场雨'], seed + 9)}悄悄收场`
    ];
    const bridge = [
      `也许往后${pick(['某一天', '某个秋天', '很久以后'], seed + 6)}`,
      `我们会把${feel(1)}，听成一首歌`,
      `不用谁先开口，也不用谁记得`,
      `只愿${voice.includes('纯音乐') ? '这段旋律' : '这声吟唱'}，替我轻轻说过`
    ];
    const outro = [
      `${img(0)}慢慢淡了，${title}还没唱完`,
      `就把${feel(0)}，留给下一段${pick(['风', '天亮', '远方'], seed + 8)}`
    ];

    const tag = (name, lines) => `[${name}]\n${lines.join('\n')}`;
    const parts = [
      tag('Intro · ' + style + ' / ' + mood, ['（前奏渐入，' + pick(['钢琴', '木吉他', '合成器', '轻鼓点'], seed) + '铺底）']),
      tag('Verse 1', v1),
      tag('Chorus', chorus)
    ];
    if (length !== 'short') {
      parts.splice(2, 0, tag('Pre-Chorus', pre));
      parts.push(tag('Verse 2', v2), tag('Chorus', chorus), tag('Bridge', bridge));
    }
    parts.push(tag('Outro', outro));
    return parts.join('\n\n');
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
    const styles = state.styles.size ? [...state.styles] : ['华语流行'];
    const mood = $('mood').value;
    const voice = $('voice').value;
    const length = $('length').value;
    const seed = hash(idea + styles.join() + (forceRegen ? Date.now() : ''));
    const title = makeTitle(idea, seed);
    const prompt = buildPrompt(title, idea, styles, mood, voice, length);

    btn.disabled = true; btn.textContent = '正在写词…';
    let lyrics, source = 'template';
    if ($('lyricMode').value === 'ai') {
      $('statusText').textContent = 'AI 正在写词，大约十几秒…';
      try {
        lyrics = await aiLyrics(title, idea, styles, mood, voice, length);
        source = 'ai';
      } catch (e) {
        lyrics = buildLyrics(idea, title, styles.join(' / '), mood, voice, seed, length);
        toast('网络不太顺，先用本地模板写好了一版');
      }
    } else {
      lyrics = buildLyrics(idea, title, styles.join(' / '), mood, voice, seed, length);
    }
    btn.disabled = false; btn.textContent = '✨ 生成歌词与歌曲方案';

    $('songTitle').value = title;
    $('prompt').value = prompt;
    $('lyrics').value = lyrics;
    showSource(source);
    mv.story = [];
    mvRefreshTimeline(); drawMv(0);
    $('storyboard').innerHTML = '<div class="empty">歌词已更新，点「生成 MV 分镜脚本」🎬</div>';
    state.current = { id: Date.now(), title, idea, styles, mood, voice, length, lyrics, prompt, source, createdAt: new Date().toLocaleString('zh-CN') };
    $('nextSteps').hidden = false;
    syncNextSteps();
    renderTlEditor();
    $('statusText').textContent = source === 'ai'
      ? 'AI 写完了一版 · 可以直接改，也可以接着做 MV'
      : '本地模板写好了 · 不联网也能用，可以点「换一版词」或直接改';

    state.songs.unshift(state.current);
    saveSongs(); renderSongs();

    // 不自动触发出歌：用户可能只想写歌词做 MV，不一定要等 10-40 秒出歌
    if (state.engineReady) {
      toast('歌词写好了 🎶', { label: '🎧 现在就出歌', fn: () => { if (state.current) callEngine(state.current).catch(handleEngineError); } });
      $('statusText').textContent = '歌词写好了 · 点「现在就出歌」开始生成成曲（约 10–40 秒），也可以先做 MV';
    } else {
      toast('歌词写好了 🎶');
    }
  }

  /* ---------- 出歌（音频引擎） ---------- */
  let engineCtl = null;
  function sleepAbort(ms, signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      function onAbort() { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); }
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  function handleEngineError(e) {
    const msg = String(e && e.message || e);
    if (e && e.name === 'AbortError') {
      $('statusText').textContent = '已停止出歌 · 歌词还在，可以继续做 MV';
      toast('已停止等待（远端任务可能仍在生成，结果不再保存）');
    } else if (/未配置|503/.test(msg)) {
      state.engineReady = false; setNeedKey();
      toast('出歌要先配一次密钥（页面底部有步骤）');
    } else {
      const detail = msg.replace(/^Error:\s*/i, '').slice(0, 140);
      $('statusText').textContent = '歌词写好了 · 出歌没成功：' + detail;
      toast('出歌没成功，歌词还在', {
        label: '重试出歌',
        fn: () => { if (state.current) callEngine(state.current).catch(handleEngineError); }
      });
    }
  }

  async function callEngine(song) {
    engineCtl = new AbortController();
    const signal = engineCtl.signal;
    const cancel = $('cancelAudio');
    cancel.hidden = false;
    const t0 = Date.now();
    let polling = false;
    const tick = () => {
      if (!polling) $('statusText').textContent = `正在出歌，已等 ${Math.round((Date.now() - t0) / 1000)} 秒…（免费引擎通常 10–40 秒）`;
    };
    tick();
    const tickTimer = setInterval(tick, 1000);
    try {
      const res = await fetch(API_BASE + '/api/generate', {
        method: 'POST', headers: apiHeaders(), signal,
        body: JSON.stringify({
          title: song.title, prompt: song.prompt, lyrics: song.lyrics,
          style: song.styles, mood: song.mood, voice: song.voice, length: song.length || $('length').value
        })
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || ('引擎返回 ' + res.status));
      }
      const data = await res.json();
      let url = data.audioUrl || data.url;
      if (!url && data.taskId) {
        state.lastTaskId = data.taskId;
        polling = true;
        for (let i = 0; i < 90; i++) {
          await sleepAbort(3000, signal);
          const q = await fetch(`${API_BASE}/api/task/${encodeURIComponent(data.taskId)}`, { signal });
          const j = await q.json().catch(() => ({}));
          if (j.status === 'succeeded' && (j.audioUrl || j.url)) { url = j.audioUrl || j.url; break; }
          if (j.status === 'cancelled') throw Object.assign(new Error('已取消'), { name: 'AbortError' });
          if (j.status === 'failed') throw new Error(j.error || '引擎返回失败');
          $('statusText').textContent = `正在出歌，已等 ${Math.round((Date.now() - t0) / 1000)} 秒…（${j.status === 'queued' ? '排队中' : '生成中'}，免费引擎通常 10–40 秒）`;
        }
      }
      if (!url) throw new Error('还没拿到音频，请稍后再试');
      const au = $('audio');
      setMvCrossOrigin(au, url);
      au.src = url;
      $('player').classList.add('show');
      song.audioUrl = url;
      song.audioProvider = data.provider || 'ace';
      saveSongs(); syncNextSteps();
      $('statusText').textContent = '出歌完成 · 可以直接试听';
      toast('出歌完成 🎧');
    } finally {
      clearInterval(tickTimer);
      cancel.hidden = true;
      engineCtl = null;
    }
  }

  /* ---------- 作品本 ---------- */
  function exportTxt() {
    if (!state.current) return toast('先生成一首歌吧');
    const s = state.current;
    const text = `${s.title}\n曲风：${s.styles.join(' / ')}｜情绪：${s.mood}｜演唱：${s.voice}\n灵感：${s.idea}\n\n${s.prompt}\n\n${s.lyrics}\n`;
    download(s.title.replace(/[\\/:*?"<>|]/g, '') + '.txt', text, '已导出歌词文件');
  }
  function download(name, text, okMsg) {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);
    if (okMsg) toast(okMsg);
  }
  async function downloadAudio() {
    const url = $('audio').src;
    if (!url) return toast('还没有成曲可下载');
    const name = ($('songTitle').value || 'song').replace(/[\\/:*?"<>|]/g, '');
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const blob = await r.blob();
      const ext = /wav/i.test(blob.type) ? 'wav' : /mpeg|mp3/i.test(blob.type) ? 'mp3' : /ogg/i.test(blob.type) ? 'ogg' : 'audio';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `${name}.${ext}`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 8000);
      toast('已下载音频到本机（' + Math.round(blob.size / 1024) + ' KB）');
    } catch (e) {
      toast('浏览器拦住了下载，可点音频右键「另存为」');
    }
  }
  function fmtDate() {
    const d = new Date();
    return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  }
  function exportAll() {
    const data = { app: 'song-studio', version: 1, exportedAt: new Date().toISOString(), songs: state.songs };
    download('song-studio-backup-' + fmtDate() + '.json', JSON.stringify(data, null, 2), '已导出备份（' + state.songs.length + ' 首）');
  }
  function importAll(e) {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const d = JSON.parse(String(reader.result));
        const list = Array.isArray(d) ? d : (Array.isArray(d && d.songs) ? d.songs : null);
        if (!list) throw new Error('格式不对');
        const seen = new Set(state.songs.map(s => s.id));
        let n = 0;
        for (const s of list) {
          if (n >= 100) break; // 防止超大文件撑爆 localStorage
          if (!s || !s.title || seen.has(s.id)) continue;
          state.songs.push(Object.assign({}, s, {
            title: String(s.title).slice(0, 100),
            styles: Array.isArray(s.styles) ? s.styles.slice(0, 12) : [],
            lyrics: String(s.lyrics || '').slice(0, 20000)
          })); seen.add(s.id); n++;
        }
        saveSongs(); renderSongs();
        toast(n ? '导入了 ' + n + ' 首' : '没有新的歌（可能已经在了）');
      } catch (err) {
        toast('这个文件读不出来，要选本站导出的 json');
      }
      e.target.value = '';
    };
    reader.readAsText(f);
  }

  function renderSongs() {
    const box = $('songList');
    if (!state.songs.length) { box.innerHTML = '<div class="empty">还没有作品，先写第一首吧 🎶</div>'; return; }
    box.innerHTML = state.songs.map((s, i) =>
      `<div class="songitem"><div><b>🎵 ${esc(s.title)}</b><span>${esc(s.createdAt)} · ${esc((s.styles || []).join('/'))} · ${esc(s.mood || '')}</span></div>
       <div style="display:flex;gap:6px;flex:none">
         ${s.audioUrl ? `<button class="btn btn-ghost" data-play="${i}">试听</button>` : ''}
         <button class="btn btn-ghost" data-load="${i}">载入</button>
         <button class="btn btn-ghost" data-del="${i}">删除</button>
       </div></div>`).join('');
  }

  function loadSong(s, silent) {
    if (!s) return;
    state.current = s;
    setFormFromSong(s);
    $('songTitle').value = s.title || '';
    $('prompt').value = s.prompt || '';
    $('lyrics').value = s.lyrics || '';
    $('idea').value = s.idea || '';
    showSource(s.source || 'template');
    mv.story = [];
    mvRefreshTimeline(); drawMv(0);
    renderTlEditor();
    $('storyboard').innerHTML = '<div class="empty">歌词已更新，点「生成 MV 分镜脚本」🎬</div>';
    if (!silent) saveDraft();
    if (s.audioUrl) {
      setMvCrossOrigin($('audio'), s.audioUrl);
      $('audio').src = s.audioUrl;
      $('player').classList.add('show');
    } else {
      $('audio').removeAttribute('src');
      $('player').classList.remove('show');
    }
    $('nextSteps').hidden = false;
    syncNextSteps();
    if (!silent) {
      $('statusText').textContent = s.audioUrl ? '已载入《' + s.title + '》· 可直接试听' : '已载入《' + s.title + '》· 可以接着做 MV';
      toast('已载入《' + s.title + '》');
    }
  }
  function setFormFromSong(s) {
    state.styles = new Set(Array.isArray(s.styles) && s.styles.length ? s.styles : ['华语流行']);
    $('styles').querySelectorAll('.chip').forEach(el => el.classList.toggle('on', state.styles.has(el.dataset.s)));
    if (s.mood && [...$('mood').options].some(o => o.value === s.mood)) $('mood').value = s.mood;
    if (s.voice && [...$('voice').options].some(o => o.value === s.voice)) $('voice').value = s.voice;
    if (s.length && [...$('length').options].some(o => o.value === s.length)) $('length').value = s.length;
    $('title').value = ''; // 歌名输入框是「下一首的自定义歌名」，不回填
  }

  $('songList').addEventListener('click', e => {
    const load = e.target.closest('[data-load]'), del = e.target.closest('[data-del]'), play = e.target.closest('[data-play]');
    if (load) {
      loadSong(state.songs[Number(load.dataset.load)]);
    } else if (del) {
      const i = Number(del.dataset.del);
      const s = state.songs[i]; if (!s) return;
      state.songs.splice(i, 1);
      saveSongs(); renderSongs();
      toast('已删除《' + s.title + '》', {
        label: '撤销',
        fn: () => { state.songs.splice(i, 0, s); saveSongs(); renderSongs(); toast('已恢复'); }
      });
    } else if (play) {
      const s = state.songs[Number(play.dataset.play)];
      if (!s || !s.audioUrl) return;
      $('audio').src = s.audioUrl; $('player').classList.add('show'); $('audio').play();
    }
  });

  /* ================= 歌词 MV 工坊 ================= */
  const MV_SEC = { short: 60, normal: 150, long: 210 };
  // MV 动效模板：只改配色/光晕/字效参数，绘制逻辑共用一套
  const MV_THEMES = {
    '星夜霓虹': {
      bg: ['#0b0d17', '#191d3a'], glow1: ['rgba(139,92,246,.38)', 'rgba(139,92,246,0)'],
      glow2: ['rgba(236,72,153,.22)', 'rgba(236,72,153,0)'],
      title: 'rgba(196,181,253,.55)', section: 'rgba(34,211,238,.75)',
      hit: '#fff', hitShadow: 'rgba(236,72,153,.55)', dim: 'rgba(226,232,255,.32)',
      bar: ['#8b5cf6', '#ec4899'], drift: 1, bob: 0
    },
    '暖阳胶片': {
      bg: ['#1c120c', '#3b2416'], glow1: ['rgba(251,146,60,.32)', 'rgba(251,146,60,0)'],
      glow2: ['rgba(250,204,21,.18)', 'rgba(250,204,21,0)'],
      title: 'rgba(253,230,138,.65)', section: 'rgba(251,191,36,.78)',
      hit: '#fffbeb', hitShadow: 'rgba(249,115,22,.55)', dim: 'rgba(254,243,199,.30)',
      bar: ['#f59e0b', '#f97316'], drift: 0.6, bob: 2
    },
    '深海静谧': {
      bg: ['#061422', '#0c2d3c'], glow1: ['rgba(34,211,238,.28)', 'rgba(34,211,238,0)'],
      glow2: ['rgba(59,130,246,.20)', 'rgba(59,130,246,0)'],
      title: 'rgba(165,243,252,.60)', section: 'rgba(125,211,252,.75)',
      hit: '#f0fdff', hitShadow: 'rgba(34,211,238,.55)', dim: 'rgba(207,250,254,.30)',
      bar: ['#06b6d4', '#3b82f6'], drift: 0.8, bob: 4
    },
    '国风墨韵': {
      bg: ['#120f0d', '#26201a'], glow1: ['rgba(209,163,102,.24)', 'rgba(209,163,102,0)'],
      glow2: ['rgba(185,68,62,.18)', 'rgba(185,68,62,0)'],
      title: 'rgba(231,205,168,.65)', section: 'rgba(220,180,120,.78)',
      hit: '#fff7e8', hitShadow: 'rgba(185,68,62,.50)', dim: 'rgba(231,220,200,.30)',
      bar: ['#b48a55', '#b9443e'], drift: 0.4, bob: 0
    },
    '极简黑白': {
      bg: ['#09090b', '#18181b'], glow1: ['rgba(255,255,255,.10)', 'rgba(255,255,255,0)'],
      glow2: ['rgba(255,255,255,.06)', 'rgba(255,255,255,0)'],
      title: 'rgba(255,255,255,.55)', section: 'rgba(255,255,255,.45)',
      hit: '#ffffff', hitShadow: 'rgba(255,255,255,.35)', dim: 'rgba(255,255,255,.22)',
      bar: ['#a1a1aa', '#f4f4f5'], drift: 0.2, bob: 0
    }
  };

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

  function lyricWeight(text) {
    // 中文一个字约 0.4 秒，标点 0.2 秒，英文单词按 0.3 秒/字
    let w = 0;
    for (const ch of text) {
      if (ch >= '\u4e00' && ch <= '\u9fff') w += 0.42;       // 中文
      else if (ch === '，' || ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === '：') w += 0.22; // 中文标点
      else if (ch === ',' || ch === '.' || ch === '!' || ch === '?' || ch === '-') w += 0.18;               // 英文标点
      else if (ch === ' ' || ch === '\t') w += 0.05;         // 空格
      else w += 0.28;                                        // 英文/数字/符号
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

  // 从 SRT / LRC 文本解析时间轴，支持手动粘贴导入或与自动推算对比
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
  function applySubtitleTimeline(parsed, total) {
    if (!parsed || !parsed.length || !mv.timeline.length) return 0;
    const src = mv.timeline;
    // 行文本顺序匹配：歌词行含字幕文本或字幕含歌词行，其次按顺序对应
    const ov = [];
    let used = 0;
    src.forEach((seg, i) => {
      const key = String(seg.text || '').replace(/[\s，。！？、,.!?]/g, '').slice(0, 6);
      let hit = -1;
      if (key) hit = parsed.findIndex((p, j) => !ov[j] && p.text && p.text.replace(/[\s，。！？、,.!?]/g, '').includes(key));
      if (hit < 0 && i < parsed.length && !ov[i]) hit = i;
      if (hit >= 0) {
        const p = parsed[hit];
        ov[i] = {
          start: Math.max(0, Math.min(total - 0.2, p.start)),
          end: Math.max(p.start + 0.2, Math.min(total, p.end))
        };
        used++;
      }
    });
    if (!used) return 0;
    if (state.current) { state.current.tlOverride = ov; saveSongs(); }
    mvRefreshTimeline();
    if (mv.story.length) mv.story.forEach((s, i) => { if (mv.timeline[i]) { s.start = mv.timeline[i].start; s.end = mv.timeline[i].end; } });
    renderTlEditor(); drawMv(0);
    return used;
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
    mv.lines = parseLyrics($('lyrics').value);
    mv.timeline = buildTimeline(mv.lines, mv.duration);
    const ov = state.current && state.current.tlOverride;
    if (Array.isArray(ov)) {
      mv.timeline = mv.timeline.map((seg, i) => {
        const o = ov[i]; if (!o) return seg;
        const start = Math.max(0, Math.min(mv.duration - 0.2, Number(o.start) || seg.start));
        const end = Math.max(start + 0.2, Math.min(mv.duration, Number(o.end) || seg.end));
        return Object.assign({}, seg, { start, end });
      });
    }
  }

  function renderTlEditor() {
    const box = $('tlEditor'); if (!box) return;
    if (!mv.timeline.length) { box.innerHTML = '<div class="empty">还没有歌词行</div>'; return; }
    box.innerHTML = mv.timeline.map((s, i) => `
      <div class="tlrow"><span class="tlt" title="${esc(s.text)}">${i + 1}. ${esc(s.text)}</span>
        <input type="number" step="0.1" min="0" max="${mv.duration}" value="${s.start.toFixed(1)}" data-tl="start" data-i="${i}" aria-label="起始秒">
        <span class="tlunit">→</span>
        <input type="number" step="0.1" min="0" max="${mv.duration}" value="${s.end.toFixed(1)}" data-tl="end" data-i="${i}" aria-label="结束秒">
        <span class="tlunit">秒</span>
        <button class="tlbtn" type="button" data-tap="${i}" title="播放到这句开头时点一下，自动记为起始秒">打点</button>
      </div>`).join('');
  }
  function applyTlEditor() {
    const ov = [];
    $('tlEditor').querySelectorAll('input[data-tl]').forEach(inp => {
      const i = Number(inp.dataset.i);
      if (!ov[i]) ov[i] = {};
      ov[i][inp.dataset.tl] = Number(inp.value);
    });
    if (state.current) { state.current.tlOverride = ov; saveSongs(); }
    mvRefreshTimeline();
    if (mv.story.length) mv.story.forEach((s, i) => { if (mv.timeline[i]) { s.start = mv.timeline[i].start; s.end = mv.timeline[i].end; } });
    renderTlEditor(); drawMv(0);
    toast('时间轴已应用，字幕和 MV 同步更新');
  }
  function resetTlEditor() {
    if (state.current) { delete state.current.tlOverride; saveSongs(); }
    mvRefreshTimeline(); renderTlEditor(); drawMv(0);
    toast('已恢复按字数自动分配时间');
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

  // 背景与字符宽度缓存：30fps 录制时避免每帧重建渐变和 measureText
  let mvPaintCache = null, mvWidthCache = new Map();
  function mvTheme() {
    const sel = $('mvTheme');
    return MV_THEMES[(sel && sel.value) || '星夜霓虹'] || MV_THEMES['星夜霓虹'];
  }
  function mvPaint(W, H) {
    const th = mvTheme();
    if (mvPaintCache && mvPaintCache.W === W && mvPaintCache.H === H && mvPaintCache.theme === th) return mvPaintCache;
    const bg = document.createElement('canvas'); bg.width = W; bg.height = H;
    const bc = bg.getContext('2d');
    const g = bc.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, th.bg[0]); g.addColorStop(1, th.bg[1]);
    bc.fillStyle = g; bc.fillRect(0, 0, W, H);
    const glow = (r, c0, c1) => {
      const s = document.createElement('canvas'); s.width = s.height = r * 2;
      const sc = s.getContext('2d');
      const rg = sc.createRadialGradient(r, r, 0, r, r, r);
      rg.addColorStop(0, c0); rg.addColorStop(1, c1);
      sc.fillStyle = rg; sc.fillRect(0, 0, r * 2, r * 2);
      return s;
    };
    mvPaintCache = {
      W, H, bg, theme: th,
      glow1: glow(Math.round(Math.min(W, H) * 0.5), th.glow1[0], th.glow1[1]),
      glow2: glow(Math.round(Math.min(W, H) * 0.4), th.glow2[0], th.glow2[1])
    };
    mvWidthCache.clear();
    return mvPaintCache;
  }
  function charWidths(ctx, fs, text) {
    const key = fs + '|' + text;
    let w = mvWidthCache.get(key);
    if (w) return w;
    ctx.font = `800 ${fs}px "PingFang SC","Microsoft YaHei",sans-serif`;
    w = Array.from(text).map(ch => ctx.measureText(ch).width);
    if (mvWidthCache.size > 400) mvWidthCache.clear();
    mvWidthCache.set(key, w);
    return w;
  }
  function applyMvRatio() {
    const c = $('mvCanvas'); if (!c) return;
    const vertical = $('mvRatio') && $('mvRatio').value === '9:16';
    c.width = vertical ? 720 : 1280;
    c.height = vertical ? 1280 : 720;
    c.classList.toggle('ratio-9-16', vertical);
    mvPaintCache = null; mvWidthCache.clear();
    drawMv(0);
  }
  function drawMv(t) {
    const c = $('mvCanvas'); if (!c) return;
    const ctx = c.getContext('2d'); const W = c.width, H = c.height;
    const V = H > W; // 9:16 竖屏
    const P = mvPaint(W, H), th = P.theme;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(P.bg, 0, 0);
    const ox = W / 2 + Math.sin(t * 0.33) * (V ? 110 : 280) * th.drift,
          oy = H * 0.42 + Math.cos(t * 0.27) * 90 * th.drift + Math.sin(t * 0.7) * th.bob;
    ctx.drawImage(P.glow1, ox - P.glow1.width / 2, oy - P.glow1.height / 2);
    const ox2 = W * 0.78 - Math.sin(t * 0.21) * (V ? 80 : 200) * th.drift, oy2 = H * 0.66;
    ctx.drawImage(P.glow2, ox2 - P.glow2.width / 2, oy2 - P.glow2.height / 2);

    const pad = V ? 44 : 42;
    const title = $('songTitle').value || '未命名';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `600 ${V ? 28 : 26}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.fillStyle = th.title;
    ctx.fillText('♪ ' + title, W / 2, V ? 72 : 56);

    const tl = mv.timeline;
    if (!tl.length) {
      ctx.font = `600 ${V ? 30 : 34}px "PingFang SC","Microsoft YaHei",sans-serif`;
      ctx.fillStyle = 'rgba(226,232,255,.45)';
      ctx.fillText(V ? '先写好歌词\n歌词会逐字点亮' : '先写好歌词，歌词会在播放时逐字点亮', W / 2, H / 2);
      return;
    }
    let idx = tl.findIndex(s => t >= s.start && t < s.end);
    if (idx < 0) idx = t < tl[0].start ? 0 : tl.length - 1;
    const seg = tl[idx];

    ctx.textAlign = 'left';
    ctx.font = `600 ${V ? 24 : 22}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.fillStyle = th.section;
    ctx.fillText(seg.section || '', pad, V ? 120 : 44);

    const chars = Array.from(seg.text);
    const maxW = W - pad * 2;
    let fs = Math.max(V ? 34 : 34, Math.min(64, Math.floor(maxW / Math.max(6, chars.length))));
    let widths = charWidths(ctx, fs, seg.text);
    // 竖屏单句过长时自动折行（最多 3 行）
    let lines = [{ chars, widths }];
    if (V && widths.reduce((a, b) => a + b, 0) > maxW) {
      fs = Math.max(36, Math.min(56, Math.floor(maxW / 12)));
      widths = charWidths(ctx, fs, seg.text);
      lines = [];
      let cur = [], cw = [], sum = 0;
      chars.forEach((ch, i) => {
        if (sum + widths[i] > maxW && cur.length) { lines.push({ chars: cur, widths: cw }); cur = []; cw = []; sum = 0; }
        cur.push(ch); cw.push(widths[i]); sum += widths[i];
      });
      if (cur.length) lines.push({ chars: cur, widths: cw });
      lines = lines.slice(0, 3);
    }
    const p = Math.min(1, Math.max(0, (t - seg.start) / Math.max(0.1, seg.end - seg.start)));
    const active = Math.floor(p * chars.length);
    const lineH = fs * 1.45;
    const startY = H / 2 - (lines.length - 1) * lineH / 2;
    ctx.font = `800 ${fs}px "PingFang SC","Microsoft YaHei",sans-serif`;
    let ci = 0;
    lines.forEach((ln, li) => {
      let x = (W - ln.widths.reduce((a, b) => a + b, 0)) / 2;
      const y = startY + li * lineH;
      ln.chars.forEach((ch, i) => {
        const hit = ci < active;
        if (hit) { ctx.shadowColor = th.hitShadow; ctx.shadowBlur = 18; ctx.fillStyle = th.hit; }
        else { ctx.shadowBlur = 0; ctx.fillStyle = th.dim; }
        ctx.fillText(ch, x, y);
        x += ln.widths[i]; ci++;
      });
    });
    ctx.shadowBlur = 0;

    const next = tl[idx + 1];
    if (next) {
      ctx.textAlign = 'center';
      ctx.font = `600 ${V ? 24 : 26}px "PingFang SC","Microsoft YaHei",sans-serif`;
      ctx.fillStyle = 'rgba(226,232,255,.30)';
      ctx.fillText(next.text.slice(0, V ? 22 : 40), W / 2, Math.min(H - 120, startY + (lines.length - 1) * lineH + lineH + 34));
    }

    const bw = W * 0.76, bx = (W - bw) / 2, by = H - (V ? 96 : 64);
    ctx.fillStyle = 'rgba(255,255,255,.10)'; ctx.fillRect(bx, by, bw, 4);
    const prog = Math.min(1, Math.max(0, t / mvDuration()));
    const pg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    pg.addColorStop(0, th.bar[0]); pg.addColorStop(1, th.bar[1]);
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
      const pair = MV_SCENES[i % MV_SCENES.length];
      const scene = pair[0], shot = pair[1];
      return Object.assign({}, l, {
        scene: scene + '（' + ['远景', '中景', '特写', '空镜'][i % 4] + '）',
        prompt: `${styleName}，${scene}，画面情绪对应歌词「${l.text}」，${shot}，16:9 横屏`
      });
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
      if (r && r[1] && r[2]) return Object.assign({}, l, { scene: r[1], prompt: r[2] });
      const fb = localStoryboard([l], styleName)[0];
      return Object.assign({}, l, { scene: fb.scene, prompt: fb.prompt });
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

  function playThrough(onProgress) {
    return new Promise(resolve => {
      const a = $('mvAudio');
      mvRefreshTimeline();
      let done = false;
      const finish = () => { if (done) return; done = true; mv._stopPlay = null; resolve(); };
      mv._stopPlay = finish;
      const total = Math.max(1, (mvHasAudioSrc() && isFinite(a.duration) && a.duration > 0) ? a.duration : mv.duration);
      const t0 = performance.now();
      const prog = setInterval(() => {
        const p = mvHasAudioSrc() && !a.paused ? a.currentTime : (performance.now() - t0) / 1000;
        if (onProgress) onProgress(Math.min(1, p / total), Math.min(total, p), total);
      }, 250);
      const end = () => { clearInterval(prog); finish(); };
      if (mvHasAudioSrc()) {
        a.currentTime = 0;
        const onEnd = () => { a.removeEventListener('ended', onEnd); end(); };
        a.addEventListener('ended', onEnd);
        mvEnsureLoop();
        a.play().catch(() => { a.removeEventListener('ended', onEnd); end(); });
        setTimeout(() => { a.removeEventListener('ended', onEnd); end(); }, (total + 6) * 1000);
      } else {
        mv.simStart = performance.now();
        mvEnsureLoop();
        const iv = setInterval(() => { if (!mv.playing) { clearInterval(iv); end(); } }, 200);
      }
    });
  }

  // 把成曲音频解成 AudioBuffer，供 CCapture WebCodecs 直接混流进 MP4（绕过 MediaRecorder 的跨域限制）
  async function mvAudioBuffer(timeoutSec) {
    const a = $('mvAudio');
    if (!mvHasAudioSrc() || !a.crossOrigin) return null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      const ctx = new AC();
      try {
        const res = await fetch(a.currentSrc || a.src, { signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(30000) : undefined });
        if (!res.ok) return null;
        const buf = await ctx.decodeAudioData(await res.arrayBuffer());
        // 截取到视频实际长度，避免整首歌被编进短片
        const maxLen = Math.min(buf.length, Math.ceil(timeoutSec * buf.sampleRate));
        if (maxLen >= buf.length) return buf;
        const trimmed = ctx.createBuffer(buf.numberOfChannels, maxLen, buf.sampleRate);
        for (let c = 0; c < buf.numberOfChannels; c++) {
          trimmed.getChannelData(c).set(buf.getChannelData(c).subarray(0, maxLen));
        }
        return trimmed;
      } finally { await ctx.close().catch(() => {}); }
    } catch { return null; }
  }

  function mvDownloadBlob(blob, ext, hasAudio) {
    const name = ($('songTitle').value || 'song').replace(/[\\/:*?"<>|]/g, '_') + '_MV.' + ext;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    document.body.appendChild(link);
    link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 8000);
    toast(hasAudio ? 'MV 录制完成 🎬（含音轨）' : 'MV 录制完成 🎬（无声，可在剪映配乐）');
  }

  // 老浏览器降级：MediaRecorder 实时录 WebM
  async function recordMvLegacy(canvas, total) {
    const a = $('mvAudio');
    let stream;
    try { stream = canvas.captureStream(30); } catch { return toast('浏览器不支持画面录制，请改用下载字幕 + 剪映'); }
    let hasAudio = false;
    try {
      if (mvHasAudioSrc() && a.captureStream) {
        const tr = a.captureStream().getAudioTracks()[0];
        if (tr) { stream.addTrack(tr); hasAudio = true; }
      }
    } catch { /* 跨域音频无法捕获 */ }
    const types = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    const mimeType = types.find(t => MediaRecorder.isTypeSupported(t));
    if (!mimeType) return toast('浏览器不支持视频导出，请改用下载字幕 + 剪映');
    const chunks = [];
    const rec = new MediaRecorder(stream, { mimeType });
    mv.recCancelled = false;
    rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      mvStopLoop();
      if (!a.paused) a.pause();
      if (!mv.recCancelled) mvDownloadBlob(new Blob(chunks, { type: 'video/webm' }), 'webm', hasAudio);
      else toast('已停止录制（前面的片段已保存）');
    };
    rec.start();
    await playThrough((p, cur, tot) => mvRecProgress(cur, tot, p));
    if (rec.state !== 'inactive') rec.stop();
  }

  function mvRecProgress(cur, total, p) {
    $('mvRecText').textContent = `录制中… ${cur.toFixed(1)} / ${total.toFixed(1)} 秒（${Math.round(p * 100)}%）`;
    $('mvRecBar').style.width = Math.round(p * 100) + '%';
  }

  // CCapture 方案：按固定帧率逐帧离线渲染，直出 MP4（含音轨），不依赖实时播放
  async function recordMvCcapture(canvas, total) {
    const CC = window.CCapture;
    const fps = 30;
    const frameLimit = Math.max(1, Math.ceil(total * fps));
    const audioBuf = await mvAudioBuffer(total);
    const capturer = new CC.FrameWrap({
      format: 'mp4', framerate: fps, frameLimit, quality: 90,
      name: ($('songTitle').value || 'song').replace(/[\\/:*?"<>|]/g, '_') + '_MV',
      audio: audioBuf
    });
    mv.recCancelled = false;
    capturer.on('frame', n => mvRecProgress(n / fps, total, n / frameLimit));
    capturer.on('error', e => { console.error(e); mv.recCancelled = true; toast('编码出错：' + String(e.message || e)); });
    await capturer.start();
    try {
      for (let i = 0; i < frameLimit && capturer.capturing && !mv.recCancelled; i++) {
        if (i % 4 === 0) await new Promise(r => setTimeout(r, 0)); // 让 UI 刷新进度
        drawMv(i / fps);
        await capturer.capture(canvas);
      }
    } finally {
      await capturer.stop();
    }
    const blob = await capturer.save(() => {}); // 自己接管下载，避免重名文件
    await capturer.dispose();
    if (mv.recCancelled) return toast('已停止录制（已生成前面的片段）');
    if (blob && blob.size) mvDownloadBlob(blob, 'mp4', !!audioBuf);
    else toast('编码结果为空，请改用下载字幕 + 剪映');
  }

  async function recordMv() {
    mvRefreshTimeline();
    if (!mv.lines.length) return toast('先写好歌词再录制 🎬');
    const canvas = $('mvCanvas');
    const CC = window.CCapture;
    const useCC = !!(CC && CC.FrameWrap && typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined');
    $('mvRec').disabled = true; $('mvRec').textContent = '录制中…';
    $('mvRecCancel').hidden = false; $('mvRecProgress').hidden = false;
    mvRecProgress(0, mv.duration, 0);
    try {
      if (useCC) await recordMvCcapture(canvas, mv.duration);
      else await recordMvLegacy(canvas, mv.duration);
    } catch (e) {
      console.error(e);
      toast('录制失败：' + String(e.message || e) + '，可改用下载字幕 + 剪映');
    } finally {
      mvStopLoop();
      if ($('mvAudio') && !$('mvAudio').paused) $('mvAudio').pause();
      $('mvRec').disabled = false; $('mvRec').textContent = useCC ? '⏺ 导出 MP4' : '⏺ 录制导出 WebM';
      $('mvRecCancel').hidden = true; $('mvRecProgress').hidden = true;
    }
  }

  function downloadSrt() {
    mvRefreshTimeline();
    const tl = mv.story.length ? mv.story : mv.timeline;
    if (!tl.length) return toast('先把歌词写出来');
    const srt = tl.map((s, i) => `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.text}\n`).join('\n');
    download(($('songTitle').value || 'song') + '.srt', srt, '字幕已下载，可导入剪映 / OpenFilm');
  }

  function copyStory() {
    if (!mv.story.length) return toast('先生成 MV 分镜脚本');
    copy(mv.story.map((s, i) => `${i + 1}. ${s.text}\n画面：${s.scene}\n即梦提示词：${s.prompt}`).join('\n\n'), '分镜脚本已复制');
  }

  /* ---------- 歌词金句分享图 + 社媒文案 ---------- */
  function bestLines() {
    const lines = parseLyrics($('lyrics').value);
    const chorus = lines.filter(l => /Chorus|副歌/i.test(l.section || ''));
    const pool = (chorus.length >= 2 ? chorus : lines).map(l => l.text).filter(Boolean);
    return pool.slice(0, 3);
  }
  function makeShareCard() {
    const title = $('songTitle').value || state.current?.title || '未命名';
    const lines = bestLines();
    if (!lines.length) return toast('先写好歌词再生成分享图');
    const c = document.createElement('canvas'); c.width = 1080; c.height = 1350;
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 1080, 1350);
    g.addColorStop(0, '#0b0d17'); g.addColorStop(1, '#191d3a');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 1080, 1350);
    const rg = ctx.createRadialGradient(540, 520, 0, 540, 520, 520);
    rg.addColorStop(0, 'rgba(139,92,246,.40)'); rg.addColorStop(1, 'rgba(139,92,246,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, 1080, 1350);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(196,181,253,.65)'; ctx.font = '600 30px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('♪ 一语成歌 · 一句话写成一首歌', 540, 120);
    ctx.fillStyle = '#fff'; ctx.font = '800 72px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.fillText('《' + title.slice(0, 14) + '》', 540, 260);
    ctx.fillStyle = 'rgba(226,232,255,.92)'; ctx.font = '600 52px "PingFang SC","Microsoft YaHei",sans-serif';
    lines.forEach((ln, i) => ctx.fillText(ln.slice(0, 20), 540, 480 + i * 120));

    // 如果有成曲音频，把波形画进分享图（异步，不阻塞下载）
    const audioUrl = state.current && state.current.audioUrl;
    if (audioUrl) {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      fetch(audioUrl).then(r => r.arrayBuffer()).then(buf => ac.decodeAudioData(buf).then(aud => {
        const ch = aud.getChannelData(0);
        const ww = 800, wx = (1080 - ww) / 2, wy = 880, wh = 60;
        const step = Math.max(1, Math.floor(ch.length / ww));
        ctx.strokeStyle = 'rgba(236,72,153,.85)'; ctx.lineWidth = 2; ctx.beginPath();
        for (let x = 0; x < ww; x++) {
          let min = 1, max = -1;
          for (let i = 0; i < step; i++) { const v = ch[x * step + i] || 0; if (v < min) min = v; if (v > max) max = v; }
          const y = wy + (1 - (max + 1) / 2) * wh, y2 = wy + (1 - (min + 1) / 2) * wh;
          ctx.moveTo(wx + x, y); ctx.lineTo(wx + x, y2);
        }
        ctx.stroke();
        // 重新输出（波形已画好）
        outputShareBlob();
      })).catch(() => outputShareBlob());
    } else {
      outputShareBlob();
    }

    function outputShareBlob() {
      ctx.fillStyle = 'rgba(34,211,238,.65)'; ctx.font = '500 28px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText((state.current?.styles || []).join(' / ') || '华语流行', 540, 1050);
      ctx.fillStyle = 'rgba(226,232,255,.45)'; ctx.font = '500 26px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.fillText('mc.1211.cc.cd · 免费 AI 写歌 / 歌词 MV', 540, 1230);
      c.toBlob(blob => {
        if (!blob) return toast('分享图生成失败');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = title.replace(/[\\/:*?"<>|]/g, '') + '_分享图.png'; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 8000);
        toast('分享图已下载，可直接发朋友圈 / 小红书 🖼');
      }, 'image/png');
    }
  }
  function shareCopyText() {
    const title = $('songTitle').value || state.current?.title || '未命名';
    const lines = bestLines();
    const text = [
      `刚刚用一句话写了一首歌《${title}》🎶`,
      '',
      ...lines.map(l => '「' + l + '」'),
      '',
      '不用懂乐理，输入灵感就能自动写词、出带人声的整首歌，还能做逐字点亮的歌词 MV。',
      '免费试一下：https://mc.1211.cc.cd',
      '#AI写歌 #一语成歌 #歌词MV'
    ].join('\n');
    copy(text, '发文文案已复制，可直接粘到微头条 / 小红书');
  }

  const SB_KEY = 'song_studio_storyboard';
  function loadSbCache() { try { return JSON.parse(localStorage.getItem(SB_KEY) || '{}'); } catch (e) { return {}; } }
  function saveSbCache(c) {
    try {
      const keys = Object.keys(c);
      if (keys.length > 300) keys.slice(0, keys.length - 300).forEach(k => delete c[k]);
      localStorage.setItem(SB_KEY, JSON.stringify(c));
    } catch (e) { /* 空间满则忽略 */ }
  }
  function sbKey(text, style) { return style + '|' + text; }

  async function makeStoryboard() {
    mvRefreshTimeline();
    if (!mv.lines.length) return toast('先写好歌词再来 🎬');
    const btn = $('mvStory');
    const styleName = $('mvStyle').value || '电影感写实';
    btn.disabled = true; btn.textContent = '生成中…';
    const base = localStoryboard(mv.lines, styleName);
    const cache = loadSbCache();
    const missing = mv.lines.filter(l => !cache[sbKey(l.text, styleName)]);
    let aiFailed = false;
    if (missing.length) {
      try {
        const got = await aiStoryboard(missing, styleName);
        got.forEach((g, i) => {
          if (g && g.scene && g.prompt) cache[sbKey(missing[i].text, styleName)] = { scene: g.scene, prompt: g.prompt };
        });
        saveSbCache(cache);
      } catch (e) { aiFailed = true; }
    }
    const tl = base.map((x, i) => Object.assign({}, x, cache[sbKey(mv.lines[i].text, styleName)] || {}, {
      start: mv.timeline[i]?.start ?? 0,
      end: mv.timeline[i]?.end ?? 0
    }));
    renderStoryboard(tl);
    btn.disabled = false; btn.textContent = '🎬 生成 MV 分镜脚本';
    toast(aiFailed ? '分镜先用本地模板排了一版（网络不太顺）' : '分镜已生成，可复制提示词去即梦AI');
  }

  function initMv() {
    applyMvRatio();
    mvRefreshTimeline();
    drawMv(0);
    renderTlEditor();
    const ratio = $('mvRatio');
    if (ratio) ratio.addEventListener('change', () => { applyMvRatio(); saveDraft(); });
    const theme = $('mvTheme');
    if (theme) theme.addEventListener('change', () => { mvPaintCache = null; drawMv(0); saveDraft(); });
    const a = $('mvAudio');
    a.addEventListener('play', () => { mvRefreshTimeline(); mvEnsureLoop(); });
    a.addEventListener('pause', () => { mvStopLoop(); });
    a.addEventListener('ended', () => { mvStopLoop(); });
    a.addEventListener('loadedmetadata', () => { mvRefreshTimeline(); drawMv(a.currentTime || 0); });

    $('mvUseSong').addEventListener('click', () => {
      const url = state.current && state.current.audioUrl;
      if (!url) return toast('还没有成曲音频：写好词自动出歌后这里就能用，也可以选本机音频');
      setMvCrossOrigin(a, url);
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
    $('mvRecCancel').addEventListener('click', () => {
      mv.recCancelled = true;
      if (mv._stopPlay) mv._stopPlay();
      if ($('mvAudio').paused === false) $('mvAudio').pause();
    });
    $('mvStory').addEventListener('click', makeStoryboard);
    $('mvSrt').addEventListener('click', downloadSrt);
    $('mvCopyStory').addEventListener('click', copyStory);
    $('tlApply').addEventListener('click', applyTlEditor);
    $('tlReset').addEventListener('click', resetTlEditor);
    $('tlEditor').addEventListener('click', e => {
      const btn = e.target.closest('button[data-tap]'); if (!btn) return;
      const i = Number(btn.dataset.tap);
      const cur = mv.hasAudioSrc ? a.currentTime : Math.max(0, (performance.now() - mv.simStart) / 1000);
      const st = $('tlEditor').querySelector(`input[data-tl="start"][data-i="${i}"]`);
      const en = $('tlEditor').querySelector(`input[data-tl="end"][data-i="${i}"]`);
      if (st) st.value = cur.toFixed(1);
      if (en && Number(en.value) <= cur) en.value = Math.min(mv.duration, cur + 2).toFixed(1);
      toast(`第 ${i + 1} 句起始已记为 ${cur.toFixed(1)} 秒，点「应用时间轴」生效`);
    });
    $('tlImport').addEventListener('click', () => {
      const txt = $('tlText').value;
      const parsed = parseSubtitleTimeline(txt, mv.duration);
      if (!parsed.length) return toast('没识别到时间轴：请粘贴 SRT 或 [mm:ss.xx] 开头的 LRC 歌词');
      const n = applySubtitleTimeline(parsed, mv.duration);
      toast(`已按字幕对齐 ${n} 句`);
    });
    $('storyboard').addEventListener('click', e => {
      const el = e.target.closest('[data-copy]'); if (!el) return;
      const s = mv.story[Number(el.dataset.copy)];
      if (s) copy(s.prompt, '即梦AI提示词已复制');
    });

    // 优先 WebCodecs 直出 MP4，老浏览器降级 MediaRecorder WebM
    const canCC = !!(window.CCapture && window.CCapture.FrameWrap && typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined');
    const canRec = canCC || !!(window.MediaRecorder && HTMLCanvasElement.prototype.captureStream &&
      ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].some(t => MediaRecorder.isTypeSupported(t)));
    if (canCC) $('mvRec').textContent = '⏺ 导出 MP4';
    if (!canRec) {
      $('mvRec').hidden = true;
      $('mvRecNote').hidden = false;
    }
  }

  init();
})();
