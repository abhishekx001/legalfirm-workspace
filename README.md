# Vaidh Legal Workspace Prototype

Local collaborative legal document workspace built with **Next.js (TypeScript + Tailwind CSS + TipTap + Yjs)**, **Python (FastAPI + pycrdt)**, and **PostgreSQL (SQLAlchemy + Alembic)**.

---

## 1. Required Software & Supported OS

- **OS:** Windows 10 / 11 (also runs on Linux/macOS with standard Python/Node paths)
- **Python:** 3.13+
- **Node.js:** 20.x+ and npm 10+
- **Database:** PostgreSQL 16 (local install or `docker compose up -d` using `docker-compose.yml`)

---

## 2. Installation & Database Setup

### A. Database
1. Start PostgreSQL 16 on port `5432` and create a database named `vaidh_legal` (or run `docker compose up -d`).
2. Copy `backend/.env.example` to `backend/.env` and set:
   - `DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/vaidh_legal`
   - `FILE_ENCRYPTION_KEY=<generated Fernet key>` (generate with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`)
   - `DEMO_AI_MODE=true`
3. Copy `frontend/.env.example` to `frontend/.env.local`.

### B. Backend Setup
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
.\.venv\Scripts\alembic.exe upgrade head
.\.venv\Scripts\python.exe -m app.seed --reset
```

### C. Frontend Setup
```powershell
cd frontend
npm install
```

---

## 3. Starting the Application

Open two terminals:

- **Terminal 1 (FastAPI Backend):**
  ```powershell
  cd backend
  .\.venv\Scripts\uvicorn.exe app.main:app --reload
  ```
- **Terminal 2 (Next.js Frontend):**
  ```powershell
  cd frontend
  npm run dev
  ```

Open **`http://localhost:3000`** in separate browser profiles or tabs to test multiple users concurrently.

---

## 4. Seeded Test Accounts & Reset Command

All seeded accounts use the local test password **`vaidh-test-password`**:

| User | Email | Role | Permitted Cases |
| :--- | :--- | :--- | :--- |
| Maya Sen | `maya@mehtarao.example` | Partner (Mehta & Rao) | Sahyadri (`A-ACQ-001`), Aravali (`A-RESTRICTED-002`) |
| Arjun Rao | `arjun@mehtarao.example` | Editor (Mehta & Rao) | Sahyadri (`A-ACQ-001`), Aravali (`A-RESTRICTED-002`) |
| Nisha Verma | `nisha@mehtarao.example` | Editor (Mehta & Rao) | Sahyadri (`A-ACQ-001`) only |
| Kabir Das | `kabir@reviewer.example` | Invited Reviewer | Sahyadri (`A-ACQ-001`) only |
| Leena Shah | `leena@iyermenon.example` | Partner (Iyer & Menon) | Malabar (`B-MATTER-001`) only |

**Reset to starting state before any test scenario:**
```powershell
cd backend
.\.venv\Scripts\python.exe -m app.seed --reset
```

---

## 5. Running Automated Tests & Checks

```powershell
# Backend (19 tests covering Tasks 01-05)
cd backend
.\.venv\Scripts\pytest.exe -v

# Frontend TypeScript & Production Build
cd frontend
npm run build
```

---

## 6. Design Choices, Sync Timing & Limitations

- **Database Choice (PostgreSQL):** Chosen for ACID transactions in Task 04 atomic merges (preventing partial merges on crash) and strict relational permission checks.
- **Real-Time Collaboration (Yjs + `pycrdt` + `y-indexeddb`):** Chosen so concurrent/offline edits converge deterministically without silent data loss, while FastAPI re-checks active `CaseMembership` on every WebSocket connect and update.
- **Sync Latency Measurement:** Measured between User A's `yjs_update` send timestamp (`sent_at_ms`) and User B's browser receipt (`Last sync latency: X ms` displayed in the Demo tools drawer). On local loopback (`localhost`), typical sync latency is **10–45 ms** for persisted Yjs updates and **<5 ms** for in-memory cursor awareness.
- **Demo AI Mode:** Uses prepared replies and failure/delay simulation from `sample_data/ai_cases.json` (`DEMO_AI_MODE=true`); no external LLM or API keys are required.
- **Known Limitations:**
  - Removing a user's access blocks all future reads, edits, previews, downloads, and WebSocket syncs, but cannot erase a file the user already downloaded to their local disk.
  - DOCX export preserves headings, bullet/numbered lists, bold, italic, and UTF-8 Hindi text; custom Word fonts, margins, and page breaks may differ.
- **Reused Libraries:** FastAPI, SQLAlchemy, Alembic, `psycopg`, `cryptography` (Fernet), `PyJWT`, `pwdlib[argon2]`, `python-docx`, `PyMuPDF`, `pycrdt`, Next.js, React, Tailwind CSS, TipTap, Yjs, `y-indexeddb`.
- **AI Help & Limitations:**
  - AI coding assistance was used during development for boilerplate scaffolding, UI styling, and test generation; all functionality was verified via automated `pytest` suites and manual browser testing.
