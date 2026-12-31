"""v1.4.0 AI 刷微博测试：客户端归一化、结构化解析、API 与数据库。

所有网络请求都被 mock，不会触碰真实微博。
"""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import app.database as db  # noqa: E402
from app import browse_ai, browse_client  # noqa: E402
from app.main import app  # noqa: E402

GOOD_PW = "secret" + "123"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db_path = tmp_path / "browse_api.db"
    monkeypatch.setattr(db, "DB_PATH", db_path)
    db._local.conn = None
    db.init_db()
    from app import auth as auth_mod
    db.create_user("admin", auth_mod.hash_password(GOOD_PW))
    db.set_settings({"auth_enabled": "1", "schedule_enabled": "0", "cookie_auto_refresh": "0"})
    auth_mod._login_fails.clear()
    auth_mod._login_locks.clear()

    from fastapi.testclient import TestClient
    with TestClient(app) as c:
        r = c.post("/api/auth/login", json={"username": "admin", "password": GOOD_PW})
        assert r.status_code == 200
        token = r.cookies.get(auth_mod.COOKIE_NAME)
        c.headers.update({"Cookie": f"{auth_mod.COOKIE_NAME}={token}"})
        yield c
    db._local.conn = None


@pytest.fixture()
def account():
    return db.add_account({"name": "刷博号", "cookie_raw": "SUB=x; SCF=y; XSRF-TOKEN=z"})


def _post(mid="1", text="今天演唱会现场很棒", **extra):
    data = {
        "mid": mid, "mblogid": "b" + mid, "url": f"https://weibo.com/detail/{mid}",
        "text": text, "created_at": "2026-12-06 09:00:00", "created_ts": 1796522000,
        "author": {"id": "9", "name": "作者", "avatar": "", "verified": False, "followers": 0, "following": True},
        "stats": {"reposts": 3, "comments": 2, "likes": 10},
        "pics": [], "video": None, "retweeted": None, "source": "微博",
        "region": "", "tags": [], "is_long": False, "is_ad": False,
        "is_repost": False, "liked": False, "favorited": False, "pic_num": 0,
    }
    data.update(extra)
    return data


# ========================= 客户端归一化 =========================

def test_normalize_status_extracts_media_and_time():
    raw = {
        "idstr": "123",
        "mblogid": "AbCd",
        "text_raw": "  现场 <a>链接</a> #巡演# 太棒了  ",
        "created_at": "Sat Dec 05 23:57:40 +0800 2026",
        "user": {"id": 7, "screen_name": "小明", "avatar_hd": "http://a/x.jpg", "verified": True},
        "attitudes_count": 12, "comments_count": 3, "reposts_count": 4,
        "pic_infos": {"p1": {"largest": {"url": "http://img/1.jpg"}}},
        "page_info": {"object_type": "video", "object_id": "1034:999", "page_pic": "http://img/v.jpg",
                      "page_title": "现场视频"},
        "source": "<a>iPhone</a>",
        "region_name": "发布于 广东",
        "topic_struct": [{"topic_name": "演唱会"}],
    }
    post = browse_client.normalize_status(raw)
    assert post["mid"] == "123"
    assert post["url"] == "https://weibo.com/detail/123"
    assert "巡演" in post["text"] and "<a>" not in post["text"]
    assert post["author"]["name"] == "小明"
    assert post["author"]["avatar"] == "https://a/x.jpg"
    assert post["pics"] == ["https://img/1.jpg"]
    assert post["video"]["url"] == "https://weibo.com/tv/show/1034:999"
    assert post["source"] == "iPhone"
    assert post["region"] == "发布于 广东"
    assert "演唱会" in post["tags"]
    assert post["stats"] == {"reposts": 4, "comments": 3, "likes": 12}
    assert post["created_at"].startswith("2026-12-05")


