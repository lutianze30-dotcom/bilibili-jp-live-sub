(() => {
  if (window.__jpSubInjected) return;
  window.__jpSubInjected = true;

  const MAX_HISTORY = 20;
  let history = [];
  let pendingText = "";
  let currentTrans = "";
  let translateEnabled = false;
  let isActive = false;

  // Local subtitle state (.srt / .ass / .vtt)
  let localCues = [];
  let localOffset = 0;
  let localTimer = null;
  let lastLocalCueIdx = -1;
  let isAutoSyncing = false;
  let hasSyncedOnce = false;
  let autoTrackPref = true;
  try {
    const savedTrack = localStorage.getItem("__jpSubAutoTrack");
    if (savedTrack === "false") autoTrackPref = false;
  } catch {}
  const HOLD_OPTIONS = [0, 0.5, 1];
  let extraHoldSec = 0.5;
  try {
    const savedHold = parseFloat(localStorage.getItem("__jpSubHoldSec"));
    if (!Number.isNaN(savedHold) && HOLD_OPTIONS.includes(savedHold)) {
      extraHoldSec = savedHold;
    }
  } catch {}

  const overlay = document.createElement("div");
  overlay.id = "jp-sub-overlay";
  overlay.innerHTML = `
    <div id="jp-sub-header">
      <div id="jp-sub-status-wrap">
        <span id="jp-sub-dot"></span>
        <span id="jp-sub-status-text">就绪</span>
      </div>
      <div id="jp-sub-actions">
        <button class="jp-sub-btn" id="jp-sub-auto-sync" style="display:none" title="开启后持续听声自动对齐时间轴，拖进度条或换半集自动拉回">追踪: 关</button>
        <button class="jp-sub-btn" id="jp-sub-offset-minus5" style="display:none" title="字幕提前 5 秒">-5s</button>
        <button class="jp-sub-btn" id="jp-sub-offset-minus" style="display:none" title="字幕提前 0.5 秒">-0.5s</button>
        <button class="jp-sub-btn" id="jp-sub-offset-plus" style="display:none" title="字幕延后 0.5 秒">+0.5s</button>
        <button class="jp-sub-btn" id="jp-sub-offset-plus5" style="display:none" title="字幕延后 5 秒">+5s</button>
        <button class="jp-sub-btn" id="jp-sub-hold-btn" style="display:none" title="点击切换字幕额外停留时间">停留: +1.5s</button>
        <button class="jp-sub-btn" id="jp-sub-trans-btn" title="开启/关闭中文翻译">译: 关</button>
        <button class="jp-sub-btn primary" id="jp-sub-toggle">暂停</button>
        <button class="jp-sub-btn" id="jp-sub-copy">复制最近</button>
        <button class="jp-sub-btn" id="jp-sub-clear">清空</button>
        <button class="jp-sub-btn" id="jp-sub-close" title="隐藏字幕窗">×</button>
      </div>
    </div>
    <div id="jp-sub-body">
      <div class="jp-sub-placeholder">等待日文语音输入...</div>
    </div>
    <div id="jp-sub-resize-handle" title="拖动右下角缩放字幕框与字体大小"></div>
  `;

  function mountOverlay() {
    const parent = document.fullscreenElement || document.documentElement;
    if (overlay.parentElement !== parent) {
      parent.appendChild(overlay);
    }
  }
  mountOverlay();
  document.addEventListener("fullscreenchange", mountOverlay);

  const dotEl = overlay.querySelector("#jp-sub-dot");
  const statusEl = overlay.querySelector("#jp-sub-status-text");
  const bodyEl = overlay.querySelector("#jp-sub-body");
  const autoSyncBtn = overlay.querySelector("#jp-sub-auto-sync");
  const minus5Btn = overlay.querySelector("#jp-sub-offset-minus5");
  const minusBtn = overlay.querySelector("#jp-sub-offset-minus");
  const plusBtn = overlay.querySelector("#jp-sub-offset-plus");
  const plus5Btn = overlay.querySelector("#jp-sub-offset-plus5");
  const holdBtn = overlay.querySelector("#jp-sub-hold-btn");
  const transBtn = overlay.querySelector("#jp-sub-trans-btn");
  const toggleBtn = overlay.querySelector("#jp-sub-toggle");
  const copyBtn = overlay.querySelector("#jp-sub-copy");
  const clearBtn = overlay.querySelector("#jp-sub-clear");
  const closeBtn = overlay.querySelector("#jp-sub-close");
  const resizeHandle = overlay.querySelector("#jp-sub-resize-handle");

  function applyBoxWidth(widthPx) {
    const clamped = Math.max(360, Math.min(window.innerWidth * 0.96, widthPx));
    const jpSize = Math.max(16, Math.min(56, Math.round((clamped / 920) * 28)));
    const transSize = Math.max(12, Math.round(jpSize * 0.68));
    overlay.style.width = clamped + "px";
    overlay.style.setProperty("--jp-font-size", jpSize + "px");
    overlay.style.setProperty("--jp-trans-size", transSize + "px");
  }

  try {
    const savedWidth = parseFloat(localStorage.getItem("__jpSubWidth"));
    if (savedWidth > 0) applyBoxWidth(savedWidth);
  } catch {}

  function parseTimestamp(str) {
    // Supports HH:MM:SS,mmm / HH:MM:SS.mmm / H:MM:SS.cc (ASS)
    const m = str.trim().match(/(\d+):(\d{1,2}):(\d{1,2})(?:[.,](\d+))?/);
    if (!m) return 0;
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    const sec = parseInt(m[3], 10);
    let ms = 0;
    if (m[4]) {
      const frac = m[4];
      ms = frac.length === 2 ? parseInt(frac, 10) * 10 : parseInt(frac.slice(0, 3).padEnd(3, "0"), 10);
    }
    return h * 3600 + min * 60 + sec + ms / 1000;
  }

  function parseSubtitles(content, filename) {
    const lower = (filename || "").toLowerCase();
    const cues = [];
    if (lower.endsWith(".ass") || lower.endsWith(".ssa") || content.includes("[Events]")) {
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        if (!line.startsWith("Dialogue:")) continue;
        const parts = line.slice(9).split(",");
        if (parts.length < 10) continue;
        const start = parseTimestamp(parts[1]);
        const end = parseTimestamp(parts[2]);
        const rawText = parts.slice(9).join(",");
        const cleanText = rawText
          .replace(/\{[^}]*\}/g, "")
          .replace(/\\N/g, "\n")
          .replace(/\\n/g, "\n")
          .trim();
        if (cleanText) {
          cues.push({ start, end, text: cleanText });
        }
      }
    } else {
      // SRT / VTT
      const blocks = content.replace(/^\uFEFF/, "").split(/\r?\n\r?\n+/);
      for (const block of blocks) {
        const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length < 2) continue;
        const timeLineIdx = lines.findIndex((l) => l.includes("-->"));
        if (timeLineIdx === -1) continue;
        const [startStr, endStr] = lines[timeLineIdx].split("-->");
        const start = parseTimestamp(startStr);
        const end = parseTimestamp(endStr);
        const text = lines
          .slice(timeLineIdx + 1)
          .join("\n")
          .replace(/<[^>]+>/g, "")
          .trim();
        if (text) {
          cues.push({ start, end, text });
        }
      }
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  function renderSubtitles() {
    const currentText = pendingText || (history.length > 0 ? history[history.length - 1] : "");
    if (!currentText) {
      if (localCues.length > 0) {
        bodyEl.innerHTML = "";
      } else {
        bodyEl.innerHTML = `<div class="jp-sub-placeholder">等待日文语音输入...</div>`;
      }
      return;
    }
    bodyEl.innerHTML = "";
    const div = document.createElement("div");
    div.className = "jp-sub-line" + (pendingText ? " interim" : "");
    div.textContent = currentText;
    bodyEl.appendChild(div);

    if (translateEnabled && currentTrans && !pendingText) {
      const tDiv = document.createElement("div");
      tDiv.className = "jp-sub-trans";
      tDiv.textContent = currentTrans;
      bodyEl.appendChild(tDiv);
    }
  }

  function setStatus(active, text, isError = false) {
    isActive = active;
    statusEl.textContent = text || (active ? "监听中" : "已暂停");
    dotEl.className = "";
    if (isError) {
      dotEl.classList.add("error");
    } else if (active) {
      dotEl.classList.add("active");
    }
    toggleBtn.textContent = active ? "暂停" : "继续";
  }

  function stopLocalSync() {
    if (localTimer) {
      clearInterval(localTimer);
      localTimer = null;
    }
    localCues = [];
    lastLocalCueIdx = -1;
    isAutoSyncing = false;
    hasSyncedOnce = false;
    autoSyncBtn.style.display = "none";
    autoSyncBtn.textContent = "追踪: 关";
    autoSyncBtn.classList.remove("on");
    minus5Btn.style.display = "none";
    minusBtn.style.display = "none";
    plusBtn.style.display = "none";
    plus5Btn.style.display = "none";
    holdBtn.style.display = "none";
  }

  function updateHoldBtnLabel() {
    holdBtn.textContent = extraHoldSec >= 999 ? "停留: 常驻" : `停留: +${extraHoldSec}s`;
  }

  function normalizeJp(str) {
    return str
      .replace(/[（(][^）)]*[）)]/g, "")
      .replace(/[\s、。！？・「」『』（）()….,!?~―ー\n]/g, "");
  }

  function bigramScore(a, b) {
    if (!a || !b) return 0;
    if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
    const setA = new Set();
    for (let i = 0; i < a.length - 1; i++) setA.add(a.slice(i, i + 2));
    let hits = 0;
    const lenB = b.length - 1;
    for (let i = 0; i < lenB; i++) {
      if (setA.has(b.slice(i, i + 2))) hits++;
    }
    return (2 * hits) / (setA.size + lenB);
  }

  function matchBestCue(heardText, cues, videoTime, currentOffset) {
    const cleanHeard = normalizeJp(heardText);
    if (cleanHeard.length < 4) return null;
    const shortQuery = cleanHeard.length < 6;
    const expectedTime = videoTime + currentOffset;
    let bestCue = null;
    let bestEnd = 0;
    let bestRawScore = 0;
    let bestTotal = 0;

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      const dist = Math.abs(cue.start - expectedTime);
      if (shortQuery && dist > 30) continue;

      const clean1 = normalizeJp(cue.text);
      const canMergeNext = i + 1 < cues.length && (cues[i + 1].start - cue.end <= 1.5);
      const clean2 = canMergeNext ? clean1 + normalizeJp(cues[i + 1].text) : "";
      if (clean1.length < 3) continue;

      let score = bigramScore(cleanHeard, clean1);
      let matchedEnd = cue.end;
      if (clean2) {
        const s2 = bigramScore(cleanHeard, clean2);
        if (s2 > score) {
          score = s2;
          matchedEnd = cues[i + 1].end;
        }
      }
      if (!shortQuery && (clean1.includes(cleanHeard) || cleanHeard.includes(clean1))) {
        score = Math.max(score, 0.78);
      }

      const inLocalWindow = dist <= 240;
      const minRequired = shortQuery ? 0.65 : (inLocalWindow ? 0.35 : 0.50);
      const timeBonus = inLocalWindow ? 0.12 : dist < 480 ? 0.04 : 0;

      if (score >= minRequired && score + timeBonus > bestTotal) {
        bestTotal = score + timeBonus;
        bestRawScore = score;
        bestCue = cue;
        bestEnd = matchedEnd;
      }
    }
    return bestCue ? { cue: bestCue, matchedEnd: bestEnd, score: bestRawScore } : null;
  }

  function getActiveVideo() {
    const playerVideo = document.querySelector(".bpx-player-video-wrap video, #bilibili-player video");
    if (playerVideo && playerVideo.duration > 0) return playerVideo;
    const videos = Array.from(document.querySelectorAll("video"));
    return videos.find((v) => v.duration > 0 && !v.ended) || videos[0] || null;
  }

  function startLocalSync(cues, filename) {
    stopLocalSync();
    localCues = cues;
    localOffset = 0;
    hasSyncedOnce = false;
    history = [];
    pendingText = "";
    currentTrans = "";

    autoSyncBtn.style.display = "inline-block";
    minus5Btn.style.display = "inline-block";
    minusBtn.style.display = "inline-block";
    plusBtn.style.display = "inline-block";
    plus5Btn.style.display = "inline-block";
    holdBtn.style.display = "inline-block";
    updateHoldBtnLabel();
    overlay.classList.add("visible");
    setStatus(true, `本地字幕: ${filename} (${cues.length}句)`);

    if (autoTrackPref) {
      isAutoSyncing = true;
      hasSyncedOnce = false;
      autoSyncBtn.textContent = "追踪: 开";
      autoSyncBtn.classList.add("on");
      chrome.runtime.sendMessage({ type: "SET_TRACKING", enabled: true });
      chrome.runtime.sendMessage({ type: "START_CAPTURE" }, (res) => {
        if (res && !res.ok) {
          // If capture wasn't already running and needs popup gesture, keep button state clear
          isAutoSyncing = false;
          autoSyncBtn.textContent = "追踪: 关";
          autoSyncBtn.classList.remove("on");
        } else {
          chrome.runtime.sendMessage({ type: "SET_TRACKING", enabled: true });
        }
      });
    }

    localTimer = setInterval(() => {
      const video = getActiveVideo();
      if (!video || localCues.length === 0) return;
      const t = video.currentTime + localOffset;
      let matchedIdx = -1;
      for (let i = 0; i < localCues.length; i++) {
        if (localCues[i].start > t) break;
        if (t >= localCues[i].start && t <= localCues[i].end + extraHoldSec) {
          matchedIdx = i;
        }
      }
      if (matchedIdx !== lastLocalCueIdx) {
        lastLocalCueIdx = matchedIdx;
        if (matchedIdx !== -1) {
          const text = localCues[matchedIdx].text;
          history.push(text);
          if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
          renderSubtitles();
        } else {
          bodyEl.innerHTML = "";
        }
      }
    }, 100);
  }

  // Draggable & Resizable logic
  let isDragging = false;
  let isResizing = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;
  let origWidth = 0;
  let origHeight = 0;

  resizeHandle.addEventListener("mousedown", (e) => {
    isResizing = true;
    const rect = overlay.getBoundingClientRect();
    overlay.style.transform = "none";
    overlay.style.bottom = "auto";
    overlay.style.left = rect.left + "px";
    overlay.style.top = rect.top + "px";
    startX = e.clientX;
    startY = e.clientY;
    origWidth = rect.width;
    origHeight = rect.height;
    e.preventDefault();
    e.stopPropagation();
  });

  overlay.addEventListener("mousedown", (e) => {
    if (e.target === resizeHandle || e.target.closest("button") || e.target.classList.contains("jp-sub-line") || e.target.classList.contains("jp-sub-trans")) return;
    isDragging = true;
    const rect = overlay.getBoundingClientRect();
    overlay.style.transform = "none";
    overlay.style.bottom = "auto";
    overlay.style.left = rect.left + "px";
    overlay.style.top = rect.top + "px";
    startX = e.clientX;
    startY = e.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    e.preventDefault();
  });

  window.addEventListener("mousemove", (e) => {
    if (isResizing) {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      // Scale box by whichever drag direction is larger so dragging wider or taller both enlarge font
      const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy * 3;
      applyBoxWidth(origWidth + delta);
      return;
    }
    if (!isDragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    overlay.style.left = Math.max(0, Math.min(window.innerWidth - 120, origLeft + dx)) + "px";
    overlay.style.top = Math.max(0, Math.min(window.innerHeight - 60, origTop + dy)) + "px";
  });

  window.addEventListener("mouseup", () => {
    if (isResizing) {
      isResizing = false;
      try {
        localStorage.setItem("__jpSubWidth", String(overlay.getBoundingClientRect().width));
      } catch {}
    }
    isDragging = false;
  });

  function adjustOffset(delta) {
    localOffset += delta;
    statusEl.textContent = `本地字幕偏移: ${localOffset > 0 ? "+" : ""}${localOffset.toFixed(1)}s`;
  }

  autoSyncBtn.addEventListener("click", () => {
    if (localCues.length === 0) return;
    if (isAutoSyncing) {
      isAutoSyncing = false;
      autoTrackPref = false;
      try { localStorage.setItem("__jpSubAutoTrack", "false"); } catch {}
      autoSyncBtn.textContent = "追踪: 关";
      autoSyncBtn.classList.remove("on");
      chrome.runtime.sendMessage({ type: "SET_TRACKING", enabled: false });
      chrome.runtime.sendMessage({ type: "STOP_CAPTURE" });
      setStatus(true, `本地字幕 (偏移 ${localOffset > 0 ? "+" : ""}${localOffset.toFixed(1)}s)`);
      return;
    }
    isAutoSyncing = true;
    hasSyncedOnce = false;
    autoTrackPref = true;
    try { localStorage.setItem("__jpSubAutoTrack", "true"); } catch {}
    autoSyncBtn.textContent = "追踪: 开";
    autoSyncBtn.classList.add("on");
    setStatus(true, "持续听声追踪中，错位会自动拉回...");
    chrome.runtime.sendMessage({ type: "SET_TRACKING", enabled: true });
    chrome.runtime.sendMessage({ type: "START_CAPTURE" }, (res) => {
      if (res && !res.ok) {
        isAutoSyncing = false;
        autoSyncBtn.textContent = "追踪: 关";
        autoSyncBtn.classList.remove("on");
        chrome.runtime.sendMessage({ type: "SET_TRACKING", enabled: false });
        setStatus(false, "请先点一次右上角插件图标再开启追踪", true);
      } else {
        chrome.runtime.sendMessage({ type: "SET_TRACKING", enabled: true });
      }
    });
  });

  minus5Btn.addEventListener("click", () => adjustOffset(-5));
  minusBtn.addEventListener("click", () => adjustOffset(-0.5));
  plusBtn.addEventListener("click", () => adjustOffset(0.5));
  plus5Btn.addEventListener("click", () => adjustOffset(5));

  holdBtn.addEventListener("click", () => {
    const idx = HOLD_OPTIONS.indexOf(extraHoldSec);
    extraHoldSec = HOLD_OPTIONS[(idx + 1) % HOLD_OPTIONS.length];
    updateHoldBtnLabel();
    lastLocalCueIdx = -1;
    try {
      localStorage.setItem("__jpSubHoldSec", String(extraHoldSec));
    } catch {}
  });

  transBtn.addEventListener("click", () => {
    translateEnabled = !translateEnabled;
    transBtn.textContent = translateEnabled ? "译: 开" : "译: 关";
    transBtn.classList.toggle("on", translateEnabled);
    if (!translateEnabled) currentTrans = "";
    renderSubtitles();
    chrome.runtime.sendMessage({ type: "SET_TRANSLATE", enabled: translateEnabled });
  });

  toggleBtn.addEventListener("click", () => {
    if (isActive) {
      chrome.runtime.sendMessage({ type: "STOP_CAPTURE" });
    } else {
      stopLocalSync();
      chrome.runtime.sendMessage({ type: "START_CAPTURE" }, (res) => {
        if (res && !res.ok) {
          setStatus(false, "请点击浏览器右上角插件图标启动", true);
        }
      });
    }
  });

  clearBtn.addEventListener("click", () => {
    stopLocalSync();
    history = [];
    pendingText = "";
    currentTrans = "";
    renderSubtitles();
  });

  copyBtn.addEventListener("click", async () => {
    const toCopy = history.slice(-5).join("\n");
    if (!toCopy) return;
    try {
      await navigator.clipboard.writeText(toCopy);
      const old = copyBtn.textContent;
      copyBtn.textContent = "已复制!";
      setTimeout(() => (copyBtn.textContent = old), 1500);
    } catch {
      copyBtn.textContent = "复制失败";
      setTimeout(() => (copyBtn.textContent = "复制最近"), 1500);
    }
  });

  closeBtn.addEventListener("click", () => {
    overlay.classList.remove("visible");
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "PING") {
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "SHOW_OVERLAY") {
      overlay.classList.add("visible");
      return false;
    }
    if (msg.type === "LOAD_LOCAL_SUBTITLE") {
      const cues = parseSubtitles(msg.content, msg.filename);
      if (cues.length === 0) {
        overlay.classList.add("visible");
        setStatus(false, "字幕解析失败，请确认是有效的 .srt / .ass 文件", true);
      } else {
        startLocalSync(cues, msg.filename);
      }
      return false;
    }
    if (msg.type === "SUBTITLE_STATE") {
      if (msg.active && localCues.length === 0) {
        setStatus(msg.active, msg.statusText);
      } else if (msg.active && localCues.length > 0 && isAutoSyncing) {
        chrome.runtime.sendMessage({ type: "SET_TRACKING", enabled: true });
      } else if (!msg.active && localCues.length === 0) {
        setStatus(msg.active, msg.statusText);
      }
      overlay.classList.add("visible");
      return false;
    }
    if (msg.type === "WS_STATUS") {
      setStatus(isActive, msg.statusText, msg.status === "error" || msg.status === "disconnected");
      return false;
    }
    if (msg.type === "NEW_SUBTITLE" && msg.text) {
      if (localCues.length > 0) {
        if (isAutoSyncing && msg.isFinal !== false) {
          const cleanHeard = normalizeJp(msg.text);
          if (cleanHeard.length < 4) return false;
          const video = getActiveVideo();
          const curTime = video ? video.currentTime : 0;
          const match = matchBestCue(msg.text, localCues, curTime, localOffset);
          if (match) {
            const lag = typeof msg.lagSec === "number" ? msg.lagSec : 0.8;
            const rate = video && video.playbackRate > 0 ? video.playbackRate : 1;
            const candidateOffset = match.matchedEnd - curTime + lag * rate + 0.1;
            const drift = Math.abs(candidateOffset - localOffset);
            if (!hasSyncedOnce || (match.score >= 0.55 && drift > 1.2)) {
              localOffset = candidateOffset;
              hasSyncedOnce = true;
              lastLocalCueIdx = -1;
              setStatus(true, `追踪已对齐 (${localOffset > 0 ? "+" : ""}${localOffset.toFixed(1)}s)`);
            }
          }
        }
        return false;
      }
      overlay.classList.add("visible");
      if (msg.isFinal === false) {
        pendingText = msg.text;
        currentTrans = "";
      } else {
        pendingText = "";
        currentTrans = msg.translation || "";
        history.push(msg.text);
        if (history.length > MAX_HISTORY) {
          history = history.slice(-MAX_HISTORY);
        }
      }
      renderSubtitles();
      return false;
    }
    return false;
  });
})();
