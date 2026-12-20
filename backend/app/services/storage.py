import hashlib
import io
from pathlib import Path
import uuid

from cryptography.fernet import Fernet
import docx
import fitz  # pymupdf
from fastapi import HTTPException, status

from app.config import settings

ALLOWED_EXTENSIONS = {".docx", ".pdf", ".txt", ".md"}
MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024  # 20 MB

MIME_BY_EXT = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".md": "text/markdown",
}


def _get_fernet() -> Fernet:
    key = settings.FILE_ENCRYPTION_KEY
    if not key:
        raise RuntimeError("FILE_ENCRYPTION_KEY is not configured")
    return Fernet(key.encode("utf-8"))


def validate_upload(filename: str, content: bytes) -> tuple[str, str]:
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unsupported file type '{ext}'. Allowed: {', '.join(sorted(ALLOWED_EXTENSIONS))}",
        )
    if len(content) == 0 or len(content) > MAX_FILE_SIZE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"File size must be between 1 byte and {MAX_FILE_SIZE_BYTES // (1024 * 1024)} MB",
        )
    return ext, MIME_BY_EXT[ext]


def compute_sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def extract_text_from_bytes(ext: str, content: bytes) -> str:
    if ext == ".docx":
        doc = docx.Document(io.BytesIO(content))
        parts = [p.text for p in doc.paragraphs if p.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                parts.append(" | ".join(cell.text.strip() for cell in row.cells if cell.text.strip()))
        return "\n".join(parts)
    if ext == ".pdf":
        pdf = fitz.open(stream=content, filetype="pdf")
        pages = [page.get_text("text") for page in pdf]
        pdf.close()
        return "\n".join(pages)
    return content.decode("utf-8", errors="replace")


def save_encrypted_file(case_id: str, content: bytes) -> str:
    storage_root = Path(settings.ENCRYPTED_STORAGE_DIR).resolve()
    case_dir = storage_root / case_id
    case_dir.mkdir(parents=True, exist_ok=True)
    enc_path = case_dir / f"{uuid.uuid4()}.enc"
    encrypted_bytes = _get_fernet().encrypt(content)
    enc_path.write_bytes(encrypted_bytes)
    return str(enc_path)


def read_decrypted_file(encrypted_path: str) -> bytes:
    path = Path(encrypted_path)
    if not path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source unavailable")
    return _get_fernet().decrypt(path.read_bytes())
