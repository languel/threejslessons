#!/usr/bin/env python3
"""Magenta 3 RT (mrt3_base) optimized local real-time WebSocket audio bridge.

Optimizations for glitch-free, long-running classroom sessions:
- Single dedicated MLX Metal thread (owns model, encoder, and all GPU ops)
- Pre-warms SpectroStream step encoder on startup (eliminates 220 ms first-frame spike)
- Pre-tokenizes MusicCoCa style embeddings into int token lists (eliminates 25 TFLite calls/sec)
- Compact Int16 stereo PCM wire format (7,680 bytes/frame = half the bandwidth & GC)
- Bounded input queue + non-overlapping async sends + persistent file logging

Usage:
    # With your magenta-realtime virtualenv activated:
    python mrt3_bridge.py --host 0.0.0.0 --port 8787
"""

from __future__ import annotations

import argparse
import asyncio
import concurrent.futures
import json
import logging
import queue
import threading
import time
from pathlib import Path
from typing import Any, Callable

import aiohttp
from aiohttp import web
import numpy as np

from magenta_rt import MagentaRTA2AMlxfn, audio
from magenta_rt.config import ROLE_NAMES
from magenta_rt.mlx.spectrostream.encode import FRAME_SAMPLES, SAMPLE_RATE

STUDIO_DIR = Path(__file__).resolve().parent
LOG_PATH = STUDIO_DIR / "mrt3_bridge.log"

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.StreamHandler(),
        logging.FileHandler(LOG_PATH, mode="a", encoding="utf-8"),
    ],
    force=True,
)
log = logging.getLogger("mrt3_bridge")

EXPECTED_I16_BYTES = FRAME_SAMPLES * 2 * 2   # 1920 * 2 ch * int16 = 7,680 bytes
EXPECTED_F32_BYTES = FRAME_SAMPLES * 2 * 4   # 1920 * 2 ch * float32 = 15,360 bytes


def _dbfs(x: np.ndarray) -> float:
    rms = float(np.sqrt(np.mean(np.square(x, dtype=np.float32))))
    return 20.0 * np.log10(max(rms, 1e-6))


