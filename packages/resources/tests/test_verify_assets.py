import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('verify_assets', Path(__file__).resolve().parents[1] / 'scripts' / 'verify-assets.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class VerifyAssetsTest(unittest.TestCase):
    def test_checks_relative_image_and_font_references_and_missing_pages(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'pages').mkdir()
            (root / 'assets').mkdir()
            (root / 'index.json').write_text(json.dumps({'version': 1, 'entries': [{'file': 'pages/demo.md'}, {'file': 'pages/missing.md'}]}))
            (root / 'pages/demo.md').write_text('<img src="../assets/abc.png"><style>@font-face{src:url("../assets/def.woff2")}</style>')
            (root / 'assets/abc.png').write_bytes(b'image')
            required, missing, pages = module.verify_assets(root)
            self.assertEqual(required, {'abc.png', 'def.woff2'})
            self.assertEqual(missing, ['def.woff2'])
            self.assertEqual(pages, ['pages/missing.md'])
            (root / 'assets/def.woff2').write_bytes(b'font')
            (root / 'pages/missing.md').write_text('Text only')
            self.assertEqual(module.verify_assets(root)[1:], ([], []))


if __name__ == '__main__':
    unittest.main()
