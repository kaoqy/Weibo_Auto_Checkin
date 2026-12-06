# 架构与数据流

> 下方依次为 v1.3.0 与 v1.4.0 的架构说明。

```text
浏览器工作台
  ├─ 账号勾选 / 一键签到 ────────┐
  └─ 超话浏览 / 筛选 / AI 总结 ──┤
                                 ▼
FastAPI（认证、参数校验、统一错误）
  ├─ /api/checkin ───────────────┤
  └─ /api/topics ────────────────┤
                                 ▼
调度与业务服务
  ├─ Scheduler：任务锁、代理分组、执行进度
  ├─ CookieSession：账号锁、保活、退避、条件持久化
  ├─ TopicService：多页抓取、游标保护、缓存、样本筛选
  └─ AIService：非流式 / SSE / JSON 降级、统一事件输出
                                 ▼
外部与持久化
  ├─ 微博：登录态、关注列表、签到、帖子
  ├─ OpenAI 兼容接口：chat/completions
  └─ SQLite：账号、勾选、任务、日志、超话与帖子缓存
```

## 关键约束

- `run_account_checkin` 的 `account_id` 是公开调用契约；调度器传入后，客户端必须应用账号的超话勾选范围。
- 同一账号的签到与 Cookie 保活串行执行；数据库条件写入防止旧请求覆盖新凭证。
- 超话摘要使用同一次抓取、同一筛选样本生成，统计与 AI 上下文保持一致。
- AI 输出统一为 `meta`、`text`、`finish`、`error` 事件。普通 JSON、SSE 分片、CRLF 和末尾未换行都必须得到可见结果或错误。
- 页面请求具备取消与过期响应保护，旧超话/旧筛选的响应不能覆盖当前面板。

## v1.4.0 AI 刷微博

```text
浏览器「AI 刷微博」
  ├─ 账号切换 / 信息源切换 / 热搜词跳转
  ├─ 信息流卡片：点赞、收藏、AI 解读、原文
  └─ AI 精选 / AI 早报 / 评论草稿
              │
              ▼
FastAPI /api/browse/*
  ├─ feed / post / history / stats       读取与本地留档
  ├─ hot_search / topics / sources       账号维度的入口数据
  ├─ ai/curate / ai/explain / ai/comment / ai/digest
  └─ action / push_tg                    限频互动与通知
              │
              ▼
BrowseSession（browse_client.py）
  ├─ 每账号串行 + 最小间隔限速 + 请求重试
  ├─ 关注 / 推荐 / 热搜 / 搜索 / 超话 / 主页 / 详情 / 评论
  ├─ setLike / cancelLike、createFavorites / destoryFavorites
  └─ 统一归一化：正文、长文、图片、视频封面、转发、话题、互动数
              │
              ▼
SQLite：browse_posts / browse_state / browse_actions / browse_digests
```

### 关键约束

- 刷博只读取 `accounts` 表里的 Cookie，不写回、不续签；续签仍由 `cookie_session` 的独立调度负责，避免与签到互相覆盖。
- 每个账号有独立的分页游标（`browse_state`）与去重集合（`browse_posts`），多账号切换不会串数据。
- 「新内容」由 `browse_posts.first_seen` 判断：同一 mid 第二次出现不再标新，但仍会刷新正文与互动数。
- AI 精选必须返回 JSON；解析层只接受样本里真实存在的 mid，模型编造的 ID 会被丢弃，解析失败退回本地排序。
- 评论只生成草稿，不提供发送接口；点赞/收藏可撤销，并按账号 60 次/小时限频、写入 `browse_actions` 审计。
- 所有刷博接口都要求面板登录；微博登录态失效统一返回 409 + 可读提示，不会把面板会话踢下线。
