#!/usr/bin/env python3
"""
TIKBOZ brand builder (vector sources).

Generates every master SVG of the TIKBOZ identity into ``brand/`` (repo root).
Text is converted to outlines with fontTools from Poppins (OFL licence), so the SVGs
do not depend on any installed font.  Run ``node tools/brand/render_assets.js`` afterwards to
rasterise them into the Flutter / Android / web / site asset folders.

    python3 tools/brand/build_brand.py [output_dir]

Identity
--------
* Mark   : a bold "Z" whose top-right corner is a rising "boost" arrowhead (original artwork).
* Colours: night #0B0D17, magenta #FF2D6F -> violet #7C4DFF -> cyan #19D3FF.
* Owner  : WHSTO ("by WHSTO" endorsement line).
"""
import os
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, 'brand')
os.makedirs(OUT, exist_ok=True)

FONT_BOLD = '/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf'
FONT_MED = '/usr/share/fonts/truetype/google-fonts/Poppins-Medium.ttf'

NIGHT = '#0B0D17'
NIGHT_2 = '#171B3A'
MAGENTA = '#FF2D6F'
VIOLET = '#7C4DFF'
CYAN = '#19D3FF'
MUTED = '#9AA3C7'

# --------------------------------------------------------------------------- mark geometry
# 128 x 128 design box. Outline (clockwise): top bar + arrowhead, diagonal shaft, bottom bar.
MARK_PTS = [
    (12, 32), (96, 32), (76, 12), (116, 12), (116, 52), (90, 52),
    (38, 92), (106, 92), (106, 112), (12, 112), (12, 92), (64, 52), (12, 52),
]
MARK_D = 'M' + ' L'.join(f'{x} {y}' for x, y in MARK_PTS) + ' Z'
MARK_BBOX = (12, 12, 116, 112)  # x0, y0, x1, y1


def grad(gid, x1=12, y1=112, x2=116, y2=12, units='userSpaceOnUse'):
    return (f'<linearGradient id="{gid}" gradientUnits="{units}" x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}">'
            f'<stop offset="0" stop-color="{MAGENTA}"/><stop offset=".52" stop-color="{VIOLET}"/>'
            f'<stop offset="1" stop-color="{CYAN}"/></linearGradient>')


def mark_group(fill='url(#gz)', round_px=3.0):
    """The Z arrow. A thin stroke in the same paint rounds the convex corners."""
    return (f'<path d="{MARK_D}" fill="{fill}" stroke="{fill}" stroke-width="{round_px}" '
            f'stroke-linejoin="round"/>')


# --------------------------------------------------------------------------- text -> outlines
_fonts = {}


def _font(path):
    if path not in _fonts:
        f = TTFont(path)
        _fonts[path] = (f, f.getGlyphSet(), f.getBestCmap(), f['head'].unitsPerEm, f['OS/2'].sCapHeight)
    return _fonts[path]


def text_outline(path, text, size, tracking=0.0):
    """Return (svg path data, width, cap_height) for ``text`` set at ``size`` px, baseline at y=0."""
    f, gs, cmap, upm, cap = _font(path)
    scale = size / upm
    x = 0.0
    parts = []
    spans = []
    for ch in text:
        g = gs[cmap[ord(ch)]]
        pen = SVGPathPen(gs, ntos=lambda v: ('%.2f' % v).rstrip('0').rstrip('.'))
        g.draw(TransformPen(pen, (scale, 0, 0, -scale, x, 0)))
        cmds = pen.getCommands()
        parts.append(cmds)
        spans.append((x, x + g.width * scale, cmds))
        x += g.width * scale + tracking
    return parts, spans, x - tracking, cap * scale


def svg_doc(w, h, body, defs='', view=None):
    vb = view or f'0 0 {w} {h}'
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="{vb}">'
            f'<defs>{defs}</defs>{body}</svg>\n')


def write(name, content):
    with open(os.path.join(OUT, name), 'w', encoding='utf-8') as fh:
        fh.write(content)


