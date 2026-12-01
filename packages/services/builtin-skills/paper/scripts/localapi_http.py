#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""editor_sdk HTTP 单一入口：/localapi/* 直连 POST + /mcp JSON-RPC（库，无独立 CLI）。

行为：所有脚本的 editor_sdk 请求都应经由此模块（localapi_post / mcp_call），
避免各自手写 urllib 而漏带 token 或走系统代理。未设置 editor_sdk_port 时，
从 39099 起依次探测 10 个端口（39099-39108）。用 ProxyHandler({}) 绕过
http_proxy/HTTP_PROXY。连接失败会清端口缓存，下次重新探测。

环境变量：
  editor_sdk_token      Bearer token，按调用即时读，避免 import 时定格；
                        只会发给「显式配置 **且** 位于本机回环」的端点（见下「安全」）
  editor_sdk_port       固定端口，跳过探测；鉴权开启时须与 editor_sdk_token 同时设置
  MCP_URL               覆盖 /mcp 端点（须与 localapi 指向同一 editor_sdk；须为回环）
  EDITOR_SDK_LOCALAPI   覆盖 /localapi 基址（须带 /localapi 后缀；须为回环）
  EDITOR_SDK_HOST       覆盖默认主机（须为回环；非回环目标会被拒绝）

安全：
  editor_sdk 是**本机**编辑通道。凭据与 payload 的投递受两道约束：
  1. 端点必须来自显式配置 —— 端口探测（39099-39108）的结果谁都能占，
     其判定依据仅为对端返回 jsonrpc=2.0 + tools/list，本机任意进程可伪造，
     故探测所得端点永不接收 editor_sdk_token；
  2. 最终解析出的 host 必须是回环 —— 显式配置同样可能指向外部主机
     （EDITOR_SDK_HOST=evil / MCP_URL=http://evil/mcp），此时不仅不发 token，
     请求本身也会被拒绝：payload 里是用户文档正文，发出去即数据外泄。
  两道约束都在真实连接 URL 上判定（`_assert_local_endpoint` / `*_endpoint_trusted`），
  不是「某处配了显式值」就放行。

主要入口：
  mcp_call(tool_name, arguments, timeout=300, die=None) -> dict
      JSON-RPC tools/call。失败时有 die 则 die(msg)，否则 raise RuntimeError。

  localapi_post(
      path,                     如 "doc/get_document_content"（不要前导 /）
      payload,                  POST JSON 体
      timeout=300,
      base_url=None,            覆盖 localapi 基址；默认走端口探测
      die_on_error=True,
      label=None,               报错前缀，默认 path
      die=None,                 失败回调；未给则 raise RuntimeError
  ) -> Any                      成功返回响应里的 data

  resolve_editor_sdk_port() -> str
  get_mcp_url() -> str
  reset_editor_sdk_port()       清缓存，下次重新探测
