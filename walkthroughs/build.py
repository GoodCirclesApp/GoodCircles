#!/usr/bin/env python3
"""
Build a self-contained guide from markdown.

Every screenshot is embedded as a data URI rather than referenced, so the
resulting HTML is ONE file. A reader who is emailed the guide, or who saves it,
still sees the pictures -- a guide whose images live in a sibling folder breaks
the moment it is sent to anybody.

Produces .html, and a .pdf from it via headless Chrome.
"""
import base64, mimetypes, re, subprocess, sys
from pathlib import Path

import markdown

HERE = Path(__file__).parent

CSS = """
@page { size: Letter; margin: 18mm 16mm; }
* { box-sizing: border-box; }
body {
  font-family: "Segoe UI", Helvetica, Arial, sans-serif;
  font-size: 11.5pt; line-height: 1.62; color: #1e2330;
  max-width: 50rem; margin: 0 auto; padding: 2rem 1.5rem 4rem;
  -webkit-font-smoothing: antialiased;
}
h1 {
  font-size: 2rem; line-height: 1.2; letter-spacing: -0.02em;
  color: #0f1320; margin: 0 0 0.3rem; font-weight: 800;
}
h1 + p em, h1 + p { color: #6b7280; font-size: 0.92rem; }
h2 {
  font-size: 1.32rem; margin: 2.6rem 0 0.9rem; padding-bottom: 0.45rem;
  border-bottom: 2px solid #e8e5f0; color: #4c2f7a; font-weight: 800;
  letter-spacing: -0.01em; page-break-after: avoid;
}
h3 {
  font-size: 1.06rem; margin: 1.9rem 0 0.7rem; color: #1e2330;
  font-weight: 800; page-break-after: avoid;
}
/* A heading, the sentence under it and the screenshot it refers to are one
   thought; splitting them across a page break is what makes a printed guide
   hard to follow. */
h2 + p, h3 + p, h4 + p { page-break-after: avoid; }
h4 { font-size: 0.98rem; margin: 1.5rem 0 0.5rem; color: #4c2f7a; page-break-after: avoid; }
p { margin: 0.75rem 0; }
strong { color: #0f1320; font-weight: 700; }
a { color: #5b3a93; }
hr { border: 0; border-top: 1px solid #e5e7eb; margin: 2.4rem 0; }

/* Screenshots. Bordered so they read as pictures of a screen rather than as
   part of the page, and kept whole across a page break in print. */
/* Sized to about three-quarters width. The screenshots are high resolution and
   mostly whitespace, so full width made each one tall enough to be pushed to a
   page of its own -- which left half-empty pages between every step and turned
   a short guide into twelve pages. */
img {
  display: block; width: 76%; height: auto; margin: 1.1rem auto 0.5rem;
  border: 1px solid #dcdae4; border-radius: 10px;
  box-shadow: 0 1px 3px rgba(16,20,40,0.07);
  page-break-inside: avoid; break-inside: avoid;
}

/* The callouts carry the warnings a reader most needs to not miss. */
blockquote {
  margin: 1.2rem 0; padding: 0.9rem 1.1rem;
  background: #f7f5fb; border-left: 4px solid #7851A9;
  border-radius: 0 8px 8px 0; page-break-inside: avoid;
}
blockquote p { margin: 0.4rem 0; }
blockquote p:first-child { margin-top: 0; }
blockquote p:last-child { margin-bottom: 0; }

table {
  width: 100%; border-collapse: collapse; margin: 1.1rem 0;
  font-size: 0.93rem; page-break-inside: avoid;
}
th {
  text-align: left; background: #f4f2f8; color: #3b2a5c;
  font-weight: 800; font-size: 0.78rem; letter-spacing: 0.04em;
  text-transform: uppercase; padding: 0.6rem 0.75rem;
  border-bottom: 2px solid #ddd8e8;
}
td { padding: 0.6rem 0.75rem; border-bottom: 1px solid #ececf2; vertical-align: top; }
tr:last-child td { border-bottom: none; }

ul, ol { margin: 0.75rem 0; padding-left: 1.4rem; }
li { margin: 0.35rem 0; }
code {
  background: #f2f1f6; padding: 0.1rem 0.35rem; border-radius: 4px;
  font-family: "SF Mono", Consolas, monospace; font-size: 0.88em; color: #4c2f7a;
}
.footer {
  margin-top: 3.5rem; padding-top: 1.1rem; border-top: 1px solid #e5e7eb;
  font-size: 0.82rem; color: #8b91a1;
}
"""


def inline_images(html: str, base: Path) -> tuple[str, int]:
    """Swap every local <img src> for a data URI. Returns the html and a count."""
    count = 0

    def repl(m):
        nonlocal count
        src = m.group(1)
        if src.startswith(("data:", "http://", "https://")):
            return m.group(0)
        path = (base / src).resolve()
        if not path.is_file():
            raise FileNotFoundError(
                f"{path} is referenced by the guide but does not exist. "
                "A guide that ships with a broken image is worse than one with none."
            )
        mime = mimetypes.guess_type(str(path))[0] or "image/jpeg"
        data = base64.b64encode(path.read_bytes()).decode("ascii")
        count += 1
        return f'src="data:{mime};base64,{data}"'

    return re.sub(r'src="([^"]+)"', repl, html), count


def build(md_path: Path) -> None:
    md_path = md_path.resolve()
    text = md_path.read_text(encoding="utf-8")
    title = next((l.lstrip("# ").strip() for l in text.splitlines() if l.startswith("# ")), md_path.stem)

    body = markdown.markdown(text, extensions=["tables", "fenced_code", "attr_list", "sane_lists"])
    body, n = inline_images(body, md_path.parent)

    html = f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title><style>{CSS}</style></head>
<body>
{body}
<p class="footer">Good Circles L3C &middot; goodcircles.org &middot; hello@goodcircles.org</p>
</body></html>"""

    out_html = md_path.with_suffix(".html")
    out_html.write_text(html, encoding="utf-8")

    out_pdf = md_path.with_suffix(".pdf")
    subprocess.run(
        ["google-chrome", "--headless", "--disable-gpu", "--no-sandbox",
         "--no-pdf-header-footer", f"--print-to-pdf={out_pdf}", out_html.as_uri()],
        check=True, capture_output=True, timeout=180,
    )

    print(f"  {md_path.name:<26} {n} images inlined  ->  "
          f"{out_html.name} ({out_html.stat().st_size/1024:.0f} KB), "
          f"{out_pdf.name} ({out_pdf.stat().st_size/1024:.0f} KB)")


if __name__ == "__main__":
    targets = [Path(a) for a in sys.argv[1:]] or sorted(HERE.glob("*-guide.md"))
    for t in targets:
        build(t)
