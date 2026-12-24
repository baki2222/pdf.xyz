# Makes the Word fixtures of this folder with the desktop Microsoft Word.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File make.ps1 -Out <folder>
#
# It starts its OWN hidden Word and closes only that one. The words are
# invented; the documents carry no author, no title and no company.
param([Parameter(Mandatory = $true)][string]$Out)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path

$body = "The garden committee meets on the first Monday of the month. " +
  "Members bring seeds, tools and a short note about the beds they look after. " +
  "The shed key hangs by the door, and the last person out locks the gate."
$fonts = [ordered]@{
  calibri = "Calibri"; times = "Times New Roman"; aptos = "Aptos"; cambria = "Cambria"
}

$before = @(Get-Process WINWORD -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$word = New-Object -ComObject Word.Application
$mine = @(Get-Process WINWORD | Where-Object { $before -notcontains $_.Id })
if ($mine.Count -ne 1 -or $word.Documents.Count -ne 0) {
  throw "This is not a Word of our own; nothing was done."
}
try {
  $word.Visible = $false
  $word.DisplayAlerts = 0
  foreach ($key in $fonts.Keys) {
    foreach ($align in @("left", "justified")) {
      $doc = $word.Documents.Add()
      $doc.PageSetup.PageWidth = 420
      $doc.PageSetup.PageHeight = 300
      $doc.PageSetup.LeftMargin = 60
      $doc.PageSetup.RightMargin = 60
      $doc.PageSetup.TopMargin = 40
      $doc.PageSetup.BottomMargin = 40
      $r = $doc.Range()
      $r.Text = $body
      $r.Font.Name = $fonts[$key]
      $r.Font.Size = 11
      $r.NoProofing = 1
      if ($align -eq "justified") { $r.ParagraphFormat.Alignment = 3 } else { $r.ParagraphFormat.Alignment = 0 }
      $doc.RemovePersonalInformation = $true
      foreach ($tagged in @($true, $false)) {
        $name = if ($tagged) { "$key-$align-tagged.pdf" } else { "$key-$align.pdf" }
        # The cast matters: Word waits for ever on Join-Path's wrapped string.
        $path = [string]::Concat($Out, "\", $name)
        # path, PDF, open after, print quality, whole document, from, to,
        # content, document properties, keep IRM, no bookmarks, tags
        $doc.ExportAsFixedFormat($path, 17, $false, 0, 0, 1, 1, 0, $false, $true, 0, $tagged)
      }
      $doc.Close($false)
    }
  }
}
finally {
  $word.Quit([ref]0)
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
}

# Word writes this computer's time zone into the dates. Say UTC, in place, so
# that no byte moves.
$latin1 = [Text.Encoding]::GetEncoding(28591)
foreach ($file in Get-ChildItem $Out -Filter *.pdf) {
  $text = $latin1.GetString([IO.File]::ReadAllBytes($file.FullName))
  $text = $text -replace "(D:\d{14})[+-]\d\d'\d\d'", "`$1+00'00'"
  $text = $text -replace "(\d\dT\d\d:\d\d:\d\d)[+-]\d\d:\d\d", "`$1+00:00"
  [IO.File]::WriteAllBytes($file.FullName, $latin1.GetBytes($text))
}
