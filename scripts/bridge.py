#!/usr/bin/env python3
"""Zero-cost Python bridge directly into the real Hikidashi core (/hikidashi/app/).

Shares the exact SQLite database (HIKIDASHI_DB or <repo>/data/hikidashi.db),
schema (hikidashi/app/schema.sql), job tables (job_lease, job_attempt, job_worker),
shortcode normalization, deduplication (add_link), entity extraction, and
FFmpeg/Tesseract visual observation logic.
Never calls paid APIs and never fabricates data.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable, TypeVar

ROOT = Path(__file__).resolve().parent.parent
HIKIDASHI_ROOT = ROOT / "hikidashi"
_ENV_DB = os.environ.get("HIKIDASHI_DB", "").strip()
DB_PATH = (Path(_ENV_DB) if _ENV_DB else ROOT / "data" / "hikidashi.db").resolve()
DATA_DIR = DB_PATH.parent
MEDIA_DIR = (
    Path(os.environ["HIKIDASHI_MEDIA"]).resolve()
    if os.environ.get("HIKIDASHI_MEDIA", "").strip()
    else DATA_DIR / "media"
)

_BIN_DIR = ROOT / "bin"
if _BIN_DIR.is_dir():
    os.environ["PATH"] = f"{_BIN_DIR}{os.pathsep}{os.environ.get('PATH', '')}"

sys.path.insert(0, str(HIKIDASHI_ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

from app import db as hdb  # noqa: E402
from app.enrich.entities import extract_entities  # noqa: E402
from app.enrich.fetcher import FETCH_V, probe_dimensions, probe_duration, shard  # noqa: E402
from app.importer.service import LOCAL, NotALink, add_link  # noqa: E402
from app.importer.shortcode import extract  # noqa: E402
from app.library import ensure_local  # noqa: E402
from app.ocr.reader import OcrError, OcrUnavailable, read_video_observations  # noqa: E402

T = TypeVar("T")

_LOCK_RETRIES = 3
_LOCK_BACKOFF_S = 0.2
_BUSY_TIMEOUT_MS = 1500
_LEASE_SECONDS = 300
_WORKER_NAME = os.environ.get("HIKIDASHI_WORKER_NAME") or f"express-bridge@{socket.gethostname()}"
_STAGE_VERSION = 1

_REQUIRED_ITEM_COLS = {
    "published_at",
    "ocr_observations",
    "analysis_json",
    "entities_json",
    "processing_stage",
    "audio_path",
}
_ANY_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_URL_IN_TEXT_RE = re.compile(r"https?://[^\s<>'\"()\[\]]+", re.IGNORECASE)

VALID_PROCESSING_STAGES = {
    "queued",
    "downloading",
    "media_unavailable",
    "extracting_audio",
    "extracting_frames",
    "transcribing",
    "ocr_processing",
    "analysing",
    "completed",
    "retrying",
    "failed",
    "dependency_unavailable",
}
_LEGACY_STAGE_MAP = {
    "analysing_visuals": "ocr_processing",
    "generating_summary": "analysing",
}
_JOB_STAGES_FOR_RETRY = ("enrich", "audio", "frames", "asr", "ocr", "tag")


def _emit(payload: dict[str, Any], exit_code: int = 0) -> None:
    print(json.dumps(payload, ensure_ascii=False))
    if exit_code:
        sys.exit(exit_code)


def _is_locked_error(exc: BaseException) -> bool:
    msg = str(exc).lower()
    return "database is locked" in msg or "database table is locked" in msg or "busy" in msg


def _with_retry(fn: Callable[[], T]) -> T:
    """Retry transient SQLite lock/busy errors with bounded exponential backoff."""
    last_exc: Exception | None = None
    for attempt in range(_LOCK_RETRIES):
        try:
            return fn()
        except sqlite3.OperationalError as exc:
            if not _is_locked_error(exc):
                raise
            last_exc = exc
            if attempt + 1 < _LOCK_RETRIES:
                time.sleep(_LOCK_BACKOFF_S * (2**attempt))
    assert last_exc is not None
    raise last_exc


def _schema_ready(conn: sqlite3.Connection) -> bool:
    tables = {
        r[0]
        for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    }
    needed = {"item", "user_item", "user", "collection", "tag", "item_user_tag", "job_lease", "job_attempt", "job_worker"}
    if not needed.issubset(tables):
        return False
    cols = {r[1] for r in conn.execute("PRAGMA table_info(item)")}
    if not _REQUIRED_ITEM_COLS.issubset(cols):
        return False
    local_user = conn.execute("SELECT 1 FROM user WHERE id = ?", (LOCAL,)).fetchone()
    return local_user is not None


_STAGE2_DDL = """
CREATE TABLE IF NOT EXISTS entities (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  canonical_key       TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL,
  category            TEXT NOT NULL DEFAULT 'Other',
  entity_type         TEXT NOT NULL DEFAULT 'other',
  domain              TEXT,
  canonical_url       TEXT,
  description         TEXT,
  discovery_method    TEXT,
  confidence          REAL NOT NULL DEFAULT 0.5,
  verification_status TEXT NOT NULL DEFAULT 'unverified',
  is_concept          INTEGER NOT NULL DEFAULT 0,
  notes               TEXT,
  merged_into         INTEGER REFERENCES entities(id) ON DELETE SET NULL,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS entities_category_idx ON entities(category);
CREATE INDEX IF NOT EXISTS entities_domain_idx ON entities(domain);
CREATE INDEX IF NOT EXISTS entities_status_idx ON entities(verification_status);

CREATE TABLE IF NOT EXISTS entity_mentions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id      INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  shortcode      TEXT NOT NULL REFERENCES item(shortcode) ON DELETE CASCADE,
  discovery_type TEXT NOT NULL DEFAULT 'explicit_mention',
  confidence     REAL NOT NULL DEFAULT 0.5,
  status         TEXT NOT NULL DEFAULT 'active',
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE(entity_id, shortcode)
);
CREATE INDEX IF NOT EXISTS entity_mentions_sc_idx ON entity_mentions(shortcode);
CREATE INDEX IF NOT EXISTS entity_mentions_ent_idx ON entity_mentions(entity_id);

