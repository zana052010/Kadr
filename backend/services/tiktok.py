from __future__ import annotations

import base64
import hashlib
import html
import json
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

import database as db
from config import EXPORTS_DIR
from models import (
    Clip,
    TikTokAccountPublic,
    TikTokAppSettings,
    TikTokPostItem,
)
from services.cancel import JobCancelledError, terminate_process
from services.llm_clipper import _http_chat_completion
from services.renderer import render_clip

TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/"
TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/"
TIKTOK_USER_INFO_URL = "https://open.tiktokapis.com/v2/user/info/"
TIKTOK_CREATOR_INFO_URL = "https://open.tiktokapis.com/v2/post/publish/creator_info/query/"
TIKTOK_INBOX_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
TIKTOK_DIRECT_INIT_URL = "https://open.tiktokapis.com/v2/post/publish/video/init/"
TIKTOK_STATUS_URL = "https://open.tiktokapis.com/v2/post/publish/status/fetch/"

TIKTOK_SCOPES = "user.info.basic,video.upload,video.publish"
MIN_CHUNK_SIZE = 5 * 1024 * 1024  # 5 MB
DEFAULT_CHUNK_SIZE = 10 * 1024 * 1024  # 10 MB


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except Exception:
        return None


def _http_json(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
    form_body: dict[str, str] | None = None,
    timeout: float = 30.0,
) -> dict[str, Any]:
    req_headers = {
        "Accept": "application/json",
        "User-Agent": "KADR-Studio/1.2",
        **(headers or {}),
    }
    data_bytes: bytes | None = None
    if json_body is not None:
        req_headers["Content-Type"] = "application/json; charset=UTF-8"
        data_bytes = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
    elif form_body is not None:
        req_headers["Content-Type"] = "application/x-www-form-urlencoded"
        data_bytes = urllib.parse.urlencode(form_body).encode("utf-8")

    req = urllib.request.Request(url, data=data_bytes, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        err_raw = ""
        try:
            err_raw = exc.read().decode("utf-8", errors="replace")[:600]
        except Exception:
            pass
        detail = _extract_tiktok_error(err_raw) or err_raw or str(exc.reason)
        raise RuntimeError(f"TikTok API HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Сетевая ошибка TikTok API: {exc.reason}") from exc
    except TimeoutError as exc:
        raise RuntimeError("Таймаут запроса к TikTok API") from exc

    try:
        parsed = json.loads(raw) if raw.strip() else {}
    except Exception as exc:
        raise RuntimeError(f"Некорректный JSON от TikTok API: {raw[:200]}") from exc

    err_obj = parsed.get("error")
    if isinstance(err_obj, dict):
        code = str(err_obj.get("code") or "").strip().lower()
        if code and code != "ok":
            msg = err_obj.get("message") or code
            raise RuntimeError(f"TikTok API ({code}): {msg}")
    elif isinstance(err_obj, str) and err_obj and err_obj.lower() != "ok":
        desc = parsed.get("error_description") or err_obj
        raise RuntimeError(f"TikTok OAuth ({err_obj}): {desc}")
    return parsed


def _extract_tiktok_error(raw: str) -> str:
    try:
        obj = json.loads(raw)
        if isinstance(obj, dict):
            err = obj.get("error")
            if isinstance(err, dict):
                code = err.get("code") or ""
                msg = err.get("message") or ""
                return f"{code}: {msg}".strip(": ")
            if isinstance(err, str) and err:
                desc = obj.get("error_description") or ""
                return f"{err}: {desc}".strip(": ")
            if obj.get("message"):
                return str(obj["message"])
    except Exception:
        pass
    return ""


def _build_pkce_challenge(verifier: str, encoding: str) -> str:
    digest = hashlib.sha256(verifier.encode("utf-8")).digest()
    if encoding == "base64url":
        return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    # TikTok Desktop Login Kit v2 uses lowercase hex-encoded SHA-256
    return digest.hex()


def _sanitize_filename(name: str) -> str:
    cleaned = re.sub(r"[^\w\s\-\.\u0400-\u04FF]+", "_", name).strip(" ._")
    return (cleaned or "clip")[:72]


# ----------------- OAuth2 + Local Callback Server -----------------
class TikTokOAuthManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: dict[str, dict[str, Any]] = {}
        self._server: ThreadingHTTPServer | None = None
        self._server_addr: tuple[str, int] | None = None

    def _detach_server_locked(self) -> ThreadingHTTPServer | None:
        srv = self._server
        self._server = None
        self._server_addr = None
        return srv

    @staticmethod
    def _shutdown_server(srv: ThreadingHTTPServer | None) -> None:
        if srv is not None:
            try:
                srv.shutdown()
                srv.server_close()
            except Exception:
                pass

    def _ensure_local_callback_server(self, redirect_uri: str) -> str | None:
        parsed = urllib.parse.urlparse(redirect_uri)
        host = (parsed.hostname or "").lower()
        if host not in ("127.0.0.1", "localhost"):
            return None
        port = parsed.port or 80
        bind_host = "127.0.0.1"
        expected_path = (parsed.path or "/").rstrip("/") or "/"
        manager = self

        old_srv: ThreadingHTTPServer | None = None
        with self._lock:
            if self._server is not None and self._server_addr == (bind_host, port):
                return None
            old_srv = self._detach_server_locked()
        # Shut down previous HTTP server outside self._lock to avoid AB-BA deadlock with do_GET
        self._shutdown_server(old_srv)

        with self._lock:
            if self._server is not None and self._server_addr == (bind_host, port):
                return None

            class _CallbackHandler(BaseHTTPRequestHandler):
                def log_message(self, format: str, *args: Any) -> None:
                    return

                def do_GET(self) -> None:
                    req_parsed = urllib.parse.urlparse(self.path)
                    req_path = (req_parsed.path or "/").rstrip("/") or "/"
                    if req_path != expected_path:
                        self.send_response(404)
                        self.end_headers()
                        return
                    qs = urllib.parse.parse_qs(req_parsed.query)
                    code = (qs.get("code") or [""])[0]
                    state = (qs.get("state") or [""])[0]
                    err = (qs.get("error") or [""])[0]
                    err_desc = (qs.get("error_description") or [""])[0]

                    if err:
                        manager.mark_error(state, f"TikTok отклонил авторизацию: {err_desc or err}")
                        body = _render_callback_html(
                            ok=False,
                            title="Авторизация не завершена",
                            message=f"{err_desc or err}",
                        )
                    elif not code:
                        manager.mark_error(state, "TikTok не передал параметр code")
                        body = _render_callback_html(
                            ok=False,
                            title="Ошибка авторизации",
                            message="В ответе отсутствует код авторизации.",
                        )
                    else:
                        try:
                            acc = manager.exchange_code(code=code, state=state)
                            body = _render_callback_html(
                                ok=True,
                                title="Аккаунт TikTok подключён",
                                message=f"Профиль «{acc.display_name}» добавлен в KADR. Эту вкладку можно закрыть.",
                            )
                        except Exception as exc:
                            manager.mark_error(state, str(exc))
                            body = _render_callback_html(
                                ok=False,
                                title="Не удалось завершить вход",
                                message=str(exc),
                            )

                    raw_bytes = body.encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(raw_bytes)))
                    self.end_headers()
                    self.wfile.write(raw_bytes)

            try:
                srv = ThreadingHTTPServer((bind_host, port), _CallbackHandler)
                srv.daemon_threads = True
                t = threading.Thread(target=srv.serve_forever, daemon=True)
                t.start()
                self._server = srv
                self._server_addr = (bind_host, port)
                return None
            except OSError as exc:
                return f"Не удалось открыть локальный callback {bind_host}:{port} ({exc}). Вы всё равно можете вставить URL перенаправления вручную."

    def start(self, settings: TikTokAppSettings) -> dict[str, Any]:
        client_key = settings.client_key.strip()
        client_secret = settings.client_secret.strip()
        redirect_uri = settings.redirect_uri.strip() or "http://127.0.0.1:3455/callback"
        if not client_key or not client_secret:
            raise ValueError("Сначала укажите Client Key и Client Secret приложения TikTok Developers")

        state = secrets.token_urlsafe(24)
        verifier = secrets.token_urlsafe(48)
        challenge = _build_pkce_challenge(verifier, settings.pkce_encoding)

        warning = self._ensure_local_callback_server(redirect_uri)

        params = {
            "client_key": client_key,
            "response_type": "code",
            "scope": TIKTOK_SCOPES,
            "redirect_uri": redirect_uri,
            "state": state,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
        }
        auth_url = f"{TIKTOK_AUTH_URL}?{urllib.parse.urlencode(params)}"

        with self._lock:
            # Prune stale sessions older than 20 minutes
            cutoff = time.time() - 1200
            self._sessions = {k: v for k, v in self._sessions.items() if v.get("created_ts", 0) > cutoff}
            self._sessions[state] = {
                "state": state,
                "verifier": verifier,
                "redirect_uri": redirect_uri,
                "status": "pending",
                "error": None,
                "account": None,
                "created_ts": time.time(),
            }

        return {
            "auth_url": auth_url,
            "state": state,
            "redirect_uri": redirect_uri,
            "warning": warning,
        }

    def get_status(self, state: str) -> dict[str, Any]:
        with self._lock:
            sess = self._sessions.get(state)
            if not sess:
                return {"status": "unknown", "error": "Сессия авторизации не найдена"}
            return {
                "status": sess["status"],
                "error": sess["error"],
                "account": sess["account"].model_dump() if sess["account"] else None,
            }

    def mark_error(self, state: str | None, err: str) -> None:
        if not state:
            return
        with self._lock:
            sess = self._sessions.get(state)
            if sess:
                sess["status"] = "failed"
                sess["error"] = err

    def exchange_code(self, *, code: str, state: str | None = None) -> TikTokAccountPublic:
        raw_input = (code or "").strip()
        parsed_state = (state or "").strip()

        # Allow pasting either a raw authorization code or the full callback URL
        if "://" in raw_input or "code=" in raw_input:
            url_obj = urllib.parse.urlparse(raw_input if "://" in raw_input else f"http://local/?{raw_input}")
            qs = urllib.parse.parse_qs(url_obj.query)
            raw_input = (qs.get("code") or [raw_input])[0]
            if not parsed_state:
                parsed_state = (qs.get("state") or [""])[0]

        if not raw_input:
            raise ValueError("Пустой код авторизации TikTok")

        settings = db.get_tiktok_settings()
        if not settings.client_key.strip() or not settings.client_secret.strip():
            raise ValueError("Client Key и Client Secret не настроены")

        verifier = ""
        redirect_uri = settings.redirect_uri.strip() or "http://127.0.0.1:3455/callback"
        with self._lock:
            sess = self._sessions.get(parsed_state) if parsed_state else None
            if not sess and len(self._sessions) == 1:
                sess = next(iter(self._sessions.values()))
                parsed_state = sess["state"]
            if sess:
                verifier = sess["verifier"]
                redirect_uri = sess["redirect_uri"]

        form: dict[str, str] = {
            "client_key": settings.client_key.strip(),
            "client_secret": settings.client_secret.strip(),
            "code": raw_input,
            "grant_type": "authorization_code",
            "redirect_uri": redirect_uri,
        }
        if verifier:
            form["code_verifier"] = verifier

        tok_resp = _http_json(TIKTOK_TOKEN_URL, method="POST", form_body=form, timeout=30.0)
        tok_data = tok_resp.get("data") if isinstance(tok_resp.get("data"), dict) else tok_resp

        access_token = str(tok_data.get("access_token") or "").strip()
        refresh_token = str(tok_data.get("refresh_token") or "").strip()
        open_id = str(tok_data.get("open_id") or "").strip()
        if not access_token or not open_id:
            raise RuntimeError(f"TikTok не вернул access_token/open_id: {json.dumps(tok_resp)[:260]}")

        expires_in = int(tok_data.get("expires_in") or 7200)
        refresh_expires_in = int(tok_data.get("refresh_expires_in") or 31536000)
        scope_str = str(tok_data.get("scope") or "")
        scopes = [s.strip() for s in scope_str.split(",") if s.strip()]

        now = _utc_now()
        token_expires_at = (now + timedelta(seconds=expires_in)).isoformat()
        refresh_expires_at = (now + timedelta(seconds=refresh_expires_in)).isoformat()

        profile = fetch_user_profile(access_token)
        creator_info = fetch_creator_info_raw(access_token)

        display_name = (
            profile.get("display_name")
            or creator_info.get("creator_nickname")
            or creator_info.get("creator_username")
            or f"TikTok {open_id[:6]}"
        )
        username = profile.get("username") or creator_info.get("creator_username") or ""
        avatar_url = profile.get("avatar_url") or creator_info.get("creator_avatar_url") or ""

        acc = db.upsert_tiktok_account(
            account_id=uuid.uuid4().hex[:12],
            open_id=open_id,
            display_name=display_name,
            username=username,
            avatar_url=avatar_url,
            access_token=access_token,
            refresh_token=refresh_token,
            token_expires_at=token_expires_at,
            refresh_expires_at=refresh_expires_at,
            scopes=scopes,
            creator_info=creator_info,
        )

        with self._lock:
            if parsed_state and parsed_state in self._sessions:
                self._sessions[parsed_state]["status"] = "completed"
                self._sessions[parsed_state]["account"] = acc
                self._sessions[parsed_state]["error"] = None

        return acc

    def shutdown(self) -> None:
        with self._lock:
            srv = self._detach_server_locked()
        self._shutdown_server(srv)


