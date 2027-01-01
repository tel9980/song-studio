#!/usr/bin/env node
// 一语成歌 · 无头浏览器 UI 冒烟（不消耗 HF 出歌额度）
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
// 版本号单一来源：package.json（1.10.0 → v1.10）
const SITE_VERSION = 'v' + JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  .version.split('.').slice(0, 2).join('.');
const PW = process.env.PLAYWRIGHT_CORE || '/workspace/cf-md-notes/node_modules/playwright-core';
const { chromium } = require(PW);
const CHROME = process.env.CHROME_PATH || '/root/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell';
const SITE = process.env.SITE || 'https://mc.1211.cc.cd';
process.env.NODE_USE_ENV_PROXY = '1';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

let fail = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) fail++;
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push(String(e.message || e)));
try {
  await page.goto(SITE + '/?_ui=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1500);
  const html = await page.content();
  ok(`页面为 ${SITE_VERSION}`, html.includes(SITE_VERSION));
  const badge = await page.textContent('#modeBadge').catch(() => '');
  ok('首屏引擎徽标就绪', /免费出歌已就绪|已就绪/.test(badge || ''), badge);
  ok('分享与画幅控件存在', await page.locator('#mvRatio').count() === 1 && await page.locator('[data-go="shareCard"]').count() === 1);

  await page.fill('#idea', '凌晨的站台，风把旧信吹远');
  await page.click('#genBtn');
  await page.waitForFunction(() => (document.getElementById('lyrics')?.value || '').length > 40, null, { timeout: 30000 });
  const lyrics = await page.inputValue('#lyrics');
  ok('写词产出歌词', lyrics.length > 40, lyrics.length + ' 字');

  const rows = await page.locator('#tlEditor .tlrow').count();
  ok('时间轴编辑器已生成', rows > 0, rows + ' 行');

  await page.selectOption('#mvRatio', '9:16');
  const dims = await page.evaluate(() => { const c = document.getElementById('mvCanvas'); return [c.width, c.height]; });
  ok('9:16 竖屏切换生效', dims[0] === 720 && dims[1] === 1280, dims.join('x'));

  await page.fill('#idea', '草稿自动保存测试：雨夜的咖啡馆');
  await page.waitForTimeout(700);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  const restored = await page.inputValue('#idea');
  ok('草稿刷新后恢复', restored.includes('草稿自动保存测试'), restored);

  ok('无未捕获 JS 错误', errs.length === 0, errs.slice(0, 3).join(' | '));
} catch (e) {
  ok('UI 冒烟流程完成', false, String(e.message || e).slice(0, 200));
} finally {
  await browser.close();
}
console.log(fail ? `\n${fail} 项未通过` : '\n全部通过');
process.exit(fail ? 1 : 0);
