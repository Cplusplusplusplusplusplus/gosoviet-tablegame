# GoSoviet 桌游库 (`gosoviet-tablegame`)

专为 **Antigravity Apps**（Google Cloud Run + Cloud Firestore + Firebase Auth）设计的个人桌游数据库网站，支持：

- **免登录公开只读**：朋友打开 `.cloud.run` 即可逛桌游架、按人数/难度/排名/位置筛选、查看规则书与卡牌索引。
- **手机端 Google 登录编辑**：仅管理员 `legalhighgakki@gmail.com` 可编辑收藏状态、摆放位置、备注、规则书链接、物理规格（盒尺寸/重量/牌套/配件清单）、3D 模型记录与图集链接。
- **轻热分离存储**：379 张封面压缩为 WebP（共 6.23 MB）随站点秒开；规则书 PDF、TTS 切卡素材与 3D 模型原件关联 Google Drive 目录链接。
- **无缝本地预览**：未配置 Firebase 时自动读取 `public/data/seed_games.json`，并支持浏览器内「本地试编辑」（暂存 `localStorage` + 导出 JSON）。

## 目录结构

- `server.js` — Express 轻量服务（监听 `0.0.0.0:${PORT:-8080}`，暴露 `/api/health` 与 `/api/config`）
- `firestore.rules` — Firestore 安全规则（公开只读非私密条目，写操作仅限管理员 Google 账号）
- `public/` — 移动端优先暗色主题前端 + `covers/*.webp` + `data/seed_games.json`
- `scripts/export_local_data.py` — 从本机只读导出并压缩最新数据与封面
- `REMOTE_DEPLOY_PROMPT.md` — 切到 Antigravity Remote Agents 后的一键部署提示词

## 本地运行与预览

```bash
npm install
PORT=8080 npm start
```

打开 `http://localhost:8080` 即可预览。

## 从本机重新导出最新数据

以后本机收藏、规则书、TTS 索引或 Google Drive 目录索引有更新时，运行：

```bash
/home/xingguansu/boardgame/venv/bin/python scripts/export_local_data.py
```

导出不会修改旧的 `mobile_view/` 或 `data/` 目录。

## 推送到 GitHub 并部署

在 GitHub 上新建仓库 `gosoviet-tablegame` 后执行：

```bash
git remote add origin git@github.com:Cplusplusplusplusplusplus/gosoviet-tablegame.git
git push -u origin main
```

然后按 [REMOTE_DEPLOY_PROMPT.md](REMOTE_DEPLOY_PROMPT.md) 在 Antigravity Remote Agents 中部署上线。