# --------------------------------------------------------------------------- 1. bare marks
write('tikboz-mark.svg', svg_doc(128, 128, mark_group(), grad('gz')))
write('tikboz-mark-white.svg', svg_doc(128, 128, mark_group('#FFFFFF')))
write('tikboz-mark-dark.svg', svg_doc(128, 128, mark_group(NIGHT)))

# --------------------------------------------------------------------------- 2. app icon tiles
def tile_defs(prefix='t'):
    return (grad('gz') +
            f'<linearGradient id="{prefix}bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{NIGHT_2}"/>'
            f'<stop offset="1" stop-color="{NIGHT}"/></linearGradient>'
            f'<radialGradient id="{prefix}m" cx=".08" cy=".98" r=".75"><stop offset="0" stop-color="{MAGENTA}" stop-opacity=".42"/>'
            f'<stop offset="1" stop-color="{MAGENTA}" stop-opacity="0"/></radialGradient>'
            f'<radialGradient id="{prefix}c" cx=".96" cy=".02" r=".7"><stop offset="0" stop-color="{CYAN}" stop-opacity=".36"/>'
            f'<stop offset="1" stop-color="{CYAN}" stop-opacity="0"/></radialGradient>'
            f'<filter id="{prefix}glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.2"/></filter>'
            f'<linearGradient id="{prefix}hi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/>'
            f'<stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient>')


def icon_svg(size=1024, rounded=True, mark_scale=0.60, shift=(0, 0)):
    """Full app icon. ``rounded`` -> transparent corners (22.4% radius); otherwise full-bleed square."""
    s = size
    rx = round(s * 0.224) if rounded else 0
    k = s * mark_scale / (MARK_BBOX[2] - MARK_BBOX[0])  # px per design unit
    cx = s / 2 + shift[0]
    cy = s / 2 + shift[1]
    tx = cx - k * (MARK_BBOX[0] + MARK_BBOX[2]) / 2
    ty = cy - k * (MARK_BBOX[1] + MARK_BBOX[3]) / 2
    body = (f'<rect width="{s}" height="{s}" rx="{rx}" fill="url(#tbg)"/>'
            f'<rect width="{s}" height="{s}" rx="{rx}" fill="url(#tm)"/>'
            f'<rect width="{s}" height="{s}" rx="{rx}" fill="url(#tc)"/>'
            f'<g transform="translate({tx:.2f} {ty:.2f}) scale({k:.4f})">'
            f'<g filter="url(#tglow)" opacity=".75">{mark_group(round_px=4)}</g>'
            f'{mark_group()}'
            f'<path d="{MARK_D}" fill="url(#thi)"/>'
            f'</g>')
    if rounded:
        body += (f'<rect x="1.5" y="1.5" width="{s - 3}" height="{s - 3}" rx="{rx - 1.5}" fill="none" '
                 f'stroke="#fff" stroke-opacity=".10" stroke-width="3"/>')
    return svg_doc(s, s, body, tile_defs())


write('tikboz-icon.svg', icon_svg(1024, rounded=True))
write('tikboz-icon-square.svg', icon_svg(1024, rounded=False))


def adaptive_foreground(size=1024):
    """Android adaptive-icon foreground: transparent, mark inside the 66dp safe zone of a 108dp canvas."""
    k = size * 0.40 / (MARK_BBOX[2] - MARK_BBOX[0])
    tx = size / 2 - k * (MARK_BBOX[0] + MARK_BBOX[2]) / 2
    ty = size / 2 - k * (MARK_BBOX[1] + MARK_BBOX[3]) / 2
    body = (f'<g transform="translate({tx:.2f} {ty:.2f}) scale({k:.4f})">'
            f'<g filter="url(#tglow)" opacity=".6">{mark_group(round_px=4)}</g>{mark_group()}</g>')
    return svg_doc(size, size, body, grad('gz') + '<filter id="tglow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3"/></filter>')


