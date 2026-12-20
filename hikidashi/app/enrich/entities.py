"""Deterministic, zero-cost entity extraction grounded in reel text.

Extracts only entities explicitly present in the reel's caption, transcript,
or on-screen OCR text. Never calls external APIs and never fabricates values.
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlparse

_URL_RE = re.compile(
    r"(?:https?://[^\s<>\"'\)\]]+|(?<![/@\w])(?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    r"\.(?:com|org|net|io|ai|dev|app|co|me|edu|gov|gg|xyz|sh|so|fm|ly|be|tv|to|uk|de|jp|in)"
    r"(?:/[^\s<>\"'\)\]]*)?)",
    re.IGNORECASE,
)
_MENTION_RE = re.compile(r"(?<![\w.])@([A-Za-z0-9_.]{2,30})")
_HASHTAG_RE = re.compile(r"(?<![\w&])#([A-Za-z0-9_]{2,60})")
_TRAILING_PUNCT = ".,;:!?\"'’)]}>"

# Known software/tool names matched only as exact whole words in text.
_KNOWN_APPS = (
    "Notion",
    "Obsidian",
    "Figma",
    "Blender",
    "VS Code",
    "GitHub",
    "Docker",
    "FFmpeg",
    "Ollama",
    "Whisper",
    "Tesseract",
    "CapCut",
    "Canva",
    "Photoshop",
    "Lightroom",
    "Premiere Pro",
    "DaVinci Resolve",
    "Raycast",
    "Linear",
    "Slack",
    "Discord",
    "Spotify",
    "YouTube",
    "Instagram",
    "TikTok",
    "Reddit",
    "ChatGPT",
    "Claude",
    "Gemini",
    "Cursor",
    "Supabase",
    "Postgres",
    "PostgreSQL",
    "SQLite",
    "FastAPI",
    "React",
    "Svelte",
    "Next.js",
    "Node.js",
    "Python",
    "Tailwind",
    "Home Assistant",
    "Mealie",
    "Tandoor",
    "Paprika",
    "Anki",
    "Zotero",
    "Raindrop",
)

# Ignore Instagram's own chrome domains when surfacing referenced websites.
_IGNORED_DOMAINS = {"instagram.com", "www.instagram.com", "instagr.am"}


def _clean_url(raw: str) -> str | None:
    url = raw.strip().rstrip(_TRAILING_PUNCT)
    if not url or "@" in url.split("/")[0]:
        return None
    if not url.lower().startswith(("http://", "https://")):
        url = f"https://{url}"
    try:
        parsed = urlparse(url)
    except ValueError:
        return None
    host = (parsed.netloc or "").lower()
    if not host or "." not in host or host in _IGNORED_DOMAINS:
        return None
    return url


def extract_urls(*texts: str | None) -> list[str]:
    """Return deduplicated external URLs explicitly present in `texts`."""
    seen: set[str] = set()
    out: list[str] = []
    for text in texts:
        if not text:
            continue
        for m in _URL_RE.finditer(text):
            cleaned = _clean_url(m.group(0))
            if cleaned and cleaned.lower() not in seen:
                seen.add(cleaned.lower())
                out.append(cleaned)
    return out


def extract_entities(
    *,
    caption: str | None = None,
    transcript: str | None = None,
    ocr_text: str | None = None,
    hashtags: list[str] | None = None,
    analysis: dict[str, Any] | None = None,
) -> dict[str, list[str]]:
    """Build structured entity lists strictly supported by the reel content."""
    combined = "\n".join(p for p in (caption, transcript, ocr_text) if p and p.strip())

    websites = extract_urls(caption, transcript, ocr_text)
    if analysis:
        for w in analysis.get("websites") or []:
            if isinstance(w, str):
                cleaned = _clean_url(w)
                if cleaned and cleaned.lower() not in {x.lower() for x in websites}:
                    websites.append(cleaned)

    apps: list[str] = []
    seen_apps: set[str] = set()
    for name in _KNOWN_APPS:
        if re.search(rf"(?<!\w){re.escape(name)}(?!\w)", combined, re.IGNORECASE):
            if name.lower() not in seen_apps:
                seen_apps.add(name.lower())
                apps.append(name)
    if analysis:
        for app_name in analysis.get("tools_and_apps") or []:
            if isinstance(app_name, str) and app_name.strip():
                val = app_name.strip()
                if val.lower() not in seen_apps:
                    seen_apps.add(val.lower())
                    apps.append(val)

    people: list[str] = []
    seen_people: set[str] = set()
    for m in _MENTION_RE.finditer(combined):
        handle = f"@{m.group(1)}"
        if handle.lower() not in seen_people:
            seen_people.add(handle.lower())
            people.append(handle)

    organizations: list[str] = []
    if analysis:
        for entry in analysis.get("people_and_orgs") or []:
            if isinstance(entry, str) and entry.strip():
                val = entry.strip()
                if val.startswith("@"):
                    if val.lower() not in seen_people:
                        seen_people.add(val.lower())
                        people.append(val)
                elif val.lower() not in {o.lower() for o in organizations}:
                    organizations.append(val)

    concepts: list[str] = []
    seen_concepts: set[str] = set()
    raw_tags = list(hashtags or [])
    for m in _HASHTAG_RE.finditer(combined):
        raw_tags.append(m.group(1))
    for tag in raw_tags:
        val = str(tag).strip().lstrip("#").lower()
        if val and val not in seen_concepts:
            seen_concepts.add(val)
            concepts.append(val)
    if analysis:
        for topic in analysis.get("topics") or []:
            if isinstance(topic, str) and topic.strip():
                val = topic.strip()
                if val.lower() not in seen_concepts:
                    seen_concepts.add(val.lower())
                    concepts.append(val)

    resources: list[str] = []
    if analysis:
        for res in analysis.get("resources") or []:
            if isinstance(res, str) and res.strip():
                val = res.strip()
                if val.lower() not in {r.lower() for r in resources}:
                    resources.append(val)

    products: list[str] = []
    if analysis:
        for prod in analysis.get("products") or []:
            if isinstance(prod, str) and prod.strip():
                val = prod.strip()
                if val.lower() not in {p.lower() for p in products}:
                    products.append(val)

    return {
        "websites": websites,
        "apps": apps,
        "products": products,
        "people": people,
        "organizations": organizations,
        "concepts": concepts,
        "resources": resources,
    }
