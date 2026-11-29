import base64
import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest


spec = importlib.util.spec_from_file_location(
    'extract_base64_images', Path(__file__).parents[1] / 'scripts/extract-base64-images.py')
extractor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extractor)

PNG = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCwAAAABJRU5ErkJggg==')
URL = b'data:image/png;base64,' + base64.b64encode(PNG)
NAME = hashlib.sha256(PNG).hexdigest()[:24] + '.png'


class ExtractBase64ImagesTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name) / 'packages/resources'
        (self.root / 'pages/nested').mkdir(parents=True)

    def page(self, name, source):
        path = self.root / 'pages' / name
        path.write_bytes(source)
        return path

    def test_extracts_html_svg_css_and_markdown_and_preserves_surrounding_bytes(self):
        source = (b'---\r\nlayout: none\r\n---\r\n<img src="' + URL
                  + b'" width="10"><svg><image xlink:href=\'' + URL
                  + b'\'/></svg><div style="background:url(' + URL
                  + b')"></div>\r\n![alt](' + URL + b' "title")\r\n')
        page = self.page('one.md', source)
        summary = extractor.extract_library(self.root)
        self.assertEqual(page.read_bytes(), source.replace(URL, ('../assets/' + NAME).encode()))
        self.assertEqual((self.root / 'assets' / NAME).read_bytes(), PNG)
        self.assertEqual(summary['imageReferences'], 4)
        self.assertEqual(summary['uniqueImages'], 1)
        self.assertEqual(summary['newAssets'], 1)
        self.assertFalse((Path(self.temporary.name) / 'assets').exists())

    def test_deduplicates_across_pages_reuses_assets_and_is_idempotent(self):
        (self.root / 'assets').mkdir()
        (self.root / 'assets' / NAME).write_bytes(PNG)
        self.page('one.md', b'<img src="' + URL + b'">')
        nested = self.page('nested/two.md', b'![alt](' + URL + b')')
        summary = extractor.extract_library(self.root)
        self.assertIn(('../../assets/' + NAME).encode(), nested.read_bytes())
        self.assertEqual(summary['imageReferences'], 2)
        self.assertEqual(summary['reusedAssets'], 1)
        self.assertEqual(summary['newAssets'], 0)
        before = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in self.root.rglob('*') if p.is_file()}
        self.assertEqual(extractor.extract_library(self.root)['changedPages'], 0)
        self.assertEqual(before, {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in before})

    def test_dry_run_creates_no_assets_and_leaves_page_untouched(self):
        page = self.page('one.md', URL)
        modified = page.stat().st_mtime_ns
        summary = extractor.extract_library(self.root, dry_run=True)
        self.assertEqual(summary['changedPages'], 1)
        self.assertEqual(summary['savedPageBytes'], len(URL) - len('../assets/' + NAME))
        self.assertEqual(page.read_bytes(), URL)
        self.assertEqual(page.stat().st_mtime_ns, modified)
        self.assertFalse((self.root / 'assets').exists())

    def test_handles_quoted_multiline_and_percent_encoded_base64_and_svg(self):
        svg = b'<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'
        payload = base64.b64encode(PNG)
        wrapped = payload[:30] + b'\r\n  ' + payload[30:]
        source = (b'<img src="data:image/png;charset=utf-8;BASE64,' + wrapped
                  + b'"><image href="data:image/png;base64,' + payload.replace(b'=', b'%3D')
                  + b'"/><img src="data:image/svg+xml;base64,' + base64.b64encode(svg) + b'">')
        page = self.page('one.md', source)
        summary = extractor.extract_library(self.root)
        self.assertEqual(summary['imageReferences'], 3)
        self.assertEqual(summary['uniqueImages'], 2)
        self.assertEqual((self.root / 'assets' / NAME).read_bytes(), PNG)
        self.assertEqual(next((self.root / 'assets').glob('*.svg')).read_bytes(), svg)
        self.assertNotIn(b'data:image', page.read_bytes())

    def test_preserves_inline_vectors_non_base64_urls_and_other_data_types(self):
        source = (b'<svg><path d="M0 0L1 1"/></svg><img src="../assets/already.png">'
                  b'<img src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E">'
                  b'<a href="data:text/plain;base64,SGVsbG8=">hello</a>')
        page = self.page('one.md', source)
        self.assertEqual(extractor.extract_library(self.root)['changedPages'], 0)
        self.assertEqual(page.read_bytes(), source)
        self.assertFalse((self.root / 'assets').exists())

    def test_rejects_bad_data_before_writing_anything_for_that_page(self):
        for bad in (b'data:image/png;base64,invalid!', b'data:image/png;base64,',
                    b'data:image/bmp;base64,SGVsbG8='):
            with self.subTest(url=bad):
                source = b'<img src="' + URL + b'"><img src="' + bad + b'">'
                page = self.page('one.md', source)
                with self.assertRaises(ValueError):
                    extractor.extract_library(self.root)
                self.assertEqual(page.read_bytes(), source)
                self.assertFalse((self.root / 'assets').exists())

    def test_does_not_overwrite_existing_asset_with_different_content(self):
        (self.root / 'assets').mkdir()
        asset = self.root / 'assets' / NAME
        asset.write_bytes(b'existing content')
        page = self.page('one.md', URL)
        for dry_run in (True, False):
            with self.assertRaisesRegex(ValueError, 'different content'):
                extractor.extract_library(self.root, dry_run=dry_run)
            self.assertEqual(page.read_bytes(), URL)
            self.assertEqual(asset.read_bytes(), b'existing content')


if __name__ == '__main__':
    unittest.main()