def adaptive_monochrome(size=1024):
    k = size * 0.40 / (MARK_BBOX[2] - MARK_BBOX[0])
    tx = size / 2 - k * (MARK_BBOX[0] + MARK_BBOX[2]) / 2
    ty = size / 2 - k * (MARK_BBOX[1] + MARK_BBOX[3]) / 2
    return svg_doc(size, size, f'<g transform="translate({tx:.2f} {ty:.2f}) scale({k:.4f})">{mark_group("#000000")}</g>')


def adaptive_background(size=1024):
    body = (f'<rect width="{size}" height="{size}" fill="url(#tbg)"/>'
            f'<rect width="{size}" height="{size}" fill="url(#tm)"/>'
            f'<rect width="{size}" height="{size}" fill="url(#tc)"/>')
    return svg_doc(size, size, body, tile_defs())


write('tikboz-adaptive-foreground.svg', adaptive_foreground())
write('tikboz-adaptive-monochrome.svg', adaptive_monochrome())
write('tikboz-adaptive-background.svg', adaptive_background())


# maskable web icon (content inside the inner 80% safe circle) and a glow-free favicon
write('tikboz-icon-maskable.svg', icon_svg(1024, rounded=False, mark_scale=0.46))


def favicon_svg():
    k = 128 * 0.66 / (MARK_BBOX[2] - MARK_BBOX[0])
    tx = 64 - k * (MARK_BBOX[0] + MARK_BBOX[2]) / 2
    ty = 64 - k * (MARK_BBOX[1] + MARK_BBOX[3]) / 2
    body = (f'<rect width="128" height="128" rx="28" fill="{NIGHT}"/>'
            f'<g transform="translate({tx:.2f} {ty:.2f}) scale({k:.4f})">{mark_group()}</g>')
    return svg_doc(128, 128, body, grad('gz'))


write('tikboz-favicon.svg', favicon_svg())

# --------------------------------------------------------------------------- 3. wordmark / lockups
def wordmark(size, fill_main, gradient_z=True, tracking_ratio=0.045, x0=0.0, baseline=0.0):
    """'TIKBOZ' outlines; the Z carries the brand gradient. Returns (svg, width, cap_height)."""
    parts, spans, width, cap = text_outline(FONT_BOLD, 'TIKBOZ', size, tracking=size * tracking_ratio)
    out = []
    for i, (xa, xb, cmds) in enumerate(spans):
        is_z = i == len(spans) - 1
        if is_z and gradient_z:
            fill = 'url(#gw)'
        else:
            fill = fill_main
        out.append(f'<path d="{cmds}" fill="{fill}" transform="translate({x0:.2f} {baseline:.2f})"/>')
    return ''.join(out), width, cap, spans


def by_whsto(size, fill, x0=0.0, baseline=0.0, tracking_ratio=0.34):
    parts, spans, width, cap = text_outline(FONT_MED, 'BY WHSTO', size, tracking=size * tracking_ratio)
    d = ' '.join(parts)
    return f'<path d="{d}" fill="{fill}" transform="translate({x0:.2f} {baseline:.2f})"/>', width


def lockup_horizontal(text_fill, sub_fill, bg=None):
    mark_h = 104
    size = 78  # font size -> cap ~ 55
    wm, wm_w, cap, spans = wordmark(size, text_fill, x0=0, baseline=0)
    sub, sub_w = by_whsto(17, sub_fill)
    gap = 26
    pad = 14
    mark_k = 1.0
    total_w = pad + mark_h + gap + wm_w + pad
    h = 128 + 2 * 0
    # vertical layout: wordmark cap-top .. baseline, then sub line
    wm_baseline = 64 + cap / 2 - 6
    sub_baseline = wm_baseline + 30
    bgrect = f'<rect width="{total_w:.0f}" height="{h}" fill="{bg}"/>' if bg else ''
    body = (bgrect +
            f'<g transform="translate({pad - 12} 0)">{mark_group()}</g>'
            f'<g transform="translate({pad + mark_h + gap} {wm_baseline:.2f})">{wm}</g>'
            f'<g transform="translate({pad + mark_h + gap + 3} {sub_baseline:.2f})">{sub}</g>')
    defs = grad('gz') + f'<linearGradient id="gw" gradientUnits="objectBoundingBox" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="{MAGENTA}"/><stop offset=".52" stop-color="{VIOLET}"/><stop offset="1" stop-color="{CYAN}"/></linearGradient>'
    return svg_doc(round(total_w), h, body, defs), total_w, h


