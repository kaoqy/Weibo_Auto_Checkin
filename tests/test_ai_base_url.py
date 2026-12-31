"""AI Base URL 规范化与 404 错误提示回归测试。

背景：旧代码直接拼 f"{base_url}/chat/completions"，只有填 https://host/v1 才对；
填裸域名漏 /v1、填完整 endpoint 重复拼接，都会 404，且错误提示吞掉上游 body。
"""
import pytest
import requests

from app.ai_service import (
    chat_completions_url,
    format_http_error,
    models_url,
    normalize_base_url,
    post_completion,
    summarize,
    upstream_error_detail,
)

KEY = "sk-test-secret-key-1234567890"

# (用户填法, 规范化 base, chat completions URL, models URL)
CASES = [
    ("https://ai.example", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("https://ai.example/", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("https://ai.example/v1", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("https://ai.example/v1/", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("  https://ai.example/v1//  ", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    # 带路径前缀：原样保留，不重复补 /v1
    ("https://ai.example/api/v1", "https://ai.example/api/v1",
     "https://ai.example/api/v1/chat/completions", "https://ai.example/api/v1/models"),
    ("https://ai.example/api/v1/", "https://ai.example/api/v1",
     "https://ai.example/api/v1/chat/completions", "https://ai.example/api/v1/models"),
    ("https://ai.example/compatible-mode/v1", "https://ai.example/compatible-mode/v1",
     "https://ai.example/compatible-mode/v1/chat/completions",
     "https://ai.example/compatible-mode/v1/models"),
    ("https://ai.example/v1beta/openai/", "https://ai.example/v1beta/openai",
     "https://ai.example/v1beta/openai/chat/completions",
     "https://ai.example/v1beta/openai/models"),
    # 完整 endpoint：剥离后缀，不重复拼接
    ("https://ai.example/v1/chat/completions", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("https://ai.example/v1/chat/completions/", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("https://ai.example/api/v1/chat/completions", "https://ai.example/api/v1",
     "https://ai.example/api/v1/chat/completions", "https://ai.example/api/v1/models"),
    # 显式根路径 endpoint：原样尊重，不强行插入 /v1
    ("https://ai.example/chat/completions", "https://ai.example",
     "https://ai.example/chat/completions", "https://ai.example/models"),
    ("https://ai.example/v1/models", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    # 误填重复版本段
    ("https://ai.example/v1/v1", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("https://ai.example/v1/v1/chat/completions", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    # 端口 / 本机 / 内网
    ("http://127.0.0.1:11434", "http://127.0.0.1:11434/v1",
     "http://127.0.0.1:11434/v1/chat/completions", "http://127.0.0.1:11434/v1/models"),
    ("https://ai.example:8443/v1", "https://ai.example:8443/v1",
     "https://ai.example:8443/v1/chat/completions", "https://ai.example:8443/v1/models"),
    # 缺 scheme：公网补 https，本机/内网补 http
    ("ai.example/v1", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("ai.example", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
    ("localhost:1234/v1", "http://localhost:1234/v1",
     "http://localhost:1234/v1/chat/completions", "http://localhost:1234/v1/models"),
    ("192.168.1.10:8000", "http://192.168.1.10:8000/v1",
     "http://192.168.1.10:8000/v1/chat/completions", "http://192.168.1.10:8000/v1/models"),
    # 误粘贴 query/fragment
    ("https://ai.example/v1?foo=bar", "https://ai.example/v1",
     "https://ai.example/v1/chat/completions", "https://ai.example/v1/models"),
]


@pytest.mark.parametrize("raw,base,chat,models", CASES)
def test_normalize_base_url_forms(raw, base, chat, models):
    assert normalize_base_url(raw) == base
    assert chat_completions_url(raw) == chat
    assert models_url(raw) == models
    # 模型列表与实际调用只差后缀，路径前缀必须一致
    assert models_url(raw) == chat_completions_url(raw).replace("/chat/completions", "/models")
    # 对最终 URL 再规范化结果不变（幂等）
    assert chat_completions_url(chat) == chat
    assert models_url(models) == models


def test_normalize_empty():
    assert normalize_base_url("") == ""
    assert normalize_base_url("   ") == ""
    assert chat_completions_url("") == ""
    assert models_url("") == ""


class FakeResponse:
    def __init__(self, status_code=200, payload=None, text="", headers=None):
        self.status_code = status_code
        self._payload = payload
        self.text = text
        self.headers = headers or {"Content-Type": "application/json"}

    def json(self):
        if self._payload is None:
            raise ValueError("not json")
        return self._payload

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code} error", response=self)

    def close(self):
        pass


def _capture_post(monkeypatch, response):
    calls = []

    def fake_post(url, **kwargs):
        calls.append((url, kwargs))
        return response

    monkeypatch.setattr("app.ai_service.requests.post", fake_post)
    return calls


OK_PAYLOAD = {"model": "m", "choices": [{"message": {"content": "总结正文"}}]}


@pytest.mark.parametrize("raw,base,chat,models", CASES)
def test_post_completion_uses_normalized_url_stream_and_not(monkeypatch, raw, base, chat, models):
    calls = _capture_post(monkeypatch, FakeResponse(payload=OK_PAYLOAD))
    post_completion(raw, KEY, {"model": "m", "messages": [], "stream": False})
    post_completion(raw, KEY, {"model": "m", "messages": [], "stream": True})
    assert [url for url, _ in calls] == [chat, chat]
    assert calls[0][1]["headers"]["Authorization"] == f"Bearer {KEY}"


@pytest.mark.parametrize("raw", ["https://ai.example", "https://ai.example/v1/chat/completions",
                                 "https://ai.example/api/v1/"])
def test_summarize_and_push_tg_hit_same_url_as_post_completion(monkeypatch, raw):
    """测试连接（ai_summary->summarize）、实际调用与 TG 推送摘要必须同路径。"""
    calls = _capture_post(monkeypatch, FakeResponse(payload=OK_PAYLOAD))
    result = summarize("帖子", "超话", "总结", raw, KEY, "m")
    assert result["ok"] is True

    from app.api import topics
    settings = {"ai_base_url": raw, "ai_api_key": KEY, "ai_model": "m"}
    monkeypatch.setattr(topics.database, "get_setting",
                        lambda key, default="": settings.get(key, default))
    monkeypatch.setattr("app.notifier.send_telegram", lambda *a, **k: True)
    pushed = topics.push_topic_summary(
        topics.TopicSummaryPushIn(text="帖子", topic_name="超话"), user={})
    assert pushed["ok"] is True

    assert [url for url, _ in calls] == [chat_completions_url(raw)] * 2


def test_404_error_includes_upstream_detail_without_key(monkeypatch):
    body = {"error": {"message": f"model 'nope' not found for key {KEY}",
                      "code": "model_not_found"}}
    _capture_post(monkeypatch, FakeResponse(status_code=404, payload=body))
    result = summarize("帖子", "超话", "总结", "https://ai.example", KEY, "nope")
    assert result["ok"] is False
    error = result["error"]
    assert "HTTP 404" in error
    assert "model 'nope' not found" in error
    assert "model_not_found" in error
    assert "https://ai.example/v1/chat/completions" in error  # 实际请求 URL 可核对
    assert KEY not in error


def test_404_plain_text_and_html_body_truncated_and_redacted():
    long_text = "404 page not found " + "x" * 2000 + f" Bearer {KEY}"
    detail = upstream_error_detail(FakeResponse(status_code=404, text=long_text), KEY)
    assert detail.startswith("404 page not found")
    assert len(detail) <= 300
    assert KEY not in detail

    html = "<html><head><title>404 Not Found</title></head><body>nginx</body></html>"
    detail = upstream_error_detail(FakeResponse(status_code=404, text=html), KEY)
    assert "404 Not Found" in detail and "<" not in detail


def test_error_detail_variants():
    assert upstream_error_detail(
        FakeResponse(payload={"error": "bad model"}), KEY) == "bad model"
    assert upstream_error_detail(
        FakeResponse(payload={"message": "quota exceeded"}), KEY) == "quota exceeded"
    assert upstream_error_detail(FakeResponse(text=""), KEY) == ""


def test_format_http_error_without_body_keeps_hint_and_hides_userinfo():
    message = format_http_error(FakeResponse(status_code=404, text=""), KEY,
                                f"https://user:{KEY}@ai.example/v1/chat/completions")
    assert "HTTP 404" in message
    assert "请检查接口和模型配置" in message
    assert KEY not in message and "user:" not in message


def test_push_tg_404_includes_upstream_detail_without_key(monkeypatch):
    body = {"error": {"message": "model not found", "code": "model_not_found"}}
    _capture_post(monkeypatch, FakeResponse(status_code=404, payload=body))
    from app.api import topics
    settings = {"ai_base_url": "https://ai.example", "ai_api_key": KEY, "ai_model": "m"}
    monkeypatch.setattr(topics.database, "get_setting",
                        lambda key, default="": settings.get(key, default))
    result = topics.push_topic_summary(
        topics.TopicSummaryPushIn(text="帖子", topic_name="超话"), user={})
    assert result["ok"] is False
    assert "HTTP 404" in result["error"]
    assert "model not found" in result["error"]
    assert KEY not in result["error"]
