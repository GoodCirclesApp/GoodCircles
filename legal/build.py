"""Builds the merchant agreement members read and download, from the one text file.

Run after any change to merchant-services-agreement.md, and change VERSION here
and in utils/agreement.ts: the version is what records who agreed to what.
Needs Google Chrome, python 'markdown' and 'fonttools', and the Montserrat font.
"""
import base64, glob, io, pathlib, subprocess, sys, markdown
from fontTools import subset
from fontTools.ttLib import TTFont

VERSION, EFFECTIVE = '2027-01-01', 'January 1, 2027'
root = pathlib.Path(__file__).resolve().parent.parent
out = root / 'public/legal/merchant-services-agreement'
text = (root / 'legal/merchant-services-agreement.md').read_text()

def font(style):
    f = TTFont(glob.glob(f'/usr/share/fonts/**/Montserrat{style}[[]wght].ttf', recursive=True)[0])
    s = subset.Subsetter(subset.Options(layout_features=['kern', 'liga'])); s.populate(text=text + VERSION + EFFECTIVE + 'Good Circles Merchant Services Agreement Version Effective Download PDF · ·©0123456789'); s.subset(f)
    b = io.BytesIO(); f.flavor = 'woff2'; f.save(b); return base64.b64encode(b.getvalue()).decode()

logo = base64.b64encode((root / 'public/logos/logo-gold-lg.png').read_bytes()).decode()
body = markdown.markdown(text, extensions=['tables', 'sane_lists'])
page = f'''<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Good Circles Merchant Services Agreement</title><style>
@font-face {{ font-family: Montserrat; font-weight: 100 900; src: url(data:font/woff2;base64,{font('')}) format('woff2'); }}
@page {{ size: Letter; margin: 19mm 18mm 20mm; @bottom-center {{ content: "Good Circles Merchant Services Agreement, version {VERSION}. Page " counter(page) " of " counter(pages); font: 8pt Montserrat; color: #64748b; }} }}
* {{ box-sizing: border-box; }}
html {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
body {{ font: 400 16px/1.65 Montserrat, sans-serif; color: #1e2330; max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }}
header {{ border-bottom: 3px solid #C2A76F; padding-bottom: 1.4rem; margin-bottom: 1.8rem; }}
header img {{ width: 150px; height: auto; display: block; margin-bottom: 1.2rem; }}
h1 {{ font-size: 1.8rem; line-height: 1.2; font-weight: 800; margin: 0 0 .5rem; color: #000; }}
header p {{ margin: 0; color: #475569; font-size: .95rem; }}
h2 {{ font-size: 1.15rem; font-weight: 800; color: #5b3a93; margin: 2.1rem 0 .6rem; break-after: avoid; }}
p {{ margin: .7rem 0; orphans: 3; widows: 3; }} li {{ margin: .35rem 0; }} ul {{ padding-left: 1.4rem; break-inside: avoid; }}
strong {{ font-weight: 700; }}
table {{ border-collapse: collapse; width: 100%; margin: 1rem 0; break-inside: avoid; font-variant-numeric: tabular-nums; }}
th, td {{ text-align: left; padding: .5rem .6rem; border-bottom: 1px solid #e2e8f0; }} th:last-child, td:last-child {{ text-align: right; white-space: nowrap; }}
.get {{ display: inline-block; margin-top: 1rem; background: #7851A9; color: #fff; font-weight: 700; text-decoration: none; padding: .7rem 1.2rem; border-radius: .75rem; }}
@media print {{ body {{ font-size: 11pt; line-height: 1.5; padding: 0; max-width: none; }} .get {{ display: none; }} h1 {{ font-size: 21pt; }} h2 {{ font-size: 13pt; }} header p {{ font-size: 10.5pt; }} }}
</style></head><body><header><img src="data:image/png;base64,{logo}" alt="Good Circles"><h1>Merchant Services Agreement</h1>
<p>Version {VERSION} · Effective {EFFECTIVE}</p><a class="get" href="/legal/merchant-services-agreement.pdf" download>Download PDF</a></header><main>
{body}
</main></body></html>'''
out.with_suffix('.html').write_text(page)
subprocess.run(['google-chrome', '--headless', '--no-sandbox', '--no-pdf-header-footer', f'--print-to-pdf={out}.pdf', f'file://{out}.html'], check=True, capture_output=True)
print('built', VERSION, out.with_suffix('.pdf').stat().st_size, 'bytes')