def _render_callback_html(*, ok: bool, title: str, message: str) -> str:
    safe_title = html.escape(title)
    safe_msg = html.escape(message)
    badge = "OK" if ok else "ERR"
    return f"""<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<title>KADR · TikTok OAuth</title>
<style>
  body {{ margin:0; min-height:100vh; background:#080808; color:#f5f5f5; font-family:system-ui,-apple-system,sans-serif; display:flex; align-items:center; justify-content:center; padding:24px; box-sizing:border-box; }}
  .card {{ max-width:420px; width:100%; background:#0e0e0e; border:1px solid #2b2b2b; border-radius:10px; padding:24px; }}
  .top {{ display:flex; align-items:center; gap:10px; margin-bottom:14px; }}
  .logo {{ width:28px; height:28px; border-radius:6px; background:#fff; color:#000; font-family:monospace; font-weight:800; display:flex; align-items:center; justify-content:center; font-size:13px; }}
  .badge {{ margin-left:auto; font-family:monospace; font-size:10px; padding:3px 7px; border-radius:4px; border:1px solid #3a3a3a; color:#d4d4d4; }}
  h1 {{ margin:0 0 8px; font-size:16px; font-weight:600; }}
  p {{ margin:0; font-size:13px; line-height:1.5; color:#a3a3a3; }}
</style>
</head>
<body>
  <div class="card">
    <div class="top">
      <div class="logo">K</div>
      <span style="font-size:12px;letter-spacing:0.18em;font-weight:600;">KADR · TIKTOK</span>
      <span class="badge">{badge}</span>
    </div>
    <h1>{safe_title}</h1>
    <p>{safe_msg}</p>
  </div>
</body>
</html>"""