class MLXExecutor:
    """Single-thread executor so all MLX Metal GPU ops stay on the owning thread."""

    def __init__(self, size: str = "mrt3_base"):
        self.size = size
        self._tasks: queue.Queue[tuple[Callable[[], Any], concurrent.futures.Future]] = queue.Queue()
        self._ready = threading.Event()
        self._init_error: Exception | None = None
        self.mrt: MagentaRTA2AMlxfn | None = None
        self._style_token_cache: dict[str, list[int]] = {}
        self._style_lock = threading.Lock()
        self._thread = threading.Thread(target=self._loop, name="mlx-worker", daemon=True)
        self._thread.start()
        self._ready.wait()
        if self._init_error is not None:
            raise self._init_error
        # Pre-embed common classroom presets on a background CPU thread
        threading.Thread(target=self._prewarm_presets, name="style-prewarm", daemon=True).start()

    def _prewarm_presets(self) -> None:
        presets = [
            "lo-fi hip hop drums and warm rhodes",
            "warm cello and lush orchestral strings",
            "funk slap bass and tight pocket drums",
            "taiko drums and ambient synth pad",
            "dub techno sub bass and rimshot groove",
            "ambient synth bass and brushed drums",
        ]
        for p in presets:
            try:
                self.get_style_tokens(p)
            except Exception:
                pass

    def _loop(self) -> None:
        try:
            log.info("Loading Magenta 3 RT (%s) on Apple Silicon MLX thread...", self.size)
            self.mrt = MagentaRTA2AMlxfn(
                size=self.size,
                temperature=1.0,
                top_k=30,
                cfg_scales={"musiccoca": 1.4, "audio": 0.6, "role": 3.6},
            )
            default_tokens = self._embed_style_tokens_sync("upright jazz bass and brushed drums")
            # Pre-warm SpectroStream step encoder + 2 silent frames so the first live frame is fast
            silent = np.zeros((FRAME_SAMPLES, 2), dtype=np.float32)
            st = None
            for _ in range(2):
                _, st = self.mrt.generate(
                    audio.Waveform(silent, SAMPLE_RATE),
                    style=default_tokens,
                    role="bass+drums",
                    state=st,
                )
            log.info(
                "Magenta 3 RT (%s) warmed up and ready! (48 kHz, %d samples/frame = 40 ms)",
                self.size,
                FRAME_SAMPLES,
            )
        except Exception as exc:
            self._init_error = exc
        finally:
            self._ready.set()

        while True:
            fn, fut = self._tasks.get()
            if fut.set_running_or_notify_cancel():
                try:
                    fut.set_result(fn())
                except Exception as exc:
                    fut.set_exception(exc)

    def submit(self, fn: Callable[[], Any]) -> concurrent.futures.Future:
        fut: concurrent.futures.Future = concurrent.futures.Future()
        self._tasks.put((fn, fut))
        return fut

    def _embed_style_tokens_sync(self, prompt: str) -> list[int]:
        """Embed text prompt and pre-tokenize to RVQ int list on CPU (TFLite), never blocking MLX."""
        key = prompt.strip() or "upright jazz bass and brushed drums"
        cached = self._style_token_cache.get(key)
        if cached is not None:
            return cached
        with self._style_lock:
            cached = self._style_token_cache.get(key)
            if cached is not None:
                return cached
            t0 = time.perf_counter()
            assert self.mrt is not None
            emb = self.mrt.embed_style(key, use_mapper=True)
            tokens = [int(x) for x in self.mrt.tokenize_style(emb).tolist()]
            self._style_token_cache[key] = tokens
            log.info("Embedded & tokenized style %r in %.0f ms (CPU)", key, (time.perf_counter() - t0) * 1000)
            return tokens

    def get_style_tokens(self, prompt: str) -> list[int]:
        return self._embed_style_tokens_sync(prompt)

    def step(
        self,
        block: np.ndarray,
        style_tokens: list[int],
        role: str | None,
        state: Any,
        cfg_scales: dict[str, float],
        temperature: float,
        top_k: int,
    ) -> tuple[Any, Any]:
        def _run():
            assert self.mrt is not None
            self.mrt.temperature = temperature
            self.mrt.top_k = top_k
            self.mrt.cfg_scales = cfg_scales
            return self.mrt.generate(
                audio.Waveform(block, SAMPLE_RATE),
                style=style_tokens,
                role=role,
                state=state,
            )

        return self.submit(_run).result()


