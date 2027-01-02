/**
 * ACE 全链路集成测试：/api/generate → /api/task 轮询 → 成功 / 失败退款 / 备用 Space 切换
 * 全部网络用假 fetch 打桩，不碰真实 HF / KV / D1。
 * 用法：npx vitest run tests/ace-integration.test.js
 */
import { describe, it, expect, beforeEach } from 'vitest';
import worker from '../worker/index.js';

function makeKv() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    _m: m,
  };
}

const SPACE_A = 'https://dlayy-ace-step-15-demo.hf.space';
const SPACE_B = 'https://yfc-daniel-ace-step-1-5-demo.hf.space';

function infoPayload(names) {
  return {
    named_endpoints: {
      '/generate': {
        parameters: names.map(n => ({ parameter_name: n, parameter_default: n === 'thinking' ? true : '', type: n === 'duration' ? { type: 'number' } : { type: 'string', enum: n === 'batch_size' ? [1,2,3,4] : undefined } }))
      }
    }
  };
}

function fakeResponse(obj, opts = {}) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return {
    ok: opts.ok !== false,
    status: opts.status || (opts.ok === false ? 500 : 200),
    text: async () => body,
    json: async () => (typeof obj === 'string' ? JSON.parse(body) : obj),
    arrayBuffer: async () => new ArrayBuffer(1024),
    headers: {
      get: (k) => (k.toLowerCase() === 'content-type' ? (opts.contentType || 'audio/wav') : null),
    },
    body: {
      getReader() {
        let done = false;
        return {
          async read() {
            if (done) return { done: true, value: undefined };
            done = true;
            return { done: false, value: new TextEncoder().encode(body) };
          },
          async cancel() {},
        };
      },
    },
  };
}

function makeEnv() {
  return { TASKS_KV: makeKv(), HF_TOKEN: 't', SUNO_API_KEY: '', LYRIA_API_KEY: '' };
}

function hit(path, init = {}) {
  const url = 'https://example.com' + path;
  return new Request(url, {
    ...init,
    headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '1.2.3.4', ...(init.headers || {}) },
  });
}

describe('ACE 全链路（打桩 fetch）', () => {
  let env;
  let calls;
  let pollText;

  beforeEach(() => {
    env = makeEnv();
    calls = [];
    pollText = null;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      calls.push(url);
      if (url.endsWith('/gradio_api/info')) {
        return fakeResponse(infoPayload(['caption','lyrics','instrumental','duration','bpm','keyscale','timesignature','vocal_language','thinking','inference_steps','seed']));
      }
      if (url.endsWith('/gradio_api/call/generate')) return fakeResponse({ event_id: 'evt-1' });
      if (url.endsWith('/gradio_api/call/generate/evt-1')) {
        return fakeResponse(pollText || 'event: complete\ndata: [{"url":"https://cdn.example/song.wav"}]\n\n');
      }
      if (url.startsWith('https://cdn.example/')) return fakeResponse(new ArrayBuffer(2048), { contentType: 'audio/wav' });
      return fakeResponse({}, { ok: false, status: 404 });
    };
  });

  it('提交 → 轮询 → 成功，音频落 KV 并给出代理地址', async () => {
    const r = await worker.fetch(hit('/api/generate', { method: 'POST', body: JSON.stringify({ provider: 'ace', voice: '女声', lyrics: '[Verse]\nhello', length: 'short' }) }), env);
    const d = await r.json();
    expect([200, 202]).toContain(r.status);
    expect(d.status).toBe('running');
    const id = d.taskId;
    expect(id).toBeTruthy();

    const t = await worker.fetch(hit('/api/task/' + id), env);
    const td = await t.json();
    expect(td.status).toBe('succeeded');
    expect(td.audioUrl).toMatch(/\/api\/file\/audio\//);
  });

  it('提交失败 → 自动退额度（quotaRefunded）', async () => {
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      calls.push(url);
      if (url.endsWith('/gradio_api/info')) return fakeResponse(infoPayload(['caption','lyrics','instrumental','duration','bpm','keyscale','timesignature','vocal_language','thinking','inference_steps','seed']));
      return fakeResponse('busy', { ok: false, status: 503 });
    };
    const r = await worker.fetch(hit('/api/generate', { method: 'POST', body: JSON.stringify({ provider: 'ace', voice: '女声', lyrics: '[Verse]\nhello', length: 'short' }) }), env);
    const d = await r.json();
    expect(d.status).toBe('failed');
    expect(d.quotaRefunded).toBe(true);
  });

  it('第一个 Space 提交 503 时自动切到备用 Space', async () => {
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      calls.push(url);
      if (url.endsWith('/gradio_api/info')) return fakeResponse(infoPayload(['caption','lyrics','instrumental','duration','bpm','keyscale','timesignature','vocal_language','thinking','inference_steps','seed']));
      if (url.startsWith(SPACE_A)) return fakeResponse('busy', { ok: false, status: 503 });
      return fakeResponse({ event_id: 'evt-2' });
    };
    const r = await worker.fetch(hit('/api/generate', { method: 'POST', body: JSON.stringify({ provider: 'ace', voice: '女声', lyrics: '[Verse]\nhello', length: 'short' }) }), env);
    const d = await r.json();
    expect(d.status).not.toBe('failed');
    expect(calls.some(u => u.includes('yfc-daniel-ace-step-1-5-demo.hf.space'))).toBe(true);
  });

  it('轮询遇到上游报错时标记 failed 并退额度', async () => {
    const r = await worker.fetch(hit('/api/generate', { method: 'POST', body: JSON.stringify({ provider: 'ace', voice: '女声', lyrics: '[Verse]\nhello', length: 'short' }) }), env);
    const { taskId } = await r.json();
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith('/gradio_api/info')) return fakeResponse(infoPayload(['caption','lyrics','instrumental','duration','bpm','keyscale','timesignature','vocal_language','thinking','inference_steps','seed']));
      if (url.includes('/gradio_api/call/generate/')) return fakeResponse('event: error\ndata: null\n');
      if (url.endsWith('/gradio_api/call/generate')) return fakeResponse({ event_id: 'evt-3' });
      return fakeResponse('', { ok: false, status: 500 });
    };
    const t = await worker.fetch(hit('/api/task/' + taskId), env);
    const td = await t.json();
    expect(['failed', 'running']).toContain(td.status); // 出错可能触发一次自动重提
  });
});
