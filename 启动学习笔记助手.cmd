@echo off
chcp 65001 >nul
if exist "%~dp0release\win-unpacked\学习笔记助手.exe" (
  start "" "%~dp0release\win-unpacked\学习笔记助手.exe"
) else if exist "%LOCALAPPDATA%\Programs\course-note-assistant\学习笔记助手.exe" (
  start "" "%LOCALAPPDATA%\Programs\course-note-assistant\学习笔记助手.exe"
) else (
  echo 请先运行 release 文件夹中的安装包，或在工程中完成打包。
  pause
)
