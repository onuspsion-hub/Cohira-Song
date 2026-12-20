"""
html_sanitize.py — safe HTML rendering for AIMail.

Email HTML is untrusted input. Before the UI renders a message body we strip
scripts, event handlers, forms, and other active content, and we neutralize
remote resources (images, stylesheets) so opening a message cannot phone home
to a tracking pixel.

Uses ``bleach`` when available; otherwise falls back to a conservative
regex-based scrubber so the tool still runs (with a warning).
"""

from __future__ import annotations

import logging
import re
from typing import Optional

logger = logging.getLogger("aimail.sanitize")

try:
    import bleach  # type: ignore
    from bleach.css_sanitizer import CSSSanitizer  # type: ignore

    _HAVE_BLEACH = True
except Exception:  # pragma: no cover - import guard
    bleach = None  # type: ignore
    CSSSanitizer = None  # type: ignore
    _HAVE_BLEACH = False


# Tags and attributes we allow through. Deliberately conservative: no <script>,
# <iframe>, <form>, <object>, <embed>, <link>, <meta>, or <style>.
ALLOWED_TAGS = [
    "a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "col",
    "colgroup", "dd", "div", "dl", "dt", "em", "h1", "h2", "h3", "h4", "h5",
    "h6", "hr", "i", "img", "li", "ol", "p", "pre", "q", "s", "small", "span",
    "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead",
    "tr", "u", "ul",
]

ALLOWED_ATTRIBUTES = {
    "*": ["class", "title", "dir", "lang"],
    "a": ["href", "title"],
    "img": ["src", "alt", "width", "height"],
    "td": ["colspan", "rowspan", "align", "valign"],
    "th": ["colspan", "rowspan", "align", "valign"],
    "table": ["border", "cellpadding", "cellspacing", "width"],
}

ALLOWED_PROTOCOLS = ["http", "https", "mailto", "cid"]


def _css_sanitizer():
    if _HAVE_BLEACH and CSSSanitizer is not None:
        return CSSSanitizer(allowed_css_properties=[
            "color", "background-color", "font-size", "font-weight",
            "font-style", "font-family", "text-align", "text-decoration",
            "margin", "padding", "border", "width", "height",
        ])
    return None


def sanitize_html(html: Optional[str], *, allow_remote_images: bool = False) -> str:
    """Return a sanitized HTML string safe to inject into the UI.

    Args:
        html: The raw HTML body.
        allow_remote_images: When False (default), ``<img>`` sources pointing at
            remote http(s) URLs are removed to block tracking pixels. ``cid:``
            and ``data:`` images are always allowed.
    """
    if not html:
        return ""

    if _HAVE_BLEACH:
        cleaned = bleach.clean(
            html,
            tags=ALLOWED_TAGS,
            attributes=ALLOWED_ATTRIBUTES,
            protocols=ALLOWED_PROTOCOLS,
            css_sanitizer=_css_sanitizer(),
            strip=True,
        )
        cleaned = bleach.linkify(cleaned, skip_tags=["pre", "code"])
    else:
        logger.warning("bleach unavailable; using conservative regex sanitizer")
        cleaned = _regex_sanitize(html)

    if not allow_remote_images:
        cleaned = _strip_remote_images(cleaned)
    return cleaned


def _strip_remote_images(html: str) -> str:
    """Remove <img> tags whose src is a remote http(s) URL."""
    def repl(match: re.Match) -> str:
        tag = match.group(0)
        src = re.search(r'src\s*=\s*["\']([^"\']+)["\']', tag, flags=re.I)
        if src and re.match(r"^https?://", src.group(1), flags=re.I):
            return ""  # drop the tracking pixel entirely
        return tag

    return re.sub(r"<img\b[^>]*>", repl, html, flags=re.I)


def _regex_sanitize(html: str) -> str:
    """Fallback scrubber used only when bleach is missing."""
    # Drop dangerous elements entirely, including their content.
    html = re.sub(r"<(script|style|iframe|object|embed|form|link|meta)\b.*?</\1>",
                  "", html, flags=re.S | re.I)
    html = re.sub(r"<(script|style|iframe|object|embed|form|link|meta)\b[^>]*/?>",
                  "", html, flags=re.I)
    # Strip inline event handlers (onclick=, onerror=, …).
    html = re.sub(r"\son\w+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", "", html, flags=re.I)
    # Strip javascript: URLs.
    html = re.sub(r"(href|src)\s*=\s*([\"'])\s*javascript:[^\"']*\2", r"\1=\2#\2",
                  html, flags=re.I)
    return html


def html_to_text(html: Optional[str]) -> str:
    """Convert HTML to a rough plain-text rendering (for previews)."""
    if not html:
        return ""
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", html, flags=re.S | re.I)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"</p>", "\n\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = (text.replace("&nbsp;", " ").replace("&amp;", "&")
                .replace("&lt;", "<").replace("&gt;", ">"))
    return re.sub(r"\n{3,}", "\n\n", text).strip()
