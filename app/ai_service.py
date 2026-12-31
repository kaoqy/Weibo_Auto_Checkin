"""OpenAI-compatible completions with resilient streaming and JSON fallback."""
from __future__ import annotations

import json
import logging
import re
from collections.abc import Iterator
from urllib.parse import urlsplit, urlunsplit

import requests
from fastapi.responses import StreamingResponse

log = logging.getLogger("weibo.ai")

# 用户填的 Base URL 形态五花八门，统一在这里规范化，实际调用、测试连接
# （走 ai_summary -> summarize）与模型列表共用同一套规则，避免一处对一处错：
#   https://host                          -> https://host/v1
#   https://host/v1[/]                    -> https://host/v1
#   https://host/api/v1[/]                -> https://host/api/v1（路径前缀原样保留）
#   https://host/v1/chat/completions[/]   -> https://host/v1（完整 endpoint 剥离后缀）
#   https://host/chat/completions         -> https://host（显式根路径 endpoint 原样尊重）
#   https://host/v1/models                -> https://host/v1
#   https://host/v1/v1                    -> https://host/v1（折叠重复版本段）
#   host/v1、localhost:11434/v1           -> 补 scheme（本机/内网 http，其余 https）
# 规则：裸域名（无路径）默认补 /v1；只要填了路径就视为已带版本/前缀，不再增删，
# 这样既有能用的配置（如 /api、/v1beta/openai）行为不变。
_ENDPOINT_SUFFIXES = ("/chat/completions", "/models")


def _is_local_host(hostname: str) -> bool:
    host = (hostname or "").strip("[]").lower()
    return (
        host in ("localhost", "::1")
        or host.startswith(("127.", "192.168.", "10."))
        or re.match(r"172\.(1[6-9]|2\d|3[01])\.", host) is not None
    )


def normalize_base_url(base_url: str) -> str:
    """把各种填法的 AI Base URL 规范化为版本根（不带尾斜杠、不带 endpoint 后缀）。"""
    raw = str(base_url or "").strip()
    if not raw:
        return ""
    if "://" not in raw:
        authority = raw.split("/", 1)[0].split("@")[-1]
        hostname = authority[1:].split("]", 1)[0] if authority.startswith("[") \
            else authority.split(":", 1)[0]
        raw = ("http://" if _is_local_host(hostname) else "https://") + raw
    parts = urlsplit(raw)
    path = re.sub(r"/{2,}", "/", parts.path or "").rstrip("/")
    had_endpoint = False
    while True:
        lowered = path.lower()
        suffix = next((s for s in _ENDPOINT_SUFFIXES if lowered.endswith(s)), "")
        if not suffix:
            break
        had_endpoint = True
        path = path[: -len(suffix)].rstrip("/")
    # 折叠误填的重复版本段：/v1/v1 -> /v1
    while True:
        match = re.search(r"/(v\d+(?:beta|alpha)?)/\1$", path, re.IGNORECASE)
        if not match:
            break
        path = path[: match.start()] + "/" + match.group(1)
    if not path and not had_endpoint:
        path = "/v1"
    # query/fragment 多为误粘贴，拼路径前必须去掉，否则会拼出 /v1?x=1/chat/...
    return urlunsplit((parts.scheme.lower(), parts.netloc, path, "", ""))


def chat_completions_url(base_url: str) -> str:
    base = normalize_base_url(base_url)
    return f"{base}/chat/completions" if base else ""


def models_url(base_url: str) -> str:
    base = normalize_base_url(base_url)
    return f"{base}/models" if base else ""


def _redact(text: str, api_key: str = "") -> str:
    """错误信息回显前脱敏：不回显 API Key / Bearer token。"""
    if api_key:
        text = text.replace(api_key, "***")
    text = re.sub(r"(?i)\bBearer\s+[A-Za-z0-9._\-~+/=]+", "Bearer ***", text)
    return re.sub(r"\bsk-[A-Za-z0-9_\-]{8,}", "sk-***", text)


def _display_url(url: str) -> str:
    """展示用 URL：去掉 userinfo/query，避免把凭据带进错误提示。"""
    parts = urlsplit(url or "")
    if not parts.netloc:
        return _redact(url or "")
    host = parts.hostname or ""
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    netloc = f"{host}:{parts.port}" if parts.port else host
    return urlunsplit((parts.scheme, netloc, parts.path, "", ""))


