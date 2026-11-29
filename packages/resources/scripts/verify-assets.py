#!/usr/bin/env python3
"""Check the indexed resource pack before publishing a hosted release."""

import argparse
import json
from pathlib import Path
import re
import sys

ASSET = re.compile(r'''\.\./assets/([^\s"'<>);]+)''')
ASSET_NAME = re.compile(r"[a-f0-9]+\.(?:png|jpe?g|gif|webp|svg|woff2)")


def verify_assets(root):
    index = json.loads((root / 'index.json').read_text())
    if index.get('version') != 1:
        raise ValueError('Unsupported resource index')
    required = set()
    missing_pages = []
    for entry in index['entries']:
        page = root / entry['file']
        if not page.is_file():
            missing_pages.append(entry['file'])
            continue
        for name in ASSET.findall(page.read_text()):
            if not ASSET_NAME.fullmatch(name):
                raise ValueError(f'Invalid asset reference in {entry["file"]}: {name}')
            required.add(name)
    missing = sorted(name for name in required
                     if not (root / 'assets' / name).is_file()
                     or (root / 'assets' / name).stat().st_size == 0)
    return required, missing, missing_pages


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    required, missing, pages = verify_assets(args.root)
    print(f'Resource assets: {len(required)} referenced, {len(missing)} missing; {len(pages)} missing pages')
    if missing or pages:
        for name in (pages + ['assets/' + name for name in missing])[:10]:
            print('Missing: ' + name, file=sys.stderr)
        print('Install the matching complete resource pack (including assets/) before packaging the release.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
