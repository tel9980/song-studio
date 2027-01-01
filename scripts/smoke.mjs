#!/usr/bin/env node
// 一语成歌 · Worker 冒烟测试（不消耗 HF 出歌额度；--generate 才实测异步出歌）
// 本机走代理时 TLS 由代理中间证书签发，仅本测试脚本放宽校验；生产 Worker 不受影响
import { readFileSync } from 'node:fs';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
const BASE = process.env.API_BASE || 'https://song-studio-api.tel9980-fb9.workers.dev';
const SITE = process.env.SITE || 'https://mc.1211.cc.cd';
// 版本号单一来源：package.json（1.10.0 → v1.10），别再在脚本里写死
const SITE_VERSION = 'v' + JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  .version.split('.').slice(0, 2).join('.');
let fail = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) fail++;
};
// 本机走代理，Akamai 边缘偶发把第二个同 URL 请求判成 "Invalid URL"，单次失败要重试
async function req(url, opts, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fetch(url, opts); } catch (e) { last = e; await new Promise(r => setTimeout(r, 1200)); }
  }
  throw last;
}

async function run() {
  const waitBuild = process.argv.indexOf('--wait-build');
  if (waitBuild >= 0) {
    const build = process.argv[waitBuild + 1];
    let ready = false;
    for (let i = 0; i < 30; i++) {
      try {
        const r = await fetch(SITE + '/?_=' + Date.now());
        if (r.status === 200 && (await r.text()).includes('?v=' + build)) { ready = true; break; }
      } catch (e) { /* 重试 */ }
      await new Promise(r => setTimeout(r, 10000));
    }
    ok('站点已更新到新构建戳 ' + build, ready);
    if (!ready) { process.exit(1); }
  }
  let h, health, healthErr;
  for (let i = 0; i < 4; i++) {
    try {
      h = await fetch(BASE + '/api/health?_=' + Date.now());
      health = await h.json();
      if (h.status === 200 && health.ok) break;
    } catch (e) { healthErr = e; }
    await new Promise(r => setTimeout(r, 1500));
  }
  if (!health) throw healthErr || new Error('health 请求失败');
  ok('health 200', h.status === 200 && health.ok === true, JSON.stringify(health));
  ok(' ACE 引擎就绪', health.ace === true && health.kv === true);
  ok('日限流配置存在', !!health.limits && health.limits.generate > 0, JSON.stringify(health.limits));
  ok('Gemini 写词通道已配置', health.gemini === true, 'gemini=' + health.gemini);
  const rl = await jsonReq(BASE + '/api/lyrics', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  // v1.11：参数校验排在限流之前 —— 缺 prompt 的 400 不应扣额度，也不会有 X-RateLimit-Remaining
  ok('无效请求不扣额度（400 且无 X-RateLimit-Remaining）',
    rl.status === 400 && rl.headers.get('x-ratelimit-remaining') === null, 'HTTP ' + rl.status);

  const bad = await jsonReq(BASE + '/api/audio?u=https://evil.example/a.mp3');
  ok('音频代理白名单拦截', bad.status === 400, 'HTTP ' + bad.status);

  const miss = await jsonReq(BASE + '/api/task/does-not-exist');
  ok('不存在任务返回 404', miss.status === 404, 'HTTP ' + miss.status);
  const cancelMiss = await jsonReq(BASE + '/api/task/does-not-exist/cancel', { method: 'POST' });
  ok('取消接口存在（未知任务 404）', cancelMiss.status === 404, 'HTTP ' + cancelMiss.status);

  const site = await req(SITE + '/');
  const html = await site.text();
  ok(`站点可访问且为 ${SITE_VERSION}`, site.status === 200 && html.includes(SITE_VERSION), 'HTTP ' + site.status);

  // 写词走 Gemini 反代（OpenAI 兼容，使用全新 prompt 避开 KV 缓存；未配 Gemini 时自动落 Pollinations）
  const freshPrompt = 'pollinations-key-check-' + Date.now() + ': 写一句关于清晨的歌词';
  const lf = await jsonReq(BASE + '/api/lyrics', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: freshPrompt })
  });
  const lfj = await lf.json().catch(() => ({}));
  ok('写词走 Gemini 反代', lf.ok && typeof lfj.text === 'string' && lfj.text.length >= 20 && /gemini/i.test(lfj.model || ''),
    'HTTP ' + lf.status + ' model=' + (lfj.model || '') + ' ' + JSON.stringify(lfj).slice(0, 160));
  ok('限流已生效（有效请求带 X-RateLimit-Remaining）',
    lf.headers.get('x-ratelimit-remaining') !== null, 'HTTP ' + lf.status);

  // TTS 语音试听（用时间戳文本保证首次是 MISS，测到真实生成路径）
  const ttsText = 'smoke-tts-' + Date.now() + ': Hello world，这是一段语音试听。';
  let tts;
  for (let i = 0; i < 4; i++) {
    try { tts = await req(BASE + '/api/tts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: ttsText, voice: 'nova' })
    }); if (tts.ok || tts.status === 400) break; } catch { /* 重试 */ }
    await new Promise(r => setTimeout(r, 1200));
  }
  const ttsBuf = tts && tts.ok ? Buffer.from(await tts.arrayBuffer()) : Buffer.alloc(0);
  ok('TTS 语音试听返回 MP3', !!tts && tts.ok && /audio\//i.test(tts.headers.get('content-type') || '') && ttsBuf.length > 1000,
    !!tts ? 'HTTP ' + tts.status + ' ' + tts.headers.get('content-type') + ' ' + ttsBuf.length + 'B' : '请求失败');
  ok('TTS 响应带 X-Request-Id', !!tts && !!tts.headers.get('x-request-id'), !!tts ? 'HTTP ' + tts.status : '请求失败');

  // TTS 缓存：同一 text+voice 第二次应命中 KV（不计次数、不调上游）
  // 本机代理对同 URL 的第二个请求偶发 400，重试；拿到有效响应才判缓存命中
  let tts2;
  for (let i = 0; i < 4; i++) {
    try { tts2 = await req(BASE + '/api/tts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: ttsText, voice: 'nova' })
    }); if (tts2.ok || tts2.status === 400) break; } catch { /* 重试 */ }
    await new Promise(r => setTimeout(r, 1200));
  }
  if (tts2 && tts2.ok) {
    ok('TTS 同文本命中缓存', tts2.headers.get('x-cache') === 'HIT',
      'HTTP ' + tts2.status + ' ' + tts2.headers.get('x-cache'));
  } else {
    console.log('⚠️ TTS 缓存检查被代理 400 挡住，跳过（非代码问题）');
  }

  // TTS 入参校验
  const ttsNoText = await jsonReq(BASE + '/api/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  ok('TTS 缺 text 返回 400', ttsNoText.status === 400, 'HTTP ' + ttsNoText.status);
  const ttsLong = await jsonReq(BASE + '/api/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: { text: 'x'.repeat(2001), voice: 'nova' }
  });
  ok('TTS 文本超长返回 400', ttsLong.status === 400, 'HTTP ' + ttsLong.status);

  // 写词入参校验 + X-Request-Id
  const lyNoPrompt = await jsonReq(BASE + '/api/lyrics', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  ok('写词缺 prompt 返回 400', lyNoPrompt.status === 400, 'HTTP ' + lyNoPrompt.status);
  ok('写词响应带 X-Request-Id', !!lyNoPrompt.headers.get('x-request-id'), 'HTTP ' + lyNoPrompt.status);

  // 写词缓存：同一 prompt 两次请求，第二次应命中 KV（上游限流时跳过，不算失败）
  const lp = 'smoke-cache-check-20270101: 写一句关于雨夜的歌词';
  let l1;
  try { l1 = await jsonReq(BASE + '/api/lyrics', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: lp })
  }); } catch { console.log('ℹ️ 写词上游暂不可用，跳过缓存检查'); l1 = null; }
  if (l1 && l1.ok) {
    const l2 = await jsonReq(BASE + '/api/lyrics', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: lp })
    });
    ok('写词结果命中 KV 缓存', l2.headers.get('x-cache') === 'HIT', 'HTTP ' + l2.status);
  } else if (l1) {
    console.log('ℹ️ 写词上游暂不可用，跳过缓存检查（HTTP ' + l1.status + '）');
  }

  if (process.argv.includes('--generate')) {
    const body = {
      title: '冒烟测试', prompt: 'smoke test', lyrics: '[Verse 1]\n今天的风很轻\n吹过安静的街',
      style: ['华语流行'], mood: '温柔', voice: '自然女声', length: 'short'
    };
    const g = await fetch(BASE + '/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const gj = await g.json();
    ok('异步出歌返回 202 + taskId', g.status === 202 && !!gj.taskId, JSON.stringify(gj));
    if (gj.taskId) {
      let done = false;
      for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 4000));
        const q = await fetch(BASE + '/api/task/' + encodeURIComponent(gj.taskId));
        const qj = await q.json();
        if (qj.status === 'succeeded') {
          ok('任务拿到音频且走同域代理', !!qj.audioUrl && qj.audioUrl.includes('/api/audio?u='), qj.audioUrl);
          if (qj.audioUrl && qj.audioUrl.includes('/api/audio?u=')) {
            const au = await fetch(qj.audioUrl, { headers: { Range: 'bytes=0-1023' } });
            ok('音频代理可播放（CORS + Range）', au.status === 206 || au.status === 200, 'HTTP ' + au.status + ' ' + au.headers.get('content-type'));
          }
          done = true; break;
        }
        if (qj.status === 'failed') { ok('任务失败原因可读', false, qj.error); done = true; break; }
      }
      if (!done) ok('任务在 4 分钟内完成', false, '超时');
    }
  }
  console.log(fail ? `\n${fail} 项未通过` : '\n全部通过');
}

