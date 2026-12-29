# Remote Agents 一键部署 Prompt（Antigravity Apps）

把本仓库推送到 GitHub 后，打开 **Antigravity Remote Agents**（网页端 `antigravity.google.com`、桌面 App 切换 `This Computer` → `Remote`、或手机 App），连接这个 GitHub 仓库 `gosoviet-tablegame`，然后直接复制粘贴下面整段 Prompt 发送即可：

```text
请将当前仓库（gosoviet-tablegame，个人桌游数据库网站）通过 Antigravity Apps 部署到 Google Cloud Run（优先使用免绑卡的 No-cost Starter Tier，如账号不支持则提示我选择标准项目），并完成以下配置：

1. 数据库（Cloud Firestore）：
   - 创建或复用 Cloud Firestore 数据库。
   - 部署仓库根目录的 firestore.rules：非 private 的 games 文档允许所有人免登录只读，所有写入以及 private 文档读取仅限已验证邮箱 legalhighgakki@gmail.com。

2. 登录鉴权（Firebase Auth）：
   - 创建或复用 Firebase Web App，启用 Google Sign-In。
   - 将 Firebase Web App 配置通过环境变量 FIREBASE_CONFIG_JSON（或写入 public/firebase-config.json）注入服务，并设置环境变量 ADMIN_EMAIL=legalhighgakki@gmail.com。
   - 确保授权域名包含最终的 Cloud Run URL 和自定义 .cloud.run 域名。

3. 构建与部署（Cloud Run）：
   - 执行 npm install 安装依赖（保留 node_modules/ 与 public/ 供 Starter Tier --no-build 直传，注意 .gcloudignore 已配置）。
   - 确认服务监听 0.0.0.0:${PORT:-8080}，部署到 Google Cloud Run。

4. 自定义域名与验证：
   - 尝试映射自定义域名 gosoviettablegame.cloud.run（如已被占用，备选 gosoviet-tablegame.cloud.run 或 gosovietgames.cloud.run，请先告知我确认）。
   - 部署完成后验证 /api/health 返回 mode: "firestore"、首页正常加载 408 款种子数据且 WebP 封面可访问（HTTP 200），同时验证 /unbox/（3D 开盒摆桌展厅）与 /unbox/manifest.json 可正常访问。
   - 验证完成后把最终网址发给我，我将用 legalhighgakki@gmail.com 登录并在网页顶部点击「一键导入种子数据到 Firestore」。
```

## 域名规则提醒

- `.cloud.run` 子域名必须为**全小写**、6–63 位字母/数字/连字符，所以原来的 `GoSoviettablegame` 映射时会自动使用 `gosoviettablegame.cloud.run`。
- 如果以后更换了 `.cloud.run` 子域名，记得在对话里让 Antigravity 把新域名也加入 Firebase Auth 的授权重定向域名。
