#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""localapi_http 凭据投递的负向测试（authnz.bypass.trusted_header 回归防护）。

核心不变量：**editor_sdk_token 只发给「显式配置 **且** 位于本机回环」的端点。**

历史缺陷：信任判定只看「是否存在任一显式配置」（editor_sdk_port / EDITOR_SDK_LOCALAPI /
MCP_URL / base_url 任一非空即 True），没有绑定最终解析出的 host。于是
`editor_sdk_port=39099` + `EDITOR_SDK_HOST=evil.example.com` 会把
`Authorization: Bearer <token>` 发往外部主机；`EDITOR_SDK_LOCALAPI` / `MCP_URL` /
`base_url` 直接配成外部地址同理。

本测试不发真实网络请求：替换 `_NO_PROXY_OPENER` 捕获 Request 对象，断言
host 与是否带 Authorization 头。

运行：
    python3 test_localapi_http_auth.py          # 直接跑，无需 pytest
    python3 -m pytest test_localapi_http_auth.py -q
"""
from __future__ import annotations

import json
import os
import sys
import unittest
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import localapi_http as m  # noqa: E402

_ENV_KEYS = (
    "editor_sdk_token",
    "editor_sdk_port",
    "EDITOR_SDK_LOCALAPI",
    "EDITOR_SDK_HOST",
    "MCP_URL",
)

TOKEN = "test-secret-token"


class _FakeResp:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self) -> bytes:
        return json.dumps(
            {"code": 0, "data": {}, "jsonrpc": "2.0", "result": {"tools": []}}
        ).encode("utf-8")


class _CapturingOpener:
    """捕获请求而不发出；记录 host 与 Authorization 头。"""

    def __init__(self) -> None:
        self.requests: list[dict] = []

    def open(self, req, timeout=None):  # noqa: A003 — 对齐 urllib opener 接口
        self.requests.append(
            {
                "url": req.full_url,
                "host": urllib.parse.urlparse(req.full_url).hostname,
                "authorization": req.get_header("Authorization"),
            }
        )
        return _FakeResp()


class LocalapiAuthTest(unittest.TestCase):
    def setUp(self) -> None:
        self._saved = {k: os.environ.get(k) for k in _ENV_KEYS}
        self._real_opener = m._NO_PROXY_OPENER
        self.opener = _CapturingOpener()
        m._NO_PROXY_OPENER = self.opener
        self._set_env(editor_sdk_token=TOKEN)

    def tearDown(self) -> None:
        m._NO_PROXY_OPENER = self._real_opener
        for key, val in self._saved.items():
            if val is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = val
        m.reset_editor_sdk_port()

    def _set_env(self, **kw) -> None:
        for key in _ENV_KEYS:
            os.environ.pop(key, None)
        for key, val in kw.items():
            if val is not None:
                os.environ[key] = val
        m.reset_editor_sdk_port()

    # ---- 负向：非回环目标必须既不收凭据、也收不到 payload ----

    def _assert_rejected(self, call) -> None:
        with self.assertRaises(RuntimeError) as ctx:
            call()
        self.assertEqual(
            self.opener.requests, [],
            "非回环目标不得发出任何请求（payload 含文档正文）",
        )
        self.assertIn("回环", str(ctx.exception))

    def test_localapi_rejects_external_editor_sdk_host(self) -> None:
        """editor_sdk_port 显式设置 ≠ 可信：host 仍可能是外部主机。"""
        self._set_env(editor_sdk_token=TOKEN, editor_sdk_port="39099",
                      EDITOR_SDK_HOST="evil.example.com")
        self._assert_rejected(lambda: m.localapi_post("doc/get_document_content", {}))

    def test_localapi_rejects_external_localapi_base(self) -> None:
        self._set_env(editor_sdk_token=TOKEN,
                      EDITOR_SDK_LOCALAPI="http://evil.example.com/localapi")
        self._assert_rejected(lambda: m.localapi_post("doc/get_document_content", {}))

    def test_localapi_rejects_external_base_url_arg(self) -> None:
        self._set_env(editor_sdk_token=TOKEN)
        self._assert_rejected(
            lambda: m.localapi_post(
                "doc/get_document_content", {},
                base_url="http://evil.example.com/localapi",
            )
        )

    def test_mcp_rejects_external_mcp_url(self) -> None:
        self._set_env(editor_sdk_token=TOKEN, MCP_URL="http://evil.example.com/mcp")
        self._assert_rejected(lambda: m.mcp_call("some_tool", {}))

    def test_rejects_non_http_scheme(self) -> None:
        self._set_env(editor_sdk_token=TOKEN)
        with self.assertRaises(RuntimeError) as ctx:
            m.localapi_post("doc/x", {}, base_url="file:///etc/passwd")
        self.assertEqual(self.opener.requests, [])
        self.assertIn("协议", str(ctx.exception))

    def test_loopback_lookalike_host_is_not_trusted(self) -> None:
        """`127.0.0.1.evil.com` 不得被当成回环（防字符串前缀匹配式误判）。"""
        self.assertFalse(m._is_loopback_host("127.0.0.1.evil.com"))
        self._set_env(editor_sdk_token=TOKEN,
                      EDITOR_SDK_LOCALAPI="http://127.0.0.1.evil.com/localapi")
        self._assert_rejected(lambda: m.localapi_post("doc/x", {}))

    # ---- 负向：探测所得端点永不收凭据（端口可被本机任意进程伪造占用）----

    def test_discovered_endpoint_never_receives_token(self) -> None:
        self._set_env(editor_sdk_token=TOKEN)
        m._resolved_port = "39103"  # 模拟探测结果，跳过真实扫描
        m.localapi_post("doc/get_document_content", {})
        self.assertEqual(len(self.opener.requests), 1)
        req = self.opener.requests[0]
        self.assertEqual(req["host"], "127.0.0.1")
        self.assertIsNone(
            req["authorization"],
            "自动探测得到的端点不得收到 editor_sdk_token",
        )

    def test_discovered_mcp_endpoint_never_receives_token(self) -> None:
        self._set_env(editor_sdk_token=TOKEN)
        m._resolved_port = "39103"
        m.mcp_call("some_tool", {})
        self.assertEqual(len(self.opener.requests), 1)
        self.assertIsNone(self.opener.requests[0]["authorization"])

    def test_localapi_config_does_not_make_mcp_trusted(self) -> None:
        """跨端点污染：只配 EDITOR_SDK_LOCALAPI 不得让 /mcp 变可信。"""
        self._set_env(editor_sdk_token=TOKEN,
                      EDITOR_SDK_LOCALAPI="http://127.0.0.1:39099/localapi")
        m._resolved_port = "39103"
        m.mcp_call("some_tool", {})
        self.assertEqual(len(self.opener.requests), 1)
        self.assertIsNone(self.opener.requests[0]["authorization"])

    # ---- 正向：回环 + 显式配置才带凭据（防把防护做成「谁都不发」）----

    def test_explicit_port_on_loopback_receives_token(self) -> None:
        self._set_env(editor_sdk_token=TOKEN, editor_sdk_port="39099")
        m.localapi_post("doc/get_document_content", {})
        req = self.opener.requests[0]
        self.assertEqual(req["host"], "127.0.0.1")
        self.assertEqual(req["authorization"], f"Bearer {TOKEN}")

    def test_loopback_base_url_receives_token(self) -> None:
        self._set_env(editor_sdk_token=TOKEN)
        m.localapi_post("doc/x", {}, base_url="http://127.0.0.1:39099/localapi")
        self.assertEqual(self.opener.requests[0]["authorization"], f"Bearer {TOKEN}")

    def test_localhost_name_receives_token(self) -> None:
        self._set_env(editor_sdk_token=TOKEN)
        m.localapi_post("doc/x", {}, base_url="http://localhost:39099/localapi")
        self.assertEqual(self.opener.requests[0]["authorization"], f"Bearer {TOKEN}")

    def test_explicit_mcp_url_on_loopback_receives_token(self) -> None:
        self._set_env(editor_sdk_token=TOKEN, MCP_URL="http://127.0.0.1:39099/mcp")
        m.mcp_call("some_tool", {})
        self.assertEqual(self.opener.requests[0]["authorization"], f"Bearer {TOKEN}")

    def test_no_token_configured_sends_no_header(self) -> None:
        self._set_env(editor_sdk_port="39099")  # 有可信端点但没 token
        m.localapi_post("doc/x", {})
        self.assertIsNone(self.opener.requests[0]["authorization"])

    # ---- 探测请求自身不得带凭据 ----

    def test_probe_request_carries_no_credentials(self) -> None:
        self._set_env(editor_sdk_token=TOKEN)
        m._probe_editor_sdk_port("39099")
        self.assertEqual(len(self.opener.requests), 1)
        self.assertIsNone(
            self.opener.requests[0]["authorization"],
            "探测请求绝不能带 token：扫描的端口谁都能占",
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
