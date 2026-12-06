"""AI 刷微博 API（v1.4.0）。

信息流读取、AI 精选、单条解读、评论草稿、早报与轻量互动都走这里。
所有入口都要求登录，并且按「账号」维度隔离数据；不改动签到与扫码流程。
"""
from __future__ import annotations

import json
import logging
import time

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from .. import auth, browse_ai, database
from ..ai_service import summarize
from ..browse_client import (
    BrowseError,
    account_lock,
    normalize_many,
    open_session,
)
from ..notifier import send_telegram

log = logging.getLogger("weibo.browseapi")

router = APIRouter(prefix="/api/browse", tags=["browse"])

ACTION_LIMIT_PER_HOUR = 60
HOT_CACHE_SECONDS = 180
_hot_cache: dict[str, tuple[float, dict]] = {}


# ========================= 工具 =========================

def _ai_conf() -> tuple[str, str, str]:
    base = (database.get_setting("ai_base_url", "") or "").strip().rstrip("/")
    key = (database.get_setting("ai_api_key", "") or "").strip()
    model = (database.get_setting("ai_model", "") or "gpt-4o-mini").strip()
    return base, key, model


def _error(exc: BrowseError) -> HTTPException:
    status = {
        "config": 400,
        "login": 409,
        "rate_limit": 429,
        "network": 502,
        "parse": 502,
        "api": 502,
    }.get(exc.kind, 502)
    return HTTPException(status_code=status, detail=str(exc))


def _account(account_id: int) -> dict:
    account = database.get_account(int(account_id or 0))
    if not account:
        raise HTTPException(404, "账号不存在")
    return account


def _source_key(source: str, *, q: str = "", topic_id: str = "", uid: str = "",
                sort: str = "time") -> str:
    """同一账号下不同关键词/超话分别保存游标，避免互相覆盖。"""
    if source == "search":
        return f"search:{q.strip()}"
    if source == "topic":
        return f"topic:{topic_id}:{sort}"
    if source == "user":
        return f"user:{uid}"
    return source


def _fetch(account_id: int, source: str, *, cursor: str = "", count: int = 20,
           q: str = "", topic_id: str = "", uid: str = "", sort: str = "time",
           unread: bool = False) -> dict:
    """读取一个信息源并归一化，不落库。"""
    session = open_session(account_id)
    count = max(1, min(int(count or 20), 50))
    if source == "home":
        result = session.home_timeline(max_id=cursor, count=count, unread=unread)
    elif source == "recommend":
        result = session.recommend(max_id=cursor, count=count)
    elif source == "search":
        page = 1
        try:
            page = max(1, int(cursor or 1))
        except ValueError:
            page = 1
        result = session.search(q, page=page, count=count)
    elif source == "topic":
        result = session.topic_feed(topic_id, cursor=cursor, sort=sort, count=count)
    elif source == "user":
        page = 1
        try:
            page = max(1, int(cursor or 1))
        except ValueError:
            page = 1
        result = session.user_posts(uid, page=page, count=count)
    else:
        raise HTTPException(400, f"不支持的信息源：{source}")
    posts = normalize_many(result.get("raw") or [], limit=count)
    return {
        "posts": posts,
        "cursor": str(result.get("cursor") or ""),
        "has_more": bool(result.get("has_more")),
        "source": source,
    }


def _decorate(posts: list[dict], annotations: dict[str, dict], new_mids: list[str]) -> None:
    """就地补充 AI 评分与「新内容」标记。"""
    fresh = set(new_mids)
    for post in posts:
        info = annotations.get(post["mid"]) or {}
        post["is_new"] = post["mid"] in fresh
        post["ai_score"] = int(info.get("ai_score") or 0)
        post["ai_reason"] = info.get("ai_reason") or ""
        post["ai_tags"] = info.get("ai_tags") or []


