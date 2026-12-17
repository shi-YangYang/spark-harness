Unicode true
RequestExecutionLevel user
ManifestLongPathAware true
ManifestDPIAware true
SetCompressor /SOLID lzma
AllowSkipFiles off
CRCCheck force
Name "Spark Harness"
OutFile "SparkHarness-Windows.exe"
BrandingText "Spark Harness"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Spark Harness"
VIAddVersionKey "FileDescription" "Spark Harness Setup (x64)"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright © 2026 小洋"

!include "MUI2.nsh"
!include "x64.nsh"
!include "Win\COM.nsh"
!define APPID "com.sparkharness.desktop"
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APPID}"
!define MUI_ICON "spark.ico"
!define MUI_UNICON "spark.ico"
!define MUI_WELCOMEPAGE_TEXT "将为当前用户安装 Spark Harness ${VERSION} (x64)。$\r$\n$\r$\n请先退出正在运行的 Spark Harness。升级会保留个人配置和会话。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Var Root
Var Tree
Var Next
Var Previous
Var Staged
Var Backup
Var OldLayout
Var Online
Var BaseVersion

!macro Unregister
  DeleteRegValue HKCU "${REGKEY}" "DisplayName"
  DeleteRegValue HKCU "${REGKEY}" "DisplayIcon"
  DeleteRegValue HKCU "${REGKEY}" "InstallLocation"
  DeleteRegValue HKCU "${REGKEY}" "UninstallString"
  DeleteRegValue HKCU "${REGKEY}" "NoModify"
  DeleteRegValue HKCU "${REGKEY}" "NoRepair"
  DeleteRegValue HKCU "${REGKEY}" "DisplayVersion"
  DeleteRegKey /ifempty HKCU "${REGKEY}"
!macroend

; Both entry points ignore /D, _?= and registry paths as destinations.
!macro Common prefix init
Function ${init}
  SetShellVarContext current
  SetRegView 64
  ${IfNot} ${IsNativeAMD64}
    MessageBox MB_ICONSTOP "请在 Windows x64 系统上安装。" /SD IDOK
    Abort
  ${EndIf}
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\${APPID}.setup") p .r0 ?e'
  Pop $1
  ${If} $0 P= 0
  ${OrIf} $1 = 183
    MessageBox MB_ICONSTOP "安装或卸载程序正在运行。" /SD IDOK
    Abort
  ${EndIf}
  StrCmp $LOCALAPPDATA "" 0 +2
    Abort
  StrCpy $Root "$LOCALAPPDATA\SparkHarness"
  StrCpy $INSTDIR "$Root"
  ReadEnvStr $0 "SPARK_HOME"
  ${If} $0 != ""
    GetFullPathName $0 "$0"
    StrCpy $1 "$Root\"
    StrLen $2 $1
    StrCpy $0 "$0\" $2
    ${If} $0 == $1
      MessageBox MB_ICONSTOP "SPARK_HOME 位于应用安装目录中。请先移出个人数据并更新 SPARK_HOME。" /SD IDOK
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

; A directory junction could otherwise redirect cleanup outside the product.
Function ${prefix}CheckDirectory
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r1 ?e'
  Pop $2
  ${If} $1 = -1
    ${If} $2 = 2
    ${OrIf} $2 = 3
      Return
    ${EndIf}
  ${EndIf}
  IntOp $1 $1 & 0x410
  ${If} $1 != 0x10
    MessageBox MB_ICONSTOP "安装目录不可访问或包含链接，未清理：$0" /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function ${prefix}ValidateTree
  !include "checks.nsh"
FunctionEnd

Function ${prefix}RequireClosed
  ; Request write access without modifying the executable. An in-use image
  ; cannot be opened this way. Never stop a process by its file name.
  System::Call 'kernel32::CreateFileW(w r0, i 0x40000000, i 0, p 0, i 3, i 0, p 0) p .r1'
  ${If} $1 P= -1
    MessageBox MB_ICONSTOP "请先退出 Spark Harness，确认应用文件可用后重试。" /SD IDOK
    Abort
  ${EndIf}
  System::Call 'kernel32::CloseHandle(p r1)'
FunctionEnd