svg, w, h = lockup_horizontal('#FFFFFF', MUTED)
write('tikboz-logo-horizontal.svg', svg)
svg, w, h = lockup_horizontal(NIGHT, '#5B6388')
write('tikboz-logo-horizontal-dark.svg', svg)
svg, w, h = lockup_horizontal('#FFFFFF', MUTED, bg=NIGHT)
write('tikboz-logo-horizontal-on-night.svg', svg)


def lockup_stacked(text_fill, sub_fill, bg=None, width=640, height=640):
    """Mark centred above the wordmark and the endorsement line."""
    size = 118
    wm, wm_w, cap, spans = wordmark(size, text_fill)
    sub, sub_w = by_whsto(24, sub_fill)
    mk = 1.9
    mark_w = (MARK_BBOX[2] - MARK_BBOX[0]) * mk
    mark_hh = (MARK_BBOX[3] - MARK_BBOX[1]) * mk
    block_h = mark_hh + 56 + cap + 44 + 24
    top = (height - block_h) / 2
    mx = (width - mark_w) / 2 - MARK_BBOX[0] * mk
    my = top - MARK_BBOX[1] * mk
    wm_base = top + mark_hh + 56 + cap
    sub_base = wm_base + 56
    bgrect = f'<rect width="{width}" height="{height}" fill="{bg}"/>' if bg else ''
    body = (bgrect +
            f'<g transform="translate({mx:.2f} {my:.2f}) scale({mk})">{mark_group()}</g>'
            f'<g transform="translate({(width - wm_w) / 2:.2f} {wm_base:.2f})">{wm}</g>'
            f'<g transform="translate({(width - sub_w) / 2:.2f} {sub_base:.2f})">{sub}</g>')
    defs = grad('gz') + f'<linearGradient id="gw" gradientUnits="objectBoundingBox" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="{MAGENTA}"/><stop offset=".52" stop-color="{VIOLET}"/><stop offset="1" stop-color="{CYAN}"/></linearGradient>'
    return svg_doc(width, height, body, defs)


write('tikboz-logo-stacked.svg', lockup_stacked('#FFFFFF', MUTED))
write('tikboz-logo-stacked-on-night.svg', lockup_stacked('#FFFFFF', MUTED, bg=NIGHT))

