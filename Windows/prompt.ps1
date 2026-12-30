$global:__tsPipe = [System.IO.Pipes.NamedPipeClientStream]::new('.', '__PIPE_NAME__', [System.IO.Pipes.PipeDirection]::Out)
try {
    $global:__tsPipe.Connect(3500)
    $global:__tsWriter = [IO.StreamWriter]::new($global:__tsPipe, [Text.UTF8Encoding]::new($false))
    $global:__tsWriter.AutoFlush = $true
    function global:__tsEmit([string]$kind, [string]$value) {
        try {
            $v = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value))
            $global:__tsWriter.WriteLine($kind + ':' + $v)
        } catch { }
    }
    Import-Module PSReadLine -ErrorAction SilentlyContinue
    $global:__tsOldPrompt = $function:prompt
    $global:__tsRead = $function:PSConsoleHostReadLine
    if ($global:__tsRead) {
        function global:PSConsoleHostReadLine {
            $line = & $global:__tsRead
            $skip = [IO.Directory]::Exists($global:__tsSkipPath)
            if ($skip) { try { [IO.Directory]::Delete($global:__tsSkipPath) } catch { } }
            if (!$skip -and $line -and ($line.Length -le 4096) -and ($line -notmatch '(^\s|[\r\n]|password|passwd|secret|token|api[_-]?key|authorization:|private[_-]?key|://[^/\s]+:[^/\s]+@)') -and ![IO.Directory]::Exists($global:__tsPausePath)) {
                __tsEmit 'start' $line
            } elseif ($line) { __tsEmit 'busy' '' }
            return $line
        }
    }
    $global:__tsPausePath = $env:TOSHELL_PAUSE_PATH
    $global:__tsSkipPath = $global:__tsPausePath + '.__PANE_ID__'
    Remove-Item Env:TOSHELL_PAUSE_PATH -ErrorAction SilentlyContinue
    function global:prompt {
        $ok = $?
        $code = if ($ok) {0} elseif ($LASTEXITCODE) {$LASTEXITCODE} else {1}
        if ($PWD.Provider.Name -eq 'FileSystem') { __tsEmit 'cwd' $PWD.ProviderPath }
        __tsEmit 'end' ([string]$code)
        if ($global:__tsOldPrompt) { & $global:__tsOldPrompt } else { 'PS ' + $PWD.Path + '> ' }
    }
} catch { Write-Warning 'toshell: PowerShell integration unavailable; standard input remains enabled.' }
