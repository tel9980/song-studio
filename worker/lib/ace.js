/**
 * 免费 ACE-Step（Hugging Face Space）引擎模块 —— 从 worker/index.js 拆出（v1.20.1，P2-9 模块化拆分）。
 * 职责：Space 池解析、参数表自适应探测、提交（含 token 配额冷却 + 匿名兜底）、SSE 轮询取音频。
 * 约束：保持与原 index.js 内联版本逐字等价的逻辑与默认值；index.js 顶部 import 回来。
 */

export const ACE_SPACE_DEFAULT = 'https://dlayy-ace-step-15-demo.hf.space,https://yfc-daniel-ace-step-1-5-demo.hf.space';
export const ACE_TOKEN_COOLDOWN_MS = 10 * 60 * 1000; // HF 账号格（GPU 配额）用尽后，这段时间内直接匿名提交
export const ACE_TIMEOUT_MS = 240000; // ACE 排队 + 生成总时限

let aceTokenCoolUntil = 0; // isolate 内记住「账号名额刚被拒」，避免每次都先撞一次 402/429

export const ACE_SPACE_PARAMS = new Map(); // space -> 参数表（每个 isolate 只问一次）

/** ACE_SPACE 支持逗号分隔的候选 Space 池，按顺序尝试；留空用默认 Space */
export function aceSpaces(env) {
  const raw = (env && env.ACE_SPACE) || ACE_SPACE_DEFAULT;
  const list = String(raw).split(/[,，\s]+/).map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
  const uniq = [...new Set(list)];
  return uniq.length ? uniq : [ACE_SPACE_DEFAULT];
}

export const ACE_SPACE = (env) => aceSpaces(env)[0];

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

export function aceBpm(mood) {
  if (mood && (mood.includes('燃') || mood.includes('史诗'))) return 118;
  if (mood && (mood.includes('松弛') || mood.includes('治愈'))) return 76;
  return 92;
}

export function aceCaption(body) {
  const styles = (Array.isArray(body.style) ? body.style : String(body.style || '').split(/[,，、]/))
    .map(s => String(s).trim()).filter(Boolean);
  const tags = styles.map(s => STYLE_EN[s] || s);
  const mood = MOOD_EN[body.mood] || body.mood || '';
  const voice = String(body.voice || '');
  const vocal = /纯音乐|无人声|instrumental/.test(voice) ? '' :
    (/对唱/.test(voice) ? 'male and female duet' : /男声/.test(voice) ? 'deep male vocal' : /童声/.test(voice) ? 'child vocal' : 'clear female vocal');
  return [tags.join(', '), mood, vocal, `${aceBpm(body.mood)} BPM`, body.title ? `song titled ${body.title}` : '', 'emotional', 'well-produced']
    .filter(Boolean).join(', ');
}

export function aceDuration(length) {
  return length === 'short' ? 60 : length === 'long' ? 210 : 150; // Space 上限 240 秒
}

export function cleanLyricsForAce(lyrics) {
  return String(lyrics || '').split('\n').map(line => {
    const s = line.trim();
    if (!s || /^[（(].*[）)]$/.test(s)) return ''; // 去掉「（前奏渐入，钢琴铺底）」这类舞台说明
    const tag = s.match(/^\[([^\]]+)\]$/);
    if (tag) return '[' + tag[1].split('·')[0].trim() + ']'; // [Intro · 曲风 / 情绪] -> [Intro]
    return s;
  }).filter(Boolean).join('\n').trim();
}

/** 这些报错说明「带账号提交」这条路暂时走不通（GPU 配额用尽 / ZeroGPU 限流），该冷却了 */
export function aceQuotaError(msg) {
  return /quota|zerogpu|gpu|rate.?limit|exceeded|429|402|配额|额度|频率/i.test(String(msg || ''));
}

/** 账号格冷却中？冷却期内直接匿名提交，省掉一次注定失败的往返 */
export async function aceTokenCooled(env) {
  if (Date.now() < aceTokenCoolUntil) return true;
  if (env && env.TASKS_KV) {
    try { if (Number(await env.TASKS_KV.get('ace:token_cool')) > Date.now()) return true; } catch { /* ignore */ }
  }
  return false;
}

