"""Export just the built /app tree from the tested Linux relay image."""

import hashlib
import io
from pathlib import Path
import re
import stat
import sys
import zipfile

sys.dont_write_bytecode = True
from receive import BASE, decode, require


def pack(app, revision):
    require(re.fullmatch("[a-f0-9]{40}", revision), "Invalid commit")
    dockerfile = Path(__file__).resolve().parents[2] / "Dockerfile"
    require(dockerfile.read_text().splitlines()[0] == f"FROM {BASE} AS base", "Update the host runtime first")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        archive.comment = f"spark-relay-v1 {revision} {BASE}".encode()
        for path in sorted(app.rglob("*")):
            require(not path.is_symlink(), "Unexpected symbolic link")
            if path.is_dir():
                continue
            require(path.is_file(), "Only regular files may be deployed")
            entry = zipfile.ZipInfo(path.relative_to(app).as_posix())
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(entry, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    data = buf.getvalue()
    decode(data, revision)
    return data


if __name__ == "__main__":
    _, source, commit, output = sys.argv
    bundle = pack(Path(source), commit)
    with open(output, "xb") as file:
        file.write(bundle)
    print(hashlib.sha256(bundle).hexdigest())
