# practice-progress Worker

把案例分析「已背熟 / 需复习」进度存到 Cloudflare KV，供多设备同步。

## 一次配置

在仓库根目录或本目录执行均可（需已登录 `npx wrangler login`）。

```bash
cd workers/practice-progress

# 1) 建 KV（生产 + 预览各一条，把输出的 id 填进 wrangler.toml）
npx wrangler kv namespace create practice_progress
npx wrangler kv namespace create practice_progress --preview

# 2) 写入鉴权摘要（与 src/components/practice/PracticeApp.tsx 里 PASS_DIGEST 相同）
npx wrangler secret put PASS_DIGEST

# 3) 部署
npx wrangler deploy
```

部署成功后会得到类似：

`https://practice-progress.<你的子域>.workers.dev`

## 前端接上

在站点仓库根目录建 `.env`（勿提交；可参考 `.env.example`）：

```bash
PUBLIC_PRACTICE_SYNC_URL=https://practice-progress.<你的子域>.workers.dev
```

本地 `npm run dev` / 构建都会读到该变量。未配置时练习页仍只走 localStorage，不影响使用。

GitHub Pages 构建：仓库 **Settings → Secrets and variables → Actions → Variables** 新增 `PUBLIC_PRACTICE_SYNC_URL`（值为 Worker 地址）。`deploy.yml` 已读取该变量。

## 鉴权说明

- 请求头：`Authorization: Bearer <练习明文口令>`
- Worker 对口令做 SHA-256，与 Secret `PASS_DIGEST` 比对
- 不接受「前端源码里的摘要」当 token，避免只读打包 JS 就能改 KV
