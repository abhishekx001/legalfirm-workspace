from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    DATABASE_URL: str = "postgresql+psycopg://vaidh:vaidh_dev_password@localhost:5432/vaidh_legal"
    JWT_SECRET_KEY: str = "local-dev-jwt-secret-do-not-use-in-prod"
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_MINUTES: int = 480
    FILE_ENCRYPTION_KEY: str = ""
    ENCRYPTED_STORAGE_DIR: str = "./storage/encrypted"
    SAMPLE_DATA_DIR: str = "../sample_data"
    DEMO_AI_MODE: bool = True
    FRONTEND_ORIGIN: str = "http://localhost:3000"


settings = Settings()
