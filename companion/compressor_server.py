#!/usr/bin/env python3
"""Chronicles Decree compression companion.

A deliberately small, pure-Python HTTP service that hosts LLMLingua-2 for the
Go server. It binds a loopback port only and speaks JSON over plain HTTP:

    GET  /health
        -> {"status": "ok", "models": ["..."]}

    POST /compress
        <- {"text": "...", "rate": 0.65, "model": "llmlingua-2-...",
            "quantize": "auto", "force_tokens": ["\n", "?"],
            "drop_consecutive": true}
        -> {"text": "compressed...", "model": "...", "quantize": "..."}

    POST /shutdown
        <- header X-Shutdown-Token: <token>
        -> {"status": "shutting down"}

The Go server probes /health, caches the result briefly, and falls back to its
built-in heuristic when this companion is not running. It launches the
companion with a random shutdown token and calls /shutdown on exit, so the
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
import threading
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
DEFAULT_FORCE_TOKENS = ["\n", '"', "*", "!", "?", "I", "you", "he", "she", "they"]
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


class ModelManager:
    """Lazily loads and caches one PromptCompressor per model id."""

    def __init__(self, device: str = "cpu") -> None:
        self.device = device
        self._models: dict[str, Any] = {}
        self._lock = threading.Lock()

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
        compressor = self._load(model, quantize)
        # PromptCompressor is not thread-safe; serialize inference. The Go
        # worker sends one request at a time per profile anyway.
        with self._lock:
            result = compressor.compress_prompt(
                text,
                rate=rate,
                force_tokens=force_tokens,
                drop_consecutive=drop_consecutive,
            )
        if isinstance(result, dict):
            return str(result.get("compressed_prompt", text))
        return str(result or text)

    def _load(self, model: str, quantize: str) -> Any:
        key = f"{model}|{quantize}"
        with self._lock:
            existing = self._models.get(key)
        if existing is not None:
            return existing
        try:
            from llmlingua import PromptCompressor
        except ImportError as exc:  # pragma: no cover - environment issue
            raise RuntimeError(
                "llmlingua is not installed; run pip install -r requirements.txt"
            ) from exc
        log.info("loading model %s on %s (quantize=%s)", model, self.device, quantize)
        compressor = PromptCompressor(
            model_name=model,
            use_llmlingua2=True,
            device_map=self.device,
        )
        if quantize != "auto":
            _quantize_model(compressor, quantize, self.device)
        with self._lock:
            self._models.setdefault(key, compressor)
            return self._models[key]

    def preload(self, name: str) -> None:
        self._load(canonical_model(name), "auto")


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

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        log.info("%s - %s", self.address_string(), fmt % args)

    def do_GET(self) -> None:  # noqa: N802
        if self.path.rstrip("/") == "/health":
            try:
                import llmlingua  # noqa: F401
            except ImportError as exc:
                # The Go supervisor treats a non-200 health response as
                # unhealthy and falls back to the pure-Go heuristic instead of
                # sending every turn into a failing sidecar call.
                self._json(
                    HTTPStatus.SERVICE_UNAVAILABLE,
                    {"status": "error", "error": str(exc)},
                )
                return
            self._json(
                HTTPStatus.OK,
                {"status": "ok", "models": self.manager.loaded(), "default": DEFAULT_MODEL},
            )
            return
        self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path.rstrip("/") == "/shutdown":
            self._shutdown()
            return
        if self.path.rstrip("/") != "/compress":
            self._json(HTTPStatus.NOT_FOUND, {"error": "not found"})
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


def main() -> None:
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
    parser.add_argument(
        "--shutdown-token",
        default="",
        help="token required by POST /shutdown (empty disables the endpoint)",
    )
    args = parser.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    manager = ModelManager(device=args.device)
    for model in args.preload:
        manager.preload(model)
    Handler.manager = manager
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.shutdown_token = args.shutdown_token
    log.info("listening on http://%s:%d (device=%s)", args.host, args.port, args.device)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        log.info("stopped")


if __name__ == "__main__":
    main()
