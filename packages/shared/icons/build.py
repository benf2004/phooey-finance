"""Rebuild the bundled, monochrome Fluent UI font (MIT, see LICENSE.txt).

Run with fonttools==4.69.1 and the icons.json from @iconify-json/fluent@1.2.63:
    python3 packages/shared/icons/build.py /path/to/icons.json

names.json follows the 20-filled picker in letehaha/moneymatter at 29d6b617
(packages/frontend/src/data/fluent-filled-icons.json). Stored IDs use the full
Fluent name, never a glyph index. Regenerate the font when changing that list.
"""
import json
import sys
from pathlib import Path
from xml.etree import ElementTree

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.svgLib.path import parse_path

here = Path(__file__).parent
names = json.loads((here / "names.json").read_text())
icons = json.loads(Path(sys.argv[1]).read_text())["icons"]
assert len(set(names)) == len(names) <= 0x1900
font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder([".notdef", *names])
font.setupCharacterMap({0xE000 + i: name for i, name in enumerate(names)})
glyphs = {".notdef": TTGlyphPen(None).glyph()}
metrics = {".notdef": (1000, 0)}
for name in names:
    icon = icons[name + "-20-filled"]
    pen = TTGlyphPen(None)
    svg = TransformPen(Cu2QuPen(pen, 0.5), (50, 0, 0, -50, 0, 850))
    for path in ElementTree.fromstring(icon["body"]).iter("path"):
        parse_path(path.attrib["d"], svg)
    glyph = pen.glyph()
    assert glyph.numberOfContours > 0, name
    glyphs[name] = glyph
    metrics[name] = (1000, min(x for x, y in glyph.coordinates))
font.setupGlyf(glyphs)
font.setupHorizontalMetrics(metrics)
font.setupHorizontalHeader(ascent=850, descent=-150)
font.setupNameTable({
    "familyName": "Phooey Fluent",
    "styleName": "Regular",
    "fullName": "Phooey Fluent Regular",
    "psName": "PhooeyFluent-Regular",
    "copyright": "Copyright (c) 2020 Microsoft Corporation",
    "licenseDescription": (here / "LICENSE.txt").read_text(),
})
font.setupOS2(sTypoAscender=850, sTypoDescender=-150, usWinAscent=850, usWinDescent=150)
font.setupPost(keepGlyphNames=False)
font.font["head"].created = font.font["head"].modified = 3800000000
font.font.recalcTimestamp = False
font.save(here / "PhooeyFluent.ttf")
