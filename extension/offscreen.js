const TARGET_SAMPLE_RATE = 16000;
const WS_URL = "ws://127.0.0.1:8765";

let mediaStream = null;
let audioCtx = null;
let sourceNode = null;
let processorNode = null;
let ws = null;
let reconnectTimer = null;
let isStopping = false;
let trackingEnabled = false;

function sendStatus(status, statusText) {
  chrome.runtime.sendMessage({
    type: "OFFSCREEN_STATUS",
    status,
    statusText,
  }).catch(() => {});
}

function downsampleToInt16(float32Array, inputSampleRate) {
  if (inputSampleRate === TARGET_SAMPLE_RATE) {
    const out = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i++) {
      const s = Math.max(-1, Math.min(1, float32Array[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const newLength = Math.floor(float32Array.length / ratio);
  const out = new Int16Array(newLength);

  for (let i = 0; i < newLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = float32Array[idx] || 0;
    const s1 = float32Array[Math.min(idx + 1, float32Array.length - 1)] || 0;
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

function connectWebSocket() {
  if (isStopping) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  sendStatus("connecting", "正在连接本地识别服务...");
  ws = new WebSocket(WS_URL);
  ws.binaryType = "arraybuffer";

  ws.onopen = () => {
    sendStatus("connected", "监听中");
    if (trackingEnabled) {
      ws.send(JSON.stringify({ type: "set_tracking", enabled: true }));
    }
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === "subtitle" && data.text) {
        chrome.runtime.sendMessage({
          type: "OFFSCREEN_SUBTITLE",
          text: data.text,
          translation: data.translation || "",
          isFinal: data.is_final !== false,
          lagSec: typeof data.lag_sec === "number" ? data.lag_sec : 0.8,
        }).catch(() => {});
      }
    } catch {
      // Ignore malformed message
    }
  };

  ws.onerror = () => {
    sendStatus("error", "未连接本地服务 (请先运行 start_server.bat)");
  };

  ws.onclose = () => {
    if (!isStopping) {
      sendStatus("disconnected", "本地服务断开，正在重连...");
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectWebSocket, 2000);
    }
  };
}

async function startAudio(streamId) {
  await stopAudio();
  isStopping = false;

  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  audioCtx = new AudioContext();
  sourceNode = audioCtx.createMediaStreamSource(mediaStream);

  // Route audio back to speakers so the user can still hear Bilibili
  sourceNode.connect(audioCtx.destination);

  // Process audio in 4096-sample frames (~85ms @ 48kHz)
  processorNode = audioCtx.createScriptProcessor(4096, 1, 1);
  processorNode.onaudioprocess = (e) => {
    if (isStopping || !ws || ws.readyState !== WebSocket.OPEN) return;
    const input = e.inputBuffer.getChannelData(0);
    const int16 = downsampleToInt16(input, audioCtx.sampleRate);
    ws.send(int16.buffer);
  };

  sourceNode.connect(processorNode);
  // ScriptProcessorNode needs a destination connection in Chrome to fire onaudioprocess
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  processorNode.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  connectWebSocket();
}

async function stopAudio() {
  isStopping = true;
  clearTimeout(reconnectTimer);

  if (ws) {
    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "flush" }));
      }
      ws.close();
    } catch {}
    ws = null;
  }

  if (processorNode) {
    try { processorNode.disconnect(); } catch {}
    processorNode = null;
  }
  if (sourceNode) {
    try { sourceNode.disconnect(); } catch {}
    sourceNode = null;
  }
  if (audioCtx) {
    try { await audioCtx.close(); } catch {}
    audioCtx = null;
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== "offscreen") return false;

  if (msg.type === "START_AUDIO") {
    startAudio(msg.streamId)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        sendStatus("error", "音频捕获失败: " + err.message);
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (msg.type === "STOP_AUDIO") {
    stopAudio().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "SET_TRANSLATE") {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "set_translate", enabled: !!msg.enabled }));
    }
    return false;
  }

  if (msg.type === "GET_AUDIO_STATUS") {
    const active = !isStopping && !!mediaStream && mediaStream.getTracks().some((t) => t.readyState === "live");
    sendResponse({
      active,
      wsConnected: !!ws && ws.readyState === WebSocket.OPEN,
      trackingEnabled,
    });
    return false;
  }

  if (msg.type === "SET_TRACKING") {
    trackingEnabled = !!msg.enabled;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "set_tracking", enabled: trackingEnabled }));
    }
    return false;
  }

  return false;
});
