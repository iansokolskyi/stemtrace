"""Anomaly classification: stuck, interrupted and unregistered tasks (pure, clock injected).

Takes plain facts about each task node, per-name runtime stats, the workers'
event timeline and what the worker registry knows, and returns at most one
anomaly per node. No I/O. The server adapts its run records, worker timeline
and registry into these facts; this module does not import them.

Internal: not part of stemtrace's public API; names may change without notice.
"""

import bisect
import itertools
import re
import threading
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from difflib import SequenceMatcher
from enum import Enum
from typing import Final, NamedTuple, Protocol

from stemtrace.core.events import TaskState, WorkerEventType

__all__ = [
    "DEFAULT_SETTINGS",
    "MAX_STUCK_FACTOR",
    "MAX_STUCK_THRESHOLD",
    "Anomaly",
    "AnomalyEvidence",
    "AnomalyKind",
    "AnomalyReport",
    "AnomalySettings",
    "LinkLike",
    "NodeFacts",
    "PendingLike",
    "RegistryFacts",
    "RuntimeStats",
    "SimilarNameCache",
    "TimelineEntry",
    "classify_anomalies",
]


class AnomalyKind(str, Enum):
    """What is wrong with a task, or with the fleet it waits for."""

    STUCK = "stuck"
    INTERRUPTED = "interrupted"
    UNREGISTERED = "unregistered"
    NO_WORKERS_ONLINE = "no_workers_online"


class AnomalyEvidence(str, Enum):
    """What shows an interrupted task's worker stopped while it ran."""

    WORKER_SHUTDOWN = "worker_shutdown"
    WORKER_TERMINATING = "worker_terminating"
    WORKER_RESTARTED = "worker_restarted"
    CANCELLED_RETRY = "cancelled_retry"


_EVIDENCE_OF: Final[dict[WorkerEventType, AnomalyEvidence]] = {
    WorkerEventType.WORKER_SHUTDOWN: AnomalyEvidence.WORKER_SHUTDOWN,
    WorkerEventType.WORKER_TERMINATING: AnomalyEvidence.WORKER_TERMINATING,
    WorkerEventType.WORKER_READY: AnomalyEvidence.WORKER_RESTARTED,
}

# The factor's largest value and the longest ``factor x p95`` threshold: the
# server's longest accepted duration (``MAX_DURATION``, 3650 days; a test pins it).
MAX_STUCK_FACTOR: Final[int] = 100_000
MAX_STUCK_THRESHOLD: Final[timedelta] = timedelta(days=3650)

# Celery's built-ins get no p95 (they have no stats row), so they use the ceiling.
_BUILTIN_PREFIX: Final[str] = "celery."
SIMILAR_NAME_MIN_SCORE: Final[float] = 0.75
_VERSION_SUFFIX: Final[re.Pattern[str]] = re.compile(r"_v\d+$")


@dataclass(frozen=True, slots=True, kw_only=True)
class NodeFacts:
    """What the classifier needs to know about one TASK node.

    Times are timezone-aware. ``state_since``/``state_host`` belong to the
    event that decides ``state``; ``attempt_started`` is the latest STARTED of
    that event's attempt.
    """

    task_id: str
    name: str
    state: TaskState
    last_updated: datetime
    state_since: datetime | None = None
    state_host: str | None = None
    cancelled: bool = False
    reported_parent_id: str | None = None
    attempt_started: datetime | None = None
    replaced_progress: datetime | None = None


class LinkLike(Protocol):
    """What rule (b)'s subtree walk reads of a node that can't be flagged.

    Such a node (not STARTED, not a cancelled RETRY) still holds its ancestors'
    progress up, so it is passed as a link instead of full ``NodeFacts``. Any
    object with these attributes works, so a caller can pass its own records
    without copying them.
    """

    @property
    def task_id(self) -> str:
        """The task's ID."""
        ...

    @property
    def reported_parent_id(self) -> str | None:
        """The parent the task's events reported."""
        ...

    @property
    def last_updated(self) -> datetime:
        """The lifecycle-last event's timestamp."""
        ...


class PendingLike(Protocol):
    """What unregistered reads of a PENDING task (a ``NodeFacts`` or a run record works)."""

    @property
    def task_id(self) -> str:
        """The task's ID."""
        ...

    @property
    def name(self) -> str:
        """The task's name."""
        ...

    @property
    def state_since(self) -> datetime | None:
        """When the sender stamped the PENDING event."""
        ...


