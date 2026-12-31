!include "StrFunc.nsh"
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
  !define T3StrRep '${UnStrRep}'
!else
  ${StrRep}
  !define T3StrRep '${StrRep}'
  Var t3AppWasRunning
!endif

!macro customAppRunningMessages
  !ifndef BUILD_UNINSTALLER
    StrCpy $t3AppWasRunning 1
  !endif
  Push $0
  Push $1
  ${If} $IsPowerShellAvailable == 0
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", t "$INSTDIR")'
    nsExec::ExecToStack /TIMEOUT=${POWERSHELL_TIMEOUT_MS} `"$PowerShellPath" -NoProfile -NonInteractive -C "Get-CimInstance -ClassName Win32_Process | Where-Object { $$_.ExecutablePath -and [IO.Path]::GetDirectoryName($$_.ExecutablePath) -eq $$env:T3CODE_INSTALL_DIR } | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($$_.ExecutablePath) } | Where-Object { $$_ -in 'T3 Code (Alpha)', 'T3 Code (Beta)', 'T3 Code (Nightly)' } | Select-Object -First 1 | ForEach-Object { [Console]::Write($$_) }"`
    Pop $0
    Pop $1
    System::Call 'kernel32::SetEnvironmentVariable(t "T3CODE_INSTALL_DIR", p 0)'
    ${If} $0 == 0
      ${If} $1 == "T3 Code (Alpha)"
      ${OrIf} $1 == "T3 Code (Beta)"
      ${OrIf} $1 == "T3 Code (Nightly)"
        ${T3StrRep} $appRunningMessage $appRunningMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appClosingMessage $appClosingMessage "${PRODUCT_NAME}" $1
        ${T3StrRep} $appCannotBeClosedMessage $appCannotBeClosedMessage "${PRODUCT_NAME}" $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $1
  Pop $0
!macroend

# Settings > Apps > Default apps lists an app that registers these keys.
!define BROWSER_ID "T3 Code"
!define BROWSER_KEY "Software\Clients\StartMenuInternet\${BROWSER_ID}"
!define BROWSER_HANDLER "T3CodeWebLink"

!macro registerBrowser
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BROWSER_HANDLER}" "" "${PRODUCT_NAME}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BROWSER_HANDLER}\DefaultIcon" "" "$appExe,0"
  # After "--" the app never reads a link as an option.
  WriteRegStr SHELL_CONTEXT "Software\Classes\${BROWSER_HANDLER}\shell\open\command" "" '"$appExe" -- "%1"'

  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}" "" "${PRODUCT_NAME}"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\shell\open\command" "" '"$appExe"'
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\Capabilities" "ApplicationName" "${PRODUCT_NAME}"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\Capabilities" "ApplicationDescription" "${APP_DESCRIPTION}"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\Capabilities" "ApplicationIcon" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\Capabilities\URLAssociations" "http" "${BROWSER_HANDLER}"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\Capabilities\URLAssociations" "https" "${BROWSER_HANDLER}"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\Capabilities\FileAssociations" ".htm" "${BROWSER_HANDLER}"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\Capabilities\FileAssociations" ".html" "${BROWSER_HANDLER}"
  WriteRegStr SHELL_CONTEXT "${BROWSER_KEY}\Capabilities\FileAssociations" ".xhtml" "${BROWSER_HANDLER}"
  WriteRegStr SHELL_CONTEXT "Software\RegisteredApplications" "${BROWSER_ID}" "${BROWSER_KEY}\Capabilities"
  System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

!macro customUnInstall
  # An update runs the old uninstaller first, and must not drop the user's default browser.
  ${IfNot} ${isUpdated}
    DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "${BROWSER_ID}"
    DeleteRegKey SHELL_CONTEXT "${BROWSER_KEY}"
    DeleteRegKey SHELL_CONTEXT "Software\Classes\${BROWSER_HANDLER}"
  ${EndIf}
!macroend

!macro customInstall
  !insertmacro registerBrowser

  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${IfNot} ${FileExists} "$newStartMenuLink"
      !insertmacro createMenuDirectory
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      ClearErrors
    ${EndIf}
    # The template keeps existing shortcuts as they are. Without the app ID, the taskbar shows the
    # running window apart from its pin. A pin is a copy, so repairing the Start Menu does not reach it.
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${If} ${FileExists} "$QUICKLAUNCH\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk"
      WinShell::SetLnkAUMI "$QUICKLAUNCH\User Pinned\TaskBar\${SHORTCUT_NAME}.lnk" "${APP_ID}"
    ${EndIf}
  !endif

  # The template relaunches after a silent install only with --force-run, which WinGet does not pass.
  ${If} ${Silent}
  ${AndIfNot} ${isForceRun}
  ${AndIf} $t3AppWasRunning == 1
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
  ${EndIf}
!macroend
