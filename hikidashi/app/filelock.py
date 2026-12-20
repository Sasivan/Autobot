"""Portable advisory file locking (POSIX fcntl, Windows msvcrt).

Stdlib only, so Hikidashi's core runs natively on Linux, macOS, and Windows.
"""

from __future__ import annotations

import os
from typing import IO, Any

if os.name == "nt":
    import msvcrt

    def lock_exclusive(f: IO[Any], *, blocking: bool = True) -> None:
        f.seek(0)
        mode = msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK
        try:
            msvcrt.locking(f.fileno(), mode, 1)
        except OSError as exc:
            if not blocking:
                raise BlockingIOError(str(exc)) from exc
            raise

    def unlock(f: IO[Any]) -> None:
        f.seek(0)
        try:
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
        except OSError:
            pass
else:
    import fcntl

    def lock_exclusive(f: IO[Any], *, blocking: bool = True) -> None:
        flags = fcntl.LOCK_EX if blocking else (fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(f, flags)

    def unlock(f: IO[Any]) -> None:
        fcntl.flock(f, fcntl.LOCK_UN)
