"""v1.4.1 消息中心 / 账号中心测试：全部 mock，不触碰真实微博。"""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import app.database as db  # noqa: E402
from app import browse_client  # noqa: E402
from app.main import app  # noqa: E402

GOOD_PW = "secret" + "123"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "center.db")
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
    return db.add_account({"name": "中心号", "cookie_raw": "SUB=x; XSRF-TOKEN=y"})


def _session(monkeypatch, handler):
    session = browse_client.BrowseSession({"id": 1, "cookie": "SUB=x"})
    monkeypatch.setattr(session, "_json", handler)
    return session


def _user_card(uid, name):
    return {"card_type": 10, "user": {
        "id": uid, "screen_name": name, "avatar_hd": "http://a/x.jpg",
        "description": "简介", "follow_count": 3, "followers_count": "1.5万",
        "statuses_count": 9, "following": True, "follow_me": False, "verified": True,
    }}


def test_me_profile_uses_config_uid_and_container(monkeypatch):
    seen = []

    def fake(method, url, **kwargs):
        seen.append((url, kwargs.get("params")))
        if url.endswith("/api/config"):
            return {"ok": 1, "data": {"login": True, "uid": "42", "st": "s"}}
        return {"ok": 1, "data": {"userInfo": {
            "id": 42, "screen_name": "我", "follow_count": 8,
            "followers_count": "1", "statuses_count": 0, "description": "hi",
        }}}

    profile = _session(monkeypatch, fake).me_profile()
    assert profile["id"] == "42" and profile["following_count"] == 8
    assert seen[1][1] == {"containerid": "10050542"}


def test_social_list_container_mapping_and_dedupe(monkeypatch):
    # 移动端命名反直觉：following -> 231051_-_followers，fans -> 231051_-_fans
    cases = {"following": "231051_-_followers_-_42", "fans": "231051_-_fans_-_42"}
    for kind, expected in cases.items():
        seen = {}

        def fake(method, url, **kwargs):
            if url.endswith("/api/config"):
                return {"ok": 1, "data": {"login": True, "uid": "42", "st": "s"}}
            seen.update(kwargs.get("params") or {})
            return {"ok": 1, "data": {
                "cardlistInfo": {"total": 2},
                "cards": [{"card_type": 11, "card_group": [_user_card(7, "甲"), _user_card(7, "甲"), _user_card(8, "乙")]}],
            }}

        result = _session(monkeypatch, fake).social_list(kind)
        assert seen["containerid"] == expected
        assert [u["name"] for u in result["users"]] == ["甲", "乙"]
        assert result["users"][0]["followers"] == 15000


def test_search_users_and_empty_query(monkeypatch):
    def fake(method, url, **kwargs):
        assert kwargs["params"]["containerid"].startswith("100103type=3&q=%")
        return {"ok": 1, "data": {"cardlistInfo": {"total": 500},
                "cards": [{"card_type": 11, "card_group": [_user_card(9, "微博小秘书")]}]}}

    result = _session(monkeypatch, fake).search_users("微博")
    assert result["users"][0]["name"] == "微博小秘书" and result["total"] == 500
    with pytest.raises(browse_client.BrowseError):
        _session(monkeypatch, fake).search_users("  ")


def test_messages_empty_variants_and_dm_unread(monkeypatch):
    payloads = {
        "/message/mentionsAt": {"ok": 1, "data": False},
        "/message/cmt": {"ok": 1, "data": False},
        "/message/attitude": {"ok": 0, "errno": 100011, "msg": "暂无数据"},
        "/message/msglist": {"ok": 1, "data": [
            {"user": {"id": 5, "screen_name": "朋友"}, "text": "在吗",
             "created_at": "Thu Dec 31 10:00:00 +0800 2026", "unread": 2, "scheme": "https://m.weibo.cn/message"},
        ]},
    }

    def fake(method, url, **kwargs):
        for suffix, payload in payloads.items():
            if url.endswith(suffix):
                return payload
        raise AssertionError(url)

    session = _session(monkeypatch, fake)
    for kind in ("mentions", "comments", "likes"):
        result = session.messages(kind)
        assert result["items"] == [] and result["count"] == 0
    dm = session.messages("dm")
    assert dm["unread"] == 2 and dm["items"][0]["author"]["name"] == "朋友"
    with pytest.raises(browse_client.BrowseError):
        session.messages("nope")


def test_favorites_empty_and_posts(monkeypatch):
    def fake_empty(method, url, **kwargs):
        if url.endswith("/api/config"):
            return {"ok": 1, "data": {"login": True, "uid": "42", "st": "s"}}
        return {"ok": 0, "msg": "这里还没有内容", "data": {"cards": []}}

    assert _session(monkeypatch, fake_empty).favorites()["posts"] == []

    def fake_posts(method, url, **kwargs):
        if url.endswith("/api/config"):
            return {"ok": 1, "data": {"login": True, "uid": "42", "st": "s"}}
        assert kwargs["params"]["containerid"] == "23025942"
        return {"ok": 1, "data": {"cards": [{"card_type": 9, "mblog": {
            "idstr": "99", "text_raw": "收藏的一条",
            "user": {"id": 3, "screen_name": "作者"},
        }}]}}

    result = _session(monkeypatch, fake_posts).favorites()
    assert result["posts"][0]["mid"] == "99" and result["posts"][0]["favorited"] is True


def test_center_api_routes(client, account, monkeypatch):
    import app.api.browse as browse_api

    class FakeSession:
        def me_profile(self):
            return {"id": "42", "name": "我", "following_count": 8, "followers": 1, "statuses": 0}

        def social_list(self, kind, uid="", page=1):
            return {"kind": kind, "users": [{"id": "7", "name": "甲"}], "total": 1, "page": page, "has_more": False}

        def search_users(self, q, page=1):
            return {"kind": "search", "q": q, "users": [], "total": 0, "page": page, "has_more": False}

        def messages(self, kind, page=1):
            return {"kind": kind, "items": [], "count": 0, "page": page, "has_more": False, "unread": 0}

        def favorites(self, page=1):
            return {"posts": [], "count": 0, "page": page, "has_more": False}

    monkeypatch.setattr(browse_api, "open_session", lambda account_id: FakeSession())
    assert client.get(f"/api/browse/me?account_id={account}").json()["profile"]["name"] == "我"
    social = client.get(f"/api/browse/social?account_id={account}&kind=fans").json()
    assert social["count"] == 1 and social["kind"] == "fans"
    assert client.get(f"/api/browse/social?account_id={account}&kind=bad").status_code == 400
    assert client.get(f"/api/browse/social?account_id={account}&uid=abc").status_code == 400
    assert client.get(f"/api/browse/messages?account_id={account}&kind=dm").json()["kind"] == "dm"
    assert client.get(f"/api/browse/messages?account_id={account}&kind=bad").status_code == 400
    assert client.get(f"/api/browse/favorites?account_id={account}").json()["count"] == 0
    assert client.get("/api/browse/me?account_id=99999").status_code == 404