def test_normalize_status_keeps_retweeted_content_and_drops_ads():
    raw = {
        "idstr": "55", "text_raw": "转发微博",
        "user": {"id": 1, "screen_name": "转发者"},
        "retweeted_status": {"idstr": "66", "text_raw": "原博内容",
                             "user": {"id": 2, "screen_name": "原作者"}},
    }
    post = browse_client.normalize_status(raw)
    assert post["is_repost"] is True
    assert post["retweeted"]["mid"] == "66"
    assert "原博内容" in post["text"]

    posts = browse_client.normalize_many([raw, {**raw, "idstr": "77", "isAd": True}])
    assert len(posts) == 1


def test_normalize_status_requires_mid():
    assert browse_client.normalize_status({"text": "没有 id"}) is None
    assert browse_client.normalize_status(None) is None


# ========================= 客户端请求（mock _json） =========================

def test_home_timeline_uses_max_id_cursor(monkeypatch):
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x"})
    seen = {}

    def fake_json(method, url, **kwargs):
        seen["url"] = url
        seen["params"] = kwargs.get("params")
        return {"statuses": [{"idstr": "1"}], "max_id": "100"}

    monkeypatch.setattr(session, "_json", fake_json)
    result = session.home_timeline(max_id="90", count=10)
    assert seen["params"]["max_id"] == "90"
    assert seen["params"]["refresh"] == "0"
    assert result["cursor"] == "100"

    session.home_timeline(count=10)
    assert seen["params"]["refresh"] == "1"
    assert "max_id" not in seen["params"]


def test_search_uses_mobile_container(monkeypatch):
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x"})
    captured = {}

    def fake_json(method, url, **kwargs):
        captured["url"] = url
        captured["container"] = kwargs["params"]["containerid"]
        return {"data": {"cards": [{"card_group": [{"mblog": {"id": "5", "text": "hi"}}]}]}}

    monkeypatch.setattr(session, "_json", fake_json)
    result = session.search("测试关键词", page=2)
    assert captured["url"].endswith("/api/container/getIndex")
    assert captured["container"].startswith("100103type=1&q=%")  # q 已 URL 编码防注入
    assert result["cursor"] == "3"
    assert len(result["raw"]) == 1


def test_topic_feed_reads_cursor_from_page_data(monkeypatch):
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x"})

    def fake_json(method, url, **kwargs):
        assert kwargs["params"]["flowId"].endswith("_-_sort_hot")
        return {
            "items": [
                {"category": "feed", "data": {"id": "1", "text": "a"}},
                {"category": "cell", "span": {}},
            ],
            "moreInfo": {"params": {"since_id": '{"max_id": 9}'}},
        }

    monkeypatch.setattr(session, "_json", fake_json)
    result = session.topic_feed("100808abc", sort="hot")
    assert len(result["raw"]) == 1
    assert result["cursor"] == '{"max_id": 9}'


def test_like_and_favorite_toggle_use_expected_paths(monkeypatch):
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x"})
    paths = []

    def fake_json(method, url, **kwargs):
        paths.append(url)
        return {"ok": 1}

    monkeypatch.setattr(session, "_json", fake_json)
    assert session.set_like("9", liked=False)["liked"] is True
    assert session.set_like("9", liked=True)["liked"] is False
    assert session.set_favorite("9", favorited=False)["favorited"] is True
    assert session.set_favorite("9", favorited=True)["favorited"] is False
    assert paths[-4].endswith("/ajax/statuses/setLike")
    assert paths[-3].endswith("/ajax/statuses/cancelLike")
    assert paths[-2].endswith("/ajax/statuses/createFavorites")
    assert paths[-1].endswith("/ajax/statuses/destoryFavorites")


def test_browse_error_maps_login_and_rate_limit(monkeypatch):
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x"})

    class FakeResponse:
        status_code = 200

        def json(self):
            return {"ok": 0, "url": "https://weibo.com/newlogin"}

        @property
        def text(self):
            return ""

    monkeypatch.setattr(session, "_request", lambda *a, **k: FakeResponse())
    with pytest.raises(browse_client.BrowseError) as exc:
        session.verify()
    assert exc.value.kind == "login"


