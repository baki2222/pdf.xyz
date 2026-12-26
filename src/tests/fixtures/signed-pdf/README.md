# Signed-PDF fixtures

Signed PDFs for the signature checker (`src/lib/pdf/signature-check`). None of
them was made by pdf.xyz's own PDF code: `make.mjs` writes the PDFs byte by
byte and openssl 3.5.6 makes the certificates, signatures and timestamps.
`encrypted.pdf` is written by pypdf, and `mutool-signed.pdf` is signed by
MuPDF, so two other producers are read too.

No user's document went into any file here. Every name is made up, and no
issuer named here exists.

**The private keys were thrown away.** `certificates/` holds the public
certificates only. Running the scripts again makes new keys, so every file
changes; run both, and take all of the output.

    node src/tests/fixtures/signed-pdf/make.mjs <empty scratch folder>
    python -I src/tests/fixtures/signed-pdf/make-encrypted.py <the same folder>

`mutool-signed.pdf` is `mutool sign -s key.p12 -P … -o out.pdf empty-box.pdf 10`
(MuPDF in the worker image) with the `rsa` key. The password of
`encrypted.pdf` is a test value, `open-signed-test`.

What the checker must say about each file is in `check.test.ts`, which fails
when a file here has no answer there.

An independent program was run on the files too, with no network. Where it and
the checker both give an answer about the signed bytes, the answers agree.

Something follows what the signature covers in many of these files: a second
signature, a comment, a filled-in form, a timestamp, or only a line end. The
checker says the same of each of them, and does not say what was added.