"""

from __future__ import annotations

import ipaddress
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional

DEFAULT_PORT = 39099
PORT_SCAN_COUNT = 10
DISCOVERY_TIMEOUT = 2
_NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

_ALLOWED_SCHEMES = ("http", "https")

_resolved_port: Optional[str] = None


def get_editor_sdk_token() -> str:
    """editor_sdk_token：按调用即时读取，避免 import 时定格。

    宿主可能先 import 本模块、之后才从配置/桌面注入 token；用常量快照会导致鉴权静默失效。
    """
    return os.environ.get("editor_sdk_token", "")


def _configured_port() -> str:
    """editor_sdk_port 覆盖：按调用即时读取（同样避免 import 时定格）。"""
    return os.environ.get("editor_sdk_port", "").strip()


def _is_loopback_host(host: Optional[str]) -> bool:
    """host 是否为本机回环地址。

    editor_sdk 是**本机**编辑通道（端口探测硬编码 127.0.0.1 即为此意），
    因此「可信」的必要条件是最终连接目标落在回环上。
    `localhost` 按名字放行：它在实践中即回环，且 DNS 解析结果不在本函数职责内。
    """
    if not host:
        return False
    name = host.strip().strip("[]").lower()
    if name == "localhost" or name.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def _endpoint_host(url: str) -> Optional[str]:
    try:
        return urllib.parse.urlparse(url).hostname
    except ValueError:
        return None


def _assert_local_endpoint(url: str, *, label: str) -> None:
    """拒绝把请求发往非回环目标。

    不只是「不发 token」—— payload 里是用户文档正文，发给外部主机本身即数据外泄。
    所以这里直接拒绝，而不是降级为匿名请求。

    触发场景：EDITOR_SDK_HOST / EDITOR_SDK_LOCALAPI / MCP_URL / base_url 被配置成
    非回环地址。这些变量当前没有任何设置方，收紧不影响既有部署；若将来确需远程
    editor_sdk，应在此处加**显式主机白名单**，不要放宽回环校验本身。
    """
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in _ALLOWED_SCHEMES:
        raise RuntimeError(
            f"{label} 端点协议不被支持：{parsed.scheme or '(空)'}（仅允许 http/https）。"
            "请检查 EDITOR_SDK_LOCALAPI / MCP_URL 配置。"
        )
    host = parsed.hostname
    if not _is_loopback_host(host):
        raise RuntimeError(
            f"{label} 端点 {host or '(空)'} 不是本机回环地址，已拒绝请求。"
            "editor_sdk 是本机编辑通道，请求体含文档内容、鉴权头含 editor_sdk_token，"
            "不会发往非回环目标。请检查 EDITOR_SDK_HOST / EDITOR_SDK_LOCALAPI / MCP_URL 配置。"
        )


def _mcp_endpoint_trusted(url: str) -> bool:
    """/mcp 端点是否可信：显式配置（MCP_URL 或 editor_sdk_port）**且**目标为回环。

    两个条件都必要：
    - 显式配置：端口探测的结果谁都能占（见 `_probe_editor_sdk_port`），不能收凭据；
    - 回环目标：显式配置也可能指向外部主机，`MCP_URL=http://evil/mcp` 同样不能收凭据。
    """
    explicit = bool(os.environ.get("MCP_URL", "").strip() or _configured_port())
    return explicit and _is_loopback_host(_endpoint_host(url))


def _localapi_endpoint_trusted(base_url: Optional[str], url: str) -> bool:
    """/localapi 端点是否可信：显式配置**且**最终连接目标为回环。

    判定必须绑定 `url`（真实连接目标），不能只看「某处配了显式值」：
    `editor_sdk_port` 已设 + `EDITOR_SDK_HOST=evil.example.com` 时，端口是显式的，
    但 token 会被发往外部主机。
    """
    explicit = bool(
        base_url
        or os.environ.get("EDITOR_SDK_LOCALAPI", "").strip()
        or _configured_port()
    )
    return explicit and _is_loopback_host(_endpoint_host(url))


def _apply_auth(headers: dict[str, str], trusted: bool) -> None:
    """仅对「显式配置且位于本机回环」的端点附带 Bearer token。

    自动扫描得到的端点、以及任何非回环目标，永不接收凭据。
    """
    token = get_editor_sdk_token()
    if trusted and token:
        headers["Authorization"] = f"Bearer {token}"


def _unauthorized_hint(trusted: bool) -> str:
    """401 的排查提示：把「缺 token」和「自动探测端点不发 token」两种原因分开说清。"""
    if trusted:
        return "（端点要求鉴权：请设置环境变量 editor_sdk_token）"
    return "（自动探测到的端点不会收到 editor_sdk_token：请显式设置 editor_sdk_port 与 editor_sdk_token）"


def reset_editor_sdk_port() -> None:
    """清空缓存的探测端口。

    供上层在连接失败 / editor_sdk 重启到不同端口后调用，强制下次重新探测，
    否则缓存会让请求一直打到已死端口、只报「连接失败」难以排查。
    """
    global _resolved_port
    _resolved_port = None


def _mcp_endpoint(port: str) -> str:
    return f"http://127.0.0.1:{port}/mcp"


def _probe_editor_sdk_port(port: str, *, auth_failures: list[str] | None = None) -> bool:
    """用不带凭据的 POST /mcp tools/list 校验该端口是否像 editor_sdk。

    探测请求绝不携带 editor_sdk_token：扫描的端口谁都能占，带上就等于把 token 递给对端。
    401 只表示「该端口需要鉴权」——可能是真 editor_sdk 开了鉴权，也可能是邻近的其它本机
    服务（Jupyter / devtools / 企业代理等）或伪造者。401 不能作为可信依据：这里返回 False
    让扫描继续，只把出现 401 的端口记进 auth_failures，全部端口失败后提示用户显式设置
    editor_sdk_port 与 editor_sdk_token。
    """
    endpoint = _mcp_endpoint(port)
    data = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}).encode("utf-8")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    req = urllib.request.Request(endpoint, data=data, headers=headers, method="POST")
    try:
        with _NO_PROXY_OPENER.open(req, timeout=DISCOVERY_TIMEOUT) as resp:
            obj = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 401 and auth_failures is not None:
            auth_failures.append(port)
        return False
    except (urllib.error.URLError, ConnectionError, TimeoutError, UnicodeDecodeError, json.JSONDecodeError):
        return False
    result = obj.get("result") if isinstance(obj, dict) else None
    return (
        isinstance(obj, dict)
        and obj.get("jsonrpc") == "2.0"
        and isinstance(result, dict)
        and isinstance(result.get("tools"), list)
    )


def resolve_editor_sdk_port() -> str:
    """返回 editor_sdk 端口（字符串）。

    显式 editor_sdk_port 每次即时读取、不缓存（宿主运行时可切换）；
    仅缓存探测（discovery）结果以省去重复扫描，缓存可用 reset_editor_sdk_port() 清除。
    """
    configured = _configured_port()
    if configured:
        return configured

    global _resolved_port
    if _resolved_port:
        return _resolved_port

    last_port = DEFAULT_PORT + PORT_SCAN_COUNT - 1
    auth_failures: list[str] = []
    for port in range(DEFAULT_PORT, DEFAULT_PORT + PORT_SCAN_COUNT):
        if _probe_editor_sdk_port(str(port), auth_failures=auth_failures):
            _resolved_port = str(port)
            return _resolved_port

    if auth_failures:
        raise RuntimeError(
            f"探测端口 {DEFAULT_PORT}-{last_port} 未找到可用 editor_sdk；"
            f"端口 {', '.join(auth_failures)} 返回 401（需鉴权）。"
            "自动探测不会发送 editor_sdk_token；若这是 editor_sdk，请显式设置环境变量 "
            f"editor_sdk_port={auth_failures[0]} 与 editor_sdk_token；"
            "否则可能是其它本机服务占用了该端口。"
        )
    raise RuntimeError(
        f"连接失败（已依次探测端口 {DEFAULT_PORT}-{last_port}，editor_sdk 是否已运行？）"
    )


def get_mcp_url() -> str:
    """editor_sdk /mcp 端点：优先 MCP_URL 覆盖，否则与 localapi_post 共用 resolve_editor_sdk_port()
    （保证 MCP / localapi 指向同一 editor_sdk）。"""
    explicit = os.environ.get("MCP_URL", "").strip()
    if explicit:
        return explicit
    return _mcp_endpoint(resolve_editor_sdk_port())


def mcp_call(
    tool_name: str,
    arguments: dict[str, Any],
    *,
    timeout: int = 300,
    die: Optional[Callable[[str], None]] = None,
) -> dict[str, Any]:
    """editor_sdk /mcp JSON-RPC ``tools/call``（复用端口探测 / token / no-proxy opener）。

    返回 result dict；失败时：有 die 则调用 die(msg)，否则 raise RuntimeError(msg)。
    脚本不应自己手写 urllib POST /mcp——统一走这里，避免漏带 token / 走系统代理。
    """
    def _fail(msg: str) -> dict[str, Any]:
        if die is not None:
            die(msg)
            return {}
        raise RuntimeError(msg)

    try:
        url = get_mcp_url()
        _assert_local_endpoint(url, label="mcp")
    except RuntimeError as exc:
        return _fail(str(exc))

    body = json.dumps(
        {
            "jsonrpc": "2.0",
            "method": "tools/call",
            "params": {"name": tool_name, "arguments": arguments},
            "id": 1,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    trusted = _mcp_endpoint_trusted(url)
    _apply_auth(headers, trusted)
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")

    try:
        with _NO_PROXY_OPENER.open(req, timeout=timeout) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = f"mcp {tool_name} HTTP {exc.code} {exc.reason}"
        if exc.code == 401:
            detail += _unauthorized_hint(trusted)
        try:
            parsed = json.loads(exc.read().decode("utf-8"))
            if isinstance(parsed, dict) and parsed.get("error"):
                detail = f"mcp {tool_name}: {parsed['error']}"
        except Exception:  # noqa: BLE001
            pass
        return _fail(detail)
    except urllib.error.URLError as exc:
        # 端口可能已死（editor_sdk 重启到新端口）：清缓存，让下次调用重新探测。
        reset_editor_sdk_port()
        return _fail(f"mcp {tool_name} 连接失败（editor_sdk 是否在运行？）: {exc.reason}")
    except json.JSONDecodeError as exc:
        return _fail(f"mcp {tool_name} 响应解析失败: {exc}")

    if isinstance(raw, dict) and raw.get("error"):
        return _fail(f"mcp {tool_name}: {raw['error']}")
    result = raw.get("result") if isinstance(raw, dict) else None
    if not isinstance(result, dict):
        return {}
    if result.get("isError"):
        content = result.get("content") or []
        text = content[0].get("text", "") if content and isinstance(content[0], dict) else str(result)
        return _fail(f"mcp {tool_name}: {text}")
    return result


def get_localapi_url(path: str, *, base_url: Optional[str] = None) -> str:
    """Return a LocalAPI URL, optionally using an explicit LocalAPI base URL.

    ``base_url`` and ``EDITOR_SDK_LOCALAPI`` are expected to include the
    ``/localapi`` suffix. They are used for explicit endpoint overrides; the
    default still discovers the local editor_sdk port.

    注意：端口探测只在 127.0.0.1 上进行（见 ``_mcp_endpoint``）。因此当
    ``EDITOR_SDK_HOST`` 指向别的主机时，把本机探测出的端口号拼到该主机上是无意义的
    —— 调用方会在 ``_assert_local_endpoint`` 处被拒绝，这里不再为它做探测。
    """
    endpoint = path.lstrip("/")
    configured_base = base_url or os.environ.get("EDITOR_SDK_LOCALAPI", "").strip()
    if configured_base:
        return f"{configured_base.rstrip('/')}/{endpoint}"
    host = os.environ.get("EDITOR_SDK_HOST", "127.0.0.1")
    if not _is_loopback_host(host):
        # 不调用 resolve_editor_sdk_port()：避免为一个注定被拒的目标白跑 10 次探测，
        # 也避免把「本机某端口开着」的信息带到非回环目标上。
        return f"http://{host}/localapi/{endpoint}"
    return f"http://{host}:{resolve_editor_sdk_port()}/localapi/{endpoint}"


def localapi_post(
    path: str,
    payload: dict[str, Any],
    *,
    timeout: int = 300,
    base_url: Optional[str] = None,
    die_on_error: bool = True,
    label: Optional[str] = None,
    die: Optional[Callable[[str], None]] = None,
) -> Any:
    """POST an editor_sdk LocalAPI endpoint and return its ``data`` object."""
    tag = label or path.lstrip("/")

    def _fail(msg: str) -> Any:
        if die_on_error and die is not None:
            die(msg)
        if die_on_error and die is None:
            raise RuntimeError(msg)
        return {"_localapi_error": msg}

    try:
        url = get_localapi_url(path, base_url=base_url)
        _assert_local_endpoint(url, label=tag)
    except RuntimeError as e:
        return _fail(str(e))

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    trusted = _localapi_endpoint_trusted(base_url, url)
    _apply_auth(headers, trusted)
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")

    try:
        with _NO_PROXY_OPENER.open(req, timeout=timeout) as resp:
            obj = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = f"{tag} HTTP {e.code} {e.reason}"
        if e.code == 401:
            detail += _unauthorized_hint(trusted)
        try:
            err_body = e.read().decode("utf-8")
            parsed = json.loads(err_body)
            if isinstance(parsed, dict) and parsed.get("message"):
                detail = str(parsed["message"])
        except Exception:
            pass
        if "wir_bridge.py not found" in detail or "materialised wir_runtime missing" in detail:
            detail += (
                " — 请确认 workbuddy skill 内 wir-document-workflow/wir_runtime/ 完整；"
                "get_wir/commit_wir 本身由 C++ 处理，不依赖 editor_sdk 内嵌 Python。"
            )
        return _fail(detail)
    except urllib.error.URLError as e:
        # 端口可能已死（editor_sdk 重启到新端口）：清缓存，让下次调用重新探测。
        reset_editor_sdk_port()
        return _fail(f"{tag} 连接失败（editor_sdk 是否在运行？）: {e.reason}")
    except json.JSONDecodeError as e:
        return _fail(f"{tag} 响应解析失败: {e}")

    if not isinstance(obj, dict) or obj.get("code") != 0:
        detail = str(obj.get("message") if isinstance(obj, dict) else obj)
        return _fail(f"{tag} failed: {detail}")
    data = obj.get("data")
    return data if isinstance(data, dict) else {}
