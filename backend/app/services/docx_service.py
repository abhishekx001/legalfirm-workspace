import io
import uuid

import docx
from docx.shared import Pt


def _runs_to_tiptap_content(paragraph) -> list[dict]:
    nodes: list[dict] = []
    for run in paragraph.runs:
        if not run.text:
            continue
        marks = []
        if run.bold:
            marks.append({"type": "bold"})
        if run.italic:
            marks.append({"type": "italic"})
        node: dict = {"type": "text", "text": run.text}
        if marks:
            node["marks"] = marks
        nodes.append(node)
    if not nodes and paragraph.text:
        nodes.append({"type": "text", "text": paragraph.text})
    return nodes


def docx_bytes_to_tiptap(raw_bytes: bytes) -> dict:
    """Convert a .docx file into TipTap JSON preserving headings, lists, bold, italic, Hindi, and paraIds."""
    doc = docx.Document(io.BytesIO(raw_bytes))
    content: list[dict] = []
    pending_list: dict | None = None

    def flush_list():
        nonlocal pending_list
        if pending_list is not None:
            content.append(pending_list)
            pending_list = None

    for p in doc.paragraphs:
        if not p.text.strip():
            continue
        style_name = (p.style.name if p.style else "Normal") or "Normal"
        inline = _runs_to_tiptap_content(p)
        para_id = str(uuid.uuid4())

        if style_name.startswith("List Bullet"):
            if not pending_list or pending_list["type"] != "bulletList":
                flush_list()
                pending_list = {"type": "bulletList", "content": []}
            pending_list["content"].append(
                {
                    "type": "listItem",
                    "attrs": {"paraId": para_id},
                    "content": [{"type": "paragraph", "attrs": {"paraId": para_id}, "content": inline}],
                }
            )
            continue

        if style_name.startswith("List Number"):
            if not pending_list or pending_list["type"] != "orderedList":
                flush_list()
                pending_list = {"type": "orderedList", "content": []}
            pending_list["content"].append(
                {
                    "type": "listItem",
                    "attrs": {"paraId": para_id},
                    "content": [{"type": "paragraph", "attrs": {"paraId": para_id}, "content": inline}],
                }
            )
            continue

        flush_list()
        if style_name == "Title" or style_name == "Heading 1":
            content.append({"type": "heading", "attrs": {"level": 1, "paraId": para_id}, "content": inline})
        elif style_name == "Heading 2":
            content.append({"type": "heading", "attrs": {"level": 2, "paraId": para_id}, "content": inline})
        elif style_name == "Heading 3":
            content.append({"type": "heading", "attrs": {"level": 3, "paraId": para_id}, "content": inline})
        else:
            content.append({"type": "paragraph", "attrs": {"paraId": para_id}, "content": inline})

    flush_list()
    if not content:
        content.append({"type": "paragraph", "attrs": {"paraId": str(uuid.uuid4())}, "content": []})

    return {"type": "doc", "content": content}


def _add_tiptap_runs(paragraph, inline_nodes: list[dict] | None) -> None:
    if not inline_nodes:
        return
    for node in inline_nodes:
        if node.get("type") != "text":
            continue
        text = node.get("text", "")
        run = paragraph.add_run(text)
        marks = {m.get("type") for m in node.get("marks", [])}
        if "bold" in marks:
            run.bold = True
        if "italic" in marks:
            run.italic = True


def tiptap_to_docx_bytes(content_json: dict) -> bytes:
    """Export TipTap JSON back to .docx preserving headings, lists, bold, italic, and UTF-8 Hindi."""
    doc = docx.Document()
    normal_style = doc.styles["Normal"]
    normal_style.font.size = Pt(11)

    for block in content_json.get("content", []):
        btype = block.get("type")
        if btype == "heading":
            level = block.get("attrs", {}).get("level", 2)
            level = max(1, min(3, int(level)))
            p = doc.add_heading(level=level)
            _add_tiptap_runs(p, block.get("content"))
        elif btype == "paragraph":
            p = doc.add_paragraph()
            _add_tiptap_runs(p, block.get("content"))
        elif btype in ("bulletList", "orderedList"):
            style = "List Bullet" if btype == "bulletList" else "List Number"
            for item in block.get("content", []):
                inner_paras = item.get("content", [])
                if not inner_paras:
                    doc.add_paragraph(style=style)
                    continue
                for idx, inner in enumerate(inner_paras):
                    p = doc.add_paragraph(style=style if idx == 0 else "Normal")
                    _add_tiptap_runs(p, inner.get("content"))

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def ensure_para_ids(content_json: dict) -> dict:
    """Ensure every top-level block and list item paragraph has a non-empty paraId."""
    for block in content_json.get("content", []):
        attrs = block.setdefault("attrs", {})
        if not attrs.get("paraId"):
            attrs["paraId"] = str(uuid.uuid4())
        if block.get("type") in ("bulletList", "orderedList"):
            for item in block.get("content", []):
                iattrs = item.setdefault("attrs", {})
                if not iattrs.get("paraId"):
                    iattrs["paraId"] = str(uuid.uuid4())
                for inner in item.get("content", []):
                    p_attrs = inner.setdefault("attrs", {})
                    if not p_attrs.get("paraId"):
                        p_attrs["paraId"] = iattrs["paraId"]
    return content_json


def extract_para_ids(content_json: dict) -> set[str]:
    ids: set[str] = set()
    for block in content_json.get("content", []):
        pid = block.get("attrs", {}).get("paraId")
        if pid:
            ids.add(pid)
        if block.get("type") in ("bulletList", "orderedList"):
            for item in block.get("content", []):
                ipid = item.get("attrs", {}).get("paraId")
                if ipid:
                    ids.add(ipid)
                for inner in item.get("content", []):
                    ppid = inner.get("attrs", {}).get("paraId")
                    if ppid:
                        ids.add(ppid)
    return ids


def tiptap_to_plain_text(content_json: dict) -> str:
    lines: list[str] = []

    def collect_text(nodes: list[dict] | None) -> str:
        if not nodes:
            return ""
        return "".join(n.get("text", "") for n in nodes if n.get("type") == "text")

    for block in content_json.get("content", []):
        btype = block.get("type")
        if btype in ("heading", "paragraph"):
            txt = collect_text(block.get("content"))
            if txt:
                lines.append(txt)
        elif btype in ("bulletList", "orderedList"):
            for item in block.get("content", []):
                for inner in item.get("content", []):
                    txt = collect_text(inner.get("content"))
                    if txt:
                        lines.append(txt)
    return "\n".join(lines)
