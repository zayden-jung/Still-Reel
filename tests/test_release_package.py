import hashlib
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from package_release import package


class ReleasePackageTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.dist = root / "dist"
        self.output = root / "release"
        self.dist.mkdir()
        self.manifest = {
            "version": "0.3.14",
            "action": {"default_icon": {"16": "icons/16.png"}, "default_popup": "popup.html?quick"},
            "icons": {"16": "icons/16.png"},
            "background": {"service_worker": "downloads.js"},
            "content_scripts": [{"js": ["content.js"]}],
            "default_locale": "en",
        }
        self.save_manifest()
        self.files = {
            "THIRD-PARTY-NOTICES.txt", "popup.css", "popup.js", "popup.html",
            "index-blob.html", "index-blob.js", "downloads.js", "content.js",
            "icons/16.png", "_locales/en/messages.json", "_locales/zh_CN/messages.json",
        }
        for name in self.files | {"unexpected.txt"}:
            path = self.dist / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(name.encode())

    def save_manifest(self):
        (self.dist / "manifest.json").write_text(json.dumps(self.manifest), encoding="utf-8")

    def test_archive_installs_from_one_directory_and_is_reproducible(self):
        archive = package(self.dist, self.output)
        self.assertEqual(archive.name, "Still-Reel-0.3.14-chrome.zip")
        with ZipFile(archive) as bundle:
            self.assertEqual(set(bundle.namelist()), {"Still-Reel/" + name for name in self.files | {"manifest.json"}})
            self.assertEqual(json.loads(bundle.read("Still-Reel/manifest.json")), self.manifest)
            self.assertEqual(bundle.read("Still-Reel/_locales/zh_CN/messages.json"), b"_locales/zh_CN/messages.json")
        original = archive.read_bytes()
        self.assertEqual(package(self.dist, self.output).read_bytes(), original)
        self.assertEqual(archive.with_suffix(".zip.sha256").read_text().split(),
                         [hashlib.sha256(original).hexdigest(), archive.name])

    def test_a_missing_popup_asset_stops_packaging(self):
        (self.dist / "popup.js").unlink()
        with self.assertRaisesRegex(ValueError, "Missing release file: popup.js"):
            package(self.dist, self.output)
        self.assertFalse(self.output.exists())

    def test_a_manifest_path_cannot_escape_the_build(self):
        self.manifest["background"]["service_worker"] = "../local-settings.js"
        self.save_manifest()
        with self.assertRaisesRegex(ValueError, "Unsafe path"):
            package(self.dist, self.output)


if __name__ == "__main__":
    unittest.main()
