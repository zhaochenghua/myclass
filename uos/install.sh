#!/usr/bin/env bash
# MyClass 课件上传右键菜单插件 —— 统信 UOS / Deepin 安装脚本
#
#   ./install.sh            安装到当前用户（~/.local，无需 root）
#   sudo ./install.sh --system   安装到系统目录（所有用户可用）
#
# 安装后：关闭并重新打开“文件管理器”，右击 PDF/PPT/DOC 等课件文件即可看到
# “上传到 MyClass 课件库”。
set -euo pipefail

DEFAULT_SERVER="http://10.30.13.1/myclass"
MODE=user

for arg in "$@"; do
  case "$arg" in
    --system) MODE=system ;;
    -h|--help)
      echo "用法: ./install.sh [--system]"
      echo "  不带参数：只给当前用户安装（~/.local，无需 root）"
      echo "  --system：安装到 /usr/local 与 /usr/share，需要 sudo"
      exit 0
      ;;
    *)
      echo "未知参数: $arg（可用 --help）" >&2
      exit 2
      ;;
  esac
done

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"

if [ "$MODE" = system ]; then
  BIN_DIR=/usr/local/bin
  DATA_DIR=/usr/share/myclass-upload
  MENU_DIR=/usr/share/deepin/dde-file-manager/oem-menuextensions
  SUDO=sudo
else
  BIN_DIR="$HOME/.local/bin"
  DATA_DIR="$DATA_HOME/myclass-upload"
  MENU_DIR="$DATA_HOME/deepin/dde-file-manager/oem-menuextensions"
  SUDO=""
fi

# 已经以 root 身份运行时（如通过 pkexec 启动）无需再调用 sudo
if [ "$(id -u)" = 0 ]; then
  SUDO=""
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "缺少 python3，请先安装：sudo apt install python3" >&2
  exit 1
fi

case "$BIN_DIR$DATA_DIR$MENU_DIR" in
  *" "*) echo "警告：安装路径含空格，右键菜单可能无法正常启动程序。" >&2 ;;
esac

$SUDO mkdir -p "$BIN_DIR" "$DATA_DIR" "$MENU_DIR"
$SUDO install -m 755 "$SRC_DIR/myclass-upload" "$BIN_DIR/myclass-upload"
$SUDO install -m 644 "$SRC_DIR/myclass-upload.svg" "$DATA_DIR/myclass-upload.svg"

TMP_FILE="$(mktemp)"
trap 'rm -f "$TMP_FILE"' EXIT
for entry in myclass-upload myclass-upload-multi; do
  sed -e "s|@EXEC@|$BIN_DIR/myclass-upload|g" \
      -e "s|@ICON@|$DATA_DIR/myclass-upload.svg|g" \
      "$SRC_DIR/$entry.desktop" > "$TMP_FILE"
  $SUDO install -m 644 "$TMP_FILE" "$MENU_DIR/$entry.desktop"
done

# 部分 UOS / Deepin 版本的菜单插件只扫描系统目录（libdfmplugin-menu.so 里硬编码
# /usr/share/deepin/dde-file-manager/oem-menuextensions），用户级安装不会生效，提前告知。
USER_LEVEL_OK=1
MENU_PLUGIN="$(ls /usr/lib/*/dde-file-manager/plugins/common-core/libdfmplugin-menu.so 2>/dev/null | head -1)"
if [ "$MODE" = user ] && [ -n "$MENU_PLUGIN" ] && command -v strings >/dev/null 2>&1; then
  if strings -el "$MENU_PLUGIN" 2>/dev/null | grep -qx "/usr/share/deepin/dde-file-manager/oem-menuextensions" \
     && ! strings -el "$MENU_PLUGIN" 2>/dev/null | grep -q "local/share/deepin/dde-file-manager/oem-menuextensions"; then
    USER_LEVEL_OK=0
  fi
fi

cat <<EOF

MyClass 课件上传插件安装完成。

  程序  ：$BIN_DIR/myclass-upload
  右键项：$MENU_DIR/myclass-upload.desktop
  登录信息：~/.config/myclass-upload/config.json（首次上传时弹窗填写，权限 600）
  排错日志：~/.cache/myclass-upload/upload.log

接下来：
  1. 关闭并重新打开“文件管理器”，右键菜单才会重新加载
     （也可以在终端执行 killall dde-file-manager）。
  2. 右击一个 PDF / PPT / DOC / ZIP 等课件文件，选择“上传到 MyClass 课件库”。
  3. 第一次会弹出登录窗口：服务器地址填 $DEFAULT_SERVER，
     账号密码与手机 App 相同；之后就是一键上传。

如果右键菜单没有出现，说明当前系统版本不扫描用户级菜单目录，
改用系统级安装即可：sudo ./install.sh --system

命令行排错：
  $BIN_DIR/myclass-upload --login            # 重新登录
  $BIN_DIR/myclass-upload --no-gui 文件.pdf  # 终端里跑一遍看报错
EOF

if [ "$USER_LEVEL_OK" = 0 ]; then
  cat <<EOF

警告：当前文件管理器只从系统目录
  /usr/share/deepin/dde-file-manager/oem-menuextensions
加载右键菜单，不扫描用户目录，因此本次用户级安装不会出现在右键菜单中。

请改用系统级安装（需要输入密码）：
  sudo $SRC_DIR/install.sh --system
EOF
fi