Function ${prefix}CheckInstalled
  StrCpy $Tree "$Root"
  Call ${prefix}ValidateTree
  ReadINIStr $0 "$Root\install.ini" "SparkHarness" "AppId"
  ReadINIStr $OldLayout "$Root\install.ini" "SparkHarness" "Layout"
  ReadRegStr $1 HKCU "${REGKEY}" "InstallLocation"
  ReadRegStr $2 HKCU "${REGKEY}" "UninstallString"
  ${If} $0 != "${APPID}"
  ${OrIf} $1 != "$Root"
  ${OrIf} $2 != '"$Root\Uninstall.exe"'
    MessageBox MB_ICONSTOP "目录不是已登记的 Spark Harness 安装，未修改：$Root" /SD IDOK
    Abort
  ${EndIf}
  StrCpy $0 "$Root\Spark Harness.exe"
  Call ${prefix}RequireClosed
  StrCpy $0 "$Root\resources\runtime\bin\node.exe"
  Call ${prefix}RequireClosed
FunctionEnd

Function ${prefix}RemovePayload
  Call ${prefix}ValidateTree
  !include "cleanup.nsh"
  Delete "$Tree\install.ini"
  Delete "$Tree\Uninstall.exe"
  RMDir "$Tree"
FunctionEnd
!macroend
!insertmacro Common "" ".onInit"
!insertmacro Common "un." "un.onInit"

; An online update can only target the still-registered current installation.
; These values are equality guards, never a destination or executable.
Function CheckUpdate
  ReadEnvStr $Online "SPARK_INSTALL_VERSION"
  ${If} $Online != ""
    ReadEnvStr $1 "SPARK_INSTALL_ROOT"
    ReadEnvStr $2 "SPARK_INSTALL_BASE"
    ReadRegStr $BaseVersion HKCU "${REGKEY}" "DisplayVersion"
    ${If} $Online != "${VERSION}"
    ${OrIf} $1 != "$Root"
    ${OrIf} $2 == ""
    ${OrIf} $2 != $BaseVersion
      SetErrorLevel 1
      Abort
    ${EndIf}
    Call CheckInstalled
  ${EndIf}
FunctionEnd

Function RestoreBackup
  ${If} $Backup = 1
    StrCpy $Backup 0
    ClearErrors
    Rename "$Previous" "$Root"
    IfErrors 0 +2
      MessageBox MB_ICONSTOP "未能还原应用，原文件保存在：$Previous" /SD IDOK
  ${EndIf}
FunctionEnd

Section "Spark Harness"
  Call CheckUpdate
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  StrCpy $Next "$LOCALAPPDATA\SparkNew-$0"
  StrCpy $Previous "$LOCALAPPDATA\SparkOld-$0"
  System::Call 'kernel32::CreateDirectoryW(w "$Next", p 0) i .r0'
  StrCmp $0 0 failed
  StrCpy $Staged 1
  ClearErrors
  SetOutPath "$Next"
  IfErrors failed
  File /r "payload\*"
  WriteINIStr "$Next\install.ini" "SparkHarness" "AppId" "${APPID}"
  WriteINIStr "$Next\install.ini" "SparkHarness" "Layout" "${LAYOUT}"
  WriteUninstaller "$Next\Uninstall.exe"
  SetOutPath "$TEMP"
  IfErrors failed

  System::Call 'kernel32::GetFileAttributesW(w "$Root") i .r0'
  ${If} $0 != -1
    Call CheckInstalled
    ClearErrors
    Rename "$Root" "$Previous"
    IfErrors failed
    StrCpy $Backup 1
  ${Else}
    ClearErrors
    EnumRegValue $0 HKCU "${REGKEY}" 0
    IfErrors +2
      Goto failed
  ${EndIf}
  ClearErrors
  Rename "$Next" "$Root"
  IfErrors failed
  StrCpy $Staged 0

  ; Upgrades keep the fixed existing uninstall path. Only the version
  ; changes, in one final registry write, after both renames succeeded.
  ${If} $Backup != 1
    WriteRegStr HKCU "${REGKEY}" "DisplayName" "Spark Harness"
    WriteRegStr HKCU "${REGKEY}" "DisplayIcon" '"$Root\Spark Harness.exe",0'
    WriteRegStr HKCU "${REGKEY}" "InstallLocation" "$Root"
    WriteRegStr HKCU "${REGKEY}" "UninstallString" '"$Root\Uninstall.exe"'
    WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
    WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
    IfErrors registrationFailed
  ${EndIf}
  WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "${VERSION}"
  IfErrors registrationFailed

  ; Keep the setup mutex and backup until the trusted runner has launched
  ; the new desktop with its original profile and observed native readiness.
  ${If} $Online != ""
    FileOpen $0 "$EXEDIR\installed" w
    IfErrors startupFailed
    FileClose $0
    StrCpy $1 0
