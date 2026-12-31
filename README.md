# 微博超话签到管理面板

带 **Web 管理面板**的微博超话自动签到系统。FastAPI + SQLite，支持扫码登录、自动定时签到、Telegram 通知、SOCKS5 代理池与防封，Docker 一键部署。

> **终端用户**：你只需要 [`install.sh`](./install.sh) 一个脚本。
> **维护者**：镜像由 GitHub Actions 在推送 `v*.*.*` tag 后自动构建并发布到 Docker Hub，无需手动构建。
> 旧版 `deploy.sh` / `push.sh` / `release.sh` 已移除（v1.2.1 起）。

## 界面截图

> 以下截图使用演示数据（v1.4.2），不含真实账号信息。

**仪表盘（桌面端）**：账号健康、近 7 天趋势与下次定时签到一屏掌握。

![仪表盘桌面端](docs/images/dashboard-desktop.png)

**AI 刷微博（桌面端）**：六种信息源、AI 精选面板，左栏「我的」含消息中心 / 关注粉丝 / 我的收藏 / 找用户。

![AI 刷微博桌面端](docs/images/browse-desktop.png)

**消息中心（v1.4.1 新增）**：@我 / 收到的评论 / 收到的赞 / 私信，只读不标记已读。

![消息中心](docs/images/message-center-desktop.png)

**深色主题**

![深色主题](docs/images/browse-dark.png)

**移动端**

<img src="docs/images/browse-mobile.png" alt="移动端仪表盘" width="390" />

## v1.4.3 更新

- **修复移动端侧栏抽屉截断**：平板图标栏规则不再覆盖手机抽屉宽度，抽屉完整显示导航文字。
- **AI 思考过程自动折叠**：思考内容与正文分离，思考中展开流式显示、完成后自动折叠为可点击展开的「思考过程」；中断/出错也会收尾折叠并保留已生成正文。

## v1.4.2 更新

- **全站 UI 精修**：中性暖灰底 + 微博红点缀的统一设计语言，玻璃侧栏/吸顶顶栏、16px 圆角与分层阴影、统一 40px 控件高度；仪表盘、账号、超话、AI 刷微博、代理、日志、设置、登录/初始化页三端（桌面/平板/移动）+ 深色主题全面打磨。
- **修复移动端侧栏**：抽屉导航恢复纵向列表（此前两套移动导航规则冲突，导航项被挤成横排竖字）。
- **修复 AI 接口 404**：`base_url` 自动规范化，裸域名自动补 `/v1`、完整 endpoint 自动剥离后缀、带前缀原样保留；上游错误透传真实原因。
- **一键更新防旧镜像**：`install.sh update` 固定拉最新 Release tag 镜像，绕开国内 mirror 的 `latest` 缓存，并同步 compose 镜像行、校验更新后版本。

## v1.4.1 更新

- 新增 **消息中心 / 账号中心**（AI 刷微博左栏「我的」）：@我、收到的评论、收到的赞、私信会话、关注/粉丝、找用户、我的收藏，全部 m.weibo.cn 只读接口，不发送、不标记已读。
- 点击关注/粉丝/搜索到的用户直接看其主页微博；点击消息/收藏里的微博看评论。
- 修复数据库连接跨 `DB_PATH` 污染与刷博网络重试导入缺失；空收藏/空点赞列表正常显示。
- 刷博全面优化：切换账号/信息源不再串数据，AI 流式可停止且中断保留部分正文，分页防无限加载，热搜/评论失败自动降级，三端（桌面/平板/移动+深色）可用性修正。

## v1.4.0 更新