def upstream_error_detail(response, api_key: str = "", limit: int = 300) -> str:
    """提取上游错误 body 的关键信息（error.message/code 或纯文本），脱敏并截断。"""
    detail = ""
    payload = None
    json_fn = getattr(response, "json", None)
    if callable(json_fn):
        try:
            payload = json_fn()
        except Exception:
            payload = None
    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            detail = str(error.get("message") or error.get("detail") or "")
            code = error.get("code") or error.get("type")
            if code and str(code) not in detail:
                detail = f"{detail}（{code}）" if detail else str(code)
        elif error:
            detail = str(error)
        if not detail:
            detail = str(payload.get("message") or payload.get("detail") or "")
    if not detail:
        try:
            detail = str(getattr(response, "text", "") or "")
        except Exception:
            detail = ""
        if detail.lstrip().startswith("<"):  # 网关 HTML 错误页只留可读文字
            detail = re.sub(r"<[^>]+>", " ", detail)
    detail = _redact(re.sub(r"\s+", " ", detail).strip(), api_key)
    if len(detail) > limit:
        detail = detail[: limit - 1].rstrip() + "…"
    return detail


def format_http_error(response, api_key: str = "", url: str = "") -> str:
    """统一的 AI HTTP 错误文案：状态码 + 上游真实报错 + 实际请求 URL（脱敏）。"""
    status = getattr(response, "status_code", None) or "未知"
    detail = upstream_error_detail(response, api_key) if response is not None else ""
    message = f"AI 服务返回 HTTP {status}"
    if detail:
        message += f"：{detail}"
    if url:
        message += f"（请求 {_redact(_display_url(url), api_key)}）"
    if not detail:
        message += "，请检查接口和模型配置"
    return message


_THINK_OPEN = re.compile(r"<think(?:ing)?\s*>", re.IGNORECASE)
_THINK_CLOSE = re.compile(r"</think(?:ing)?\s*>", re.IGNORECASE)


def split_think(text: str) -> tuple[str, str]:
    """把正文里内嵌的 <think>…</think> 拆出来，返回 (思考, 正文)。"""
    reasoning: list[str] = []
    body: list[str] = []
    rest = str(text or "")
    while rest:
        open_match = _THINK_OPEN.search(rest)
        if not open_match:
            body.append(rest)
            break
        body.append(rest[: open_match.start()])
        rest = rest[open_match.end():]
        close_match = _THINK_CLOSE.search(rest)
        if not close_match:  # 未闭合：剩余全是思考
            reasoning.append(rest)
            break
        reasoning.append(rest[: close_match.start()])
        rest = rest[close_match.end():]
    return "".join(reasoning), "".join(body)


def _part_text(value) -> str:
    if isinstance(value, list):
        return "".join(
            str(part.get("text") or part.get("thinking") or part.get("reasoning") or "")
            if isinstance(part, dict) else str(part)
            for part in value
        )
    return str(value or "")


def extract_parts(payload: dict, split_inline: bool = True) -> dict:
    """分离正文与思考过程。

    推理模型把思考放在 delta/message 的 reasoning_content（或 reasoning/
    thinking）字段，或以 <think> 标签内嵌在 content 里。旧实现把
    reasoning_content 直接当正文，导致思考内容和答案混在一起无法折叠。
    """
    choices = payload.get("choices") or []
    if not choices:
        reasoning, text = split_think(str(payload.get("output_text") or ""))
        return {"text": text, "reasoning": reasoning}
    choice = choices[0] or {}
    message = choice.get("message") or choice.get("delta") or {}
    reasoning = ""
    for field in ("reasoning_content", "reasoning", "thinking"):
        if message.get(field):
            reasoning = _part_text(message[field])
            break
    content = message.get("content")
    if isinstance(content, list):
        text_parts, think_parts = [], []
        for part in content:
            if isinstance(part, dict) and str(part.get("type") or "").lower() in ("thinking", "reasoning"):
                think_parts.append(str(part.get("thinking") or part.get("text") or ""))
            elif isinstance(part, dict):
                text_parts.append(str(part.get("text") or ""))
            else:
                text_parts.append(str(part))
        content = "".join(text_parts)
        reasoning += "".join(think_parts)
    if not content:
        content = choice.get("text") or ""
    if not split_inline:  # 流式：内嵌标签交给 _ThinkSplitter 跨 chunk 处理
        return {"text": str(content or ""), "reasoning": reasoning}
    inline_reasoning, text = split_think(str(content or ""))
    return {"text": text, "reasoning": reasoning + inline_reasoning}