CREATE TABLE IF NOT EXISTS evidence (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  mention_id    INTEGER REFERENCES entity_mentions(id) ON DELETE CASCADE,
  entity_id     INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  shortcode     TEXT NOT NULL REFERENCES item(shortcode) ON DELETE CASCADE,
  source_type   TEXT NOT NULL,
  excerpt       TEXT NOT NULL,
  url           TEXT,
  domain        TEXT,
  at_ms         INTEGER,
  frame_path    TEXT,
  metadata_json TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS evidence_sc_idx ON evidence(shortcode);
CREATE INDEX IF NOT EXISTS evidence_ent_idx ON evidence(entity_id);

CREATE TABLE IF NOT EXISTS source_pages (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id        INTEGER REFERENCES entities(id) ON DELETE SET NULL,
  shortcode        TEXT NOT NULL REFERENCES item(shortcode) ON DELETE CASCADE,
  original_url     TEXT NOT NULL,
  normalized_url   TEXT NOT NULL,
  domain           TEXT NOT NULL,
  host_platform    TEXT,
  page_kind        TEXT NOT NULL DEFAULT 'other',
  tracking_removed INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  UNIQUE(shortcode, normalized_url)
);
CREATE INDEX IF NOT EXISTS source_pages_domain_idx ON source_pages(domain);
CREATE INDEX IF NOT EXISTS source_pages_sc_idx ON source_pages(shortcode);

CREATE TABLE IF NOT EXISTS resource_candidates (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  shortcode                 TEXT NOT NULL REFERENCES item(shortcode) ON DELETE CASCADE,
  entity_id                 INTEGER REFERENCES entities(id) ON DELETE SET NULL,
  candidate_name            TEXT NOT NULL,
  possible_type             TEXT NOT NULL DEFAULT 'Software',
  functionality_description TEXT NOT NULL,
  search_hypotheses_json    TEXT NOT NULL DEFAULT '[]',
  supporting_transcript     TEXT,
  supporting_ocr            TEXT,
  discovery_method          TEXT NOT NULL DEFAULT 'contextual_candidate',
  confidence                REAL NOT NULL DEFAULT 0.45,
  identification_status     TEXT NOT NULL DEFAULT 'candidate',
  verification_status       TEXT NOT NULL DEFAULT 'unverified',
  at_ms                     INTEGER,
  frame_path                TEXT,
  created_at                INTEGER NOT NULL,
  updated_at                INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS resource_candidates_sc_idx ON resource_candidates(shortcode);

CREATE TABLE IF NOT EXISTS stage_verification (
  substage_id    TEXT PRIMARY KEY,
  stage_number   INTEGER NOT NULL,
  status         TEXT NOT NULL DEFAULT 'unverified',
  tests_run      INTEGER NOT NULL DEFAULT 0,
  tests_passed   INTEGER NOT NULL DEFAULT 0,
  error_message  TEXT,
  output_summary TEXT,
  evidence_json  TEXT NOT NULL DEFAULT '[]',
  verified_at    INTEGER
);
CREATE INDEX IF NOT EXISTS stage_verification_stage_idx ON stage_verification(stage_number);
"""

_VALID_CATEGORIES = {
    "Websites", "Software", "AI tools", "Products", "Repositories",
    "Frameworks", "APIs", "Companies", "People", "Research", "Articles",
    "Concepts", "Other",
}
_VALID_VERIFICATION = {"unverified", "verified", "rejected", "needs_review"}
_VALID_DISCOVERY_STATUS = {"pending", "running", "completed", "partial", "failed"}
_VALID_STAGE_VERIFY_STATUS = {"passed", "failed", "partial", "unverified"}


def _ensure_stage2_schema(conn: sqlite3.Connection) -> None:
    cols = {r[1] for r in conn.execute("PRAGMA table_info(item)")}
    if "resource_discovery_status" not in cols:
        conn.execute("ALTER TABLE item ADD COLUMN resource_discovery_status TEXT")
    if "resource_discovery_hash" not in cols:
        conn.execute("ALTER TABLE item ADD COLUMN resource_discovery_hash TEXT")
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    needed = {
        "entities",
        "entity_mentions",
        "evidence",
        "source_pages",
        "resource_candidates",
        "stage_verification",
    }
    if not needed.issubset(tables):
        conn.executescript(_STAGE2_DDL)
        conn.execute("PRAGMA foreign_keys = ON")

    # Stage 3A additive enrichment columns (safe on existing databases; no new tables)
    ent_cols = {r[1] for r in conn.execute("PRAGMA table_info(entities)")}
    if "enrichment_json" not in ent_cols:
        conn.execute("ALTER TABLE entities ADD COLUMN enrichment_json TEXT")
    if "last_enriched_at" not in ent_cols:
        conn.execute("ALTER TABLE entities ADD COLUMN last_enriched_at INTEGER")

    sp_cols = {r[1] for r in conn.execute("PRAGMA table_info(source_pages)")}
    for col_name, col_type in (
        ("http_status", "INTEGER"),
        ("final_url", "TEXT"),
        ("page_title", "TEXT"),
        ("meta_description", "TEXT"),
        ("canonical_url_meta", "TEXT"),
        ("favicon_url", "TEXT"),
        ("enrichment_error", "TEXT"),
        ("last_checked_at", "INTEGER"),
    ):
        if col_name not in sp_cols:
            conn.execute(f"ALTER TABLE source_pages ADD COLUMN {col_name} {col_type}")


def _parse_enrichment(raw: Any) -> dict[str, Any] | None:
    if not raw or not isinstance(raw, str):
        return None
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


_CAPTURES_DDL = """
CREATE TABLE IF NOT EXISTS captures (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  capture_key       TEXT NOT NULL UNIQUE,
  input_kind        TEXT NOT NULL,
  original_url      TEXT,
  original_filename TEXT,
  stored_filename   TEXT,
  storage_rel_path  TEXT,
  mime_type         TEXT,
  file_ext          TEXT,
  file_size_bytes   INTEGER,
  file_sha256       TEXT,
  title             TEXT,
  notes             TEXT,
  capture_source    TEXT NOT NULL DEFAULT 'web_form',
  status            TEXT NOT NULL DEFAULT 'captured',
  linked_shortcode  TEXT REFERENCES item(shortcode) ON DELETE SET NULL,
  duplicate_count   INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS captures_kind_idx ON captures(input_kind);
CREATE INDEX IF NOT EXISTS captures_status_idx ON captures(status);
CREATE INDEX IF NOT EXISTS captures_created_idx ON captures(created_at DESC);
CREATE INDEX IF NOT EXISTS captures_sha256_idx ON captures(file_sha256);
"""

_VALID_CAPTURE_KINDS = {"url", "file"}
_VALID_CAPTURE_STATUSES = {"captured", "linked_instagram"}
_VALID_CAPTURE_SOURCES = {"web_form", "api", "share_target"}


def _ensure_capture_schema(conn: sqlite3.Connection) -> None:
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "captures" not in tables:
        conn.executescript(_CAPTURES_DDL)
        conn.execute("PRAGMA foreign_keys = ON")


def _capture_row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "capture_key": row["capture_key"],
        "input_kind": row["input_kind"],
        "original_url": row["original_url"],
        "original_filename": row["original_filename"],
        "stored_filename": row["stored_filename"],
        "storage_rel_path": row["storage_rel_path"],
        "mime_type": row["mime_type"],
        "file_ext": row["file_ext"],
        "file_size_bytes": int(row["file_size_bytes"]) if row["file_size_bytes"] is not None else None,
        "file_sha256": row["file_sha256"],
        "title": row["title"],
        "notes": row["notes"],
        "capture_source": row["capture_source"],
        "status": row["status"],
        "linked_shortcode": row["linked_shortcode"],
        "duplicate_count": int(row["duplicate_count"] or 0),
        "created_at": int(row["created_at"]),
        "updated_at": int(row["updated_at"]),
    }


_SOURCES_DDL = """
CREATE TABLE IF NOT EXISTS sources (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  capture_id              INTEGER NOT NULL UNIQUE REFERENCES captures(id) ON DELETE CASCADE,
  canonical_key           TEXT NOT NULL,
  original_input          TEXT NOT NULL,
  platform                TEXT NOT NULL,
  source_type             TEXT NOT NULL,
  normalized_url          TEXT,
  canonical_url_hint      TEXT,
  classification_method   TEXT NOT NULL,
  confidence              REAL NOT NULL DEFAULT 0.0,
  uncertainty_note        TEXT,
  support_status          TEXT NOT NULL DEFAULT 'supported',
  is_supported            INTEGER NOT NULL DEFAULT 1,
  capabilities_json       TEXT NOT NULL DEFAULT '{}',
  source_meta_json        TEXT NOT NULL DEFAULT '{}',
  tracking_removed_json   TEXT NOT NULL DEFAULT '[]',
  linked_shortcode        TEXT REFERENCES item(shortcode) ON DELETE SET NULL,
  classified_at           INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sources_platform_idx ON sources(platform);
CREATE INDEX IF NOT EXISTS sources_type_idx ON sources(source_type);
CREATE INDEX IF NOT EXISTS sources_support_idx ON sources(support_status);
CREATE INDEX IF NOT EXISTS sources_canonical_idx ON sources(canonical_key);
"""

_VALID_SOURCE_TYPES = {
    "video", "social_post", "social_profile", "website",
    "article", "repository", "image", "document", "audio", "other",
}
_VALID_SUPPORT_STATUSES = {"supported", "limited", "unsupported"}


def _ensure_sources_schema(conn: sqlite3.Connection) -> None:
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "sources" not in tables:
        conn.executescript(_SOURCES_DDL)
        conn.execute("PRAGMA foreign_keys = ON")


def _parse_json_obj(raw: Any, fallback: Any) -> Any:
    if raw is None or raw == "":
        return fallback
    if isinstance(raw, (dict, list)):
        return raw
    try:
        parsed = json.loads(raw)
        return parsed if type(parsed) is type(fallback) else fallback
    except Exception:
        return fallback


def _source_row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys()
    return {
        "id": int(row["id"]),
        "capture_id": int(row["capture_id"]),
        "canonical_key": row["canonical_key"],
        "original_input": row["original_input"],
        "platform": row["platform"],
        "source_type": row["source_type"],
        "normalized_url": row["normalized_url"],
        "canonical_url_hint": row["canonical_url_hint"],
        "classification_method": row["classification_method"],
        "confidence": float(row["confidence"] or 0.0),
        "uncertainty_note": row["uncertainty_note"],
        "support_status": row["support_status"],
        "is_supported": bool(row["is_supported"]),
        "capabilities": _parse_json_obj(row["capabilities_json"], {}),
        "source_meta": _parse_json_obj(row["source_meta_json"], {}),
        "tracking_params_removed": _parse_json_obj(row["tracking_removed_json"], []),
        "linked_shortcode": row["linked_shortcode"],
        "classified_at": int(row["classified_at"]),
        "updated_at": int(row["updated_at"]),
        "capture_input_kind": row["capture_input_kind"] if "capture_input_kind" in keys else None,
        "capture_title": row["capture_title"] if "capture_title" in keys else None,
        "capture_original_url": row["capture_original_url"] if "capture_original_url" in keys else None,
        "capture_original_filename": row["capture_original_filename"] if "capture_original_filename" in keys else None,
        "capture_status": row["capture_status"] if "capture_status" in keys else None,
    }


_SOURCE_METADATA_DDL = """
CREATE TABLE IF NOT EXISTS source_metadata (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id           INTEGER NOT NULL UNIQUE REFERENCES sources(id) ON DELETE CASCADE,
  capture_id          INTEGER NOT NULL REFERENCES captures(id) ON DELETE CASCADE,
  status              TEXT NOT NULL DEFAULT 'unavailable',
  provider            TEXT,
  title               TEXT,
  description         TEXT,
  author              TEXT,
  author_url          TEXT,
  site_name           TEXT,
  canonical_url       TEXT,
  published_at        TEXT,
  language            TEXT,
  thumbnail_url       TEXT,
  favicon_url         TEXT,
  duration_seconds    REAL,
  width               INTEGER,
  height              INTEGER,
  mime_type           TEXT,
  file_size_bytes     INTEGER,
  http_status         INTEGER,
  final_url           TEXT,
  extra_json          TEXT NOT NULL DEFAULT '{}',
  provenance_json     TEXT NOT NULL DEFAULT '{}',
  cache_key           TEXT,
  cache_ttl_seconds   INTEGER NOT NULL DEFAULT 86400,
  cached_until        INTEGER,
  extracted_at        INTEGER,
  last_checked_at     INTEGER NOT NULL,
  last_success_at     INTEGER,
  last_error          TEXT,
  preserved_previous  INTEGER NOT NULL DEFAULT 0,
  attempt_count       INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS sm_status_idx ON source_metadata(status);
CREATE INDEX IF NOT EXISTS sm_provider_idx ON source_metadata(provider);
CREATE INDEX IF NOT EXISTS sm_capture_idx ON source_metadata(capture_id);
CREATE INDEX IF NOT EXISTS sm_checked_idx ON source_metadata(last_checked_at DESC);
"""

_VALID_METADATA_STATUSES = {"extracted", "partial", "unavailable", "failed"}


def _ensure_metadata_schema(conn: sqlite3.Connection) -> None:
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "source_metadata" not in tables:
        conn.executescript(_SOURCE_METADATA_DDL)
        conn.execute("PRAGMA foreign_keys = ON")


def _metadata_row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys()
    return {
        "id": int(row["id"]),
        "source_id": int(row["source_id"]),
        "capture_id": int(row["capture_id"]),
        "status": row["status"],
        "provider": row["provider"],
        "title": row["title"],
        "description": row["description"],
        "author": row["author"],
        "author_url": row["author_url"],
        "site_name": row["site_name"],
        "canonical_url": row["canonical_url"],
        "published_at": row["published_at"],
        "language": row["language"],
        "thumbnail_url": row["thumbnail_url"],
        "favicon_url": row["favicon_url"],
        "duration_seconds": float(row["duration_seconds"]) if row["duration_seconds"] is not None else None,
        "width": int(row["width"]) if row["width"] is not None else None,
        "height": int(row["height"]) if row["height"] is not None else None,
        "mime_type": row["mime_type"],
        "file_size_bytes": int(row["file_size_bytes"]) if row["file_size_bytes"] is not None else None,
        "http_status": int(row["http_status"]) if row["http_status"] is not None else None,
        "final_url": row["final_url"],
        "extra": _parse_json_obj(row["extra_json"], {}),
        "provenance": _parse_json_obj(row["provenance_json"], {}),
        "cache_key": row["cache_key"],
        "cache_ttl_seconds": int(row["cache_ttl_seconds"] or 86400),
        "cached_until": int(row["cached_until"]) if row["cached_until"] is not None else None,
        "extracted_at": int(row["extracted_at"]) if row["extracted_at"] is not None else None,
        "last_checked_at": int(row["last_checked_at"]),
        "last_success_at": int(row["last_success_at"]) if row["last_success_at"] is not None else None,
        "last_error": row["last_error"],
        "preserved_previous": bool(row["preserved_previous"]),
        "attempt_count": int(row["attempt_count"] or 1),
        "platform": row["platform"] if "platform" in keys else None,
        "source_type": row["source_type"] if "source_type" in keys else None,
        "original_input": row["original_input"] if "original_input" in keys else None,
        "normalized_url": row["normalized_url"] if "normalized_url" in keys else None,
        "canonical_key": row["canonical_key"] if "canonical_key" in keys else None,
        "linked_shortcode": row["linked_shortcode"] if "linked_shortcode" in keys else None,
        "capture_title": row["capture_title"] if "capture_title" in keys else None,
    }


def _source_for_metadata_dict(row: sqlite3.Row) -> dict[str, Any]:
    prev = None
    if row["prev_id"] is not None:
        prev = {
            "status": row["prev_status"],
            "provider": row["prev_provider"],
            "title": row["prev_title"],
            "description": row["prev_description"],
            "author": row["prev_author"],
            "author_url": row["prev_author_url"],
            "site_name": row["prev_site_name"],
            "canonical_url": row["prev_canonical_url"],
            "published_at": row["prev_published_at"],
            "language": row["prev_language"],
            "thumbnail_url": row["prev_thumbnail_url"],
            "favicon_url": row["prev_favicon_url"],
            "duration_seconds": float(row["prev_duration_seconds"]) if row["prev_duration_seconds"] is not None else None,
            "width": int(row["prev_width"]) if row["prev_width"] is not None else None,
            "height": int(row["prev_height"]) if row["prev_height"] is not None else None,
            "mime_type": row["prev_mime_type"],
            "file_size_bytes": int(row["prev_file_size_bytes"]) if row["prev_file_size_bytes"] is not None else None,
            "http_status": int(row["prev_http_status"]) if row["prev_http_status"] is not None else None,
            "final_url": row["prev_final_url"],
            "extra": _parse_json_obj(row["prev_extra_json"], {}),
            "provenance": _parse_json_obj(row["prev_provenance_json"], {}),
            "cached_until": int(row["prev_cached_until"]) if row["prev_cached_until"] is not None else None,
            "extracted_at": int(row["prev_extracted_at"]) if row["prev_extracted_at"] is not None else None,
            "last_checked_at": int(row["prev_last_checked_at"]) if row["prev_last_checked_at"] is not None else None,
            "last_success_at": int(row["prev_last_success_at"]) if row["prev_last_success_at"] is not None else None,
            "last_error": row["prev_last_error"],
        }
    return {
        "source": {
            "id": int(row["id"]),
            "capture_id": int(row["capture_id"]),
            "canonical_key": row["canonical_key"],
            "original_input": row["original_input"],
            "platform": row["platform"],
            "source_type": row["source_type"],
            "normalized_url": row["normalized_url"],
            "canonical_url_hint": row["canonical_url_hint"],
            "support_status": row["support_status"],
            "is_supported": bool(row["is_supported"]),
            "source_meta": _parse_json_obj(row["source_meta_json"], {}),
            "linked_shortcode": row["linked_shortcode"],
            "capture_input_kind": row["capture_input_kind"],
            "capture_stored_filename": row["capture_stored_filename"],
            "capture_original_filename": row["capture_original_filename"],
            "capture_file_ext": row["capture_file_ext"],
            "capture_mime_type": row["capture_mime_type"],
            "capture_file_size_bytes": int(row["capture_file_size_bytes"]) if row["capture_file_size_bytes"] is not None else None,
            "ig_author": row["ig_author"],
            "ig_author_name": row["ig_author_name"],
            "ig_caption": row["ig_caption"],
            "ig_permalink": row["ig_permalink"],
            "ig_published_at": int(row["ig_published_at"]) if row["ig_published_at"] is not None else None,
            "ig_duration": float(row["ig_duration"]) if row["ig_duration"] is not None else None,
            "ig_width": int(row["ig_width"]) if row["ig_width"] is not None else None,
            "ig_height": int(row["ig_height"]) if row["ig_height"] is not None else None,
            "ig_bytes": int(row["ig_bytes"]) if row["ig_bytes"] is not None else None,
            "ig_thumb_path": row["ig_thumb_path"],
        },
        "previous": prev,
    }


_MEDIA_ANALYSIS_DDL = """
CREATE TABLE IF NOT EXISTS media_analysis (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id           INTEGER NOT NULL UNIQUE REFERENCES sources(id) ON DELETE CASCADE,
  capture_id          INTEGER NOT NULL REFERENCES captures(id) ON DELETE CASCADE,
  status              TEXT NOT NULL DEFAULT 'unavailable',
  acquisition_status  TEXT NOT NULL DEFAULT 'unavailable',
  acquisition_method  TEXT,
  media_rel_path      TEXT,
  audio_rel_path      TEXT,
  media_size_bytes    INTEGER,
  audio_size_bytes    INTEGER,
  probe_json          TEXT,
  duration_seconds    REAL,
  has_video           INTEGER NOT NULL DEFAULT 0,
  has_audio           INTEGER NOT NULL DEFAULT 0,
  width               INTEGER,
  height              INTEGER,
  transcript          TEXT,
  segments_json       TEXT NOT NULL DEFAULT '[]',
  language            TEXT,
  asr_model           TEXT,
  asr_status          TEXT NOT NULL DEFAULT 'skipped',
  processing_ms       INTEGER NOT NULL DEFAULT 0,
  stage_log_json      TEXT NOT NULL DEFAULT '[]',
  last_error          TEXT,
  preserved_previous  INTEGER NOT NULL DEFAULT 0,
  attempt_count       INTEGER NOT NULL DEFAULT 1,
  processed_at        INTEGER,
  last_checked_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ma_status_idx ON media_analysis(status);
CREATE INDEX IF NOT EXISTS ma_acq_method_idx ON media_analysis(acquisition_method);
CREATE INDEX IF NOT EXISTS ma_capture_idx ON media_analysis(capture_id);
CREATE INDEX IF NOT EXISTS ma_checked_idx ON media_analysis(last_checked_at DESC);
"""

_VALID_MEDIA_STATUSES = {"completed", "partial", "unavailable", "failed"}
_VALID_ACQ_STATUSES = {"acquired", "reused_local", "unavailable", "failed"}
_VALID_ASR_STATUSES = {"transcribed", "no_speech_detected", "no_audio_track", "skipped", "failed"}


def _ensure_media_analysis_schema(conn: sqlite3.Connection) -> None:
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "media_analysis" not in tables:
        conn.executescript(_MEDIA_ANALYSIS_DDL)
        conn.execute("PRAGMA foreign_keys = ON")


def _parse_json_list(raw: Any) -> list[Any]:
    if not raw or not isinstance(raw, str):
        return []
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def _media_analysis_row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    keys = row.keys()
    probe = None
    if row["probe_json"]:
        try:
            p = json.loads(row["probe_json"])
            probe = p if isinstance(p, dict) else None
        except Exception:
            probe = None
    return {
        "id": int(row["id"]),
        "source_id": int(row["source_id"]),
        "capture_id": int(row["capture_id"]),
        "status": row["status"],
        "acquisition_status": row["acquisition_status"],
        "acquisition_method": row["acquisition_method"],
        "media_rel_path": row["media_rel_path"],
        "audio_rel_path": row["audio_rel_path"],
        "media_size_bytes": int(row["media_size_bytes"]) if row["media_size_bytes"] is not None else None,
        "audio_size_bytes": int(row["audio_size_bytes"]) if row["audio_size_bytes"] is not None else None,
        "probe": probe,
        "duration_seconds": float(row["duration_seconds"]) if row["duration_seconds"] is not None else None,
        "has_video": bool(row["has_video"]),
        "has_audio": bool(row["has_audio"]),
        "width": int(row["width"]) if row["width"] is not None else None,
        "height": int(row["height"]) if row["height"] is not None else None,
        "transcript": row["transcript"],
        "segments": _parse_json_list(row["segments_json"]),
        "language": row["language"],
        "asr_model": row["asr_model"],
        "asr_status": row["asr_status"],
        "processing_ms": int(row["processing_ms"] or 0),
        "stage_log": _parse_json_list(row["stage_log_json"]),
        "last_error": row["last_error"],
        "preserved_previous": bool(row["preserved_previous"]),
        "attempt_count": int(row["attempt_count"] or 1),
        "processed_at": int(row["processed_at"]) if row["processed_at"] is not None else None,
        "last_checked_at": int(row["last_checked_at"]),
        "platform": row["platform"] if "platform" in keys else None,
        "source_type": row["source_type"] if "source_type" in keys else None,
        "original_input": row["original_input"] if "original_input" in keys else None,
        "normalized_url": row["normalized_url"] if "normalized_url" in keys else None,
        "canonical_key": row["canonical_key"] if "canonical_key" in keys else None,
        "linked_shortcode": row["linked_shortcode"] if "linked_shortcode" in keys else None,
        "capture_title": row["capture_title"] if "capture_title" in keys else None,
        "capture_input_kind": row["capture_input_kind"] if "capture_input_kind" in keys else None,
        "capture_original_filename": row["capture_original_filename"] if "capture_original_filename" in keys else None,
    }


def _source_for_media_lab_dict(row: sqlite3.Row) -> dict[str, Any]:
    prev = None
    if row["prev_id"] is not None:
        probe = None
        if row["prev_probe_json"]:
            try:
                p = json.loads(row["prev_probe_json"])
                probe = p if isinstance(p, dict) else None
            except Exception:
                probe = None
        prev = {
            "status": row["prev_status"],
            "acquisition_status": row["prev_acquisition_status"],
            "acquisition_method": row["prev_acquisition_method"],
            "media_rel_path": row["prev_media_rel_path"],
            "audio_rel_path": row["prev_audio_rel_path"],
            "media_size_bytes": int(row["prev_media_size_bytes"]) if row["prev_media_size_bytes"] is not None else None,
            "audio_size_bytes": int(row["prev_audio_size_bytes"]) if row["prev_audio_size_bytes"] is not None else None,
            "probe": probe,
            "duration_seconds": float(row["prev_duration_seconds"]) if row["prev_duration_seconds"] is not None else None,
            "has_video": bool(row["prev_has_video"]),
            "has_audio": bool(row["prev_has_audio"]),
            "width": int(row["prev_width"]) if row["prev_width"] is not None else None,
            "height": int(row["prev_height"]) if row["prev_height"] is not None else None,
            "transcript": row["prev_transcript"],
            "segments": _parse_json_list(row["prev_segments_json"]),
            "language": row["prev_language"],
            "asr_model": row["prev_asr_model"],
            "asr_status": row["prev_asr_status"],
            "processed_at": int(row["prev_processed_at"]) if row["prev_processed_at"] is not None else None,
            "last_error": row["prev_last_error"],
        }
    return {
        "source": {
            "id": int(row["id"]),
            "capture_id": int(row["capture_id"]),
            "platform": row["platform"],
            "source_type": row["source_type"],
            "original_input": row["original_input"],
            "normalized_url": row["normalized_url"],
            "linked_shortcode": row["linked_shortcode"],
            "capture_input_kind": row["capture_input_kind"],
            "capture_stored_filename": row["capture_stored_filename"],
            "capture_original_filename": row["capture_original_filename"],
            "capture_mime_type": row["capture_mime_type"],
            "capture_title": row["capture_title"],
            "item_media_path": row["item_media_path"],
        },
        "previous": prev,
    }


def _conn(*, write: bool = True) -> sqlite3.Connection:
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)

    def _open() -> sqlite3.Connection:
        if DB_PATH.exists():
            conn = hdb.connect(DB_PATH)
            try:
                conn.execute(f"PRAGMA busy_timeout = {_BUSY_TIMEOUT_MS}")
                if _schema_ready(conn):
                    return conn
            except sqlite3.OperationalError as exc:
                conn.close()
                raise exc
            conn.close()
        conn = hdb.open_db(DB_PATH)
        conn.execute(f"PRAGMA busy_timeout = {_BUSY_TIMEOUT_MS}")
        ensure_local(conn)
        return conn

    conn = _with_retry(_open)
    conn.execute(f"PRAGMA busy_timeout = {_BUSY_TIMEOUT_MS}")
    if write:
        conn.execute("PRAGMA foreign_keys = ON")
    _with_retry(lambda: _ensure_stage2_schema(conn))
    _with_retry(lambda: _ensure_capture_schema(conn))
    _with_retry(lambda: _ensure_sources_schema(conn))
    _with_retry(lambda: _ensure_metadata_schema(conn))
    _with_retry(lambda: _ensure_media_analysis_schema(conn))
    return conn


def _check_python_module(mod: str) -> bool:
    try:
        __import__(mod)
        return True
    except ImportError:
        return False


def _probe_ollama() -> tuple[bool, list[str]]:
    ollama_url = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    try:
        with urllib.request.urlopen(f"{ollama_url}/api/tags", timeout=0.6) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                models = [
                    str(m.get("name"))
                    for m in (data.get("models") or [])
                    if isinstance(m, dict) and m.get("name")
                ]
                return True, models
    except Exception:
        pass
    return False, []


def _bin_version(binary: str, args: list[str] | None = None) -> str | None:
    path_found = shutil.which(binary)
    if not path_found:
        return None
    try:
        proc = subprocess.run(
            [path_found, *(args or ["--version"])],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode == 0:
            line = (proc.stdout or proc.stderr or "").strip().splitlines()
            if line:
                return line[0].strip()[:120]
    except Exception:
        pass
    return None


def _probe_env() -> dict[str, Any]:
    ollama_ready, ollama_models = _probe_ollama()
    try:
        rel_db = str(DB_PATH.relative_to(ROOT))
    except ValueError:
        rel_db = str(DB_PATH)
    yt_dlp_path = shutil.which("yt-dlp")
    ffmpeg_path = shutil.which("ffmpeg")
    ffprobe_path = shutil.which("ffprobe")
    tess_path = shutil.which("tesseract")
    return {
        "python": sys.version.split()[0],
        "ffmpeg": bool(ffmpeg_path),
        "ffmpeg_version": _bin_version("ffmpeg", ["-version"]) if ffmpeg_path else None,
        "ffprobe": bool(ffprobe_path),
        "ffprobe_version": _bin_version("ffprobe", ["-version"]) if ffprobe_path else None,
        "yt_dlp": bool(yt_dlp_path),
        "yt_dlp_version": _bin_version("yt-dlp", ["--version"]) if yt_dlp_path else None,
        "yt_dlp_path": yt_dlp_path,
        "tesseract": bool(tess_path),
        "tesseract_version": _bin_version("tesseract", ["--version"]) if tess_path else None,
        "faster_whisper": _check_python_module("faster_whisper"),
        "ollama": ollama_ready,
        "ollama_models": ollama_models,
        "db_path": rel_db,
        "db_abs_path": str(DB_PATH),
        "media_dir": str(MEDIA_DIR),
        "schema_source": "hikidashi/app/schema.sql",
    }


def _file_exists(rel_path: str | None) -> bool:
    if not rel_path:
        return False
    return (MEDIA_DIR / rel_path).is_file()


def _parse_observations(raw: str | None) -> list[dict[str, Any]]:
    try:
        data = json.loads(raw or "[]")
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _reusable_assets(row: sqlite3.Row) -> list[str]:
    assets: list[str] = []
    if _file_exists(row["media_path"]):
        assets.append("video")
    if _file_exists(row["thumb_path"]):
        assets.append("thumbnail")
    if _file_exists(row["audio_path"]):
        assets.append("audio")
    obs = _parse_observations(row["ocr_observations"])
    if any(_file_exists(o.get("frame_path")) for o in obs):
        assets.append("frames")
    if row["transcript"]:
        assets.append("transcript")
    if row["ocr_text"]:
        assets.append("ocr")
    if row["summary"]:
        assets.append("summary")
    return assets


def _display_stage(row: sqlite3.Row) -> str:
    ps = row["processing_stage"] or ""
    if ps in _LEGACY_STAGE_MAP:
        return _LEGACY_STAGE_MAP[ps]
    if ps in VALID_PROCESSING_STAGES:
        return ps
    state = row["state"]
    if state == "failed":
        return "media_unavailable" if row["media_note"] or row["fail_stage"] == "fetch" else "failed"
    if row["media_note"] and not _file_exists(row["media_path"]):
        return "media_unavailable"
    if state == "fetched" and _file_exists(row["media_path"]):
        return "completed"
    return "queued"


def _plan_next_stage(
    row: sqlite3.Row,
    env: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Deterministically pick the exact failed/incomplete stage to retry next,
    reusing all previously extracted artifacts on disk and in SQLite."""
    caps = capabilities or {}
    asr_available = bool(env["faster_whisper"] or caps.get("asr"))
    ocr_available = bool(env["tesseract"] or caps.get("ocr"))
    summary_available = bool((env["ollama"] and env.get("ollama_models")) or caps.get("summary"))

    has_video = _file_exists(row["media_path"])
    has_audio = _file_exists(row["audio_path"])
    obs = _parse_observations(row["ocr_observations"])
    frame_files = [o for o in obs if _file_exists(o.get("frame_path"))]
    has_frames = len(frame_files) > 0
    has_transcript_done = bool(row["transcript"]) or bool(row["asr_language"])
    has_ocr_text = bool(row["ocr_text"])
    has_ocr_attempt = has_frames and all(o.get("text") is not None for o in frame_files)
    has_summary = bool(row["summary"])

    if not has_video:
        if not env["yt_dlp"]:
            return {
                "stage": "enrich",
                "processing_stage": "dependency_unavailable",
                "missing_dependency": "yt-dlp",
                "blocked": True,
                "reason": "Missing dependency: yt-dlp is not installed in this environment. Install yt-dlp or upload the MP4 video manually.",
                "next_action": "Install yt-dlp (or upload local MP4) and click Retry Process",
            }
        return {
            "stage": "enrich",
            "processing_stage": "downloading",
            "missing_dependency": None,
            "blocked": False,
            "reason": None,
            "next_action": "Download Instagram reel video via yt-dlp",
        }

    if not has_audio:
        if not env["ffmpeg"]:
            return {
                "stage": "audio",
                "processing_stage": "dependency_unavailable",
                "missing_dependency": "ffmpeg",
                "blocked": True,
                "reason": "Missing dependency: FFmpeg is not installed, so audio cannot be extracted from the existing video.",
                "next_action": "Install FFmpeg and click Retry Process to extract audio",
            }
        return {
            "stage": "audio",
            "processing_stage": "extracting_audio",
            "missing_dependency": None,
            "blocked": False,
            "reason": None,
            "next_action": "Extract 16kHz mono WAV audio from existing local video (no re-download)",
        }

    if not has_frames:
        if not env["ffmpeg"]:
            return {
                "stage": "frames",
                "processing_stage": "dependency_unavailable",
                "missing_dependency": "ffmpeg",
                "blocked": True,
                "reason": "Missing dependency: FFmpeg is not installed, so key frames cannot be extracted from the existing video.",
                "next_action": "Install FFmpeg and click Retry Process to extract frames",
            }
        return {
            "stage": "frames",
            "processing_stage": "extracting_frames",
            "missing_dependency": None,
            "blocked": False,
            "reason": None,
            "next_action": "Extract representative PNG frames from existing local video (reuses video & audio)",
        }

    if not has_transcript_done:
        if not asr_available:
            return {
                "stage": "asr",
                "processing_stage": "dependency_unavailable",
                "missing_dependency": "faster-whisper / transformers.js",
                "blocked": True,
                "reason": "Missing dependency: No local Whisper transcriber is installed. Existing video, audio WAV, and frames are preserved.",
                "next_action": "Install @huggingface/transformers or faster-whisper and click Retry Process",
            }
        return {
            "stage": "asr",
            "processing_stage": "transcribing",
            "missing_dependency": None,
            "blocked": False,
            "reason": None,
            "next_action": "Transcribe speech from existing extracted WAV audio (no re-download)",
        }

    if not has_ocr_text and not has_ocr_attempt:
        if not ocr_available:
            return {
                "stage": "ocr",
                "processing_stage": "dependency_unavailable",
                "missing_dependency": "tesseract / tesseract.js",
                "blocked": True,
                "reason": "Missing dependency: No local OCR engine is installed. Existing video, audio, frames, and transcript are preserved.",
                "next_action": "Install tesseract.js or Tesseract CLI and click Retry Process",
            }
        return {
            "stage": "ocr",
            "processing_stage": "ocr_processing",
            "missing_dependency": None,
            "blocked": False,
            "reason": None,
            "next_action": "Run OCR on existing extracted frames (no re-download or audio re-extraction)",
        }

    if not has_summary:
        has_source_text = bool((row["caption"] or "").strip() or (row["transcript"] or "").strip() or (row["ocr_text"] or "").strip())
        if not has_source_text:
            return {
                "stage": None,
                "processing_stage": "completed",
                "missing_dependency": None,
                "blocked": False,
                "reason": None,
                "next_action": "Media extraction completed (no spoken text, caption, or on-screen text available to summarize)",
            }
        if not summary_available:
            return {
                "stage": "tag",
                "processing_stage": "dependency_unavailable",
                "missing_dependency": "ollama / transformers.js",
                "blocked": True,
                "reason": "Missing dependency: No local summarizer is available. Existing media, transcript, and OCR are preserved.",
                "next_action": "Install @huggingface/transformers or start Ollama and click Retry Process",
            }
        return {
            "stage": "tag",
            "processing_stage": "analysing",
            "missing_dependency": None,
            "blocked": False,
            "reason": None,
            "next_action": "Generate structured summary & keywords from existing caption, transcript & OCR",
        }

    return {
        "stage": None,
        "processing_stage": "completed",
        "missing_dependency": None,
        "blocked": False,
        "reason": None,
        "next_action": "All processing stages completed",
    }


def _get_live_lease(conn: sqlite3.Connection, sc: str) -> sqlite3.Row | None:
    now = int(time.time())
    return conn.execute(
        "SELECT shortcode, stage, worker, expires_at FROM job_lease WHERE shortcode = ? AND expires_at > ? ORDER BY expires_at DESC LIMIT 1",
        (sc, now),
    ).fetchone()


def _reclaim_expired_leases(conn: sqlite3.Connection, sc: str | None = None) -> None:
    now = int(time.time())
    if sc:
        conn.execute("DELETE FROM job_lease WHERE shortcode = ? AND expires_at <= ?", (sc, now))
    else:
        conn.execute("DELETE FROM job_lease WHERE expires_at <= ?", (now,))


def _upsert_worker(conn: sqlite3.Connection, doing: str | None = None, problems: dict[str, str] | None = None) -> None:
    now = int(time.time())
    conn.execute(
        """INSERT INTO job_worker (name, pid, stages, started_at, seen_at, stopped_at, doing, problems)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
           ON CONFLICT(name) DO UPDATE SET
             pid = excluded.pid,
             seen_at = excluded.seen_at,
             stopped_at = NULL,
             doing = excluded.doing,
             problems = COALESCE(excluded.problems, job_worker.problems)""",
        (
            _WORKER_NAME,
            os.getpid(),
            json.dumps(list(_JOB_STAGES_FOR_RETRY)),
            now,
            now,
            doing,
            json.dumps(problems, ensure_ascii=False) if problems is not None else None,
        ),
    )


def _record_job_attempt(
    conn: sqlite3.Connection,
    sc: str,
    stage: str,
    *,
    increment: bool,
    reason: str | None,
) -> int:
    now = int(time.time())
    existing = conn.execute(
        "SELECT attempts FROM job_attempt WHERE shortcode = ? AND stage = ?",
        (sc, stage),
    ).fetchone()
    if existing is None:
        new_attempts = 1 if increment else 0
        conn.execute(
            """INSERT INTO job_attempt (shortcode, stage, version, attempts, reason, last_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (sc, stage, _STAGE_VERSION, new_attempts, reason, now),
        )
    else:
        new_attempts = int(existing["attempts"]) + (1 if increment else 0)
        conn.execute(
            """UPDATE job_attempt
               SET version = ?, attempts = ?, reason = ?, last_at = ?
               WHERE shortcode = ? AND stage = ?""",
            (_STAGE_VERSION, new_attempts, reason, now, sc, stage),
        )
    if increment:
        conn.execute("UPDATE item SET attempts = attempts + 1 WHERE shortcode = ?", (sc,))
    return new_attempts


def _build_job_info(
    conn: sqlite3.Connection,
    row: sqlite3.Row,
    env: dict[str, Any],
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any]:
    sc = row["shortcode"]
    lease = _get_live_lease(conn, sc)
    latest = conn.execute(
        "SELECT stage, attempts, reason, last_at FROM job_attempt WHERE shortcode = ? ORDER BY last_at DESC LIMIT 1",
        (sc,),
    ).fetchone()
    plan = _plan_next_stage(row, env, capabilities)
    stage_display = _display_stage(row)

    total_attempts = max(
        int(row["attempts"] or 0),
        int(
            conn.execute(
                "SELECT COALESCE(MAX(attempts), 0) FROM job_attempt WHERE shortcode = ?",
                (sc,),
            ).fetchone()[0]
        ),
    )
    last_reason = (latest["reason"] if latest and latest["reason"] else None) or row["fail_reason"] or row["media_note"]
    last_run_at = int(latest["last_at"]) if latest else None

    if lease is not None:
        job_status = "running"
    elif plan["stage"] is None:
        job_status = "completed"
    elif plan["blocked"]:
        job_status = "blocked_dependency"
    elif stage_display in {"failed", "media_unavailable"}:
        job_status = "failed"
    else:
        job_status = "idle"

    return {
        "status": job_status,
        "stage": lease["stage"] if lease is not None else plan["stage"],
        "attempt": total_attempts,
        "last_failure_reason": last_reason if job_status != "completed" else None,
        "last_run_at": last_run_at,
        "next_action": plan["next_action"] if lease is None else f"Running stage: {lease['stage']}",
        "missing_dependency": plan["missing_dependency"] if lease is None else None,
        "active_lease_until": int(lease["expires_at"]) if lease is not None else None,
        "reused_assets": _reusable_assets(row),
    }


def _row_to_summary(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    sc = row["shortcode"]
    collections = [
        r[0]
        for r in conn.execute(
            "SELECT name FROM collection WHERE user_id = ? AND shortcode = ? ORDER BY name",
            (LOCAL, sc),
        )
    ]
    user_tags = [
        r[0]
        for r in conn.execute(
            """SELECT tag.name FROM item_user_tag iut
               JOIN tag ON tag.id = iut.tag_id
               WHERE iut.user_id = ? AND iut.shortcode = ?
               ORDER BY tag.name""",
            (LOCAL, sc),
        )
    ]
    analysis = json.loads(row["analysis_json"] or "null")
    title = (analysis or {}).get("title") or (
        (row["caption"] or "").splitlines()[0][:80] if row["caption"] else None
    )
    obs = _parse_observations(row["ocr_observations"])
    try:
        res_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM entity_mentions WHERE shortcode = ? AND status = 'active'",
                (sc,),
            ).fetchone()[0]
        )
    except sqlite3.Error:
        res_count = 0
    return {
        "shortcode": sc,
        "permalink": row["permalink"],
        "author": row["author"],
        "author_name": row["author_name"],
        "caption": row["caption"],
        "title": title,
        "summary": row["summary"],
        "saved_at": row["my_saved_at"],
        "published_at": row["published_at"],
        "duration": row["duration"],
        "width": row["width"],
        "height": row["height"],
        "bytes": row["bytes"],
        "state": row["state"],
        "processing_stage": _display_stage(row),
        "resource_discovery_status": row["resource_discovery_status"] or "pending",
        "resource_count": res_count,
        "fail_stage": row["fail_stage"],
        "fail_reason": row["fail_reason"],
        "media_note": row["media_note"],
        "has_media": _file_exists(row["media_path"]),
        "thumb": f"/media/{row['thumb_path']}" if _file_exists(row["thumb_path"]) else None,
        "video": f"/media/{row['media_path']}" if _file_exists(row["media_path"]) else None,
        "audio": f"/media/{row['audio_path']}" if _file_exists(row["audio_path"]) else None,
        "primary_tag": row["primary_tag"],
        "user_tags": user_tags,
        "collections": collections,
        "hashtags": json.loads(row["clean_hashtags"] or "[]"),
        "keywords": json.loads(row["keywords"] or "[]"),
        "has_transcript": bool(row["transcript"]),
        "has_ocr": bool(row["ocr_text"]),
        "frame_count": len([o for o in obs if _file_exists(o.get("frame_path"))]),
        "attempts": int(row["attempts"] or 0),
    }


def _detail(
    conn: sqlite3.Connection,
    sc: str,
    *,
    include_env: bool = True,
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    _reclaim_expired_leases(conn, sc)
    row = conn.execute(
        """SELECT item.*, ui.saved_at AS my_saved_at, ui.added_via
           FROM item
           JOIN user_item ui ON ui.shortcode = item.shortcode AND ui.user_id = ?
           WHERE item.shortcode = ?""",
        (LOCAL, sc),
    ).fetchone()
    if row is None:
        return None
    env = _probe_env()
    summary = _row_to_summary(conn, row)
    observations = _parse_observations(row["ocr_observations"])
    obs_out = [
        {
            "at_ms": o.get("at_ms", 0),
            "text": o.get("text"),
            "urls": o.get("urls") or [],
            "frame": f"/media/{o['frame_path']}" if _file_exists(o.get("frame_path")) else None,
        }
        for o in observations
    ]
    analysis = json.loads(row["analysis_json"] or "null")
    hashtags = json.loads(row["clean_hashtags"] or "[]")
    entities = json.loads(row["entities_json"] or "null") or extract_entities(
        caption=row["caption"],
        transcript=row["transcript"],
        ocr_text=row["ocr_text"],
        hashtags=hashtags,
        analysis=analysis,
    )
    segments = json.loads(row["transcript_segments"] or "null") or []
    result: dict[str, Any] = {
        **summary,
        "added_via": row["added_via"],
        "transcript": row["transcript"],
        "segments": segments,
        "asr_language": row["asr_language"],
        "ocr_text": row["ocr_text"],
        "ocr_observations": obs_out,
        "analysis": analysis,
        "entities": entities,
        "job": _build_job_info(conn, row, env, capabilities),
    }
    if include_env:
        result["env"] = env
    return result


def _progress(
    conn: sqlite3.Connection,
    sc: str,
    *,
    capabilities: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    _reclaim_expired_leases(conn, sc)
    row = conn.execute(
        """SELECT item.*, ui.saved_at AS my_saved_at
           FROM item JOIN user_item ui ON ui.shortcode = item.shortcode AND ui.user_id = ?
           WHERE item.shortcode = ?""",
        (LOCAL, sc),
    ).fetchone()
    if row is None:
        return None
    env = _probe_env()
    caps = capabilities or {}
    asr_available = bool(env["faster_whisper"] or caps.get("asr"))
    ocr_available = bool(env["tesseract"] or caps.get("ocr"))
    summary_available = bool((env["ollama"] and env.get("ollama_models")) or caps.get("summary"))
    ps = _display_stage(row)
    has_video = _file_exists(row["media_path"])
    has_audio = _file_exists(row["audio_path"])
    obs = _parse_observations(row["ocr_observations"])
    frame_files = [o for o in obs if _file_exists(o.get("frame_path"))]
    has_frames = len(frame_files) > 0
    has_asr_done = bool(row["transcript"]) or bool(row["asr_language"])
    has_ocr_text = bool(row["ocr_text"])
    has_ocr_attempt = has_frames and all(o.get("text") is not None for o in frame_files)
    has_source_text = bool((row["caption"] or "").strip() or (row["transcript"] or "").strip() or (row["ocr_text"] or "").strip())
    job = _build_job_info(conn, row, env, capabilities)

    stages = [
        {
            "stage": "enrich",
            "label": "Metadata & Media",
            "state": (
                "done"
                if has_video
                else (
                    "running"
                    if ps in ("downloading", "retrying") and job["stage"] == "enrich"
                    else ("failed" if ps in ("media_unavailable", "failed", "dependency_unavailable") else "waiting")
                )
            ),
            "reason": None if has_video else (row["media_note"] or row["fail_reason"] or (None if env["yt_dlp"] else "Missing dependency: yt-dlp")),
        },
        {
            "stage": "audio",
            "label": "Extract Audio",
            "state": (
                "done"
                if has_audio
                else (
                    "running"
                    if ps == "extracting_audio" or (ps == "retrying" and job["stage"] == "audio")
                    else ("failed" if row["fail_stage"] == "audio" else ("off" if not has_video else "waiting"))
                )
            ),
            "reason": None if has_audio else (row["fail_reason"] if row["fail_stage"] == "audio" else ("No local video yet" if not has_video else None)),
        },
        {
            "stage": "frames",
            "label": "Extract Frames",
            "state": (
                "done"
                if has_frames
                else (
                    "running"
                    if ps == "extracting_frames" or (ps == "retrying" and job["stage"] == "frames")
                    else ("failed" if row["fail_stage"] == "frames" else ("off" if not has_video else "waiting"))
                )
            ),
            "reason": None if has_frames else (row["fail_reason"] if row["fail_stage"] == "frames" else ("No local video yet" if not has_video else None)),
        },
        {
            "stage": "asr",
            "label": "Transcribe Audio",
            "state": (
                "done"
                if has_asr_done
                else (
                    "running"
                    if ps == "transcribing" or (ps == "retrying" and job["stage"] == "asr")
                    else ("failed" if row["fail_stage"] == "asr" else ("off" if not asr_available or not has_audio else "waiting"))
                )
            ),
            "reason": (
                None
                if has_asr_done
                else (
                    row["fail_reason"]
                    if row["fail_stage"] == "asr"
                    else ("Missing dependency: faster-whisper / transformers.js" if not asr_available else ("No extracted audio yet" if not has_audio else None))
                )
            ),
        },
        {
            "stage": "ocr",
            "label": "Visual OCR",
            "state": (
                "done"
                if has_ocr_text or has_ocr_attempt
                else (
                    "running"
                    if ps == "ocr_processing" or (ps == "retrying" and job["stage"] == "ocr")
                    else ("failed" if row["fail_stage"] == "ocr" else ("off" if not ocr_available or not has_frames else "waiting"))
                )
            ),
            "reason": (
                None
                if has_ocr_text or has_ocr_attempt
                else (
                    row["fail_reason"]
                    if row["fail_stage"] == "ocr"
                    else ("Missing dependency: Tesseract / tesseract.js (frames preserved)" if not ocr_available and has_frames else ("No extracted frames yet" if not has_frames else None))
                )
            ),
        },
        {
            "stage": "tag",
            "label": "Summary & Tags",
            "state": (
                "done"
                if (row["summary"] or (has_asr_done and (has_ocr_text or has_ocr_attempt) and not has_source_text))
                else (
                    "running"
                    if ps == "analysing" or (ps == "retrying" and job["stage"] == "tag")
                    else ("failed" if row["fail_stage"] == "tag" else ("off" if not summary_available else "waiting"))
                )
            ),
            "reason": (
                None
                if (row["summary"] or (has_asr_done and (has_ocr_text or has_ocr_attempt) and not has_source_text))
                else (
                    row["fail_reason"]
                    if row["fail_stage"] == "tag"
                    else ("Missing dependency: Ollama / transformers.js unavailable" if not summary_available else None)
                )
            ),
        },
        {
            "stage": "resource_discovery",
            "label": "Resource Discovery",
            "state": (
                "done"
                if row["resource_discovery_status"] == "completed"
                else (
                    "running"
                    if row["resource_discovery_status"] == "running"
                    else ("failed" if row["resource_discovery_status"] == "failed" else "waiting")
                )
            ),
            "reason": (
                "Partial discovery (some local extractors reported warnings)"
                if row["resource_discovery_status"] == "partial"
                else (row["fail_reason"] if row["resource_discovery_status"] == "failed" else None)
            ),
        },
    ]
    return {
        "shortcode": sc,
        "processing_stage": ps,
        "resource_discovery_status": row["resource_discovery_status"] or "pending",
        "stages": stages,
        "job": job,
    }


def _recompute_entities(conn: sqlite3.Connection, sc: str) -> None:
    row = conn.execute(
        "SELECT caption, transcript, ocr_text, clean_hashtags, analysis_json FROM item WHERE shortcode = ?",
        (sc,),
    ).fetchone()
    if not row:
        return
    ents = extract_entities(
        caption=row["caption"],
        transcript=row["transcript"],
        ocr_text=row["ocr_text"],
        hashtags=json.loads(row["clean_hashtags"] or "[]"),
        analysis=json.loads(row["analysis_json"] or "null"),
    )
    conn.execute(
        "UPDATE item SET entities_json = ? WHERE shortcode = ?",
        (json.dumps(ents, ensure_ascii=False), sc),
    )


def _extract_audio_and_thumb(conn: sqlite3.Connection, sc: str, media_rel: str) -> tuple[bool, str | None]:
    dest = MEDIA_DIR / media_rel
    if not dest.is_file():
        return False, f"Local video file missing: {media_rel}"

    _with_retry(lambda: conn.execute("UPDATE item SET processing_stage = 'extracting_audio' WHERE shortcode = ?", (sc,)))
    size = dest.stat().st_size
    duration = probe_duration(dest)
    dims = probe_dimensions(dest)
    width, height = dims if dims else (None, None)

    folder = MEDIA_DIR / shard(sc)
    folder.mkdir(parents=True, exist_ok=True)
    thumb_rel = f"{shard(sc)}/{sc}.jpg"
    thumb_dest = MEDIA_DIR / thumb_rel
    thumb_ok = thumb_dest.is_file()
    if not thumb_ok:
        try:
            proc = subprocess.run(
                [
                    "ffmpeg", "-nostdin", "-v", "error", "-y",
                    "-ss", f"{min(1.0, (duration or 1) * 0.25):.2f}",
                    "-i", str(dest), "-frames:v", "1", "-q:v", "2", str(thumb_dest),
                ],
                capture_output=True,
                timeout=30,
            )
            thumb_ok = proc.returncode == 0 and thumb_dest.is_file()
        except (OSError, subprocess.SubprocessError):
            thumb_ok = False

    audio_rel = f"{shard(sc)}/{sc}.wav"
    audio_dest = MEDIA_DIR / audio_rel
    audio_ok = False
    err_msg: str | None = None
    try:
        proc = subprocess.run(
            [
                "ffmpeg", "-nostdin", "-v", "error", "-y",
                "-i", str(dest), "-vn", "-ac", "1", "-ar", "16000", str(audio_dest),
            ],
            capture_output=True,
            text=True,
            timeout=60,
        )
        if proc.returncode == 0 and audio_dest.is_file() and audio_dest.stat().st_size >= 100:
            audio_ok = True
        else:
            audio_dest.unlink(missing_ok=True)
            err_msg = (proc.stderr or "").strip()[:200] or "No audio stream found or FFmpeg extraction failed."
    except (OSError, subprocess.SubprocessError) as exc:
        err_msg = f"FFmpeg audio error: {exc}"

    def _save() -> None:
        conn.execute(
            """UPDATE item SET
                 media_path = ?,
                 thumb_path = COALESCE(?, thumb_path),
                 audio_path = COALESCE(?, audio_path),
                 bytes = ?,
                 duration = COALESCE(?, duration),
                 width = COALESCE(?, width),
                 height = COALESCE(?, height),
                 media_note = NULL,
                 state = 'fetched',
                 fail_stage = CASE WHEN ? THEN NULL ELSE 'audio' END,
                 fail_reason = CASE WHEN ? THEN NULL ELSE ? END,
                 fetch_v = ?
               WHERE shortcode = ?""",
            (
                media_rel,
                thumb_rel if thumb_ok else None,
                audio_rel if audio_ok else None,
                size,
                duration,
                width,
                height,
                1 if audio_ok else 0,
                1 if audio_ok else 0,
                err_msg,
                FETCH_V,
                sc,
            ),
        )
        _recompute_entities(conn, sc)

    _with_retry(_save)
    return audio_ok, err_msg


def _extract_frames(conn: sqlite3.Connection, sc: str, media_rel: str) -> tuple[bool, str | None]:
    dest = MEDIA_DIR / media_rel
    if not dest.is_file():
        return False, f"Local video file missing: {media_rel}"
    duration = probe_duration(dest)
    if not duration:
        return False, "Could not determine video duration via ffprobe."

    _with_retry(lambda: conn.execute("UPDATE item SET processing_stage = 'extracting_frames' WHERE shortcode = ?", (sc,)))
    frames_dir = MEDIA_DIR / shard(sc) / f"{sc}_frames"
    rel_prefix = f"{shard(sc)}/{sc}_frames"
    try:
        _ocr_text, obs = read_video_observations(
            dest,
            duration,
            frames_dir=frames_dir,
            rel_prefix=rel_prefix,
            run_ocr=False,
        )
        if not obs:
            return False, "FFmpeg did not produce any video frames."

        def _save_frames() -> None:
            conn.execute(
                """UPDATE item SET
                     ocr_observations = ?,
                     fail_stage = CASE WHEN fail_stage = 'frames' THEN NULL ELSE fail_stage END,
                     fail_reason = CASE WHEN fail_stage = 'frames' THEN NULL ELSE fail_reason END
                   WHERE shortcode = ?""",
                (json.dumps(obs, ensure_ascii=False), sc),
            )

        _with_retry(_save_frames)
        return True, None
    except (OcrError, OcrUnavailable) as exc:
        return False, str(exc)[:200]


def _run_asr_on_existing_audio(conn: sqlite3.Connection, sc: str, audio_rel: str) -> tuple[bool, str | None]:
    audio_dest = MEDIA_DIR / audio_rel
    if not audio_dest.is_file():
        return False, f"Audio WAV file missing: {audio_rel}"
    _with_retry(lambda: conn.execute("UPDATE item SET processing_stage = 'transcribing' WHERE shortcode = ?", (sc,)))
    try:
        from faster_whisper import WhisperModel  # type: ignore[import-not-found]

        model_name = os.environ.get("HIKIDASHI_ASR_MODEL", "base")
        model = WhisperModel(model_name, device="cpu", compute_type="int8")
        segs_iter, info = model.transcribe(str(audio_dest), beam_size=1)
        segments: list[list[Any]] = []
        lines: list[str] = []
        for s in segs_iter:
            text = (s.text or "").strip()
            if text:
                segments.append([int(s.start * 1000), int(s.end * 1000), text])
                lines.append(text)
        transcript = " ".join(lines).strip()
        lang = getattr(info, "language", None)

        def _save_asr() -> None:
            conn.execute(
                """UPDATE item SET
                     transcript = ?,
                     transcript_segments = ?,
                     asr_language = ?,
                     fail_stage = CASE WHEN fail_stage = 'asr' THEN NULL ELSE fail_stage END,
                     fail_reason = CASE WHEN fail_stage = 'asr' THEN NULL ELSE fail_reason END
                   WHERE shortcode = ?""",
                (transcript, json.dumps(segments, ensure_ascii=False), lang, sc),
            )
            _recompute_entities(conn, sc)

        _with_retry(_save_asr)
        return True, None
    except Exception as exc:
        return False, f"Transcription failed ({type(exc).__name__}): {str(exc)[:180]}"


def _run_ocr_on_existing_frames(conn: sqlite3.Connection, sc: str, raw_obs: str | None) -> tuple[bool, str | None]:
    obs = _parse_observations(raw_obs)
    frame_items = [o for o in obs if _file_exists(o.get("frame_path"))]
    if not frame_items:
        return False, "No extracted frames found on disk."
    _with_retry(lambda: conn.execute("UPDATE item SET processing_stage = 'ocr_processing' WHERE shortcode = ?", (sc,)))

    updated: list[dict[str, Any]] = []
    texts: list[str] = []
    try:
        for o in obs:
            fp = o.get("frame_path")
            if not _file_exists(fp):
                updated.append(o)
                continue
            proc = subprocess.run(
                ["tesseract", str(MEDIA_DIR / fp), "stdout", "--oem", "1", "--psm", "6"],
                capture_output=True,
                text=True,
                timeout=30,
            )
            if proc.returncode != 0:
                return False, (proc.stderr or "Tesseract exited with an error.").strip()[:200]
            txt = " ".join((proc.stdout or "").split())
            urls = sorted(set(_URL_IN_TEXT_RE.findall(txt)))
            updated.append({**o, "text": txt, "urls": urls})
            if txt and txt not in texts:
                texts.append(txt)
        merged = "\n".join(texts)

        def _save_ocr() -> None:
            conn.execute(
                """UPDATE item SET
                     ocr_text = ?,
                     ocr_observations = ?,
                     fail_stage = CASE WHEN fail_stage = 'ocr' THEN NULL ELSE fail_stage END,
                     fail_reason = CASE WHEN fail_stage = 'ocr' THEN NULL ELSE fail_reason END
                   WHERE shortcode = ?""",
                (merged, json.dumps(updated, ensure_ascii=False), sc),
            )
            _recompute_entities(conn, sc)

        _with_retry(_save_ocr)
        return True, None
    except (OSError, subprocess.SubprocessError) as exc:
        return False, f"Tesseract OCR failed: {str(exc)[:180]}"


def _run_summary_with_ollama(conn: sqlite3.Connection, sc: str, row: sqlite3.Row, models: list[str]) -> tuple[bool, str | None]:
    _with_retry(lambda: conn.execute("UPDATE item SET processing_stage = 'analysing' WHERE shortcode = ?", (sc,)))
    ollama_url = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/")
    model = os.environ.get("OLLAMA_MODEL", "").strip() or (models[0] if models else "")
    if not model:
        return False, "No Ollama model available locally."

    source_parts = []
    if row["caption"]:
        source_parts.append(f"Caption:\n{row['caption']}")
    if row["transcript"]:
        source_parts.append(f"Transcript:\n{row['transcript']}")
    if row["ocr_text"]:
        source_parts.append(f"On-screen text:\n{row['ocr_text']}")
    context = "\n\n".join(source_parts) or f"Instagram reel shortcode: {sc}"

    prompt = (
        "Summarize this saved Instagram Reel strictly from the provided text. "
        "Do not invent facts. Reply in JSON with keys: title, brief_summary, detailed_summary, keywords (array of strings), primary_tag.\n\n"
        f"{context[:4000]}"
    )
    req_body = json.dumps({
        "model": model,
        "prompt": prompt,
        "stream": False,
        "format": "json",
    }).encode("utf-8")
    req = urllib.request.Request(
        f"{ollama_url}/api/generate",
        data=req_body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        raw_text = str(data.get("response") or "").strip()
        parsed = json.loads(raw_text) if raw_text.startswith("{") else {"brief_summary": raw_text}
        brief = str(parsed.get("brief_summary") or raw_text).strip()[:500]
        keywords = [str(k) for k in (parsed.get("keywords") or []) if str(k).strip()][:12]
        primary_tag = str(parsed.get("primary_tag") or "").strip()[:64] or None

        def _save_summary() -> None:
            conn.execute(
                """UPDATE item SET
                     summary = ?,
                     analysis_json = ?,
                     keywords = ?,
                     primary_tag = COALESCE(?, primary_tag),
                     fail_stage = CASE WHEN fail_stage = 'tag' THEN NULL ELSE fail_stage END,
                     fail_reason = CASE WHEN fail_stage = 'tag' THEN NULL ELSE fail_reason END
                   WHERE shortcode = ?""",
                (
                    brief,
                    json.dumps(parsed, ensure_ascii=False),
                    json.dumps(keywords, ensure_ascii=False),
                    primary_tag,
                    sc,
                ),
            )
            _recompute_entities(conn, sc)

        _with_retry(_save_summary)
        return True, None
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ValueError) as exc:
        return False, f"Ollama analysis failed ({type(exc).__name__}): {str(exc)[:180]}"


def _process_uploaded_media(conn: sqlite3.Connection, sc: str, media_rel: str) -> dict[str, Any]:
    """Process a freshly uploaded MP4 using all locally available zero-cost stages."""
    dest = MEDIA_DIR / media_rel
    if not dest.is_file():
        raise FileNotFoundError(f"Uploaded file missing: {media_rel}")

    audio_ok, audio_err = _extract_audio_and_thumb(conn, sc, media_rel)
    if not audio_ok and audio_err:
        _with_retry(lambda: _record_job_attempt(conn, sc, "audio", increment=False, reason=audio_err))

    frames_ok, frames_err = _extract_frames(conn, sc, media_rel)
    if not frames_ok and frames_err:
        _with_retry(lambda: _record_job_attempt(conn, sc, "frames", increment=False, reason=frames_err))

    # Continue into optional zero-cost stages that are actually installed
    return _execute_remaining_runnable_stages(conn, sc, initial_upload=True)


def _execute_remaining_runnable_stages(
    conn: sqlite3.Connection,
    sc: str,
    *,
    initial_upload: bool = False,
    from_stage: str | None = None,
) -> dict[str, Any]:
    """Run the next runnable stage(s) sequentially while reusing all existing assets
    and honestly stopping with dependency_unavailable or failed when blocked."""
    visited: set[str] = set()
    first = True
    while True:
        row = conn.execute("SELECT * FROM item WHERE shortcode = ?", (sc,)).fetchone()
        if not row:
            raise KeyError(sc)
        env = _probe_env()
        plan = _plan_next_stage(row, env)
        stage = plan["stage"]

        if stage is None:
            _with_retry(
                lambda: conn.execute(
                    "UPDATE item SET processing_stage = 'completed', fail_stage = NULL, fail_reason = NULL WHERE shortcode = ?",
                    (sc,),
                )
            )
            return _detail(conn, sc) or {}

        if plan["blocked"]:
            # Never loop on a missing dependency. Preserve completed assets and record exact reason.
            if initial_upload and _file_exists(row["media_path"]) and _file_exists(row["audio_path"]) and _parse_observations(row["ocr_observations"]):
                # Uploaded media + FFmpeg extraction succeeded; mark completed when optional AI/OCR tools are absent
                _with_retry(
                    lambda: (
                        conn.execute(
                            "UPDATE item SET processing_stage = 'completed' WHERE shortcode = ?",
                            (sc,),
                        ),
                        _record_job_attempt(conn, sc, stage, increment=False, reason=plan["reason"]),
                    )
                )
            else:
                def _mark_dep() -> None:
                    new_state = "media_unavailable" if stage == "enrich" and not _file_exists(row["media_path"]) and row["state"] == "failed" else "failed"
                    conn.execute(
                        """UPDATE item SET
                             processing_stage = 'dependency_unavailable',
                             fail_stage = ?,
                             fail_reason = ?,
                             media_note = CASE WHEN ? = 'enrich' THEN ? ELSE media_note END,
                             state = CASE WHEN ? = 'enrich' THEN ? ELSE state END
                           WHERE shortcode = ?""",
                        (stage, plan["reason"], stage, plan["reason"], stage, new_state, sc),
                    )
                    _record_job_attempt(conn, sc, stage, increment=False, reason=plan["reason"])

                _with_retry(_mark_dep)
            return _detail(conn, sc) or {}

        if stage in visited:
            break
        visited.add(stage)

        target_stage = from_stage if (first and from_stage and from_stage == stage) else stage
        first = False
        _with_retry(lambda: _upsert_worker(conn, doing=f"{sc}:{target_stage}"))

        if target_stage == "enrich":
            _with_retry(lambda: conn.execute("UPDATE item SET processing_stage = 'downloading' WHERE shortcode = ?", (sc,)))
            try:
                from app.enrich.worker import enrich

                enrich(conn, MEDIA_DIR, with_media=True, retry_failed=True, shortcodes=[sc], delay=0)
                after = conn.execute("SELECT media_path, media_note, fail_reason FROM item WHERE shortcode = ?", (sc,)).fetchone()
                if not after or not _file_exists(after["media_path"]):
                    reason = (after["media_note"] or after["fail_reason"] or "Instagram blocked media download.") if after else "Media retrieval failed."
                    _with_retry(
                        lambda: (
                            conn.execute(
                                "UPDATE item SET state = 'failed', processing_stage = 'media_unavailable', fail_stage = 'fetch', fail_reason = ?, media_note = ? WHERE shortcode = ?",
                                (reason, reason, sc),
                            ),
                            _record_job_attempt(conn, sc, "enrich", increment=False, reason=reason),
                        )
                    )
                    return _detail(conn, sc) or {}
            except Exception as exc:
                msg = f"Download failed ({type(exc).__name__}): {str(exc)[:180]}"
                _with_retry(
                    lambda: (
                        conn.execute(
                            "UPDATE item SET state = 'failed', processing_stage = 'media_unavailable', fail_stage = 'fetch', fail_reason = ?, media_note = ? WHERE shortcode = ?",
                            (msg, msg, sc),
                        ),
                        _record_job_attempt(conn, sc, "enrich", increment=False, reason=msg),
                    )
                )
                return _detail(conn, sc) or {}
            continue

        if target_stage == "audio":
            ok, err = _extract_audio_and_thumb(conn, sc, row["media_path"])
            if not ok:
                msg = err or "Audio extraction failed."
                _with_retry(
                    lambda: (
                        conn.execute(
                            "UPDATE item SET processing_stage = 'failed', fail_stage = 'audio', fail_reason = ? WHERE shortcode = ?",
                            (msg, sc),
                        ),
                        _record_job_attempt(conn, sc, "audio", increment=False, reason=msg),
                    )
                )
                return _detail(conn, sc) or {}
            continue

        if target_stage == "frames":
            ok, err = _extract_frames(conn, sc, row["media_path"])
            if not ok:
                msg = err or "Frame extraction failed."
                _with_retry(
                    lambda: (
                        conn.execute(
                            "UPDATE item SET processing_stage = 'failed', fail_stage = 'frames', fail_reason = ? WHERE shortcode = ?",
                            (msg, sc),
                        ),
                        _record_job_attempt(conn, sc, "frames", increment=False, reason=msg),
                    )
                )
                return _detail(conn, sc) or {}
            continue

        if target_stage == "asr":
            ok, err = _run_asr_on_existing_audio(conn, sc, row["audio_path"])
            if not ok:
                msg = err or "Transcription failed."
                _with_retry(
                    lambda: (
                        conn.execute(
                            "UPDATE item SET processing_stage = 'failed', fail_stage = 'asr', fail_reason = ? WHERE shortcode = ?",
                            (msg, sc),
                        ),
                        _record_job_attempt(conn, sc, "asr", increment=False, reason=msg),
                    )
                )
                return _detail(conn, sc) or {}
            continue

        if target_stage == "ocr":
            ok, err = _run_ocr_on_existing_frames(conn, sc, row["ocr_observations"])
            if not ok:
                msg = err or "OCR failed."
                _with_retry(
                    lambda: (
                        conn.execute(
                            "UPDATE item SET processing_stage = 'failed', fail_stage = 'ocr', fail_reason = ? WHERE shortcode = ?",
                            (msg, sc),
                        ),
                        _record_job_attempt(conn, sc, "ocr", increment=False, reason=msg),
                    )
                )
                return _detail(conn, sc) or {}
            continue

        if target_stage == "tag":
            ok, err = _run_summary_with_ollama(conn, sc, row, env.get("ollama_models") or [])
            if not ok:
                msg = err or "AI summary generation failed."
                _with_retry(
                    lambda: (
                        conn.execute(
                            "UPDATE item SET processing_stage = 'failed', fail_stage = 'tag', fail_reason = ? WHERE shortcode = ?",
                            (msg, sc),
                        ),
                        _record_job_attempt(conn, sc, "tag", increment=False, reason=msg),
                    )
                )
                return _detail(conn, sc) or {}
            continue

    return _detail(conn, sc) or {}


def _retry_enqueue(
    conn: sqlite3.Connection,
    sc: str,
    capabilities: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], int]:
    """Atomically validate & claim a retry job lease in SQLite before running work."""
    now = int(time.time())
    _reclaim_expired_leases(conn, sc)
    row = conn.execute("SELECT * FROM item WHERE shortcode = ?", (sc,)).fetchone()
    if row is None:
        return {"error": "Reel not found in library.", "code": "not_found"}, 4

    existing_lease = _get_live_lease(conn, sc)
    if existing_lease is not None:
        return {
            "retry_started": False,
            "already_running": True,
            "stage": existing_lease["stage"],
            "message": f"Processing is already running (stage: {existing_lease['stage']}).",
            "item": _detail(conn, sc, capabilities=capabilities),
        }, 0

    env = _probe_env()
    plan = _plan_next_stage(row, env, capabilities)

    if plan["stage"] is None:
        _with_retry(
            lambda: conn.execute(
                "UPDATE item SET processing_stage = 'completed', fail_stage = NULL, fail_reason = NULL WHERE shortcode = ?",
                (sc,),
            )
        )
        return {
            "retry_started": False,
            "already_completed": True,
            "message": plan["next_action"],
            "item": _detail(conn, sc, capabilities=capabilities),
        }, 0

    stage = plan["stage"]

    if plan["blocked"]:
        def _persist_dep_block() -> int:
            attempt_no = _record_job_attempt(conn, sc, stage, increment=False, reason=plan["reason"])
            conn.execute(
                """UPDATE item SET
                     processing_stage = 'dependency_unavailable',
                     fail_stage = ?,
                     fail_reason = ?,
                     media_note = CASE WHEN ? = 'enrich' THEN ? ELSE media_note END
                   WHERE shortcode = ?""",
                (stage, plan["reason"], stage, plan["reason"], sc),
            )
            _upsert_worker(conn, doing=None, problems={stage: plan["reason"]})
            return attempt_no

        _with_retry(_persist_dep_block)
        return {
            "retry_started": False,
            "blocked_dependency": True,
            "stage": stage,
            "missing_dependency": plan["missing_dependency"],
            "error": plan["reason"],
            "code": "dependency_unavailable",
            "message": plan["reason"],
            "item": _detail(conn, sc, capabilities=capabilities),
        }, 0

    def _claim() -> tuple[bool, int]:
        conn.execute("BEGIN IMMEDIATE")
        try:
            live = conn.execute(
                "SELECT 1 FROM job_lease WHERE shortcode = ? AND expires_at > ?",
                (sc, now),
            ).fetchone()
            if live:
                conn.execute("ROLLBACK")
                return False, 0
            conn.execute(
                """INSERT OR REPLACE INTO job_lease (shortcode, stage, worker, expires_at)
                   VALUES (?, ?, ?, ?)""",
                (sc, stage, _WORKER_NAME, now + _LEASE_SECONDS),
            )
            attempt_no = _record_job_attempt(conn, sc, stage, increment=True, reason=f"Retrying stage: {stage}")
            conn.execute(
                "UPDATE item SET processing_stage = 'retrying', fail_stage = ?, fail_reason = NULL WHERE shortcode = ?",
                (stage, sc),
            )
            _upsert_worker(conn, doing=f"{sc}:{stage}")
            conn.execute("COMMIT")
            return True, attempt_no
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise

    claimed, attempt_no = _with_retry(_claim)
    if not claimed:
        return {
            "retry_started": False,
            "already_running": True,
            "message": "Processing job is already running for this reel.",
            "item": _detail(conn, sc, capabilities=capabilities),
        }, 0

    return {
        "retry_started": True,
        "stage": stage,
        "attempt": attempt_no,
        "next_action": plan["next_action"],
        "message": f"Retry #{attempt_no} started — {plan['next_action']}.",
        "item": _detail(conn, sc, capabilities=capabilities),
    }, 0


def _retry_run(conn: sqlite3.Connection, sc: str, from_stage: str | None = None) -> dict[str, Any]:
    try:
        return _execute_remaining_runnable_stages(conn, sc, initial_upload=False, from_stage=from_stage)
    finally:
        def _release() -> None:
            conn.execute("DELETE FROM job_lease WHERE shortcode = ?", (sc,))
            _upsert_worker(conn, doing=None)

        try:
            _with_retry(_release)
        except Exception:
            pass


def _classify_invalid_input(raw: str) -> tuple[str, str]:
    text = raw.strip()
    if not text:
        return "invalid_url", "Please paste an Instagram Reel or post URL."
    m = _ANY_URL_RE.search(text)
    if m:
        url = m.group(0).lower()
        if "instagram.com" in url or "instagr.am" in url:
            return (
                "unsupported_url",
                "Unsupported Instagram link. Use a Reel or post link such as instagram.com/reel/..., "
                "instagram.com/p/..., or instagr.am/reel/...",
            )
        return (
            "unsupported_url",
            "Only Instagram Reel and post URLs are supported (instagram.com or instagr.am).",
        )
    return (
        "invalid_url",
        "That does not contain a valid Instagram Reel URL.",
    )


def _run_op(payload: dict[str, Any]) -> None:
    op = payload.get("op")
    read_only = op in {"env", "list", "facets"}
    conn = _conn(write=not read_only)
    try:
        if op == "env":
            _emit(_probe_env())
            return

        if op == "list":
            q = (payload.get("q") or "").strip().lower()
            tag_filter = (payload.get("tag") or "").strip()
            col_filter = (payload.get("collection") or "").strip()
            state_filter = (payload.get("state") or "").strip()
            rows = conn.execute(
                """SELECT item.*, ui.saved_at AS my_saved_at
                   FROM item JOIN user_item ui ON ui.shortcode = item.shortcode AND ui.user_id = ?
                   ORDER BY ui.saved_at IS NULL, ui.saved_at DESC""",
                (LOCAL,),
            ).fetchall()
            items = [_row_to_summary(conn, r) for r in rows]
            if q:
                items = [
                    it
                    for it in items
                    if q in (it["caption"] or "").lower()
                    or q in (it["author"] or "").lower()
                    or q in (it["title"] or "").lower()
                    or q in it["shortcode"].lower()
                    or q in (it["summary"] or "").lower()
                    or any(q in t.lower() for t in it["user_tags"])
                    or any(q in c.lower() for c in it["collections"])
                ]
            if tag_filter:
                items = [
                    it
                    for it in items
                    if tag_filter == it["primary_tag"] or tag_filter in it["user_tags"]
                ]
            if col_filter:
                items = [it for it in items if col_filter in it["collections"]]
            if state_filter:
                items = [it for it in items if it["processing_stage"] == state_filter]
            _emit({"items": items, "total": len(items)})
            return

        if op == "add":
            raw = str(payload.get("url") or "")
            if not raw.strip():
                code, msg = _classify_invalid_input(raw)
                _emit({"error": msg, "code": code}, 2)
                return

            def _do_add() -> tuple[str, bool]:
                return add_link(conn, raw, user_id=LOCAL)

            try:
                sc, added = _with_retry(_do_add)
            except NotALink:
                code, msg = _classify_invalid_input(raw)
                _emit({"error": msg, "code": code}, 2)
                return

            if added:
                title_hint = str(payload.get("title") or "").strip()

                def _init_added() -> None:
                    conn.execute(
                        "UPDATE item SET processing_stage = 'queued' WHERE shortcode = ?",
                        (sc,),
                    )
                    if title_hint and extract(title_hint) != sc:
                        conn.execute(
                            "UPDATE item SET caption = COALESCE(caption, ?) WHERE shortcode = ?",
                            (title_hint, sc),
                        )
                    _recompute_entities(conn, sc)

                _with_retry(_init_added)

            detail = _detail(conn, sc, include_env=False)
            _emit({"shortcode": sc, "added": added, "item": detail})
            return

        if op == "retry_enqueue":
            sc = str(payload["shortcode"])
            caps = payload.get("capabilities") if isinstance(payload.get("capabilities"), dict) else None
            out, code = _retry_enqueue(conn, sc, capabilities=caps)
            _emit(out, code)
            return

        if op == "plan_stage":
            sc = str(payload["shortcode"])
            caps = payload.get("capabilities") if isinstance(payload.get("capabilities"), dict) else None
            row = conn.execute("SELECT * FROM item WHERE shortcode = ?", (sc,)).fetchone()
            if row is None:
                _emit({"error": "Reel not found in library.", "code": "not_found"}, 4)
                return
            env = _probe_env()
            plan = _plan_next_stage(row, env, caps)
            obs = _parse_observations(row["ocr_observations"])
            _emit({
                "plan": plan,
                "env": env,
                "inputs": {
                    "shortcode": sc,
                    "media_path": row["media_path"],
                    "audio_path": row["audio_path"],
                    "caption": row["caption"],
                    "transcript": row["transcript"],
                    "ocr_text": row["ocr_text"],
                    "raw_observations": obs,
                    "ollama_models": env.get("ollama_models") or [],
                },
            })
            return

        if op == "run_single_stage":
            sc = str(payload["shortcode"])
            stage = str(payload["stage"])
            row = conn.execute("SELECT * FROM item WHERE shortcode = ?", (sc,)).fetchone()
            if row is None:
                _emit({"error": "Reel not found in library.", "code": "not_found"}, 4)
                return
            _with_retry(lambda: _upsert_worker(conn, doing=f"{sc}:{stage}"))
            if stage == "enrich":
                _with_retry(lambda: conn.execute("UPDATE item SET processing_stage = 'downloading' WHERE shortcode = ?", (sc,)))
                try:
                    from app.enrich.worker import enrich

                    enrich(conn, MEDIA_DIR, with_media=True, retry_failed=True, shortcodes=[sc], delay=0)
                    after = conn.execute("SELECT media_path, media_note, fail_reason FROM item WHERE shortcode = ?", (sc,)).fetchone()
                    if not after or not _file_exists(after["media_path"]):
                        reason = (after["media_note"] or after["fail_reason"] or "Instagram blocked media download. Upload the MP4 video manually below.") if after else "Media retrieval failed."
                        _with_retry(
                            lambda: (
                                conn.execute(
                                    "UPDATE item SET state = 'failed', processing_stage = 'media_unavailable', fail_stage = 'fetch', fail_reason = ?, media_note = ? WHERE shortcode = ?",
                                    (reason, reason, sc),
                                ),
                                _record_job_attempt(conn, sc, "enrich", increment=False, reason=reason),
                            )
                        )
                        _emit({"ok": False, "stage": "enrich", "processing_stage": "media_unavailable", "error": reason})
                        return
                    _emit({"ok": True, "stage": "enrich", "media_path": after["media_path"]})
                    return
                except Exception as exc:
                    msg = f"Download failed ({type(exc).__name__}): {str(exc)[:180]}"
                    _with_retry(
                        lambda: (
                            conn.execute(
                                "UPDATE item SET state = 'failed', processing_stage = 'media_unavailable', fail_stage = 'fetch', fail_reason = ?, media_note = ? WHERE shortcode = ?",
                                (msg, msg, sc),
                            ),
                            _record_job_attempt(conn, sc, "enrich", increment=False, reason=msg),
                        )
                    )
                    _emit({"ok": False, "stage": "enrich", "processing_stage": "media_unavailable", "error": msg})
                    return
            if stage == "audio":
                ok, err = _extract_audio_and_thumb(conn, sc, row["media_path"])
                if not ok:
                    msg = err or "Audio extraction failed."
                    _with_retry(
                        lambda: (
                            conn.execute("UPDATE item SET processing_stage = 'failed', fail_stage = 'audio', fail_reason = ? WHERE shortcode = ?", (msg, sc)),
                            _record_job_attempt(conn, sc, "audio", increment=False, reason=msg),
                        )
                    )
                _emit({"ok": ok, "stage": "audio", "error": err})
                return
            if stage == "frames":
                ok, err = _extract_frames(conn, sc, row["media_path"])
                if not ok:
                    msg = err or "Frame extraction failed."
                    _with_retry(
                        lambda: (
                            conn.execute("UPDATE item SET processing_stage = 'failed', fail_stage = 'frames', fail_reason = ? WHERE shortcode = ?", (msg, sc)),
                            _record_job_attempt(conn, sc, "frames", increment=False, reason=msg),
                        )
                    )
                _emit({"ok": ok, "stage": "frames", "error": err})
                return
            _emit({"ok": False, "error": f"Unsupported python stage: {stage}"}, 2)
            return

        if op == "set_stage":
            sc = str(payload["shortcode"])
            ps = str(payload["processing_stage"])
            fail_stage = payload.get("fail_stage")
            fail_reason = payload.get("fail_reason")
            stage = payload.get("stage")
            record_attempt = bool(payload.get("record_attempt"))

            def _upd() -> None:
                conn.execute(
                    """UPDATE item SET
                         processing_stage = ?,
                         fail_stage = ?,
                         fail_reason = ?
                       WHERE shortcode = ?""",
                    (ps, fail_stage, fail_reason, sc),
                )
                if record_attempt and stage:
                    _record_job_attempt(conn, sc, str(stage), increment=False, reason=fail_reason)

            _with_retry(_upd)
            _emit({"ok": True})
            return

        if op == "save_asr":
            sc = str(payload["shortcode"])
            transcript = str(payload.get("transcript") or "")
            segments = payload.get("segments") if isinstance(payload.get("segments"), list) else []
            language = str(payload.get("language") or "unknown")
            model = str(payload.get("model") or "whisper")

            def _save() -> None:
                conn.execute(
                    """UPDATE item SET
                         transcript = ?,
                         transcript_segments = ?,
                         asr_language = ?,
                         asr_profile = ?,
                         fail_stage = CASE WHEN fail_stage = 'asr' THEN NULL ELSE fail_stage END,
                         fail_reason = CASE WHEN fail_stage = 'asr' THEN NULL ELSE fail_reason END
                       WHERE shortcode = ?""",
                    (transcript, json.dumps(segments, ensure_ascii=False), language, model, sc),
                )
                _recompute_entities(conn, sc)

            _with_retry(_save)
            _emit({"ok": True, "item": _detail(conn, sc)})
            return

        if op == "save_ocr":
            sc = str(payload["shortcode"])
            ocr_text = str(payload.get("ocr_text") or "")
            observations = payload.get("observations") if isinstance(payload.get("observations"), list) else []
            engine = str(payload.get("engine") or "tesseract.js")

            def _save() -> None:
                conn.execute(
                    """UPDATE item SET
                         ocr_text = ?,
                         ocr_observations = ?,
                         ocr_profile = ?,
                         fail_stage = CASE WHEN fail_stage = 'ocr' THEN NULL ELSE fail_stage END,
                         fail_reason = CASE WHEN fail_stage = 'ocr' THEN NULL ELSE fail_reason END
                       WHERE shortcode = ?""",
                    (ocr_text, json.dumps(observations, ensure_ascii=False), engine, sc),
                )
                _recompute_entities(conn, sc)

            _with_retry(_save)
            _emit({"ok": True, "item": _detail(conn, sc)})
            return

        if op == "save_summary":
            sc = str(payload["shortcode"])
            summary = str(payload.get("summary") or "")
            analysis = payload.get("analysis") if isinstance(payload.get("analysis"), dict) else {}
            keywords = payload.get("keywords") if isinstance(payload.get("keywords"), list) else []
            primary_tag = payload.get("primary_tag")
            provider = str(payload.get("provider") or "transformers.js")

            def _save() -> None:
                conn.execute(
                    """UPDATE item SET
                         summary = ?,
                         analysis_json = ?,
                         keywords = ?,
                         primary_tag = COALESCE(?, primary_tag),
                         tag_profile = ?,
                         fail_stage = CASE WHEN fail_stage = 'tag' THEN NULL ELSE fail_stage END,
                         fail_reason = CASE WHEN fail_stage = 'tag' THEN NULL ELSE fail_reason END
                       WHERE shortcode = ?""",
                    (
                        summary,
                        json.dumps(analysis, ensure_ascii=False),
                        json.dumps(keywords, ensure_ascii=False),
                        primary_tag,
                        provider,
                        sc,
                    ),
                )
                _recompute_entities(conn, sc)

            _with_retry(_save)
            _emit({"ok": True, "item": _detail(conn, sc)})
            return

        if op == "mark_completed":
            sc = str(payload["shortcode"])
            _with_retry(
                lambda: conn.execute(
                    "UPDATE item SET processing_stage = 'completed', fail_stage = NULL, fail_reason = NULL WHERE shortcode = ?",
                    (sc,),
                )
            )
            _emit({"ok": True, "item": _detail(conn, sc)})
            return

        if op == "release_lease":
            sc = str(payload["shortcode"])
            def _rel() -> None:
                conn.execute("DELETE FROM job_lease WHERE shortcode = ?", (sc,))
                _upsert_worker(conn, doing=None)
            _with_retry(_rel)
            _emit({"ok": True})
            return

        if op == "extract_upload_media":
            sc = str(payload["shortcode"])
            media_rel = str(payload["media_rel"])
            dest = MEDIA_DIR / media_rel
            if not dest.is_file():
                _emit({"error": f"Uploaded file missing: {media_rel}", "code": "not_found"}, 4)
                return
            audio_ok, audio_err = _extract_audio_and_thumb(conn, sc, media_rel)
            if not audio_ok and audio_err:
                _with_retry(lambda: _record_job_attempt(conn, sc, "audio", increment=False, reason=audio_err))
            frames_ok, frames_err = _extract_frames(conn, sc, media_rel)
            if not frames_ok and frames_err:
                _with_retry(lambda: _record_job_attempt(conn, sc, "frames", increment=False, reason=frames_err))
            _emit(_detail(conn, sc) or {})
            return

        if op == "retry_run":
            sc = str(payload["shortcode"])
            from_stage = payload.get("stage")
            _emit(_retry_run(conn, sc, from_stage=str(from_stage) if from_stage else None))
            return

        if op == "fetch":
            sc = str(payload["shortcode"])
            # Initial ingest shares the exact same lease & stage-aware runner.
            out, code = _retry_enqueue(conn, sc)
            if code != 0:
                _emit(out, code)
                return
            if not out.get("retry_started"):
                _emit(out.get("item") or out)
                return
            _emit(_retry_run(conn, sc, from_stage=out.get("stage")))
            return

        if op == "detail":
            sc = str(payload["shortcode"])
            caps = payload.get("capabilities") if isinstance(payload.get("capabilities"), dict) else None
            d = _detail(conn, sc, capabilities=caps)
            if d is None:
                _emit({"error": "Reel not found in library.", "code": "not_found"}, 4)
                return
            _emit(d)
            return

        if op == "progress":
            sc = str(payload["shortcode"])
            caps = payload.get("capabilities") if isinstance(payload.get("capabilities"), dict) else None
            p = _progress(conn, sc, capabilities=caps)
            if p is None:
                _emit({"error": "Reel not found in library.", "code": "not_found"}, 4)
                return
            _emit(p)
            return

        if op == "process_media":
            sc = str(payload["shortcode"])
            media_rel = str(payload["media_rel"])
            _emit(_process_uploaded_media(conn, sc, media_rel))
            return

        if op == "update_meta":
            sc = str(payload["shortcode"])
            if not conn.execute(
                "SELECT 1 FROM user_item WHERE user_id = ? AND shortcode = ?", (LOCAL, sc)
            ).fetchone():
                _emit({"error": "Reel not found in library.", "code": "not_found"}, 4)
                return
            caption = payload.get("caption")
            author = payload.get("author")
            author_name = payload.get("author_name")

            def _save_meta() -> None:
                conn.execute(
                    """UPDATE item SET
                         caption = COALESCE(?, caption),
                         author = COALESCE(?, author),
                         author_name = COALESCE(?, author_name)
                       WHERE shortcode = ?""",
                    (caption, author, author_name, sc),
                )
                _recompute_entities(conn, sc)

            _with_retry(_save_meta)
            _emit(_detail(conn, sc) or {})
            return

        if op == "add_tag":
            sc = str(payload["shortcode"])
            name = " ".join(str(payload.get("name") or "").split())[:64]
            if not name:
                _emit({"error": "Tag name is required.", "code": "invalid_input"}, 2)
                return

            def _save_tag() -> None:
                conn.execute("INSERT OR IGNORE INTO tag (name, kind) VALUES (?, 'user')", (name,))
                tag_id = conn.execute("SELECT id FROM tag WHERE name = ?", (name,)).fetchone()[0]
                conn.execute(
                    "INSERT OR IGNORE INTO item_user_tag (user_id, shortcode, tag_id, created_at) VALUES (?, ?, ?, ?)",
                    (LOCAL, sc, tag_id, int(time.time())),
                )

            _with_retry(_save_tag)
            _emit(_detail(conn, sc) or {})
            return

        if op == "remove_tag":
            sc = str(payload["shortcode"])
            name = str(payload.get("name") or "")

            def _del_tag() -> None:
                row = conn.execute("SELECT id FROM tag WHERE name = ? COLLATE NOCASE", (name,)).fetchone()
                if row:
                    conn.execute(
                        "DELETE FROM item_user_tag WHERE user_id = ? AND shortcode = ? AND tag_id = ?",
                        (LOCAL, sc, row[0]),
                    )

            _with_retry(_del_tag)
            _emit(_detail(conn, sc) or {})
            return

        if op == "add_collection":
            sc = str(payload["shortcode"])
            name = " ".join(str(payload.get("name") or "").split())[:80]
            if not name:
                _emit({"error": "Collection name is required.", "code": "invalid_input"}, 2)
                return
            _with_retry(
                lambda: conn.execute(
                    "INSERT OR IGNORE INTO collection (user_id, shortcode, name) VALUES (?, ?, ?)",
                    (LOCAL, sc, name),
                )
            )
            _emit(_detail(conn, sc) or {})
            return

        if op == "remove_collection":
            sc = str(payload["shortcode"])
            name = str(payload.get("name") or "")
            _with_retry(
                lambda: conn.execute(
                    "DELETE FROM collection WHERE user_id = ? AND shortcode = ? AND name = ?",
                    (LOCAL, sc, name),
                )
            )
            _emit(_detail(conn, sc) or {})
            return

        if op == "facets":
            tags = [
                {"name": r[0], "count": r[1]}
                for r in conn.execute(
                    """SELECT tag.name, COUNT(*) FROM item_user_tag iut
                       JOIN tag ON tag.id = iut.tag_id
                       WHERE iut.user_id = ?
                       GROUP BY tag.name ORDER BY COUNT(*) DESC, tag.name""",
                    (LOCAL,),
                )
            ]
            cols = [
                {"name": r[0], "count": r[1]}
                for r in conn.execute(
                    """SELECT name, COUNT(*) FROM collection
                       WHERE user_id = ?
                       GROUP BY name ORDER BY COUNT(*) DESC, name""",
                    (LOCAL,),
                )
            ]
            _emit({"tags": tags, "collections": cols})
            return

        if op == "delete":
            sc = str(payload["shortcode"])
            from app.library import delete_files, remove

            removed = _with_retry(lambda: remove(conn, LOCAL, sc))
            if removed:
                delete_files(MEDIA_DIR, removed.files)
                frames_dir = MEDIA_DIR / shard(sc) / f"{sc}_frames"
                if frames_dir.exists():
                    shutil.rmtree(frames_dir, ignore_errors=True)
                audio_file = MEDIA_DIR / shard(sc) / f"{sc}.wav"
                audio_file.unlink(missing_ok=True)
                # Remove orphan canonical entities that no longer appear in any reel
                _with_retry(
                    lambda: conn.execute(
                        """DELETE FROM entities
                           WHERE id NOT IN (SELECT DISTINCT entity_id FROM entity_mentions)
                             AND id NOT IN (SELECT DISTINCT merged_into FROM entities WHERE merged_into IS NOT NULL)"""
                    )
                )
            _emit({"deleted": bool(removed), "shortcode": sc})
            return

        # ------------------------------------------------------------------
        # Stage 2: Resource Discovery Intelligence ops
        # ------------------------------------------------------------------
        if op == "get_discovery_input":
            sc = str(payload["shortcode"])
            row = conn.execute("SELECT * FROM item WHERE shortcode = ?", (sc,)).fetchone()
            if row is None:
                _emit({"error": "Reel not found in library.", "code": "not_found"}, 4)
                return
            _emit({
                "shortcode": sc,
                "permalink": row["permalink"],
                "author": row["author"],
                "author_name": row["author_name"],
                "caption": row["caption"],
                "transcript": row["transcript"],
                "segments": json.loads(row["transcript_segments"] or "[]"),
                "ocr_text": row["ocr_text"],
                "ocr_observations": _parse_observations(row["ocr_observations"]),
                "summary": row["summary"],
                "hashtags": json.loads(row["clean_hashtags"] or "[]"),
                "keywords": json.loads(row["keywords"] or "[]"),
                "analysis": json.loads(row["analysis_json"] or "null"),
                "existing_entities": json.loads(row["entities_json"] or "null"),
                "resource_discovery_status": row["resource_discovery_status"] or "pending",
                "resource_discovery_hash": row["resource_discovery_hash"],
            })
            return

        if op == "set_resource_discovery_status":
            sc = str(payload["shortcode"])
            st = str(payload.get("status") or "pending")
            if st not in _VALID_DISCOVERY_STATUS:
                _emit({"error": f"Invalid discovery status: {st}", "code": "invalid_input"}, 2)
                return
            reason = payload.get("reason")
            def _set_rd() -> None:
                conn.execute(
                    "UPDATE item SET resource_discovery_status = ? WHERE shortcode = ?",
                    (st, sc),
                )
                if st in ("running", "failed", "partial", "completed"):
                    _record_job_attempt(
                        conn,
                        sc,
                        "resource_discovery",
                        increment=(st == "running"),
                        reason=str(reason)[:240] if reason else f"Resource discovery: {st}",
                    )
            _with_retry(_set_rd)
            _emit({"ok": True, "shortcode": sc, "status": st})
            return

        if op == "save_resource_discovery":
            sc = str(payload["shortcode"])
            st = str(payload.get("status") or "completed")
            if st not in _VALID_DISCOVERY_STATUS:
                st = "completed"
            input_hash = str(payload.get("input_hash") or "")
            entities_in = payload.get("entities") if isinstance(payload.get("entities"), list) else []
            pages_in = payload.get("source_pages") if isinstance(payload.get("source_pages"), list) else []
            candidates_in = payload.get("candidates") if isinstance(payload.get("candidates"), list) else []
            warnings = payload.get("warnings") if isinstance(payload.get("warnings"), list) else []
            now = int(time.time())

            def _persist() -> dict[str, int]:
                # Keep user-rejected mention entity IDs so re-running never resurrects rejected rows
                rejected_rows = conn.execute(
                    "SELECT entity_id FROM entity_mentions WHERE shortcode = ? AND status = 'rejected'",
                    (sc,),
                ).fetchall()
                rejected_ids = {int(r[0]) for r in rejected_rows}

                # Refresh automatic evidence, source_pages, and unconfirmed candidates for this reel
                conn.execute("DELETE FROM evidence WHERE shortcode = ?", (sc,))
                conn.execute("DELETE FROM source_pages WHERE shortcode = ?", (sc,))
                conn.execute(
                    "DELETE FROM resource_candidates WHERE shortcode = ? AND identification_status = 'candidate'",
                    (sc,),
                )

                key_to_entity_id: dict[str, int] = {}
                mentions_written = 0

                for ent in entities_in:
                    if not isinstance(ent, dict):
                        continue
                    ckey = str(ent.get("canonical_key") or "").strip()
                    name = str(ent.get("name") or "").strip()[:160]
                    if not ckey or not name:
                        continue
                    category = str(ent.get("category") or "Other")
                    if category not in _VALID_CATEGORIES:
                        category = "Other"
                    etype = str(ent.get("entity_type") or "other")[:48]
                    domain = str(ent["domain"]).strip()[:160] if ent.get("domain") else None
                    curl = str(ent["canonical_url"]).strip()[:400] if ent.get("canonical_url") else None
                    desc = str(ent["description"]).strip()[:400] if ent.get("description") else None
                    dtype = str(ent.get("discovery_type") or "explicit_mention")
                    dmethod = str(ent.get("discovery_method") or "deterministic")[:80]
                    conf = max(0.0, min(1.0, float(ent.get("confidence") or 0.5)))
                    is_concept = 1 if ent.get("is_concept") else 0
                    vstat = str(ent.get("verification_status") or "unverified")
                    if vstat not in _VALID_VERIFICATION:
                        vstat = "unverified"

                    existing = conn.execute(
                        "SELECT id, merged_into, verification_status, domain, canonical_url, description, confidence FROM entities WHERE canonical_key = ?",
                        (ckey,),
                    ).fetchone()
                    if existing:
                        ent_id = int(existing["merged_into"] or existing["id"])
                        # Never overwrite user-verified/rejected status or user-edited metadata
                        conn.execute(
                            """UPDATE entities SET
                                 domain = COALESCE(domain, ?),
                                 canonical_url = COALESCE(canonical_url, ?),
                                 description = COALESCE(description, ?),
                                 confidence = MAX(confidence, ?),
                                 updated_at = ?
                               WHERE id = ?""",
                            (domain, curl, desc, conf, now, ent_id),
                        )
                    else:
                        cur = conn.execute(
                            """INSERT INTO entities (
                                 canonical_key, name, category, entity_type, domain, canonical_url,
                                 description, discovery_method, confidence, verification_status,
                                 is_concept, created_at, updated_at
                               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                            (ckey, name, category, etype, domain, curl, desc, dmethod, conf, vstat, is_concept, now, now),
                        )
                        ent_id = int(cur.lastrowid)

                    key_to_entity_id[ckey] = ent_id
                    mention_status = "rejected" if ent_id in rejected_ids else "active"
                    conn.execute(
                        """INSERT INTO entity_mentions (entity_id, shortcode, discovery_type, confidence, status, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?)
                           ON CONFLICT(entity_id, shortcode) DO UPDATE SET
                             discovery_type = excluded.discovery_type,
                             confidence = MAX(entity_mentions.confidence, excluded.confidence),
                             updated_at = excluded.updated_at""",
                        (ent_id, sc, dtype, conf, mention_status, now, now),
                    )
                    mrow = conn.execute(
                        "SELECT id FROM entity_mentions WHERE entity_id = ? AND shortcode = ?",
                        (ent_id, sc),
                    ).fetchone()
                    mention_id = int(mrow[0])
                    mentions_written += 1

                    for ev in (ent.get("evidence") or []):
                        if not isinstance(ev, dict):
                            continue
                        excerpt = str(ev.get("excerpt") or "").strip()[:320]
                        if not excerpt:
                            continue
                        conn.execute(
                            """INSERT INTO evidence (mention_id, entity_id, shortcode, source_type, excerpt, url, domain, at_ms, frame_path, metadata_json, created_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                            (
                                mention_id,
                                ent_id,
                                sc,
                                str(ev.get("source_type") or "caption")[:24],
                                excerpt,
                                str(ev["url"])[:400] if ev.get("url") else None,
                                str(ev["domain"])[:160] if ev.get("domain") else None,
                                int(ev["at_ms"]) if ev.get("at_ms") is not None else None,
                                str(ev["frame_path"])[:260] if ev.get("frame_path") else None,
                                str(ev["metadata_json"]) if ev.get("metadata_json") else None,
                                now,
                            ),
                        )

                pages_written = 0
                for pg in pages_in:
                    if not isinstance(pg, dict):
                        continue
                    orig_u = str(pg.get("original_url") or "").strip()
                    norm_u = str(pg.get("normalized_url") or "").strip()
                    dom = str(pg.get("domain") or "").strip()
                    if not norm_u or not dom:
                        continue
                    ent_id = key_to_entity_id.get(str(pg.get("entity_canonical_key") or ""))
                    conn.execute(
                        """INSERT INTO source_pages (entity_id, shortcode, original_url, normalized_url, domain, host_platform, page_kind, tracking_removed, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                           ON CONFLICT(shortcode, normalized_url) DO UPDATE SET
                             entity_id = COALESCE(excluded.entity_id, source_pages.entity_id),
                             original_url = excluded.original_url,
                             tracking_removed = excluded.tracking_removed""",
                        (
                            ent_id,
                            sc,
                            orig_u[:500],
                            norm_u[:500],
                            dom[:160],
                            str(pg["host_platform"])[:80] if pg.get("host_platform") else None,
                            str(pg.get("page_kind") or "other")[:24],
                            int(pg.get("tracking_removed") or 0),
                            now,
                        ),
                    )
                    pages_written += 1

                cands_written = 0
                for c in candidates_in:
                    if not isinstance(c, dict):
                        continue
                    cname = str(c.get("candidate_name") or "").strip()[:160]
                    fdesc = str(c.get("functionality_description") or "").strip()[:400]
                    if not cname or not fdesc:
                        continue
                    ent_id = key_to_entity_id.get(str(c.get("entity_canonical_key") or ""))
                    # Avoid duplicating a candidate the user already confirmed or rejected
                    existing_user = conn.execute(
                        "SELECT 1 FROM resource_candidates WHERE shortcode = ? AND functionality_description = ? AND identification_status != 'candidate'",
                        (sc, fdesc),
                    ).fetchone()
                    if existing_user:
                        continue
                    conn.execute(
                        """INSERT INTO resource_candidates (
                             shortcode, entity_id, candidate_name, possible_type, functionality_description,
                             search_hypotheses_json, supporting_transcript, supporting_ocr,
                             discovery_method, confidence, identification_status, verification_status,
                             at_ms, frame_path, created_at, updated_at
                           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'candidate', 'unverified', ?, ?, ?, ?)""",
                        (
                            sc,
                            ent_id,
                            cname,
                            str(c.get("possible_type") or "Software")[:32],
                            fdesc,
                            json.dumps(c.get("search_hypotheses") or [], ensure_ascii=False),
                            str(c["supporting_transcript"])[:400] if c.get("supporting_transcript") else None,
                            str(c["supporting_ocr"])[:300] if c.get("supporting_ocr") else None,
                            str(c.get("discovery_method") or "contextual_candidate")[:40],
                            max(0.0, min(1.0, float(c.get("confidence") or 0.45))),
                            int(c["at_ms"]) if c.get("at_ms") is not None else None,
                            str(c["frame_path"])[:260] if c.get("frame_path") else None,
                            now,
                            now,
                        ),
                    )
                    cands_written += 1

                conn.execute(
                    "UPDATE item SET resource_discovery_status = ?, resource_discovery_hash = ? WHERE shortcode = ?",
                    (st, input_hash, sc),
                )
                reason_txt = "; ".join(str(w) for w in warnings[:3]) if warnings else f"Discovered {mentions_written} resource(s), {pages_written} URL(s), {cands_written} candidate(s)"
                _record_job_attempt(conn, sc, "resource_discovery", increment=False, reason=reason_txt[:240])
                return {"entities": mentions_written, "source_pages": pages_written, "candidates": cands_written}

            stats = _with_retry(_persist)
            _emit({"ok": True, "shortcode": sc, "status": st, **stats})
            return

        if op == "get_reel_resources":
            sc = str(payload["shortcode"])
            item_row = conn.execute(
                "SELECT shortcode, resource_discovery_status, resource_discovery_hash FROM item WHERE shortcode = ?",
                (sc,),
            ).fetchone()
            if not item_row:
                _emit({"error": "Reel not found in library.", "code": "not_found"}, 4)
                return

            mention_rows = conn.execute(
                """SELECT em.id AS mention_id, em.discovery_type, em.confidence AS mention_confidence, em.status AS mention_status,
                          e.id AS entity_id, e.canonical_key, e.name, e.category, e.entity_type,
                          e.domain, e.canonical_url, e.description, e.discovery_method,
                          e.confidence, e.verification_status, e.is_concept, e.notes,
                          (SELECT COUNT(*) FROM entity_mentions m2 WHERE m2.entity_id = e.id AND m2.status = 'active') AS reel_count
                   FROM entity_mentions em
                   JOIN entities e ON e.id = em.entity_id
                   WHERE em.shortcode = ? AND e.merged_into IS NULL
                   ORDER BY em.confidence DESC, e.name ASC""",
                (sc,),
            ).fetchall()

            ev_rows = conn.execute(
                "SELECT id, mention_id, entity_id, source_type, excerpt, url, domain, at_ms, frame_path FROM evidence WHERE shortcode = ? ORDER BY at_ms IS NULL, at_ms ASC, id ASC",
                (sc,),
            ).fetchall()
            ev_by_entity: dict[int, list[dict[str, Any]]] = {}
            for ev in ev_rows:
                ev_by_entity.setdefault(int(ev["entity_id"]), []).append({
                    "id": int(ev["id"]),
                    "source_type": ev["source_type"],
                    "excerpt": ev["excerpt"],
                    "url": ev["url"],
                    "domain": ev["domain"],
                    "at_ms": ev["at_ms"],
                    "frame": f"/media/{ev['frame_path']}" if _file_exists(ev["frame_path"]) else None,
                })

            page_rows = conn.execute(
                "SELECT id, entity_id, original_url, normalized_url, domain, host_platform, page_kind, tracking_removed FROM source_pages WHERE shortcode = ? ORDER BY id ASC",
                (sc,),
            ).fetchall()
            source_pages = [
                {
                    "id": int(p["id"]),
                    "entity_id": p["entity_id"],
                    "original_url": p["original_url"],
                    "normalized_url": p["normalized_url"],
                    "domain": p["domain"],
                    "host_platform": p["host_platform"],
                    "page_kind": p["page_kind"],
                    "tracking_removed": int(p["tracking_removed"] or 0),
                }
                for p in page_rows
            ]

            cand_rows = conn.execute(
                "SELECT * FROM resource_candidates WHERE shortcode = ? ORDER BY confidence DESC, id ASC",
                (sc,),
            ).fetchall()
            candidates = [
                {
                    "id": int(c["id"]),
                    "entity_id": c["entity_id"],
                    "candidate_name": c["candidate_name"],
                    "possible_type": c["possible_type"],
                    "functionality_description": c["functionality_description"],
                    "search_hypotheses": json.loads(c["search_hypotheses_json"] or "[]"),
                    "supporting_transcript": c["supporting_transcript"],
                    "supporting_ocr": c["supporting_ocr"],
                    "discovery_method": c["discovery_method"],
                    "confidence": float(c["confidence"] or 0),
                    "identification_status": c["identification_status"],
                    "verification_status": c["verification_status"],
                    "at_ms": c["at_ms"],
                    "frame": f"/media/{c['frame_path']}" if _file_exists(c["frame_path"]) else None,
                }
                for c in cand_rows
            ]

            items = []
            for m in mention_rows:
                eid = int(m["entity_id"])
                items.append({
                    "id": eid,
                    "mention_id": int(m["mention_id"]),
                    "canonical_key": m["canonical_key"],
                    "name": m["name"],
                    "category": m["category"],
                    "entity_type": m["entity_type"],
                    "domain": m["domain"],
                    "canonical_url": m["canonical_url"],
                    "description": m["description"],
                    "discovery_type": m["discovery_type"],
                    "discovery_method": m["discovery_method"],
                    "confidence": float(m["mention_confidence"] or m["confidence"] or 0),
                    "verification_status": m["verification_status"],
                    "mention_status": m["mention_status"],
                    "is_concept": bool(m["is_concept"]),
                    "notes": m["notes"],
                    "reel_count": int(m["reel_count"] or 0),
                    "evidence": ev_by_entity.get(eid, []),
                })

            _emit({
                "shortcode": sc,
                "status": item_row["resource_discovery_status"] or "pending",
                "resources": items,
                "candidates": candidates,
                "source_pages": source_pages,
            })
            return

        if op == "list_resources":
            q = (payload.get("q") or "").strip().lower()
            category = (payload.get("category") or "").strip()
            vstatus = (payload.get("verification_status") or "").strip()
            sort = (payload.get("sort") or "recent").strip()
            include_rejected = bool(payload.get("include_rejected"))

            rows = conn.execute(
                """SELECT e.*,
                          COUNT(DISTINCT CASE WHEN em.status = 'active' THEN em.shortcode END) AS reel_count,
                          MAX(em.updated_at) AS last_seen_at
                   FROM entities e
                   LEFT JOIN entity_mentions em ON em.entity_id = e.id
                   WHERE e.merged_into IS NULL
                   GROUP BY e.id"""
            ).fetchall()

            results = []
            for r in rows:
                if not include_rejected and r["verification_status"] == "rejected":
                    continue
                if category and r["category"] != category:
                    continue
                if vstatus and r["verification_status"] != vstatus:
                    continue
                if q:
                    blob = " ".join([
                        r["name"] or "",
                        r["category"] or "",
                        r["domain"] or "",
                        r["canonical_url"] or "",
                        r["description"] or "",
                    ]).lower()
                    if q not in blob:
                        continue
                rel_rows = conn.execute(
                    """SELECT em.shortcode, em.discovery_type, i.author, i.caption, i.thumb_path
                       FROM entity_mentions em
                       JOIN item i ON i.shortcode = em.shortcode
                       WHERE em.entity_id = ? AND em.status = 'active'
                       ORDER BY em.updated_at DESC LIMIT 4""",
                    (r["id"],),
                ).fetchall()
                results.append({
                    "id": int(r["id"]),
                    "canonical_key": r["canonical_key"],
                    "name": r["name"],
                    "category": r["category"],
                    "entity_type": r["entity_type"],
                    "domain": r["domain"],
                    "canonical_url": r["canonical_url"],
                    "description": r["description"],
                    "discovery_method": r["discovery_method"],
                    "confidence": float(r["confidence"] or 0),
                    "verification_status": r["verification_status"],
                    "is_concept": bool(r["is_concept"]),
                    "notes": r["notes"],
                    "reel_count": int(r["reel_count"] or 0),
                    "created_at": r["created_at"],
                    "updated_at": r["last_seen_at"] or r["updated_at"],
                    "enrichment": _parse_enrichment(r["enrichment_json"]) if "enrichment_json" in r.keys() else None,
                    "last_enriched_at": r["last_enriched_at"] if "last_enriched_at" in r.keys() else None,
                    "reels": [
                        {
                            "shortcode": rr["shortcode"],
                            "discovery_type": rr["discovery_type"],
                            "author": rr["author"],
                            "caption": (rr["caption"] or "")[:100],
                            "thumb": f"/media/{rr['thumb_path']}" if _file_exists(rr["thumb_path"]) else None,
                        }
                        for rr in rel_rows
                    ],
                })

            if sort == "reels":
                results.sort(key=lambda x: (-x["reel_count"], -x["confidence"], x["name"].lower()))
            elif sort == "name":
                results.sort(key=lambda x: x["name"].lower())
            elif sort == "confidence":
                results.sort(key=lambda x: (-x["confidence"], -x["reel_count"], x["name"].lower()))
            else:
                results.sort(key=lambda x: (-(x["updated_at"] or 0), -x["reel_count"]))

            # Category counts across non-rejected, non-merged entities
            cat_rows = conn.execute(
                """SELECT category, COUNT(*) FROM entities
                   WHERE merged_into IS NULL AND verification_status != 'rejected'
                   GROUP BY category ORDER BY COUNT(*) DESC, category ASC"""
            ).fetchall()
            _emit({
                "resources": results,
                "total": len(results),
                "categories": [{"name": cr[0], "count": int(cr[1])} for cr in cat_rows],
            })
            return

        if op == "get_resource_detail":
            eid = int(payload["id"])
            r = conn.execute("SELECT * FROM entities WHERE id = ?", (eid,)).fetchone()
            if not r:
                _emit({"error": "Resource not found.", "code": "not_found"}, 4)
                return
            if r["merged_into"]:
                r = conn.execute("SELECT * FROM entities WHERE id = ?", (r["merged_into"],)).fetchone() or r
                eid = int(r["id"])

            mention_rows = conn.execute(
                """SELECT em.id AS mention_id, em.shortcode, em.discovery_type, em.confidence, em.status, em.updated_at,
                          i.permalink, i.author, i.caption, i.summary, i.thumb_path, i.saved_at
                   FROM entity_mentions em
                   JOIN item i ON i.shortcode = em.shortcode
                   WHERE em.entity_id = ?
                   ORDER BY em.updated_at DESC""",
                (eid,),
            ).fetchall()

            reels_out = []
            for m in mention_rows:
                evs = conn.execute(
                    "SELECT id, source_type, excerpt, url, domain, at_ms, frame_path FROM evidence WHERE entity_id = ? AND shortcode = ? ORDER BY at_ms IS NULL, at_ms ASC",
                    (eid, m["shortcode"]),
                ).fetchall()
                reels_out.append({
                    "mention_id": int(m["mention_id"]),
                    "shortcode": m["shortcode"],
                    "permalink": m["permalink"],
                    "author": m["author"],
                    "caption": m["caption"],
                    "summary": m["summary"],
                    "thumb": f"/media/{m['thumb_path']}" if _file_exists(m["thumb_path"]) else None,
                    "saved_at": m["saved_at"],
                    "discovery_type": m["discovery_type"],
                    "confidence": float(m["confidence"] or 0),
                    "status": m["status"],
                    "evidence": [
                        {
                            "id": int(e["id"]),
                            "source_type": e["source_type"],
                            "excerpt": e["excerpt"],
                            "url": e["url"],
                            "domain": e["domain"],
                            "at_ms": e["at_ms"],
                            "frame": f"/media/{e['frame_path']}" if _file_exists(e["frame_path"]) else None,
                        }
                        for e in evs
                    ],
                })

            pages = conn.execute(
                """SELECT id, shortcode, original_url, normalized_url, domain, host_platform, page_kind, tracking_removed,
                          http_status, final_url, page_title, meta_description, canonical_url_meta, favicon_url,
                          enrichment_error, last_checked_at
                   FROM source_pages WHERE entity_id = ? ORDER BY id DESC""",
                (eid,),
            ).fetchall()

            _emit({
                "id": int(r["id"]),
                "canonical_key": r["canonical_key"],
                "name": r["name"],
                "category": r["category"],
                "entity_type": r["entity_type"],
                "domain": r["domain"],
                "canonical_url": r["canonical_url"],
                "description": r["description"],
                "discovery_method": r["discovery_method"],
                "confidence": float(r["confidence"] or 0),
                "verification_status": r["verification_status"],
                "is_concept": bool(r["is_concept"]),
                "notes": r["notes"],
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
                "enrichment": _parse_enrichment(r["enrichment_json"]) if "enrichment_json" in r.keys() else None,
                "last_enriched_at": r["last_enriched_at"] if "last_enriched_at" in r.keys() else None,
                "reel_count": len([x for x in reels_out if x["status"] == "active"]),
                "reels": reels_out,
                "source_pages": [
                    {
                        "id": int(p["id"]),
                        "shortcode": p["shortcode"],
                        "original_url": p["original_url"],
                        "normalized_url": p["normalized_url"],
                        "domain": p["domain"],
                        "host_platform": p["host_platform"],
                        "page_kind": p["page_kind"],
                        "tracking_removed": int(p["tracking_removed"] or 0),
                        "http_status": p["http_status"],
                        "final_url": p["final_url"],
                        "page_title": p["page_title"],
                        "meta_description": p["meta_description"],
                        "canonical_url_meta": p["canonical_url_meta"],
                        "favicon_url": p["favicon_url"],
                        "enrichment_error": p["enrichment_error"],
                        "last_checked_at": p["last_checked_at"],
                    }
                    for p in pages
                ],
            })
            return

        if op == "update_resource":
            eid = int(payload["id"])
            row = conn.execute("SELECT * FROM entities WHERE id = ?", (eid,)).fetchone()
            if not row:
                _emit({"error": "Resource not found.", "code": "not_found"}, 4)
                return
            name = payload.get("name")
            category = payload.get("category")
            description = payload.get("description")
            notes = payload.get("notes")
            vstatus = payload.get("verification_status")
            canonical_url = payload.get("canonical_url")

            if category is not None and category not in _VALID_CATEGORIES:
                _emit({"error": f"Invalid category: {category}", "code": "invalid_input"}, 2)
                return
            if vstatus is not None and vstatus not in _VALID_VERIFICATION:
                _emit({"error": f"Invalid verification_status: {vstatus}", "code": "invalid_input"}, 2)
                return

            now = int(time.time())
            def _upd_ent() -> None:
                conn.execute(
                    """UPDATE entities SET
                         name = COALESCE(?, name),
                         category = COALESCE(?, category),
                         description = COALESCE(?, description),
                         notes = COALESCE(?, notes),
                         canonical_url = COALESCE(?, canonical_url),
                         verification_status = COALESCE(?, verification_status),
                         is_concept = CASE WHEN ? = 'Concepts' THEN 1 WHEN ? IS NOT NULL THEN 0 ELSE is_concept END,
                         updated_at = ?
                       WHERE id = ?""",
                    (
                        str(name).strip()[:160] if isinstance(name, str) and name.strip() else None,
                        category,
                        str(description).strip()[:400] if isinstance(description, str) else None,
                        str(notes).strip()[:1000] if isinstance(notes, str) else None,
                        str(canonical_url).strip()[:400] if isinstance(canonical_url, str) and canonical_url.strip() else None,
                        vstatus,
                        category,
                        category,
                        now,
                        eid,
                    ),
                )
            _with_retry(_upd_ent)
            updated = conn.execute("SELECT * FROM entities WHERE id = ?", (eid,)).fetchone()
            _emit({"ok": True, "resource": dict(updated) if updated else None})
            return

        if op == "save_resource_enrichment":
            eid = int(payload["id"])
            row = conn.execute("SELECT id, enrichment_json, last_enriched_at FROM entities WHERE id = ?", (eid,)).fetchone()
            if not row:
                _emit({"error": "Resource not found.", "code": "not_found"}, 4)
                return
            enrichment = payload.get("enrichment")
            if not isinstance(enrichment, dict):
                _emit({"error": "Invalid enrichment payload.", "code": "invalid_input"}, 2)
                return
            sp_update = payload.get("source_page_update")
            checked_at = int(enrichment.get("last_checked_at") or time.time())
            last_success = enrichment.get("last_success_at")
            last_enriched_val = int(last_success) if isinstance(last_success, (int, float)) else row["last_enriched_at"]
            now = int(time.time())

            def _save_enrich() -> None:
                # Strictly UPDATE existing canonical record; never insert duplicates or overwrite user-curated fields.
                conn.execute(
                    """UPDATE entities
                       SET enrichment_json = ?,
                           last_enriched_at = ?,
                           updated_at = ?
                       WHERE id = ?""",
                    (
                        json.dumps(enrichment, ensure_ascii=False),
                        last_enriched_val,
                        now,
                        eid,
                    ),
                )
                if isinstance(sp_update, dict):
                    has_meta = bool(sp_update.get("page_title") or sp_update.get("meta_description") or sp_update.get("canonical_url_meta"))
                    if has_meta:
                        conn.execute(
                            """UPDATE source_pages
                               SET http_status = ?,
                                   final_url = COALESCE(?, final_url),
                                   page_title = COALESCE(?, page_title),
                                   meta_description = COALESCE(?, meta_description),
                                   canonical_url_meta = COALESCE(?, canonical_url_meta),
                                   favicon_url = COALESCE(?, favicon_url),
                                   enrichment_error = ?,
                                   last_checked_at = ?
                               WHERE entity_id = ?""",
                            (
                                sp_update.get("http_status"),
                                sp_update.get("final_url"),
                                sp_update.get("page_title"),
                                sp_update.get("meta_description"),
                                sp_update.get("canonical_url_meta"),
                                sp_update.get("favicon_url"),
                                sp_update.get("enrichment_error"),
                                checked_at,
                                eid,
                            ),
                        )
                    else:
                        # Preserve any previously saved source_page metadata on failed checks
                        conn.execute(
                            """UPDATE source_pages
                               SET http_status = COALESCE(?, http_status),
                                   enrichment_error = ?,
                                   last_checked_at = ?
                               WHERE entity_id = ?""",
                            (
                                sp_update.get("http_status"),
                                sp_update.get("enrichment_error"),
                                checked_at,
                                eid,
                            ),
                        )

            _with_retry(_save_enrich)
            _emit({"ok": True, "id": eid, "enrichment": enrichment})
            return

        if op == "merge_resources":
            source_id = int(payload["source_id"])
            target_id = int(payload["target_id"])
            if source_id == target_id:
                _emit({"error": "Cannot merge a resource into itself.", "code": "invalid_input"}, 2)
                return
            src = conn.execute("SELECT * FROM entities WHERE id = ?", (source_id,)).fetchone()
            tgt = conn.execute("SELECT * FROM entities WHERE id = ?", (target_id,)).fetchone()
            if not src or not tgt:
                _emit({"error": "Source or target resource not found.", "code": "not_found"}, 4)
                return

            now = int(time.time())
            def _merge() -> None:
                conn.execute("BEGIN IMMEDIATE")
                try:
                    src_mentions = conn.execute(
                        "SELECT * FROM entity_mentions WHERE entity_id = ?",
                        (source_id,),
                    ).fetchall()
                    for m in src_mentions:
                        existing = conn.execute(
                            "SELECT id FROM entity_mentions WHERE entity_id = ? AND shortcode = ?",
                            (target_id, m["shortcode"]),
                        ).fetchone()
                        if existing:
                            conn.execute(
                                "UPDATE evidence SET entity_id = ?, mention_id = ? WHERE mention_id = ?",
                                (target_id, existing["id"], m["id"]),
                            )
                            conn.execute("DELETE FROM entity_mentions WHERE id = ?", (m["id"],))
                        else:
                            conn.execute(
                                "UPDATE entity_mentions SET entity_id = ?, updated_at = ? WHERE id = ?",
                                (target_id, now, m["id"]),
                            )
                            conn.execute(
                                "UPDATE evidence SET entity_id = ? WHERE mention_id = ?",
                                (target_id, m["id"]),
                            )
                    conn.execute("UPDATE source_pages SET entity_id = ? WHERE entity_id = ?", (target_id, source_id))
                    conn.execute("UPDATE resource_candidates SET entity_id = ? WHERE entity_id = ?", (target_id, source_id))
                    conn.execute(
                        "UPDATE entities SET domain = COALESCE(domain, ?), canonical_url = COALESCE(canonical_url, ?), updated_at = ? WHERE id = ?",
                        (src["domain"], src["canonical_url"], now, target_id),
                    )
                    conn.execute(
                        "UPDATE entities SET merged_into = ?, verification_status = 'rejected', updated_at = ? WHERE id = ?",
                        (target_id, now, source_id),
                    )
                    conn.execute("COMMIT")
                except Exception:
                    if conn.in_transaction:
                        conn.execute("ROLLBACK")
                    raise

            _with_retry(_merge)
            _emit({"ok": True, "source_id": source_id, "target_id": target_id})
            return

        if op == "update_mention_status":
            mention_id = int(payload["mention_id"])
            status = str(payload.get("status") or "active")
            if status not in ("active", "rejected"):
                _emit({"error": "Invalid mention status.", "code": "invalid_input"}, 2)
                return
            _with_retry(
                lambda: conn.execute(
                    "UPDATE entity_mentions SET status = ?, updated_at = ? WHERE id = ?",
                    (status, int(time.time()), mention_id),
                )
            )
            _emit({"ok": True, "mention_id": mention_id, "status": status})
            return

        if op == "update_candidate_status":
            cid = int(payload["id"])
            status = str(payload.get("identification_status") or "candidate")
            if status not in ("candidate", "confirmed", "rejected"):
                _emit({"error": "Invalid candidate status.", "code": "invalid_input"}, 2)
                return
            cand = conn.execute("SELECT * FROM resource_candidates WHERE id = ?", (cid,)).fetchone()
            if not cand:
                _emit({"error": "Candidate not found.", "code": "not_found"}, 4)
                return
            now = int(time.time())
            def _upd_cand() -> None:
                conn.execute(
                    "UPDATE resource_candidates SET identification_status = ?, updated_at = ? WHERE id = ?",
                    (status, now, cid),
                )
                if cand["entity_id"]:
                    m_status = "rejected" if status == "rejected" else "active"
                    conn.execute(
                        "UPDATE entity_mentions SET status = ?, updated_at = ? WHERE entity_id = ? AND shortcode = ?",
                        (m_status, now, cand["entity_id"], cand["shortcode"]),
                    )
                    if status == "rejected":
                        conn.execute(
                            "UPDATE entities SET verification_status = 'rejected', updated_at = ? WHERE id = ? AND entity_type = 'contextual_candidate'",
                            (now, cand["entity_id"]),
                        )
            _with_retry(_upd_cand)
            _emit({"ok": True, "id": cid, "identification_status": status})
            return

        # ------------------------------------------------------------------
        # Health diagnostics, orphaned media restoration, & Stage verification
        # ------------------------------------------------------------------
        if op == "health":
            errors: list[str] = []
            integrity_ok = False
            integrity_msg = "unknown"
            journal_mode = "unknown"
            counts: dict[str, int] = {}
            try:
                chk = conn.execute("PRAGMA integrity_check").fetchone()
                integrity_msg = str(chk[0]) if chk else "empty"
                integrity_ok = integrity_msg.lower() == "ok"
                if not integrity_ok:
                    errors.append(f"SQLite integrity check: {integrity_msg}")
                jm = conn.execute("PRAGMA journal_mode").fetchone()
                journal_mode = str(jm[0]) if jm else "unknown"
                for tbl in (
                    "item",
                    "user_item",
                    "entities",
                    "entity_mentions",
                    "evidence",
                    "source_pages",
                    "resource_candidates",
                    "job_attempt",
                    "job_lease",
                    "job_worker",
                    "stage_verification",
                ):
                    try:
                        r = conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()
                        counts[tbl] = int(r[0]) if r else 0
                    except sqlite3.Error:
                        counts[tbl] = 0
            except sqlite3.Error as exc:
                errors.append(f"SQLite error: {exc}")

            media_readable = MEDIA_DIR.is_dir() and os.access(MEDIA_DIR, os.R_OK)
            media_writable = MEDIA_DIR.is_dir() and os.access(MEDIA_DIR, os.W_OK)
            video_files = 0
            thumb_files = 0
            audio_files = 0
            frame_files = 0
            orphaned_videos: list[str] = []
            if media_readable:
                existing_scs = {
                    str(r[0]) for r in conn.execute("SELECT shortcode FROM item").fetchall()
                }
                seen_vids: set[str] = set()
                for mp4 in MEDIA_DIR.rglob("*.mp4"):
                    if not mp4.is_file():
                        continue
                    video_files += 1
                    sc = mp4.stem
                    if sc and sc not in seen_vids:
                        seen_vids.add(sc)
                        if sc not in existing_scs:
                            orphaned_videos.append(sc)
                thumb_files = sum(1 for p in MEDIA_DIR.rglob("*.jpg") if p.is_file())
                audio_files = sum(1 for p in MEDIA_DIR.rglob("*.wav") if p.is_file())
                frame_files = sum(1 for p in MEDIA_DIR.rglob("frame_*.png") if p.is_file())
            else:
                errors.append(f"Media directory is not readable: {MEDIA_DIR}")

            try:
                rel_db = str(DB_PATH.relative_to(ROOT))
            except ValueError:
                rel_db = str(DB_PATH)
            try:
                rel_media = str(MEDIA_DIR.relative_to(ROOT))
            except ValueError:
                rel_media = str(MEDIA_DIR)

            _emit({
                "ok": integrity_ok and media_readable,
                "python": sys.version.split()[0],
                "sqlite": {
                    "ok": integrity_ok,
                    "integrity": integrity_msg,
                    "journal_mode": journal_mode,
                    "db_path": rel_db,
                    "db_abs_path": str(DB_PATH),
                    "size_bytes": DB_PATH.stat().st_size if DB_PATH.is_file() else 0,
                    "counts": counts,
                },
                "media_storage": {
                    "ok": media_readable and media_writable,
                    "readable": media_readable,
                    "writable": media_writable,
                    "media_dir": rel_media,
                    "media_abs_path": str(MEDIA_DIR),
                    "video_files": video_files,
                    "thumb_files": thumb_files,
                    "audio_files": audio_files,
                    "frame_files": frame_files,
                    "orphaned_videos": sorted(orphaned_videos),
                },
                "errors": errors,
            })
            return

        if op == "restore_orphaned_media":
            """Non-destructively restore orphaned media files on disk into SQLite.

            Never deletes or overwrites existing `item` rows. Checks both upstream
            Hikidashi layout (`video/<shard>/<sc>.mp4`, `thumbs/<shard>/<sc>.jpg`)
            and flat upload layout (`<shard>/<sc>.mp4`, `<shard>/<sc>.jpg`).
            """
            found_mp4s: dict[str, Path] = {}
            for pattern in ("video/*/*.mp4", "*/*.mp4"):
                for mp4 in sorted(MEDIA_DIR.glob(pattern)):
                    if not mp4.is_file():
                        continue
                    sc = mp4.stem
                    if not re.fullmatch(r"[A-Za-z0-9_-]{5,32}", sc):
                        continue
                    if sc not in found_mp4s:
                        found_mp4s[sc] = mp4

            existing_rows = {
                str(r[0]): r for r in conn.execute("SELECT shortcode, media_path, thumb_path, audio_path, ocr_observations FROM item").fetchall()
            }
            restored: list[dict[str, Any]] = []
            relinked: list[dict[str, Any]] = []
            skipped: list[str] = []

            for sc, mp4_path in sorted(found_mp4s.items()):
                sh = shard(sc)
                media_rel = mp4_path.relative_to(MEDIA_DIR).as_posix()
                thumb_candidates = [
                    MEDIA_DIR / "thumbs" / sh / f"{sc}.jpg",
                    MEDIA_DIR / sh / f"{sc}.jpg",
                ]
                thumb_path = next((p for p in thumb_candidates if p.is_file()), None)
                thumb_rel = thumb_path.relative_to(MEDIA_DIR).as_posix() if thumb_path else None

                audio_path = MEDIA_DIR / sh / f"{sc}.wav"
                audio_rel = audio_path.relative_to(MEDIA_DIR).as_posix() if audio_path.is_file() else None

                frames_dir = MEDIA_DIR / sh / f"{sc}_frames"
                frame_files = sorted(frames_dir.glob("frame_*.png")) if frames_dir.is_dir() else []

                duration = probe_duration(mp4_path)
                dims = probe_dimensions(mp4_path)
                width, height = dims if dims else (None, None)
                size_bytes = mp4_path.stat().st_size
                mtime = int(mp4_path.stat().st_mtime)

                obs_list: list[dict[str, Any]] = []
                if frame_files:
                    total_ms = int((duration or 1) * 1000)
                    count = len(frame_files)
                    for idx, fp in enumerate(frame_files):
                        at_ms = int(total_ms * ((idx + 0.5) / count))
                        obs_list.append({
                            "at_ms": at_ms,
                            "text": None,
                            "urls": [],
                            "frame_path": fp.relative_to(MEDIA_DIR).as_posix(),
                        })

                if sc in existing_rows:
                    ex = existing_rows[sc]
                    needs_update = (
                        (not _file_exists(ex["media_path"]))
                        or (thumb_rel and not _file_exists(ex["thumb_path"]))
                        or (audio_rel and not _file_exists(ex["audio_path"]))
                    )
                    if needs_update:
                        def _relink() -> None:
                            conn.execute(
                                """UPDATE item SET
                                     media_path = CASE WHEN media_path IS NULL OR media_path = '' THEN ? ELSE media_path END,
                                     thumb_path = CASE WHEN thumb_path IS NULL OR thumb_path = '' THEN ? ELSE thumb_path END,
                                     audio_path = CASE WHEN audio_path IS NULL OR audio_path = '' THEN ? ELSE audio_path END,
                                     bytes = COALESCE(bytes, ?),
                                     duration = COALESCE(duration, ?),
                                     width = COALESCE(width, ?),
                                     height = COALESCE(height, ?)
                                   WHERE shortcode = ?""",
                                (media_rel, thumb_rel, audio_rel, size_bytes, duration, width, height, sc),
                            )
                        _with_retry(_relink)
                        relinked.append({"shortcode": sc, "media_path": media_rel})
                    else:
                        skipped.append(sc)
                    continue

                permalink = f"https://www.instagram.com/reel/{sc}/"

                def _insert_orphan() -> None:
                    conn.execute(
                        """INSERT INTO item (
                             shortcode, permalink, saved_at, thumb_path, media_path, audio_path,
                             bytes, duration, width, height, state, processing_stage,
                             ocr_observations, resource_discovery_status, fetch_v
                           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fetched', 'queued', ?, 'pending', ?)""",
                        (
                            sc,
                            permalink,
                            mtime,
                            thumb_rel,
                            media_rel,
                            audio_rel,
                            size_bytes,
                            duration,
                            width,
                            height,
                            json.dumps(obs_list, ensure_ascii=False) if obs_list else None,
                            FETCH_V,
                        ),
                    )
                    conn.execute(
                        """INSERT OR IGNORE INTO user_item (user_id, shortcode, saved_at, added_via)
                           VALUES (?, ?, ?, 'restored')""",
                        (LOCAL, sc, mtime),
                    )
                    _record_job_attempt(
                        conn,
                        sc,
                        "enrich",
                        increment=False,
                        reason=f"Restored orphaned local media ({media_rel})",
                    )

                _with_retry(_insert_orphan)
                restored.append({
                    "shortcode": sc,
                    "media_path": media_rel,
                    "thumb_path": thumb_rel,
                    "audio_path": audio_rel,
                    "frame_count": len(obs_list),
                    "duration": duration,
                    "width": width,
                    "height": height,
                    "bytes": size_bytes,
                })

            _emit({
                "ok": True,
                "restored": restored,
                "relinked": relinked,
                "skipped": skipped,
                "total_found": len(found_mp4s),
            })
            return

        if op == "get_stage_verifications":
            rows = conn.execute(
                """SELECT substage_id, stage_number, status, tests_run, tests_passed,
                          error_message, output_summary, evidence_json, verified_at
                   FROM stage_verification"""
            ).fetchall()
            out_map: dict[str, Any] = {}
            for r in rows:
                try:
                    ev = json.loads(r["evidence_json"] or "[]")
                except json.JSONDecodeError:
                    ev = []
                out_map[str(r["substage_id"])] = {
                    "substage_id": r["substage_id"],
                    "stage_number": int(r["stage_number"]),
                    "status": r["status"],
                    "tests_run": int(r["tests_run"]),
                    "tests_passed": int(r["tests_passed"]),
                    "error_message": r["error_message"],
                    "output_summary": r["output_summary"],
                    "evidence": ev if isinstance(ev, list) else [],
                    "verified_at": r["verified_at"],
                }
            _emit({"verifications": out_map})
            return

        if op == "save_stage_verification":
            sid = str(payload.get("substage_id") or "").strip().upper()
            stage_num = int(payload.get("stage_number") or 0)
            status = str(payload.get("status") or "unverified")
            if not sid or stage_num < 1 or stage_num > 6:
                _emit({"error": "Invalid substage_id or stage_number.", "code": "invalid_input"}, 2)
                return
            if status not in _VALID_STAGE_VERIFY_STATUS:
                status = "unverified"
            tests_run = max(0, int(payload.get("tests_run") or 0))
            tests_passed = max(0, int(payload.get("tests_passed") or 0))
            error_msg = str(payload["error_message"])[:500] if payload.get("error_message") else None
            output_sum = str(payload["output_summary"])[:500] if payload.get("output_summary") else None
            ev_in = payload.get("evidence") if isinstance(payload.get("evidence"), list) else []
            ev_json = json.dumps(ev_in[:25], ensure_ascii=False)
            verified_at = int(payload["verified_at"]) if payload.get("verified_at") is not None else int(time.time())

            def _save_sv() -> None:
                conn.execute(
                    """INSERT INTO stage_verification (
                         substage_id, stage_number, status, tests_run, tests_passed,
                         error_message, output_summary, evidence_json, verified_at
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(substage_id) DO UPDATE SET
                         stage_number = excluded.stage_number,
                         status = excluded.status,
                         tests_run = excluded.tests_run,
                         tests_passed = excluded.tests_passed,
                         error_message = excluded.error_message,
                         output_summary = excluded.output_summary,
                         evidence_json = excluded.evidence_json,
                         verified_at = excluded.verified_at""",
                    (sid, stage_num, status, tests_run, tests_passed, error_msg, output_sum, ev_json, verified_at),
                )

            _with_retry(_save_sv)
            _emit({
                "ok": True,
                "verification": {
                    "substage_id": sid,
                    "stage_number": stage_num,
                    "status": status,
                    "tests_run": tests_run,
                    "tests_passed": tests_passed,
                    "error_message": error_msg,
                    "output_summary": output_sum,
                    "evidence": ev_in[:25],
                    "verified_at": verified_at,
                },
            })
            return

        # Stage 1A: Universal Input Capture operations (additive; no classification or extraction)
        if op == "check_instagram_shortcode":
            raw_url = str(payload.get("url") or "").strip()
            sc = extract(raw_url) if raw_url else None
            _emit({"ok": True, "shortcode": sc})
            return

        if op == "list_captures":
            input_kind = str(payload.get("input_kind") or "").strip()
            status = str(payload.get("status") or "").strip()
            q = str(payload.get("q") or "").strip().lower()

            clauses: list[str] = []
            params: list[Any] = []
            if input_kind in _VALID_CAPTURE_KINDS:
                clauses.append("input_kind = ?")
                params.append(input_kind)
            if status in _VALID_CAPTURE_STATUSES:
                clauses.append("status = ?")
                params.append(status)
            if q:
                like = f"%{q}%"
                clauses.append(
                    "(LOWER(COALESCE(original_url,'')) LIKE ? OR LOWER(COALESCE(original_filename,'')) LIKE ? "
                    "OR LOWER(COALESCE(title,'')) LIKE ? OR LOWER(COALESCE(notes,'')) LIKE ? "
                    "OR LOWER(COALESCE(linked_shortcode,'')) LIKE ?)"
                )
                params.extend([like, like, like, like, like])

            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            rows = conn.execute(
                f"SELECT * FROM captures {where_sql} ORDER BY created_at DESC, id DESC LIMIT 200",
                params,
            ).fetchall()

            sum_row = conn.execute(
                """SELECT
                     COUNT(*) AS total_all,
                     COALESCE(SUM(CASE WHEN input_kind = 'url' THEN 1 ELSE 0 END), 0) AS url_count,
                     COALESCE(SUM(CASE WHEN input_kind = 'file' THEN 1 ELSE 0 END), 0) AS file_count,
                     COALESCE(SUM(CASE WHEN status = 'linked_instagram' THEN 1 ELSE 0 END), 0) AS linked_instagram_count,
                     COALESCE(SUM(duplicate_count), 0) AS duplicate_hits
                   FROM captures"""
            ).fetchone()

            _emit({
                "ok": True,
                "captures": [_capture_row_to_dict(r) for r in rows],
                "total": len(rows),
                "summary": {
                    "total_all": int(sum_row["total_all"] or 0),
                    "url_count": int(sum_row["url_count"] or 0),
                    "file_count": int(sum_row["file_count"] or 0),
                    "linked_instagram_count": int(sum_row["linked_instagram_count"] or 0),
                    "duplicate_hits": int(sum_row["duplicate_hits"] or 0),
                },
            })
            return

        if op == "get_capture":
            cid = int(payload["id"])
            row = conn.execute("SELECT * FROM captures WHERE id = ?", (cid,)).fetchone()
            if not row:
                _emit({"error": "Capture record not found.", "code": "not_found"}, 4)
                return
            _emit({"ok": True, "capture": _capture_row_to_dict(row)})
            return

        if op == "create_capture":
            capture_key = str(payload.get("capture_key") or "").strip()
            input_kind = str(payload.get("input_kind") or "").strip()
            capture_source = str(payload.get("capture_source") or "web_form").strip()
            if not capture_key or input_kind not in _VALID_CAPTURE_KINDS:
                _emit({"error": "Invalid capture key or input_kind.", "code": "invalid_input"}, 2)
                return
            if capture_source not in _VALID_CAPTURE_SOURCES:
                capture_source = "web_form"
            status = str(payload.get("status") or "captured").strip()
            if status not in _VALID_CAPTURE_STATUSES:
                status = "captured"
            linked_sc = payload.get("linked_shortcode")
            if linked_sc:
                exists_item = conn.execute("SELECT 1 FROM item WHERE shortcode = ?", (str(linked_sc),)).fetchone()
                if not exists_item:
                    linked_sc = None
                    status = "captured"

            now = int(time.time())
            result_holder: dict[str, Any] = {}

            def _insert_or_dup() -> None:
                existing = conn.execute("SELECT * FROM captures WHERE capture_key = ?", (capture_key,)).fetchone()
                if existing:
                    new_linked = existing["linked_shortcode"] or linked_sc
                    new_status = "linked_instagram" if new_linked else existing["status"]
                    conn.execute(
                        """UPDATE captures
                           SET duplicate_count = duplicate_count + 1,
                               linked_shortcode = COALESCE(linked_shortcode, ?),
                               status = ?,
                               updated_at = ?
                           WHERE id = ?""",
                        (new_linked, new_status, now, existing["id"]),
                    )
                    updated = conn.execute("SELECT * FROM captures WHERE id = ?", (existing["id"],)).fetchone()
                    result_holder["added"] = False
                    result_holder["duplicate"] = True
                    result_holder["capture"] = _capture_row_to_dict(updated)
                    return

                cur = conn.execute(
                    """INSERT INTO captures (
                         capture_key, input_kind, original_url, original_filename, stored_filename,
                         storage_rel_path, mime_type, file_ext, file_size_bytes, file_sha256,
                         title, notes, capture_source, status, linked_shortcode,
                         duplicate_count, created_at, updated_at
                       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)""",
                    (
                        capture_key,
                        input_kind,
                        payload.get("original_url"),
                        payload.get("original_filename"),
                        payload.get("stored_filename"),
                        payload.get("storage_rel_path"),
                        payload.get("mime_type"),
                        payload.get("file_ext"),
                        payload.get("file_size_bytes"),
                        payload.get("file_sha256"),
                        payload.get("title"),
                        payload.get("notes"),
                        capture_source,
                        status,
                        linked_sc,
                        now,
                        now,
                    ),
                )
                created = conn.execute("SELECT * FROM captures WHERE id = ?", (cur.lastrowid,)).fetchone()
                result_holder["added"] = True
                result_holder["duplicate"] = False
                result_holder["capture"] = _capture_row_to_dict(created)

            _with_retry(_insert_or_dup)
            _emit({"ok": True, **result_holder})
            return

        if op == "update_capture_meta":
            cid = int(payload["id"])
            row = conn.execute("SELECT * FROM captures WHERE id = ?", (cid,)).fetchone()
            if not row:
                _emit({"error": "Capture record not found.", "code": "not_found"}, 4)
                return
            now = int(time.time())
            has_title = "title" in payload
            has_notes = "notes" in payload
            new_title = payload.get("title") if has_title else row["title"]
            new_notes = payload.get("notes") if has_notes else row["notes"]

            def _upd_cap() -> None:
                conn.execute(
                    "UPDATE captures SET title = ?, notes = ?, updated_at = ? WHERE id = ?",
                    (new_title, new_notes, now, cid),
                )

            _with_retry(_upd_cap)
            updated = conn.execute("SELECT * FROM captures WHERE id = ?", (cid,)).fetchone()
            _emit({"ok": True, "capture": _capture_row_to_dict(updated)})
            return

        if op == "list_unclassified_captures":
            force = bool(payload.get("force"))
            if force:
                rows = conn.execute("SELECT * FROM captures ORDER BY id ASC").fetchall()
            else:
                rows = conn.execute(
                    """SELECT c.*
                       FROM captures c
                       LEFT JOIN sources s ON s.capture_id = c.id
                       WHERE s.id IS NULL
                       ORDER BY c.id ASC"""
                ).fetchall()
            _emit({"ok": True, "captures": [_capture_row_to_dict(r) for r in rows]})
            return

        if op == "upsert_source":
            capture_id = int(payload["capture_id"])
            cap = conn.execute("SELECT * FROM captures WHERE id = ?", (capture_id,)).fetchone()
            if not cap:
                _emit({"error": "Capture record not found.", "code": "not_found"}, 4)
                return

            canonical_key = str(payload.get("canonical_key") or "").strip()
            original_input = str(payload.get("original_input") or "").strip()
            platform = str(payload.get("platform") or "unknown").strip().lower()
            source_type = str(payload.get("source_type") or "other").strip().lower()
            if source_type not in _VALID_SOURCE_TYPES:
                source_type = "other"
            support_status = str(payload.get("support_status") or "supported").strip().lower()
            if support_status not in _VALID_SUPPORT_STATUSES:
                support_status = "unsupported"
            is_supported = 1 if payload.get("is_supported", support_status != "unsupported") else 0
            classification_method = str(payload.get("classification_method") or "rule:unknown").strip()
            confidence = max(0.0, min(1.0, float(payload.get("confidence") or 0.0)))
            uncertainty_note = payload.get("uncertainty_note")
            if uncertainty_note is not None:
                uncertainty_note = str(uncertainty_note)[:500] or None
            normalized_url = payload.get("normalized_url")
            canonical_url_hint = payload.get("canonical_url_hint")
            capabilities_json = json.dumps(payload.get("capabilities") or {}, ensure_ascii=False)
            source_meta_json = json.dumps(payload.get("source_meta") or {}, ensure_ascii=False)
            tracking_removed_json = json.dumps(payload.get("tracking_params_removed") or [], ensure_ascii=False)

            linked_sc = payload.get("linked_shortcode") or cap["linked_shortcode"]
            if linked_sc:
                ok_item = conn.execute("SELECT 1 FROM item WHERE shortcode = ?", (str(linked_sc),)).fetchone()
                if not ok_item:
                    linked_sc = None

            if not canonical_key or not original_input:
                _emit({"error": "Missing canonical_key or original_input.", "code": "invalid_input"}, 2)
                return

            now = int(time.time())
            action_holder: dict[str, Any] = {}

            def _upsert() -> None:
                existing = conn.execute("SELECT id FROM sources WHERE capture_id = ?", (capture_id,)).fetchone()
                if existing:
                    conn.execute(
                        """UPDATE sources
                           SET canonical_key = ?,
                               original_input = ?,
                               platform = ?,
                               source_type = ?,
                               normalized_url = ?,
                               canonical_url_hint = ?,
                               classification_method = ?,
                               confidence = ?,
                               uncertainty_note = ?,
                               support_status = ?,
                               is_supported = ?,
                               capabilities_json = ?,
                               source_meta_json = ?,
                               tracking_removed_json = ?,
                               linked_shortcode = ?,
                               updated_at = ?
                           WHERE capture_id = ?""",
                        (
                            canonical_key,
                            original_input,
                            platform,
                            source_type,
                            normalized_url,
                            canonical_url_hint,
                            classification_method,
                            confidence,
                            uncertainty_note,
                            support_status,
                            is_supported,
                            capabilities_json,
                            source_meta_json,
                            tracking_removed_json,
                            linked_sc,
                            now,
                            capture_id,
                        ),
                    )
                    action_holder["created"] = False
                else:
                    conn.execute(
                        """INSERT INTO sources (
                             capture_id, canonical_key, original_input, platform, source_type,
                             normalized_url, canonical_url_hint, classification_method, confidence,
                             uncertainty_note, support_status, is_supported, capabilities_json,
                             source_meta_json, tracking_removed_json, linked_shortcode,
                             classified_at, updated_at
                           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (
                            capture_id,
                            canonical_key,
                            original_input,
                            platform,
                            source_type,
                            normalized_url,
                            canonical_url_hint,
                            classification_method,
                            confidence,
                            uncertainty_note,
                            support_status,
                            is_supported,
                            capabilities_json,
                            source_meta_json,
                            tracking_removed_json,
                            linked_sc,
                            now,
                            now,
                        ),
                    )
                    action_holder["created"] = True

            _with_retry(_upsert)
            row = conn.execute(
                """SELECT s.*,
                          c.input_kind AS capture_input_kind,
                          c.title AS capture_title,
                          c.original_url AS capture_original_url,
                          c.original_filename AS capture_original_filename,
                          c.status AS capture_status
                   FROM sources s
                   JOIN captures c ON c.id = s.capture_id
                   WHERE s.capture_id = ?""",
                (capture_id,),
            ).fetchone()
            _emit({"ok": True, "created": action_holder.get("created", False), "source": _source_row_to_dict(row)})
            return

        if op == "list_sources":
            source_type = str(payload.get("source_type") or "").strip().lower()
            platform = str(payload.get("platform") or "").strip().lower()
            support_status = str(payload.get("support_status") or "").strip().lower()
            q = str(payload.get("q") or "").strip().lower()

            clauses: list[str] = []
            params: list[Any] = []
            if source_type in _VALID_SOURCE_TYPES:
                clauses.append("s.source_type = ?")
                params.append(source_type)
            if platform:
                clauses.append("LOWER(s.platform) = ?")
                params.append(platform)
            if support_status in _VALID_SUPPORT_STATUSES:
                clauses.append("s.support_status = ?")
                params.append(support_status)
            if q:
                like = f"%{q}%"
                clauses.append(
                    "(LOWER(s.original_input) LIKE ? OR LOWER(COALESCE(s.normalized_url,'')) LIKE ? "
                    "OR LOWER(s.platform) LIKE ? OR LOWER(s.source_type) LIKE ? "
                    "OR LOWER(s.canonical_key) LIKE ? OR LOWER(COALESCE(c.title,'')) LIKE ?)"
                )
                params.extend([like, like, like, like, like, like])

            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            rows = conn.execute(
                f"""SELECT s.*,
                           c.input_kind AS capture_input_kind,
                           c.title AS capture_title,
                           c.original_url AS capture_original_url,
                           c.original_filename AS capture_original_filename,
                           c.status AS capture_status
                    FROM sources s
                    JOIN captures c ON c.id = s.capture_id
                    {where_sql}
                    ORDER BY s.updated_at DESC, s.id DESC
                    LIMIT 200""",
                params,
            ).fetchall()

            sum_row = conn.execute(
                """SELECT
                     COUNT(*) AS total_classified,
                     COALESCE(SUM(CASE WHEN support_status = 'supported' THEN 1 ELSE 0 END), 0) AS supported_count,
                     COALESCE(SUM(CASE WHEN support_status = 'limited' THEN 1 ELSE 0 END), 0) AS limited_count,
                     COALESCE(SUM(CASE WHEN support_status = 'unsupported' THEN 1 ELSE 0 END), 0) AS unsupported_count,
                     COUNT(DISTINCT platform) AS platform_count,
                     COUNT(DISTINCT canonical_key) AS unique_canonical_count
                   FROM sources"""
            ).fetchone()
            pending_count = int(
                conn.execute(
                    """SELECT COUNT(*)
                       FROM captures c
                       LEFT JOIN sources s ON s.capture_id = c.id
                       WHERE s.id IS NULL"""
                ).fetchone()[0]
            )
            platform_rows = conn.execute(
                "SELECT platform, COUNT(*) AS count FROM sources GROUP BY platform ORDER BY count DESC, platform ASC"
            ).fetchall()
            type_rows = conn.execute(
                "SELECT source_type, COUNT(*) AS count FROM sources GROUP BY source_type ORDER BY count DESC, source_type ASC"
            ).fetchall()
            duplicate_canonical = int(
                conn.execute(
                    "SELECT COUNT(*) FROM (SELECT canonical_key FROM sources GROUP BY canonical_key HAVING COUNT(*) > 1)"
                ).fetchone()[0]
            )

            _emit({
                "ok": True,
                "sources": [_source_row_to_dict(r) for r in rows],
                "total": len(rows),
                "summary": {
                    "total_classified": int(sum_row["total_classified"] or 0),
                    "pending_captures": pending_count,
                    "supported_count": int(sum_row["supported_count"] or 0),
                    "limited_count": int(sum_row["limited_count"] or 0),
                    "unsupported_count": int(sum_row["unsupported_count"] or 0),
                    "platform_count": int(sum_row["platform_count"] or 0),
                    "unique_canonical_count": int(sum_row["unique_canonical_count"] or 0),
                    "duplicate_canonical_groups": duplicate_canonical,
                    "platforms": [{"name": r["platform"], "count": int(r["count"])} for r in platform_rows],
                    "source_types": [{"name": r["source_type"], "count": int(r["count"])} for r in type_rows],
                },
            })
            return

        if op == "get_source":
            sid = int(payload["id"])
            row = conn.execute(
                """SELECT s.*,
                          c.input_kind AS capture_input_kind,
                          c.title AS capture_title,
                          c.original_url AS capture_original_url,
                          c.original_filename AS capture_original_filename,
                          c.status AS capture_status
                   FROM sources s
                   JOIN captures c ON c.id = s.capture_id
                   WHERE s.id = ?""",
                (sid,),
            ).fetchone()
            if not row:
                _emit({"error": "Source record not found.", "code": "not_found"}, 4)
                return
            _emit({"ok": True, "source": _source_row_to_dict(row)})
            return

        _sfm_select = """SELECT s.*,
                          c.input_kind AS capture_input_kind,
                          c.stored_filename AS capture_stored_filename,
                          c.original_filename AS capture_original_filename,
                          c.file_ext AS capture_file_ext,
                          c.mime_type AS capture_mime_type,
                          c.file_size_bytes AS capture_file_size_bytes,
                          i.author AS ig_author,
                          i.author_name AS ig_author_name,
                          i.caption AS ig_caption,
                          i.permalink AS ig_permalink,
                          i.published_at AS ig_published_at,
                          i.duration AS ig_duration,
                          i.width AS ig_width,
                          i.height AS ig_height,
                          i.bytes AS ig_bytes,
                          i.thumb_path AS ig_thumb_path,
                          m.id AS prev_id,
                          m.status AS prev_status,
                          m.provider AS prev_provider,
                          m.title AS prev_title,
                          m.description AS prev_description,
                          m.author AS prev_author,
                          m.author_url AS prev_author_url,
                          m.site_name AS prev_site_name,
                          m.canonical_url AS prev_canonical_url,
                          m.published_at AS prev_published_at,
                          m.language AS prev_language,
                          m.thumbnail_url AS prev_thumbnail_url,
                          m.favicon_url AS prev_favicon_url,
                          m.duration_seconds AS prev_duration_seconds,
                          m.width AS prev_width,
                          m.height AS prev_height,
                          m.mime_type AS prev_mime_type,
                          m.file_size_bytes AS prev_file_size_bytes,
                          m.http_status AS prev_http_status,
                          m.final_url AS prev_final_url,
                          m.extra_json AS prev_extra_json,
                          m.provenance_json AS prev_provenance_json,
                          m.cached_until AS prev_cached_until,
                          m.extracted_at AS prev_extracted_at,
                          m.last_checked_at AS prev_last_checked_at,
                          m.last_success_at AS prev_last_success_at,
                          m.last_error AS prev_last_error
                   FROM sources s
                   JOIN captures c ON c.id = s.capture_id
                   LEFT JOIN item i ON i.shortcode = s.linked_shortcode
                   LEFT JOIN source_metadata m ON m.source_id = s.id"""

        if op == "list_sources_for_metadata":
            mode = str(payload.get("mode") or "pending").strip()
            if mode == "all":
                rows = conn.execute(_sfm_select + " ORDER BY s.id ASC").fetchall()
            elif mode == "failed":
                rows = conn.execute(_sfm_select + " WHERE m.status IN ('failed', 'unavailable') ORDER BY s.id ASC").fetchall()
            else:
                rows = conn.execute(_sfm_select + " WHERE m.id IS NULL ORDER BY s.id ASC").fetchall()
            _emit({"ok": True, "items": [_source_for_metadata_dict(r) for r in rows]})
            return

        if op == "get_source_for_metadata":
            sid = int(payload["source_id"])
            row = conn.execute(_sfm_select + " WHERE s.id = ?", (sid,)).fetchone()
            if not row:
                _emit({"error": "Source record not found.", "code": "not_found"}, 4)
                return
            _emit({"ok": True, **_source_for_metadata_dict(row)})
            return

        if op == "upsert_source_metadata":
            source_id = int(payload["source_id"])
            src = conn.execute("SELECT id, capture_id FROM sources WHERE id = ?", (source_id,)).fetchone()
            if not src:
                _emit({"error": "Source record not found.", "code": "not_found"}, 4)
                return
            capture_id = int(src["capture_id"])
            status = str(payload.get("status") or "unavailable").strip().lower()
            if status not in _VALID_METADATA_STATUSES:
                status = "unavailable"
            now = int(time.time())
            extra_json = json.dumps(payload.get("extra") or {}, ensure_ascii=False)
            provenance_json = json.dumps(payload.get("provenance") or {}, ensure_ascii=False)
            last_checked_at = int(payload.get("last_checked_at") or now)

            def _upsert_meta() -> None:
                existing = conn.execute("SELECT id, attempt_count FROM source_metadata WHERE source_id = ?", (source_id,)).fetchone()
                if existing:
                    conn.execute(
                        """UPDATE source_metadata
                           SET status = ?,
                               provider = ?,
                               title = ?,
                               description = ?,
                               author = ?,
                               author_url = ?,
                               site_name = ?,
                               canonical_url = ?,
                               published_at = ?,
                               language = ?,
                               thumbnail_url = ?,
                               favicon_url = ?,
                               duration_seconds = ?,
                               width = ?,
                               height = ?,
                               mime_type = ?,
                               file_size_bytes = ?,
                               http_status = ?,
                               final_url = ?,
                               extra_json = ?,
                               provenance_json = ?,
                               cache_key = ?,
                               cache_ttl_seconds = ?,
                               cached_until = ?,
                               extracted_at = ?,
                               last_checked_at = ?,
                               last_success_at = ?,
                               last_error = ?,
                               preserved_previous = ?,
                               attempt_count = attempt_count + 1
                           WHERE source_id = ?""",
                        (
                            status,
                            payload.get("provider"),
                            payload.get("title"),
                            payload.get("description"),
                            payload.get("author"),
                            payload.get("author_url"),
                            payload.get("site_name"),
                            payload.get("canonical_url"),
                            payload.get("published_at"),
                            payload.get("language"),
                            payload.get("thumbnail_url"),
                            payload.get("favicon_url"),
                            payload.get("duration_seconds"),
                            payload.get("width"),
                            payload.get("height"),
                            payload.get("mime_type"),
                            payload.get("file_size_bytes"),
                            payload.get("http_status"),
                            payload.get("final_url"),
                            extra_json,
                            provenance_json,
                            payload.get("cache_key"),
                            int(payload.get("cache_ttl_seconds") or 86400),
                            payload.get("cached_until"),
                            payload.get("extracted_at"),
                            last_checked_at,
                            payload.get("last_success_at"),
                            payload.get("last_error"),
                            1 if payload.get("preserved_previous") else 0,
                            source_id,
                        ),
                    )
                else:
                    conn.execute(
                        """INSERT INTO source_metadata (
                             source_id, capture_id, status, provider, title, description,
                             author, author_url, site_name, canonical_url, published_at,
                             language, thumbnail_url, favicon_url, duration_seconds, width,
                             height, mime_type, file_size_bytes, http_status, final_url,
                             extra_json, provenance_json, cache_key, cache_ttl_seconds,
                             cached_until, extracted_at, last_checked_at, last_success_at,
                             last_error, preserved_previous, attempt_count
                           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)""",
                        (
                            source_id,
                            capture_id,
                            status,
                            payload.get("provider"),
                            payload.get("title"),
                            payload.get("description"),
                            payload.get("author"),
                            payload.get("author_url"),
                            payload.get("site_name"),
                            payload.get("canonical_url"),
                            payload.get("published_at"),
                            payload.get("language"),
                            payload.get("thumbnail_url"),
                            payload.get("favicon_url"),
                            payload.get("duration_seconds"),
                            payload.get("width"),
                            payload.get("height"),
                            payload.get("mime_type"),
                            payload.get("file_size_bytes"),
                            payload.get("http_status"),
                            payload.get("final_url"),
                            extra_json,
                            provenance_json,
                            payload.get("cache_key"),
                            int(payload.get("cache_ttl_seconds") or 86400),
                            payload.get("cached_until"),
                            payload.get("extracted_at"),
                            last_checked_at,
                            payload.get("last_success_at"),
                            payload.get("last_error"),
                            1 if payload.get("preserved_previous") else 0,
                        ),
                    )

            _with_retry(_upsert_meta)
            row = conn.execute(
                """SELECT m.*,
                          s.platform, s.source_type, s.original_input, s.normalized_url,
                          s.canonical_key, s.linked_shortcode,
                          c.title AS capture_title
                   FROM source_metadata m
                   JOIN sources s ON s.id = m.source_id
                   JOIN captures c ON c.id = m.capture_id
                   WHERE m.source_id = ?""",
                (source_id,),
            ).fetchone()
            _emit({"ok": True, "metadata": _metadata_row_to_dict(row)})
            return

        if op == "list_source_metadata":
            status = str(payload.get("status") or "").strip().lower()
            provider = str(payload.get("provider") or "").strip().lower()
            platform = str(payload.get("platform") or "").strip().lower()
            source_type = str(payload.get("source_type") or "").strip().lower()
            q = str(payload.get("q") or "").strip().lower()

            clauses: list[str] = []
            params: list[Any] = []
            if status in _VALID_METADATA_STATUSES:
                clauses.append("m.status = ?")
                params.append(status)
            if provider:
                clauses.append("LOWER(COALESCE(m.provider,'')) = ?")
                params.append(provider)
            if platform:
                clauses.append("LOWER(s.platform) = ?")
                params.append(platform)
            if source_type in _VALID_SOURCE_TYPES:
                clauses.append("s.source_type = ?")
                params.append(source_type)
            if q:
                like = f"%{q}%"
                clauses.append(
                    "(LOWER(COALESCE(m.title,'')) LIKE ? OR LOWER(COALESCE(m.description,'')) LIKE ? "
                    "OR LOWER(COALESCE(m.author,'')) LIKE ? OR LOWER(s.original_input) LIKE ? "
                    "OR LOWER(s.platform) LIKE ? OR LOWER(COALESCE(m.provider,'')) LIKE ?)"
                )
                params.extend([like, like, like, like, like, like])

            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            rows = conn.execute(
                f"""SELECT m.*,
                           s.platform, s.source_type, s.original_input, s.normalized_url,
                           s.canonical_key, s.linked_shortcode,
                           c.title AS capture_title
                    FROM source_metadata m
                    JOIN sources s ON s.id = m.source_id
                    JOIN captures c ON c.id = m.capture_id
                    {where_sql}
                    ORDER BY m.last_checked_at DESC, m.id DESC
                    LIMIT 200""",
                params,
            ).fetchall()

            sum_row = conn.execute(
                """SELECT
                     COUNT(*) AS total_rows,
                     COALESCE(SUM(CASE WHEN status = 'extracted' THEN 1 ELSE 0 END), 0) AS extracted_count,
                     COALESCE(SUM(CASE WHEN status = 'partial' THEN 1 ELSE 0 END), 0) AS partial_count,
                     COALESCE(SUM(CASE WHEN status = 'unavailable' THEN 1 ELSE 0 END), 0) AS unavailable_count,
                     COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed_count,
                     COALESCE(SUM(CASE WHEN preserved_previous = 1 THEN 1 ELSE 0 END), 0) AS preserved_count
                   FROM source_metadata"""
            ).fetchone()
            pending_sources = int(
                conn.execute(
                    """SELECT COUNT(*)
                       FROM sources s
                       LEFT JOIN source_metadata m ON m.source_id = s.id
                       WHERE m.id IS NULL"""
                ).fetchone()[0]
            )
            provider_rows = conn.execute(
                "SELECT COALESCE(provider, 'none') AS name, COUNT(*) AS count FROM source_metadata GROUP BY COALESCE(provider, 'none') ORDER BY count DESC, name ASC"
            ).fetchall()
            platform_rows = conn.execute(
                "SELECT s.platform AS name, COUNT(*) AS count FROM source_metadata m JOIN sources s ON s.id = m.source_id GROUP BY s.platform ORDER BY count DESC, name ASC"
            ).fetchall()

            _emit({
                "ok": True,
                "items": [_metadata_row_to_dict(r) for r in rows],
                "total": len(rows),
                "summary": {
                    "total_rows": int(sum_row["total_rows"] or 0),
                    "pending_sources": pending_sources,
                    "extracted_count": int(sum_row["extracted_count"] or 0),
                    "partial_count": int(sum_row["partial_count"] or 0),
                    "unavailable_count": int(sum_row["unavailable_count"] or 0),
                    "failed_count": int(sum_row["failed_count"] or 0),
                    "preserved_count": int(sum_row["preserved_count"] or 0),
                    "providers": [{"name": r["name"], "count": int(r["count"])} for r in provider_rows],
                    "platforms": [{"name": r["name"], "count": int(r["count"])} for r in platform_rows],
                },
            })
            return

        if op == "get_source_metadata":
            sid = int(payload["source_id"])
            row = conn.execute(
                """SELECT m.*,
                          s.platform, s.source_type, s.original_input, s.normalized_url,
                          s.canonical_key, s.linked_shortcode,
                          c.title AS capture_title
                   FROM source_metadata m
                   JOIN sources s ON s.id = m.source_id
                   JOIN captures c ON c.id = m.capture_id
                   WHERE m.source_id = ?""",
                (sid,),
            ).fetchone()
            if not row:
                _emit({"error": "Metadata record not found.", "code": "not_found"}, 4)
                return
            _emit({"ok": True, "metadata": _metadata_row_to_dict(row)})
            return

        # Stage 1D: Video & Audio Intelligence (Media Lab)
        _sml_select = """SELECT s.id, s.capture_id, s.platform, s.source_type,
                                s.original_input, s.normalized_url, s.linked_shortcode,
                                c.input_kind AS capture_input_kind,
                                c.stored_filename AS capture_stored_filename,
                                c.original_filename AS capture_original_filename,
                                c.mime_type AS capture_mime_type,
                                c.title AS capture_title,
                                i.media_path AS item_media_path,
                                ma.id AS prev_id,
                                ma.status AS prev_status,
                                ma.acquisition_status AS prev_acquisition_status,
                                ma.acquisition_method AS prev_acquisition_method,
                                ma.media_rel_path AS prev_media_rel_path,
                                ma.audio_rel_path AS prev_audio_rel_path,
                                ma.media_size_bytes AS prev_media_size_bytes,
                                ma.audio_size_bytes AS prev_audio_size_bytes,
                                ma.probe_json AS prev_probe_json,
                                ma.duration_seconds AS prev_duration_seconds,
                                ma.has_video AS prev_has_video,
                                ma.has_audio AS prev_has_audio,
                                ma.width AS prev_width,
                                ma.height AS prev_height,
                                ma.transcript AS prev_transcript,
                                ma.segments_json AS prev_segments_json,
                                ma.language AS prev_language,
                                ma.asr_model AS prev_asr_model,
                                ma.asr_status AS prev_asr_status,
                                ma.processed_at AS prev_processed_at,
                                ma.last_error AS prev_last_error
                         FROM sources s
                         JOIN captures c ON c.id = s.capture_id
                         LEFT JOIN item i ON i.shortcode = s.linked_shortcode
                         LEFT JOIN media_analysis ma ON ma.source_id = s.id"""

        if op == "list_sources_for_media_lab":
            mode = str(payload.get("mode") or "eligible").strip()
            if mode == "pending":
                rows = conn.execute(
                    _sml_select + " WHERE s.source_type IN ('video', 'audio') AND ma.id IS NULL ORDER BY s.id ASC"
                ).fetchall()
            elif mode == "all":
                rows = conn.execute(_sml_select + " ORDER BY s.id ASC").fetchall()
            else:
                rows = conn.execute(
                    _sml_select + " WHERE s.source_type IN ('video', 'audio') ORDER BY s.id ASC"
                ).fetchall()
            _emit({"ok": True, "items": [_source_for_media_lab_dict(r) for r in rows]})
            return

        if op == "get_source_for_media_lab":
            sid = int(payload["source_id"])
            row = conn.execute(_sml_select + " WHERE s.id = ?", (sid,)).fetchone()
            if not row:
                _emit({"error": "Source record not found.", "code": "not_found"}, 4)
                return
            _emit({"ok": True, **_source_for_media_lab_dict(row)})
            return

        if op == "upsert_media_analysis":
            source_id = int(payload["source_id"])
            src = conn.execute("SELECT id, capture_id FROM sources WHERE id = ?", (source_id,)).fetchone()
            if not src:
                _emit({"error": "Source record not found.", "code": "not_found"}, 4)
                return
            status = str(payload.get("status") or "unavailable").strip()
            if status not in _VALID_MEDIA_STATUSES:
                status = "unavailable"
            acq_status = str(payload.get("acquisition_status") or "unavailable").strip()
            if acq_status not in _VALID_ACQ_STATUSES:
                acq_status = "unavailable"
            asr_status = str(payload.get("asr_status") or "skipped").strip()
            if asr_status not in _VALID_ASR_STATUSES:
                asr_status = "skipped"
            now_s = int(time.time())
            last_checked = int(payload.get("last_checked_at") or now_s)
            processed_at = int(payload["processed_at"]) if payload.get("processed_at") is not None else None
            probe_val = payload.get("probe_json")
            probe_str = json.dumps(probe_val) if isinstance(probe_val, dict) else None
            segs_val = payload.get("segments_json")
            segs_str = json.dumps(segs_val if isinstance(segs_val, list) else [])
            log_val = payload.get("stage_log_json")
            log_str = json.dumps(log_val if isinstance(log_val, list) else [])

            def _do_upsert_ma() -> None:
                existing = conn.execute(
                    "SELECT id, attempt_count FROM media_analysis WHERE source_id = ?",
                    (source_id,),
                ).fetchone()
                if existing:
                    conn.execute(
                        """UPDATE media_analysis
                           SET status = ?, acquisition_status = ?, acquisition_method = ?,
                               media_rel_path = ?, audio_rel_path = ?, media_size_bytes = ?,
                               audio_size_bytes = ?, probe_json = ?, duration_seconds = ?,
                               has_video = ?, has_audio = ?, width = ?, height = ?,
                               transcript = ?, segments_json = ?, language = ?,
                               asr_model = ?, asr_status = ?, processing_ms = ?,
                               stage_log_json = ?, last_error = ?, preserved_previous = ?,
                               attempt_count = ?, processed_at = ?, last_checked_at = ?
                           WHERE source_id = ?""",
                        (
                            status,
                            acq_status,
                            payload.get("acquisition_method"),
                            payload.get("media_rel_path"),
                            payload.get("audio_rel_path"),
                            int(payload["media_size_bytes"]) if payload.get("media_size_bytes") is not None else None,
                            int(payload["audio_size_bytes"]) if payload.get("audio_size_bytes") is not None else None,
                            probe_str,
                            float(payload["duration_seconds"]) if payload.get("duration_seconds") is not None else None,
                            1 if payload.get("has_video") else 0,
                            1 if payload.get("has_audio") else 0,
                            int(payload["width"]) if payload.get("width") is not None else None,
                            int(payload["height"]) if payload.get("height") is not None else None,
                            payload.get("transcript"),
                            segs_str,
                            payload.get("language"),
                            payload.get("asr_model"),
                            asr_status,
                            int(payload.get("processing_ms") or 0),
                            log_str,
                            payload.get("last_error"),
                            1 if payload.get("preserved_previous") else 0,
                            int(existing["attempt_count"] or 1) + 1,
                            processed_at,
                            last_checked,
                            source_id,
                        ),
                    )
                else:
                    conn.execute(
                        """INSERT INTO media_analysis (
                             source_id, capture_id, status, acquisition_status, acquisition_method,
                             media_rel_path, audio_rel_path, media_size_bytes, audio_size_bytes,
                             probe_json, duration_seconds, has_video, has_audio, width, height,
                             transcript, segments_json, language, asr_model, asr_status,
                             processing_ms, stage_log_json, last_error, preserved_previous,
                             attempt_count, processed_at, last_checked_at
                           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)""",
                        (
                            source_id,
                            int(src["capture_id"]),
                            status,
                            acq_status,
                            payload.get("acquisition_method"),
                            payload.get("media_rel_path"),
                            payload.get("audio_rel_path"),
                            int(payload["media_size_bytes"]) if payload.get("media_size_bytes") is not None else None,
                            int(payload["audio_size_bytes"]) if payload.get("audio_size_bytes") is not None else None,
                            probe_str,
                            float(payload["duration_seconds"]) if payload.get("duration_seconds") is not None else None,
                            1 if payload.get("has_video") else 0,
                            1 if payload.get("has_audio") else 0,
                            int(payload["width"]) if payload.get("width") is not None else None,
                            int(payload["height"]) if payload.get("height") is not None else None,
                            payload.get("transcript"),
                            segs_str,
                            payload.get("language"),
                            payload.get("asr_model"),
                            asr_status,
                            int(payload.get("processing_ms") or 0),
                            log_str,
                            payload.get("last_error"),
                            1 if payload.get("preserved_previous") else 0,
                            processed_at,
                            last_checked,
                        ),
                    )
                conn.commit()

            _with_retry(_do_upsert_ma)
            saved = conn.execute(
                """SELECT ma.*,
                          s.platform, s.source_type, s.original_input, s.normalized_url,
                          s.canonical_key, s.linked_shortcode,
                          c.title AS capture_title, c.input_kind AS capture_input_kind,
                          c.original_filename AS capture_original_filename
                   FROM media_analysis ma
                   JOIN sources s ON s.id = ma.source_id
                   JOIN captures c ON c.id = ma.capture_id
                   WHERE ma.source_id = ?""",
                (source_id,),
            ).fetchone()
            _emit({"ok": True, "item": _media_analysis_row_to_dict(saved)})
            return

        if op == "list_media_analysis":
            status_f = str(payload.get("status") or "").strip()
            method_f = str(payload.get("acquisition_method") or "").strip()
            platform_f = str(payload.get("platform") or "").strip()
            q_f = str(payload.get("q") or "").strip().lower()
            clauses: list[str] = []
            params: list[Any] = []
            if status_f:
                clauses.append("ma.status = ?")
                params.append(status_f)
            if method_f:
                clauses.append("ma.acquisition_method = ?")
                params.append(method_f)
            if platform_f:
                clauses.append("s.platform = ?")
                params.append(platform_f)
            if q_f:
                like = f"%{q_f}%"
                clauses.append(
                    "(LOWER(COALESCE(ma.transcript, '')) LIKE ? OR LOWER(COALESCE(s.original_input, '')) LIKE ? "
                    "OR LOWER(COALESCE(c.title, '')) LIKE ? OR LOWER(COALESCE(c.original_filename, '')) LIKE ? "
                    "OR LOWER(COALESCE(s.platform, '')) LIKE ?)"
                )
                params.extend([like, like, like, like, like])
            where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            rows = conn.execute(
                f"""SELECT ma.*,
                           s.platform, s.source_type, s.original_input, s.normalized_url,
                           s.canonical_key, s.linked_shortcode,
                           c.title AS capture_title, c.input_kind AS capture_input_kind,
                           c.original_filename AS capture_original_filename
                    FROM media_analysis ma
                    JOIN sources s ON s.id = ma.source_id
                    JOIN captures c ON c.id = ma.capture_id
                    {where_sql}
                    ORDER BY ma.last_checked_at DESC, ma.id DESC""",
                tuple(params),
            ).fetchall()

            sum_row = conn.execute(
                """SELECT
                     COUNT(*) AS total_rows,
                     COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_count,
                     COALESCE(SUM(CASE WHEN status = 'partial' THEN 1 ELSE 0 END), 0) AS partial_count,
                     COALESCE(SUM(CASE WHEN status = 'unavailable' THEN 1 ELSE 0 END), 0) AS unavailable_count,
                     COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed_count,
                     COALESCE(SUM(CASE WHEN asr_status = 'transcribed' THEN 1 ELSE 0 END), 0) AS transcribed_count,
                     COALESCE(SUM(CASE WHEN audio_rel_path IS NOT NULL THEN 1 ELSE 0 END), 0) AS with_audio_count,
                     COALESCE(SUM(CASE WHEN preserved_previous = 1 THEN 1 ELSE 0 END), 0) AS preserved_count
                   FROM media_analysis"""
            ).fetchone()
            pending_eligible = int(
                conn.execute(
                    """SELECT COUNT(*)
                       FROM sources s
                       LEFT JOIN media_analysis ma ON ma.source_id = s.id
                       WHERE s.source_type IN ('video', 'audio') AND ma.id IS NULL"""
                ).fetchone()[0]
            )
            eligible_total = int(
                conn.execute(
                    "SELECT COUNT(*) FROM sources WHERE source_type IN ('video', 'audio')"
                ).fetchone()[0]
            )
            _emit({
                "ok": True,
                "items": [_media_analysis_row_to_dict(r) for r in rows],
                "total": len(rows),
                "summary": {
                    "total_rows": int(sum_row["total_rows"] or 0),
                    "eligible_total": eligible_total,
                    "pending_eligible": pending_eligible,
                    "completed_count": int(sum_row["completed_count"] or 0),
                    "partial_count": int(sum_row["partial_count"] or 0),
                    "unavailable_count": int(sum_row["unavailable_count"] or 0),
                    "failed_count": int(sum_row["failed_count"] or 0),
                    "transcribed_count": int(sum_row["transcribed_count"] or 0),
                    "with_audio_count": int(sum_row["with_audio_count"] or 0),
                    "preserved_count": int(sum_row["preserved_count"] or 0),
                },
            })
            return

        if op == "get_media_analysis":
            sid = int(payload["source_id"])
            row = conn.execute(
                """SELECT ma.*,
                          s.platform, s.source_type, s.original_input, s.normalized_url,
                          s.canonical_key, s.linked_shortcode,
                          c.title AS capture_title, c.input_kind AS capture_input_kind,
                          c.original_filename AS capture_original_filename
                   FROM media_analysis ma
                   JOIN sources s ON s.id = ma.source_id
                   JOIN captures c ON c.id = ma.capture_id
                   WHERE ma.source_id = ?""",
                (sid,),
            ).fetchone()
            if not row:
                _emit({"error": "Media analysis record not found.", "code": "not_found"}, 4)
                return
            _emit({"ok": True, "item": _media_analysis_row_to_dict(row)})
            return

        if op == "verify_db_check":
            chk = conn.execute("PRAGMA integrity_check").fetchone()
            integrity = str(chk[0]) if chk else "unknown"
            jm = conn.execute("PRAGMA journal_mode").fetchone()
            journal_mode = str(jm[0]) if jm else "unknown"

            # Check duplicate Instagram shortcodes (PK enforces uniqueness)
            dup_keys = conn.execute(
                "SELECT canonical_key, COUNT(*) AS c FROM entities GROUP BY canonical_key HAVING COUNT(*) > 1"
            ).fetchall()
            dup_mentions = conn.execute(
                "SELECT entity_id, shortcode, COUNT(*) AS c FROM entity_mentions GROUP BY entity_id, shortcode HAVING COUNT(*) > 1"
            ).fetchall()
            dup_pages = conn.execute(
                "SELECT shortcode, normalized_url, COUNT(*) AS c FROM source_pages GROUP BY shortcode, normalized_url HAVING COUNT(*) > 1"
            ).fetchall()
            bad_cands = conn.execute(
                "SELECT COUNT(*) FROM resource_candidates WHERE verification_status != 'unverified'"
            ).fetchone()[0]

            tables = {
                r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            }
            counts: dict[str, int] = {}
            for tbl in (
                "item", "user_item", "job_lease", "job_attempt", "job_worker",
                "entities", "entity_mentions", "evidence", "source_pages",
                "resource_candidates", "stage_verification", "captures", "sources",
                "source_metadata", "media_analysis",
            ):
                counts[tbl] = int(conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]) if tbl in tables else 0

            # Sample existing real assets for live verification
            sample_item = conn.execute(
                """SELECT shortcode, media_path, thumb_path, audio_path, transcript, ocr_text,
                          ocr_observations, summary, entities_json, processing_stage,
                          resource_discovery_status
                   FROM item
                   ORDER BY (media_path IS NOT NULL) DESC, saved_at DESC
                   LIMIT 1"""
            ).fetchone()
            sample_data = None
            if sample_item:
                obs = _parse_observations(sample_item["ocr_observations"])
                first_frame = next((o.get("frame_path") for o in obs if o.get("frame_path")), None)
                sample_data = {
                    "shortcode": sample_item["shortcode"],
                    "media_path": sample_item["media_path"],
                    "thumb_path": sample_item["thumb_path"],
                    "audio_path": sample_item["audio_path"],
                    "frame_path": first_frame,
                    "has_transcript": bool((sample_item["transcript"] or "").strip()),
                    "has_ocr": bool((sample_item["ocr_text"] or "").strip()),
                    "has_summary": bool((sample_item["summary"] or "").strip()),
                    "has_entities_json": bool((sample_item["entities_json"] or "").strip()),
                    "processing_stage": sample_item["processing_stage"],
                    "resource_discovery_status": sample_item["resource_discovery_status"],
                }

            # Sample URL normalisation check & extraction test via real app.importer.shortcode
            url_tests = [
                ("https://www.instagram.com/reel/C8xYzAb1234/?igsh=abc", "C8xYzAb1234"),
                ("https://instagr.am/p/Dgyhhe5TQlJ/", "Dgyhhe5TQlJ"),
                ("https://example.com/not-a-reel", None),
                ("Check this out https://www.instagram.com/reels/DeGVJIlEhoC/ awesome", "DeGVJIlEhoC"),
            ]
            url_results = []
            for inp, expected in url_tests:
                actual = extract(inp)
                url_results.append({"input": inp, "expected": expected, "actual": actual, "passed": actual == expected})

            summaries_count = int(conn.execute("SELECT COUNT(*) FROM item WHERE summary IS NOT NULL AND TRIM(summary) != ''").fetchone()[0])
            entities_json_count = int(conn.execute("SELECT COUNT(*) FROM item WHERE entities_json IS NOT NULL AND TRIM(entities_json) != ''").fetchone()[0])
            multi_reel_entities = int(conn.execute(
                "SELECT COUNT(*) FROM (SELECT entity_id FROM entity_mentions WHERE status = 'active' GROUP BY entity_id HAVING COUNT(DISTINCT shortcode) > 1)"
            ).fetchone()[0])
            tracking_stripped_pages = int(conn.execute("SELECT COUNT(*) FROM source_pages WHERE tracking_removed > 0").fetchone()[0])
            enrichment_counts = {"enriched": 0, "partial": 0, "failed": 0, "unavailable": 0, "not_enriched": 0}
            for er in conn.execute("SELECT enrichment_json FROM entities WHERE merged_into IS NULL").fetchall():
                edata = _parse_enrichment(er[0])
                st = (edata.get("status") if edata else None) or "not_enriched"
                if st in enrichment_counts:
                    enrichment_counts[st] += 1
                else:
                    enrichment_counts["not_enriched"] += 1

            _emit({
                "ok": True,
                "integrity": integrity,
                "journal_mode": journal_mode,
                "counts": counts,
                "duplicate_entity_keys": len(dup_keys),
                "duplicate_mentions": len(dup_mentions),
                "duplicate_source_pages": len(dup_pages),
                "verified_candidates_violation": int(bad_cands),
                "summaries_count": summaries_count,
                "entities_json_count": entities_json_count,
                "multi_reel_entities": multi_reel_entities,
                "tracking_stripped_pages": tracking_stripped_pages,
                "enrichment_counts": enrichment_counts,
                "url_results": url_results,
                "sample_item": sample_data,
                "tables_present": sorted(list(tables)),
            })
            return

        _emit({"error": f"Unknown operation: {op}", "code": "invalid_op"}, 2)
    finally:
        conn.close()


def main() -> None:
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError as exc:
        _emit({"error": f"Invalid JSON request: {exc.msg}", "code": "invalid_json"}, 2)
        return

    try:
        _run_op(payload)
    except sqlite3.OperationalError as exc:
        if _is_locked_error(exc):
            _emit(
                {
                    "error": "Database is temporarily locked by another operation. Please retry in a moment.",
                    "code": "db_locked",
                },
                5,
            )
            return
        _emit(
            {
                "error": f"Database error: {str(exc)[:200]}",
                "code": "db_error",
            },
            1,
        )
    except KeyError as exc:
        _emit({"error": f"Missing required record or field: {exc}", "code": "not_found"}, 4)
    except Exception as exc:
        _emit(
            {
                "error": f"{type(exc).__name__}: {str(exc)[:200]}",
                "code": "internal_error",
            },
            1,
        )


if __name__ == "__main__":
    main()
