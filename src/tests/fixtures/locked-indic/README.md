# A Bengali page that is locked against changes

`chrome-noto.pdf` is `../indic-lines/chrome-noto.pdf`, encrypted by pypdf 6.19
with RC4-128, an empty open password and the owner password "owner". It opens
in every viewer without a password, as many a bank statement does.

pdf-lib cannot decrypt a file, so until 2026-12-27 its slides had the words of
an Indian script in pieces (`src/lib/workers/pdf-office-export/scan-words.ts`).

    w = pypdf.PdfWriter(clone_from="src/tests/fixtures/indic-lines/chrome-noto.pdf")
    w.encrypt("", "owner", algorithm="RC4-128",
              permissions_flag=pypdf.constants.UserAccessPermissions(4))
    w.write("src/tests/fixtures/locked-indic/chrome-noto.pdf")