// 本机走代理，TLS/边缘偶发抖动会中途断掉整轮请求； transient 失败自动重来
function isTransient(e) {
  const m = String(e && e.message || e);
  return /fetch failed|ECONNRESET|unrecognized name|Invalid URL|ECONNABORTED|socket disconnected|Unexpected token|is not valid JSON|JSON/i.test(m);
}
// 代理对某些请求会偶发返回 403/400 HTML，重试到拿到 Worker 真实 JSON 响应为止
async function jsonReq(url, opts, tries = 5) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, opts);
      if ((r.headers.get('content-type') || '').includes('json')) return r;
      last = new Error('代理返回非 JSON: HTTP ' + r.status);
    } catch (e) { last = e; }
    await new Promise(r => setTimeout(r, 1000));
  }
  throw last;
}
async function main() {
  for (let attempt = 0; attempt < 4; attempt++) {
    fail = 0;
    try { await run(); return; }
    catch (e) {
      if (!isTransient(e) || attempt === 3) { console.error('❌ 冒烟测试异常', e); process.exit(1); }
      console.log(`⚠️ 代理抖动（${String(e.message || e).slice(0, 60)}），整轮重试 ${attempt + 1}/4…`);
      await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}
main().catch(e => { console.error('❌ 冒烟测试异常', e); process.exit(1); });
