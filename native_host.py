import json
import os
import socket
import struct
import subprocess
import sys
import time

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PID_FILE = os.path.join(BASE_DIR, "server.pid")
LOG_FILE = os.path.join(BASE_DIR, "server.log")


def read_message():
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    data = sys.stdin.buffer.read(msg_len)
    return json.loads(data.decode("utf-8"))


def send_message(obj):
    encoded = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def is_port_open(host="127.0.0.1", port=8765) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.3):
            return True
    except OSError:
        return False


def start_server():
    if is_port_open():
        return {"ok": True, "status": "already_running"}

    python_exe = sys.executable
    pythonw_exe = os.path.join(os.path.dirname(python_exe), "pythonw.exe")
    exe = pythonw_exe if os.path.exists(pythonw_exe) else python_exe

    env = os.environ.copy()
    env.setdefault("HF_ENDPOINT", "https://hf-mirror.com")

    creation_flags = 0x08000000 | 0x00000008  # CREATE_NO_WINDOW | DETACHED_PROCESS
    log_fp = open(LOG_FILE, "a", encoding="utf-8")
    proc = subprocess.Popen(
        [exe, os.path.join(BASE_DIR, "server.py"), "--model", "small"],
        cwd=BASE_DIR,
        env=env,
        stdout=log_fp,
        stderr=log_fp,
        stdin=subprocess.DEVNULL,
        creationflags=creation_flags,
        close_fds=True,
    )
    with open(PID_FILE, "w", encoding="utf-8") as f:
        f.write(str(proc.pid))

    for _ in range(30):
        if is_port_open():
            return {"ok": True, "status": "started", "pid": proc.pid}
        if proc.poll() is not None:
            return {"ok": False, "error": "server_exited"}
        time.sleep(0.5)

    return {"ok": False, "error": "timeout"}


def stop_server():
    stopped = False
    if os.path.exists(PID_FILE):
        try:
            pid = int(open(PID_FILE, "r", encoding="utf-8").read().strip())
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/F", "/T"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=0x08000000,
            )
            os.remove(PID_FILE)
            stopped = True
        except Exception:
            pass
    return {"ok": True, "status": "stopped" if stopped else "not_running"}


def main():
    msg = read_message()
    if not msg:
        return
    action = msg.get("action")
    if action == "ensure_server":
        send_message(start_server())
    elif action == "stop_server":
        send_message(stop_server())
    elif action == "status":
        send_message({"ok": True, "running": is_port_open()})
    else:
        send_message({"ok": False, "error": "unknown_action"})


if __name__ == "__main__":
    main()
