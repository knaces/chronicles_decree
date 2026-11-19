"""Protocol tests for the compression companion (no model download needed)."""

from __future__ import annotations

import json
import sys
import threading
import types
import unittest
import urllib.request
from http.server import ThreadingHTTPServer

# The health probe checks the optional dependency; tests use FakeManager, so
# make the import succeed without downloading the real package.
sys.modules.setdefault("llmlingua", types.ModuleType("llmlingua"))

from compressor_server import Handler


class FakeManager:
    def loaded(self) -> list[str]:
        return ["fake-model"]

    def compress(self, text: str, rate: float, model: str) -> str:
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


if __name__ == "__main__":
    unittest.main()