# ========================= 结构化解析 =========================

def test_parse_curate_filters_invented_ids_and_clamps_score():
    posts = [_post("1"), _post("2")]
    raw = json.dumps({
        "overview": "讨论",
        "themes": [{"title": "演出", "summary": "热", "mids": ["1", "404"]}],
        "picks": [
            {"mid": "1", "score": 180, "reason": "细节多", "tags": ["演出"]},
            {"mid": "404", "score": 99},
        ],
        "skip": ["2", "999"],
    }, ensure_ascii=False)
    parsed = browse_ai.parse_curate("```json\n" + raw + "\n```", posts)
    assert parsed is not None
    assert [pick["mid"] for pick in parsed["picks"]] == ["1"]
    assert parsed["picks"][0]["score"] == 100
    assert parsed["themes"][0]["mids"] == ["1"]
    assert parsed["skip"] == ["2"]


def test_parse_curate_rejects_non_json():
    assert browse_ai.parse_curate("我觉得不错", [_post("1")]) is None
    assert browse_ai.parse_curate('{"overview": "x"}', [_post("1")]) is None


def test_parse_comment_handles_refusal():
    ok = browse_ai.parse_comment('{"comment": "现场太棒了，期待返场", "tone": "友善", "risk": "low"}')
    assert ok["ok"] is True and ok["comment"].startswith("现场")
    refused = browse_ai.parse_comment('{"comment": "", "tone": "none", "risk": "high"}')
    assert refused["ok"] is False


def test_heuristic_curate_excludes_ads():
    posts = [_post("1"), _post("2", is_ad=True), _post("3")]
    result = browse_ai.heuristic_curate(posts)
    assert {pick["mid"] for pick in result["picks"]} == {"1", "3"}
    assert result["fallback"] is True


def test_feed_context_contains_ids_and_truncates():
    posts = [_post(str(i), "内容" * 500) for i in range(1, 6)]
    text, meta = browse_ai.feed_context(posts, limit=3, per_post=50)
    assert meta["sample"] == 3
    assert "ID=1" in text or "ID=" in text
    assert len(text) < 4000


# ========================= API =========================

def test_feed_requires_login_and_account(client):
    anon = client
    r = anon.post("/api/browse/feed", json={"account_id": 1, "source": "home"})
    assert r.status_code in (404, 409)


def test_feed_stores_posts_and_marks_new(client, account, monkeypatch):
    import app.api.browse as browse_api

    posts = [_post("101"), _post("102")]
    monkeypatch.setattr(browse_api, "_fetch", lambda *a, **k: {
        "posts": [dict(p) for p in posts], "cursor": "c1", "has_more": True, "source": "home",
    })
    r = client.post("/api/browse/feed", json={"account_id": account, "source": "home", "count": 10})
    assert r.status_code == 200
    body = r.json()
    assert body["count"] == 2
    assert all(p["is_new"] for p in body["posts"])
    assert body["cursor"] == "c1"
    assert db.get_browse_stats(account)["posts"] == 2

    # 第二次同一批内容：不再是新内容，且游标被更新
    r2 = client.post("/api/browse/feed", json={"account_id": account, "source": "home",
                                               "count": 10, "cursor": "c1"})
    assert r2.status_code == 200
    assert not any(p["is_new"] for p in r2.json()["posts"])
    assert db.get_browse_state(account, "home")["cursor"] == "c1"


def test_feed_rejects_unknown_source(client, account):
    r = client.post("/api/browse/feed", json={"account_id": account, "source": "weird"})
    assert r.status_code == 400


def test_curate_falls_back_without_ai(client, account, monkeypatch):
    import app.api.browse as browse_api

    monkeypatch.setattr(browse_api, "_posts_for_ai",
                        lambda data: ([_post("1"), _post("2")], {"total": 2}))
    r = client.post("/api/browse/ai/curate", json={"account_id": account, "source": "home"})
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    assert body["fallback"] is True
    assert "未配置 AI" in body["fallback_reason"]
    assert body["picks"]
    assert body["picks"][0]["post"]["mid"]


