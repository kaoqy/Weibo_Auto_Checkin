"""微博「在线刷微博」客户端（v1.4.1）。

只做两件事：
1. 用账号已有的 Cookie 读取微博信息流（关注/推荐/热搜/搜索/超话/用户主页/详情/评论）；
2. 提供点赞、收藏这类可撤销的轻量互动。

设计约束：
- 不改动签到与扫码登录链路；Cookie 由 accounts 表提供，本模块只读。
- 每个账号串行访问并按最小间隔限速，避免把账号打出风控。
- 所有返回值都是可 JSON 序列化的归一化结构，前端不需要理解微博原始字段。
"""
from __future__ import annotations

import html
import json
import logging
import re
import threading
import time
from datetime import datetime
from urllib.parse import parse_qs, quote, urlparse

import requests

from . import database
from .weibo_client import _RETRYABLE, _clean_mblog_text, _format_weibo_time, normalize_cookie

log = logging.getLogger("weibo.browse")

BASE_PC = "https://weibo.com"
BASE_M = "https://m.weibo.cn"

PC_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
)

# 每个账号两次请求之间的最小间隔，降低风控概率
_MIN_INTERVAL = 0.35
_pace_lock = threading.Lock()
_last_call: dict[int, float] = {}
_account_locks: dict[int, threading.Lock] = {}
_locks_guard = threading.Lock()


class BrowseError(RuntimeError):
    """浏览链路的可读错误。

    kind:
      login       登录态失效，需要重新扫码
      network     网络/代理失败
      rate_limit  微博风控或访问过于频繁
      parse       响应无法解析（通常是接口改版或被拦截）
      api         微博接口返回业务错误
      config      账号或参数不合法
    """

    def __init__(self, message: str, kind: str = "api", status: int = 0):
        super().__init__(message)
        self.kind = kind
        self.status = status


def account_lock(account_id: int) -> threading.Lock:
    with _locks_guard:
        return _account_locks.setdefault(int(account_id), threading.Lock())


def _pace(account_id: int) -> None:
    # 锁内只预订时间槽，锁外 sleep，避免一个账号拖住所有账号
    now = time.monotonic()
    with _pace_lock:
        slot = max(now, _last_call.get(account_id, 0.0) + _MIN_INTERVAL)
        _last_call[account_id] = slot
    wait = slot - now
    if wait > 0:
        time.sleep(wait)


def _as_dict(value) -> dict:
    return value if isinstance(value, dict) else {}


def _as_list(value) -> list:
    return value if isinstance(value, list) else []


