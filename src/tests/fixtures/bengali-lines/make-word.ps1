# Makes word.pdf of this folder with the desktop Microsoft Word.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File make-word.ps1 -Out <folder>
#
# It starts its OWN hidden Word and closes only that one.
param([Parameter(Mandatory = $true)][string]$Out)
$ErrorActionPreference = "Stop"
$path = [string]::Concat((Resolve-Path $Out).Path, "\word.pdf")
function Letters([int[]]$codes) { -join ($codes | ForEach-Object { [char]$_ }) }
# "ami shiksha mulya shri", in Bengali letters.
$line = @(
  (Letters @(0x0986, 0x09AE, 0x09BF)),
  (Letters @(0x09B6, 0x09BF, 0x0995, 0x09CD, 0x09B7, 0x09BE)),
  (Letters @(0x09AE, 0x09C2, 0x09B2, 0x09CD, 0x09AF)),
  (Letters @(0x09B6, 0x09CD, 0x09B0, 0x09C0))
) -join " "

$before = @(Get-Process WINWORD -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$word = New-Object -ComObject Word.Application
$mine = @(Get-Process WINWORD | Where-Object { $before -notcontains $_.Id })
if ($mine.Count -ne 1 -or $word.Documents.Count -ne 0) {
  throw "This is not a Word of our own; nothing was done."
}
try {
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Add()
  $p = $doc.PageSetup
  $p.LeftMargin = 40; $p.RightMargin = 20; $p.TopMargin = 30; $p.BottomMargin = 20
  $p.HeaderDistance = 10; $p.FooterDistance = 10
  $p.PageWidth = 300; $p.PageHeight = 160
  $r = $doc.Range()
  $r.Text = $line
  $r.Font.Name = "Nirmala UI"; $r.Font.NameBi = "Nirmala UI"
  $r.Font.Size = 20; $r.Font.SizeBi = 20
  $r.NoProofing = 1
  $doc.RemovePersonalInformation = $true
  $doc.ExportAsFixedFormat($path, 17, $false, 0, 0, 1, 1, 0, $false, $true, 0, $false)
  $doc.Close($false)
}
finally {
  $word.Quit([ref]0)
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
}

# The dates in UTC, in place, so that no byte moves (as word-export/make.ps1).
$latin1 = [Text.Encoding]::GetEncoding(28591)
$text = $latin1.GetString([IO.File]::ReadAllBytes($path))
$text = $text -replace "(D:\d{14})[+-]\d\d'\d\d'", "`$1+00'00'"
$text = $text -replace "(\d\dT\d\d:\d\d:\d\d)[+-]\d\d:\d\d", "`$1+00:00"
[IO.File]::WriteAllBytes($path, $latin1.GetBytes($text))
