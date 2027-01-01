/**
 * 一语成歌 · 音频引擎 Worker（v1.5）
 * 协议：
 *   GET  /api/health                  -> {ok, service, suno, lyria, ace, kv}
 *   POST /api/generate {title,prompt,lyrics,style,mood,voice,length} -> {taskId} / {audioUrl}
 *   GET  /api/task/:id                -> {status, audioUrl?, error?}
 *   POST /api/lyrics {prompt}         -> {text, model}   （AI 写词的同域代理）
 *   GET  /api/audio?u=<url>           -> 音频代理（hf.space → 本站，带 CORS + Range）
 * 音频后端（在 CF Worker Secrets 里配，不进源码）：
 *   - SUNO_API_KEY + SUNO_API_BASE（默认 https://api.sunoapi.org/api/v1）
 *   - LYRIA_API_KEY + LYRIA_API_BASE（Gemini 兼容端点）
 *   - HF_TOKEN：免费 Hugging Face 账号 token，走公共 ACE-Step Space 出带人声的整首歌（零费用）
 * 任务表优先存 KV（binding TASKS_KV），没配 KV 时退回 isolate 内存 Map。
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: CORS });
const MEM = new Map(); // 没配 KV 时的兜底任务表

/* ---------- 免费 ACE-Step（Hugging Face Space）---------- */
const ACE_SPACE = (env) => (env.ACE_SPACE || 'https://dlayy-ace-step-15-demo.hf.space').replace(/\/+$/, '');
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
function aceCaption(body) {
  const styles = (Array.isArray(body.style) ? body.style : String(body.style || '').split(/[,，、]/))
    .map(s => String(s).trim()).filter(Boolean);
  const tags = styles.map(s => STYLE_EN[s] || s);
  const mood = MOOD_EN[body.mood] || body.mood || '';
  const voice = String(body.voice || '');
  const vocal = /纯音乐|无人声|instrumental/.test(voice) ? '' :
    (/对唱/.test(voice) ? 'male and female duet' : /男声/.test(voice) ? 'deep male vocal' : /童声/.test(voice) ? 'child vocal' : 'clear female vocal');
  return [tags.join(', '), mood, vocal, 'emotional', 'well-produced'].filter(Boolean).join(', ');
}
function aceDuration(length) {
  return length === 'short' ? 60 : length === 'long' ? 210 : 150; // Space 上限 240 秒
}
async function aceGenerate(env, body) {
  const space = ACE_SPACE(env);
  const instrumental = /纯音乐|无人声|instrumental/.test(String(body.voice || ''));
  const lyrics = instrumental ? '' : String(body.lyrics || '');
  const lang = !lyrics ? 'unknown' : /[\u4e00-\u9fff]/.test(lyrics) ? 'zh' : 'en';
  const data = [aceCaption(body), lyrics, instrumental, aceDuration(body.length), 0, '', '', lang, false, 8, -1];
  const auth = { 'X-HF-Authorization': 'Bearer ' + env.HF_TOKEN };
  const callBase = space + '/gradio_api/call/generate';

  const r = await fetch(callBase, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth },
    body: JSON.stringify({ data })
  });
  const enqueueText = await r.text().catch(() => '');
  if (!r.ok) throw new Error(`ACE 提交失败 HTTP ${r.status}: ${enqueueText.slice(0, 200)}`);
  let eventId = '';
  try { eventId = JSON.parse(enqueueText).event_id || ''; } catch { /* 下面报错 */ }
  if (!eventId) throw new Error('ACE 未返回 event_id: ' + enqueueText.slice(0, 200));

  // 读 SSE 直到 event: complete
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 110000);
  try {
    const rr = await fetch(`${callBase}/${eventId}`, { headers: auth, signal: ctrl.signal });
    if (!rr.ok) throw new Error(`ACE 取结果失败 HTTP ${rr.status}`);
    const reader = rr.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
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
        if (ev === 'error') throw new Error('ACE 上游报错（免费 GPU 可能被占用或配额用尽），稍后再试');
        if (ev === 'complete' && payload) {
          let arr; try { arr = JSON.parse(payload); } catch { throw new Error('ACE 返回解析失败: ' + payload.slice(0, 200)); }
          const audio = (Array.isArray(arr) ? arr : []).find(x => x && (x.url || x.path));
          if (!audio || !audio.url) throw new Error('ACE 完成但未返回音频: ' + JSON.stringify(arr).slice(0, 200));
          return audio.url;
        }
      }
    }
    throw new Error('ACE 生成超时（免费 GPU 排队），稍后再试');
  } finally {
    clearTimeout(timer);
    try { ctrl.abort(); } catch { /* noop */ }
  }
}

