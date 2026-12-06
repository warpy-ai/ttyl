; Windows won't replace or delete an .exe while it runs. The app keeps
; ttyld running from the install folder, and ttyld its workers, so the
; installer and the uninstaller stop them before touching a file: the app
; first, or it would start ttyld again. The Restart Manager matches each
; file's full path, so a ttyld run from another folder keeps running. With
; a window the installer asks first, as Tauri's own check does; /S and /P
; don't ask.

Var TtylSession

!macro TTYL_STOP_RUNNING
  !insertmacro RestartManager_StartSession $TtylSession
  ${If} $TtylSession != ""
    !insertmacro RestartManager_RegisterFile $TtylSession "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro RestartManager_RegisterFile $TtylSession "$INSTDIR\ttyld.exe"
    !insertmacro RestartManager_RegisterFile $TtylSession "$INSTDIR\ttyl-worker.exe"
    !insertmacro RestartManager_RegisterFile $TtylSession "$INSTDIR\ttyl.exe"
    System::Call 'RSTRTMGR::RmGetList(i $TtylSession, *i .r1, *i .r2, p 0, *i .r3) i .r0'
    !insertmacro RestartManager_EndSession $TtylSession
    ; ERROR_MORE_DATA (234): something runs from the install folder.
    ${If} $0 = 234
    ${AndIfNot} ${Silent}
    ${AndIf} $PassiveMode != 1
      nsis_tauri_utils::StrReplace "$(appRunningOkKill)" "{{product_name}}" "${PRODUCTNAME}"
      Pop $1
      ${If} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$1" IDCANCEL`
        nsis_tauri_utils::StrReplace "$(appRunning)" "{{product_name}}" "${PRODUCTNAME}"
        Pop $1
        Abort $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  !insertmacro RestartManager_ShutdownFile "$INSTDIR\${MAINBINARYNAME}.exe" $0
  !insertmacro RestartManager_ShutdownFile "$INSTDIR\ttyld.exe" $0
  !insertmacro RestartManager_ShutdownFile "$INSTDIR\ttyl-worker.exe" $0
  !insertmacro RestartManager_ShutdownFile "$INSTDIR\ttyl.exe" $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro TTYL_STOP_RUNNING
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro TTYL_STOP_RUNNING
!macroend
