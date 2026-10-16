$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$output = Join-Path $PSScriptRoot 'long.wav'
if (Test-Path -LiteralPath $output) { throw 'Long test recording already exists; refusing overwrite.' }
try {
    $voice.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet, [System.Speech.Synthesis.VoiceAge]::NotSet, 0, [System.Globalization.CultureInfo]::GetCultureInfo('en-US'))
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(24000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
    $voice.SetOutputToWaveFile($output, $format)
    $voice.Speak('Please explain, in about two hundred words, how a beginner should prepare for a three day train journey. Give a continuous spoken answer covering packing, tickets, food, and rest, with complete sentences.')
} finally {
    $voice.Dispose()
}
Get-Item -LiteralPath $output | Select-Object FullName, Length
Get-FileHash -LiteralPath $output -Algorithm SHA256
