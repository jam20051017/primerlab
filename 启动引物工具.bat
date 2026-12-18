@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"
title PrimerLab 引物工具
if not exist "app.py" goto notextracted
if exist "runtime\python.exe" goto embedded
if exist "runtime\" goto runtimebroken
if exist ".venv\Scripts\python.exe" goto venv
goto setup

:embedded
echo 正在启动 PrimerLab，浏览器会自动打开……
echo 使用期间请不要关掉这个黑色窗口，关掉即停止服务。
echo.
runtime\python.exe -c "import flask, werkzeug, Bio, openpyxl" >nul 2>&1
if errorlevel 1 goto envbroken
runtime\python.exe app.py %*
goto done

:venv
echo 正在启动 PrimerLab，浏览器会自动打开……
echo 使用期间请不要关掉这个黑色窗口，关掉即停止服务。
echo.
".venv\Scripts\python.exe" app.py %*
goto done

:done
echo.
echo 服务已停止，可以关掉这个窗口了。
call :write_diag
pause
exit /b 0

:setup
echo [1/2] 正在准备运行环境，请稍候……
where python >nul 2>nul
if errorlevel 1 goto nopython
python -m venv .venv
if errorlevel 1 goto venvfail
".venv\Scripts\python.exe" -m pip install -q -r requirements.txt
if errorlevel 1 goto pipfail
goto venv

:notextracted
echo.
echo 【错误】当前文件夹里没有 app.py，文件不完整。
echo.
echo 请把整个压缩包完整解压出来（右键 - 全部解压缩），
echo 再到解压后的文件夹里双击 启动引物工具.bat 。
echo.
call :write_diag
pause
exit /b 1

:runtimebroken
echo.
echo 【错误】runtime 文件夹在，但里面没有 python.exe。
echo.
echo 这基本可以确定是杀毒软件（360 / 火绒 / 电脑管家 / Windows Defender）
echo 把 python.exe 当成可疑文件隔离了。python.exe 是 Python 官方的运行程序，
echo 不是病毒；被杀软盯上只是因为「压缩包里带 exe」这个组合比较敏感。
echo.
echo 三种处理办法，任选一种：
echo   1. 打开杀毒软件的「隔离区 / 恢复区」，把 python.exe 恢复，
echo      并把这个文件夹加入信任（白名单）；
echo   2. 临时关闭杀毒软件，重新解压一次压缩包；
echo   3. 装一个正式版 Python 3.8 以上（python.org，安装时勾选 Add to PATH），
echo      再双击本文件，程序会自己建环境（需要联网）。
echo.
call :write_diag
pause
exit /b 1

:envbroken
echo.
echo 【错误】程序自带的运行环境和程序文件不匹配。
echo.
echo 常见原因只有两个：
echo   1. 这个文件夹里混进了旧版本的文件（以前解压过旧版，这次直接覆盖解压）；
echo   2. 个别文件被杀毒软件隔离或删除了。
echo.
echo 处理办法（按顺序）：
echo   1. 关掉本窗口，把整个 PrimerLab_引物工具 文件夹删掉；
echo   2. 重新把最新的压缩包「全部解压缩」到一个空文件夹（不要覆盖旧文件夹）；
echo   3. 再双击 启动引物工具.bat 。
echo.
call :write_diag
pause
exit /b 1

:nopython
echo.
echo 【错误】程序自带的运行环境不完整，这台电脑上也没有可用的 Python。
echo.
echo 请先确认运行的是解压后的文件夹（不是压缩包里直接双击），
echo 并按「使用说明.txt」里「启动失败怎么办」那一节检查 runtime 文件夹。
echo.
call :write_diag
pause
exit /b 1

:venvfail
echo.
echo 【错误】创建 Python 环境失败。
echo.
echo 这台电脑上的 python 可能是 Microsoft Store 的占位程序（点了会跳应用商店），
echo 它没法用来建环境。请装一个正式版 Python 3.8 以上，
echo 或按「使用说明.txt」检查程序自带的 runtime 文件夹。
echo.
call :write_diag
pause
exit /b 1

:pipfail
echo.
echo 【错误】依赖安装失败，请检查网络后重试。
echo.
call :write_diag
pause
exit /b 1

:write_diag
set "S_APP=无"
if exist "app.py" set "S_APP=有"
set "S_RT=无"
if exist "runtime\" set "S_RT=有"
set "S_PY=无"
if exist "runtime\python.exe" set "S_PY=有"
set "S_VE=无"
if exist ".venv\" set "S_VE=有"
set "S_CORE=无"
if exist "core\" set "S_CORE=有"
set "OUT=%~dp0启动诊断.txt"
> "%OUT%" echo PrimerLab 启动诊断
>> "%OUT%" echo 时间: %DATE% %TIME%
>> "%OUT%" echo 文件夹: %CD%
>> "%OUT%" echo app.py: %S_APP%
>> "%OUT%" echo core 文件夹: %S_CORE%
>> "%OUT%" echo runtime 文件夹: %S_RT%
>> "%OUT%" echo runtime\python.exe: %S_PY%
>> "%OUT%" echo .venv 文件夹: %S_VE%
>> "%OUT%" echo 系统 python:
>> "%OUT%" 2>&1 where python
if exist "runtime\python.exe" call :depdiag
>> "%OUT%" echo ----------------------------------------
echo （已生成 启动诊断.txt，如仍未解决请把它发回来）
goto :eof

:depdiag
>> "%OUT%" echo 依赖自检:
>> "%OUT%" 2>&1 runtime\python.exe -c "import importlib.metadata as m;print('flask',m.version('flask'),'/ werkzeug',m.version('werkzeug'))"
goto :eof
