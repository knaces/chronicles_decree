"""Protocol tests for the compression companion (no model download needed)."""

from __future__ import annotations

import json
import os
import socket
import sys
import threading
import time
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

    def setUp(self) -> None:
        # Readiness is import-once per process; every test starts from a
        # fresh gate so results never depend on execution order.
        compressor_server.READINESS.reset()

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
        readiness()  # startup warmup settles the cached state before probing
        status, body = self.get("/health")
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "ok")
        self.assertEqual(body["ready"], True)
        self.assertEqual(body["models"], ["fake-model"])

    def test_health_reports_not_ready_without_killing_the_service(self) -> None:
        # A missing llmlingua is a readiness problem, not a liveness one: the
        # Go supervisor must not restart the process for it.
        with mock.patch.dict(sys.modules, {"llmlingua": None}):
            readiness()
            status, body = self.get("/health")
        self.assertEqual(status, 200)
        self.assertFalse(body["ready"])
        self.assertEqual(body["status"], "not_ready")
        self.assertIn("llmlingua", body["error"])

    def test_health_does_not_wait_for_readiness_import(self) -> None:
        entered = threading.Event()
        release = threading.Event()

        def slow_check() -> tuple[bool, str]:
            entered.set()
            release.wait(timeout=5)
            return True, ""

        with mock.patch.object(compressor_server, "_environment_check", slow_check):
            warmup = threading.Thread(target=readiness)
            warmup.start()
            self.assertTrue(entered.wait(timeout=2))
            try:
                status, body = self.get("/health")
                self.assertEqual(status, 200)
                self.assertFalse(body["ready"])
                self.assertEqual(body["status"], "not_ready")
                self.assertNotIn("error", body)
            finally:
                release.set()
                warmup.join(timeout=2)

    def test_compress_503_before_ready_200_after(self) -> None:
        # Before the one-time import succeeds the gate answers 503 with the
        # not-ready body instead of a 500 from the failed import.
        with mock.patch.dict(sys.modules, {"llmlingua": None}):
            status, body = self.post({"text": "needs the runtime"})
        self.assertEqual(status, 503)
        self.assertEqual(body, {"error": "not ready"})
        # With the import available the same request reaches the manager and
        # keeps the 200 response shape.
        compressor_server.READINESS.reset()
        status, body = self.post({"text": "needs the runtime", "rate": 0.5})
        self.assertEqual(status, 200)
        self.assertTrue(body["text"].startswith("needs the r"))
        self.assertEqual(
            body["model"],
            "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank",
        )
        self.assertEqual(body["quantize"], "auto")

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

    def test_compress_503_while_the_model_loads(self) -> None:
        with mock.patch.object(
            Handler.manager, "compress", side_effect=compressor_server.NotReady("loading model m")
        ):
            status, body = self.post({"text": "waits for the model"})
        self.assertEqual(status, 503)
        self.assertEqual(body, {"error": "loading model m"})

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

    def setUp(self) -> None:
        compressor_server.READINESS.reset()

    def test_ready_when_llmlingua_imports(self) -> None:
        self.assertEqual(readiness(), (True, ""))

    def test_missing_llmlingua(self) -> None:
        with mock.patch.dict(sys.modules, {"llmlingua": None}):
            ready, error = readiness()
        self.assertFalse(ready)
        self.assertIn("llmlingua", error)
        self.assertIn("setup-windows.ps1", error)

    def test_failed_import_is_cached_until_reset(self) -> None:
        state = compressor_server.ReadinessState()
        with mock.patch.dict(sys.modules, {"llmlingua": None}):
            ready, error = state.ensure()
        self.assertFalse(ready)
        self.assertIn("llmlingua", error)
        # Retrying does not re-attempt the import: the outcome is cached and
        # only a reset (a restarted process) can move it.
        ready, error = state.ensure()
        self.assertFalse(ready)
        self.assertIn("llmlingua", error)
        state.reset()
        self.assertEqual(state.ensure(), (True, ""))

    def test_broken_runtime_is_an_error_not_a_hang(self) -> None:
        real_import = __import__

        def broken(name: str, *args: object, **kwargs: object) -> object:
            if name == "llmlingua":
                raise OSError("bad DLL")
            return real_import(name, *args, **kwargs)

        with mock.patch("builtins.__import__", broken):
            ready, error = readiness()
        self.assertFalse(ready)
        self.assertIn("bad DLL", error)

    def test_successful_import_is_cached(self) -> None:
        state = compressor_server.ReadinessState()
        self.assertEqual(state.ensure(), (True, ""))
        # Even a later missing package cannot flip a cached success.
        with mock.patch.dict(sys.modules, {"llmlingua": None}):
            self.assertEqual(state.ensure(), (True, ""))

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


