# Makes the Word fixtures of this folder with the desktop Microsoft Word.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File make-word.ps1 -Out <folder> [-Font <name>]
#
# It starts its OWN hidden Word and closes only that one. The words come from
# source.json; the documents carry no author, no title and no company.
# Everything not said here is what a new Word document has: the built-in
# styles, their spacing and their size.
param([Parameter(Mandatory = $true)][string]$Out, [string]$Font)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force $Out | Out-Null
$Out = (Resolve-Path $Out).Path
$json = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "source.json"), [Text.Encoding]::UTF8)
$docs = $json | ConvertFrom-Json
$faces = @{ letter = "Calibri"; report = "Aptos"; minutes = "Times New Roman"; shapes = "Cambria" }

$before = @(Get-Process WINWORD -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$word = New-Object -ComObject Word.Application
$mine = @(Get-Process WINWORD | Where-Object { $before -notcontains $_.Id })
if ($mine.Count -ne 1 -or $word.Documents.Count -ne 0) {
  throw "This is not a Word of our own; nothing was done."
}
try {
  $word.Visible = $false
  $word.DisplayAlerts = 0
  foreach ($name in "letter", "report", "minutes", "shapes") {
    $source = $docs.$name
    $face = if ($Font) { $Font } else { $faces[$name] }
    $doc = $word.Documents.Add()
    # Normal: the face for the words. Headings keep their own look.
    $doc.Styles.Item(-1).Font.Name = $face
    $doc.Styles.Item(-1).Font.Size = 11
    $doc.Content.NoProofing = 1

    # The last, empty paragraph is where the next block goes.
    function Get-Last { $doc.Paragraphs.Item($doc.Paragraphs.Count) }
    foreach ($b in $source.blocks) {
      $p = Get-Last
      if ($b.kind -eq "table") {
        $rows = @($b.rows)
        $t = $doc.Tables.Add($p.Range, $rows.Count, @($rows[0]).Count)
        $t.Borders.Enable = 1
        for ($r = 0; $r -lt $rows.Count; $r++) {
          for ($c = 0; $c -lt @($rows[$r]).Count; $c++) {
            $t.Cell($r + 1, $c + 1).Range.Text = @($rows[$r])[$c]
          }
        }
        continue
      }
      if ($b.kind -eq "list") {
        foreach ($item in $b.items) {
          $p = Get-Last
          $p.Range.InsertBefore($item)
          $p.Style = -49
          $doc.Paragraphs.Add() | Out-Null
          (Get-Last).Style = -1
        }
        continue
      }
      # **bold**, __underlined__ and [a link](address).
      $marks = [regex]::Match($b.text, '^(.*?)(\*\*|__|\[)(.+?)(?:\*\*|__|\]\((.+?)\))(.*)$')
      $text = if ($marks.Success) { $marks.Groups[1].Value + $marks.Groups[3].Value + $marks.Groups[5].Value } else { $b.text }
      $p.Range.InsertBefore($text)
      $p.Style = if ($b.kind -eq "heading") { -3 } else { -1 }
      $align = if ($b.align) { $b.align } elseif ($b.kind -eq "heading") { "left" } else { $source.align }
      $p.Alignment = @{ left = 0; center = 1; right = 2; justify = 3 }[$align]
      if ($b.indent) { $p.FirstLineIndent = 22 }
      if ($marks.Success) {
        $at = $p.Range.Start + $marks.Groups[1].Length
        $r = $doc.Range($at, $at + $marks.Groups[3].Length)
        switch ($marks.Groups[2].Value) {
          "**" { $r.Bold = 1 }
          "__" { $r.Underline = 1 }
          "[" { $doc.Hyperlinks.Add($r, $marks.Groups[4].Value) | Out-Null }
        }
      }
      $doc.Paragraphs.Add() | Out-Null
      $p = Get-Last
      $p.Style = -1
      $p.Range.Font.Reset()
      $p.Format.Reset()
    }
    $doc.RemovePersonalInformation = $true
    # The cast matters: Word waits for ever on Join-Path's wrapped string.
    $path = [string]::Concat($Out, "\word-$name.pdf")
    # The report is tagged. See ../word-export/make.ps1 for the arguments.
    $doc.ExportAsFixedFormat($path, 17, $false, 0, 0, 1, 1, 0, $false, $true, 0, ($name -eq "report"))
    $doc.Close($false)
  }
}
finally {
  $word.Quit([ref]0)
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
}

# Word writes this computer's time zone into the dates. Say UTC, in place, so
# that no byte moves.
$latin1 = [Text.Encoding]::GetEncoding(28591)
foreach ($file in Get-ChildItem $Out -Filter word-*.pdf) {
  $text = $latin1.GetString([IO.File]::ReadAllBytes($file.FullName))
  $text = $text -replace "(D:\d{14})[+-]\d\d'\d\d'", "`$1+00'00'"
  $text = $text -replace "(\d\dT\d\d:\d\d:\d\d)[+-]\d\d:\d\d", "`$1+00:00"
  [IO.File]::WriteAllBytes($file.FullName, $latin1.GetBytes($text))
}