# --------------------------------------------------------------------------- 4. backgrounds (no baked UI text)
def backdrop(w, h, with_logo=True, logo_y=0.34, logo_scale=0.50):
    """Portrait/landscape brand background: night gradient, magenta & cyan glows, soft orbit rings."""
    defs = (grad('gz') +
            f'<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0E1230"/><stop offset=".55" stop-color="{NIGHT}"/><stop offset="1" stop-color="#070812"/></linearGradient>'
            f'<radialGradient id="gm" cx=".05" cy=".95" r=".85"><stop offset="0" stop-color="{MAGENTA}" stop-opacity=".40"/><stop offset="1" stop-color="{MAGENTA}" stop-opacity="0"/></radialGradient>'
            f'<radialGradient id="gc" cx=".95" cy=".05" r=".8"><stop offset="0" stop-color="{CYAN}" stop-opacity=".34"/><stop offset="1" stop-color="{CYAN}" stop-opacity="0"/></radialGradient>'
            f'<radialGradient id="gv" cx=".5" cy="{logo_y}" r=".5"><stop offset="0" stop-color="{VIOLET}" stop-opacity=".38"/><stop offset="1" stop-color="{VIOLET}" stop-opacity="0"/></radialGradient>'
            '<filter id="blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="14"/></filter>')
    body = (f'<rect width="{w}" height="{h}" fill="url(#bg)"/>'
            f'<rect width="{w}" height="{h}" fill="url(#gm)"/>'
            f'<rect width="{w}" height="{h}" fill="url(#gc)"/>'
            f'<rect width="{w}" height="{h}" fill="url(#gv)"/>')
    cx, cy = w / 2, h * logo_y
    base = min(w, h)
    for i, (r, op) in enumerate([(0.30, .10), (0.42, .07), (0.56, .045)]):
        body += f'<circle cx="{cx}" cy="{cy}" r="{base * r:.1f}" fill="none" stroke="url(#gz)" stroke-opacity="{op}" stroke-width="2" transform="rotate(0)"/>'
    if with_logo:
        k = base * logo_scale / (MARK_BBOX[2] - MARK_BBOX[0])
        tx = cx - k * (MARK_BBOX[0] + MARK_BBOX[2]) / 2
        ty = cy - k * (MARK_BBOX[1] + MARK_BBOX[3]) / 2
        # user-space gradient must follow the mark transform: it already lives in mark space
        body += (f'<g transform="translate({tx:.1f} {ty:.1f}) scale({k:.3f})">'
                 f'<g filter="url(#blur)" opacity=".8">{mark_group(round_px=5)}</g>{mark_group()}</g>')
        size = base * 0.115
        wm, wm_w, cap, _ = wordmark(size, '#FFFFFF')
        sub, sub_w = by_whsto(size * 0.2, MUTED)
        wm_base = cy + (MARK_BBOX[3] - MARK_BBOX[1]) * k / 2 + base * 0.10 + cap
        body += (f'<g transform="translate({(w - wm_w) / 2:.1f} {wm_base:.1f})">{wm}</g>'
                 f'<g transform="translate({(w - sub_w) / 2:.1f} {wm_base + size * 0.62:.1f})">{sub}</g>')
        defs += f'<linearGradient id="gw" gradientUnits="objectBoundingBox" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="{MAGENTA}"/><stop offset=".52" stop-color="{VIOLET}"/><stop offset="1" stop-color="{CYAN}"/></linearGradient>'
    return svg_doc(w, h, body, defs)


write('tikboz-welcome.svg', backdrop(1080, 1920))
write('tikboz-og.svg', backdrop(1200, 630, logo_y=0.40, logo_scale=0.36))

# --------------------------------------------------------------------------- 5. Android notification glyph (24 dp vector)
pad = 2.0
span = 24 - 2 * pad
sx = span / (MARK_BBOX[2] - MARK_BBOX[0])
sy = span / (MARK_BBOX[3] - MARK_BBOX[1])
s = min(sx, sy)
ox = (24 - (MARK_BBOX[2] - MARK_BBOX[0]) * s) / 2 - MARK_BBOX[0] * s
oy = (24 - (MARK_BBOX[3] - MARK_BBOX[1]) * s) / 2 - MARK_BBOX[1] * s
pts = [(x * s + ox, y * s + oy) for x, y in MARK_PTS]
path = 'M' + ' L'.join(f'{x:.2f},{y:.2f}' for x, y in pts) + ' Z'
write('ic_stat_notify.xml',
      '<?xml version="1.0" encoding="utf-8"?>\n'
      '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
      '    android:width="24dp"\n    android:height="24dp"\n    android:viewportWidth="24"\n    android:viewportHeight="24">\n'
      f'    <path\n        android:fillColor="#FFFFFFFF"\n        android:pathData="{path}" />\n</vector>\n')

print('brand SVGs written to', OUT)
for n in sorted(os.listdir(OUT)):
    print(' ', n)