def extract_content(payload: dict) -> str:
    """只取正文（思考过程不混入）；思考见 extract_parts。"""
    return extract_parts(payload)["text"]


class _ThinkSplitter:
    """流式拆分内嵌 <think> 标签，标签被 chunk 切开时暂存尾部。"""

    _TAGS = ("<think>", "<thinking>", "</think>", "</thinking>")

    def __init__(self):
        self.in_think = False
        self.pending = ""

    def _hold_tail(self, text: str) -> tuple[str, str]:
        # 尾部可能是被切开的标签前缀，先扣下等下一 chunk 拼接确认
        lowered = text.lower()
        for size in range(min(len(text), 11), 0, -1):
            tail = lowered[-size:]
            if any(tag.startswith(tail) and tail != tag for tag in self._TAGS):
                return text[:-size], text[-size:]
        return text, ""

    def feed(self, chunk: str) -> list[tuple[str, str]]:
        text, self.pending = self._hold_tail(self.pending + chunk)
        out: list[tuple[str, str]] = []
        while text:
            match = (_THINK_CLOSE if self.in_think else _THINK_OPEN).search(text)
            if not match:
                out.append(("reasoning" if self.in_think else "text", text))
                break
            if match.start():
                out.append(("reasoning" if self.in_think else "text", text[: match.start()]))
            self.in_think = not self.in_think
            text = text[match.end():]
        return [(kind, value) for kind, value in out if value]

    def flush(self) -> list[tuple[str, str]]:
        if not self.pending:
            return []
        kind = "reasoning" if self.in_think else "text"
        pending, self.pending = self.pending, ""
        return [(kind, pending)]


def iter_sse_data(response) -> Iterator[str]:
    """Parse complete SSE data records across arbitrary chunks and line endings."""
    buffer = ""
    lines: list[str] = []

    def flush():
        nonlocal lines
        if lines:
            data = "\n".join(lines)
            lines = []
            return data
        return ""

    for chunk in response.iter_content(chunk_size=1024):
        if not chunk:
            continue
        buffer += chunk.decode("utf-8", errors="replace") if isinstance(chunk, bytes) else str(chunk)
        buffer = buffer.replace("\r\n", "\n").replace("\r", "\n")
        while "\n" in buffer:
            line, buffer = buffer.split("\n", 1)
            if not line.strip():
                data = flush()
                if data:
                    yield data
            elif line.startswith("data:"):
                # Standard SSE may have multiple data lines. Flush before a new
                # record when the previous one is complete JSON (line-SSE too).
                candidate = line[5:].lstrip()
                if candidate == "[DONE]":
                    data = flush()
                    if data:
                        yield data
                    yield candidate
                    continue
                if lines and candidate.startswith("{"):
                    try:
                        json.loads("\n".join(lines))
                        data = flush()
                        if data:
                            yield data
                    except json.JSONDecodeError:
                        pass
                lines.append(candidate)
            elif line.strip() == "event:meta":
                pass
    if buffer.strip():
        line = buffer.strip()
        if line.startswith("data:"):
            lines.append(line[5:].lstrip())
    data = flush()
    if data:
        yield data


