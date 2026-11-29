#!/usr/bin/env python3
"""Externalize Base64 image URLs in pages/ into this resource package's assets/."""

import argparse
import base64
import binascii
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
from urllib.parse import unquote_to_bytes


LIBRARY_ROOT = Path(__file__).resolve().parents[1]
IMAGE_HEADER = re.compile(
    rb'''data:image/(?P<subtype>[a-z0-9.+-]+)(?P<parameters>(?:;[^,\s"'<>]*)*),''',
    re.IGNORECASE,
)
URL_END = re.compile(rb'''[\s"'<>)]''')
EXTENSIONS = {
    b'png': 'png',
    b'jpeg': 'jpg',
    b'jpg': 'jpg',
    b'gif': 'gif',
    b'webp': 'webp',
    b'svg+xml': 'svg',
}


def extract_page(source, page, assets_dir):
    """Return rewritten bytes and decoded assets, without touching the filesystem."""
    replacements = []
    assets = {}
    for match in IMAGE_HEADER.finditer(source):
        if b'base64' not in match['parameters'].lower().split(b';'):
            continue
        subtype = match['subtype'].lower()
        if subtype not in EXTENSIONS:
            raise ValueError(f'{page}: unsupported Base64 image type: image/{subtype.decode()}')

        # Quoted HTML/SVG attributes and CSS URLs may wrap their Base64 over lines.
        # Bare Markdown URLs, CSS url(...) and unquoted attributes end at whitespace.
        preceding = source[match.start() - 1:match.start()]
        if preceding in (b'"', b"'"):
            end = source.find(preceding, match.end())
            if end < 0:
                raise ValueError(f'{page}: unterminated Base64 image URL')
        else:
            delimiter = URL_END.search(source, match.end())
            end = delimiter.start() if delimiter else len(source)

        encoded = re.sub(rb'\s+', b'', unquote_to_bytes(source[match.end():end]))
        try:
            blob = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ValueError(f'{page}: invalid Base64 image at byte {match.start()}') from error
        if not blob:
            raise ValueError(f'{page}: empty Base64 image at byte {match.start()}')
        name = hashlib.sha256(blob).hexdigest()[:24] + '.' + EXTENSIONS[subtype]
        if name in assets and assets[name] != blob:
            raise ValueError(f'{page}: image hash collision: {name}')
        assets[name] = blob
        reference = Path(os.path.relpath(assets_dir / name, page.parent)).as_posix().encode()
        replacements.append((match.start(), end, reference))

    # Splice bytes, preserving all surrounding HTML, Markdown, CSS and line endings.
    parts = []
    offset = 0
    for start, end, reference in replacements:
        parts.extend((source[offset:start], reference))
        offset = end
    parts.append(source[offset:])
    return b''.join(parts), assets, len(replacements)


def replace_page(page, content):
    """Replace a complete page atomically, keeping its original permissions."""
    mode = stat.S_IMODE(page.stat().st_mode)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=page.parent, prefix=f'.{page.name}.', delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(content)
        temporary.chmod(mode)
        temporary.replace(page)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def extract_library(root=LIBRARY_ROOT, *, dry_run=False):
    root = Path(root).resolve()
    pages_dir = root / 'pages'
    assets_dir = root / 'assets'
    if not pages_dir.is_dir():
        raise ValueError(f'Pages directory does not exist: {pages_dir}')

    summary = {
        'dryRun': dry_run,
        'assetsDir': str(assets_dir),
        'scannedPages': 0,
        'changedPages': 0,
        'imageReferences': 0,
        'uniqueImages': 0,
        'newAssets': 0,
        'reusedAssets': 0,
        'pageBytesBefore': 0,
        'pageBytesAfter': 0,
    }
    seen = set()
    for page in sorted(pages_dir.rglob('*.md')):
        source = page.read_bytes()
        summary['scannedPages'] += 1
        summary['pageBytesBefore'] += len(source)
        rewritten, assets, count = extract_page(source, page, assets_dir)
        summary['pageBytesAfter'] += len(rewritten)
        if not count:
            continue

        # Check every decoded image in this page before writing anything for it.
        for name, blob in assets.items():
            asset = assets_dir / name
            if asset.exists() and asset.read_bytes() != blob:
                raise ValueError(f'{page}: existing asset has different content: {asset}')
        for name, blob in assets.items():
            if name in seen:
                continue
            asset = assets_dir / name
            exists = asset.exists()
            summary['reusedAssets' if exists else 'newAssets'] += 1
            if not dry_run and not exists:
                assets_dir.mkdir(parents=True, exist_ok=True)
                # Exclusive creation protects existing assets; decoding never re-encodes images.
                with asset.open('xb') as handle:
                    handle.write(blob)
            seen.add(name)
        if not dry_run:
            replace_page(page, rewritten)
        summary['changedPages'] += 1
        summary['imageReferences'] += count

    summary['uniqueImages'] = len(seen)
    summary['savedPageBytes'] = summary['pageBytesBefore'] - summary['pageBytesAfter']
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=LIBRARY_ROOT,
                        help='Resource package directory containing pages/ (default: packages/resources)')
    parser.add_argument('--dry-run', action='store_true', help='Report changes without writing files')
    args = parser.parse_args()
    try:
        summary = extract_library(args.root, dry_run=args.dry_run)
    except (ValueError, OSError) as error:
        parser.exit(1, f'{error}\n')
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if summary['changedPages'] and not args.dry_run:
        print('Refresh catalog revisions and composition mappings with composition-map.py --publish.',
              file=sys.stderr)


if __name__ == '__main__':
    main()