def _store_feed(account_id: int, source: str, posts: list[dict], cursor: str,
                meta: dict | None = None) -> None:
    key = _source_key(
        source,
        q=(meta or {}).get("q", ""),
        topic_id=(meta or {}).get("topic_id", ""),
        uid=(meta or {}).get("uid", ""),
        sort=(meta or {}).get("sort", "time"),
    )
    new_mids = database.save_browse_posts(account_id, key, posts)
    if cursor:
        database.set_browse_state(account_id, key, cursor, meta or {})
    annotations = database.get_browse_annotations(account_id, [p["mid"] for p in posts])
    _decorate(posts, annotations, new_mids)
    database.mark_browse_seen(account_id, [p["mid"] for p in posts])


# ========================= 请求模型 =========================

class FeedIn(BaseModel):
    account_id: int
    source: str = "home"
    count: int = 20
    cursor: str = ""
    q: str = ""
    topic_id: str = ""
    uid: str = ""
    sort: str = "time"
    unread: bool = False


class CurateIn(BaseModel):
    account_id: int
    source: str = "home"
    count: int = 30
    q: str = ""
    topic_id: str = ""
    uid: str = ""
    sort: str = "time"
    mids: list[str] = []
    focus: str = ""


class PostIn(BaseModel):
    account_id: int
    mid: str
    comments: int = 8


class CommentIn(BaseModel):
    account_id: int
    mid: str
    tone: str = ""


class DigestIn(BaseModel):
    account_id: int
    source: str = "home"
    count: int = 40
    q: str = ""
    topic_id: str = ""
    uid: str = ""
    sort: str = "time"


class ActionIn(BaseModel):
    account_id: int
    mid: str
    action: str


class PushIn(BaseModel):
    account_id: int = 0
    title: str = "AI 刷微博"
    text: str = ""


# ========================= 基础数据 =========================

@router.get("/hot_search")
def hot_search(account_id: int, refresh: bool = False,
               user=Depends(auth.require_admin)):
    """热搜榜（默认缓存 3 分钟，避免频繁请求）。"""
    cache_key = str(account_id)
    now = time.time()
    cached = _hot_cache.get(cache_key)
    if cached and not refresh and now - cached[0] < HOT_CACHE_SECONDS:
        return {**cached[1], "cached": True}
    try:
        data = open_session(account_id).hot_search()
    except BrowseError as exc:
        raise _error(exc) from exc
    payload = {**data, "fetched_at": database._now(), "cached": False}
    _hot_cache[cache_key] = (now, payload)
    return payload


@router.get("/topics")
def followed_topics(account_id: int, user=Depends(auth.require_admin)):
    """账号关注超话列表，用于超话信息流选择器。"""
    try:
        topics = open_session(account_id).followed_topics()
    except BrowseError as exc:
        raise _error(exc) from exc
    return {"topics": topics, "total": len(topics)}


@router.post("/feed")
def browse_feed(data: FeedIn, user=Depends(auth.require_admin)):
    """读取一页信息流，写入本地去重表，并返回游标。"""
    _account(data.account_id)
    try:
        result = _fetch(
            data.account_id, data.source, cursor=data.cursor, count=data.count,
            q=data.q, topic_id=data.topic_id, uid=data.uid, sort=data.sort,
            unread=data.unread,
        )
    except BrowseError as exc:
        raise _error(exc) from exc
    posts = result["posts"]
    _store_feed(data.account_id, data.source, posts, result["cursor"], {
        "q": data.q, "topic_id": data.topic_id, "uid": data.uid, "sort": data.sort,
    })
    return {
        "ok": True,
        "source": data.source,
        "posts": posts,
        "cursor": result["cursor"],
        "has_more": result["has_more"],
        "count": len(posts),
        "fetched_at": database._now(),
    }


@router.get("/post/{mid}")
def browse_post(mid: str, account_id: int, comments: int = 8,
                user=Depends(auth.require_admin)):
    """单条微博详情 + 评论样本（缓存优先，用于展开原文）。"""
    _account(account_id)
    stored = database.get_browse_post(account_id, mid)
    if stored and not comments:
        return {"ok": True, "post": stored["post"], "comments": [], "cached": True}
    try:
        session = open_session(account_id)
        post = session.post_detail(mid)
        items = session.comments(mid, count=comments).get("items", []) if comments else []
    except BrowseError as exc:
        if stored:
            return {"ok": True, "post": stored["post"], "comments": [],
                    "cached": True, "warning": str(exc)}
        raise _error(exc) from exc
    database.save_browse_posts(account_id, "detail", [post])
    return {"ok": True, "post": post, "comments": items, "cached": False}


