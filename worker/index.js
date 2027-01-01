/**
 * 一语成歌 · 音频引擎 Worker（v1.4）
 * 协议：
 *   GET  /api/health                  -> {ok, service, suno, lyria, kv}
 *   POST /api/generate {title,prompt,lyrics,style,mood,voice,length} -> {taskId} / {audioUrl}
 *   GET  /api/task/:id                -> {status, audioUrl?, error?}
 *   POST /api/lyrics {prompt}         -> {text, model}   （AI 写词的同域代理）
 * 音频后端（在 CF Worker Secrets 里配，不进源码）：
 *   - SUNO_API_KEY + SUNO_API_BASE（默认 https://api.sunoapi.org/api/v1）
 *   - LYRIA_API_KEY + LYRIA_API_BASE（Gemini 兼容端点）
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
        kv: !!(env.TASKS_KV),
        note: env.SUNO_API_KEY || env.LYRIA_API_KEY ? '音频引擎已就绪' : '未配置音频密钥，前端写词仍可正常使用'
      });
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
        return json({ error: '音频引擎未配置：请先在 Worker Settings → Secrets 添加 SUNO_API_KEY 或 LYRIA_API_KEY。免费 AI 写词仍可直接使用。' }, 503);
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
