from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List

import json
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .db import get_session
from .models import PromptTemplate, Report, Server, ServerConfig
from .crypto import decrypt_optional, encrypt_optional
from .schemas import (
    CollectReq,
    DatabasesOut,
    InstallAgentReq,
    PromptTemplateIn,
    PromptTemplateOut,
    ReportOut,
    ServerCreate,
    ServerConfigIn,
    ServerConfigOut,
    ServerOut,
)
from .services.runner import (
    agent_collect,
    agent_list_databases,
    install_agent_via_ssh,
)

router = APIRouter(tags=["default"])


# -----------------------
# Servers
# -----------------------

@router.get("/servers", response_model=List[ServerOut])
async def list_servers(session: AsyncSession = Depends(get_session)):
    result = await session.execute(select(Server).order_by(Server.created_at.desc()))
    servers = result.scalars().all()
    return [ServerOut.model_validate(s) for s in servers]


@router.post("/servers", response_model=ServerOut)
async def create_server(payload: ServerCreate, session: AsyncSession = Depends(get_session)):
    srv = Server(
        name=payload.name,
        ip=payload.ip,
        agent_url=payload.resolved_agent_url(),
        status="unknown",
        created_at=datetime.utcnow(),
    )
    session.add(srv)
    await session.commit()
    await session.refresh(srv)

    # optional persisted config
    if payload.config is not None:
        cfg = ServerConfig(
            server_id=srv.id,
            pg_host=payload.config.pg_host,
            pg_port=payload.config.pg_port,
            pg_user=payload.config.pg_user,
            pg_password_enc=encrypt_optional(payload.config.pg_password) or "",
            pg_database=payload.config.pg_database,
            agent_port=payload.config.agent_port,
            max_statements=payload.config.max_statements,
            llm_base_url=payload.config.llm_base_url,
            llm_model=payload.config.llm_model,
            llm_api_key_enc=encrypt_optional(payload.config.llm_api_key) or "",
            created_at=datetime.utcnow(),
            updated_at=datetime.utcnow(),
        )
        session.add(cfg)
        await session.commit()
    return ServerOut.model_validate(srv)


@router.delete("/servers/{server_id}")
async def delete_server(server_id: str, session: AsyncSession = Depends(get_session)):
    srv: Server | None = await session.get(Server, server_id)
    if not srv:
        raise HTTPException(status_code=404, detail="server not found")

    # delete related data (reports + config) explicitly for clarity
    await session.execute(Report.__table__.delete().where(Report.server_id == server_id))
    await session.execute(ServerConfig.__table__.delete().where(ServerConfig.server_id == server_id))
    await session.delete(srv)
    await session.commit()
    return {"ok": True}


@router.get("/servers/{server_id}/config", response_model=ServerConfigOut)
async def get_server_config(server_id: str, session: AsyncSession = Depends(get_session)):
    cfg = (await session.execute(select(ServerConfig).where(ServerConfig.server_id == server_id))).scalars().first()
    if not cfg:
        raise HTTPException(status_code=404, detail="server config not found")
    return ServerConfigOut(
        id=cfg.id,
        server_id=cfg.server_id,
        pg_host=cfg.pg_host,
        pg_port=cfg.pg_port,
        pg_user=cfg.pg_user,
        pg_database=cfg.pg_database,
        agent_port=cfg.agent_port,
        max_statements=cfg.max_statements,
        llm_base_url=cfg.llm_base_url,
        llm_model=cfg.llm_model,
        has_pg_password=bool(cfg.pg_password_enc),
        has_llm_api_key=bool(cfg.llm_api_key_enc),
        created_at=cfg.created_at,
        updated_at=cfg.updated_at,
    )


@router.put("/servers/{server_id}/config", response_model=ServerConfigOut)
async def upsert_server_config(server_id: str, payload: ServerConfigIn, session: AsyncSession = Depends(get_session)):
    srv: Server | None = await session.get(Server, server_id)
    if not srv:
        raise HTTPException(status_code=404, detail="server not found")

    cfg = (await session.execute(select(ServerConfig).where(ServerConfig.server_id == server_id))).scalars().first()
    now = datetime.utcnow()
    if not cfg:
        cfg = ServerConfig(
            server_id=server_id,
            created_at=now,
            updated_at=now,
            pg_host=payload.pg_host,
            pg_port=payload.pg_port,
            pg_user=payload.pg_user,
            pg_password_enc=encrypt_optional(payload.pg_password) or "",
            pg_database=payload.pg_database,
            agent_port=payload.agent_port,
            max_statements=payload.max_statements,
            llm_base_url=payload.llm_base_url,
            llm_model=payload.llm_model,
            llm_api_key_enc=encrypt_optional(payload.llm_api_key) or "",
        )
        session.add(cfg)
    else:
        cfg.pg_host = payload.pg_host
        cfg.pg_port = payload.pg_port
        cfg.pg_user = payload.pg_user
        cfg.pg_password_enc = encrypt_optional(payload.pg_password) or ""
        cfg.pg_database = payload.pg_database
        cfg.agent_port = payload.agent_port
        cfg.max_statements = payload.max_statements
        cfg.llm_base_url = payload.llm_base_url
        cfg.llm_model = payload.llm_model
        cfg.llm_api_key_enc = encrypt_optional(payload.llm_api_key) or ""
        cfg.updated_at = now

    await session.commit()
    await session.refresh(cfg)
    return await get_server_config(server_id, session)