@router.get("/history")
def browse_history(account_id: int, limit: int = 30, unseen: bool = False,
                   user=Depends(auth.require_admin)):
    """本账号浏览过的帖子（可按未读筛选）。"""
    _account(account_id)
    items = database.list_browse_posts(account_id, limit=limit, only_unseen=unseen)
    return {"items": items, "count": len(items)}


@router.get("/stats")
def browse_stats(account_id: int, user=Depends(auth.require_admin)):
    _account(account_id)
    return {**database.get_browse_stats(account_id), "account_id": account_id}


@router.get("/digests")
def browse_digests(account_id: int, limit: int = 10, user=Depends(auth.require_admin)):
    _account(account_id)
    return {"items": database.list_browse_digests(account_id, limit=limit)}


# ========================= AI =========================

def _posts_for_ai(data: CurateIn) -> tuple[list[dict], dict]:
    """取 AI 需要的样本：优先用前端已加载的 mid，否则实时抓一页。"""
    if data.mids:
        posts = []
        for mid in data.mids[:50]:
            stored = database.get_browse_post(data.account_id, mid)
            if stored and stored.get("post"):
                posts.append(stored["post"])
        return posts, {"origin": "selection", "total": len(posts)}
    result = _fetch(
        data.account_id, data.source, count=max(10, min(data.count, 50)),
        q=data.q, topic_id=data.topic_id, uid=data.uid, sort=data.sort,
    )
    posts = result["posts"]
    if posts:
        _store_feed(data.account_id, data.source, posts, result["cursor"], {
            "q": data.q, "topic_id": data.topic_id, "uid": data.uid, "sort": data.sort,
        })
    return posts, {"origin": "feed", "total": len(posts), "source": data.source}


@router.post("/ai/curate")
def ai_curate(data: CurateIn, user=Depends(auth.require_admin)):
    """AI 精选：给当前样本打分、聚类，并返回可解释的推荐理由。"""
    _account(data.account_id)
    try:
        posts, meta = _posts_for_ai(data)
    except BrowseError as exc:
        raise _error(exc) from exc
    posts = [post for post in posts if post.get("text") or post.get("pics") or post.get("video")]
    if not posts:
        return {"ok": False, "error": "没有可用于分析的帖子，请先刷新信息流", "picks": []}

    context, ctx_meta = browse_ai.feed_context(posts, limit=30)
    base, key, model = _ai_conf()
    fallback_reason = ""
    result = None
    if base and key:
        system = browse_ai.CURATE_SYSTEM
        if data.focus.strip():
            system += f"\n\n本次额外关注：{data.focus.strip()[:200]}"
        response = summarize(
            context, "微博信息流", system, base, key, model, stream=False,
            user_template="以下是用户微博信息流的样本，请按要求分析：\n\n{text}",
        )
        if isinstance(response, dict) and response.get("ok"):
            result = browse_ai.parse_curate(response.get("summary", ""), posts)
            if not result:
                fallback_reason = "AI 输出无法解析为结构化结果，已退回本地排序"
        elif isinstance(response, dict):
            fallback_reason = response.get("error") or "AI 调用失败，已退回本地排序"
    else:
        fallback_reason = "未配置 AI 接口，当前为本地排序"

    result = result or browse_ai.heuristic_curate(posts)
    if fallback_reason:
        result["fallback_reason"] = fallback_reason
    result["fallback"] = bool(result.get("fallback"))

    by_mid = browse_ai.posts_by_mid(posts)
    is_fallback = bool(result.get("fallback"))
    for pick in result.get("picks", []):
        # 本地热度排序不等于 AI 判断，不写回 ai_score，避免刷新后冒充 AI 评分
        if not is_fallback:
            database.update_browse_ai(data.account_id, pick["mid"], pick["score"],
                                      pick["reason"], pick.get("tags"))
        pick["post"] = by_mid.get(pick["mid"])
    result["picks"] = [pick for pick in result.get("picks", []) if pick.get("post")]

    return {
        "ok": True,
        "overview": result.get("overview", ""),
        "themes": result.get("themes", []),
        "picks": result.get("picks", []),
        "skip": result.get("skip", []),
        "fallback": result.get("fallback", False),
        "fallback_reason": result.get("fallback_reason", ""),
        "model": model,
        "sample": ctx_meta.get("sample", 0),
        "total": meta.get("total", 0),
        "focus": data.focus,
    }