class TimelineEntry(NamedTuple):
    """One worker event as the worker's own clock stamped it."""

    timestamp: datetime
    event_type: WorkerEventType


@dataclass(frozen=True, slots=True)
class RuntimeStats:
    """Runtime samples of one task name: the nearest-rank p95 and how many."""

    p95_ms: int | None
    runtime_samples: int


@dataclass(frozen=True, slots=True)
class RegistryFacts:
    """What the worker registry knows, copied at one moment.

    ``live_names``: names of workers not stopped or superseded (``any_live``: there is one).
    ``authority_at``: when an inspect reply last listed every worker's tasks;
    ``broker_configured``: the server can inspect. ``any_seen``: a worker was seen since
    the server started; ``any_online``: one is not stopped, superseded or silent with evidence.
    """

    live_names: frozenset[str]
    any_live: bool
    authority_at: datetime | None
    broker_configured: bool
    any_seen: bool = False
    any_online: bool = True


@dataclass(frozen=True, slots=True)
class AnomalySettings:
    """Stuck thresholds, the wait before a task is unregistered, and how fresh the registry must be.

    A task is stuck after ``max(factor x p95, floor)`` with ``min_samples``
    samples, else the ceiling. ``pending_grace`` is the wait before a PENDING
    task counts as unregistered; ``authority_window`` is how old the last
    inspect reply may be for the registry to be trusted.
    """

    stuck_factor: float = 3
    stuck_floor: timedelta = timedelta(minutes=10)
    stuck_ceiling: timedelta = timedelta(hours=1)
    stuck_min_samples: int = 5
    pending_grace: timedelta = timedelta(minutes=5)
    authority_window: timedelta = timedelta(minutes=10)


DEFAULT_SETTINGS: Final[AnomalySettings] = AnomalySettings()


@dataclass(frozen=True, slots=True, kw_only=True)
class Anomaly:
    """One flagged item: a task, a task name, or (``no_workers_online``) the fleet.

    ``task_id`` is None for a per-name item and ``name`` for the fleet item.
    ``task_count`` is how many PENDING tasks an unregistered or fleet item covers; ``similar_name`` is the live
    task it may have been renamed from. The stuck fields are None for the
    other kinds, and vice versa.
    """

    kind: AnomalyKind
    task_id: str | None
    name: str | None
    since: datetime
    hostname: str | None = None
    task_count: int = 1
    elapsed_ms: int | None = None
    threshold_ms: int | None = None
    p95_ms: int | None = None
    runtime_samples: int | None = None
    evidence: AnomalyEvidence | None = None
    similar_name: str | None = None


@dataclass(frozen=True, slots=True)
class AnomalyReport:
    """What is flagged, by task for the node fields and as list items, and a count per kind.

    ``anomalies`` maps a task ID to the item that covers it (an unregistered
    task maps to its name's item). ``items`` is the list: each stuck or
    interrupted task, one item per unregistered name, at most one fleet item.
    ``counts`` tallies ``items`` and has every kind (0 included).
    """

    anomalies: Mapping[str, Anomaly]
    counts: Mapping[AnomalyKind, int] = field(
        default_factory=lambda: dict.fromkeys(AnomalyKind, 0)
    )
    items: Sequence[Anomaly] = ()


class SimilarNameCache:
    """Remembers each unregistered name's similar live name while the live names stay the same.

    Holds one entry: the live names, and the answers for the unregistered names asked about
    last. A different set of live names drops them all; a name asked about for the first time
    is scored once.
    """

    def __init__(self) -> None:
        """Start empty."""
        # Callers are threadpool threads (one evaluation each); the lock makes a
        # concurrent caller wait for the scan instead of repeating it.
        self._lock = threading.Lock()
        self._live: frozenset[str] | None = None
        self._found: dict[str, str | None] = {}

    def lookup(
        self, names: Iterable[str], live_names: frozenset[str]
    ) -> dict[str, str | None]:
        """Name -> the live name to suggest or None, for each of ``names``."""
        wanted = list(names)
        with self._lock:
            if live_names != self._live:
                self._live = live_names
                self._found = {}
            missing = [name for name in wanted if name not in self._found]
            if missing:
                by_module = _live_by_module(live_names)
                for name in missing:
                    self._found[name] = _similar_name(name, by_module)
            # Names no longer asked about are dropped, so the entry stays bounded.
            self._found = {name: self._found[name] for name in wanted}
            return dict(self._found)