waitForWindow:
    IfFileExists "$EXEDIR\accepted" startupComplete
    IfFileExists "$EXEDIR\failed" startupFailed
    IfFileExists "$EXEDIR\unknown" startupUnknown
    Sleep 250
    IntOp $1 $1 + 1
    IntCmp $1 480 startupUnknown waitForWindow startupUnknown
startupUnknown:
    StrCpy $Backup 0
    MessageBox MB_ICONINFORMATION|MB_SETFOREGROUND "未能确认新版是否启动。已保留旧版：$Previous" /SD IDOK
    Goto done
startupFailed:
    Call CheckInstalled
    WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "$BaseVersion"
    Goto registrationFailed
startupComplete:
  ${EndIf}

  SetOutPath "$Root"
  IfFileExists "$SMPROGRAMS\Spark Harness.lnk" +2
    CreateShortcut "$SMPROGRAMS\Spark Harness.lnk" "$Root\Spark Harness.exe"
  IfFileExists "$DESKTOP\Spark Harness.lnk" +2
    CreateShortcut "$DESKTOP\Spark Harness.lnk" "$Root\Spark Harness.exe"
  ${If} $Backup = 1
    StrCpy $Backup 0
    StrCpy $Tree "$Previous"
    ${If} $OldLayout == "${LAYOUT}"
      Call RemovePayload
      IfFileExists "$Previous\*" 0 +2
        MessageBox MB_ICONINFORMATION|MB_SETFOREGROUND "已保留旧目录中未清理的文件：$Previous"
    ${Else}
      MessageBox MB_ICONINFORMATION|MB_SETFOREGROUND "新旧版本文件清单不同，已保留旧版以免误删。请检查后自行清理：$Previous"
    ${EndIf}
  ${EndIf}
  Goto done

registrationFailed:
  ${If} $Backup != 1
    !insertmacro Unregister
  ${EndIf}
  ClearErrors
  Rename "$Root" "$Next"
  IfErrors failed
  StrCpy $Staged 1
failed:
  Call RestoreBackup
  MessageBox MB_ICONSTOP "安装未完成。请检查应用是否已退出、磁盘空间及目录权限。" /SD IDOK
  Abort
done:
SectionEnd

Function .onInstFailed
  SetOutPath "$TEMP"
  Call RestoreBackup
  ${If} $Staged = 1
    StrCpy $Tree "$Next"
    Call RemovePayload
  ${EndIf}
FunctionEnd

; Leave pre-existing or repurposed shortcuts alone.
Function un.RemoveShortcut
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '(r5,0).r2'
      ${If} $2 = 0
        ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,4).r2'
        ${If} $2 = 0
        ${AndIf} $3 == "$Root\Spark Harness.exe"
          Delete "$5"
        ${EndIf}
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
FunctionEnd

Section "Uninstall"
  ReadRegStr $0 HKCU "${REGKEY}" "DisplayVersion"
  StrCmp $0 "${VERSION}" +2
    Abort
  Call un.CheckInstalled
  StrCmp $OldLayout "${LAYOUT}" +2
    Abort
  SetOutPath "$TEMP"
  StrCpy $5 "$SMPROGRAMS\Spark Harness.lnk"
  Call un.RemoveShortcut
  StrCpy $5 "$DESKTOP\Spark Harness.lnk"
  Call un.RemoveShortcut
  StrCpy $Tree "$Root"
  Call un.RemovePayload
  !insertmacro Unregister
SectionEnd
