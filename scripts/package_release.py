"""Package a fresh build as an unpacked Chrome extension."""

import argparse
import hashlib
import json
import re
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def release_files(dist):
    """Collect the launchable extension, without test or workspace files."""
    manifest = json.loads((dist / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    if not re.fullmatch(r"\d+(?:\.\d+){2}", version):
        raise ValueError("The extension version must use three numeric components")
    action = manifest["action"]
    items = {
        "manifest.json", "THIRD-PARTY-NOTICES.txt",
        # The popup and offscreen document load these outside the manifest.
        "popup.css", "popup.js", "index-blob.html", "index-blob.js",
        urlsplit(action["default_popup"]).path,
        manifest["background"]["service_worker"],
        *manifest["icons"].values(), *action["default_icon"].values(),
    }
    for entry in manifest["content_scripts"]:
        items.update(entry.get("js", []))
        items.update(entry.get("css", []))
    items.update(path.relative_to(dist).as_posix() for path in dist.glob("_locales/*/messages.json"))
    items.add(f"_locales/{manifest['default_locale']}/messages.json")

    files = []
    for item in sorted(items):
        relative = PurePosixPath(item)
        if relative.is_absolute() or ".." in relative.parts or "\\" in item:
            raise ValueError(f"Unsafe path in the extension manifest: {item}")
        source = dist / relative
        if not source.is_file() or not source.resolve().is_relative_to(dist):
            raise ValueError(f"Missing release file: {item}")
        files.append((item, source))
    return version, files


def package(dist, output):
    """Write a reproducible ZIP and its SHA-256 digest next to one another."""
    version, files = release_files(dist.resolve())
    output.mkdir(parents=True, exist_ok=True)
    name = f"Still-Reel-{version}-chrome.zip"
    with TemporaryDirectory(dir=output) as staging:
        archive = Path(staging) / name
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as bundle:
            for relative, source in files:
                entry = ZipInfo(f"Still-Reel/{relative}")
                entry.external_attr = 0o100644 << 16
                bundle.writestr(entry, source.read_bytes(), compress_type=ZIP_DEFLATED)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        checksum = archive.with_suffix(".zip.sha256")
        checksum.write_text(f"{digest}  {name}\n", encoding="ascii")
        archive.replace(output / name)
        checksum.replace(output / checksum.name)
    return output / name


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", type=Path, default=Path("dist"))
    parser.add_argument("--out", type=Path, default=Path("release"))
    options = parser.parse_args()
    print(package(options.dist, options.out))