def _as_bool(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes")
    return bool(value)


def _clamp_page(page) -> int:
    try:
        return max(1, min(int(page or 1), 1000))
    except (TypeError, ValueError):
        return 1


def _clamp_count(count, default: int = 20, maximum: int = 50) -> int:
    try:
        return max(1, min(int(count or default), maximum))
    except (TypeError, ValueError):
        return default


def _valid_id(value, label: str) -> str:
    text = str(value or "").strip()
    if not re.fullmatch(r"\d{1,25}", text):
        raise BrowseError(f"{label}不合法", "config")
    return text


def _safe_url(value) -> str:
    text = str(value or "").strip()
    if text.startswith("http://"):
        text = "https://" + text[7:]
    if not text.startswith("https://"):
        return ""
    try:
        parsed = urlparse(text)
    except ValueError:
        return ""
    return text if parsed.netloc else ""


def _as_int(value) -> int:
    if isinstance(value, bool):
        return int(value)
    text = str(value or "").strip().replace(",", "")
    try:
        return max(0, int(text))
    except (TypeError, ValueError):
        pass
    # 微博常把粉丝数写成「1.5万」「2亿」
    match = re.search(r"(\d+(?:\.\d+)?)\s*([万亿])?", text)
    if not match:
        return 0
    number = float(match.group(1))
    unit = match.group(2)
    if unit == "万":
        number *= 10000
    elif unit == "亿":
        number *= 100000000
    return max(0, int(number))


def _strip_html(value: str) -> str:
    text = re.sub(r"<br\s*/?>", "\n", str(value or ""), flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    return re.sub(r"[ \t]+", " ", html.unescape(text)).strip()


def _image_url(pic_info: dict) -> str:
    for key in ("largest", "original", "large", "mw2000", "bmiddle", "thumbnail"):
        value = pic_info.get(key)
        if isinstance(value, str) and value.startswith(("http://", "https://")):
            return value.replace("http://", "https://", 1)
        if isinstance(value, dict) and str(value.get("url", "")).startswith(("http://", "https://")):
            return str(value["url"]).replace("http://", "https://", 1)
    return ""


def _pics(status: dict, limit: int = 9) -> list[str]:
    urls: list[str] = []
    infos = status.get("pic_infos")
    if isinstance(infos, dict):
        ordered_ids = [str(x) for x in (status.get("pic_ids") or []) if str(x) in infos]
        ordered = [infos[k] for k in ordered_ids] + [v for k, v in infos.items() if k not in ordered_ids]
        for info in ordered:
            if isinstance(info, dict):
                url = _image_url(info)
                if url:
                    urls.append(url)
    if not urls:
        for pic_id in status.get("pic_ids") or []:
            if isinstance(pic_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", pic_id):
                urls.append(f"https://wx1.sinaimg.cn/large/{pic_id}.jpg")
    # 去重并限制数量
    return list(dict.fromkeys(urls))[:limit]


def _video(status: dict) -> dict | None:
    page = status.get("page_info") or {}
    if not isinstance(page, dict):
        return None
    if page.get("object_type") != "video" and page.get("type") not in ("11", 11):
        return None
    cover = _safe_url(page.get("page_pic") or page.get("pic_info") or "")
    object_id = str(page.get("object_id") or "")
    url = _safe_url(page.get("page_url") or "")
    if not url and re.fullmatch(r"[A-Za-z0-9:_-]{1,80}", object_id):
        url = f"https://weibo.com/tv/show/{object_id}"
    if not url:
        mid = str(status.get("idstr") or status.get("id") or "")
        url = f"https://weibo.com/detail/{mid}" if mid.isdigit() else "https://weibo.com/"
    media = page.get("media_info") if isinstance(page.get("media_info"), dict) else {}
    return {
        "cover": cover,
        "url": url,
        "title": _strip_html(str(page.get("page_title") or media.get("name") or ""))[:80],
        "duration": _as_int(media.get("duration") or 0),
    }


def _created_ts(raw: str) -> int:
    value = str(raw or "")
    try:
        return int(datetime.strptime(value, "%a %b %d %H:%M:%S %z %Y").timestamp())
    except ValueError:
        pass
    try:
        return int(datetime.strptime(value, "%Y-%m-%d %H:%M:%S").timestamp())
    except ValueError:
        return 0


def _author(user: dict) -> dict:
    user = user if isinstance(user, dict) else {}
    avatar = (
        user.get("avatar_hd")
        or user.get("avatar_large")
        or user.get("profile_image_url")
        or ""
    )
    uid = str(user.get("idstr") or user.get("id") or "")
    return {
        "id": uid if uid.isdigit() else "",
        "name": str(user.get("screen_name") or "").strip()[:80],
        "avatar": _safe_url(avatar),
        "verified": _as_bool(user.get("verified")),
        "followers": _as_int(user.get("followers_count") or user.get("followers_count_str")),
        "following": _as_bool(user.get("following")),
    }


def _tags(text: str, status: dict, limit: int = 6) -> list[str]:
    names = re.findall(r"#([^#\n]{1,40})#", text or "")
    topics = status.get("topic_struct")
    if isinstance(topics, list):
        for item in topics:
            if isinstance(item, dict):
                name = str(item.get("topic_name") or item.get("title") or "").strip()
                if name:
                    names.append(name)
    cleaned = []
    for name in names:
        text = re.sub(r"\[超话\]$", "", str(name).strip()).strip()
        if text:
            cleaned.append(text)
    return list(dict.fromkeys(cleaned))[:limit]


def normalize_status(raw: dict, *, long_text: str = "") -> dict | None:
    """把微博 status 归一化成前端与 AI 都能直接使用的结构。"""
    if not isinstance(raw, dict):
        return None
    mid = str(raw.get("idstr") or raw.get("mid") or raw.get("id") or "")
    if not mid.isdigit():
        return None
    text = _clean_mblog_text(raw.get("text_raw") or raw.get("text") or long_text or "")
    if long_text and len(long_text) > len(text):
        text = _clean_mblog_text(long_text)
    if not text:
        text = _clean_mblog_text(raw.get("longTextContent") or "")

    retweeted = None
    rt_raw = raw.get("retweeted_status")
    if isinstance(rt_raw, dict) and (rt_raw.get("idstr") or rt_raw.get("id")):
        rt_text = _clean_mblog_text(rt_raw.get("text_raw") or rt_raw.get("text") or "")
        if not rt_text:
            rt_text = _clean_mblog_text(rt_raw.get("longTextContent") or "")
        rt_author = _author(rt_raw.get("user") or {})
        rt_mid = str(rt_raw.get("idstr") or rt_raw.get("id") or "")
        retweeted = {
            "mid": rt_mid if rt_mid.isdigit() else "",
            "text": rt_text,
            "author": {"id": rt_author["id"], "name": rt_author["name"], "avatar": rt_author["avatar"]},
            "pics": _pics(rt_raw, limit=3),
            "url": f"https://weibo.com/detail/{rt_mid}" if rt_mid.isdigit() else "",
        }
        # 主贴只剩「转发微博」这类噪声时，用原博内容补足语义
        if (not text or text in ("转发微博", "Repost", "轉發微博", "分享微博")
                or text.startswith("//@")):
            prefix = f"//@{rt_author['name']}: " if rt_author["name"] else ""
            text = f"{prefix}{rt_text}".strip()

    created_raw = str(raw.get("created_at") or "")
    return {
        "mid": mid,
        "mblogid": str(raw.get("mblogid") or ""),
        "url": f"https://weibo.com/detail/{mid}",
        "text": text,
        "created_at": _format_weibo_time(created_raw),
        "created_ts": _created_ts(created_raw),
        "author": _author(raw.get("user") or {}),
        "stats": {
            "reposts": _as_int(raw.get("reposts_count")),
            "comments": _as_int(raw.get("comments_count")),
            "likes": _as_int(raw.get("attitudes_count")),
        },
        "pics": _pics(raw),
        "video": _video(raw),
        "retweeted": retweeted,
        "source": _strip_html(str(raw.get("source") or ""))[:40],
        "region": str(raw.get("region_name") or "")[:40],
        "tags": _tags(text, raw),
        "is_long": _as_bool(raw.get("isLongText")),
        "is_ad": _as_bool(raw.get("isAd")),
        "is_repost": bool(retweeted),
        "liked": _as_int(raw.get("attitudes_status")) == 1,
        "favorited": _as_bool(raw.get("favorited")),
        "pic_num": _as_int(raw.get("pic_num")),
    }


def engagement(post: dict) -> int:
    stats = post.get("stats") or {}
    return _as_int(stats.get("reposts")) * 3 + _as_int(stats.get("comments")) * 2 + _as_int(stats.get("likes"))


class BrowseSession:
    """单账号的微博浏览会话（requests.Session 封装）。"""

    def __init__(self, account: dict, *, timeout: tuple[float, float] = (10, 25)):
        self.account = account
        self.account_id = int(account.get("id") or 0)
        self.cookie = normalize_cookie(account.get("cookie") or account.get("cookie_raw") or "")
        self.timeout = timeout
        self.session = requests.Session()
        ck = self.cookie
        self.xsrf = ck.get("XSRF-TOKEN") or ck.get("X-CSRF-TOKEN") or ""
        self.session.headers.update({
            "User-Agent": PC_UA,
            "Referer": "https://weibo.com/",
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "X-Requested-With": "XMLHttpRequest",
            "client-version": "v1.1.262",
            "server-version": "v1.1.262",
            "x-xsrf-token": self.xsrf,
        })
        proxy = str(account.get("proxy") or "").strip()
        if proxy and not proxy.startswith(("socks5://", "socks5h://")):
            raise BrowseError("该账号代理协议不受刷博支持（仅 SOCKS5），请在账号设置中更换", "config")
        self.proxies = {"http": proxy, "https": proxy} if proxy else None

    # ---------- 底层请求 ----------

    def _request(self, method: str, url: str, *, params: dict | None = None,
                 data: dict | None = None, mobile: bool = False,
                 referer: str = "https://weibo.com/") -> requests.Response:
        if not self.cookie:
            raise BrowseError("该账号没有可用的 Cookie，请先扫码登录", "login")
        if method.upper() != "GET" and not self.xsrf:
            raise BrowseError("该账号 Cookie 缺少 XSRF-TOKEN，无法互动，请重新扫码登录", "login")
        _pace(self.account_id)
        headers = {"Referer": referer}
        if mobile:
            headers["User-Agent"] = MOBILE_UA
        kwargs = {
            "params": params,
            "headers": headers,
            "timeout": self.timeout,
            "cookies": self.cookie,
        }
        if self.proxies:
            kwargs["proxies"] = self.proxies
        if data is not None:
            kwargs["data"] = data
        last_error: Exception | None = None
        for attempt in range(2):
            try:
                response = self.session.request(method, url, **kwargs)
                if response.status_code in (403, 418, 429):
                    raise BrowseError(
                        "微博拒绝了本次请求（可能触发风控），请稍后再试或更换代理节点",
                        "rate_limit", response.status_code,
                    )
                if response.status_code >= 500 and method.upper() == "GET" and attempt == 0:
                    time.sleep(0.6)
                    continue
                if response.status_code >= 500:
                    raise BrowseError(f"微博服务异常（HTTP {response.status_code}），请稍后重试", "network", response.status_code)
                if response.status_code in (401,):
                    raise BrowseError("登录态已失效，请重新扫码登录", "login", response.status_code)
                return response
            except BrowseError:
                raise
            except _RETRYABLE as exc:
                last_error = exc
                # 写操作（点赞/收藏）不自动重试：超时可能已在服务端生效，
                # 重试会把「已成功」误报成失败或触发风控。
                if attempt == 0 and method.upper() == "GET":
                    time.sleep(0.6)
                    continue
                if method.upper() != "GET":
                    raise BrowseError("操作结果未确认，请刷新查看当前状态", "network") from exc
                raise BrowseError(f"网络请求失败（{type(exc).__name__}），请检查代理或稍后重试", "network") from exc
        raise BrowseError("网络请求失败，请检查代理或稍后重试", "network")

    def _json(self, method: str, url: str, *, params: dict | None = None,
              data: dict | None = None, mobile: bool = False,
              referer: str = "https://weibo.com/", empty_ok: bool = False) -> dict:
        response = self._request(method, url, params=params, data=data,
                                 mobile=mobile, referer=referer)
        try:
            payload = response.json()
        except ValueError as exc:
            snippet = _strip_html(response.text or "")[:80]
            hint = "，可能登录态失效或被风控拦截" if response.status_code in (401, 403) else ""
            raise BrowseError(f"微博返回了非 JSON 数据（HTTP {response.status_code}）{hint}：{snippet}", "parse") from exc
        if not isinstance(payload, dict):
            raise BrowseError("微博返回的数据结构异常", "parse")
        ok = payload.get("ok")
        redirect = str(payload.get("url") or "")
        if ok in (0, "0", False) and redirect and any(
                k in redirect for k in ("login", "passport", "signin")):
            raise BrowseError("登录态已失效，请重新扫码登录", "login")
        if ok in (-100, "-100"):
            raise BrowseError("登录态已失效，请重新扫码登录", "login")
        if ok in (0, "0", False):
            message = str(payload.get("msg") or payload.get("message") or "微博接口返回失败")
            # v1.4.1：收藏/点赞等列表为空时微博用 ok=0 表达，按空列表处理而非报错
            if empty_ok and (str(payload.get("errno") or "") == "100011"
                             or any(k in message for k in ("还没有内容", "暂无数据", "没有内容", "暂无"))):
                return payload
            errno = str(payload.get("errno") or "")
            if errno in ("-100", "100001", "100002"):
                raise BrowseError("登录态已失效，请重新扫码登录", "login")
            if any(k in message for k in ("登录", "未登录", "账号异常", "需要验证", "验证码")):
                # 验证码/验证类更接近风控，但对用户动作都是重新扫码确认
                raise BrowseError("登录态需要重新确认，请重新扫码登录", "login")
            if any(k in message for k in ("登录", "未登录", "账号异常")):
                raise BrowseError("登录态已失效，请重新扫码登录", "login")
            if any(k in message for k in ("频繁", "稍后再试", "风控", "验证码", "访问受限")):
                raise BrowseError(message, "rate_limit")
            raise BrowseError(message, "api")
        return payload

    # ---------- 读取 ----------

    def verify(self) -> dict:
        payload = self._json("GET", f"{BASE_M}/api/config", mobile=True,
                             referer="https://m.weibo.cn/")
        data = payload.get("data") or {}
        if not data.get("login"):
            raise BrowseError("登录态已失效，请重新扫码登录", "login")
        return {"uid": str(data.get("uid") or ""), "st": str(data.get("st") or "")}

    def home_timeline(self, *, max_id: str = "", count: int = 20, unread: bool = False) -> dict:
        count = _clamp_count(count)
        max_id = str(max_id or "")[:64]
        params = {"list_id": "1000", "count": str(count), "refresh": "0"}
        if unread and not max_id:
            url = f"{BASE_PC}/ajax/feed/unreadfriendstimeline"
            params = {"list_id": "1000", "refresh": "1"}
        else:
            url = f"{BASE_PC}/ajax/feed/friendstimeline"
            params["refresh"] = "1" if not max_id else "0"
            if max_id:
                params["max_id"] = str(max_id)
        payload = self._json("GET", url, params=params)
        statuses = payload.get("statuses") or []
        cursor = str(payload.get("max_id") or "")
        return {
            "raw": statuses if isinstance(statuses, list) else [],
            "cursor": cursor,
            "has_more": bool(cursor and cursor != max_id and statuses),
        }

    def recommend(self, *, max_id: str = "", count: int = 20) -> dict:
        count = _clamp_count(count)
        max_id = str(max_id or "")[:64]
        payload = self._json("GET", f"{BASE_PC}/ajax/feed/hottimeline", params={
            "since_id": "0",
            "refresh": "0",
            "group_id": "102803",
            "containerid": "102803",
            "max_id": str(max_id or "0") if not max_id else str(max_id),
            "refresh_type": "1",
            "count": str(count),
        })
        statuses = payload.get("statuses") or []
        cursor = str(payload.get("max_id") or "")
        return {
            "raw": statuses if isinstance(statuses, list) else [],
            "cursor": cursor,
            "has_more": bool(cursor and cursor != max_id and statuses),
        }

    def hot_search(self) -> dict:
        payload = self._json("GET", f"{BASE_PC}/ajax/side/hotSearch")
        data = _as_dict(payload.get("data"))
        items = []
        for index, item in enumerate(_as_list(data.get("realtime")), start=1):
            if not isinstance(item, dict) or not item.get("word"):
                continue
            if item.get("is_ad") or item.get("ranks"):
                continue
            items.append({
                "word": str(item.get("word"))[:80],
                "rank": _as_int(item.get("realpos") or item.get("rank") or index),
                "heat": _as_int(item.get("num")),
                "label": str(item.get("label_name") or ""),
                "scheme": str(item.get("word_scheme") or f"#{item.get('word')}#"),
            })
        gov = data.get("hotgov") if isinstance(data.get("hotgov"), dict) else None
        return {
            "items": items,
            "gov": {"word": str(gov.get("word") or ""), "mid": str(gov.get("mid") or "")} if gov else None,
        }

    def search(self, query: str, *, page: int = 1, count: int = 20) -> dict:
        query = (query or "").strip()[:100]
        if not query:
            raise BrowseError("搜索关键词不能为空", "config")
        page = _clamp_page(page)
        count = _clamp_count(count)
        payload = self._json(
            "GET", f"{BASE_M}/api/container/getIndex", mobile=True,
            referer="https://m.weibo.cn/",
            params={
                "containerid": f"100103type=1&q={quote(query, safe='')}",
                "page": str(max(1, page)),
            },
        )
        statuses = []
        _collect_mblogs(_as_dict(payload.get("data")), statuses)
        # count 只是期望值：返回整页避免截断丢帖，has_more 以原始条数判断
        return {
            "raw": statuses[:50],
            "cursor": str(page + 1),
            "has_more": len(statuses) >= 10,
        }

    def topic_feed(self, container_id: str, *, cursor: str = "", sort: str = "time",
                   count: int = 20) -> dict:
        container_id = (container_id or "").strip()
        if not re.fullmatch(r"[0-9A-Za-z_-]{1,80}", container_id):
            raise BrowseError("超话 ID 不合法", "config")
        count = _clamp_count(count)
        cursor = str(cursor or "")[:500]
        if container_id.startswith("100808"):
            flow_id = container_id
        else:
            flow_id = f"100808{container_id}"
        flow_id = f"{flow_id}_-_sort_{'hot' if sort == 'hot' else 'time'}"
        params = {"flowId": flow_id, "vtype": 1}
        if cursor:
            params["since_id"] = cursor
        payload = self._json(
            "GET", f"{BASE_PC}/ajax_proxy/chaohua/page", params=params,
            referer=f"https://weibo.com/p/{flow_id.split('_-_')[0]}",
        )
        statuses = []
        for item in payload.get("items") or []:
            if isinstance(item, dict) and item.get("category") == "feed":
                data = item.get("data")
                if isinstance(data, dict):
                    statuses.append(data)
        more = payload.get("moreInfo") if isinstance(payload.get("moreInfo"), dict) else {}
        next_cursor = ""
        page_data = more.get("params") if isinstance(more.get("params"), dict) else {}
        if page_data.get("since_id"):
            next_cursor = json.dumps(page_data["since_id"], ensure_ascii=False) if not isinstance(page_data["since_id"], str) else page_data["since_id"]
        return {
            "raw": statuses[:50],
            "cursor": next_cursor,
            "has_more": bool(next_cursor and next_cursor != cursor and statuses),
        }

    def user_posts(self, uid: str, *, page: int = 1, count: int = 20) -> dict:
        uid = _valid_id(uid, "用户 UID")
        page = _clamp_page(page)
        count = _clamp_count(count)
        payload = self._json("GET", f"{BASE_PC}/ajax/statuses/mymblog",
                             params={"uid": uid, "page": str(max(1, page)), "feature": "0"})
        data = _as_dict(payload.get("data"))
        statuses = _as_list(data.get("list"))
        return {
            "raw": statuses[:50],
            "cursor": str(page + 1),
            # 上游每页条数不可控：有帖子就允许继续翻，空页/全重复由前端终止
            "has_more": bool(statuses),
        }

    def post_detail(self, mid: str) -> dict:
        mid = _valid_id(mid, "微博 ID")
        payload = self._json("GET", f"{BASE_PC}/ajax/statuses/show", params={"id": mid})
        long_text = ""
        if payload.get("isLongText"):
            try:
                extra = self._json("GET", f"{BASE_PC}/ajax/statuses/longtext", params={"id": mid})
                long_text = str(_as_dict(extra.get("data")).get("longTextContent") or "")
            except BrowseError:
                long_text = ""
        post = normalize_status(payload, long_text=long_text)
        if not post:
            raise BrowseError("没有找到这条微博，可能已被删除", "api")
        return post

    def comments(self, mid: str, *, max_id: str = "", count: int = 20) -> dict:
        mid = _valid_id(mid, "微博 ID")
        count = _clamp_count(count)
        params = {
            "id": mid,
            "is_reload": 1,
            "is_show_bulletin": 2,
            "count": count,
            "fetch_level": 0,
            "locale": "zh-CN",
        }
        if max_id:
            params["max_id"] = str(max_id)
        payload = self._json("GET", f"{BASE_PC}/ajax/statuses/buildComments", params=params)
        items = []
        seen_comments: set[str] = set()
        for row in _as_list(payload.get("data")):
            if not isinstance(row, dict):
                continue
            cid = str(row.get("idstr") or row.get("id") or "")
            if cid and cid in seen_comments:
                continue
            seen_comments.add(cid)
            user = _author(row.get("user") or {})
            items.append({
                "id": str(row.get("idstr") or row.get("id") or ""),
                "text": _strip_html(row.get("text_raw") or row.get("text") or ""),
                "created_at": _format_weibo_time(str(row.get("created_at") or "")),
                "author": {"id": user["id"], "name": user["name"], "avatar": user["avatar"]},
                "likes": _as_int(row.get("like_counts")),
                "floor": _as_int(row.get("floor_number")),
            })
        return {
            "items": items,
            "total": _as_int(payload.get("total_number")),
            "cursor": str(payload.get("max_id") or ""),
            "has_more": bool(payload.get("max_id")),
        }

    def followed_topics(self) -> list[dict]:
        """当前账号关注超话（用于超话信息流选择器）。"""
        payload = self._json(
            "GET", f"{BASE_M}/api/container/getIndex", mobile=True,
            referer="https://m.weibo.cn/",
            params={"containerid": "100803_-_followsuper"},
        )
        data = payload.get("data") or {}
        topics: list[dict] = []
        seen: set[str] = set()
        for card in data.get("cards") or []:
            if not isinstance(card, dict):
                continue
            for item in (card.get("card_group") or [card]):
                if not isinstance(item, dict) or str(item.get("card_type")) != "8":
                    continue
                name = str(item.get("title_sub") or "").strip()
                scheme = str(item.get("scheme") or "")
                container = (parse_qs(urlparse(scheme).query).get("containerid") or [""])[0]
                match = re.search(r"100808[0-9A-Za-z]+", container)
                topic_id = match.group() if match else ""
                if not name or not topic_id or topic_id in seen:
                    continue
                seen.add(topic_id)
                buttons = item.get("buttons") or []
                done = bool(buttons) and str((buttons[0] or {}).get("name") or "") in (
                    "已签", "已簽", "已签到", "已簽到",
                )
                topics.append({
                    "id": topic_id,
                    "name": name,
                    "done": done,
                    "avatar": _safe_url(item.get("pic") or item.get("icon") or ""),
                })
        return topics

    def profile(self, uid: str = "") -> dict:
        uid = _valid_id(uid, "用户 UID") if str(uid or "").strip() else ""
        params = {"uid": uid} if uid else {}
        payload = self._json("GET", f"{BASE_PC}/ajax/profile/info", params=params or None)
        user = (payload.get("data") or {}).get("user") or {}
        if not user:
            raise BrowseError("未找到该用户", "api")
        author = _author(user)
        return {
            **author,
            "description": _strip_html(user.get("description") or ""),
            "statuses": _as_int(user.get("statuses_count")),
            "followers": _as_int(user.get("followers_count") or user.get("followers_count_str")),
            "urank": _as_int(user.get("urank")),
        }

    # ---------- v1.4.1 账号中心 / 消息中心（m.weibo.cn，只读） ----------

    def _container(self, containerid: str, *, page: int = 1, empty_ok: bool = False) -> dict:
        params: dict = {"containerid": containerid}
        if page and int(page) > 1:
            params["page"] = str(int(page))
        payload = self._json(
            "GET", f"{BASE_M}/api/container/getIndex", mobile=True,
            referer="https://m.weibo.cn/", params=params, empty_ok=empty_ok,
        )
        data = payload.get("data")
        return data if isinstance(data, dict) else {}

    def me_profile(self) -> dict:
        """当前账号资料：/api/config 取 uid，再读 100505{uid} 的 userInfo。"""
        uid = self.verify().get("uid") or str(self.account.get("weibo_uid") or "")
        if not uid:
            raise BrowseError("无法确认当前账号 UID，请重新扫码登录", "login")
        data = self._container(f"100505{uid}")
        user = _as_dict(data.get("userInfo"))
        if not user:
            raise BrowseError("未取到账号资料，登录态可能已失效", "login")
        return normalize_profile(user)

    def social_list(self, kind: str, *, uid: str = "", page: int = 1) -> dict:
        """关注 / 粉丝列表。

        注意移动端命名反直觉（2026-12-31 实测）：231051_-_followers_-_{uid}
        是「我关注的人」，231051_-_fans_-_{uid} 才是粉丝。
        """
        kind = (kind or "").strip().lower()
        if kind not in ("following", "fans"):
            raise BrowseError("不支持的列表类型", "config")
        target = (_valid_id(uid, "用户 UID") if str(uid or "").strip()
                  else self.verify().get("uid") or "")
        if not target:
            raise BrowseError("缺少用户 UID", "config")
        suffix = "followers" if kind == "following" else "fans"
        data = self._container(f"231051_-_{suffix}_-_{target}", page=page, empty_ok=True)
        users = collect_user_cards(data)
        total = _as_int(_as_dict(data.get("cardlistInfo")).get("total"))
        return {
            "kind": kind, "uid": target, "users": users, "total": total or len(users),
            "page": _clamp_page(page), "has_more": len(users) >= 10 and (not total or _clamp_page(page) * len(users) < total),
        }

    def search_users(self, query: str, *, page: int = 1) -> dict:
        """按关键词找用户（100103type=3）。"""
        query = (query or "").strip()[:60]
        if not query:
            raise BrowseError("搜索关键词不能为空", "config")
        data = self._container(f"100103type=3&q={quote(query, safe='')}", page=page, empty_ok=True)
        users = collect_user_cards(data)
        total = _as_int(_as_dict(data.get("cardlistInfo")).get("total"))
        return {
            "kind": "search", "q": query, "users": users, "total": total,
            "page": _clamp_page(page), "has_more": bool(users) and (not total or _clamp_page(page) * max(len(users), 1) < total),
        }

    def messages(self, kind: str, *, page: int = 1) -> dict:
        """消息中心（只读）：@我 / 收到的评论 / 收到的赞 / 私信会话列表。

        实测结构：data 为数组，空时为布尔 false；收到的赞为空时
        ok=0 + errno=100011「暂无数据」，统一按空列表返回。不发送、不标记已读。
        """
        paths = {
            "mentions": "/message/mentionsAt",
            "comments": "/message/cmt",
            "likes": "/message/attitude",
            "dm": "/message/msglist",
        }
        kind = (kind or "").strip().lower()
        if kind not in paths:
            raise BrowseError("不支持的消息类型", "config")
        page = _clamp_page(page)
        payload = self._json(
            "GET", f"{BASE_M}{paths[kind]}", mobile=True,
            referer="https://m.weibo.cn/message/",
            params={"page": str(page)} if page > 1 else None, empty_ok=True,
        )
        raw = payload.get("data")
        raw_items = raw if isinstance(raw, list) else []
        items = [normalize_message_item(row, kind) for row in raw_items]
        items = [item for item in items if item]
        return {
            "kind": kind, "items": items, "count": len(items), "page": page,
            "has_more": len(raw_items) >= 10,
            "unread": sum(_as_int(item.get("unread")) for item in items),
        }

    def favorites(self, *, page: int = 1) -> dict:
        """我的收藏（230259{uid}）；为空时微博返回 ok=0「这里还没有内容」。"""
        uid = self.verify().get("uid") or str(self.account.get("weibo_uid") or "")
        if not uid:
            raise BrowseError("无法确认当前账号 UID，请重新扫码登录", "login")
        page = _clamp_page(page)
        data = self._container(f"230259{uid}", page=page, empty_ok=True)
        raw: list = []
        _collect_mblogs(data, raw)
        posts = normalize_many(raw, limit=30)
        for post in posts:
            post["favorited"] = True
        return {"posts": posts, "count": len(posts), "page": page, "has_more": len(raw) >= 10}

    # ---------- 轻量互动 ----------

    def set_like(self, mid: str, liked: bool) -> dict:
        mid = _valid_id(mid, "微博 ID")
        action = "cancelLike" if liked else "setLike"
        payload = self._json("POST", f"{BASE_PC}/ajax/statuses/{action}",
                             data={"id": str(mid)}, referer=f"https://weibo.com/detail/{mid}")
        return {"ok": True, "liked": not liked, "raw_ok": payload.get("ok")}

    def set_favorite(self, mid: str, favorited: bool) -> dict:
        mid = _valid_id(mid, "微博 ID")
        action = "destoryFavorites" if favorited else "createFavorites"
        payload = self._json("POST", f"{BASE_PC}/ajax/statuses/{action}",
                             data={"id": str(mid)}, referer=f"https://weibo.com/detail/{mid}")
        return {"ok": True, "favorited": not favorited, "raw_ok": payload.get("ok")}


def normalize_profile(user: dict) -> dict:
    """移动端 userInfo / user 卡片归一化（资料、关注/粉丝、找用户共用）。"""
    user = user if isinstance(user, dict) else {}
    author = _author(user)
    return {
        **author,
        "description": _strip_html(user.get("description") or user.get("desc1") or ""),
        "following_count": _as_int(user.get("follow_count")),
        "followers": _as_int(user.get("followers_count") or user.get("followers_count_str")),
        "statuses": _as_int(user.get("statuses_count")),
        "follow_me": _as_bool(user.get("follow_me")),
        "verified_reason": _strip_html(user.get("verified_reason") or "")[:60],
        "url": f"https://weibo.com/u/{author['id']}" if author["id"] else "",
    }


def collect_user_cards(data: dict) -> list[dict]:
    """从容器 cards 结构里递归收集用户卡片（去重、限深、限量）。"""
    users: list[dict] = []
    seen: set[str] = set()
    stack: list[tuple] = [(data, 0)]
    nodes = 0
    while stack and nodes < 5000 and len(users) < 100:
        node, depth = stack.pop()
        nodes += 1
        if depth > 12:
            continue
        if isinstance(node, dict):
            user = node.get("user")
            if isinstance(user, dict) and (user.get("id") or user.get("idstr")):
                profile = normalize_profile(user)
                if profile["id"] and profile["id"] not in seen:
                    seen.add(profile["id"])
                    users.append(profile)
            stack.extend((v, depth + 1) for v in reversed(list(node.values())))
        elif isinstance(node, list):
            stack.extend((v, depth + 1) for v in reversed(node))
    return users


def normalize_message_item(row, kind: str = "") -> dict | None:
    """消息中心单条归一化；容错提取发起人、正文、关联微博与未读数。"""
    if not isinstance(row, dict):
        return None
    user = row.get("user") if isinstance(row.get("user"), dict) else {}
    status = None
    for key in ("status", "mblog", "target_status", "comment_status"):
        if isinstance(row.get(key), dict):
            status = row[key]
            break
    post = normalize_status(status) if status else None
    if not user and post:
        user = (status or {}).get("user") or {}
    author = _author(user)
    text = _strip_html(row.get("text_raw") or row.get("text") or row.get("content") or "")
    if not text and post:
        text = post["text"]
    scheme = str(row.get("scheme") or "")
    url = post["url"] if post else _safe_url(scheme)
    if not author["name"] and not text and not post:
        return None
    return {
        "kind": kind,
        "id": str(row.get("idstr") or row.get("id") or (post or {}).get("mid") or ""),
        "author": {"id": author["id"], "name": author["name"], "avatar": author["avatar"],
                   "verified": author["verified"]},
        "text": text[:500],
        "created_at": _format_weibo_time(str(row.get("created_at") or "")),
        "mid": (post or {}).get("mid", ""),
        "post_text": (post or {}).get("text", "")[:200],
        "url": url,
        "unread": _as_int(row.get("unread")),
    }


def _collect_mblogs(node, out: list) -> None:
    """从容器结构里收集 mblog（迭代、限深、限量，防深层嵌套打崩）。"""
    stack: list[tuple] = [(node, 0)]
    nodes = 0
    while stack and nodes < 5000 and len(out) < 100:
        current, depth = stack.pop()
        nodes += 1
        if depth > 12:
            continue
        if isinstance(current, dict):
            mblog = current.get("mblog")
            if isinstance(mblog, dict) and (mblog.get("id") or mblog.get("mid") or mblog.get("idstr")):
                out.append(mblog)
                continue
            stack.extend((v, depth + 1) for v in reversed(list(current.values())))
        elif isinstance(current, list):
            stack.extend((v, depth + 1) for v in reversed(current))


def normalize_many(raw_list: list, limit: int = 30) -> list[dict]:
    posts = []
    seen = set()
    for raw in raw_list or []:
        post = normalize_status(raw)
        if not post or post["mid"] in seen or post["is_ad"]:
            continue
        seen.add(post["mid"])
        posts.append(post)
        if len(posts) >= limit:
            break
    return posts




def open_session(account_id: int) -> BrowseSession:
    """按账号 ID 创建会话；账号不存在或 Cookie 为空时给出可读错误。"""
    account = database.get_account(int(account_id)) if account_id else None
    if not account:
        raise BrowseError("账号不存在", "config")
    if not (account.get("cookie") or account.get("cookie_raw")):
        raise BrowseError("该账号还没有 Cookie，请先扫码登录", "login")
    return BrowseSession(account)
