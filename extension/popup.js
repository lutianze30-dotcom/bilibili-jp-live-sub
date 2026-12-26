const statusBox = document.getElementById("status-box");
const toggleBtn = document.getElementById("btn-toggle");
const importBtn = document.getElementById("btn-import-sub");
const fileInput = document.getElementById("file-sub-input");
const showBtn = document.getElementById("btn-show");
const serverBtn = document.getElementById("btn-server");

let isCapturing = false;
let serverRunning = false;

function refreshServerBtn() {
  chrome.runtime.sendMessage({ type: "NATIVE_SERVER_CMD", action: "status" }, (res) => {
    if (res && res.error) {
      serverBtn.textContent = "后台自启异常: " + res.error;
      serverBtn.classList.remove("running");
      return;
    }
    serverRunning = !!(res && res.running);
    if (serverRunning) {
      serverBtn.textContent = "后台服务：运行中（点击关闭）";
      serverBtn.classList.add("running");
    } else {
      serverBtn.textContent = "后台服务：未运行（点击启动）";
      serverBtn.classList.remove("running");
    }
  });
}
refreshServerBtn();

serverBtn.addEventListener("click", () => {
  const action = serverRunning ? "stop_server" : "ensure_server";
  serverBtn.textContent = serverRunning ? "正在关闭..." : "正在静默启动...";
  chrome.runtime.sendMessage({ type: "NATIVE_SERVER_CMD", action }, () => {
    refreshServerBtn();
  });
});

function updateUI(state) {
  isCapturing = !!state.isCapturing;
  statusBox.textContent = "状态：" + (state.statusText || (isCapturing ? "监听中" : "未启动"));
  if (isCapturing) {
    toggleBtn.textContent = "停止捕获";
    toggleBtn.classList.add("active");
  } else {
    toggleBtn.textContent = "开始捕获当前标签页";
    toggleBtn.classList.remove("active");
  }
}

chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
  if (res) updateUI(res);
});

toggleBtn.addEventListener("click", async () => {
  if (isCapturing) {
    await chrome.runtime.sendMessage({ type: "STOP_CAPTURE" });
    updateUI({ isCapturing: false, statusText: "已暂停" });
  } else {
    statusBox.textContent = "状态：正在启动捕获...";
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    chrome.runtime.sendMessage({ type: "START_CAPTURE", tabId: tab?.id, forceRestart: true }, (res) => {
      if (res && res.ok) {
        updateUI({ isCapturing: true, statusText: "正在连接本地服务..." });
      } else {
        statusBox.textContent = "状态：" + (res?.error || "启动失败，请确认当前是普通网页标签");
      }
    });
  }
});

importBtn.addEventListener("click", () => {
  fileInput.value = "";
  fileInput.click();
});

fileInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  chrome.runtime.sendMessage(
    { type: "LOAD_LOCAL_SUBTITLE", filename: file.name, content: text },
    (res) => {
      if (res && res.ok) {
        statusBox.textContent = "状态：已加载本地字幕 " + file.name;
      } else {
        statusBox.textContent = "状态：" + (res?.error || "导入失败");
      }
    }
  );
});

showBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "SHOW_OVERLAY" });
});
