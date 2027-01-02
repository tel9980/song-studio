# 一语成歌 · 小白 AI 写歌工作台

一句话生成整首歌：无需乐理、无需装软件，输入灵感即可自动完成歌名、曲风提示词、主歌/副歌/桥段结构与完整歌词；接入生成引擎后，同一按钮直接出带人声的整首音频。

**v1.5（免费出歌版）**：Worker 新增免费引擎 ACE-Step（Hugging Face 公共 Space）——只要在 Worker Secrets 加一个 `HF_TOKEN`（fine-grained，仅勾 Inference），写好词就直接出带人声的整首歌，约 10–40 秒，零费用；首屏徽标显示「免费出歌已就绪」；新增 `GET /api/audio?u=...` 音频代理（带 CORS 与 Range），跨域音频也能被 MV 录制捕获，录出来带上音轨（不再是无声）；出歌错误会透出 Worker 的真实原因。

**v1.4（小白友好版）**：首屏状态按引擎真实情况显示（`GET /api/health` 返回 `suno`/`lyria` 才提示「出歌已就绪」，否则老实写「出歌待配 Key」）；把 Pollinations / Worker / WebM / SRT 这类术语收进「进阶」折叠区；歌词改成可直接编辑的输入框，改完 MV 时间轴自动跟着变；AI 写词失败时打上「本地模板」徽标，并给「↻ 用 AI 重写」的重试入口；生成后给出「试听 / 做 MV / 下载字幕」下一步按钮；出歌过程显示已等秒数并支持取消；作品删除可撤销、支持 JSON 导出/导入、刷新自动载入最近一首；手机不支持录制时隐藏录制按钮、直接引导「下载字幕 + 剪映」；新增同域 `POST /api/lyrics` 写词代理、KV 任务表、og:image 分享封面与 Service Worker 离线缓存。

**v1.3**：内置免费 AI 写词 + 音频 Worker + 歌词 MV 工坊。写词浏览器直连 `https://text.pollinations.ai/openai`（免 Key，失败自动回退本地模板，注意匿名免费档有「每网络每 45 秒 1 次」的限流）。音频 Worker 已部署，填入密钥即可一键出歌。歌词 MV 工坊把歌词做成一页「逐字点亮」预览，并能导出 SRT 字幕、WebM 视频与分镜脚本（含即梦AI 提示词）。

**v1.6（稳定 / 安全版）**：免费 ACE 出歌改为异步 202 + `/api/task/:id` 轮询，不再扛 110 秒同步长请求；新增按 IP 的日次数上限（出歌 12 次/天、写词 40 次/天）与可选 `ACCESS_TOKEN`；`/api/audio` 白名单扩展到 Suno/Lyria 并校验音频类型；出歌失败在页面透出真实原因并给「重试出歌」；短歌按 1 分钟结构写词并清理舞台说明、把歌名/BPM 传进引擎；载入旧作品回填曲风/情绪/演唱/篇幅；新增「下载音频到本机」；MV 支持逐句手动微调字幕起止秒数、录制进度条与随时停止、分镜按歌词缓存；前端构建戳自动注入 `index.html` / `sw.js`，附 `deploy.sh` 一键发布与 `scripts/smoke.mjs` 冒烟测试。

**v1.7（体验与运维版）**：草稿自动保存（刷新不丢灵感/歌词）、取消出歌同步写 `POST /api/task/:id/cancel` 停止轮询并说明远端任务边界、`/api/lyrics` 按 prompt hash 缓存 24h 减少 429、MV 支持 16:9 / 9:16 竖屏切换与自动折行、Canvas 背景/字宽缓存降低录制掉帧、歌词金句分享图与一键复制社媒文案、可选 R2 成曲永久归档、发布回滚脚本 `scripts/rollback.sh` 与无头浏览器 UI 冒烟测试。