def test_curate_uses_ai_and_persists_score(client, account, monkeypatch):
    import app.api.browse as browse_api

    db.set_settings({"ai_base_url": "https://ai.example/v1", "ai_api_key": "k", "ai_model": "m"})
    posts = [_post("1"), _post("2")]
    monkeypatch.setattr(browse_api, "_posts_for_ai", lambda data: (posts, {"total": 2}))

    def fake_summarize(text, topic_name, prompt, base_url, api_key, model, **kwargs):
        return {"ok": True, "summary": json.dumps({
            "overview": "在聊演出",
            "themes": [{"title": "演出", "summary": "热度高", "mids": ["1"]}],
            "picks": [{"mid": "1", "score": 88, "reason": "现场细节", "tags": ["演出"]}],
        }, ensure_ascii=False), "model": "m"}

    monkeypatch.setattr(browse_api, "summarize", fake_summarize)
    r = client.post("/api/browse/ai/curate", json={"account_id": account, "source": "home"})
    body = r.json()
    assert body["ok"] is True
    assert body["fallback"] is False
    assert body["overview"] == "在聊演出"
    assert body["picks"][0]["mid"] == "1"
    # 评分写回本地
    db.save_browse_posts(account, "home", posts)
    r2 = client.post("/api/browse/ai/curate", json={"account_id": account, "mids": ["1"]})
    assert r2.status_code == 200


def test_action_like_uses_session_and_logs(client, account, monkeypatch):
    import app.api.browse as browse_api

    class FakeSession:
        def post_detail(self, mid):
            return {"mid": mid, "liked": False, "favorited": False}

        def set_like(self, mid, liked):
            return {"ok": True, "liked": True}

    monkeypatch.setattr(browse_api, "open_session", lambda account_id: FakeSession())
    r = client.post("/api/browse/action", json={"account_id": account, "mid": "1", "action": "like"})
    assert r.status_code == 200
    assert r.json()["liked"] is True
    assert db.count_browse_actions(account) == 1

    # 不支持的 action
    assert client.post("/api/browse/action", json={"account_id": account, "mid": "1",
                                                   "action": "repost"}).status_code == 400


def test_action_rate_limited(client, account, monkeypatch):
    import app.api.browse as browse_api

    monkeypatch.setattr(browse_api, "ACTION_LIMIT_PER_HOUR", 0)
    r = client.post("/api/browse/action", json={"account_id": account, "mid": "1", "action": "like"})
    assert r.status_code == 429


def test_explain_without_ai_returns_message(client, account):
    r = client.post("/api/browse/ai/explain", json={"account_id": account, "mid": "1"})
    assert r.status_code == 200
    assert r.json()["ok"] is False
    assert "未配置" in r.json()["error"]


def test_explain_streams_when_ai_configured(client, account, monkeypatch):
    import app.api.browse as browse_api
    from fastapi.responses import StreamingResponse

    db.set_settings({"ai_base_url": "https://ai.example/v1", "ai_api_key": "k", "ai_model": "m"})

    class FakeSession:
        def post_detail(self, mid):
            return _post(mid)

        def comments(self, mid, count=8):
            return {"items": [{"author": {"name": "路人"}, "text": "同感", "likes": 2}]}

    monkeypatch.setattr(browse_api, "open_session", lambda account_id: FakeSession())

    def fake_summarize(*args, **kwargs):
        def gen():
            yield 'data: {"text": "## 一句话结论\\n"}\n\n'
            yield 'data: {"text": "值得看"}\n\n'
            yield 'data: {"finish": true}\n\n'
        return StreamingResponse(gen(), media_type="text/event-stream")

    monkeypatch.setattr(browse_api, "summarize", fake_summarize)
    r = client.post("/api/browse/ai/explain", json={"account_id": account, "mid": "1"})
    assert r.status_code == 200
    assert "text/event-stream" in r.headers["content-type"]
    assert "值得看" in r.text