export async function coolAceToken(env) {
  const until = Date.now() + ACE_TOKEN_COOLDOWN_MS;
  aceTokenCoolUntil = until;
  if (env && env.TASKS_KV) {
    try { await env.TASKS_KV.put('ace:token_cool', String(until), { expirationTtl: Math.ceil(ACE_TOKEN_COOLDOWN_MS / 1000) + 60 }); } catch { /* ignore */ }
  }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

export async function aceSubmit(env, body, opts) {
  const doFetch = (opts && opts._fetch) || fetch; // 测试可注入；生产走全局 fetch
  const tries = (opts && opts.tries) || 2;
  const instrumental = /纯音乐|无人声|instrumental/.test(String(body.voice || ''));
  const lyrics = instrumental ? '' : cleanLyricsForAce(body.lyrics);
  const lang = !lyrics ? 'unknown' : /[\u4e00-\u9fff]/.test(lyrics) ? 'zh' : 'en';
  // 不同 ACE-Step Space 的 /generate 入参顺序不一样（备用 Space 就少了 vocal_language，
  // batch_size 提前到第 5 位），按 Space 自报的参数表拼数组，对不上再退回默认 11 参顺序。
  const overrides = {
    caption: aceCaption(body), lyrics, instrumental, duration: aceDuration(body.length),
    bpm: 0, keyscale: '', timesignature: '', vocal_language: lang,
    thinking: false, inference_steps: 8, seed: -1, batch_size: 1,
  };
  const legacyData = [overrides.caption, lyrics, instrumental, overrides.duration, 0, '', '', lang, false, 8, -1];
  // 这个 Space 公开可用：带 token 时按该 HF 账号的 GPU 配额计，配额用尽会直接回 error。
  // opts.anon 走匿名提交，作为 token 配额用尽时的兜底。
  const auth = (opts && opts.anon) ? {} : { 'X-HF-Authorization': 'Bearer ' + env.HF_TOKEN };

  let lastErr = '';
  const spaces = aceSpaces(env);
  for (const space of spaces) {
    const params = await aceSpaceParams(space, doFetch);
    const data = aceBuildData(params, overrides, legacyData);
    const callBase = space + '/gradio_api/call/generate';
    for (let i = 0; i < tries; i++) {
      try {
        const r = await doFetch(callBase, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...auth },
          body: JSON.stringify({ data })
        });
        const text = await r.text().catch(() => '');
        if (!r.ok) { lastErr = `ACE 提交失败 HTTP ${r.status}: ${text.slice(0, 200)}`; if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; } break; }
        let eventId = '';
        try { eventId = JSON.parse(text).event_id || ''; } catch { /* 下面报错 */ }
        if (!eventId) { lastErr = 'ACE 未返回 event_id: ' + text.slice(0, 200); if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; } break; }
        return { eventId, space, callBase, auth, anon: !!(opts && opts.anon) };
      } catch (e) {
        lastErr = String(e && e.message || e);
        if (i < tries - 1) await sleep(1000 * (i + 1));
      }
    }
    // 这个 Space 提交不上，换下一个候选 Space
  }
  throw new Error('ACE 提交失败（已重试）：' + lastErr);
}

/** 读 Space 的 /gradio_api/info，拿 /generate 的参数名/默认值/枚举；拿不到返回 null */
export async function aceSpaceParams(space, doFetch = fetch) {
  if (ACE_SPACE_PARAMS.has(space)) return ACE_SPACE_PARAMS.get(space);
  let params = null;
  try {
    const r = await doFetch(space + '/gradio_api/info', { signal: AbortSignal.timeout(8000) });
    const j = await r.json().catch(() => null);
    const g = j && j.named_endpoints && j.named_endpoints['/generate'];
    if (g && Array.isArray(g.parameters) && g.parameters.length) {
      params = g.parameters.map(p => ({
        name: String((p && p.parameter_name) || '').toLowerCase(),
        def: p && p.parameter_default,
        enum: p && p.type && Array.isArray(p.type.enum) ? p.type.enum : null,
      }));
    }
  } catch { /* 读不到就用默认顺序 */ }
  ACE_SPACE_PARAMS.set(space, params);
  return params;
}

/** 按参数表拼 data：有值用值（枚举对不上就用它自己的默认值），没值用它声明的默认 */
export function aceBuildData(params, over, legacy) {
  if (!params || !params.length) return legacy;
  return params.map(p => {
    if (Object.prototype.hasOwnProperty.call(over, p.name)) {
      const v = over[p.name];
      if (p.enum && p.enum.length && !p.enum.includes(v)) return p.def !== undefined && p.def !== null ? p.def : p.enum[0];
      return v;
    }
    if (p.def !== undefined && p.def !== null) return p.def;
    if (p.enum && p.enum.length) return p.enum[0];
    return '';
  });
}

/** 读一次 SSE 事件流；已完成返回音频地址，仍在排队/生成返回 null（由 /api/task/:id 下次继续读） */
export async function acePoll(env, task) {
  const callBase = (task.space || ACE_SPACE(env)) + '/gradio_api/call/generate';
  const auth = task.anon ? {} : { 'X-HF-Authorization': 'Bearer ' + env.HF_TOKEN };
  let rr;
  try {
    rr = await fetch(`${callBase}/${encodeURIComponent(task.eventId)}`, {
      headers: auth,
      signal: AbortSignal.timeout(45000)
    });
  } catch (e) {
    if (e && e.name === 'TimeoutError') return null; // 排队中，继续等
    throw e;
  }
  if (!rr.ok) throw new Error(`ACE 取结果失败 HTTP ${rr.status}`);
  const reader = rr.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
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
        if (ev === 'error') throw new Error('ACE 上游报错：' + (payload ? payload.slice(0, 300) : '免费 GPU 可能被占用或配额用尽，稍后再试'));
        if (ev === 'complete' && payload) {
          let arr;
          try { arr = JSON.parse(payload); } catch { throw new Error('ACE 返回解析失败: ' + payload.slice(0, 200)); }
          const audio = (Array.isArray(arr) ? arr : []).find(x => x && (x.url || x.path));
          if (!audio || !audio.url) throw new Error('ACE 完成但未返回音频: ' + JSON.stringify(arr).slice(0, 200));
          return audio.url;
        }
      }
    }
  } finally {
    try { reader.cancel(); } catch { /* noop */ }
  }
  return null; // 流结束但还没有 complete，继续轮询
}
