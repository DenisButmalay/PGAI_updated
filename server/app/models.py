from __future__ import annotations

import uuid
from datetime import datetime
from typing import List, Any, Dict

from sqlalchemy import String, DateTime, ForeignKey, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def gen_id() -> str:
    return str(uuid.uuid4())


class Server(Base):
    __tablename__ = "servers"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=gen_id)
    name: Mapped[str] = mapped_column(String, nullable=False)
    ip: Mapped[str] = mapped_column(String, nullable=False)
    agent_url: Mapped[str] = mapped_column(String, nullable=False)
    status: Mapped[str] = mapped_column(String, nullable=False, default="unknown")
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)


class ServerConfig(Base):
    """All settings configured via UI and stored in DB.

    Secrets are stored encrypted-at-rest (see server/app/crypto.py).
    """

    __tablename__ = "server_configs"
    __table_args__ = (UniqueConstraint("server_id", name="uq_server_configs_server_id"),)

    id: Mapped[str] = mapped_column(String, primary_key=True, default=gen_id)
    server_id: Mapped[str] = mapped_column(
        String,
        ForeignKey("servers.id", ondelete="CASCADE"),
        nullable=False,
    )

    # Postgres connection (used by the agent)
    pg_host: Mapped[str] = mapped_column(String, nullable=False, default="127.0.0.1")
    pg_port: Mapped[int] = mapped_column(nullable=False, default=5432)
    pg_user: Mapped[str] = mapped_column(String, nullable=False)
    pg_password_enc: Mapped[str] = mapped_column(String, nullable=False)
    pg_database: Mapped[str] = mapped_column(String, nullable=False, default="postgres")

    # Agent runtime
    agent_port: Mapped[int] = mapped_column(nullable=False, default=8010)
    max_statements: Mapped[int] = mapped_column(nullable=False, default=50)

    # LLM settings (OpenAI-compatible)
    llm_base_url: Mapped[str] = mapped_column(String, nullable=False, default="https://api.openai.com/v1")
    llm_model: Mapped[str] = mapped_column(String, nullable=False, default="gpt-4o-mini")
    llm_api_key_enc: Mapped[str] = mapped_column(String, nullable=False)

    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)


class PromptTemplate(Base):
    __tablename__ = "prompt_templates"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=gen_id)
    name: Mapped[str] = mapped_column(String, nullable=False)
    # "*" = global, otherwise block name (e.g. wal_replication)
    scope: Mapped[str] = mapped_column(String, nullable=False, default="*")
    content: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)


class Report(Base):
    __tablename__ = "reports"

    id: Mapped[str] = mapped_column(String, primary_key=True, default=gen_id)
    server_id: Mapped[str] = mapped_column(String, ForeignKey("servers.id"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=datetime.utcnow)

    # сохраняем выбор и результат в JSONB (простое и универсальное)
    databases: Mapped[List[str]] = mapped_column(JSONB, nullable=False, default=list)
    blocks: Mapped[List[str]] = mapped_column(JSONB, nullable=False, default=list)
    report: Mapped[Dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
