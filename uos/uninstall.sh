#!/usr/bin/env bash
# MyClass 课件上传右键菜单插件 —— 卸载脚本
#
#   ./uninstall.sh            卸载当前用户安装的版本
#   sudo ./uninstall.sh --system   卸载系统级安装
set -euo pipefail

MODE=user

for arg in "$@"; do
  case "$arg" in
    --system) MODE=system ;;
    -h|--help)
      echo "用法: ./uninstall.sh [--system]"
      exit 0
      ;;
    *)
      echo "未知参数: $arg（可用 --help）" >&2
      exit 2
      ;;
  esac
done

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"

if [ "$MODE" = system ]; then
  BIN_DIR=/usr/local/bin
  DATA_DIR=/usr/share/myclass-upload
  MENU_DIR=/usr/share/deepin/dde-file-manager/oem-menuextensions
  ACTION_DIR=/usr/share/file-manager/actions
  SUDO=sudo
else
  BIN_DIR="$HOME/.local/bin"
  DATA_DIR="$DATA_HOME/myclass-upload"
  MENU_DIR="$DATA_HOME/deepin/dde-file-manager/oem-menuextensions"
  ACTION_DIR="$DATA_HOME/file-manager/actions"
  SUDO=""
fi

$SUDO rm -f "$BIN_DIR/myclass-upload"
$SUDO rm -f "$MENU_DIR/myclass-upload.desktop" "$MENU_DIR/myclass-upload-multi.desktop"
$SUDO rm -f "$ACTION_DIR/myclass-upload.desktop"
$SUDO rm -rf "$DATA_DIR"

echo "已卸载 MyClass 课件上传插件（$MODE）。"
echo "重新打开文件管理器后右键菜单即消失。"
echo "如需同时清除登录信息：rm -rf \"\$HOME/.config/myclass-upload\""
