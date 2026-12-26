const NATIVE_HOST = "com.jpsub.whisper";

function callNativeHost(payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST, payload, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(resp || { ok: false });
        }
      });
    } catch (e) {
      resolve({ ok: false, error: e?.message || String(e) });
    }
  });
}

let state = {
  isCapturing: false,
  capturingTabId: null,
  statusText: "未启动",
};

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL("offscreen.html");
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    if (contexts.length > 0) return;
  }
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Capture Bilibili tab audio for local Japanese Whisper transcription",
  });
}

async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "PING" });
  } catch {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["content.css"] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  }
}

async function getOffscreenAudioStatus() {
  try {
    const res = await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "GET_AUDIO_STATUS",
    });
    return res || { active: false };
  } catch {
    return { active: false };
  }
}

async function startCapture(tabId, { forceRestart = false } = {}) {
  const offscreenStatus = await getOffscreenAudioStatus();
  if (!forceRestart && offscreenStatus.active) {
    // Reuse existing tab audio capture (survives MV3 service worker restarts)
    if (state.capturingTabId === tabId || state.capturingTabId === null) {
      state.isCapturing = true;
      state.capturingTabId = tabId;
      state.statusText = "监听中";
      await ensureContentScript(tabId);
      return { ok: true, reused: true };
    }
  }

  if (state.isCapturing || offscreenStatus.active) {
    await stopCapture();
  }

  await ensureContentScript(tabId);
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });

  state.statusText = "正在自动拉起本地识别服务...";
  chrome.tabs.sendMessage(tabId, {
    type: "SUBTITLE_STATE",
    active: true,
    statusText: state.statusText,
  }).catch(() => {});

  // Silently ensure local faster-whisper server is running (no terminal window needed)
  await callNativeHost({ action: "ensure_server" });

  await ensureOffscreenDocument();

  state.isCapturing = true;
  state.capturingTabId = tabId;
  state.statusText = "正在连接本地服务...";

  await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "START_AUDIO",
    streamId,
  });

  chrome.tabs.sendMessage(tabId, {
    type: "SUBTITLE_STATE",
    active: true,
    statusText: state.statusText,
  }).catch(() => {});

  return { ok: true };
}

async function stopCapture() {
  const prevTabId = state.capturingTabId;
  state.isCapturing = false;
  state.capturingTabId = null;
  state.statusText = "已暂停";

  try {
    await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "STOP_AUDIO",
    });
  } catch {
    // Offscreen might not exist
  }

  if (prevTabId !== null) {
    chrome.tabs.sendMessage(prevTabId, {
      type: "SUBTITLE_STATE",
      active: false,
      statusText: state.statusText,
    }).catch(() => {});
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === "offscreen") return false;

  if (msg.type === "START_CAPTURE") {
    (async () => {
      try {
        let tabId = msg.tabId || sender?.tab?.id;
        if (!tabId) {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          tabId = tab?.id;
        }
        if (!tabId) {
          sendResponse({ ok: false, error: "未找到当前标签页" });
          return;
        }
        const res = await startCapture(tabId, { forceRestart: !!msg.forceRestart });
        sendResponse(res);
      } catch (err) {
        state.isCapturing = false;
        state.capturingTabId = null;
        state.statusText = "启动失败: " + (err?.message || err);
        sendResponse({ ok: false, error: state.statusText });
      }
    })();
    return true;
  }

  if (msg.type === "STOP_CAPTURE") {
    stopCapture().then(sendResponse);
    return true;
  }

  if (msg.type === "GET_STATE") {
    sendResponse(state);
    return false;
  }

  if (msg.type === "NATIVE_SERVER_CMD") {
    callNativeHost({ action: msg.action }).then(sendResponse);
    return true;
  }

  if (msg.type === "SHOW_OVERLAY") {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id) {
        await ensureContentScript(tab.id);
        chrome.tabs.sendMessage(tab.id, { type: "SHOW_OVERLAY" }).catch(() => {});
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === "LOAD_LOCAL_SUBTITLE") {
    (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) {
          sendResponse({ ok: false, error: "未找到当前标签页" });
          return;
        }
        await ensureContentScript(tab.id);
        await chrome.tabs.sendMessage(tab.id, {
          type: "LOAD_LOCAL_SUBTITLE",
          filename: msg.filename,
          content: msg.content,
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || "无法发送到当前页面" });
      }
    })();
    return true;
  }

  if (msg.type === "SET_TRANSLATE") {
    chrome.runtime.sendMessage({
      target: "offscreen",
      type: "SET_TRANSLATE",
      enabled: !!msg.enabled,
    }).catch(() => {});
    return false;
  }

  if (msg.type === "SET_TRACKING") {
    chrome.runtime.sendMessage({
      target: "offscreen",
      type: "SET_TRACKING",
      enabled: !!msg.enabled,
    }).catch(() => {});
    return false;
  }

  if (msg.type === "OFFSCREEN_SUBTITLE") {
    if (state.capturingTabId !== null) {
      chrome.tabs.sendMessage(state.capturingTabId, {
        type: "NEW_SUBTITLE",
        text: msg.text,
        translation: msg.translation || "",
        isFinal: msg.isFinal !== false,
        lagSec: msg.lagSec || 0.8,
      }).catch(() => {});
    }
    return false;
  }

  if (msg.type === "OFFSCREEN_STATUS") {
    state.statusText = msg.statusText;
    if (state.capturingTabId !== null) {
      chrome.tabs.sendMessage(state.capturingTabId, {
        type: "WS_STATUS",
        status: msg.status,
        statusText: msg.statusText,
      }).catch(() => {});
    }
    return false;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (state.isCapturing && state.capturingTabId === tabId) {
    stopCapture();
  }
});
