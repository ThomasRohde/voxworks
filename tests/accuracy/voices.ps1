# Optional Windows-only test generator. Uses installed voices without playback
# or voice downloads. No generated audio is distributed.
param([switch]$SwitchLanguages)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
$async = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
} | Select-Object -First 1
$read = $async.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
$phrases = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $PSScriptRoot 'phrases.json') | ConvertFrom-Json
$base = Join-Path $PSScriptRoot '..\..\.scratch\accuracy'
if ($SwitchLanguages) { $base = Join-Path $PSScriptRoot '..\..\.scratch\speakers\switch' }
foreach ($lang in @('da-DK','en-US')) {
    $voice = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | Where-Object {
        $_.Language -eq $lang -and $_.DisplayName -match 'Helle|Zira'
    } | Select-Object -First 1
    if (-not $voice) { throw "Required test voice unavailable for $lang" }
    $synth = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::new()
    try {
        $synth.Voice = $voice
        $i = 0
        foreach ($split in @('voices-dev','voices-test')) {
            $dir = Join-Path $base "$lang\$split"
            New-Item -ItemType Directory -Force -Path $dir | Out-Null
            $rows = foreach ($j in 1..12) {
                $spoken = $lang
                if ($SwitchLanguages -and $j % 2 -eq 0) {
                    $spoken = if ($lang -eq 'en-US') { 'da-DK' } else { 'en-US' }
                }
                $text = $phrases.$spoken[$i]
                $i++
                $file = "$i.wav"
                $path = Join-Path $dir $file
                $task = $read.Invoke($null,@($synth.SynthesizeTextToStreamAsync($text)))
                $stream = $task.GetAwaiter().GetResult()
                $inputStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
                $outputStream = [System.IO.File]::Create($path)
                try { $inputStream.CopyTo($outputStream) }
                finally { $outputStream.Dispose(); $inputStream.Dispose(); $stream.Dispose() }
                [ordered]@{ id = [string]$i; source = $file; expected = $text; voice = $voice.DisplayName; sha256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() }
            }
            [IO.File]::WriteAllText((Join-Path $dir 'manifest.json'),(ConvertTo-Json -InputObject $rows),[Text.UTF8Encoding]::new($false))
            Write-Output "$split $lang $($voice.DisplayName) $($rows.Count)"
        }
    } finally { $synth.Dispose() }
}