_MILLISECOND = timedelta(milliseconds=1)
_NO_STATS = RuntimeStats(None, 0)


def classify_anomalies(
    nodes: Iterable[NodeFacts],
    *,
    now: datetime,
    runtime_stats: Mapping[str, RuntimeStats],
    timeline: Mapping[str, Sequence[TimelineEntry]],
    settings: AnomalySettings = DEFAULT_SETTINGS,
    links: Iterable[LinkLike] = (),
    pending: Iterable[PendingLike] = (),
    registry: RegistryFacts | None = None,
    similar_cache: SimilarNameCache | None = None,
) -> AnomalyReport:
    """Flag the stuck, interrupted and unregistered nodes; interrupted wins over stuck.

    ``nodes`` and ``links`` together must cover every TASK node (the subtree
    rule walks them all); only ``nodes`` are judged for stuck and interrupted.
    ``pending`` lists the PENDING tasks (also in one of those) for unregistered.
    ``timeline`` maps a nodename to its worker events, ascending. O(n log n), plus a
    similar-name scan per unregistered name; ``similar_cache`` reuses its answers across calls.
    """
    node_list = list(nodes)
    subtree = _subtree_progress(
        itertools.chain(node_list, links),
        [n.task_id for n in node_list if n.state == TaskState.STARTED],
    )
    found: dict[str, Anomaly] = {}
    for node in node_list:
        anomaly = _interrupted(node, timeline) or _stuck(
            node, now, runtime_stats, subtree, settings
        )
        if anomaly is not None:
            found[node.task_id] = anomaly
    items = list(found.values())
    by_task, listed = _unregistered(
        pending, now, registry, settings, similar_cache or SimilarNameCache()
    )
    found.update(by_task)
    items.extend(listed)
    counts = dict.fromkeys(AnomalyKind, 0)
    for anomaly in items:
        counts[anomaly.kind] += 1
    return AnomalyReport(anomalies=found, counts=counts, items=items)


def _interrupted(
    node: NodeFacts, timeline: Mapping[str, Sequence[TimelineEntry]]
) -> Anomaly | None:
    """The node's worker reported a stop or restart after the attempt started."""
    host = node.state_host
    if host is None or node.state_since is None:
        return None
    attempt_started: datetime | None
    if node.state == TaskState.STARTED:
        attempt_started = node.state_since
    elif node.state == TaskState.RETRY and node.cancelled:
        # Compared with the attempt's STARTED, not the RETRY: the RETRY may be
        # stamped before or after WORKER_TERMINATING.
        attempt_started = node.attempt_started
    else:
        return None
    if attempt_started is None:
        return None
    entries = timeline.get(host, ())
    first = bisect.bisect_right(entries, attempt_started, key=_timestamp)
    if first == len(entries):
        return None
    stop = entries[first]
    evidence = (
        AnomalyEvidence.CANCELLED_RETRY
        if node.cancelled
        else _EVIDENCE_OF[stop.event_type]
    )
    return Anomaly(
        kind=AnomalyKind.INTERRUPTED,
        task_id=node.task_id,
        name=node.name,
        since=stop.timestamp,
        hostname=host,
        evidence=evidence,
    )


def _authoritative(
    registry: RegistryFacts, now: datetime, settings: AnomalySettings
) -> bool:
    """Whether the registry can say a name is unknown, not just not heard of yet.

    Never while no worker is live. Otherwise true after a recent inspect reply
    that listed every replying worker's tasks, or, with no broker to inspect,
    while a live worker has registered tasks (the events are then the only
    source).
    """
    if not registry.any_live:
        return False  # every worker is stopped: a fleet that is down raises no flag
    confirmed = registry.authority_at
    if confirmed is not None and now - confirmed <= settings.authority_window:
        return True
    return not registry.broker_configured and bool(registry.live_names)


def _waiting(task: PendingLike, cutoff: datetime) -> bool:
    """A PENDING task stamped before ``cutoff`` (now minus the grace) that isn't a built-in."""
    since = task.state_since
    return (
        since is not None
        and since < cutoff
        and not task.name.startswith(_BUILTIN_PREFIX)
    )