# ----------------- Profile, Creator Info & Token Refresh -----------------
def fetch_user_profile(access_token: str) -> dict[str, Any]:
    for fields in ("open_id,avatar_url,display_name,username", "open_id,avatar_url,display_name"):
        try:
            url = f"{TIKTOK_USER_INFO_URL}?{urllib.parse.urlencode({'fields': fields})}"
            resp = _http_json(
                url,
                method="GET",
                headers={"Authorization": f"Bearer {access_token}"},
                timeout=20.0,
            )
            user = (resp.get("data") or {}).get("user") or {}
            if isinstance(user, dict) and user:
                return user
        except Exception:
            continue
    return {}


def fetch_creator_info_raw(access_token: str) -> dict[str, Any]:
    try:
        resp = _http_json(
            TIKTOK_CREATOR_INFO_URL,
            method="POST",
            headers={"Authorization": f"Bearer {access_token}"},
            json_body={},
            timeout=20.0,
        )
        data = resp.get("data")
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def ensure_fresh_access_token(account_id: str) -> tuple[str, dict[str, Any]]:
    raw = db.get_tiktok_account_raw(account_id)
    if not raw:
        raise RuntimeError("Аккаунт TikTok не найден — подключите его заново")

    access_token = str(raw.get("access_token") or "").strip()
    refresh_token = str(raw.get("refresh_token") or "").strip()
    exp_dt = _parse_iso(raw.get("token_expires_at"))

    # Refresh proactively if expiring within 5 minutes
    needs_refresh = not access_token or (exp_dt is not None and exp_dt <= _utc_now() + timedelta(minutes=5))
    if not needs_refresh:
        return access_token, raw

    if not refresh_token:
        if access_token:
            return access_token, raw
        raise RuntimeError("Срок действия токена TikTok истёк — переподключите аккаунт")

    settings = db.get_tiktok_settings()
    if not settings.client_key.strip() or not settings.client_secret.strip():
        raise RuntimeError("Client Key / Client Secret не настроены для обновления токена TikTok")

    tok_resp = _http_json(
        TIKTOK_TOKEN_URL,
        method="POST",
        form_body={
            "client_key": settings.client_key.strip(),
            "client_secret": settings.client_secret.strip(),
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
        },
        timeout=30.0,
    )
    tok_data = tok_resp.get("data") if isinstance(tok_resp.get("data"), dict) else tok_resp
    new_access = str(tok_data.get("access_token") or "").strip()
    new_refresh = str(tok_data.get("refresh_token") or refresh_token).strip()
    if not new_access:
        raise RuntimeError("Не удалось обновить access_token TikTok — переподключите аккаунт")

    expires_in = int(tok_data.get("expires_in") or 7200)
    refresh_expires_in = int(tok_data.get("refresh_expires_in") or 31536000)
    scope_str = str(tok_data.get("scope") or "")
    scopes = [s.strip() for s in scope_str.split(",") if s.strip()] or None

    now = _utc_now()
    db.update_tiktok_account_tokens(
        account_id,
        access_token=new_access,
        refresh_token=new_refresh,
        token_expires_at=(now + timedelta(seconds=expires_in)).isoformat(),
        refresh_expires_at=(now + timedelta(seconds=refresh_expires_in)).isoformat(),
        scopes=scopes,
    )
    updated_raw = db.get_tiktok_account_raw(account_id) or raw
    return new_access, updated_raw


