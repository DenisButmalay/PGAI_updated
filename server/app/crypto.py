from __future__ import annotations

import base64
import os
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken


def _get_fernet() -> Fernet:
    """One place to manage encryption-at-rest for secrets stored in DB.

    SERVER_SECRET_KEY must be a urlsafe base64-encoded 32-byte key.
    Generate once:
        python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
    """
    key = os.getenv("SERVER_SECRET_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "SERVER_SECRET_KEY is required to store secrets in DB. "
            "Set it in docker-compose.yml or environment."
        )
    # Validate key format early (better error message)
    try:
        base64.urlsafe_b64decode(key)
    except Exception as e:
        raise RuntimeError(f"SERVER_SECRET_KEY is not valid base64: {e}")
    return Fernet(key.encode("utf-8"))


def encrypt_optional(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    v = value.strip()
    if not v:
        return ""
    f = _get_fernet()
    return f.encrypt(v.encode("utf-8")).decode("utf-8")


def decrypt_optional(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    v = value.strip()
    if not v:
        return ""
    f = _get_fernet()
    try:
        return f.decrypt(v.encode("utf-8")).decode("utf-8")
    except InvalidToken:
        raise RuntimeError("Failed to decrypt secret: invalid token (wrong SERVER_SECRET_KEY?)")