**v1.8（Pollinations 密钥版）**：Worker Secret 新增 `POLLINATIONS_KEY`（`sk_` 服务端密钥，仅存 Worker），`/api/lyrics` 改走 `https://gen.pollinations.ai/v1/chat/completions` 带密钥调用，绕开匿名档「每网络每天 30 次」的 402 限额（未配密钥时自动回退旧免费端点与本地模板）；新增 `POST /api/tts` + 页面「🗣 语音试听」，用 `openai/tts-1` 朗读歌词（6 种音色，朗读而非演唱），key 不进前端。

**v1.9（限流/重试/缓存修复版）**：修掉限流计数器 KV TTL（原 90 秒，导致「每日限额」实际每 90 秒重置），改为覆盖整个自然天；TTS 拆出独立日限额（20 次/天，不再与写词抢额度）并按 text+voice+model 缓存到 KV（同文本 24 小时内不再计费、不再调上游）；任务记录 TTL 从 1 小时提到 2 小时（长任务不再 404）；写词/TTS 对 5xx 与网络抖动加 1 次退避重试（402/429 仍快速失败）；所有 JSON 响应带 `X-Request-Id`，前端 TTS 报错时会附上请求号，方便对 Cloudflare 日志。

**v1.10（MP4 导出 / 动效模板 / 限流加固 / 时间轴对齐）**：歌词 MV 改用 [CCapture.js](https://github.com/spite/ccapture.js) 虚拟时钟 + WebCodecs 固定帧率导出 **MP4**（支持把成曲解码为 AudioBuffer 混入音轨；不支持 WebCodecs 的浏览器自动回退 WebM）；音频地址统一按同源或 Worker `/api/audio`、`/api/file/audio/` 判定加 `crossOrigin="anonymous"`，R2 归档也返回 `Access-Control-Expose-Headers`，解决跨域音频污染画布导致「录出来无声」；MV 新增 5 套动效主题（星夜霓虹 / 暖阳胶片 / 深海静谧 / 国风墨韵 / 极简黑白），样式与 Canvas 绘制解耦；时间轴加入句间呼吸间隙与标点停顿，支持边播「打点」及粘贴 SRT / LRC 一键对齐；可选配 `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` 启用跨 isolate 原子限流（未配则沿用内存 + KV，失败自动降级）。

**v1.11（门禁 / 移动端 / 安全头版）**：发布链路补上门禁（`.github/workflows/ci.yml` 在每次 push / PR 上跑 `npm ci && npm test` + 语法检查，57 个单测，红了就别发布）；`deploy.sh` 不再写死 wrangler 路径（`$WRANGLER` → PATH → 本项目 `node_modules` → `npx --yes wrangler`），`git add -A .` 不再漏新文件；构建戳统一走 `scripts/build.sh` 且幂等，版本号只在 `package.json` 一处；Worker：`/api/metrics` 事件名白名单 + 不再 KV 读改写丢计数、限流改在参数校验之后扣、R2 `GET /api/file` 支持 `Range` 分段（iOS Safari 可拖进度条）、`/api/lyrics` 支持 SSE 流式输出（首字 1–2 秒）、音频代理白名单收紧到具体 Space 子域；前端：写词边生成边填框、出歌 taskId 落 localStorage（刷新后续跑，不白耗额度）、CCapture 改到点「导出 MP4」时才按需加载（首屏少 114KB，SW 不再预缓存）、MV 录制结束立即释放整首 PCM、`lib/song-utils.js` 拆出纯函数并让测试直接测真实实现、补 `manifest.json` + PWA 图标（可「添加到主屏幕」）、`_headers` 加 CSP / nosniff / Referrer-Policy 与静态资源缓存策略、MV 画布与控件补 `aria-label` 与 `aria-live` 状态播报。

**v1.12（Gemini 写词通道）**：Worker Secret 新增 `GEMINI_API_KEY`（可配 `GEMINI_BASE` / `GEMINI_MODEL` 覆盖地址与模型），`/api/lyrics` 改为按顺序试通道：**Gemini 反代（OpenAI 兼容 `/chat/completions`，默认 `https://ge.1211.cc.cd/v1` + `models/gemini-3.5-flash-lite`）→ Pollinations**，前一个 401/402/429 或返回失败自动落到下一个；Gemini 通道带 `max_tokens: 1500` 防跑飞，流式 SSE 协议不变（前端无感），`GET /api/health` 新增 `gemini` 字段。密钥只放 Worker Secret，不进前端、不进仓库。

**v1.13（配额兜底 / 强一致限流版）**：日次数统计改走 Cloudflare **D1**（`[[d1_databases]]` binding `RATE_DB`，建表脚本 `worker/migrations/0001_rate_limits.sql`）——`INSERT … ON CONFLICT DO UPDATE SET n = n + 1 RETURNING n` 单条原子计数，多 isolate 同时打进来不再少计；`GET /api/health.rateLimitBackend` 会显示 `d1`，D1 没配或报错时自动退回 Upstash Redis → 内存 + KV。**失败退次数**：出歌失败/超时/用户取消、写词 502、语音试听 502 都把当天这次额度减 1（`refundTask` / `refundLimit`，只退一次），「12 次/天」不会再被瞬时故障吃掉；**ACE 瞬时故障自动重试一次**（免费 GPU 被占用/5xx，用任务里保存的原始请求重新排队，用户不用重新点）；任务接口返回统一过 `taskOut()`，不再把内部字段（IP、原始请求、日键）发给前端；前端补 `/api/metrics` 埋点（写词/出歌/语音/播放/下载/分享的成功与耗时，失败静默）；新增 MIT `LICENSE`，单测 68 个。

**v1.14（小白体验版）**：**本机音频缓存**——出歌成功后把音频在浏览器 IndexedDB 留一份（最多 6 首，单首 >80MB 不存），作品本「试听」、载入作品、MV 取音频都优先用本地那份，免费版没开 R2 时上游临时链接过期也能播；**ACE 备用 Space 池**——`ACE_SPACE` 支持逗号分隔多个候选 Space（`aceSpaces()`），前一个提交不上自动换下一个，音频代理白名单同步放行池内主机；**剩余次数可见**——`/api/health.limits` 与响应头 `X-RateLimit-Remaining`（CORS 已暴露）驱动页面「今日免费额度」一行，出歌/写词/语音各显示 已用剩/上限；出歌报错统一翻成人话（公共 GPU 正忙 / 次数用完 / 网络不稳），仍保留「重试出歌」。单测 77 个。

**v1.15（更省心版）**：**一键看示例**——首页新增按钮，点一下用本地模板秒出一首完整歌（不耗 AI 写词 / 出歌额度），想试 AI 写词再点「↻ 用 AI 重写」；**手机端提示**——小屏 / 触屏设备在 MV 区提示「先下载字幕 → 剪映配画面，成片用电脑录」；**写词降级更干脆**——AI 写词超时从 45s / 25s 收到 25s / 12s，被限流后自动切回本地模板并说明原因，不再让人反复撞 429；**全站每日总上限**——所有 IP 共用一份出歌计数（默认 200/天，`GLOBAL_DAILY_LIMIT` 可调），D1 原子计数、超限不重复累加、任务失败自动退回，保护免费 GPU 额度。单测 81 个。

**v1.16（说清边界版）**：首页新增「免费边界」说明卡（哪些免费 / 有次数 / 不保证 / 存哪 / 画面谁出），写词、出歌、音频、作品四类边界一次讲清；作品本新增备份提醒——作品攒到 3 首且 30 天没导出时提示「只存在这台设备，清缓存会丢」；新增断网 / 联网事件提示，离线时明确告知「写词走本地模板，MV 和字幕照常，出歌要等联网」。单测 81 个。

**v1.17（留存 / 分享 / 可观测版）**：**成曲音频服务器留存 30 天**——没绑 R2 也能用：`archiveAudio` 在没有 `AUDIO_BUCKET` 时把音频写进 KV（`audio/<id>.<ext>`，TTL 30 天，单首上限 8MB），`/api/file` 音频代理改成 R2 / KV 双后端并继续支持 Range，手机和第二天再打开也能播；**作品分享链接**——作品本播放区新增「🔗 分享这首歌」，服务端存一份只读快照（`POST /api/share` → `/?song=<id>`，30 天过期），朋友打开就能听、看歌词，页面顶部有「我也写一首」；**剩余次数一次查准**——新增 `GET /api/quota`（只读不扣次数），页面一打开就显示今天还剩多少次；**出歌失败自动重试一次**——公共 GPU 抽风时静默等 30 秒自动重来，不耗次数、不用用户再点；**作品本淘汰有提示**——超出 30 首自动淘汰最早的时明确告知并提示导出备份；**手机也能录 MP4**——MediaRecorder 兜底顺序补上 `video/mp4`，Safari / 微信内置浏览器可直出 MP4；**埋点可读了**——新增 `GET /api/stats`（需 `ACCESS_TOKEN`，按天汇总各事件成功/失败、平均耗时、Top 错误），前端失败时把错误文案一起上报；**无障碍**——表单控件补齐 `aria-label`、全站补 `:focus-visible` 焦点样式。单测 102 个。

**v1.20.1（工程化拆分版）**：P2-9 模块化拆分——ACE-Step 引擎（Space 池、参数自适应、提交/轮询/配额冷却，约 220 行）从 `worker/index.js` 拆到 `worker/lib/ace.js`，主文件从 1533 行减到约 1340 行；引擎改为显式 import，测试改为直接测模块真实现（不再从源码文本抠函数），逻辑零变化，单测 111 个全绿。

**v1.20（稳出歌 · 可归档版）**：**出歌更稳**——ACE 默认池扩成两个公共 Space（`dlayy-ace-step-15-demo` / `yfc-daniel-ace-step-1-5-demo`），按 Space 实时探测参数表（`aceSpaceParams` / `aceBuildData`）取参数名，旧接口自动兼容；HF 账号的 GPU 配额被拒后 10 分钟内直接走匿名排队（`ACE_TOKEN_COOLDOWN_MS`），不再每次白撞一次 429。**成曲音频不怕 8MB**——超过 KV 上限的 wav 自动转存天翼云盘（OpenList WebDAV，`OPENLIST_DIR=天翼云盘/cf/song-studio`），浏览器只能通过 `/api/file/ol/audio/…` 读，凭据只留在 Worker；分享时缺音频会再归档一份（`ownAudioBytes`）。**撤销上次分享**——作品本新增「🚫 撤销上次分享」。**轮询不再打重**——D1 新增 `task_leases` 表（`leaseAcquire` / `leaseRelease`），同一任务同一时刻只允许一个轮询在跑，避免重复退次数。**埋点不丢数**——KV 读改写会丢计数，改为 D1 `metrics` 追加表（30 天自动清理），`/api/stats` 按天汇总。**写词默认走 Gemini 官方端点**（`generativelanguage.googleapis.com/v1beta/openai`，失败自动落回反代，`GEMINI_PROXY_ONLY=1` 可强制只走反代）。**MV 导出可调档位**——清晰度 720p / 1080p、帧率 24 / 30 fps 可选；歌词时间轴新增「⚡ 按音频自动对齐」。单测 111 个。

**v1.19.1（出歌配额修复版）**：修掉「出歌不成功」——线上实测提交能拿到 `event_id`，但 Space 在生成阶段直接回 `event: error`（`data: null`）。原因是 Worker 带 `HF_TOKEN` 提交时按该 HF 账号的 GPU 配额计，配额用尽就会被拒；同一时刻**匿名提交**同一 Space 能正常出歌。现在出歌失败会自动改走匿名重试一次（任务记 `anon` 标记，轮询按同一身份读结果），并把上游错误原文透出到任务错误里方便排查。

**v1.19（出歌入口版）**：修掉「写好词之后找不到出歌按钮」——原来只有写词完成那一瞬间的 toast 里有「🎧 现在就出歌」，toast 一消失就没有入口，只能点「用成曲音频」并被提示「还没有成曲音频」。现在结果区**常驻一个「🎧 出这首歌（约 10–40 秒）」主按钮**：有歌词、还没有成曲音频时自动出现，出歌完成自动收起；手动敲歌词（没点过生成）也能直接出歌，缺的字段按当前表单补齐。点「🎧 用成曲音频」而这首歌没有音频时，提示里直接给「🎧 现在就出歌」动作按钮。单测 105 个。

**v1.18（MV 有声修复版）**：修掉「导出的 MV 没有声音」——`mvAudioBuffer` 原来拿 `a.crossOrigin` 当能否解码的开关，而本机缓存出来的 `blob:` 音频根本不需要（也不该设）crossOrigin，于是这类音频一律解不出音轨、CCapture 只编了画面；现在改为**直接尝试 fetch + decode**，`blob:` / 同源 / Worker 代理 / 归档音频都能解，直连上游临时链接 fetch 不到时自动改走 `/api/audio?u=` 代理再试一次。`setMvCrossOrigin` 也修了：`blob:` / `data:` 不设 crossOrigin，其它 URL 传 `location.origin` 判断（之前不传，blob 会被误判成第三方）。**导出前先说清楚**：没载入音频时第一次点「导出」只提醒（再点一次才导无声片），音频存在但解不出 / 录不到音轨 / 链接过期时分别给出具体原因和下一步；`mvAudio` 补 `error` 监听，链接失效会提示重新出歌或选本机音频。单测 104 个。

## 当前状态

- **当前可用（纯前端）**：免费 AI 写词 + 本地模板兜底 + 歌名/曲风提示词 + 作品本地保存与导出，无需任何 Key。
- **音频 Worker 已部署**：`https://song-studio-api.tel9980-fb9.workers.dev`，实现 `POST /api/generate` + `GET /api/task/:id`，前端默认指向它；在 Worker Settings → Secrets 配 `HF_TOKEN`（免费 ACE-Step 引擎，已配好）或 `SUNO_API_KEY` / `LYRIA_API_KEY` 后自动一键出歌。配 `GEMINI_API_KEY` 后 AI 写词优先走 Gemini 反代（配 `POLLINATIONS_KEY` 作兜底并启用「🗣 语音试听」）；日限流为出歌 12 次 / 写词 40 次 / 语音试听 20 次（按 IP，按自然天重置；配置 D1 `RATE_DB` 后为跨 isolate 强一致原子计数，未配则 Upstash Redis → 内存 + KV，失败不阻断；生成失败/取消/上游 502 自动退次数）。
- **歌词 MV 工坊（纯前端）**：Canvas 16:9 逐字点亮歌词预览（用成曲音频或本机音频驱动，无音频时按歌曲时长自动推演）；CCapture 固定帧率导出 MP4（含音轨，旧浏览器回退 WebM）；5 套 MV 动效主题；支持打点 / 粘贴 SRT·LRC 对齐歌词时间轴；免费 AI 为每句歌词生成分镜 + 即梦AI 提示词（失败时回退本地模板）；下载 SRT 字幕可直接导入剪映 / OpenFilm。
- **免费做 MV 的组合**：剪映 + 妙音AI / 即梦AI（全程免费），或开源 MIT 的 [OpenFilm](https://github.com/openfilm/openfilm)（本地免费、逐字动画字幕，桌面版或 `npx skills add openfilm/openfilm`）。
- **关于免费整首音频**：Cloudflare Workers AI 无音乐生成模型；Hugging Face 免费 Space 的匿名 API 受 ZeroGPU 时长/安全校验限制，但拿到一个 HF 账号 token（`X-HF-Authorization: Bearer ...`）后即可免费调用 ACE-Step Space 出带人声的整首歌（v1.5 已接好，公共 GPU 偶有排队）；更稳的免费方案仍是本机 GPU（ACE-Step-1.5 / YuE）。

## 融合的开源方案

| 用途 | 项目 |
|---|---|
| 本地整首歌生成（首选） | [ACE-Music/ACE-Step-1.5](https://github.com/ACE-Music/ACE-Step-1.5) |
| 本地流式极速出歌 | [ACE-Music/ACE-Music-V1-Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash) |
| 可控编曲 / 零样本翻唱 | [multimodal-art-projection/YuE](https://github.com/multimodal-art-projection/YuE) |
| 云端商业 API 封装 | [gcui-art/suno-api](https://github.com/gcui-art/suno-api) |
| 固定帧率 Canvas 录制 / MP4 | [spite/ccapture.js](https://github.com/spite/ccapture.js)、[dmnsgn/canvas-record](https://github.com/dmnsgn/canvas-record) |
| 歌词动效计时模型 | [YoshiWalsh/lyrsync](https://github.com/YoshiWalsh/lyrsync) |
| Serverless 原子限流 | [upstash/ratelimit-js](https://github.com/upstash/ratelimit-js) |
| 人声合成 / 分轨 | [MoonInTheRiver/DiffSinger](https://github.com/MoonInTheRiver/DiffSinger)、[stemdeckapp/stemdeck](https://github.com/stemdeckapp/stemdeck) |

## 本地运行

直接用浏览器打开 `index.html` 即可，或：

```bash
python3 -m http.server 8080
# 访问 http://127.0.0.1:8080
```

## 接入生成引擎

### 方式 A：云端 Suno 兼容 API（最快，无需显卡）

页面已默认指向上述 Worker；如需改用自己的 Worker 或本机服务，在 `index.html` 的 `<head>` 注入：

```html
<script>window.SONG_STUDIO_CONFIG = { apiBase: "https://你的-worker.workers.dev" };</script>
```

也可只覆盖写词接口：`window.SONG_STUDIO_CONFIG = { lyricApi: "https://你的兼容 OpenAI 端点" }`。

Worker 源码在 `worker/index.js`、`worker/wrangler.toml`，Key 只保存在服务端 Secrets（切勿写进前端）：

```bash
cd worker && npx wrangler deploy
npx wrangler secret put SUNO_API_KEY   # 或 LYRIA_API_KEY
npx wrangler secret put HF_TOKEN       # 免费 ACE-Step（HF fine-grained token，仅勾 Inference）
npx wrangler secret put GEMINI_API_KEY # Gemini 反代密钥（写词主通道；地址/模型可用 GEMINI_BASE / GEMINI_MODEL 覆盖）
npx wrangler secret put POLLINATIONS_KEY # 写词/TTS 兜底通道
npx wrangler secret put ACCESS_TOKEN   # 可选：前端注入 window.SONG_STUDIO_CONFIG.token，防陌生人刷免费额度
npx wrangler secret put UPSTASH_REDIS_REST_URL      # 可选：跨 isolate 原子限流
npx wrangler secret put UPSTASH_REDIS_REST_TOKEN    # 可选：与上一行配对，未配自动降级内存+KV
```

限流用 D1 时需要先建库建表（只需做一次，之后 `deploy.sh` 照常发布）：

```bash
npx wrangler d1 create song-studio-db            # 把返回的 database_id 填进 worker/wrangler.toml 的 [[d1_databases]]
npx wrangler d1 execute song-studio-db --remote --config worker/wrangler.toml --file worker/migrations/0001_rate_limits.sql
```

接口协议：

- `GET /api/audio?u=<白名单音频地址>`：代理 `.hf.space` / Suno / Lyria 音频（转发 Range，回 CORS，校验音频 Content-Type，供跨域播放与 MV 录制）
- `POST /api/generate`
  - 请求：`{ title, prompt, lyrics, style, mood, voice, length }`
  - 响应：`{ audioUrl: "https://...mp3" }` 或 `202 { taskId: "..." }`（ACE 免费引擎为异步提交，不会卡住 Worker）
- `GET /api/task/:id`
  - 响应：`{ status: "queued|running|succeeded|failed", audioUrl?: "https://...mp3", error?: "..." }`
  - 任务表优先存 KV（binding `TASKS_KV`，见 `worker/wrangler.toml`），没配 KV 时自动退回 isolate 内存 Map
- `POST /api/task/:id/cancel`：把任务标为 `cancelled` 并停止轮询（ACE 远端已提交任务可能仍会跑完，结果不再保存）
- `GET /api/file/:key`：读取 R2 永久归档音频（需在 Cloudflare 控制台开通 R2、创建 `song-studio-audio` 桶并取消 `worker/wrangler.toml` 里 `[[r2_buckets]]` 注释；未启用时出歌仍走临时代理链接，可在页面点「下载音频到本机」保存）
- 限流：按 IP 每日 `generate` 12 次、`lyrics` 40 次、`tts` 20 次，响应带 `X-RateLimit-*` 与 `Retry-After`；出歌失败/超时/取消、写词或语音上游 502 会自动退掉当天这一次（重试不白耗额度）
- `POST /api/metrics`：前端轻量埋点，`{ event, provider, ok, ms }`，`event` 只收 `generate / lyrics / tts / mv / play / download / share`（白名单外的返回 400），请求体上限 1KB，按天存 KV，不落 IP
- `POST /api/lyrics`
  - 请求：`{ prompt }` → 响应 `{ text, model }`（失败时 502，前端会自动退回本地模板）
  - 相同 prompt 的写词结果按 SHA-256 缓存 24h（KV），命中返回 `X-Cache: HIT`
  - 通道顺序：配了 `GEMINI_API_KEY` 先走 Gemini 反代（OpenAI 兼容，默认 `models/gemini-3.5-flash-lite`），401/402/429 或失败自动落到 Pollinations；都不可用才返回 502
- `GET /api/health`
  - 响应：`{ ok, service, version, suno, lyria, ace, gemini, kv, r2, auth, limits, rateLimitBackend, note }`，前端据此决定「出歌已就绪 / 出歌待配 Key」的显示

### 方式 B：本机开源引擎（免费 / 可离线）

1. 按 [ACE-Step-1.5](https://github.com/ACE-Music/ACE-Step-1.5) 或 [ACE-Music-V1-Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash) 文档启动本地推理服务（Mac / CUDA / AMD / Intel 均可）。
2. 用一层轻量 HTTP 服务把模型包装成上面的 `/api/generate` 协议。
3. 设置 `window.SONG_STUDIO_CONFIG.apiBase` 指向该服务；若从公网访问本机，建议通过 Cloudflare Tunnel 暴露，避免直接暴露端口。

## 部署

**线上地址：https://mc.1211.cc.cd**（Cloudflare Pages 项目 `song-studio`，账号 fb907；自定义域名在 1211.cc.cd 的 DNS 里配 CNAME → `song-studio-cyn.pages.dev`）。

静态站，只有版本戳注入一步（`bash scripts/build.sh`，幂等；发布时自动跑）。CI（GitHub Actions）只跑单测门禁，部署由本机 `./deploy.sh` 完成（Worker + Pages 直接上传，不依赖 GitHub 密钥，所以 Actions 里不需要 Cloudflare Secret）：

- 构建命令：留空
- 输出目录：`.`
- 目标域名：`mc.1211.cc.cd`（需把该域名的 DNS 托管/解析切到 Cloudflare 后绑定）

一键发布（自动注入构建戳 → 部署 Worker → 推送 GitHub 触发 Pages → 等待站点更新 → 健康检查 + 冒烟测试）：

```bash
bash scripts/build.sh       # 只打构建戳（index.html 资源 + worker 版本号）
npm test                    # 68 个单测（worker 33 + frontend 35），CI 里是发布门禁
./deploy.sh                 # 构建戳 → 部署 Worker → 推送 → 部署 Pages → 冒烟（不消耗 HF 额度）
node scripts/smoke.mjs --generate   # 可选：真实跑一次完整异步出歌（会消耗 1 次日额度）
node scripts/rollback.sh            # 一键回滚到上一个 Pages / Worker 版本
```

## 许可提示

ACE-Step-1.5 与 YuE 的模型权重及生成内容商用边界仍在社区讨论中（见各自仓库 issue），商用前请核对最新许可。