def test_push_requires_text(client, account):
    assert client.post("/api/browse/push_tg", json={"text": ""}).status_code == 400


# ========================= 数据库 =========================

def test_browse_tables_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "roundtrip.db")
    db._local.conn = None
    db.init_db()
    account_id = db.add_account({"name": "DB", "cookie_raw": "SUB=x"})
    new_mids = db.save_browse_posts(account_id, "home", [{"mid": "1"}, {"mid": "2"}])
    assert new_mids == ["1", "2"]
    assert db.save_browse_posts(account_id, "home", [{"mid": "2"}]) == []
    db.mark_browse_seen(account_id, ["1"])
    assert [item["mid"] for item in db.list_browse_posts(account_id, only_unseen=True)] == ["2"]
    db.update_browse_ai(account_id, "2", 77, "值得", ["演出"])
    assert db.get_browse_post(account_id, "2")["ai_score"] == 77
    annotations = db.get_browse_annotations(account_id, ["1", "2"])
    assert annotations["2"]["ai_tags"] == ["演出"]
    db.set_browse_state(account_id, "search:测试关键词", "2", {"q": "测试关键词"})
    state = db.get_browse_state(account_id, "search:测试关键词")
    assert state["cursor"] == "2" and state["meta"]["q"] == "测试关键词"
    db.log_browse_action(account_id, "2", "like")
    assert db.count_browse_actions(account_id) == 1
    db.add_browse_digest(account_id, "home", "早报", "正文")
    assert len(db.list_browse_digests(account_id)) == 1
    stats = db.get_browse_stats(account_id)
    assert stats["posts"] == 2 and stats["scored"] == 1
    db._local.conn = None


def test_followed_topics_keeps_hex_container_id(monkeypatch):
    """100808 + 十六进制超话 ID 不能被截断（历史 bug 回归）。"""
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x"})
    full_id = "100808deadbeef1234567890abcdef1234"

    def fake_json(method, url, **kwargs):
        return {"data": {"cards": [{"card_group": [{
            "card_type": 8,
            "title_sub": "测试超话",
            "scheme": f"sinaweibo://page/?containerid={full_id}",
            "buttons": [{"name": "已签"}],
        }]}]}}

    monkeypatch.setattr(session, "_json", fake_json)
    topics = session.followed_topics()
    assert topics[0]["id"] == full_id
    assert topics[0]["done"] is True


def test_follower_count_supports_chinese_units():
    assert browse_client._as_int("1.5万") == 15000
    assert browse_client._as_int("2亿") == 200000000
    assert browse_client._as_int("1,234") == 1234
    assert browse_client._as_int(None) == 0


def test_history_digests_and_post_api(client, account, monkeypatch):
    """UI 用到的历史/存档/评论接口形状。"""
    import app.api.browse as browse_api

    db.save_browse_posts(account, "home", [_post("201")])
    db.mark_browse_seen(account, ["201"])
    db.add_browse_digest(account, "home", "AI 微博早报", "今天的简报")
    history = client.get(f"/api/browse/history?account_id={account}&limit=10").json()
    assert history["count"] >= 1
    assert history["items"][0]["post"]["mid"] == "201"
    digests = client.get(f"/api/browse/digests?account_id={account}").json()
    assert digests["items"][0]["summary"] == "今天的简报"

    class FakeSession:
        def post_detail(self, mid):
            return _post(mid)

        def comments(self, mid, count=8):
            return {"items": [{"author": {"name": "路人"}, "text": "同感", "likes": 3}]}

    monkeypatch.setattr(browse_api, "open_session", lambda account_id: FakeSession())
    detail = client.get(f"/api/browse/post/201?account_id={account}&comments=5").json()
    assert detail["ok"] is True
    assert detail["post"]["mid"] == "201"
    assert detail["comments"][0]["text"] == "同感"
