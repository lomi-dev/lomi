#!/usr/bin/env python3
"""Print RELEASE_PUBLIC_KEY from src-tauri/src/updater.rs as lowercase hex.

Fails for the all-zero placeholder (`[0; N]`) or any key that is not 1984 bytes.
Supported initializer: a byte list such as `[0x01, 0x02, ...]` (decimal also works).
"""
import pathlib
import re
import sys

source = pathlib.Path(__file__).resolve().parents[1] / "src-tauri" / "src" / "updater.rs"
found = re.search(r"const RELEASE_PUBLIC_KEY:[^=]*=\s*(\[.*?\])\s*;", source.read_text(), re.S)
if found is None:
    sys.exit("RELEASE_PUBLIC_KEY not found in updater.rs")
body = re.sub(r"//[^\n]*", "", found.group(1))[1:-1]
if re.fullmatch(r"\s*0\s*;.*", body, re.S):
    sys.exit("RELEASE_PUBLIC_KEY is still the all-zero placeholder")
try:
    key = bytes(int(x, 0) for x in body.replace("\n", " ").split(",") if x.strip())
except ValueError:
    sys.exit("RELEASE_PUBLIC_KEY must be a plain byte list")
if len(key) != 1984 or not any(key):
    sys.exit("RELEASE_PUBLIC_KEY must be 1984 non-zero bytes")
print(key.hex())
