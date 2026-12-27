"""Rebuild the two small UI fallback fonts (development-only fontTools)."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlretrieve

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
REACT_FONTS = ROOT / 'react/src/assets/fonts'
# The React app loads emoji by unicode-range chunk so a page only downloads
# the glyphs it renders. Keep these ranges in sync with react/src/styles.css.
EMOJI_CHUNKS = {
    'misc': lambda cp: cp < 0x1F000 or cp == 0x1F0CF,
    'flags': lambda cp: 0x1F1E6 <= cp <= 0x1F1FF,
    '1f3': lambda cp: 0x1F300 <= cp < 0x1F400,
    '1f4': lambda cp: 0x1F400 <= cp < 0x1F600,
    '1f6': lambda cp: 0x1F600 <= cp < 0x1F800,
    '1f8': lambda cp: 0x1F800 <= cp <= 0x1FAFF,
}
SOURCES = [
    (
        'Emoji',
        'https://raw.githubusercontent.com/googlefonts/noto-emoji/'
        'f3ae03f5e9b3b8516fa151f7168159ca1a3e7515/fonts/Noto-COLRv1.ttf',
        '0ae57fe58645638523ba35f388d93739d292539a9acb84df5700c81b1e1a28d2',
    ),
    (
        'Symbols',
        'https://fonts.gstatic.com/s/notosanssymbols2/v24/'
        'I_uyMoGduATTei9eI8daxVHDyfisHr71-vrgfE71.woff2',
        'c90fbe98152bbb119a7e521a048c6aa6fc367879d6e3dae6db5a17582de25ead',
    ),
]

with TemporaryDirectory() as temp:
    for kind, url, expected_hash in SOURCES:
        source = Path(temp) / kind
        urlretrieve(url, source)
        if sha256(source.read_bytes()).hexdigest() != expected_hash:
            raise ValueError(f'{kind}: upstream bytes changed; review before updating')
        font = TTFont(source, recalcTimestamp=False)
        codepoints = (ROOT / f'docs/fonts/{kind.lower()}-codepoints.txt').read_text()
        runes = [int(value.strip().removeprefix('U+'), 16)
                 for value in codepoints.strip().split(',')]
        if not set(runes) <= set(font.getBestCmap()):
            raise ValueError(f'{kind}: source does not cover every requested code point')
        options = subset.Options()
        options.name_IDs = ['*']
        options.name_legacy = True
        options.name_languages = ['*']
        subsetter = subset.Subsetter(options=options)
        subsetter.populate(unicodes=runes)
        subsetter.subset(font)
        font.flavor = None  # Export TTF, including from the WOFF2 source.
        for record in font['name'].names:
            if record.nameID in (1, 4, 6, 16):
                family = f'Everglow{kind}' if record.nameID == 6 else f'Everglow {kind}'
                record.string = family.encode(record.getEncoding())
        output = ROOT / f'assets/google_fonts/Everglow{kind}.ttf'
        font.save(output)
        print(f'{kind}: {len(runes)} code points, {output.stat().st_size} bytes')
        if kind == 'Emoji':
            # Only code points covered by the React @font-face rules are
            # shipped; the rest fall back to the system emoji font as before.
            covered = [cp for cp in runes
                       if cp == 0x200D or 0x2600 <= cp <= 0x27BF or cp == 0xFE0F
                       or 0x1F000 <= cp <= 0x1FAFF]
            assigned = set()
            for name, matches in EMOJI_CHUNKS.items():
                chunk = [cp for cp in covered if matches(cp)]
                if not chunk:
                    continue
                assigned.update(chunk)
                chunk_font = TTFont(output, recalcTimestamp=False)
                chunk_subsetter = subset.Subsetter(options=options)
                chunk_subsetter.populate(unicodes=chunk)
                chunk_subsetter.subset(chunk_font)
                for record in chunk_font['name'].names:
                    if record.nameID in (1, 4, 6, 16):
                        family = 'EverglowEmoji' if record.nameID == 6 else 'Everglow Emoji'
                        record.string = family.encode(record.getEncoding())
                chunk_font.flavor = 'woff2'
                chunk_output = REACT_FONTS / f'EverglowEmoji-{name}.woff2'
                chunk_font.save(chunk_output)
                print(f'  react {name}: {len(chunk)} code points, {chunk_output.stat().st_size} bytes')
            missing = set(covered) - assigned
            if missing:
                raise ValueError(f'Emoji: unassigned React chunk code points: {sorted(missing)}')
