@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo 正在启动产线数字孪生服务...
start "数字孪生-服务窗口" cmd /c "npm run server"

echo 等待服务就绪...
timeout /t 5 >nul

start "" http://127.0.0.1:5174

echo.
echo 已在浏览器打开 http://127.0.0.1:5174
echo 关闭本窗口不会停止服务；如需停止，关掉"数字孪生-服务窗口"即可。
timeout /t 3 >nul