#!/usr/bin/env node
// 一语成歌 · mc.1211.cc.cd 解析查询/更新（自动从 DSH 变量读取 CLOUDFLARE_DNS_TOKEN）
// 用法：
//   node scripts/dns.mjs                          # 查看当前记录
//   node scripts/dns.mjs --set-target song-studio-cyn.pages.dev [--gray]  # 更新 CNAME（默认橙云）
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
process.env.NODE_USE_ENV_PROXY = '1';
// 仅当本机走 HTTP(S) 代理（代理中间证书）时放宽 TLS 校验；直连保持严格校验
if (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy) {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

const envFile = process.env.DSH_ENV_FILE || homedir() + '/.dsh/.env';
const vars = {};
for (const line of readFileSync(envFile, 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z0-9_]+)=(.*?)\s*$/);
  if (m) vars[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const TOKEN = vars.CLOUDFLARE_DNS_TOKEN;
if (!TOKEN) { console.error('缺少 CLOUDFLARE_DNS_TOKEN（DSH 变量）'); process.exit(1); }
const ZONE = '1211.cc.cd', NAME = 'mc.1211.cc.cd';
const API = 'https://api.cloudflare.com/client/v4';
async function cf(path, init = {}) {
  const r = await fetch(API + path, {
    ...init,
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', ...(init.headers || {}) }
  });
  const d = await r.json();
  if (!d.success) throw new Error(`${path}: ${JSON.stringify(d.errors)}`);
  return d.result;
}

const zones = await cf('/zones?name=' + encodeURIComponent(ZONE));
const zone = zones[0];
if (!zone) throw new Error('找不到区域 ' + ZONE);
const recs = await cf(`/zones/${zone.id}/dns_records?name=${encodeURIComponent(NAME)}`);
const args = process.argv.slice(2);
const idx = args.indexOf('--set-target');
if (idx >= 0) {
  const target = args[idx + 1];
  if (!target) throw new Error('--set-target 需要目标域名');
  const proxied = !args.includes('--gray');
  if (recs.length) {
    await cf(`/zones/${zone.id}/dns_records/${recs[0].id}`, {
      method: 'PATCH',
      body: JSON.stringify({ type: 'CNAME', name: NAME, content: target, proxied })
    });
  } else {
    await cf(`/zones/${zone.id}/dns_records`, {
      method: 'POST',
      body: JSON.stringify({ type: 'CNAME', name: NAME, content: target, proxied })
    });
  }
  console.log(`✅ 已更新 ${NAME} → ${target}（${proxied ? '橙云' : '灰云'}）`);
} else {
  console.log(recs.length ? recs.map(r => `${r.type} ${r.name} → ${r.content}（${r.proxied ? '橙云' : '灰云'}）`).join('\n') : `${NAME} 暂无解析记录`);
}
