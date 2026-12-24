#!/usr/bin/env python3
"""Chronicles Decree compression companion.

A deliberately small, pure-Python HTTP service that hosts LLMLingua-2 for the
Go server. It binds a loopback port only and speaks JSON over plain HTTP:

    GET  /health
        -> 200 {"status": "ok"|"not_ready", "ready": bool,
                "models": ["..."], "error": "..."?}

    POST /compress
        <- {"text": "...", "rate": 0.65, "model": "llmlingua-2-...",
            "quantize": "auto", "force_tokens": ["\n", "?"],
            "drop_consecutive": true}
        -> {"text": "compressed...", "model": "...", "quantize": "..."}
        -> 503 {"error": "..."} until llmlingua has imported and the requested
           model has loaded; the first request for a model starts loading it

    POST /shutdown
        <- header X-Shutdown-Token: <token>
        -> {"status": "shutting down"}

The Go server probes /health, caches the result briefly, and leaves turns
uncompressed for a later retry while this companion cannot compress. It launches
the companion with a random shutdown token and calls /shutdown on exit, so the
sidecar never outlives the main server; without the token /shutdown is
disabled and an externally managed companion is left alone.

Models (the same IDs the web UI offers for the server sidecar):
  * microsoft/llmlingua-2-xlm-roberta-large-meetingbank (best effect)
  * microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank (default)

Run:
  python compressor_server.py --preload mbert
  python compressor_server.py --host 127.0.0.1 --port 8099 --device cpu
"""

from __future__ import annotations

import argparse
import hmac
import json
import logging
import os
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

DEFAULT_MODEL = "microsoft/llmlingua-2-bert-base-multilingual-cased-meetingbank"
MODEL_ALIASES = {
    "default": DEFAULT_MODEL,
    "mbert": DEFAULT_MODEL,
    "mbert-base": DEFAULT_MODEL,
}
MAX_BODY = 16 * 1024 * 1024
SERVER_QUANTIZE = {"auto", "int8", "fp16"}
# LLMLingua matches force tokens exactly, case included, against single model
# tokens (at most 100). Dropping a negation reverses the meaning of a sentence.
DEFAULT_FORCE_TOKENS = [
    "\n", '"', "*", "!", "?", "I", "you", "he", "she", "they",
    "not", "no", "never", "Not", "No", "Never",
]
DEFAULT_DROP_CONSECUTIVE = True

log = logging.getLogger("compressor-companion")


def canonical_model(name: str | None) -> str:
    value = (name or "").strip()
    if not value:
        return DEFAULT_MODEL
    return MODEL_ALIASES.get(value.lower(), value)


def canonical_quantize(name: str | None) -> str:
    value = (name or "").strip().lower()
    return value if value in SERVER_QUANTIZE else "auto"


# llmlingua/torch wheels lag new Python releases; 3.10-3.12 is the tested
# range. A newer interpreter is allowed when the import actually works.
MIN_PYTHON = (3, 10)
PREFERRED_MAX = (3, 12)


def _environment_check() -> tuple[bool, str]:
    """One readiness evaluation: Python version plus the llmlingua import.

    The HTTP service stays up (and liveness stays green) when it cannot. The
    error text is what the server logs and shows; the server replaces this
    process once the environment is fixed.
    """
    version = (sys.version_info.major, sys.version_info.minor)
    if version < MIN_PYTHON:
        return False, (
            f"Python {version[0]}.{version[1]} is too old; "
            "install Python 3.10-3.12 and run companion\\setup-windows.ps1 "
            "(Windows) or companion/setup.sh"
        )
    try:
        import llmlingua  # noqa: F401
    except ImportError as exc:
        hint = ""
        if version > PREFERRED_MAX:
            hint = (
                f" (Python {version[0]}.{version[1]} often has no torch/llmlingua "
                "wheels; use Python 3.10-3.12)"
            )
        return False, (
            f"llmlingua is not installed ({exc}); run pip install -r "
            "companion/requirements.txt, or companion\\setup-windows.ps1 (Windows) / "
            "companion/setup.sh to create the venv" + hint
        )
    except Exception as exc:  # noqa: BLE001 - e.g. a torch DLL that fails to load
        return False, f"llmlingua failed to import ({type(exc).__name__}: {exc})"
    return True, ""