def refresh_account_info(account_id: str) -> TikTokAccountPublic:
    access_token, _ = ensure_fresh_access_token(account_id)
    profile = fetch_user_profile(access_token)
    cinfo = fetch_creator_info_raw(access_token)
    updated = db.update_tiktok_account_creator_info(
        account_id,
        cinfo,
        display_name=profile.get("display_name") or cinfo.get("creator_nickname") or None,
        username=profile.get("username") or cinfo.get("creator_username") or None,
        avatar_url=profile.get("avatar_url") or cinfo.get("creator_avatar_url") or None,
    )
    if not updated:
        raise RuntimeError("Аккаунт TikTok не найден")
    return updated


# ----------------- Chunked Upload & Publish -----------------
def _compute_chunk_plan(video_size: int) -> tuple[int, int]:
    if video_size <= 0:
        raise ValueError("Видеофайл пуст (0 байт)")
    # TikTok v2 requires chunk_size == video_size when uploading in a single chunk (<= 64 MB)
    if video_size < DEFAULT_CHUNK_SIZE * 2 and video_size <= 64 * 1024 * 1024:
        return video_size, 1
    chunk_size = DEFAULT_CHUNK_SIZE
    # TikTok v2 requires total_chunk_count == floor(video_size / chunk_size); final chunk absorbs remainder
    total_chunks = max(1, video_size // chunk_size)
    if total_chunks > 1000:
        chunk_size = min(64 * 1024 * 1024, (video_size // 999) + 1)
        total_chunks = max(1, video_size // chunk_size)
    if total_chunks == 1:
        return video_size, 1
    return chunk_size, total_chunks


def publish_video_to_tiktok(
    *,
    account_id: str,
    video_path: Path,
    publish_mode: str,
    caption: str,
    privacy_level: str,
    disable_comment: bool,
    disable_duet: bool,
    disable_stitch: bool,
    progress_cb: Callable[[str, float, str], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    if cancel_check and cancel_check():
        raise JobCancelledError("Отменено пользователем")
    if not video_path.exists():
        raise RuntimeError(f"Файл видео не найден: {video_path}")

    video_size = video_path.stat().st_size
    chunk_size, total_chunks = _compute_chunk_plan(video_size)

    if progress_cb:
        progress_cb("uploading", 42.0, "Авторизация в TikTok API…")
    access_token, _ = ensure_fresh_access_token(account_id)

    source_info = {
        "source": "FILE_UPLOAD",
        "video_size": video_size,
        "chunk_size": chunk_size,
        "total_chunk_count": total_chunks,
    }

    if publish_mode == "direct":
        init_url = TIKTOK_DIRECT_INIT_URL
        init_body: dict[str, Any] = {
            "post_info": {
                "title": (caption or "").strip()[:2200],
                "privacy_level": privacy_level or "SELF_ONLY",
                "disable_comment": bool(disable_comment),
                "disable_duet": bool(disable_duet),
                "disable_stitch": bool(disable_stitch),
            },
            "source_info": source_info,
        }
    else:
        init_url = TIKTOK_INBOX_INIT_URL
        init_body = {
            "source_info": source_info,
        }

    if progress_cb:
        progress_cb("uploading", 46.0, "Инициализация загрузки в TikTok…")
    init_resp = _http_json(
        init_url,
        method="POST",
        headers={"Authorization": f"Bearer {access_token}"},
        json_body=init_body,
        timeout=30.0,
    )
    init_data = init_resp.get("data") or {}
    publish_id = str(init_data.get("publish_id") or "").strip()
    upload_url = str(init_data.get("upload_url") or "").strip()
    if not publish_id or not upload_url:
        raise RuntimeError(f"TikTok не вернул upload_url/publish_id: {json.dumps(init_resp)[:260]}")

    # Upload chunks sequentially via PUT
    with open(video_path, "rb") as fh:
        for idx in range(total_chunks):
            if cancel_check and cancel_check():
                raise JobCancelledError("Отменено пользователем")

            start = idx * chunk_size
            end = (video_size - 1) if (idx == total_chunks - 1) else (start + chunk_size - 1)
            length = end - start + 1
            fh.seek(start)
            payload = fh.read(length)

            headers = {
                "Content-Type": "video/mp4",
                "Content-Length": str(len(payload)),
                "Content-Range": f"bytes {start}-{start + len(payload) - 1}/{video_size}",
            }
            req = urllib.request.Request(upload_url, data=payload, headers=headers, method="PUT")
            try:
                with urllib.request.urlopen(req, timeout=180.0) as resp:
                    if resp.status not in (200, 201, 206):
                        raise RuntimeError(f"Неожиданный статус чанка {idx + 1}: HTTP {resp.status}")
            except urllib.error.HTTPError as exc:
                err_txt = ""
                try:
                    err_txt = exc.read().decode("utf-8", errors="replace")[:300]
                except Exception:
                    pass
                raise RuntimeError(f"Ошибка загрузки чанка {idx + 1}/{total_chunks}: HTTP {exc.code} {err_txt}") from exc
            except urllib.error.URLError as exc:
                raise RuntimeError(f"Сетевая ошибка при загрузке чанка {idx + 1}: {exc.reason}") from exc

            pct = 48.0 + ((idx + 1) / total_chunks) * 34.0
            if progress_cb:
                progress_cb("uploading", pct, f"Загрузка видео в TikTok ({idx + 1}/{total_chunks})…")

    # Poll TikTok async publish status
    if progress_cb:
        progress_cb("processing", 86.0, "Обработка видео на серверах TikTok…")

    final_status = "PROCESSING_UPLOAD"
    for attempt in range(30):
        if cancel_check and cancel_check():
            raise JobCancelledError("Отменено пользователем")
        time.sleep(3.0)
        try:
            st_resp = _http_json(
                TIKTOK_STATUS_URL,
                method="POST",
                headers={"Authorization": f"Bearer {access_token}"},
                json_body={"publish_id": publish_id},
                timeout=20.0,
            )
            st_data = st_resp.get("data") or {}
            status_val = str(st_data.get("status") or "").upper()
            final_status = status_val or final_status

            if status_val == "PUBLISH_COMPLETE":
                if progress_cb:
                    progress_cb("published", 100.0, "Опубликовано в TikTok")
                return {"publish_id": publish_id, "final_status": "published", "tiktok_status": status_val}
            if status_val == "SEND_TO_USER_INBOX":
                if progress_cb:
                    progress_cb("inbox", 100.0, "Отправлено в черновики TikTok (Inbox)")
                return {"publish_id": publish_id, "final_status": "inbox", "tiktok_status": status_val}
            if status_val == "FAILED":
                reason = st_data.get("fail_reason") or "неизвестная причина"
                raise RuntimeError(f"TikTok отклонил видео ({reason})")

            pct = min(97.0, 86.0 + attempt * 0.4)
            if progress_cb:
                progress_cb("processing", pct, f"TikTok обрабатывает видео ({status_val or 'PROCESSING'})…")
        except RuntimeError:
            raise
        except Exception:
            continue

    # If still processing after polling window, consider uploaded cleanly
    done_status = "inbox" if publish_mode == "inbox" else "published"
    msg = (
        "Загружено в черновики TikTok (обрабатывается)"
        if done_status == "inbox"
        else "Видео отправлено в TikTok (завершает обработку)"
    )
    if progress_cb:
        progress_cb(done_status, 100.0, msg)
    return {"publish_id": publish_id, "final_status": done_status, "tiktok_status": final_status}


# ----------------- AI Caption & Hashtag Generator -----------------
def _fallback_caption(clip: Clip, default_hashtags: str) -> str:
    snippet = " ".join(w.text for w in clip.words[:16]).strip()
    base = clip.title.strip() or "Новый момент"
    if snippet and len(snippet) > 12 and snippet.lower() not in base.lower():
        if len(snippet) > 95:
            snippet = snippet[:92].rstrip(" ,.;:") + "…"
        text = f"{base} — {snippet}"
    else:
        text = base
    tags = (default_hashtags or "#shorts #fyp").strip()
    return f"{text}\n{tags}".strip()[:2200]


def generate_tiktok_caption(
    *,
    project_title: str,
    clip: Clip,
    custom_prompt: str | None = None,
) -> dict[str, Any]:
    tt_settings = db.get_tiktok_settings()
    ai_settings = db.get_ai_settings()
    default_tags = (tt_settings.default_hashtags or "#shorts #fyp #рекомендации").strip()

    transcript_text = " ".join(w.text for w in clip.words).strip()
    if len(transcript_text) > 1400:
        transcript_text = transcript_text[:1400] + "…"

    has_ai = bool(ai_settings.api_key.strip() or any(h in ai_settings.base_url.lower() for h in ("localhost", "127.0.0.1")))
    if not has_ai:
        return {
            "caption": _fallback_caption(clip, default_tags),
            "source": "fallback",
            "note": "ИИ API не настроен — использован шаблон по расшифровке.",
        }

    system_prompt = (
        "Ты редактор коротких видео для TikTok. Напиши цепляющее, живое описание к ролику на языке расшифровки "
        "(если расшифровки нет — на русском): 1–2 короткие фразы (до 140 символов) + 4–6 релевантных хештегов. "
        "Верни ТОЛЬКО готовый текст описания с хештегами, без кавычек, без пояснений и без markdown."
    )
    user_lines = [
        f"Видео: {project_title}",
        f"Название клипа: {clip.title}",
        f"Базовые хештеги (можно дополнить или заменить на более точные): {default_tags}",
    ]
    if transcript_text:
        user_lines.append(f"Расшифровка фрагмента:\n{transcript_text}")
    if custom_prompt and custom_prompt.strip():
        user_lines.append(f"Пожелание автора: {custom_prompt.strip()}")

    try:
        raw_reply, _ = _http_chat_completion(
            ai_settings,
            [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": "\n".join(user_lines)},
            ],
            max_tokens=320,
            timeout=35.0,
            prefer_json=False,
        )
        cleaned = re.sub(r"<think>.*?</think>", "", raw_reply, flags=re.DOTALL | re.IGNORECASE).strip()
        cleaned = cleaned.strip('"\'` ')
        if not cleaned:
            raise RuntimeError("Пустой ответ нейросети")
        if "#" not in cleaned and default_tags:
            cleaned = f"{cleaned}\n{default_tags}"
        return {
            "caption": cleaned[:2200],
            "source": "ai",
            "model": ai_settings.model,
        }
    except Exception as exc:
        return {
            "caption": _fallback_caption(clip, default_tags),
            "source": "fallback",
            "note": f"ИИ недоступен ({exc}) — использован шаблон.",
        }


# ----------------- Background Queue Scheduler -----------------
class TikTokScheduler:
    def __init__(self) -> None:
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()
        self._active_post_id: str | None = None
        self._cancel_events: dict[str, threading.Event] = {}
        self._active_proc: Any = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        db.reset_stuck_tiktok_posts()
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name="kadr-tiktok-scheduler", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._wake_event.set()
        with self._lock:
            if self._active_post_id:
                ev = self._cancel_events.get(self._active_post_id)
                if ev:
                    ev.set()
            proc = self._active_proc
        if proc is not None:
            terminate_process(proc)

    def wake(self) -> None:
        self._wake_event.set()

    def cancel_post(self, post_id: str) -> TikTokPostItem | None:
        existing = db.get_tiktok_post(post_id)
        if not existing:
            return None
        if existing.status in ("published", "inbox"):
            return existing
        proc_to_kill = None
        with self._lock:
            ev = self._cancel_events.setdefault(post_id, threading.Event())
            ev.set()
            if self._active_post_id == post_id and self._active_proc is not None:
                proc_to_kill = self._active_proc
        if proc_to_kill is not None:
            terminate_process(proc_to_kill)
        return db.update_tiktok_post(
            post_id,
            status="cancelled",
            status_message="Отменено пользователем",
            error=None,
        )

    def _is_cancelled(self, post_id: str) -> bool:
        with self._lock:
            ev = self._cancel_events.get(post_id)
            return bool(self._stop_event.is_set() or (ev and ev.is_set()))

    def _set_proc(self, proc: Any) -> None:
        with self._lock:
            self._active_proc = proc

    def _loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                settings = db.get_tiktok_settings()
                due = db.get_due_tiktok_posts(db.now_iso())
                if due:
                    # Immediate posts (scheduled_at is None) always run; scheduled posts honor scheduler_enabled
                    runnable = [p for p in due if p.scheduled_at is None or settings.scheduler_enabled]
                    if runnable:
                        self._process_post(runnable[0])
                        continue
            except Exception:
                pass
            self._wake_event.wait(timeout=8.0)
            self._wake_event.clear()

    def _process_post(self, post: TikTokPostItem) -> None:
        with self._lock:
            # Re-verify latest DB state and preserve any cancel event set before worker started
            fresh = db.get_tiktok_post(post.id)
            if not fresh or fresh.status != "scheduled":
                self._cancel_events.pop(post.id, None)
                return
            ev = self._cancel_events.get(post.id)
            if ev is not None and ev.is_set():
                self._cancel_events.pop(post.id, None)
                return
            post = fresh
            self._active_post_id = post.id
            self._cancel_events[post.id] = threading.Event()
            self._active_proc = None

        try:
            if self._is_cancelled(post.id):
                raise JobCancelledError("Отменено")

            raw_proj = db.get_project_raw(post.project_id)
            proj = db.get_project_detail(post.project_id)
            clip = db.get_clip(post.project_id, post.clip_id)
            if not raw_proj or not proj or not clip:
                raise RuntimeError("Проект или клип был удалён")

            # 1. Reuse rendered MP4 only if the clip hasn't been edited since export (last_export_path intact)
            video_file: Path | None = None
            if (
                clip.last_export_path
                and post.video_path == clip.last_export_path
                and Path(clip.last_export_path).exists()
            ):
                video_file = Path(clip.last_export_path)

            if video_file is None:
                db.update_tiktok_post(
                    post.id,
                    status="rendering",
                    progress=5.0,
                    status_message="Рендер клипа перед публикацией…",
                    error=None,
                )
                queue_dir = EXPORTS_DIR / "tiktok_queue"
                queue_dir.mkdir(parents=True, exist_ok=True)
                out_name = f"tt_{_sanitize_filename(clip.title)[:36]}_{post.id[:6]}.mp4"
                out_path = queue_dir / out_name
                banner_raw = (
                    db.get_banner_raw(clip.banner.banner_id)
                    if (clip.banner.enabled and clip.banner.banner_id)
                    else None
                )

                def _render_cb(pct: float, msg: str) -> None:
                    scaled = 5.0 + (pct / 100.0) * 35.0
                    db.update_tiktok_post(
                        post.id,
                        status="rendering",
                        progress=round(scaled, 1),
                        status_message=msg,
                    )

                video_file = render_clip(
                    video_path=Path(raw_proj["video_path"]),
                    src_w=proj.width,
                    src_h=proj.height,
                    src_fps=proj.fps,
                    clip=clip,
                    banner_asset=banner_raw,
                    output_path=out_path,
                    quality=post.quality,
                    encoder=post.encoder,
                    progress_cb=_render_cb,
                    cancel_check=lambda: self._is_cancelled(post.id),
                    register_proc=self._set_proc,
                )
                clip.last_export_path = str(video_file)
                db.update_clip(clip)
                db.update_tiktok_post(post.id, video_path=str(video_file))

            # 2. Ensure caption is populated if left empty
            caption = (post.caption or "").strip()
            if not caption:
                gen = generate_tiktok_caption(project_title=proj.title, clip=clip)
                caption = gen["caption"]
                db.update_tiktok_post(post.id, caption=caption)

            # 3. Upload & publish to TikTok
            def _pub_cb(st: str, pct: float, msg: str) -> None:
                db.update_tiktok_post(
                    post.id,
                    status=st,
                    progress=round(pct, 1),
                    status_message=msg,
                )

            res = publish_video_to_tiktok(
                account_id=post.account_id,
                video_path=video_file,
                publish_mode=post.publish_mode,
                caption=caption,
                privacy_level=post.privacy_level,
                disable_comment=post.disable_comment,
                disable_duet=post.disable_duet,
                disable_stitch=post.disable_stitch,
                progress_cb=_pub_cb,
                cancel_check=lambda: self._is_cancelled(post.id),
            )
            db.update_tiktok_post(
                post.id,
                status=res["final_status"],
                progress=100.0,
                publish_id=res["publish_id"],
                status_message=(
                    "Отправлено в черновики TikTok (Inbox)"
                    if res["final_status"] == "inbox"
                    else "Опубликовано в TikTok"
                ),
                error=None,
            )
        except JobCancelledError:
            db.update_tiktok_post(
                post.id,
                status="cancelled",
                status_message="Отменено пользователем",
                error=None,
            )
        except Exception as exc:
            if self._is_cancelled(post.id):
                db.update_tiktok_post(
                    post.id,
                    status="cancelled",
                    status_message="Отменено пользователем",
                    error=None,
                )
            else:
                db.update_tiktok_post(
                    post.id,
                    status="failed",
                    status_message="Ошибка публикации",
                    error=str(exc),
                )
        finally:
            with self._lock:
                self._active_post_id = None
                self._active_proc = None
                self._cancel_events.pop(post.id, None)


oauth_manager = TikTokOAuthManager()
tiktok_scheduler = TikTokScheduler()
