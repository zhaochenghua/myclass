#!/usr/bin/env bash
# 构建 MyClass 课件上传插件的独立 deb 安装包。
#
#   ./build-deb.sh
#
# 产物：dist/myclass-upload_<版本>_all.deb
# 安装：sudo dpkg -i dist/myclass-upload_*.deb
# 卸载：sudo dpkg -r myclass-upload
#
# 包内布局遵循 Debian 规范（不使用 /usr/local）：
#   /usr/bin/myclass-upload
#   /usr/share/myclass-upload/myclass-upload.svg
#   /usr/share/deepin/dde-file-manager/oem-menuextensions/*.desktop   （UOS/Deepin）
#   /usr/share/file-manager/actions/myclass-upload.desktop           （麒麟 peony，待实测）
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG=myclass-upload
ARCH=all
VERSION="$(sed -n "s/^VERSION = '\([^']*\)'.*/\1/p" "$SRC_DIR/myclass-upload" | head -1)"

if [ -z "$VERSION" ]; then
  echo "无法从 myclass-upload 读取 VERSION" >&2
  exit 1
fi

OUT_DIR="$SRC_DIR/dist"
STAGE="$OUT_DIR/staging"
MENU_REL="usr/share/deepin/dde-file-manager/oem-menuextensions"
ACTION_REL="usr/share/file-manager/actions"

mkdir -p "$OUT_DIR"
# 归档上一次的构建目录；不用删除命令，便于在受限环境中重复构建
if [ -e "$STAGE" ]; then
  mv "$STAGE" "/tmp/${PKG}-staging-$(date +%s)"
fi

mkdir -p "$STAGE/DEBIAN" "$STAGE/usr/bin" \
         "$STAGE/usr/share/$PKG" "$STAGE/$MENU_REL" "$STAGE/$ACTION_REL"

install -m 755 "$SRC_DIR/myclass-upload" "$STAGE/usr/bin/myclass-upload"
install -m 644 "$SRC_DIR/myclass-upload.svg" "$STAGE/usr/share/$PKG/myclass-upload.svg"

for entry in myclass-upload myclass-upload-multi; do
  sed -e "s|@EXEC@|/usr/bin/myclass-upload|g" \
      -e "s|@ICON@|/usr/share/$PKG/myclass-upload.svg|g" \
      "$SRC_DIR/$entry.desktop" > "$STAGE/$MENU_REL/$entry.desktop"
  chmod 644 "$STAGE/$MENU_REL/$entry.desktop"
done

# 银河麒麟 / 优麒麟（peony）用 actions 目录；系统级放入后所有用户可见。
sed -e "s|@EXEC@|/usr/bin/myclass-upload|g" \
    -e "s|@ICON@|/usr/share/$PKG/myclass-upload.svg|g" \
    "$SRC_DIR/myclass-upload-kylin.desktop" > "$STAGE/$ACTION_REL/myclass-upload.desktop"
chmod 644 "$STAGE/$ACTION_REL/myclass-upload.desktop"

INSTALLED_SIZE="$(du -sk --exclude=DEBIAN "$STAGE" | cut -f1)"

cat > "$STAGE/DEBIAN/control" <<EOF
Package: $PKG
Version: $VERSION
Section: utils
Priority: optional
Architecture: $ARCH
Depends: python3
Recommends: python3-tk, zenity, libnotify-bin
Installed-Size: $INSTALLED_SIZE
Maintainer: MyClass <support@myclass.local>
Description: MyClass courseware uploader for the file manager
 Upload selected courseware files from the file manager context menu
 (UOS / Deepin) to the MyClass classroom projection platform.
 A Kylin/peony menu entry is included but not yet verified on real hardware.
 .
 Supports PDF, PPT/PPTX, DOC/DOCX, ZIP, HTML, images and videos.
 The first upload asks for the server address and account; later
 uploads need a single click.
EOF

cat > "$STAGE/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if [ "$1" = "configure" ]; then
    echo "MyClass 课件上传插件已安装。"
    echo "请关闭并重新打开文件管理器（或执行 killall dde-file-manager），"
    echo "然后右击课件文件即可看到“上传到 MyClass 课件库”。"
fi
exit 0
EOF

cat > "$STAGE/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e
if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
    echo "MyClass 课件上传插件已移除，重新打开文件管理器后右键菜单消失。"
    if [ "$1" = "purge" ]; then
        echo "如需同时清除登录信息：rm -rf $HOME/.config/myclass-upload"
    fi
fi
exit 0
EOF

chmod 755 "$STAGE/DEBIAN/postinst" "$STAGE/DEBIAN/postrm"

DEB="$OUT_DIR/${PKG}_${VERSION}_${ARCH}.deb"
dpkg-deb --root-owner-group --build "$STAGE" "$DEB"
mv "$STAGE" "/tmp/${PKG}-staging-built-$(date +%s)"

echo
echo "已生成：$DEB"
echo
dpkg-deb -I "$DEB"
echo "== 包内文件 =="
dpkg-deb -c "$DEB" | awk '{print $1, $6}'
