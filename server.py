import argparse
import asyncio
import json
import logging
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import websockets
from faster_whisper import WhisperModel

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("jp-sub-server")

SAMPLE_RATE = 16000
SILENCE_RMS_THRESHOLD = 0.008
MIN_SPEECH_SEC = 0.45
PARTIAL_INTERVAL_SEC = 0.55
SILENCE_FLUSH_SEC = 0.28
MAX_CHUNK_SEC = 4.0

HALLUCINATION_BLACKLIST = {
    "ご視聴ありがとうございました",
    "ご視聴ありがとうございました。",
    "チャンネル登録よろしくお願いします",
    "お疲れ様でした",
    "お疲れ様でした。",
    "字幕は自動生成されています",
    "ん",
    "あ",
}


def detect_device() -> tuple[str, str]:
    """Detect whether CUDA is available via ctranslate2, otherwise use CPU int8."""
    try:
        import ctranslate2
        if ctranslate2.get_cuda_device_count() > 0:
            return "cuda", "float16"
    except Exception:
        pass
    return "cpu", "int8"


class WhisperTranscriber:
    def __init__(self, model_size: str = "base"):
        device, compute_type = detect_device()
        log.info(f"Loading faster-whisper model '{model_size}' on {device} ({compute_type})...")
        t0 = time.time()
        self.model = WhisperModel(
            model_size,
            device=device,
            compute_type=compute_type,
            cpu_threads=8 if device == "cpu" else 0,
        )
        log.info(f"Model loaded in {time.time() - t0:.2f}s")
        self.executor = ThreadPoolExecutor(max_workers=1)
        self.busy = False
        self.pending_finals = 0

    def _transcribe_sync(self, audio_float32: np.ndarray, use_vad: bool = True) -> str:
        segments, _ = self.model.transcribe(
            audio_float32,
            language="ja",
            beam_size=1,
            best_of=1,
            vad_filter=use_vad,
            vad_parameters={
                "min_silence_duration_ms": 200,
                "speech_pad_ms": 80,
            } if use_vad else None,
            condition_on_previous_text=False,
            no_speech_threshold=0.65,
        )
        texts = []
        for seg in segments:
            if seg.no_speech_prob > 0.75:
                continue
            text = seg.text.strip()
            if text and text not in HALLUCINATION_BLACKLIST:
                texts.append(text)
        return "".join(texts).strip()

    async def transcribe(self, audio_float32: np.ndarray, use_vad: bool = True) -> str:
        self.busy = True
        try:
            loop = asyncio.get_running_loop()
            return await loop.run_in_executor(self.executor, self._transcribe_sync, audio_float32, use_vad)
        finally:
            self.busy = False


def _translate_sync(text: str) -> str:
    try:
        q = urllib.parse.quote(text)
        url = f"https://translate.googleapis.com/translate_a/single?client=gtx&sl=ja&tl=zh-CN&dt=t&q={q}"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return "".join(part[0] for part in data[0] if part and part[0]).strip()
    except Exception:
        return ""


