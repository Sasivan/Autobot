"""Shortcode extraction.

The shortcode is the primary key for the whole system: dedupe, incremental
re-import, retrying a failed stage and never losing a hand-written tag all
depend on one stable identifier per reel.
"""

from __future__ import annotations

import re

# instagram.com/{p,reel,reels,tv}/<shortcode>/ or instagr.am/... or
# instagram.com/share/{reel,p,tv}/<shortcode>/ with optional www, locale prefix,
# query string, trailing punctuation or missing trailing slash.
_PERMALINK = re.compile(
    r"(?:instagram\.com|instagr\.am)/"
    r"(?:[a-z]{2}(?:[-_][a-zA-Z]{2,4})?/)?"  # optional /en/ or /en_GB/ locale
    r"(?:share/)?"
    r"(?:p|reel|reels|tv)/"
    r"([A-Za-z0-9_-]+)",
    re.IGNORECASE,
)

# Mobile share links of the form instagram.com/share/<shortcode>
_SHARE_SHORT = re.compile(
    r"(?:instagram\.com|instagr\.am)/share/([A-Za-z0-9_-]+)",
    re.IGNORECASE,
)


def extract(url: str | None) -> str | None:
    """Return the shortcode in `url`, or None if it is not a post permalink."""
    if not url:
        return None
    cleaned = url.strip().replace("\\/", "/")
    m = _PERMALINK.search(cleaned)
    if m:
        return m.group(1)
    m = _SHARE_SHORT.search(cleaned)
    if m and m.group(1).lower() not in {"reel", "reels", "p", "tv"}:
        return m.group(1)
    return None


def extract_url(text: str | None) -> str | None:
    """Return a canonical Instagram Reel URL if `text` contains one."""
    code = extract(text)
    return canonical_permalink(code) if code else None


def canonical_permalink(shortcode: str) -> str:
    return f"https://www.instagram.com/reel/{shortcode}/"


def is_permalink(url: str | None) -> bool:
    return extract(url) is not None