- 新增 **AI 刷微博**：用已有账号 Cookie 读取关注 / 推荐 / 热搜 / 搜索 / 超话 / 用户主页六种信息流，AI 负责精选、打分和解读。
- **多账号**：每个账号独立保存登录态、代理、分页游标与浏览历史，与签到任务互不影响。
- **AI 精选**：输出整体概览、主题聚类、带理由的评分；模型编造的微博 ID 会被过滤，未配置 AI 时退回本地互动排序。
- **AI 解读 / 评论草稿 / 早报**：单条微博结合评论流式解读；评论只生成草稿不自动发送；早报可推送 Telegram 并留档。
- **轻量互动**：点赞、收藏可撤销，按账号限频并记录审计日志。
- 修正超话 containerid 解析：十六进制 ID 不再被截断；新增浏览数据表，启动自动建表。

> 升级只新增表，不改动原有账号、签到与扫码登录数据；继续挂载原 `data/` 目录即可。

## v1.3.0 更新

- 全页面视觉与移动端体验升级，新增骨架屏、过渡动画和明确的加载/错误状态。
- 微博 Cookie 自动保活、临期检查、失败退避、异常通知与账号页手动续签；面板会话改为 30 天滑动续期。
- 超话支持多页抓取、最新/热门排序、去重、时间/关键词/转发过滤和互动统计；AI 流式总结与样本问答使用同一组帖子。
- 修复按账号选择超话签到的数据库兼容回退，收紧 Cookie 返回与图片代理安全。

> 保活只能在微博登录态有效时延长会话；凭证被吊销或已经过期仍需重新扫码。升级自动迁移数据库，请继续挂载原 `data/` 目录，并提前做好备份。

## ✨ 功能

- 🖥️ **管理面板**：仪表盘 / 账号管理 / 超话 / AI 刷微博 / 代理 / 签到日志 / 设置，白天黑夜主题
- 🔐 **登录保护**：首次部署可视化初始化设置管理员；未登录拦截；改密 / 退出
- 📱 **微博扫码添加账号**：弹二维码 → 微博 App 扫码确认 → 自动获取 Cookie
- 🎯 **账号选超话**（v1.2.0）：一个账号下只勾选需要签的超话，未勾的不签
- 🤖 **AI 刷微博**（v1.4.0）：多账号刷关注/推荐/热搜/搜索/超话/主页，AI 精选 · 解读 · 评论草稿 · 早报，点赞收藏可撤销
- 🔔 **消息中心 / 账号中心**（v1.4.1）：@我 / 评论 / 点赞 / 私信会话、关注粉丝、找用户、我的收藏，只读
- 🍪 **Cookie 生成器**：粘贴 Cookie 自动解析，一键导入账号
- ⏰ **自动定时签到**：Cron 可配（支持 5 段 / 6 段青龙格式）
- ✅ **已签自动跳过**：不重复签到
- 📜 **超话粒度日志**（v1.2.0）：日志行可展开查看每个超话的签到结果
- 🛡️ **防封策略**：凌晨窗口随机等待、SOCKS5 代理池、失败回退、三遍重试
- 🌍 **智能代理调度**：独立「代理」页管理 Socks5 节点（手动输入或粘贴链接自动识别归属地）；每个账号可指定 socks；**不同 socks 的账号并行签到**，同 socks 依次签到
- 📲 **Telegram 推送**：签到完成自动推送汇总
- 📜 **分组日志**：按日期分区，单次执行的所有账号归并一组
- 🗄️ **SQLite**：账号 / 日志 / 任务 / 用户 / 通知全部持久化

## 🚀 终端用户：5 分钟部署

```bash
curl -O https://raw.githubusercontent.com/kaoqy/Weibo_Auto_Checkin/main/install.sh
chmod +x install.sh
sudo bash install.sh            # 默认端口 8000
sudo bash install.sh 8080       # 指定端口
```

脚本会自动：
1. 安装 Docker + docker compose 插件
2. **检测服务器是否在国内** → 若是，自动写入 Docker 国内 registry-mirrors
3. 拉取镜像（v1.2.1+：拉失败时自动回退到国内 mirror 兜底）
4. compose 启动容器 → 等待健康检查 → 打印访问地址