@router.post("/servers/{server_id}/install-agent", response_model=ServerOut)
async def install_agent(server_id: str, payload: InstallAgentReq, session: AsyncSession = Depends(get_session)):
    srv: Server | None = await session.get(Server, server_id)
    if not srv:
        raise HTTPException(status_code=404, detail="server not found")

    cfg = (await session.execute(select(ServerConfig).where(ServerConfig.server_id == server_id))).scalars().first()
    if not cfg:
        raise HTTPException(status_code=400, detail="server has no config yet. Fill Postgres + LLM settings first.")

    # build a lightweight object with attributes expected by runner._install_agent_over_ssh_sync
    class _Req:
        pass

    req = _Req()
    req.ssh_user = payload.ssh_user
    req.ssh_port = payload.ssh_port
    req.ssh_auth = payload.ssh_auth

    req.pg_host = cfg.pg_host
    req.pg_port = cfg.pg_port
    req.pg_user = cfg.pg_user
    req.pg_password = decrypt_optional(cfg.pg_password_enc) or ""
    req.pg_database = cfg.pg_database

    req.agent_port = cfg.agent_port
    req.max_statements = cfg.max_statements
    # runner currently expects `model` and `openai_api_key` fields.
    # We pass OpenAI-compatible settings; agent supports base_url too.
    req.model = cfg.llm_model
    req.openai_api_key = decrypt_optional(cfg.llm_api_key_enc) or ""
    req.llm_base_url = cfg.llm_base_url

    try:
        agent_url = await install_agent_via_ssh(server_ip=srv.ip, req=req)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"ssh install failed: {e}")

    srv.agent_url = agent_url
    srv.status = "ok"
    await session.commit()
    await session.refresh(srv)
    return ServerOut.model_validate(srv)


# -----------------------
# Databases
# -----------------------

@router.get("/servers/{server_id}/databases", response_model=DatabasesOut)
async def get_server_databases(server_id: str, session: AsyncSession = Depends(get_session)):
    srv: Server | None = await session.get(Server, server_id)
    if not srv:
        raise HTTPException(status_code=404, detail="server not found")

    try:
        dbs = await agent_list_databases(srv.agent_url)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"agent error: {e}")

    return DatabasesOut(databases=dbs)


# -----------------------
# Collect + report
# -----------------------

@router.post("/servers/{server_id}/collect", response_model=ReportOut)
async def collect_server(server_id: str, payload: CollectReq, session: AsyncSession = Depends(get_session)):
    srv: Server | None = await session.get(Server, server_id)
    if not srv:
        raise HTTPException(status_code=404, detail="server not found")

    # 1) collect from agent
    # prompt resolution: template -> text
    prompt_text: str | None = payload.prompt_text
    if payload.prompt_id:
        tmpl: PromptTemplate | None = await session.get(PromptTemplate, payload.prompt_id)
        if not tmpl:
            raise HTTPException(status_code=400, detail="prompt template not found")
        prompt_text = tmpl.content

    try:
        report_payload = await agent_collect(
            srv.agent_url,
            databases=payload.databases,
            blocks=payload.blocks,
            prompt_text=prompt_text,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"agent error: {e}")

    # 2) persist report
    rep = Report(
        server_id=server_id,
        created_at=datetime.utcnow(),
        databases=payload.databases,
        blocks=payload.blocks,
        report=report_payload,
    )
    session.add(rep)
    await session.commit()
    await session.refresh(rep)

    # 3) return for UI
    return ReportOut(
        id=rep.id,
        server_id=server_id,
        created_at=rep.created_at,
        databases=rep.databases,
        blocks=rep.blocks,
        payload=rep.report,
        # если в schemas ReportOut всё ещё требует report — добавь строку ниже:
        # report=rep.report,
    )


# -----------------------
# Prompt templates
# -----------------------


