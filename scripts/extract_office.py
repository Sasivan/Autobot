#!/usr/bin/env python3
"""
Local zero-dependency extractor for Office / EPUB ZIP-XML documents
(.docx, .xlsx, .pptx, .epub) used by Stage 1G of Hikidashi.

Outputs a single JSON document to stdout with:
  ok, format, title, author, description, created_at, modified_at,
  clean_text, headings, page_count, table_count, links,
  sheets (xlsx), file_entries (zip listing), provenance, error
"""

from __future__ import annotations

import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024  # 25 MB zip-bomb safety cap
MAX_TEXT_CHARS = 120_000
MAX_ENTRIES = 200
MAX_SHEETS = 20
MAX_SAMPLE_ROWS = 15
URL_RE = re.compile(r"https?://[^\s<>'\"\)\]]+", re.IGNORECASE)


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _read_zip_member(zf: zipfile.ZipFile, name: str, limit: int = 8 * 1024 * 1024) -> bytes:
    info = zf.getinfo(name)
    if info.file_size > limit:
        raise ValueError(f"ZIP member {name} exceeds {limit} bytes safety limit.")
    return zf.read(name)


def _check_zip_safety(zf: zipfile.ZipFile) -> None:
    total = sum(info.file_size for info in zf.infolist())
    if total > MAX_UNCOMPRESSED_BYTES:
        raise ValueError(f"Archive uncompressed size ({total} bytes) exceeds safety limit.")


def _parse_core_props(zf: zipfile.ZipFile) -> dict[str, str | None]:
    props: dict[str, str | None] = {
        "title": None,
        "author": None,
        "description": None,
        "created_at": None,
        "modified_at": None,
        "keywords": None,
    }
    if "docProps/core.xml" not in zf.namelist():
        return props
    try:
        root = ET.fromstring(_read_zip_member(zf, "docProps/core.xml", 512_000))
        for elem in root.iter():
            name = _local(elem.tag)
            txt = (elem.text or "").strip()
            if not txt:
                continue
            if name == "title":
                props["title"] = txt[:300]
            elif name == "creator":
                props["author"] = txt[:200]
            elif name in ("description", "subject"):
                if not props["description"]:
                    props["description"] = txt[:500]
            elif name == "created":
                props["created_at"] = txt[:64]
            elif name == "modified":
                props["modified_at"] = txt[:64]
            elif name == "keywords":
                props["keywords"] = txt[:300]
    except Exception:
        pass
    return props