def stream_events(response) -> Iterator[dict]:
    content_type = response.headers.get("Content-Type", "").lower() if getattr(response, "headers", None) else ""
    try:
        if "application/json" in content_type:
            payload = response.json()
            parts = extract_parts(payload)
            if parts["reasoning"]:
                yield {"reasoning": parts["reasoning"]}
            if parts["text"]:
                yield {"text": parts["text"]}
            yield {"finish": True, "model": payload.get("model", "")}
            return
        splitter = _ThinkSplitter()
        data_iter = iter_sse_data(response)
        for data in data_iter:
            if data.strip() == "[DONE]":
                break
            try:
                payload = json.loads(data)
            except json.JSONDecodeError:
                log.warning("忽略无法解析的 AI SSE 数据：%.200s", data)
                continue
            if payload.get("error"):
                for kind, value in splitter.flush():
                    yield {kind: value}
                yield {"error": str(payload["error"].get("message") if isinstance(payload["error"], dict) else payload["error"])}
                return
            parts = extract_parts(payload, split_inline=False)
            if parts["reasoning"]:
                yield {"reasoning": parts["reasoning"]}
            for kind, value in splitter.feed(parts["text"]):
                yield {kind: value}
            choices = payload.get("choices") or []
            if choices and choices[0].get("finish_reason"):
                for kind, value in splitter.flush():
                    yield {kind: value}
                yield {"finish": True, "model": payload.get("model", ""), "usage": payload.get("usage")}
        for kind, value in splitter.flush():
            yield {kind: value}
        yield {"finish": True}
    except (requests.RequestException, ValueError) as exc:
        yield {"error": f"读取 AI 响应失败：{exc}"}
    finally:
        close = getattr(response, "close", None)
        if close:
            close()


def post_completion(base_url: str, api_key: str, payload: dict):
    response = requests.post(
        chat_completions_url(base_url),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json",
                 "Accept": "text/event-stream" if payload.get("stream") else "application/json"},
        json=payload, timeout=(15, 120), stream=bool(payload.get("stream")),
    )
    response.raise_for_status()
    return response


def summarize(text: str, topic_name: str, prompt: str, base_url: str,
              api_key: str, model: str, question: str = "", stream: bool = False,
              user_template: str = ""):
    """Return a result dict, or a StreamingResponse with one event per SSE record."""
    if not base_url or not api_key:
        return {"ok": False, "summary": "", "error": "未配置 AI 总结功能。请在设置中填写 API Base URL 和 API Key。"}
    question = question.strip()
    if question:
        system = f"你是超话内容问答助手。只能依据下面帖子回答，不知道就明确说明。\n\n帖子样本：\n{text[:24000]}"
        user = question
    else:
        system = prompt.replace("{topic_name}", topic_name)
        body = text[:24000]
        if user_template:
            user = user_template.replace("{topic_name}", topic_name).replace("{text}", body)
        else:
            user = f"以下是「{topic_name}」超话的最新帖子内容：\n\n{body}"
    payload = {"model": model, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
               "max_tokens": 1600, "temperature": 0.4, "stream": stream}
    try:
        response = post_completion(base_url, api_key, payload)
        if stream:
            def generate():
                emitted_text = False
                emitted_reasoning = False
                emitted_error = False
                for event in stream_events(response):
                    emitted_text = emitted_text or bool(event.get("text"))
                    emitted_reasoning = emitted_reasoning or bool(event.get("reasoning"))
                    emitted_error = emitted_error or bool(event.get("error"))
                    yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                if not emitted_text and not emitted_error:
                    log.warning("AI 流式响应没有正文 topic=%s model=%s", topic_name, model)
                    message = ("AI 只返回了思考过程，没有正文，请稍后重试或换模型"
                               if emitted_reasoning else "AI 服务没有返回正文，请稍后重试")
                    yield f"data: {json.dumps({'error': message}, ensure_ascii=False)}\n\n"
            return StreamingResponse(generate(), media_type="text/event-stream",
                                     headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
        result = response.json()
        parts = extract_parts(result)
        summary = parts["text"].strip()
        reasoning = parts["reasoning"].strip()
        if not summary:
            error = ("AI 只返回了思考过程，没有正文，请稍后重试或换模型"
                     if reasoning else "AI 服务未返回有效内容，请稍后重试")
            return {"ok": False, "summary": "", "reasoning": reasoning, "error": error}
        return {"ok": True, "summary": summary, "reasoning": reasoning,
                "model": result.get("model", model), "qa_mode": bool(question)}
    except requests.Timeout:
        return {"ok": False, "summary": "", "error": "AI 请求超时，请稍后重试"}
    except requests.HTTPError as exc:
        return {"ok": False, "summary": "",
                "error": format_http_error(exc.response, api_key, chat_completions_url(base_url))}
    except requests.RequestException as exc:
        return {"ok": False, "summary": "", "error": f"AI 网络请求失败：{_redact(str(exc), api_key)}"}
    except (ValueError, TypeError) as exc:
        return {"ok": False, "summary": "", "error": f"AI 响应格式异常：{exc}"}