class ReadinessState:
    """Import-once readiness for the llmlingua runtime.

    The import is attempted at most once per process and the outcome is
    cached under the lock: a missing dependency or an unsupported Python is
    a restart-level problem, so retrying per request would only repeat the
    same failure. Until the import succeeds the sidecar stays not-ready and
    `/compress` answers 503, and the Go server retries later.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._condition = threading.Condition(self._lock)
        self._done = False
        self._checking = False
        self._ready = False
        self._error = ""

    def reset(self) -> None:
        """Drops the cached outcome (tests only)."""
        with self._lock:
            self._done = False
            self._checking = False
            self._ready = False
            self._error = ""

    def ensure(self) -> tuple[bool, str]:
        """Returns (ready, error), attempting the one-time import if needed."""
        with self._condition:
            while self._checking:
                self._condition.wait()
            if self._done:
                return self._ready, self._error
            self._checking = True
        # Imports can take seconds. Keep them outside the lock so health
        # snapshots remain immediate while ensure callers wait on the condition.
        ready, error = _environment_check()
        with self._condition:
            self._ready, self._error = ready, error
            self._done = True
            self._checking = False
            self._condition.notify_all()
            return self._ready, self._error

    def snapshot(self) -> tuple[bool, str]:
        """Returns cached readiness without starting or waiting for the import."""
        with self._lock:
            return self._done and self._ready, self._error if self._done else ""


READINESS = ReadinessState()


def readiness() -> tuple[bool, str]:
    """Reports whether this process can compress (import-once; see ReadinessState)."""
    return READINESS.ensure()


class NotReady(Exception):
    """The requested model cannot serve yet; the caller should retry later."""


class ModelManager:
    """Loads one PromptCompressor per (model, quantize) in the background.

    Loading can download hundreds of MB, far longer than a request may wait, so
    a request for a model that is not loaded starts the load and raises
    NotReady. A failed load is reported once and the next request tries again.
    """

    def __init__(self, device: str = "cpu") -> None:
        self.device = device
        # Guards the three maps and is never held while loading or inferring,
        # so /health always answers at once.
        self._lock = threading.Lock()
        self._models: dict[str, Any] = {}
        self._loading: set[str] = set()
        self._failed: dict[str, str] = {}
        # PromptCompressor is not thread-safe, and two loads at once would
        # double peak memory.
        self._work = threading.Lock()

    def loaded(self) -> list[str]:
        with self._lock:
            return sorted(self._models)

    def compress(
        self,
        text: str,
        rate: float,
        model: str,
        quantize: str,
        force_tokens: list[str],
        drop_consecutive: bool,
    ) -> str:
        compressor = self._ready_or_load(model, quantize)
        with self._work:
            result = compressor.compress_prompt(
                text,
                rate=rate,
                force_tokens=force_tokens,
                drop_consecutive=drop_consecutive,
            )
        if isinstance(result, dict):
            return str(result.get("compressed_prompt", text))
        return str(result or text)

    def _ready_or_load(self, model: str, quantize: str) -> Any:
        key = f"{model}|{quantize}"
        with self._lock:
            existing = self._models.get(key)
            if existing is not None:
                return existing
            error = self._failed.pop(key, "")
            if error:
                raise RuntimeError(f"loading {model} failed: {error}")
            if key not in self._loading:
                self._loading.add(key)
                threading.Thread(
                    target=self._load, args=(key, model, quantize), daemon=True
                ).start()
        raise NotReady(f"loading model {model}")

    def _load(self, key: str, model: str, quantize: str) -> None:
        try:
            with self._work:
                compressor = self._build(model, quantize)
        except Exception as exc:  # noqa: BLE001 - reported to the next request
            log.exception("loading model %s failed", model)
            with self._lock:
                self._failed[key] = str(exc) or type(exc).__name__
                self._loading.discard(key)
            return
        with self._lock:
            self._models[key] = compressor
            self._loading.discard(key)
        log.info("model %s loaded", model)

    def _build(self, model: str, quantize: str) -> Any:
        from llmlingua import PromptCompressor

        log.info("loading model %s on %s (quantize=%s)", model, self.device, quantize)
        compressor = PromptCompressor(
            model_name=model,
            use_llmlingua2=True,
            device_map=self.device,
        )
        if quantize != "auto":
            _quantize_model(compressor, quantize, self.device)
        return compressor

    def preload(self, name: str) -> None:
        try:
            self._ready_or_load(canonical_model(name), "auto")
        except NotReady:
            pass  # the load runs in the background


def _quantize_model(compressor: Any, quantize: str, device: str) -> None:
    """Applies the requested precision to the loaded PyTorch model.

    int8 uses PyTorch's CPU dynamic quantization (no extra dependency);
    fp16 halves the weights and is meant for CUDA accelerators.
    """
    try:
        import torch
    except ImportError as exc:  # pragma: no cover - environment issue
        raise RuntimeError("torch is required for server quantization") from exc
    model = getattr(compressor, "model", None)
    if model is None:
        raise RuntimeError("compressor has no model attribute to quantize")
    if quantize == "int8":
        if device != "cpu":
            raise RuntimeError("int8 server quantization requires --device cpu")
        compressor.model = torch.quantization.quantize_dynamic(
            model, {torch.nn.Linear}, dtype=torch.qint8
        )
        log.info("applied int8 dynamic quantization")
    elif quantize == "fp16":
        compressor.model = model.half()
        log.info("applied fp16 precision")


class Handler(BaseHTTPRequestHandler):
    server_version = "ChroniclesCompressor/1.0"
    manager: ModelManager
    # Rate limit for the "TLS on the plain-HTTP port" notice.
    tls_notice_at = 0.0

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        # A client that speaks TLS at this port sends binary; never dump raw
        # bytes into the server log.
        text = fmt % args
        clean = "".join(ch if 32 <= ord(ch) < 127 else "?" for ch in text)
        log.info("%s - %s", self.address_string(), clean[:200])

    def handle_one_request(self) -> None:
        # Detect a TLS ClientHello before the HTTP parser sees it: the companion
        # is a plain-HTTP loopback sidecar, so the useful answer is a clear
        # message (and one log line), not a stream of "Bad request version".
        try:
            peek = self.rfile.peek(2) if hasattr(self.rfile, "peek") else b""
        except Exception:  # noqa: BLE001 - never fail the connection on a peek
            peek = b""
        if peek[:2] == b"\x16\x03":
            self._reject_tls()
            return
        super().handle_one_request()

    def _reject_tls(self) -> None:
        now = time.monotonic()
        if now - Handler.tls_notice_at > 60:
            Handler.tls_notice_at = now
            log.warning(
                "TLS handshake on the plain-HTTP companion port %d; open the server's "
                "web UI port instead. This sidecar is loopback-only and has no TLS.",
                self.server.server_port,
            )
        # The HTTP parser never ran, so seed the fields send_response logs.
        self.requestline = "TLS handshake"
        self.command = "TLS"
        self.request_version = "HTTP/1.1"
        try:
            self._json(
                HTTPStatus.BAD_REQUEST,
                {
                    "error": "this port is the plain-HTTP compression sidecar, not the web UI",
                    "hint": "open the chronicles-server web UI port (http/https) instead",
                },
            )
        except Exception as exc:  # noqa: BLE001 - client already gone
            log.debug("tls reject response failed: %s", exc)
        self.close_connection = True

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0].rstrip("/")
        if path == "":
            # Someone opened the sidecar in a browser: say what this is instead
            # of a bare 404.
            self._json(
                HTTPStatus.OK,
                {
                    "service": "chronicles-compressor",
                    "protocol": "http",
                    "endpoints": ["/health", "/compress"],
                    "hint": "loopback compression sidecar; the web UI is served by chronicles-server",
                },
            )
            return
        if path == "/health":
            # Liveness and readiness are separate: the process answering means
            # the supervisor must not restart it, while `ready: false` tells the
            # Go compressor to wait and retry. A non-200 here
            # would look like a crash loop when only llmlingua is missing.
            # Startup warmup owns the potentially slow import. Health probes
            # report the cached state while it runs and never wait on it.
            ready, error = READINESS.snapshot()
            payload: dict[str, Any] = {
                "status": "ok" if ready else "not_ready",
                "ready": ready,
                "models": self.manager.loaded(),
                "default": DEFAULT_MODEL,
            }
            if error:
                payload["error"] = error
            self._json(HTTPStatus.OK, payload)
            return
        self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path.rstrip("/") == "/shutdown":
            self._shutdown()
            return
        if self.path.rstrip("/") != "/compress":
            self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})
            return
        ready, _ = readiness()
        if not ready:
            # The llmlingua runtime never imported in this process. Per-model
            # load or inference failures stay 500; a missing runtime is a
            # not-ready condition the Go client maps to its own error.
            self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "not ready"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            self._json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "invalid body size"})
            return
        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
        except (ValueError, json.JSONDecodeError):
            self._json(HTTPStatus.BAD_REQUEST, {"error": "invalid JSON"})
            return
        if not isinstance(payload, dict):
            self._json(HTTPStatus.BAD_REQUEST, {"error": "body must be a JSON object"})
            return
        text = str(payload.get("text", ""))
        if not text.strip():
            self._json(HTTPStatus.BAD_REQUEST, {"error": "text is required"})
            return
        try:
            rate = float(payload.get("rate", 0.65))
        except (TypeError, ValueError):
            rate = 0.65
        rate = min(0.95, max(0.1, rate))
        model = canonical_model(payload.get("model"))
        quantize = canonical_quantize(payload.get("quantize"))
        force_tokens = payload.get("force_tokens")
        if not isinstance(force_tokens, list) or not all(
            isinstance(token, str) for token in force_tokens
        ):
            force_tokens = DEFAULT_FORCE_TOKENS
        drop_consecutive = payload.get("drop_consecutive")
        if not isinstance(drop_consecutive, bool):
            drop_consecutive = DEFAULT_DROP_CONSECUTIVE
        try:
            compressed = self.manager.compress(
                text, rate, model, quantize, force_tokens, drop_consecutive
            )
        except NotReady as exc:
            self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": str(exc)})
            return
        except Exception as exc:  # model download/inference failures
            log.exception("compression failed")
            self._json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
            return
        self._json(HTTPStatus.OK, {"text": compressed, "model": model, "quantize": quantize})

    def _shutdown(self) -> None:
        expected = getattr(self.server, "shutdown_token", "")
        supplied = self.headers.get("X-Shutdown-Token", "")
        if not expected or not hmac.compare_digest(expected, supplied):
            # An externally managed companion is never stopped by a client.
            self._json(HTTPStatus.FORBIDDEN, {"error": "shutdown disabled"})
            return
        self._json(HTTPStatus.OK, {"status": "shutting down"})
        threading.Thread(target=self.server.shutdown, daemon=True).start()

    def _json(self, status: HTTPStatus, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default loopback)")
    parser.add_argument("--port", type=int, default=8099, help="bind port (default 8099)")
    parser.add_argument("--device", default="cpu", help="cpu or cuda")
    parser.add_argument(
        "--preload",
        action="append",
        default=[],
        help="preload a model id/alias (repeatable); default: lazy load",
    )
    return parser.parse_args(argv)


def build_server(args: argparse.Namespace, manager: ModelManager) -> ThreadingHTTPServer:
    """Builds the bound HTTP server for parsed arguments (main runs it)."""
    Handler.manager = manager
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    # The shutdown token is passed by environment (never argv) so it is not
    # visible in the process command line; empty disables POST /shutdown.
    server.shutdown_token = os.environ.get("CHRONICLES_SHUTDOWN_TOKEN", "")
    return server


def main() -> None:
    args = parse_args()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    manager = ModelManager(device=args.device)
    server = build_server(args, manager)
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        log.warning(
            "bound to %s: this sidecar has no authentication or TLS; keep it "
            "loopback-only or front it with a trusted proxy",
            args.host,
        )
    log.info("listening on http://%s:%d (device=%s)", args.host, args.port, args.device)

    def warmup() -> None:
        # Settle readiness and preloads after the bind: the supervisor's
        # health probes must never wait on the import or a model download.
        ready, error = readiness()
        if not ready:
            log.warning("not ready: %s", error)
            return
        for model in args.preload:
            manager.preload(model)
        log.info("ready")

    threading.Thread(target=warmup, daemon=True, name="companion-warmup").start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        log.info("stopped")


if __name__ == "__main__":
    main()