def _extract_docx(zf: zipfile.ZipFile) -> dict:
    names = zf.namelist()
    props = _parse_core_props(zf)
    provenance: dict[str, str] = {}
    if props["title"]:
        provenance["title"] = "docProps/core.xml:title"
    if props["author"]:
        provenance["author"] = "docProps/core.xml:creator"
    if props["created_at"]:
        provenance["created_at"] = "docProps/core.xml:created"

    headings: list[dict] = []
    paragraphs: list[str] = []
    table_count = 0
    list_item_count = 0
    links: list[dict] = []

    if "word/_rels/document.xml.rels" in names:
        try:
            rels_root = ET.fromstring(_read_zip_member(zf, "word/_rels/document.xml.rels", 1_000_000))
            seen_u: set[str] = set()
            for rel in rels_root:
                target = rel.attrib.get("Target", "").strip()
                tmode = rel.attrib.get("TargetMode", "")
                if (tmode == "External" or target.startswith(("http://", "https://"))) and target not in seen_u:
                    seen_u.add(target)
                    links.append({"url": target[:600], "text": target[:120], "kind": "external"})
                    if len(links) >= 60:
                        break
        except Exception:
            pass

    if "word/document.xml" not in names:
        raise ValueError("DOCX archive is missing word/document.xml.")

    root = ET.fromstring(_read_zip_member(zf, "word/document.xml"))
    body = None
    for child in root:
        if _local(child.tag) == "body":
            body = child
            break
    if body is None:
        body = root

    for elem in body.iter():
        lname = _local(elem.tag)
        if lname == "tbl":
            table_count += 1
        elif lname == "p":
            style_val = ""
            is_list = False
            for sub in elem:
                if _local(sub.tag) == "pPr":
                    for pprop in sub:
                        pname = _local(pprop.tag)
                        if pname == "pStyle":
                            for ak, av in pprop.attrib.items():
                                if _local(ak) == "val":
                                    style_val = av
                        elif pname == "numPr":
                            is_list = True
            t_parts: list[str] = []
            for t in elem.iter():
                tl = _local(t.tag)
                if tl == "t" and t.text:
                    t_parts.append(t.text)
                elif tl == "tab":
                    t_parts.append("\t")
                elif tl == "br":
                    t_parts.append("\n")
            text = "".join(t_parts).strip()
            if not text:
                continue
            paragraphs.append(text)
            if is_list:
                list_item_count += 1
            m = re.match(r"(?:heading|title)\s*([1-6])?", style_val, re.IGNORECASE)
            if m:
                lvl = int(m.group(1)) if m.group(1) else 1
                lvl = min(3, max(1, lvl))
                headings.append({"level": lvl, "text": text[:200]})
                if len(headings) > 60:
                    headings = headings[:60]

    clean_text = "\n\n".join(paragraphs)[:MAX_TEXT_CHARS]
    provenance["clean_text"] = "word/document.xml"
    if links:
        provenance["links"] = "word/_rels/document.xml.rels"

    return {
        "ok": True,
        "format": "DOCX",
        "title": props["title"] or (headings[0]["text"] if headings else None),
        "author": props["author"],
        "description": props["description"],
        "created_at": props["created_at"],
        "modified_at": props["modified_at"],
        "keywords": [k.strip() for k in (props["keywords"] or "").split(",") if k.strip()][:20],
        "clean_text": clean_text,
        "headings": headings,
        "paragraph_count": len(paragraphs),
        "list_item_count": list_item_count,
        "table_count": table_count,
        "page_count": None,
        "links": links,
        "sheets": [],
        "file_entries": [{"path": n, "type": "blob", "size": zf.getinfo(n).file_size} for n in names[:MAX_ENTRIES]],
        "provenance": provenance,
    }


