/**
 * 页面接线检查 —— 防止改了 id 却忘了改脚本（纯文本断言，不需要浏览器）
 * 用法：npx vitest run tests/wiring.test.js
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');

describe('index.html 与 app.js 的 id 接线', () => {
  it("app.js 里用 $('id') 取的元素，index.html 里都存在", () => {
    const ids = new Set([...app.matchAll(/\$\('([A-Za-z0-9_-]+)'\)/g)].map(m => m[1]));
    // toastAct 是 toast 里临时建出来的按钮，不在 index.html 里
    const dynamic = new Set(['toastAct']);
    const missing = [...ids].filter(id => !dynamic.has(id) && !html.includes(`id="${id}"`));
    expect(missing).toEqual([]);
  });
});

describe('v1.17 新功能接线', () => {
  it('分享入口：按钮、横幅、只读加载函数', () => {
    expect(html).toContain('id="shareBtn"');
    expect(html).toContain('id="shareBanner"');
    expect(app).toContain('maybeOpenSharedSong');
    expect(app).toContain('/api/share');
  });

  it('作品本淘汰提示：有提示位并且保存时会写', () => {
    expect(html).toContain('id="songsHint"');
    expect(app).toContain('showSongsHint');
  });

  it('额度显示：页面打开就查 /api/quota', () => {
    expect(app).toContain('/api/quota');
    expect(app).toContain('loadQuota');
  });

  it('出歌失败自动重试一次', () => {
    expect(app).toContain('runEngine');
    expect(app).toContain('30 秒后自动重试一次');
  });

  it('Worker 侧有 quota / stats / share 路由', () => {
    expect(worker).toContain("'/api/quota'");
    expect(worker).toContain("'/api/stats'");
    expect(worker).toContain("'/api/share'");
    expect(worker).toContain('sharePayload');
    expect(worker).toContain("checkLimit(env, 'share'");
  });

  it('MV 音轨：本地缓存也能解出音频，且没音频时先提醒', () => {
    // 之前拿 a.crossOrigin 当开关，blob: 音频一律解不出音轨 → 导出无声 MV
    expect(app).toContain('不能拿 a.crossOrigin 当开关');
    expect(app).toContain("blob:|data:");
    expect(app).toContain("确定无声导出请再点一次");
    expect(app).toContain("/api/audio?u=");
    // 出歌/载入作品时 MV 自动跟着当前歌曲，不再依赖手动点「用成曲音频」
    expect(app).toContain('syncMvAudio');
  });

  it('音频代理不再要求 R2 绑定（KV 也能读）', () => {
    expect(worker).toContain('AUDIO_KV_TTL');
    expect(worker).toContain('base64ToArray');
  });

  it('无障碍：输入控件都有 aria-label', () => {
    for (const id of ['idea', 'title', 'lyrics', 'prompt', 'songTitle', 'mood', 'voice', 'length', 'lyricMode', 'ttsVoice']) {
      const m = html.match(new RegExp(`<(?:input|textarea|select)[^>]*id="${id}"[^>]*>`));
      expect(m, id).toBeTruthy();
      expect(m[0], id).toContain('aria-label');
    }
  });
});

describe('v1.19 出歌入口', () => {
  it('结果区常驻出歌按钮，且脚本里有接线', () => {
    expect(html).toContain('id="audioBtn"');
    expect(html).toContain('id="audioRow"');
    expect(app).toContain("$('audioBtn').addEventListener");
    expect(app).toContain('ensureCurrentSong');
    expect(html).toContain('出这首歌（约 10–40 秒）');
  });

  it('没音频点「用成曲音频」时，提示里直接给「现在就出歌」动作', () => {
    expect(app).toContain('这首歌还没有成曲音频');
    expect(app).toContain('现在就出歌');
  });
});
