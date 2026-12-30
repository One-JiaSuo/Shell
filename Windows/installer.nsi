Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
Name "toshell ${DISPLAY_VERSION}"
Caption "toshell ${DISPLAY_VERSION} · Windows x64 安装"
OutFile "build/${PACKAGE_BASE}-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\toshell"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\toshell"
!include "nsDialogs.nsh"
Var DataOption
Var FullRemoval
Icon "build/toshell.ico"
UninstallIcon "build/toshell.ico"
VIProductVersion "${FILE_VERSION}"
VIAddVersionKey "ProductName" "toshell"
VIAddVersionKey "FileDescription" "toshell Windows x64 用户安装程序"
VIAddVersionKey "FileVersion" "${DISPLAY_VERSION}"
VIAddVersionKey "ProductVersion" "${DISPLAY_VERSION}"
VIAddVersionKey "LegalCopyright" "toshell"
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "Win\COM.nsh"
!define MUI_ICON "build/toshell.ico"
!define MUI_UNICON "build/toshell.ico"
!define MUI_WELCOMEPAGE_TEXT "即将为当前用户安装 toshell Windows 版（候选版）。请先保存工作并退出旧版。$\r$\n$\r$\n安装目录：$INSTDIR$\r$\n卸载程序：同一目录下的 Uninstall.exe，也可在系统设置中卸载。$\r$\n$\r$\n需要 Windows 10 22H2 或 Windows 11 x64 和 Microsoft Edge WebView2。不会修改默认终端或 PowerShell 配置。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\toshell.exe"
!define MUI_FINISHPAGE_TEXT "toshell 已安装到 $INSTDIR。$\r$\n$\r$\n需要卸载时，请打开该目录下的 Uninstall.exe，或在 Windows 设置的“已安装的应用”中选择 toshell。"
!insertmacro MUI_PAGE_FINISH
UninstPage custom un.Options un.ReadOptions
!insertmacro MUI_UNPAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "已卸载 toshell。系统 WebView2、PowerShell、SSH 配置和你自己的文件不受影响。"
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"
!macro CheckNotRunning
  FindWindow $0 "ToshellWindow"
  ${If} $0 != 0
    SetErrorLevel 10
    MessageBox MB_ICONEXCLAMATION|MB_OK '检测到 toshell 正在运行。请先保存工作并退出所有 toshell 窗口，再重新操作。当前会话不会被强制关闭。' /SD IDOK
    Abort
  ${EndIf}
!macroend
!macro CheckLocation
  ${If} $INSTDIR != "$LOCALAPPDATA\Programs\toshell"
    SetErrorLevel 11
    MessageBox MB_ICONSTOP|MB_OK '安装位置不匹配。请使用当前用户的原安装目录。' /SD IDOK
    Abort
  ${EndIf}
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i .r1'
  ${If} $1 != -1
    IntOp $1 $1 & 0x400
    ${If} $1 != 0
      SetErrorLevel 11
      MessageBox MB_ICONSTOP|MB_OK '安装目录是重定向目录，未更改其中的文件。' /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
!macroend
Function .onInit
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\toshell"
  !insertmacro CheckLocation
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP '此安装包需要 64 位 Windows。'
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastBuild} 19045
    MessageBox MB_ICONSTOP '需要 Windows 10 22H2（内部版本 19045）或更高版本。'
    Abort
  ${EndIf}
  !insertmacro CheckNotRunning
FunctionEnd
Function un.onInit
  SetShellVarContext current
  StrCpy $FullRemoval 0
  !insertmacro CheckLocation
  ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
  ${If} $0 != $INSTDIR
    SetErrorLevel 11
    MessageBox MB_ICONSTOP|MB_OK '未找到与此卸载程序匹配的安装记录。请先重新安装，再卸载。' /SD IDOK
    Abort
  ${EndIf}
  !insertmacro CheckNotRunning
FunctionEnd
Function un.Options
  !insertmacro MUI_HEADER_TEXT "卸载 toshell" "请先保存终端中的工作，确认下方清理范围。"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    SetErrorLevel 12
    Quit
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 32u "将删除 toshell 主程序、卸载程序、快捷方式、应用缓存及系统卸载记录。安装目录：$\r$\n$INSTDIR"
  Pop $1
  ${NSD_CreateCheckbox} 0 40u 100% 18u "完整卸载：删除当前用户的 toshell 数据（不可恢复）"
  Pop $DataOption
  ${NSD_Check} $DataOption
  ${NSD_CreateLabel} 10u 61u 95% 38u "包括设置、收藏、应用命令历史、连接资料和布局，旧版也共用这些数据。若想在重装后继续使用，请取消勾选。"
  Pop $1
  ${NSD_CreateLabel} 0 104u 100% 32u "不会删除项目中的实际文件，不会卸载系统 WebView2、PowerShell 或 OpenSSH，也不会修改它们的配置。"
  Pop $1
  GetDlgItem $1 $HWNDPARENT 1
  ${NSD_SetText} $1 "卸载"
  nsDialogs::Show