def _oldest(tasks: Iterable[PendingLike]) -> datetime:
    return min(since for t in tasks if (since := t.state_since) is not None)


def _unregistered(
    pending: Iterable[PendingLike],
    now: datetime,
    registry: RegistryFacts | None,
    settings: AnomalySettings,
    similar_cache: SimilarNameCache,
) -> tuple[dict[str, Anomaly], list[Anomaly]]:
    """The unregistered tasks by ID and their per-name items, or the one fleet item.

    A PENDING task waits past ``pending_grace`` for a name no live worker
    registered, and the registry is trusted (see ``_authoritative``). Once a
    worker was seen and none is online, the waiting tasks make one
    ``no_workers_online`` item instead; no gate applies and no task is flagged.
    """
    if registry is None:
        return {}, []
    cutoff = now - settings.pending_grace
    waiting = [task for task in pending if _waiting(task, cutoff)]
    if not waiting:
        return {}, []
    if registry.any_seen and not registry.any_online:
        return {}, [
            Anomaly(
                kind=AnomalyKind.NO_WORKERS_ONLINE,
                task_id=None,
                name=None,
                since=_oldest(waiting),
                task_count=len(waiting),
            )
        ]
    if not _authoritative(registry, now, settings):
        return {}, []
    by_name: dict[str, list[PendingLike]] = defaultdict(list)
    for task in waiting:
        if task.name not in registry.live_names:
            by_name[task.name].append(task)
    if not by_name:
        return {}, []
    similar = similar_cache.lookup(by_name, registry.live_names)
    by_task: dict[str, Anomaly] = {}
    items: list[Anomaly] = []
    for name, group in by_name.items():
        item = Anomaly(
            kind=AnomalyKind.UNREGISTERED,
            task_id=None,
            name=name,
            since=_oldest(group),
            task_count=len(group),
            similar_name=similar[name],
        )
        items.append(item)
        by_task.update(dict.fromkeys((t.task_id for t in group), item))
    return by_task, items


def _split(name: str) -> tuple[str, str]:
    """Module and last segment of a dotted task name; a name with no dot has neither."""
    module, dot, last = name.rpartition(".")
    return (module, last) if dot else ("", "")


def _live_by_module(live_names: Iterable[str]) -> dict[str, list[tuple[str, str]]]:
    """Live names grouped by module as (name, version-stripped last segment).

    Skips built-ins and names with no module.
    """
    grouped: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for name in live_names:
        module, last = _split(name)
        stem = _VERSION_SUFFIX.sub("", last)
        if module and not name.startswith(_BUILTIN_PREFIX):
            grouped[module].append((name, stem))
    return grouped


def _similar_name(
    name: str, by_module: Mapping[str, Sequence[tuple[str, str]]]
) -> str | None:
    """The one live name in ``name``'s module close enough to suggest, else None.

    Scores last segments (case-sensitive, ``_v<N>`` removed) with difflib and
    needs the best score to reach ``SIMILAR_NAME_MIN_SCORE`` with no tie.
    """
    module, last = _split(name)
    stem = _VERSION_SUFFIX.sub("", last)
    if not module or not stem:
        return None
    scored = [
        (SequenceMatcher(None, stem, other_stem).ratio(), other)
        for other, other_stem in by_module.get(module, ())
        if other != name
    ]
    if not scored:
        return None
    best = max(score for score, _ in scored)
    winners = [other for score, other in scored if score == best]
    if best < SIMILAR_NAME_MIN_SCORE or len(winners) != 1:
        return None
    return winners[0]


def _timestamp(entry: TimelineEntry) -> datetime:
    return entry.timestamp


def _stuck(
    node: NodeFacts,
    now: datetime,
    runtime_stats: Mapping[str, RuntimeStats],
    subtree: Mapping[str, datetime],
    settings: AnomalySettings,
) -> Anomaly | None:
    """A STARTED node with no sign of progress for longer than its threshold."""
    started = node.state_since
    if node.state != TaskState.STARTED or started is None:
        return None
    progress = max(
        started,
        node.replaced_progress or started,
        subtree.get(node.task_id, started),
    )
    stats = (
        _NO_STATS
        if node.name.startswith(_BUILTIN_PREFIX)
        else runtime_stats.get(node.name, _NO_STATS)
    )
    threshold = _threshold(stats, settings)
    if now - progress <= threshold:
        return None
    return Anomaly(
        kind=AnomalyKind.STUCK,
        task_id=node.task_id,
        name=node.name,
        since=started,
        hostname=node.state_host,
        elapsed_ms=(now - progress) // _MILLISECOND,
        threshold_ms=threshold // _MILLISECOND,
        p95_ms=stats.p95_ms,
        runtime_samples=stats.runtime_samples,
    )