完成后访问 `http://<服务器IP>:8000`，**首次进入初始化页设置管理员账号密码**。

### 日常管理

```bash
sudo bash install.sh status     # 查看容器状态与版本
sudo bash install.sh logs       # 跟随查看日志
sudo bash install.sh start      # 启动
sudo bash install.sh stop       # 停止
sudo bash install.sh restart    # 重启
sudo bash install.sh update     # 拉最新镜像并重建容器（数据不丢）
sudo bash install.sh mirror     # 单独重写 /etc/docker/daemon.json 的国内 mirror
```

### 🌏 国内服务器自动加速

`install.sh` 会通过 `api.ipify.org` + `ip-api.com` 拿到服务器**出口公网 IP** 并查国家代码：

- **CN / HK / MO** → 实测每个候选 mirror 的 `/v2/` 可达性，挑出能连通的几个，写入 `/etc/docker/daemon.json` 的 `registry-mirrors`（多个，按连通性排序），并触发 `systemctl reload docker`。
- 之后 `docker pull` 走这些 mirror；如果还是不通（跨境网络抖动），**脚本会自动逐个试 `docker pull <mirror>/kaoqy666/weibo-checkin:tag`，拉成功后 re-tag 成原名**，再启动容器。
- **其他国家** → 跳过 mirror 配置（国外机器走 docker.io 直连就够快）。

环境变量微调：
- `WCM_FORCE_MIRROR=1 sudo bash install.sh` —— 不论地域都写入国内 mirror
- `WCM_SKIP_MIRROR=1 sudo bash install.sh` —— 跳过 mirror 配置
- `WCM_NO_MIRROR_FALLBACK=1 sudo bash install.sh` —— 关闭「拉不动时回退 mirror」兜底
- `WCM_IMAGE=kaoqy666/weibo-checkin:v1.2.0 sudo bash install.sh` —— 指定镜像 tag
- `WCM_PORT=9000 sudo bash install.sh` —— 自定义端口

## 🔄 更新

```bash
sudo bash install.sh update
```

数据持久化在 `data/` 卷里，更新不会丢账号/日志/配置；镜像若拉不下来会自动回退到国内 mirror。

> 更新时脚本会先解析最新 Release tag 并固定拉取 `kaoqy666/weibo-checkin:<tag>`（而非 `latest`），避免国内 registry mirror 缓存旧的 `latest` 导致更新后仍是旧版本；`compose.prod.yml` 的 `image` 行也会同步更新。若更新后版本与目标不一致，脚本会明确警告并给出手动固定版本的命令。

## 🐳 手动 Docker（不用脚本）

```bash
# 安装
docker run -d --name weibo-checkin --restart unless-stopped \
  -p 8000:8000 -v /opt/weibo-checkin/data:/app/data \
  kaoqy666/weibo-checkin:latest

# 更新
docker pull kaoqy666/weibo-checkin:latest
docker rm -f weibo-checkin
docker run -d --name weibo-checkin --restart unless-stopped \
  -p 8000:8000 -v /opt/weibo-checkin/data:/app/data \
  kaoqy666/weibo-checkin:latest

# 确认
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8000/api/health  # 期望 200
```

> GitHub Actions 会在推送 tag 时自动构建 Docker Hub 镜像，版本号与 Git tag 一致（如 `v1.4.0`），`latest` 永远指向最新。

## 🛠️ 开发者：本地构建 / 发布

也可在 Actions 页面手动触发 `workflow_dispatch`。

> 历史版本：`v1.0.0` / `v1.0.1` / `v1.1.0` / `v1.1.1` / `v1.1.2` / `v1.2.0` 等都在 Docker Hub 上保留可拉取。

发布：推送 tag 触发 GitHub Actions 自动构建 Docker Hub 镜像（见 `.github/workflows/build-docker.yml`）。