async def handle_client(websocket, transcriber: WhisperTranscriber):
    client_addr = websocket.remote_address
    log.info(f"Extension connected: {client_addr}")
    await websocket.send(json.dumps({"type": "status", "status": "connected"}))

    speech_buffer: list[np.ndarray] = []
    buffered_samples = 0
    silence_samples = 0
    has_speech = False
    last_partial_samples = 0
    last_sent_text = ""
    translate_enabled = False
    tracking_mode = False

    async def run_transcribe(audio: np.ndarray, is_final: bool, tail_silence_sec: float = 0.0):
        nonlocal last_sent_text
        if len(audio) < int(SAMPLE_RATE * 0.3):
            return
        if is_final:
            if transcriber.pending_finals >= 2:
                log.info("Skipping stale final chunk (server busy)")
                return
            transcriber.pending_finals += 1
        try:
            t0 = time.time()
            text = await transcriber.transcribe(audio, use_vad=is_final)
            infer_sec = time.time() - t0
            if not text:
                return
            if not is_final and text == last_sent_text:
                return
            last_sent_text = "" if is_final else text
            translation = ""
            if is_final:
                log.info(f"[JA] {text}")
                if translate_enabled:
                    loop = asyncio.get_running_loop()
                    translation = await loop.run_in_executor(None, _translate_sync, text)
            await websocket.send(
                json.dumps(
                    {
                        "type": "subtitle",
                        "text": text,
                        "translation": translation,
                        "is_final": is_final,
                        "lag_sec": round(tail_silence_sec + infer_sec, 3),
                    },
                    ensure_ascii=False,
                )
            )
        except websockets.exceptions.ConnectionClosed:
            pass
        except Exception as e:
            log.error(f"Transcription error: {e}")
        finally:
            if is_final:
                transcriber.pending_finals = max(0, transcriber.pending_finals - 1)

    async def flush_buffer():
        nonlocal speech_buffer, buffered_samples, silence_samples, has_speech, last_partial_samples
        if not speech_buffer or not has_speech:
            speech_buffer.clear()
            buffered_samples = 0
            silence_samples = 0
            has_speech = False
            last_partial_samples = 0
            return

        audio = np.concatenate(speech_buffer)
        tail_silence_sec = silence_samples / SAMPLE_RATE
        speech_buffer.clear()
        buffered_samples = 0
        silence_samples = 0
        has_speech = False
        last_partial_samples = 0

        asyncio.create_task(run_transcribe(audio, is_final=True, tail_silence_sec=tail_silence_sec))

    try:
        async for message in websocket:
            if isinstance(message, str):
                try:
                    data = json.loads(message)
                    if data.get("type") == "ping":
                        await websocket.send(json.dumps({"type": "pong"}))
                    elif data.get("type") == "flush":
                        await flush_buffer()
                    elif data.get("type") == "set_translate":
                        translate_enabled = bool(data.get("enabled", False))
                        log.info(f"Translation {'enabled' if translate_enabled else 'disabled'}")
                    elif data.get("type") == "set_tracking":
                        tracking_mode = bool(data.get("enabled", False))
                        log.info(f"Tracking mode {'enabled (partials skipped)' if tracking_mode else 'disabled'}")
                except json.JSONDecodeError:
                    pass
                continue

            pcm_int16 = np.frombuffer(message, dtype=np.int16)
            if pcm_int16.size == 0:
                continue
            chunk = pcm_int16.astype(np.float32) / 32768.0
            rms = float(np.sqrt(np.mean(chunk * chunk)))

            if rms >= SILENCE_RMS_THRESHOLD:
                has_speech = True
                silence_samples = 0
                speech_buffer.append(chunk)
                buffered_samples += chunk.size
            else:
                if has_speech:
                    speech_buffer.append(chunk)
                    buffered_samples += chunk.size
                    silence_samples += chunk.size

            buffered_sec = buffered_samples / SAMPLE_RATE
            silence_sec = silence_samples / SAMPLE_RATE

            if has_speech and (
                (buffered_sec >= MIN_SPEECH_SEC and silence_sec >= SILENCE_FLUSH_SEC)
                or buffered_sec >= MAX_CHUNK_SEC
            ):
                await flush_buffer()
            elif (
                has_speech
                and not tracking_mode
                and not transcriber.busy
                and buffered_sec >= MIN_SPEECH_SEC
                and (buffered_samples - last_partial_samples) / SAMPLE_RATE >= PARTIAL_INTERVAL_SEC
            ):
                last_partial_samples = buffered_samples
                audio_snapshot = np.concatenate(speech_buffer)
                asyncio.create_task(run_transcribe(audio_snapshot, is_final=False))

    except websockets.exceptions.ConnectionClosed:
        log.info(f"Extension disconnected: {client_addr}")
    except Exception as e:
        log.error(f"WebSocket error: {e}")


async def main(host: str, port: int, model_size: str):
    transcriber = WhisperTranscriber(model_size=model_size)
    log.info(f"WebSocket server listening on ws://{host}:{port}")
    async with websockets.serve(
        lambda ws: handle_client(ws, transcriber),
        host,
        port,
        max_size=2**22,
        ping_interval=30,
        ping_timeout=60,
    ):
        await asyncio.Future()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Local Japanese Subtitle Whisper Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--model", default="base", choices=["tiny", "base", "small", "medium"])
    args = parser.parse_args()

    try:
        asyncio.run(main(args.host, args.port, args.model))
    except KeyboardInterrupt:
        log.info("Server stopped.")