def _threshold(stats: RuntimeStats, settings: AnomalySettings) -> timedelta:
    """``max(k x p95, floor)`` with enough samples, else ``max(ceiling, floor)``."""
    if stats.p95_ms is not None and stats.runtime_samples >= settings.stuck_min_samples:
        scaled_ms = settings.stuck_factor * stats.p95_ms
        # Total for any factor: timedelta raises OverflowError beyond about +-8.6e16 ms.
        # inf takes the cap; negative and nan (inf x 0) fall to the floor.
        if scaled_ms >= MAX_STUCK_THRESHOLD / _MILLISECOND:
            scaled = MAX_STUCK_THRESHOLD
        elif scaled_ms >= 0:
            scaled = timedelta(milliseconds=scaled_ms)
        else:
            scaled = timedelta(0)
        return max(scaled, settings.stuck_floor)
    return max(settings.stuck_ceiling, settings.stuck_floor)


def _subtree_progress(
    entries: Iterable[LinkLike], roots: Sequence[str]
) -> dict[str, datetime]:
    """Newest ``last_updated`` below each of ``roots``, walking ``reported_parent_id`` edges.

    Only roots that have descendants appear. One memoized pass; a parent cycle
    (impossible from Celery's IDs) is cut at its back edge and the nodes it
    touches are recomputed by a plain walk, so the answer stays exact.
    """
    if not roots:
        return {}
    updated: dict[str, datetime] = {}
    children: dict[str, list[str]] = defaultdict(list)
    for entry in entries:
        updated[entry.task_id] = entry.last_updated
        parent = entry.reported_parent_id
        # A parent that holds no node is never walked: roots and children are nodes.
        if parent is not None and parent != entry.task_id:
            children[parent].append(entry.task_id)
    newest: dict[str, datetime] = {}
    tainted: set[str] = set()
    on_path: set[str] = set()
    for root in roots:
        if root not in children or root in newest or root in on_path:
            continue
        _walk(
            root,
            updated=updated,
            children=children,
            newest=newest,
            tainted=tainted,
            on_path=on_path,
        )
    for task_id in tainted:
        newest.pop(task_id, None)
        newest[task_id] = _reachable_newest(task_id, updated, children)
    return newest


def _walk(
    root: str,
    *,
    updated: Mapping[str, datetime],
    children: Mapping[str, list[str]],
    newest: dict[str, datetime],
    tainted: set[str],
    on_path: set[str],
) -> None:
    """Fill ``newest`` for ``root`` and everything below it (iterative post-order)."""
    stack: list[tuple[str, int]] = [(root, 0)]
    on_path.add(root)
    while stack:
        task_id, index = stack.pop()
        kids = children.get(task_id, ())
        if index < len(kids):
            stack.append((task_id, index + 1))
            kid = kids[index]
            if kid in on_path:
                tainted.add(task_id)
            elif kid not in newest and kid in children:
                on_path.add(kid)
                stack.append((kid, 0))
            continue
        on_path.discard(task_id)
        # ``kids`` is never empty: only nodes that have children are walked.
        seen = [updated[kid] for kid in kids]
        seen += [newest[kid] for kid in kids if kid in newest]
        newest[task_id] = max(seen)
        if any(kid in tainted for kid in kids):
            tainted.add(task_id)


def _reachable_newest(
    start: str,
    updated: Mapping[str, datetime],
    children: Mapping[str, list[str]],
) -> datetime:
    """Newest ``last_updated`` among the nodes reachable below ``start`` (not itself).

    ``start`` has a child other than itself, so something is always reachable.
    """
    seen = {start}
    pending = list(children[start])
    reached: list[datetime] = []
    while pending:
        task_id = pending.pop()
        if task_id in seen:
            continue
        seen.add(task_id)
        reached.append(updated[task_id])
        pending.extend(children.get(task_id, ()))
    return max(reached)