class SessionWorker:
    """Manages one live WebSocket client's audio queue and parameters."""

    def __init__(self, engine: MLXExecutor, ws: web.WebSocketResponse, loop: asyncio.AbstractEventLoop):
        self.engine = engine
        self.ws = ws
        self.loop = loop
        self.in_q: queue.Queue[tuple[np.ndarray, bool] | None] = queue.Queue(maxsize=4)
        self.stop_event = threading.Event()

        self.params_lock = threading.Lock()
        self.prompt = "upright jazz bass and brushed drums"
        self.role: str | None = "bass+drums"
        self.input_gain_db = 6.0
        self.cfg_musiccoca = 1.4
        self.cfg_audio = 0.6
        self.cfg_role = 3.6
        self.temperature = 1.0
        self.top_k = 30
        self.reset_requested = False

        self.style_tokens = engine.get_style_tokens(self.prompt)
        self.thread = threading.Thread(target=self._run, daemon=True)
        self.thread.start()

    def push_audio(self, pcm_bytes: bytes) -> None:
        n = len(pcm_bytes)
        if n == EXPECTED_I16_BYTES:
            frame = (np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0).reshape(FRAME_SAMPLES, 2)
            use_i16 = True
        elif n == EXPECTED_F32_BYTES:
            frame = np.frombuffer(pcm_bytes, dtype=np.float32).reshape(FRAME_SAMPLES, 2).copy()
            use_i16 = False
        else:
            return

        if self.in_q.full():
            try:
                self.in_q.get_nowait()
            except queue.Empty:
                pass
        try:
            self.in_q.put_nowait((frame, use_i16))
        except queue.Full:
            pass

    def update_params_fast(self, msg: dict[str, Any]) -> tuple[dict[str, Any], str | None]:
        """Apply all non-blocking params immediately; return new_prompt if async embedding is needed."""
        new_prompt = None
        with self.params_lock:
            if "prompt" in msg and isinstance(msg["prompt"], str):
                p = msg["prompt"].strip()
                if p and p != self.prompt:
                    self.prompt = p
                    cached = self.engine._style_token_cache.get(p)
                    if cached is not None:
                        self.style_tokens = cached
                    else:
                        new_prompt = p
            if "role" in msg:
                r = msg["role"]
                if r in ROLE_NAMES or r is None or r == "":
                    self.role = r if r else None
            if "input_gain_db" in msg:
                self.input_gain_db = float(np.clip(float(msg["input_gain_db"]), -24.0, 30.0))
            if "cfg_musiccoca" in msg:
                self.cfg_musiccoca = float(np.clip(float(msg["cfg_musiccoca"]), 0.0, 5.0))
            if "cfg_audio" in msg:
                self.cfg_audio = float(np.clip(float(msg["cfg_audio"]), 0.0, 5.0))
            if "cfg_role" in msg:
                self.cfg_role = float(np.clip(float(msg["cfg_role"]), 0.0, 8.0))
            if "temperature" in msg:
                self.temperature = float(np.clip(float(msg["temperature"]), 0.1, 2.0))
            if "top_k" in msg:
                self.top_k = int(np.clip(int(msg["top_k"]), 1, 256))
            if msg.get("reset"):
                self.reset_requested = True

        return self.snapshot_params(), new_prompt

    def apply_prompt_async(self, prompt: str) -> None:
        tokens = self.engine.get_style_tokens(prompt)
        with self.params_lock:
            if self.prompt == prompt:
                self.style_tokens = tokens

    def snapshot_params(self) -> dict[str, Any]:
        with self.params_lock:
            return {
                "type": "params",
                "prompt": self.prompt,
                "role": self.role or "",
                "input_gain_db": self.input_gain_db,
                "cfg_musiccoca": self.cfg_musiccoca,
                "cfg_audio": self.cfg_audio,
                "cfg_role": self.cfg_role,
                "temperature": self.temperature,
                "top_k": self.top_k,
                "roles": list(ROLE_NAMES),
                "format": "int16",
            }

    def close(self) -> None:
        self.stop_event.set()
        try:
            self.in_q.put_nowait(None)
        except queue.Full:
            pass

    def _send_bytes(self, data: bytes) -> None:
        if not self.ws.closed:
            fut = asyncio.run_coroutine_threadsafe(self.ws.send_bytes(data), self.loop)
            try:
                fut.result(timeout=0.5)
            except Exception:
                pass

    def _send_json(self, payload: dict[str, Any]) -> None:
        if not self.ws.closed:
            asyncio.run_coroutine_threadsafe(self.ws.send_json(payload), self.loop)

    def _run(self) -> None:
        state = None
        last_telemetry = time.perf_counter()
        step_times: list[float] = []
        recent_in: list[np.ndarray] = []
        recent_out: list[np.ndarray] = []

        while not self.stop_event.is_set():
            try:
                item = self.in_q.get(timeout=0.1)
            except queue.Empty:
                continue
            if item is None:
                break
            frame, use_i16 = item

            with self.params_lock:
                gain = 10.0 ** (self.input_gain_db / 20.0)
                style_tokens = self.style_tokens
                role = self.role
                cfg_scales = {
                    "musiccoca": self.cfg_musiccoca,
                    "audio": self.cfg_audio,
                    "role": self.cfg_role,
                }
                temperature = self.temperature
                top_k = self.top_k
                if self.reset_requested:
                    state = None
                    self.reset_requested = False

            block = np.clip(frame * gain, -1.0, 1.0).astype(np.float32)

            t0 = time.perf_counter()
            try:
                out, state = self.engine.step(
                    block=block,
                    style_tokens=style_tokens,
                    role=role,
                    state=state,
                    cfg_scales=cfg_scales,
                    temperature=temperature,
                    top_k=top_k,
                )
            except Exception:
                log.exception("MRT3 step failed")
                continue
            step_ms = (time.perf_counter() - t0) * 1000.0
            step_times.append(step_ms)
            recent_in.append(block)

            if out.num_samples:
                samples = np.asarray(out.samples, dtype=np.float32)
                if samples.ndim == 1:
                    samples = np.stack([samples, samples], axis=-1)
                elif samples.shape[1] == 1:
                    samples = np.repeat(samples, 2, axis=1)
                recent_out.append(samples)
                if use_i16:
                    payload = np.clip(samples * 32767.0, -32768.0, 32767.0).astype(np.int16).tobytes()
                else:
                    payload = np.ascontiguousarray(samples, dtype=np.float32).tobytes()
                self._send_bytes(payload)

            now = time.perf_counter()
            if now - last_telemetry >= 0.5 and recent_in:
                last_telemetry = now
                avg_ms = sum(step_times) / max(len(step_times), 1)
                max_ms = max(step_times) if step_times else 0.0
                in_db = _dbfs(np.concatenate(recent_in, axis=0))
                out_db = _dbfs(np.concatenate(recent_out, axis=0)) if recent_out else -96.0
                self._send_json({
                    "type": "telemetry",
                    "step_ms": round(avg_ms, 1),
                    "max_ms": round(max_ms, 1),
                    "in_dbfs": round(in_db, 1),
                    "out_dbfs": round(out_db, 1),
                    "queue": self.in_q.qsize(),
                })
                step_times.clear()
                recent_in.clear()
                recent_out.clear()