```bash
git tag v1.4.0
git push origin v1.4.0   # 自动触发 Docker Hub 构建
```

本地 Docker 构建：

```bash
docker build -t weibo-checkin:latest .
docker compose up -d --build
```

发布：推送 tag 触发 GitHub Actions 自动构建 Docker Hub 镜像（见 `.github/workflows/build-docker.yml`）。

## 🎯 使用

1. 初始化/登录面板
2. 「设置 → 网络/代理」填 SOCKS5 节点（每行一个）→ 点「识别归属地」查看每个节点的国家/地区
3. 添加账号时可为每个账号「指定 socks 节点」（下拉显示归属地）
   - **不同 socks 的账号 → 并行签到**
   - **同 socks / 未指定的账号 → 依次签到**
4. **选超话**：账号列表点 🎯 进入超话选择器，拉取→勾选→保存；不勾的超话不会被自动签到（v1.2.0）
5. 「设置」配 TG 通知、定时、防封
6. 点「立即签到」或等定时任务自动执行
7. **AI 刷微博**（v1.4.0）：「设置 → AI 总结」配好兼容 OpenAI 的接口后，进「AI 刷微博」选账号与信息源；AI 精选会标出值得看的条目，单条可「AI 解读」，也可以生成评论草稿或早报

## 🤖 AI 刷微博怎么用

1. 先在「设置 → AI 总结」填好兼容 OpenAI 的 `Base URL`、`API Key` 和模型名。
2. 进「AI 刷微博」，选择账号与信息源（关注 / 推荐 / 热搜 / 搜索 / 超话 / 主页）。
3. 点「✨ AI 精选」：模型会从当前一页里挑出最多 8 条，给出评分、主题聚类和理由；没配 AI 时退回本地热度排序，不会冒充 AI 结果。
4. 点单条卡片的「AI 解读」：结合评论样本流式输出结论、关键信息、背景、情绪与建议。
5. 点「📰 AI 早报」：生成今日简报，可复制或推送 Telegram；早报会留档在 `browse_digests`。
6. 点赞 / 收藏都是可撤销的轻量互动，服务端按账号限频 60 次/小时；AI 评论只生成草稿，不会自动发送。

> 刷博只读取账号已有 Cookie，不写回、不续签；Cookie 失效时返回可读提示，不影响面板登录，也不影响签到流程。

## 🔒 安全

- 登录保护默认开启；密码 PBKDF2 哈希存储
- Cookie 存本地 SQLite，勿公开 `data/` 目录
- 建议反向代理 + HTTPS 访问

## 🧪 测试

```bash
# 后端测试（需 .venv 已装好依赖）
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest tests/ -v          # 后端与 API 测试（含 tests/test_browse.py）

# 前端渲染测试（自动装 jsdom）
node tests/frontend-render.test.js
```

## 📂 结构

```
weibo-checkin-manager/
├── run.py            # 本地启动
├── install.sh        # 用户一键安装/更新/管理（推荐）
├── compose.prod.yml  # 生产 compose（仅拉镜像运行）
├── Dockerfile
├── .github/
│   └── workflows/
│       └── build-docker.yml   # tag push 自动构建镜像
├── app/              # 后端 + 前端
│   ├── main.py       # FastAPI 入口 + 认证中间件
│   ├── weibo_client.py
│   ├── browse_client.py  # v1.4.0 刷博取数（时间线/热搜/搜索/超话/详情/点赞收藏）
│   ├── browse_ai.py      # v1.4.0 刷博提示词与结构化解析
│   ├── proxy_geo.py  # SOCKS5 代理归属地识别
│   ├── scheduler.py  # 定时 + 防封 + 分组并行调度
│   ├── notifier.py   # TG 推送
│   ├── api/          # accounts / proxies / tasks / auth / topics / browse
│   └── static/       # 前端页面（含代理管理页）
└── tests/
```

## 📄 License

MIT