@router.post("/ai/explain")
def ai_explain(data: PostIn, user=Depends(auth.require_admin)):
    """单条微博的 AI 解读（SSE 流式）。"""
    _account(data.account_id)
    base, key, model = _ai_conf()
    if not base or not key:
        return JSONResponse({"ok": False, "error": "未配置 AI 接口，请先到设置里填写 Base URL 与 API Key"},
                            status_code=200)
    try:
        session = open_session(data.account_id)
        post = session.post_detail(data.mid)
        comments = session.comments(data.mid, count=min(max(data.comments, 0), 20)).get("items", []) if data.comments else []
    except BrowseError as exc:
        raise _error(exc) from exc
    context = browse_ai.post_context(post, comments)
    return summarize(
        context, "微博解读", browse_ai.EXPLAIN_SYSTEM, base, key, model, stream=True,
        user_template="请解读下面这条微博（含评论区样本）：\n\n{text}",
    )


@router.post("/ai/comment")
def ai_comment(data: CommentIn, user=Depends(auth.require_admin)):
    """生成一条评论草稿；不会自动发送。"""
    _account(data.account_id)
    base, key, model = _ai_conf()
    if not base or not key:
        return {"ok": False, "error": "未配置 AI 接口，请先到设置里填写 Base URL 与 API Key"}
    try:
        post = open_session(data.account_id).post_detail(data.mid)
    except BrowseError as exc:
        raise _error(exc) from exc
    system = browse_ai.COMMENT_SYSTEM
    if data.tone.strip():
        system += f"\n\n希望的语气：{data.tone.strip()[:20]}"
    response = summarize(
        browse_ai.comment_context(post), "微博评论", system, base, key, model,
        stream=False, user_template="请为下面这条微博写一条评论：\n\n{text}",
    )
    if not isinstance(response, dict) or not response.get("ok"):
        error = response.get("error") if isinstance(response, dict) else "AI 返回异常"
        return {"ok": False, "error": error or "AI 调用失败"}
    parsed = browse_ai.parse_comment(response.get("summary", ""))
    return {**parsed, "mid": data.mid, "model": model}


@router.post("/ai/digest")
def ai_digest(data: DigestIn, user=Depends(auth.require_admin)):
    """AI 早报：抓一页信息流（热搜时附带热榜），流式输出简报。"""
    _account(data.account_id)
    base, key, model = _ai_conf()
    if not base or not key:
        return JSONResponse({"ok": False, "error": "未配置 AI 接口，请先到设置里填写 Base URL 与 API Key"},
                            status_code=200)
    posts: list[dict] = []
    hot_words = None
    try:
        session = open_session(data.account_id)
        if data.source == "hot":
            hot = session.hot_search()
            hot_words = hot.get("items") or []
            posts = _fetch(data.account_id, "recommend", count=data.count)["posts"]
        else:
            posts = _fetch(
                data.account_id, data.source, count=data.count, q=data.q,
                topic_id=data.topic_id, uid=data.uid, sort=data.sort,
            )["posts"]
    except BrowseError as exc:
        raise _error(exc) from exc
    if not posts:
        return JSONResponse({"ok": False, "error": "没有抓到可分析的帖子"}, status_code=200)
    if data.source == "hot":
        hot_words = hot_words or []
    context = browse_ai.digest_context(posts, hot_words)
    response = summarize(
        context, "微博早报", browse_ai.DIGEST_SYSTEM, base, key, model, stream=True,
        user_template="以下是今天的信息流样本，请写一份简报：\n\n{text}",
    )
    if not isinstance(response, StreamingResponse):
        return response
    return StreamingResponse(
        _relay_digest(response, data.account_id, data.source, len(posts), model),
        media_type="text/event-stream", headers=_stream_headers(),
    )