def create_app(engine: MLXExecutor) -> web.Application:
    app = web.Application()

    @web.middleware
    async def cors_middleware(request: web.Request, handler):
        if request.method == "OPTIONS":
            resp = web.Response(status=204)
        else:
            resp = await handler(request)
        resp.headers["Access-Control-Allow-Origin"] = "*"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        resp.headers["Access-Control-Allow-Headers"] = "*"
        return resp

    app.middlewares.append(cors_middleware)

    async def ws_handler(request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(max_msg_size=1024 * 1024)
        await ws.prepare(request)
        log.info("Client connected from %s", request.remote)

        loop = asyncio.get_running_loop()
        worker = SessionWorker(engine, ws, loop)
        await ws.send_json(worker.snapshot_params())

        try:
            async for msg in ws:
                if msg.type == aiohttp.WSMsgType.BINARY:
                    worker.push_audio(msg.data)
                elif msg.type == aiohttp.WSMsgType.TEXT:
                    try:
                        data = json.loads(msg.data)
                    except json.JSONDecodeError:
                        continue
                    if data.get("type") == "ping":
                        await ws.send_json({"type": "pong", "t": data.get("t")})
                    else:
                        updated, pending_prompt = worker.update_params_fast(data)
                        await ws.send_json(updated)
                        if pending_prompt is not None:
                            # Embed off-thread so the WS audio receive loop never pauses
                            loop.run_in_executor(None, worker.apply_prompt_async, pending_prompt)
                elif msg.type == aiohttp.WSMsgType.ERROR:
                    log.warning("WebSocket error: %s", ws.exception())
        finally:
            worker.close()
            log.info("Client disconnected (%s)", request.remote)
        return ws

    async def health(_request: web.Request) -> web.Response:
        return web.json_response({
            "ok": True,
            "model": engine.size,
            "sample_rate": SAMPLE_RATE,
            "frame_samples": FRAME_SAMPLES,
            "roles": list(ROLE_NAMES),
            "format": "int16",
        })

    async def index(_request: web.Request) -> web.FileResponse:
        return web.FileResponse(STUDIO_DIR / "index.html")

    app.router.add_get("/", index)
    app.router.add_get("/health", health)
    app.router.add_get("/ws", ws_handler)
    app.router.add_static("/", STUDIO_DIR, show_index=False)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="Magenta 3 RT WebSocket audio bridge")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (use 0.0.0.0 for classroom LAN)")
    parser.add_argument("--port", type=int, default=8787, help="HTTP/WS port (default: 8787)")
    parser.add_argument("--model", default="mrt3_base", help="MRT3 model size")
    args = parser.parse_args()

    engine = MLXExecutor(size=args.model)
    app = create_app(engine)
    log.info("Serving Classroom Studio at http://%s:%d/ (log: %s)", args.host, args.port, LOG_PATH)
    web.run_app(app, host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
