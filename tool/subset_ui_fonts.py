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
# Skin-tone sequences and the heart-on-fire ZWJ sequence are GSUB ligatures:
# every component of a ligature must live in the same chunk or the browser
# cannot form the combined glyph.
SKIN_TONES = (0x1F3FB, 0x1F3FC, 0x1F3FD, 0x1F3FE, 0x1F3FF)
SKIN_SEQUENCE_BASES = (0x1F449, 0x1F491, 0x1F64F, 0x270D)
HEART_FIRE = (0x200D, 0x2764, 0x1F525)
EMOJI_CHUNKS = {
    'misc': lambda cp: (cp < 0x1F000 or cp == 0x1F0CF)
    and cp not in (0x200D, 0x270D, 0x2764),
    'flags': lambda cp: 0x1F1E6 <= cp <= 0x1F1FF,
    'skin': lambda cp: cp in SKIN_TONES or cp in SKIN_SEQUENCE_BASES,
    'heart': lambda cp: cp in HEART_FIRE,
    '1f3': lambda cp: 0x1F300 <= cp < 0x1F400 and cp not in SKIN_TONES,
    '1f4': lambda cp: 0x1F400 <= cp < 0x1F600
    and cp not in (0x1F449, 0x1F491, 0x1F525),
    '1f6': lambda cp: 0x1F600 <= cp < 0x1F800 and cp != 0x1F64F,
    '1f8': lambda cp: 0x1F800 <= cp <= 0x1FAFF,
}


def _coverage_glyphs(cov):
    if cov is None:
        return []
    if isinstance(cov, list):
        out = []
        for item in cov:
            out.extend(_coverage_glyphs(item))
        return out
    return list(getattr(cov, 'glyphs', []))


def _subtable_groups(subtable):
    groups = []
    for first, lig_list in getattr(subtable, 'ligatures', {}).items():
        for lig in lig_list:
            groups.append([first] + list(lig.Component))
    for attr in ('Coverage', 'InputCoverage', 'BacktrackCoverage', 'LookAheadCoverage'):
        glyphs = _coverage_glyphs(getattr(subtable, attr, None))
        if glyphs:
            groups.append(glyphs)
    return groups


def emoji_gsub_groups(font):
    """Glyph groups that GSUB combines or contextually matches together."""
    cmap = font.getBestCmap()
    rev = {}
    for cp, glyph in cmap.items():
        rev.setdefault(glyph, []).append(cp)
    groups = []
    if 'GSUB' not in font:
        return groups
    for lookup in font['GSUB'].table.LookupList.Lookup:
        lookup_type = lookup.LookupType
        subtables = list(lookup.SubTable)
        if lookup_type == 7:
            subtables = [st.ExtSubTable for st in subtables]
            lookup_type = subtables[0].LookupType if subtables else 0
        # Types 4 (ligature), 5/6 (contextual/chaining) and 8 (reverse
        # chaining) can combine glyphs; 1/2/3 substitute one glyph at a time.
        if lookup_type not in (4, 5, 6, 8):
            continue
        for subtable in subtables:
            for glyphs in _subtable_groups(subtable):
                cps = set()
                for glyph in glyphs:
                    cps.update(rev.get(glyph, []))
                if cps:
                    groups.append(cps)
    return groups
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
            gsub_groups = emoji_gsub_groups(font)
            # Only code points covered by the React @font-face rules are
            # shipped; the rest fall back to the system emoji font as before.
            covered = [cp for cp in runes
                       if cp == 0x200D or 0x2600 <= cp <= 0x27BF or cp == 0xFE0F
                       or 0x1F000 <= cp <= 0x1FAFF]
            chunk_of = {}
            for name, matches in EMOJI_CHUNKS.items():
                chunk = [cp for cp in covered if matches(cp)]
                if not chunk:
                    continue
                for cp in chunk:
                    if cp in chunk_of:
                        raise ValueError(
                            f'Emoji: U+{cp:04X} assigned to both {chunk_of[cp]} and {name}')
                    chunk_of[cp] = name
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
            missing = set(covered) - set(chunk_of)
            if missing:
                raise ValueError(f'Emoji: unassigned React chunk code points: {sorted(missing)}')
            for group in gsub_groups:
                parts = [cp for cp in group if cp in chunk_of]
                if not parts:
                    continue
                if len(parts) != len(group):
                    raise ValueError(
                        f'Emoji: GSUB group {sorted(hex(cp) for cp in group)} mixes covered and uncovered code points')
                names = {chunk_of[cp] for cp in group}
                if len(names) > 1:
                    raise ValueError(
                        f'Emoji: GSUB group {sorted(hex(cp) for cp in group)} spans chunks {sorted(names)}')