class BuildServerTest(unittest.TestCase):
    """The startup build step reads the shutdown token from the environment."""

    def test_shutdown_token_comes_from_the_environment(self) -> None:
        args = compressor_server.parse_args(["--port", "0"])
        with mock.patch.dict(os.environ, {"CHRONICLES_SHUTDOWN_TOKEN": "tok-123"}):
            server = compressor_server.build_server(args, FakeManager())
        try:
            self.assertEqual(server.shutdown_token, "tok-123")
        finally:
            server.server_close()

    def test_shutdown_token_absent_disables_the_endpoint(self) -> None:
        args = compressor_server.parse_args(["--port", "0"])
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("CHRONICLES_SHUTDOWN_TOKEN", None)
            server = compressor_server.build_server(args, FakeManager())
        try:
            self.assertEqual(server.shutdown_token, "")
        finally:
            server.server_close()


class ModelManagerLoadTest(unittest.TestCase):
    """Models load in the background; requests are told to retry meanwhile."""

    def compress(self, manager: compressor_server.ModelManager) -> str:
        return manager.compress("t", 0.5, "m", "auto", [], True)

    def compress_when_loaded(self, manager: compressor_server.ModelManager) -> str:
        for _ in range(500):
            try:
                return self.compress(manager)
            except compressor_server.NotReady:
                time.sleep(0.01)
        self.fail("model never loaded")

    def test_requests_do_not_wait_and_the_model_is_built_once(self) -> None:
        constructed: list[str] = []
        release = threading.Event()

        class SlowCompressor:
            def __init__(self, model_name: str, use_llmlingua2: bool, device_map: str) -> None:
                _ = (use_llmlingua2, device_map)
                constructed.append(model_name)
                release.wait(timeout=5)

            def compress_prompt(
                self, text: str, rate: float, force_tokens: list, drop_consecutive: bool
            ) -> dict:
                _ = (rate, force_tokens, drop_consecutive)
                return {"compressed_prompt": text}

        fake = types.ModuleType("llmlingua")
        fake.PromptCompressor = SlowCompressor
        manager = compressor_server.ModelManager(device="cpu")
        with mock.patch.dict(sys.modules, {"llmlingua": fake}):
            for _ in range(4):
                with self.assertRaises(compressor_server.NotReady):
                    self.compress(manager)
            self.assertEqual(manager.loaded(), [])  # answers during the load
            release.set()
            self.assertEqual(self.compress_when_loaded(manager), "t")
        self.assertEqual(constructed, ["m"])

    def test_failed_load_is_reported_once_and_retried(self) -> None:
        attempts: list[str] = []

        class FlakyCompressor:
            def __init__(self, model_name: str, use_llmlingua2: bool, device_map: str) -> None:
                _ = (use_llmlingua2, device_map)
                attempts.append(model_name)
                if len(attempts) == 1:
                    raise OSError("download failed")

            def compress_prompt(self, text: str, **_: object) -> dict:
                return {"compressed_prompt": text}

        fake = types.ModuleType("llmlingua")
        fake.PromptCompressor = FlakyCompressor
        manager = compressor_server.ModelManager(device="cpu")
        with mock.patch.dict(sys.modules, {"llmlingua": fake}), \
                self.assertLogs(compressor_server.log, "ERROR"):
            with self.assertRaisesRegex(RuntimeError, "download failed"):
                self.compress_when_loaded(manager)
            self.assertEqual(self.compress_when_loaded(manager), "t")
        self.assertEqual(attempts, ["m", "m"])


if __name__ == "__main__":
    unittest.main()
