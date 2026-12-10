' Desktop-icon launcher without a console window (docs/design/20-windows-packaging.md).
' Passes its arguments (for example: --target "D:\work\my-project") to agent-village-desktop.js.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
js = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "agent-village-desktop.js")
args = ""
For Each a In WScript.Arguments
  args = args & " """ & a & """"
Next
sh.Run "node """ & js & """" & args, 0, False
