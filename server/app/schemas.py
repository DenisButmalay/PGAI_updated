from __future__ import annotations

from datetime import datetime
from typing import Optional, Literal, List, Dict, Any
from pydantic import BaseModel, Field


class ServerCreate(BaseModel):
    name: str
    ip: str
    agent_url: Optional[str] = None

    # persisted config (configured via UI)
    config: Optional["ServerConfigIn"] = None

    def resolved_agent_url(self) -> str:
        return self.agent_url or f"http://{self.ip}:8010"


class ServerOut(BaseModel):
    id: str
    name: str
    ip: str
    agent_url: str
    status: str
    created_at: datetime

    class Config:
        from_attributes = True


class DatabasesOut(BaseModel):
    databases: List[str]


class CollectReq(BaseModel):
    databases: List[str] = Field(default_factory=lambda: ["all"])
    blocks: List[str] = Field(default_factory=lambda: ["all"])
    # Either pick a saved template or provide a one-off prompt override.
    prompt_id: Optional[str] = None
    prompt_text: Optional[str] = None


class ServerConfigIn(BaseModel):
    # Postgres connection (used by the agent)
    pg_host: str = "127.0.0.1"
    pg_port: int = 5432
    pg_user: str
    pg_password: str
    pg_database: str = "postgres"

    # Agent runtime
    agent_port: int = 8010
    max_statements: int = 50

    # LLM settings (OpenAI-compatible)
    llm_base_url: str = "https://api.openai.com/v1"
    llm_model: str = "gpt-4o-mini"
    llm_api_key: str


class ServerConfigOut(BaseModel):
    id: str
    server_id: str
    pg_host: str
    pg_port: int
    pg_user: str
    pg_database: str
    agent_port: int
    max_statements: int
    llm_base_url: str
    llm_model: str
    # never return secrets
    has_pg_password: bool
    has_llm_api_key: bool
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class ReportOut(BaseModel):
    id: str
    server_id: str
    created_at: datetime
    databases: List[str]
    blocks: List[str]
    payload: Dict[str, Any]
    report: Dict[str, Any] | None = None

    class Config:
        from_attributes = True


# SSH install (оставим на будущее, чтобы UI не ломать)
class SSHAuth(BaseModel):
    type: Literal["password", "private_key"] = "password"
    password: Optional[str] = None
    private_key: Optional[str] = None


class InstallAgentReq(BaseModel):
    ssh_user: str
    ssh_port: int = 22
    ssh_auth: SSHAuth


class PromptTemplateIn(BaseModel):
    name: str
    scope: str = "*"  # "*" or block name
    content: str


class PromptTemplateOut(BaseModel):
    id: str
    name: str
    scope: str
    content: str
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True
