@echo off
chcp 65001 >nul
echo ==========================================
echo  B站日文字幕识别后端 - 依赖安装脚本
echo ==========================================
python --version
if errorlevel 1 (
    echo [错误] 未检测到 Python，请先安装 Python 3.10+ 并添加到 PATH。
    pause
    exit /b 1
)

echo.
echo 正在安装 faster-whisper, websockets, numpy ...
pip install -U faster-whisper websockets numpy -i https://pypi.tuna.tsinghua.edu.cn/simple
if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络连接。
    pause
    exit /b 1
)

echo.
echo [完成] 所有依赖已安装完毕！现在可以运行 start_server.bat 启动服务。
pause
