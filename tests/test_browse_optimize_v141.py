"""v1.4.1 AI 刷微博全面优化回归测试（mock，不触碰真实微博）。"""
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
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "opt.db")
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
    return db.add_account({"name": "优化号", "cookie_raw": "SUB=x; XSRF-TOKEN=t"})


def _post(mid):
    return {"mid": mid, "text": f"正文{mid}", "author": {"id": "1", "name": "作者"},
            "stats": {"reposts": 1, "comments": 2, "likes": 3}, "pics": [], "tags": []}


def test_normalize_rejects_unsafe_urls_and_bad_ids():
    post = browse_client.normalize_status({
        "idstr": "123", "text": "hi",
        "user": {"id": "abc", "screen_name": "x", "avatar_hd": "javascript:alert(1)"},
        "page_info": {"object_type": "video", "page_url": "javascript:alert(1)",
                      "page_pic": "data:text/html,x", "object_id": "../evil"},
        "pic_ids": ["../../evil", "ok_pic-1"],
        "reposts_count": -5,
    })
    assert post["author"]["id"] == "" and post["author"]["avatar"] == ""
    assert post["video"]["url"].startswith("https://weibo.com/")
    assert post["video"]["cover"] == ""
    assert post["pics"] == ["https://wx1.sinaimg.cn/large/ok_pic-1.jpg"]
    assert post["stats"]["reposts"] == 0
    assert browse_client.normalize_status({"idstr": "x1", "text": "hi"}) is None
    assert browse_client._as_int("-9") == 0


def test_client_validates_ids_and_pagination(monkeypatch):
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x"})
    for fn in (lambda: session.post_detail("1;drop"),
               lambda: session.comments("../1"),
               lambda: session.user_posts("abc"),
               lambda: session.set_like("x", False),
               lambda: session.topic_feed("../../etc")):
        with pytest.raises(browse_client.BrowseError):
            fn()

    monkeypatch.setattr(session, "_json", lambda *a, **k: {
        "ok": 1, "max_id": "same", "statuses": [{"idstr": "1", "text": "a"}]})
    result = session.home_timeline(max_id="same")
    assert result["has_more"] is False  # 游标不前进时结束分页，防无限加载


def test_ai_parse_dedupes_picks_and_sample():
    posts = [_post("1"), _post("1"), _post("2")]
    parsed = browse_ai.parse_curate(
        '{"overview":"o","themes":[{"title":"t","summary":"s","mids":["1","1"]}],'
        '"picks":[{"mid":"1","score":90,"reason":"r","tags":["a","a"]},'
        '{"mid":"1","score":80,"reason":"dup"}], "skip":["2","2"]}', posts)
    assert len(parsed["picks"]) == 1 and parsed["picks"][0]["tags"] == ["a"]
    assert parsed["themes"][0]["mids"] == ["1"] and parsed["skip"] == ["2"]
    _, meta = browse_ai.feed_context(posts)
    assert meta["sample"] == 2
    assert browse_ai.parse_comment('{"comment":"好","tone":"x","risk":"bogus"}')["risk"] == "medium"


def test_feed_param_validation_and_hot_alias(client, account, monkeypatch):
    import app.api.browse as browse_api
    monkeypatch.setattr(browse_api, "_fetch_locked", lambda *a, **k: {
        "posts": [_post("1")], "cursor": "", "has_more": False, "source": k.get("source", "home")})
    assert client.post("/api/browse/feed", json={
        "account_id": account, "source": "search", "q": ""}).status_code == 400
    assert client.post("/api/browse/feed", json={
        "account_id": account, "source": "user", "uid": "abc"}).status_code == 400
    assert client.post("/api/browse/feed", json={
        "account_id": account, "source": "home", "sort": "evil"}).status_code == 400
    r = client.post("/api/browse/feed", json={"account_id": account, "source": "hot"})
    assert r.status_code == 200


def test_post_comments_failure_degrades(client, account, monkeypatch):
    import app.api.browse as browse_api

    class Fake:
        def post_detail(self, mid):
            return _post(mid)

        def comments(self, mid, count=8):
            raise browse_client.BrowseError("评论限流", "rate_limit")

    monkeypatch.setattr(browse_api, "open_session", lambda account_id: Fake())
    r = client.get(f"/api/browse/post/123?account_id={account}&comments=5")
    assert r.status_code == 200
    body = r.json()
    assert body["post"]["mid"] == "123" and body["comments"] == []
    assert "评论读取失败" in body["warning"]
    assert client.get(f"/api/browse/post/abc?account_id={account}").status_code == 400


def test_hot_search_stale_cache_fallback(client, account, monkeypatch):
    import app.api.browse as browse_api
    browse_api._hot_cache.clear()
    browse_api._hot_cache[str(account)] = (0, {
        "items": [{"word": "旧热搜", "rank": 1, "heat": 1}], "gov": None,
        "fetched_at": "2026-01-01 00:00:00", "cached": False})

    class Fake:
        def hot_search(self):
            raise browse_client.BrowseError("风控", "rate_limit")

    monkeypatch.setattr(browse_api, "open_session", lambda account_id: Fake())
    r = client.get(f"/api/browse/hot_search?account_id={account}&refresh=true")
    assert r.status_code == 200
    assert r.json()["items"][0]["word"] == "旧热搜"
    assert "warning" in r.json()
    browse_api._hot_cache.clear()


def test_limits_clamped(client, account):
    db.save_browse_posts(account, "home", [_post(str(i)) for i in range(5)])
    r = client.get(f"/api/browse/history?account_id={account}&limit=99999")
    assert r.status_code == 200 and r.json()["count"] == 5
    r = client.get(f"/api/browse/digests?account_id={account}&limit=-3")
    assert r.status_code == 200


def test_search_query_encoded_and_no_post_retry(monkeypatch):
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x; XSRF-TOKEN=t"})
    captured = {}
    monkeypatch.setattr(session, "_json", lambda m, u, **k: captured.update(k.get("params") or {}) or {"data": {}})
    session.search("a&type=3 #话题#")
    assert "&type=3" not in captured["containerid"] and "%26" in captured["containerid"]
    session._json = browse_client.BrowseSession._json.__get__(session)
    # POST 网络错误不自动重试（防成功报失败）
    calls = {"n": 0}
    def boom(*a, **k):
        calls["n"] += 1
        raise browse_client.requests.ReadTimeout("t")
    monkeypatch.setattr(session.session, "request", boom)
    monkeypatch.setattr(browse_client, "_pace", lambda *_: None)
    try:
        session.set_like("123", False)
        raise AssertionError("should raise")
    except browse_client.BrowseError as exc:
        assert "结果未确认" in str(exc)
    assert calls["n"] == 1


def test_ai_parse_guards():
    assert browse_ai.parse_comment('{"draft":"看 http://x.com","risk":"low"}')["ok"] is False
    assert browse_ai.parse_comment('{"draft":"写得真好","risk":"high"}')["ok"] is False
    assert browse_ai.parse_curate('{"picks":[],"themes":[{"name":"t","mids":["1"]}]}',
                                  [{"mid": "1", "text": "x"}]) is None
    posts = [{"mid": "1", "text": "x", "stats": {"likes": "bad"}, "created_ts": "bad"}]
    assert browse_ai.sample_posts(posts)[0]["mid"] == "1"