async function taskSet(env, id, data) {
  if (env && env.TASKS_KV) {
    try { await env.TASKS_KV.put('task:' + id, JSON.stringify(data), { expirationTtl: 3600 }); return; } catch (e) { /* 落到内存 */ }
  }
  MEM.set(id, data);
}
async function taskGet(env, id) {
  if (env && env.TASKS_KV) {
    try {
      const s = await env.TASKS_KV.get('task:' + id);
      if (s) return JSON.parse(s);
    } catch (e) { /* 落到内存 */ }
  }
  return MEM.get(id) || null;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/api/health') {
      return json({
        ok: true,
        service: 'song-studio-api',
        suno: !!env.SUNO_API_KEY,
        lyria: !!env.LYRIA_API_KEY,
        ace: !!env.HF_TOKEN,
        kv: !!(env.TASKS_KV),
        note: env.SUNO_API_KEY || env.LYRIA_API_KEY || env.HF_TOKEN ? '音频引擎已就绪' : '未配置音频密钥，前端写词仍可正常使用'
      });
    }

    /* ---- 音频代理：跨域 + Range，让浏览器能播放、能录 MV 音轨 ---- */
    if (url.pathname === '/api/audio' && request.method === 'GET') {
      let target;
      try { target = new URL(url.searchParams.get('u') || ''); } catch { return json({ error: '不支持的音频地址' }, 400); }
      if (target.protocol !== 'https:' || !/\.hf\.space$/i.test(target.hostname)) return json({ error: '不支持的音频地址' }, 400);
      const range = request.headers.get('Range');
      let up;
      try {
        up = await fetch(target.toString(), { headers: range ? { Range: range } : {} });
      } catch (e) {
        return json({ error: '音频获取失败：' + String(e.message || e) }, 502);
      }
      if (!up.ok && up.status !== 206) return json({ error: '音频获取失败 HTTP ' + up.status }, 502);
      const h = new Headers();
      h.set('Content-Type', up.headers.get('Content-Type') || 'audio/wav');
      h.set('Accept-Ranges', 'bytes');
      h.set('Cache-Control', 'public, max-age=3600');
      h.set('Access-Control-Allow-Origin', '*');
      h.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      const cl = up.headers.get('Content-Length'); if (cl) h.set('Content-Length', cl);
      const cr = up.headers.get('Content-Range'); if (cr) h.set('Content-Range', cr);
      return new Response(up.body, { status: up.status, headers: h });
    }

    /* ---- AI 写词的代理：让浏览器不必直连第三方 ---- */
    if (url.pathname === '/api/lyrics' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return json({ error: '请求体需为 JSON' }, 400); }
      const prompt = body && body.prompt;
      if (!prompt || typeof prompt !== 'string') return json({ error: '缺少 prompt' }, 400);
      const models = ['openai', 'openai-fast'];
      let lastErr = '';
      for (const model of models) {
        try {
          const r = await fetch('https://text.pollinations.ai/openai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] })
          });
          if (!r.ok) {
            const detail = (await r.text().catch(() => '')).slice(0, 200);
            lastErr = 'HTTP ' + r.status + ' ' + detail;
            if (r.status === 402 || r.status === 429) break; // 同一出口被限流，换模型也没用，快速返回
            continue;
          }
          const d = await r.json().catch(() => null);
          const text = d?.choices?.[0]?.message?.content?.trim();
          if (text && text.length >= 20) {
            return json({ text: text.replace(/^\u0060\u0060\u0060[\w]*\s*/m, '').replace(/\s*\u0060\u0060\u0060$/m, '').trim(), model });
          }
          lastErr = '返回内容过短';
        } catch (e) { lastErr = String(e && e.message || e); }
      }
      return json({ error: 'AI 写词暂时不可用：' + lastErr }, 502);
    }

    if (url.pathname === '/api/generate' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return json({ error: '请求体需为 JSON' }, 400); }
      if (!body?.prompt && !body?.lyrics) return json({ error: '缺少 prompt 或 lyrics' }, 400);

      const taskId = crypto.randomUUID();
      await taskSet(env, taskId, { status: 'queued', createdAt: Date.now(), title: body.title || '未命名' });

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
          await taskSet(env, taskId, { status: 'running', provider: 'suno', remoteId: id, createdAt: Date.now(), title: body.title });
          return json({ taskId, provider: 'suno' }, 202);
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
          await taskSet(env, taskId, { status: 'succeeded', provider: 'lyria', audioUrl, createdAt: Date.now(), title: body.title });
          return json({ taskId, audioUrl, provider: 'lyria' });
        }
        if (env.HF_TOKEN) {
          const remoteUrl = await aceGenerate(env, body);
          const audioUrl = `${url.origin}/api/audio?u=${encodeURIComponent(remoteUrl)}`;
          await taskSet(env, taskId, { status: 'succeeded', provider: 'ace', audioUrl, createdAt: Date.now(), title: body.title });
          return json({ taskId, audioUrl, provider: 'ace', title: body.title });
        }
        return json({ error: '音频引擎未配置：请先在 Worker Settings → Secrets 添加 SUNO_API_KEY / LYRIA_API_KEY / HF_TOKEN。免费 AI 写词仍可直接使用。' }, 503);
      } catch (e) {
        await taskSet(env, taskId, { status: 'failed', error: String(e.message || e), createdAt: Date.now() });
        return json({ taskId, status: 'failed', error: String(e.message || e) }, 502);
      }
    }

    const m = url.pathname.match(/^\/api\/task\/([^/]+)$/);
    if (m && request.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      const t = await taskGet(env, id);
      if (!t) return json({ status: 'failed', error: '任务不存在或已过期' }, 404);
      if (t.status !== 'running' || t.provider !== 'suno') return json(t);
      // 轮询上游 Suno 兼容任务状态
      try {
        const base = (env.SUNO_API_BASE || 'https://api.sunoapi.org/api/v1').replace(/\/$/, '');
        const r = await fetch(`${base}/generate/record-info?taskId=${encodeURIComponent(t.remoteId)}`, {
          headers: { 'Authorization': 'Bearer ' + env.SUNO_API_KEY }
        });
        const d = await r.json().catch(() => ({}));
        const item = d?.data?.response?.sunoData?.[0] || d?.data?.[0];
        const audioUrl = item?.audio_url || item?.audioUrl || item?.stream_url || d?.audioUrl;
        if (audioUrl) { t.status = 'succeeded'; t.audioUrl = audioUrl; await taskSet(env, id, t); return json(t); }
        if (d?.data?.status === 'FAILED' || d?.status === 'FAILED') { t.status = 'failed'; t.error = '上游生成失败'; await taskSet(env, id, t); }
        if (d?.data?.status === 'SUCCESS' && !audioUrl) { t.status = 'failed'; t.error = '上游完成但未返回音频地址'; await taskSet(env, id, t); }
        return json(t);
      } catch (e) {
        return json({ ...t, pollError: String(e.message || e) });
      }
    }

    return json({ error: 'Not Found' }, 404);
  }
};
