"""Protocol tests for the compression companion (no model download needed)."""

from __future__ import annotations

import json
import socket
import sys
import threading
import types
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

# The health probe checks the optional dependency; tests use FakeManager, so
# make the import succeed without downloading the real package.
sys.modules.setdefault("llmlingua", types.ModuleType("llmlingua"))

import compressor_server
from compressor_server import Handler, readiness


class FakeManager:
    def loaded(self) -> list[str]:
        return ["fake-model"]

    def compress(
        self,
        text: str,
        rate: float,
        model: str,
        quantize: str = "auto",
        force_tokens: list[str] | None = None,
        drop_consecutive: bool = True,
    ) -> str:
        _ = (quantize, force_tokens, drop_consecutive)
        return f"{text[:12]} [{model} {rate:.2f}]"


class CompanionProtocolTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        Handler.manager = FakeManager()
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=2)

    def get(self, path: str) -> tuple[int, dict]:
        with urllib.request.urlopen(self.base + path, timeout=5) as res:
            return res.status, json.loads(res.read())

    def post(self, payload: dict) -> tuple[int, dict]:
        req = urllib.request.Request(
            self.base + "/compress",
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as exc:  # 4xx/5xx
            return exc.code, json.loads(exc.read())

    def test_health(self) -> None:
        status, body = self.get("/health")
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "ok")
        self.assertEqual(body["models"], ["fake-model"])

    def test_health_reports_not_ready_without_killing_the_service(self) -> None:
        # A missing llmlingua is a readiness problem, not a liveness one: the
        # Go supervisor must not restart the process for it.
        with mock.patch.dict(sys.modules, {"llmlingua": None}):
            status, body = self.get("/health")
        self.assertEqual(status, 200)
        self.assertFalse(body["ready"])
        self.assertEqual(body["status"], "not_ready")
        self.assertIn("llmlingua", body["error"])

    def test_compress(self) -> None:
        status, body = self.post(
            {"text": "a long passage to compress", "rate": 0.5, "model": "mbert"}
        )
        self.assertEqual(status, 200)
        self.assertTrue(body["text"].startswith("a long passa"))
        self.assertEqual(
            body["model"],
            "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank",
        )

    def test_rejects_empty_text(self) -> None:
        status, _ = self.post({"text": "   "})
        self.assertEqual(status, 400)

    def test_unknown_path(self) -> None:
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.get("/nope")
        self.assertEqual(caught.exception.code, 404)

    def test_root_explains_the_sidecar(self) -> None:
        status, body = self.get("/")
        self.assertEqual(status, 200)
        self.assertEqual(body["service"], "chronicles-compressor")
        self.assertEqual(body["protocol"], "http")
        self.assertIn("web UI", body["hint"])

    def test_tls_handshake_is_rejected_without_binary_log_noise(self) -> None:
        # Reproduces opening https:// on the companion port: a ClientHello
        # record starts 0x16 0x03. The answer must be JSON 400, not a stream of
        # "Bad request version" lines.
        with socket.create_connection(("127.0.0.1", self.server.server_port), timeout=5) as sock:
            sock.sendall(b"\x16\x03\x01\x02\x00" + b"\x00" * 64)
            sock.shutdown(socket.SHUT_WR)
            data = b""
            while True:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                data += chunk
        self.assertIn(b"400", data.split(b"\r\n", 1)[0])
        self.assertIn(b"compression sidecar", data)
        self.assertIn(b"web UI", data)


class ReadinessTest(unittest.TestCase):
    """Readiness explains *why* compression is unavailable, without exiting."""

    def test_ready_when_llmlingua_imports(self) -> None:
        self.assertEqual(readiness(), (True, ""))

    def test_missing_llmlingua(self) -> None:
        with mock.patch.dict(sys.modules, {"llmlingua": None}):
            ready, error = readiness()
        self.assertFalse(ready)
        self.assertIn("llmlingua", error)
        self.assertIn("setup-windows.ps1", error)

    def test_too_old_python(self) -> None:
        with mock.patch.object(compressor_server, "MIN_PYTHON", (99, 0)):
            ready, error = readiness()
        self.assertFalse(ready)
        self.assertIn("too old", error)

    def test_new_python_hint_when_wheels_missing(self) -> None:
        with mock.patch.object(compressor_server, "PREFERRED_MAX", (0, 0)), \
                mock.patch.dict(sys.modules, {"llmlingua": None}):
            ready, error = readiness()
        self.assertFalse(ready)
        self.assertIn("wheels", error)


if __name__ == "__main__":
    unittest.main()
