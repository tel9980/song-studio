/**
 * 一语成歌 · 音频引擎 Worker
 * 协议：POST /api/generate {title,prompt,lyrics,style,mood,voice,length} -> {taskId}
 *       GET  /api/task/:id -> {status,audioUrl?,error?}
 * 支持两种后端（在 CF Worker Secrets 里配，不进源码）：
 *   - SUNO_API_KEY + SUNO_API_BASE（默认 https://api.sunoapi.org/api/v1，Suno 兼容接口）
 *   - LYRIA_API_KEY + LYRIA_API_BASE（默认 Gemini 兼容端点）
 * 未配置任何 Key 时返回 503 + 明确提示，前端仍可免费 AI 写词。
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8'
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: CORS });
const TASKS = new Map(); // 同一 isolate 内的短时任务表；正式生产应换 KV / D1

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
        note: env.SUNO_API_KEY || env.LYRIA_API_KEY ? '音频引擎已就绪' : '未配置音频密钥，前端写词仍可正常使用'
      });
    }

    if (url.pathname === '/api/generate' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return json({ error: '请求体需为 JSON' }, 400); }
      if (!body?.prompt && !body?.lyrics) return json({ error: '缺少 prompt 或 lyrics' }, 400);

      const taskId = crypto.randomUUID();
      TASKS.set(taskId, { status: 'queued', createdAt: Date.now(), title: body.title || '未命名' });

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
          TASKS.set(taskId, { status: 'running', provider: 'suno', remoteId: id, createdAt: Date.now(), title: body.title });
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
          TASKS.set(taskId, { status: 'succeeded', provider: 'lyria', audioUrl, createdAt: Date.now(), title: body.title });
          return json({ taskId, audioUrl, provider: 'lyria' });
        }
        return json({ error: '音频引擎未配置：请先在 Worker Settings → Secrets 添加 SUNO_API_KEY 或 LYRIA_API_KEY。免费 AI 写词仍可直接使用。' }, 503);
      } catch (e) {
        TASKS.set(taskId, { status: 'failed', error: String(e.message || e), createdAt: Date.now() });
        return json({ taskId, status: 'failed', error: String(e.message || e) }, 502);
      }
    }

    const m = url.pathname.match(/^\/api\/task\/([^/]+)$/);
    if (m && request.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      const t = TASKS.get(id);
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
        if (audioUrl) { t.status = 'succeeded'; t.audioUrl = audioUrl; return json(t); }
        if (d?.data?.status === 'FAILED' || d?.status === 'FAILED') { t.status = 'failed'; t.error = '上游生成失败'; }
        if (d?.data?.status === 'SUCCESS' && !audioUrl) t.status = 'failed', t.error = '上游完成但未返回音频地址';
        return json(t);
      } catch (e) {
        return json({ ...t, pollError: String(e.message || e) });
      }
    }

    return json({ error: 'Not Found' }, 404);
  }
};