def _col_index(cell_ref: str) -> int:
    letters = "".join(ch for ch in cell_ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def _extract_xlsx(zf: zipfile.ZipFile) -> dict:
    names = zf.namelist()
    props = _parse_core_props(zf)
    provenance: dict[str, str] = {"clean_text": "xl/worksheets/*.xml"}
    if props["title"]:
        provenance["title"] = "docProps/core.xml:title"
    if props["author"]:
        provenance["author"] = "docProps/core.xml:creator"

    shared_strings: list[str] = []
    if "xl/sharedStrings.xml" in names:
        try:
            ss_root = ET.fromstring(_read_zip_member(zf, "xl/sharedStrings.xml"))
            for si in ss_root:
                if _local(si.tag) == "si":
                    txt = "".join(t.text or "" for t in si.iter() if _local(t.tag) == "t")
                    shared_strings.append(txt)
        except Exception:
            pass

    sheet_names: list[str] = []
    if "xl/workbook.xml" in names:
        try:
            wb_root = ET.fromstring(_read_zip_member(zf, "xl/workbook.xml", 1_000_000))
            for elem in wb_root.iter():
                if _local(elem.tag) == "sheet":
                    nm = elem.attrib.get("name")
                    if nm:
                        sheet_names.append(nm)
        except Exception:
            pass

    ws_files = sorted(n for n in names if re.match(r"^xl/worksheets/sheet\d+\.xml$", n))
    sheets_out: list[dict] = []
    text_blocks: list[str] = []
    headings: list[dict] = []

    for i, wf in enumerate(ws_files[:MAX_SHEETS]):
        sname = sheet_names[i] if i < len(sheet_names) else Path(wf).stem
        headings.append({"level": 2, "text": f"Sheet: {sname}"})
        rows_data: list[list[str]] = []
        max_cols = 0
        try:
            ws_root = ET.fromstring(_read_zip_member(zf, wf))
            for row_el in ws_root.iter():
                if _local(row_el.tag) != "row":
                    continue
                row_vals: dict[int, str] = {}
                for c_el in row_el:
                    if _local(c_el.tag) != "c":
                        continue
                    ref = c_el.attrib.get("r", "A1")
                    c_idx = _col_index(ref)
                    c_type = c_el.attrib.get("t", "")
                    val = ""
                    if c_type == "inlineStr":
                        val = "".join(t.text or "" for t in c_el.iter() if _local(t.tag) == "t")
                    else:
                        v_el = next((x for x in c_el if _local(x.tag) == "v"), None)
                        if v_el is not None and v_el.text is not None:
                            if c_type == "s":
                                try:
                                    si_idx = int(v_el.text)
                                    val = shared_strings[si_idx] if 0 <= si_idx < len(shared_strings) else ""
                                except ValueError:
                                    val = v_el.text
                            else:
                                val = v_el.text
                    row_vals[c_idx] = val.strip()
                    if c_idx + 1 > max_cols:
                        max_cols = c_idx + 1
                if row_vals:
                    width = min(max_cols, 20)
                    rows_data.append([row_vals.get(ci, "") for ci in range(width)])
        except Exception:
            pass

        sample = rows_data[:MAX_SAMPLE_ROWS]
        sheets_out.append({
            "name": sname,
            "row_count": len(rows_data),
            "col_count": max_cols,
            "sample_rows": sample,
        })
        lines = [f"## {sname} ({len(rows_data)} rows x {max_cols} cols)"]
        for r in sample:
            lines.append(" | ".join(r))
        text_blocks.append("\n".join(lines))

    return {
        "ok": True,
        "format": "XLSX",
        "title": props["title"],
        "author": props["author"],
        "description": props["description"],
        "created_at": props["created_at"],
        "modified_at": props["modified_at"],
        "keywords": [k.strip() for k in (props["keywords"] or "").split(",") if k.strip()][:20],
        "clean_text": "\n\n".join(text_blocks)[:MAX_TEXT_CHARS],
        "headings": headings[:60],
        "paragraph_count": sum(s["row_count"] for s in sheets_out),
        "list_item_count": 0,
        "table_count": len(sheets_out),
        "page_count": len(sheets_out),
        "links": [],
        "sheets": sheets_out,
        "file_entries": [{"path": n, "type": "blob", "size": zf.getinfo(n).file_size} for n in names[:MAX_ENTRIES]],
        "provenance": provenance,
    }


def _extract_pptx(zf: zipfile.ZipFile) -> dict:
    names = zf.namelist()
    props = _parse_core_props(zf)
    slide_files = sorted(
        (n for n in names if re.match(r"^ppt/slides/slide\d+\.xml$", n)),
        key=lambda x: int(re.search(r"slide(\d+)\.xml", x).group(1)),
    )
    headings: list[dict] = []
    blocks: list[str] = []
    for idx, sf in enumerate(slide_files[:100], start=1):
        try:
            root = ET.fromstring(_read_zip_member(zf, sf))
            texts = [t.text.strip() for t in root.iter() if _local(t.tag) == "t" and t.text and t.text.strip()]
        except Exception:
            texts = []
        slide_title = texts[0][:120] if texts else f"Slide {idx}"
        headings.append({"level": 2, "text": f"Slide {idx}: {slide_title}"})
        if texts:
            blocks.append(f"[Slide {idx}]\n" + "\n".join(texts))

    provenance: dict[str, str] = {"clean_text": "ppt/slides/slide*.xml"}
    if props["title"]:
        provenance["title"] = "docProps/core.xml:title"
    if props["author"]:
        provenance["author"] = "docProps/core.xml:creator"

    return {
        "ok": True,
        "format": "PPTX",
        "title": props["title"] or (headings[0]["text"] if headings else None),
        "author": props["author"],
        "description": props["description"],
        "created_at": props["created_at"],
        "modified_at": props["modified_at"],
        "keywords": [k.strip() for k in (props["keywords"] or "").split(",") if k.strip()][:20],
        "clean_text": "\n\n".join(blocks)[:MAX_TEXT_CHARS],
        "headings": headings[:60],
        "paragraph_count": len(blocks),
        "list_item_count": 0,
        "table_count": 0,
        "page_count": len(slide_files),
        "links": [],
        "sheets": [],
        "file_entries": [{"path": n, "type": "blob", "size": zf.getinfo(n).file_size} for n in names[:MAX_ENTRIES]],
        "provenance": provenance,
    }


def _extract_epub(zf: zipfile.ZipFile) -> dict:
    names = zf.namelist()
    title = None
    author = None
    desc = None
    provenance: dict[str, str] = {}
    opf_files = [n for n in names if n.lower().endswith(".opf")]
    if opf_files:
        try:
            root = ET.fromstring(_read_zip_member(zf, opf_files[0], 1_000_000))
            for elem in root.iter():
                nm = _local(elem.tag)
                txt = (elem.text or "").strip()
                if not txt:
                    continue
                if nm == "title" and not title:
                    title = txt[:300]
                    provenance["title"] = f"{opf_files[0]}:dc:title"
                elif nm == "creator" and not author:
                    author = txt[:200]
                    provenance["author"] = f"{opf_files[0]}:dc:creator"
                elif nm == "description" and not desc:
                    desc = txt[:500]
        except Exception:
            pass

    xhtml_files = sorted(n for n in names if n.lower().endswith((".xhtml", ".html", ".htm")))
    blocks: list[str] = []
    for xf in xhtml_files[:40]:
        try:
            raw = _read_zip_member(zf, xf, 1_500_000).decode("utf-8", errors="ignore")
            raw = re.sub(r"<(script|style)\b[^>]*>.*?</\1>", " ", raw, flags=re.IGNORECASE | re.DOTALL)
            txt = re.sub(r"<[^>]+>", " ", raw)
            txt = re.sub(r"\s+", " ", txt).strip()
            if txt:
                blocks.append(txt)
        except Exception:
            pass
    provenance["clean_text"] = "epub:xhtml_content"

    return {
        "ok": True,
        "format": "EPUB",
        "title": title,
        "author": author,
        "description": desc,
        "created_at": None,
        "modified_at": None,
        "keywords": [],
        "clean_text": "\n\n".join(blocks)[:MAX_TEXT_CHARS],
        "headings": [],
        "paragraph_count": len(blocks),
        "list_item_count": 0,
        "table_count": 0,
        "page_count": len(xhtml_files),
        "links": [],
        "sheets": [],
        "file_entries": [{"path": n, "type": "blob", "size": zf.getinfo(n).file_size} for n in names[:MAX_ENTRIES]],
        "provenance": provenance,
    }


def main() -> int:
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "Usage: extract_office.py <file_path> <ext>"}))
        return 1
    file_path = Path(sys.argv[1])
    ext = sys.argv[2].lower().lstrip(".")
    if not file_path.is_file():
        print(json.dumps({"ok": False, "error": "File does not exist."}))
        return 1

    try:
        with zipfile.ZipFile(file_path, "r") as zf:
            _check_zip_safety(zf)
            if ext == "docx":
                out = _extract_docx(zf)
            elif ext == "xlsx":
                out = _extract_xlsx(zf)
            elif ext == "pptx":
                out = _extract_pptx(zf)
            elif ext == "epub":
                out = _extract_epub(zf)
            else:
                out = {"ok": False, "error": f"Unsupported ZIP document extension: .{ext}"}
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except zipfile.BadZipFile:
        print(json.dumps({"ok": False, "error": f"Invalid or corrupted .{ext} archive."}))
        return 1
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)[:300]}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
