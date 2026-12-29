"""Per-request activity trace for the chat UI (steps, web queries, sources).

A TraceRecorder lives in a contextvar for the duration of one chat request.
Tools call activity.step()/add_sources() so the streaming endpoint can push
honest progress snapshots; the final snapshot is attached to ChatResponse.
"""

from __future__ import annotations

import contextvars
import threading
import time
from typing import Callable

_current: contextvars.ContextVar["TraceRecorder | None"] = contextvars.ContextVar(
    "purch_trace", default=None
)


class TraceRecorder:
    def __init__(self, emit: Callable[[dict], None] | None = None):
        self._start = time.perf_counter()
        self._started_at_ms = int(time.time() * 1000)
        self._lock = threading.RLock()
        self._emit = emit
        self._duration: int | None = None
        self.steps: list[dict] = []
        self.queries: list[str] = []
        self.sources: list[dict] = []
        self.search_status = ""
        self.status = "running"

    def _publish(self) -> None:
        if self._emit is None:
            return
        try:
            self._emit(self.snapshot())
        except Exception:
            pass

    def snapshot(self) -> dict:
        with self._lock:
            duration = (
                int((time.perf_counter() - self._start) * 1000)
                if self.status == "running" or self._duration is None
                else self._duration
            )
            return {
                "status": self.status,
                "started_at": self._started_at_ms,
                "duration_ms": duration,
                "steps": [dict(s) for s in self.steps],
                "queries": list(self.queries),
                "sources": [dict(s) for s in self.sources],
                "search_status": self.search_status,
            }

    def step(
        self,
        step_id: str,
        label: str | None = None,
        detail: str = "",
        status: str = "running",
        href: str | None = None,
    ) -> None:
        with self._lock:
            existing = next((s for s in self.steps if s.get("id") == step_id), None)
            if existing is None:
                existing = {"id": step_id}
                self.steps.append(existing)
            if label is not None:
                existing["label"] = label
            if detail is not None:
                existing["detail"] = detail
            existing["status"] = status
            if href:
                existing["href"] = href
        self._publish()

    def search_started(self, queries: str | list[str]) -> None:
        items = [queries] if isinstance(queries, str) else [str(q) for q in (queries or []) if str(q).strip()]
        with self._lock:
            for query in items:
                if query and query not in self.queries:
                    self.queries.append(query)
            self.search_status = "searching"
        self.step("web", "Searching the web", " · ".join(items)[:90], "running")

    def add_sources(self, sources: list[dict] | None) -> None:
        with self._lock:
            for src in sources or []:
                url = str(src.get("url") or "")
                if not url or any(s.get("url") == url for s in self.sources):
                    continue
                self.sources.append(
                    {
                        "title": str(src.get("title") or url),
                        "url": url,
                        "site": str(src.get("site") or ""),
                    }
                )
            if self.search_status == "searching":
                self.search_status = "reading"
        self._publish()

    def search_done(self, status: str = "done", detail: str = "") -> None:
        with self._lock:
            self.search_status = status
        self.step("web", "Searched the web", detail, "error" if status == "error" else "done")

    def finish(self, status: str = "done") -> None:
        with self._lock:
            if self.status != "running":
                return
            self._duration = int((time.perf_counter() - self._start) * 1000)
            self.status = status
            if self.search_status in ("searching", "reading"):
                self.search_status = status
            for s in self.steps:
                if s.get("status") == "running":
                    s["status"] = "error" if status == "error" else "done"
        self._publish()


def new_recorder(emit: Callable[[dict], None] | None = None) -> TraceRecorder:
    return TraceRecorder(emit=emit)


def ensure() -> TraceRecorder:
    rec = _current.get()
    if rec is None:
        rec = TraceRecorder()
        _current.set(rec)
    return rec


def get() -> TraceRecorder | None:
    return _current.get()


def set_current(rec: TraceRecorder):
    return _current.set(rec)


def reset_current(token) -> None:
    _current.reset(token)


def step(
    step_id: str,
    label: str | None = None,
    detail: str = "",
    status: str = "running",
    href: str | None = None,
) -> None:
    rec = _current.get()
    if rec is not None:
        rec.step(step_id, label, detail, status, href)


def add_sources(sources: list[dict] | None) -> None:
    rec = _current.get()
    if rec is not None:
        rec.add_sources(sources)
