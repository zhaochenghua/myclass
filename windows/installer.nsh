; 客户端运行时会写入 HKCU 的文件右键菜单“发送到 MyClass”（见 main.js
; registerSendToMenu），卸载时需要一并清掉，否则菜单项会指向已删除的程序。
!macro MyClassRemoveSendToMenu EXT
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\${EXT}\shell\MyClassSendTo"
!macroend

!macro customUnInstall
  !insertmacro MyClassRemoveSendToMenu ".pdf"
  !insertmacro MyClassRemoveSendToMenu ".zip"
  !insertmacro MyClassRemoveSendToMenu ".html"
  !insertmacro MyClassRemoveSendToMenu ".htm"
  !insertmacro MyClassRemoveSendToMenu ".ppt"
  !insertmacro MyClassRemoveSendToMenu ".pptx"
  !insertmacro MyClassRemoveSendToMenu ".doc"
  !insertmacro MyClassRemoveSendToMenu ".docx"
  !insertmacro MyClassRemoveSendToMenu ".mp4"
  !insertmacro MyClassRemoveSendToMenu ".mov"
  !insertmacro MyClassRemoveSendToMenu ".avi"
  !insertmacro MyClassRemoveSendToMenu ".webm"
  !insertmacro MyClassRemoveSendToMenu ".mkv"
  !insertmacro MyClassRemoveSendToMenu ".3gp"
  !insertmacro MyClassRemoveSendToMenu ".jpg"
  !insertmacro MyClassRemoveSendToMenu ".jpeg"
  !insertmacro MyClassRemoveSendToMenu ".png"
  !insertmacro MyClassRemoveSendToMenu ".gif"
  !insertmacro MyClassRemoveSendToMenu ".webp"
  !insertmacro MyClassRemoveSendToMenu ".bmp"
!macroend
