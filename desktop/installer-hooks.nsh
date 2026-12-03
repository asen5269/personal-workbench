!define WB_WEBVIEW_INSTALLER "${__FILEDIR__}\..\artifacts\WebView2Offline-x64.exe"

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2APPGUID}" "pv"
  ${EndIf}
  ${If} $0 == ""
    InitPluginsDir
    File "/oname=$PLUGINSDIR\WebView2Offline.exe" "${WB_WEBVIEW_INSTALLER}"
    DetailPrint "正在安装内置 Microsoft WebView2 运行时…"
    ExecWait '"$PLUGINSDIR\WebView2Offline.exe" /silent /install' $0
    ${If} $0 == 3010
      SetRebootFlag true
    ${ElseIf} $0 != 0
      MessageBox MB_ICONSTOP "WebView2 安装失败（错误 $0），应用尚未安装。"
      Abort
    ${EndIf}
  ${EndIf}
!macroend

; 离线引擎包：安装包同目录下 engines\<id>.wbpack，逐个询问是否安装。
; 静默安装（/S）默认全部安装。未安装的包之后可在“设置 → 转换引擎”中导入。
!macro WB_INSTALL_ENGINE_PACKS
  StrCpy $R0 "$EXEDIR\engines"
  ; 记录来源目录，应用设置页会扫描这里
  FileOpen $R1 "$INSTDIR\payload\engine-packs.txt" w
  FileWrite $R1 "$R0$\r$\n"
  FileClose $R1
  FindFirst $R2 $R3 "$R0\*.wbpack"
  wb_engine_loop:
    StrCmp $R3 "" wb_engine_done
    StrCpy $R4 $R3 -7
    StrCpy $R5 "$R4"
    ${If} $R4 == "office"
      StrCpy $R5 "Office 文档转换（LibreOffice，Word/Excel/PPT 互转）"
    ${ElseIf} $R4 == "media"
      StrCpy $R5 "音视频处理（FFmpeg，音视频转换与最高画质解析）"
    ${ElseIf} $R4 == "pandoc"
      StrCpy $R5 "文档结构转换（Pandoc，Markdown/HTML/EPUB 互转）"
    ${ElseIf} $R4 == "pdf-word"
      StrCpy $R5 "PDF 转 Word（Python + pdf2docx）"
    ${ElseIf} $R4 == "asr"
      StrCpy $R5 "语音转文字（FunASR SeACo-Paraformer 离线模型）"
    ${EndIf}
    MessageBox MB_YESNO|MB_ICONQUESTION "发现离线引擎包：$\r$\n$\r$\n$R5$\r$\n$\r$\n现在安装吗？以后也可以在“设置 → 转换引擎”中导入。" /SD IDYES IDNO wb_engine_next
    DetailPrint "正在安装引擎：$R5…"
    RMDir /r "$INSTDIR\payload\engines\$R4"
    ; nsExec 不弹出控制台窗口；失败时返回 "error" 或非 0 退出码
    nsExec::Exec '"$INSTDIR\unpack\7z.exe" x "$R0\$R3" -o"$INSTDIR\payload\engines\$R4" -y -bd -bso0'
    Pop $R6
    ${If} $R6 S!= "0"
      RMDir /r "$INSTDIR\payload\engines\$R4"
      MessageBox MB_ICONEXCLAMATION "引擎 $R5 安装失败（错误 $R6），应用其余功能不受影响，可稍后在设置中重新导入。" /SD IDOK
    ${EndIf}
    wb_engine_next:
    FindNext $R2 $R3
    Goto wb_engine_loop
  wb_engine_done:
  FindClose $R2
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "正在解压内置运行环境…"
  nsExec::Exec '"$INSTDIR\unpack\7z.exe" x "$INSTDIR\payload.7z" -o"$INSTDIR\payload" -y -bd -bso0'
  Pop $0
  ${If} $0 S!= "0"
    MessageBox MB_ICONSTOP "运行环境解压失败（错误 $0），请重新安装。"
    Abort
  ${EndIf}
  Delete "$INSTDIR\payload.7z"
  ; 解压随安装包内置的离线引擎（单文件内置版：自动安装，无需额外目录与手动确认）
  FindFirst $R2 $R3 "$INSTDIR\bundled-engines\*.wbpack"
  wb_bundled_loop:
    StrCmp $R3 "" wb_bundled_done
    StrCpy $R4 $R3 -7
    DetailPrint "正在安装内置引擎：$R4…"
    RMDir /r "$INSTDIR\payload\engines\$R4"
    nsExec::Exec '"$INSTDIR\unpack\7z.exe" x "$INSTDIR\bundled-engines\$R3" -o"$INSTDIR\payload\engines\$R4" -y -bd -bso0'
    Pop $R6
    ${If} $R6 S!= "0"
      RMDir /r "$INSTDIR\payload\engines\$R4"
      MessageBox MB_ICONEXCLAMATION "内置引擎 $R4 解压失败（错误 $R6），应用其余功能不受影响。" /SD IDOK
    ${EndIf}
    FindNext $R2 $R3
    Goto wb_bundled_loop
  wb_bundled_done:
  FindClose $R2
  RMDir /r "$INSTDIR\bundled-engines"
  !insertmacro WB_INSTALL_ENGINE_PACKS
!macroend


!macro NSIS_HOOK_PREUNINSTALL
  RMDir /r "$INSTDIR\payload"
!macroend
