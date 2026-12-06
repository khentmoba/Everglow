"""Subset Material Icons Round & Outlined WOFF2 fonts to only icons referenced in Everglow.

Scans react/src, functions, and assets/data for all string literals matching
Material Icons ligatures (including `_outlined`-suffixed names stripped at
runtime by Icon.tsx) and emits compact WOFF2 fonts into react/src/assets/fonts/.
"""
from pathlib import Path
import re
from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
NODE_ICONFONT = ROOT / 'react/node_modules/material-icons/iconfont'
OUT_DIR = ROOT / 'react/src/assets/fonts'
SCAN_DIRS = [ROOT / 'react/src', ROOT / 'functions', ROOT / 'assets/data']
SCAN_EXTS = {'.ts', '.tsx', '.js', '.json', '.css'}
LITERAL_RE = re.compile(r"['\"]([a-z0-9_]{2,48})['\"]")


def extract_ligatures(font: TTFont) -> dict[str, str]:
    cmap = font.getBestCmap()
    rev_cmap = {gname: chr(cp) for cp, gname in cmap.items() if 32 <= cp < 127}
    ligs: dict[str, str] = {}
    for lookup in font['GSUB'].table.LookupList.Lookup:
        for st in lookup.SubTable:
            if not hasattr(st, 'ligatures'):
                continue
            for first_glyph, lig_list in st.ligatures.items():
                first_ch = rev_cmap.get(first_glyph)
                if not first_ch:
                    continue
                for lig in lig_list:
                    chars = [first_ch]
                    ok = True
                    for comp in lig.Component:
                        ch = rev_cmap.get(comp)
                        if not ch:
                            ok = False
                            break
                        chars.append(ch)
                    if ok:
                        ligs[''.join(chars)] = lig.LigGlyph
    return ligs


def collect_used_names(valid_ligs: set[str]) -> set[str]:
    used: set[str] = set()
    for base in SCAN_DIRS:
        if not base.exists():
            continue
        for path in base.rglob('*'):
            if not path.is_file() or path.suffix not in SCAN_EXTS:
                continue
            text = path.read_text(encoding='utf-8', errors='ignore')
            for m in LITERAL_RE.finditer(text):
                word = m.group(1)
                if word in valid_ligs:
                    used.add(word)
                if word.endswith('_outlined'):
                    stripped = word[:-len('_outlined')]
                    if stripped in valid_ligs:
                        used.add(stripped)
    return used


def subset_variant(variant: str) -> None:
    src = NODE_ICONFONT / f'material-icons-{variant}.woff2'
    if not src.exists():
        raise FileNotFoundError(f'Missing source font: {src}')
    font = TTFont(src, recalcTimestamp=False)
    ligs = extract_ligatures(font)
    used_names = collect_used_names(set(ligs.keys()))

    cmap = font.getBestCmap()
    rev_cmap = {gname: chr(cp) for cp, gname in cmap.items() if 32 <= cp < 127}
    keep_glyphs = {'.notdef'}
    for cp in range(32, 127):
        if cp in cmap:
            keep_glyphs.add(cmap[cp])
    for name in used_names:
        keep_glyphs.add(ligs[name])

    for lookup in font['GSUB'].table.LookupList.Lookup:
        for st in lookup.SubTable:
            if not hasattr(st, 'ligatures'):
                continue
            new_ligs = {}
            for fg, llist in st.ligatures.items():
                fch = rev_cmap.get(fg)
                if not fch:
                    continue
                kept = [
                    lig
                    for lig in llist
                    if (fch + ''.join(rev_cmap.get(c, '') for c in lig.Component)) in used_names
                ]
                if kept:
                    new_ligs[fg] = kept
            st.ligatures = new_ligs

    opts = subset.Options()
    opts.layout_features = ['*']
    opts.desubroutinize = False
    opts.retain_gids = False
    opts.flavor = 'woff2'
    sub = subset.Subsetter(options=opts)
    sub.populate(glyphs=keep_glyphs)
    sub.subset(font)

    out = OUT_DIR / f'material-icons-{variant}.woff2'
    font.save(out)
    orig_kb = src.stat().st_size / 1024
    new_kb = out.stat().st_size / 1024
    print(f'{variant}: {len(used_names)} icons | {orig_kb:.1f} KB -> {new_kb:.1f} KB ({orig_kb / new_kb:.1f}x smaller)')


if __name__ == '__main__':
    for v in ('round', 'outlined'):
        subset_variant(v)
