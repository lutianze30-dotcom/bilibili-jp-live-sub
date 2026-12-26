@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==========================================
echo  正在启动本地日文实时字幕识别服务...
echo  默认模型: small (高精度追踪 CPU int8 加速)
echo  如需极速纯实时模式可改为: python server.py --model base
echo ==========================================
if "%HF_ENDPOINT%"=="" set HF_ENDPOINT=https://hf-mirror.com
python server.py --model small
pause
