from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.routes import ai, auth, cases, collab, documents, editor, merges

app = FastAPI(
    title="Vaidh Legal Workspace API",
    version="0.1.0",
    description="Collaborative legal document workspace prototype",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.FRONTEND_ORIGIN, "http://127.0.0.1:3000", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(cases.router)
app.include_router(documents.router)
app.include_router(editor.router)
app.include_router(collab.router)
app.include_router(merges.router)
app.include_router(ai.router)


@app.get("/health")
def health_check():
    return {"status": "ok", "demo_ai_mode": settings.DEMO_AI_MODE}
