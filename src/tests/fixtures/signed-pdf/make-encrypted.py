"""The password-protected signed fixture (see README.md beside this file).

pypdf writes and encrypts the file (RC4 128-bit, revision 3), openssl signs
its bytes. The open password is a test value: "open-signed-test".

    python -I make-encrypted.py <folder with make.mjs's rsa.key and rsa.pem>
"""

import re
import subprocess
import sys
from pathlib import Path

import pypdf
from pypdf.generic import (
    ArrayObject,
    ByteStringObject,
    DictionaryObject,
    NameObject,
    NumberObject,
    TextStringObject,
)

HERE = Path(__file__).resolve().parent
KEYS = Path(sys.argv[1]).resolve()
SIZE = 3000
N = NameObject

writer = pypdf.PdfWriter(clone_from=str(HERE / "no-signature.pdf"))
page = writer.pages[0]
sig = writer._add_object(
    DictionaryObject(
        {
            N("/Type"): N("/Sig"),
            N("/Filter"): N("/Adobe.PPKLite"),
            N("/SubFilter"): N("/adbe.pkcs7.detached"),
            N("/ByteRange"): ArrayObject(
                [NumberObject(0)]
                + [NumberObject(n) for n in (1111111111, 2222222222, 3333333333)]
            ),
            N("/Contents"): ByteStringObject(b"\x00" * SIZE),
            N("/Reason"): TextStringObject("Signed under a password"),
        }
    )
)
widget = writer._add_object(
    DictionaryObject(
        {
            N("/Type"): N("/Annot"),
            N("/Subtype"): N("/Widget"),
            N("/FT"): N("/Sig"),
            N("/T"): TextStringObject("buyer"),
            N("/Rect"): ArrayObject([NumberObject(0)] * 4),
            N("/P"): page.indirect_reference,
            N("/V"): sig,
        }
    )
)
page[N("/Annots")] = ArrayObject([widget])
writer._root_object[N("/AcroForm")] = DictionaryObject(
    {N("/Fields"): ArrayObject([widget]), N("/SigFlags"): NumberObject(3)}
)
writer.encrypt("open-signed-test", "owner-signed-test", use_128bit=True)
scratch = KEYS / "encrypted.pdf"
writer.write(str(scratch))
data = bytearray(scratch.read_bytes())
hole = max(re.finditer(rb"/Contents\s*<([0-9a-fA-F]+)>", data), key=lambda m: len(m[0]))
start, end = hole.start(1) - 1, hole.end(1) + 1
array = re.search(rb"/ByteRange \[([^\]]*)\]", data)
values = f"0 {start} {end} {len(data) - end}".encode()
data[array.start(1) : array.end(1)] = values.ljust(len(array[1]))
content = KEYS / "encrypted.bin"
content.write_bytes(data[:start] + data[end:])
blob = subprocess.run(
    ["openssl", "cms", "-sign", "-binary", "-in", str(content), "-signer",
     str(KEYS / "rsa.pem"), "-inkey", str(KEYS / "rsa.key"), "-outform", "DER",
     "-md", "sha256", "-nosmimecap"],
    check=True,
    capture_output=True,
).stdout
data[start:end] = b"<" + blob.hex().encode().ljust(end - start - 2, b"0") + b">"
(HERE / "encrypted.pdf").write_bytes(data)