FunctionEnd
Function un.ReadOptions
  ${NSD_GetState} $DataOption $FullRemoval
FunctionEnd
Section
  !insertmacro CheckNotRunning
  !insertmacro CheckLocation
  SetShellVarContext current
  ClearErrors
  SetOutPath "$INSTDIR"
  IfErrors installError
  SetOverwrite on
  File "build/package/toshell.exe"
  File "build/package/README.txt"
  File "build/package/NOTICES.txt"
  IfErrors installError
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors installError
  IfFileExists "$INSTDIR\Uninstall.exe" +2
  Goto installError
  ClearErrors
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "toshell (x64)"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${DISPLAY_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\toshell.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  IfErrors installError
  ; 不覆盖用户已有的同名快捷方式。
  IfFileExists "$SMPROGRAMS\toshell.lnk" +2
    CreateShortcut "$SMPROGRAMS\toshell.lnk" "$INSTDIR\toshell.exe"
  IfErrors installError
  IfFileExists "$DESKTOP\toshell.lnk" +2
    CreateShortcut "$DESKTOP\toshell.lnk" "$INSTDIR\toshell.exe"
  IfErrors installError
  Goto installDone
  installError:
    SetErrorLevel 13
    MessageBox MB_ICONSTOP|MB_OK '安装没有全部完成。请检查当前用户的目录写入权限、是否有文件被占用，然后重新安装。' /SD IDOK
    Abort
  installDone:
SectionEnd
!macro RemoveOwned FILE
  IfFileExists "${FILE}" 0 +4
    ClearErrors
    Delete "${FILE}"
    IfErrors unLocked
!macroend
; 仅读取快捷方式已经记录的目标，不解析、启动或搜索它指向的程序。
!macro RemoveShortcut LINK
  ${If} ${FileExists} "${LINK}"
    StrCpy $4 ""
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
      ${If} $1 P<> 0
        ${IPersistFile::Load} $1 '("${LINK}",${STGM_READ}).r2'
        ${If} $2 == 0
          ${IShellLink::GetPath} $0 '(.r4,${NSIS_MAX_STRLEN},0,0).r2'
        ${EndIf}
        ${IUnknown::Release} $1 ""
      ${EndIf}
      ${IUnknown::Release} $0 ""
    ${EndIf}
    ${If} $4 == "$INSTDIR\toshell.exe"
      !insertmacro RemoveOwned "${LINK}"
    ${Else}
      DetailPrint "保留未指向本程序或无法确认的快捷方式：${LINK}"
    ${EndIf}
  ${EndIf}
!macroend
Section "Uninstall"
  !insertmacro CheckNotRunning
  !insertmacro CheckLocation
  SetShellVarContext current
  InitPluginsDir
  ClearErrors
  SetOutPath "$PLUGINSDIR"
  IfErrors unDataError
  File "/oname=toshell-cleanup.exe" "build/cleanup.exe"
  IfErrors unDataError
  StrCpy $2 "--keep"
  ${If} $FullRemoval == ${BST_CHECKED}
    StrCpy $2 "--full"
  ${EndIf}
  DetailPrint "清理 toshell 专用缓存和所选数据…"
  ClearErrors
  ExecWait '$\"$PLUGINSDIR\toshell-cleanup.exe$\" $2' $3
  IfErrors unDataError
  ${If} $3 != 0
    Goto unDataError
  ${EndIf}
  !insertmacro RemoveShortcut "$SMPROGRAMS\toshell.lnk"
  !insertmacro RemoveShortcut "$DESKTOP\toshell.lnk"
  !insertmacro RemoveOwned "$INSTDIR\toshell.exe"
  !insertmacro RemoveOwned "$INSTDIR\README.txt"
  !insertmacro RemoveOwned "$INSTDIR\NOTICES.txt"
  !insertmacro RemoveOwned "$INSTDIR\Uninstall.exe"
  ClearErrors
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  IfErrors unRegistryError
  ; 仅删除空目录：用户自己放在安装目录中的文件不属于程序。
  RMDir "$INSTDIR"
  ClearErrors
  Goto unDone
  unDataError:
    SetErrorLevel 14
    MessageBox MB_ICONSTOP|MB_OK '应用数据未能清理完毕。请退出 toshell 并检查目录权限后重试，卸载入口已保留。' /SD IDOK
    Abort
  unLocked:
    SetErrorLevel 15
    MessageBox MB_ICONSTOP|MB_OK '部分程序文件仍被占用。请关闭相关窗口后再次运行 Uninstall.exe。' /SD IDOK
    Abort
  unRegistryError:
    SetErrorLevel 16
    MessageBox MB_ICONSTOP|MB_OK '程序文件已移除，但未能清除系统卸载记录。请在当前用户下重新安装后再卸载。' /SD IDOK
    Abort
  unDone:
SectionEnd
