# 一语成歌 · 小白 AI 写歌工作台

一句话生成整首歌：无需乐理、无需装软件，输入灵感即可自动完成歌名、曲风提示词、主歌/副歌/桥段结构与完整歌词；接入生成引擎后，同一按钮直接出带人声的整首音频。

**v1.3 已内置免费 AI 写词 + 音频 Worker + 歌词 MV 工坊**：写词浏览器直连 `https://text.pollinations.ai/openai`（免 Key、CORS 开放、实测通过），支持「换一版词」；网络不可用或接口限流时自动回退本地模板。音频 Worker 已部署，填入密钥即可一键出歌。歌词 MV 工坊把歌词做成一页「逐字点亮」预览，并能导出 SRT 字幕、WebM 视频与分镜脚本（含即梦AI 提示词）。

## 当前状态

- **当前可用（纯前端）**：免费 AI 写词 + 本地模板兜底 + 歌名/曲风提示词 + 作品本地保存与导出，无需任何 Key。
- **音频 Worker 已部署**：`https://song-studio-api.tel9980-fb9.workers.dev`，实现 `POST /api/generate` + `GET /api/task/:id`，前端默认指向它；在 Worker Settings → Secrets 配 `SUNO_API_KEY` 或 `LYRIA_API_KEY` 后自动一键出歌。
- **歌词 MV 工坊（纯前端）**：Canvas 16:9 逐字点亮歌词预览（用成曲音频或本机音频驱动，无音频时按歌曲时长自动推演）；`MediaRecorder` 录制导出 WebM；免费 AI 为每句歌词生成分镜 + 即梦AI 提示词（失败时回退本地模板）；下载 SRT 字幕可直接导入剪映 / OpenFilm。
- **免费做 MV 的组合**：剪映 + 妙音AI / 即梦AI（全程免费），或开源 MIT 的 [OpenFilm](https://github.com/openfilm/openfilm)（本地免费、逐字动画字幕，桌面版或 `npx skills add openfilm/openfilm`）。
- **关于免费整首音频**：Cloudflare Workers AI 无音乐生成模型；Hugging Face 免费 Space 的匿名 API 受 ZeroGPU 时长/安全校验限制，仅可在网页手动试生成；真正免费稳定出整首歌需本机 GPU（ACE-Step-1.5 / YuE）或付费云端 API。

## 融合的开源方案

| 用途 | 项目 |
|---|---|
| 本地整首歌生成（首选） | [ACE-Music/ACE-Step-1.5](https://github.com/ACE-Music/ACE-Step-1.5) |
| 本地流式极速出歌 | [ACE-Music/ACE-Music-V1-Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash) |
| 可控编曲 / 零样本翻唱 | [multimodal-art-projection/YuE](https://github.com/multimodal-art-projection/YuE) |
| 云端商业 API 封装 | [gcui-art/suno-api](https://github.com/gcui-art/suno-api) |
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
```

接口协议：

- `POST /api/generate`
  - 请求：`{ title, prompt, lyrics, style, mood, voice, length }`
  - 响应：`{ audioUrl: "https://...mp3" }` 或 `{ taskId: "..." }`
- `GET /api/task/:id`
  - 响应：`{ status: "pending|done|failed", audioUrl?: "https://...mp3", error?: "..." }`

### 方式 B：本机开源引擎（免费 / 可离线）

1. 按 [ACE-Step-1.5](https://github.com/ACE-Music/ACE-Step-1.5) 或 [ACE-Music-V1-Flash](https://github.com/ACE-Music/ACE-Music-V1-Flash) 文档启动本地推理服务（Mac / CUDA / AMD / Intel 均可）。
2. 用一层轻量 HTTP 服务把模型包装成上面的 `/api/generate` 协议。
3. 设置 `window.SONG_STUDIO_CONFIG.apiBase` 指向该服务；若从公网访问本机，建议通过 Cloudflare Tunnel 暴露，避免直接暴露端口。

## 部署

**线上地址：https://mc.1211.cc.cd**（Cloudflare Pages 项目 `song-studio`，账号 fb907；自定义域名在 1211.cc.cd 的 DNS 里配 CNAME → `song-studio-cyn.pages.dev`）。

静态站，无任何构建步骤。推送到 GitHub 后可直接部署到 Cloudflare Pages（channel A 或 D）：

- 构建命令：留空
- 输出目录：`.`
- 目标域名：`mc.1211.cc.cd`（需把该域名的 DNS 托管/解析切到 Cloudflare 后绑定）

## 许可提示

ACE-Step-1.5 与 YuE 的模型权重及生成内容商用边界仍在社区讨论中（见各自仓库 issue），商用前请核对最新许可。
