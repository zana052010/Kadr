from __future__ import annotations

import platform
import subprocess
from typing import Callable


class JobCancelledError(Exception):
    """Raised cleanly when a user cancels an active background job."""


CancelCheck = Callable[[], bool]
ProcRegistrar = Callable[[subprocess.Popen | None], None]


def check_cancelled(cancel_check: CancelCheck | None) -> None:
    if cancel_check is not None and cancel_check():
        raise JobCancelledError("Отменено пользователем")


def terminate_process(proc: subprocess.Popen | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    try:
        if platform.system() == "Windows":
            subprocess.run(
                ["taskkill", "/pid", str(proc.pid), "/f", "/t"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5,
            )
        else:
            proc.terminate()
            try:
                proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                proc.kill()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