async def _relay_digest(response: StreamingResponse, account_id: int, source: str,
                        sample: int, model: str):
    """原样转发 SSE，并在结束后把正文留存为早报记录。"""
    buffer = ""
    collected: list[str] = []

    async def consume(text: str) -> None:
        nonlocal buffer
        buffer += text
        while "\n\n" in buffer:
            block, buffer = buffer.split("\n\n", 1)
            data = "\n".join(line[5:].strip() for line in block.split("\n")
                             if line.startswith("data:"))
            if not data:
                continue
            try:
                event = json.loads(data)
            except json.JSONDecodeError:
                continue
            if isinstance(event, dict) and event.get("text"):
                collected.append(str(event["text"]))

    async for chunk in response.body_iterator:
        text = chunk.decode("utf-8", "replace") if isinstance(chunk, bytes) else str(chunk)
        await consume(text)
        yield chunk
    await consume("\n\n")
    body = "".join(collected).strip()
    if body:
        await run_in_threadpool(
            database.add_browse_digest, account_id, source, "AI 微博早报", body,
            {"sample": sample, "model": model, "source": source},
        )


def _stream_headers() -> dict:
    return {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


@router.post("/action")
def browse_action(data: ActionIn, user=Depends(auth.require_admin)):
    """点赞 / 收藏（可撤销）。带限频，避免误操作触发风控。"""
    _account(data.account_id)
    action = (data.action or "").strip().lower()
    if action not in ("like", "unlike", "favorite", "unfavorite"):
        raise HTTPException(400, "不支持的互动类型")
    if database.count_browse_actions(data.account_id, minutes=60) >= ACTION_LIMIT_PER_HOUR:
        raise HTTPException(429, "该账号一小时内互动过多，请稍后再试")
    try:
        with account_lock(data.account_id):
            session = open_session(data.account_id)
            post = session.post_detail(data.mid)
            if action in ("like", "unlike"):
                desired = action == "like"
                if bool(post.get("liked")) == desired:
                    return {"ok": True, "action": action, "liked": desired,
                            "message": "状态未变化（已经处理过）"}
                result = session.set_like(data.mid, post.get("liked", False))
                database.update_browse_flags(data.account_id, data.mid, liked=result["liked"])
                database.log_browse_action(data.account_id, data.mid, action, True, "")
                return {"ok": True, "action": action, "liked": result["liked"], "message": "已点赞" if result["liked"] else "已取消点赞"}
            desired = action == "favorite"
            if bool(post.get("favorited")) == desired:
                return {"ok": True, "action": action, "favorited": desired,
                        "message": "状态未变化（已经处理过）"}
            result = session.set_favorite(data.mid, post.get("favorited", False))
            database.update_browse_flags(data.account_id, data.mid, favorited=result["favorited"])
            database.log_browse_action(data.account_id, data.mid, action, True, "")
            return {"ok": True, "action": action, "favorited": result["favorited"],
                    "message": "已收藏" if result["favorited"] else "已取消收藏"}
    except BrowseError as exc:
        database.log_browse_action(data.account_id, data.mid, action, False, str(exc))
        raise _error(exc) from exc


@router.post("/push_tg")
def push_digest(data: PushIn, user=Depends(auth.require_admin)):
    """把 AI 早报/解读推送到 Telegram。"""
    text = (data.text or "").strip()
    if not text:
        raise HTTPException(400, "推送内容为空")
    ok = send_telegram(text[:4000], data.title or "AI 刷微博")
    return {"ok": ok, "message": "已推送" if ok else "推送失败，请检查 TG 配置"}