@router.get("/prompts", response_model=List[PromptTemplateOut])
async def list_prompts(session: AsyncSession = Depends(get_session)):
    result = await session.execute(select(PromptTemplate).order_by(PromptTemplate.updated_at.desc()))
    items = result.scalars().all()
    return [PromptTemplateOut.model_validate(p) for p in items]


@router.post("/prompts", response_model=PromptTemplateOut)
async def create_prompt(payload: PromptTemplateIn, session: AsyncSession = Depends(get_session)):
    now = datetime.utcnow()
    p = PromptTemplate(name=payload.name, scope=payload.scope or "*", content=payload.content, created_at=now, updated_at=now)
    session.add(p)
    await session.commit()
    await session.refresh(p)
    return PromptTemplateOut.model_validate(p)


@router.put("/prompts/{prompt_id}", response_model=PromptTemplateOut)
async def update_prompt(prompt_id: str, payload: PromptTemplateIn, session: AsyncSession = Depends(get_session)):
    p: PromptTemplate | None = await session.get(PromptTemplate, prompt_id)
    if not p:
        raise HTTPException(status_code=404, detail="prompt not found")
    p.name = payload.name
    p.scope = payload.scope or "*"
    p.content = payload.content
    p.updated_at = datetime.utcnow()
    await session.commit()
    await session.refresh(p)
    return PromptTemplateOut.model_validate(p)


@router.delete("/prompts/{prompt_id}")
async def delete_prompt(prompt_id: str, session: AsyncSession = Depends(get_session)):
    p: PromptTemplate | None = await session.get(PromptTemplate, prompt_id)
    if not p:
        raise HTTPException(status_code=404, detail="prompt not found")
    await session.delete(p)
    await session.commit()
    return {"ok": True}

@router.get("/servers/{server_id}/reports/latest", response_model=ReportOut)
async def latest_report(server_id: str, session: AsyncSession = Depends(get_session)):
    q = (
        Report.__table__
        .select()
        .where(Report.server_id == server_id)
        .order_by(Report.created_at.desc())
        .limit(1)
    )
    rows = (await session.execute(q)).fetchall()
    if not rows:
        raise HTTPException(status_code=404, detail="no reports yet")
    rep: Report = rows[0][0]

    return ReportOut(
        id=rep.id,
        server_id=server_id,
        created_at=rep.created_at,
        databases=rep.databases,
        blocks=rep.blocks,
        payload=rep.report,  # fixed: removed stray comma
    )


# -----------------------
# Report view helpers (for UI)
# -----------------------

def _mk_target(action: Dict[str, Any]) -> str:
    t = action.get("type") or "UNKNOWN"
    if t == "ALTER_SYSTEM":
        setting = action.get("setting") or ""
        return f"setting:{setting}" if setting else "setting"
    schema = action.get("schema") or ""
    table = action.get("table") or ""
    column = action.get("column") or ""
    if schema and table and column:
        return f"{schema}.{table}({column})"
    if schema and table:
        return f"{schema}.{table}"
    return action.get("target") or t


@router.get("/reports/{report_id}/actions")
async def report_actions(report_id: str, session: AsyncSession = Depends(get_session)):
    """
    UI expects:
      GET /api/reports/{id}/actions -> ReportAction[]
    We derive actions from agent payload:
      payload.actions (preferred) OR payload.blocks[].actions (fallback)
    """
    rep: Report | None = await session.get(Report, report_id)
    if not rep:
        raise HTTPException(status_code=404, detail="report not found")

    payload = rep.report or {}

    actions = payload.get("actions")
    if not actions:
        # fallback: scan blocks
        blocks = payload.get("blocks") or []
        if isinstance(blocks, dict):
            blocks = [blocks]
        actions = []
        for b in blocks:
            if isinstance(b, dict):
                actions.extend(b.get("actions") or [])

    out: List[Dict[str, Any]] = []
    for i, a in enumerate(actions or []):
        if not isinstance(a, dict):
            continue
        out.append(
            {
                "id": f"{report_id}:{i}",
                "report_id": report_id,
                "type": a.get("type", "NOOP"),
                "target": _mk_target(a),
                "risk": a.get("risk", "low"),
                "reason": a.get("reason", ""),
                "raw": a,
            }
        )
    return out


@router.get("/reports/{report_id}/download")
async def download_report(report_id: str, session: AsyncSession = Depends(get_session)):
    """
    UI expects:
      GET /api/reports/{id}/download -> attachment JSON
    """
    rep: Report | None = await session.get(Report, report_id)
    if not rep:
        raise HTTPException(status_code=404, detail="report not found")

    content = json.dumps(rep.report or {}, ensure_ascii=False, indent=2).encode("utf-8")
    return Response(
        content,
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="report_{report_id}.json"'},
    )
