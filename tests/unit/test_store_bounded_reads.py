"""List scans hold the store lock for O(limit) work, so ingestion doesn't wait on them."""

from __future__ import annotations

import gc
import sys
import time
import tracemalloc
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any

import pytest

from stemtrace.core.events import TaskEvent, TaskState
from stemtrace.server.store import GraphStore

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

NOW = datetime(2026, 10, 18, 12, 0, tzinfo=timezone.utc)
LIMIT = 50
GRAPH_LIMIT = 2
SMALL, BIG = 3_000, 20_000
HOLD_TRIES = 9


def _add_run(store: GraphStore, i: int) -> None:
    """A run of three events with worker, queue and (a quarter of them) an exception."""
    failed = i % 4 == 0
    for step, state in enumerate(
        (
            TaskState.PENDING,
            TaskState.STARTED,
            TaskState.FAILURE if failed else TaskState.SUCCESS,
        )
    ):
        store.add_event(
            TaskEvent(
                task_id=f"t{i}",
                name=f"app.task{i % 50}",
                state=state,
                timestamp=NOW - timedelta(seconds=(i * 7) % 7200 + 3 - step),
                hostname=f"worker{i % 5}@host{i % 5}",
                queue=f"queue{i % 4}",
                exception_type=f"Err{i % 7}" if failed and step == 2 else None,
            )
        )


def _store(count: int) -> GraphStore:
    store = GraphStore(max_nodes=count + 10_000)
    for i in range(count):
        _add_run(store, i)
    gc.collect()  # so no collection of the build's garbage lands in a timed hold
    return store


@pytest.fixture(scope="module")
def small_store() -> GraphStore:
    return _store(SMALL)


@pytest.fixture(scope="module")
def big_store() -> GraphStore:
    return _store(BIG)


GRAPH_MID, GRAPH_BIG = 30_000, 60_000


def _roots_store(count: int, *, frozen_clock: bool = False) -> GraphStore:
    """One event a root: the cheapest store with enough roots for a copy to show.

    With ``frozen_clock`` the flow-time gate never opens, so a change after the
    first scan is read through the published snapshot, never recomputed.
    """
    store = (
        GraphStore(max_nodes=count + 10_000, clock=lambda: 0.0)
        if frozen_clock
        else GraphStore(max_nodes=count + 10_000)
    )
    for i in range(count):
        store.add_event(
            TaskEvent(
                task_id=f"f{i}",
                name="app.flow",
                state=TaskState.SUCCESS,
                timestamp=NOW - timedelta(seconds=i % 7200),
            )
        )
    gc.collect()
    return store


@pytest.fixture(scope="module")
def mid_roots_store() -> GraphStore:
    return _roots_store(GRAPH_MID)


@pytest.fixture(scope="module")
def many_roots_store() -> GraphStore:
    return _roots_store(GRAPH_BIG)


@pytest.fixture(scope="module")
def late_mid_store() -> GraphStore:
    return _roots_store(GRAPH_MID, frozen_clock=True)


@pytest.fixture(scope="module")
def late_many_store() -> GraphStore:
    return _roots_store(GRAPH_BIG, frozen_clock=True)


class _CountingLock:
    """An RLock that counts the holder's traced lines and calls in each outermost hold.

    A line trace, not a profile hook: a comprehension's loop is inlined in its
    frame (Python 3.12+), so only line events see O(n) work done in one.
    """

    def __init__(self, lock: Any) -> None:
        self._lock = lock
        self._depth = 0
        self._work = 0
        self._previous: Any = None
        self._holder: Any = None
        self.longest = 0

    def _trace(self, frame: object, event: str, arg: object) -> Any:
        self._work += 1
        return self._trace

    def __enter__(self) -> None:
        self._lock.acquire()
        self._depth += 1
        if self._depth == 1:
            self._work = 0
            self._previous = sys.gettrace()
            self._holder = sys._getframe(1)  # the frame that took the lock
            sys.settrace(self._trace)
            self._holder.f_trace = self._trace

    def __exit__(self, *exc: object) -> None:
        if self._depth == 1:
            sys.settrace(self._previous)
            self._holder.f_trace = None
            self._holder = None
            self.longest = max(self.longest, self._work)
        self._depth -= 1
        self._lock.release()


def _longest_hold(store: GraphStore, scan: Callable[[GraphStore], object]) -> int:
    """The longest store-lock hold (profile events) of one call of ``scan``."""
    real = store._lock
    counting = _CountingLock(real)
    store._lock = counting  # type: ignore[assignment]  # same protocol
    try:
        scan(store)
    finally:
        store._lock = real
    return counting.longest


_FROM = NOW - timedelta(hours=1)
_TO = NOW - timedelta(minutes=30)

# Every list scan, with a filter that matches about a fifth of the runs or more.
SCANS: dict[str, Callable[[GraphStore], object]] = {
    "default": lambda s: s.get_nodes(limit=LIMIT),
    "offset": lambda s: s.get_nodes(limit=LIMIT, offset=2_000),
    "state": lambda s: s.get_nodes(limit=LIMIT, state=TaskState.FAILURE),
    "name_contains": lambda s: s.get_nodes(limit=LIMIT, name_contains="task7"),
    "name_exact": lambda s: s.get_nodes(limit=LIMIT, name_exact="app.task7"),
    "from_date": lambda s: s.get_nodes(limit=LIMIT, from_date=_FROM),
    "to_date": lambda s: s.get_nodes(limit=LIMIT, to_date=_TO),
    "hostname": lambda s: s.get_nodes(limit=LIMIT, hostname="worker3@host3"),
    "queue": lambda s: s.get_nodes(limit=LIMIT, queue="queue2"),
    "exception_type": lambda s: s.get_nodes(limit=LIMIT, exception_type="Err3"),
    "task_names": lambda s: s.get_nodes(limit=LIMIT, task_names={"app.task7"}),
    "sorted": lambda s: s.get_nodes(
        limit=LIMIT, hostname="worker3@host3", sort_key=lambda r: r.runtime_ms
    ),
    # Graph pages are 2 roots: the hold is then the snapshot reads alone, so a
    # copy of every root or node stands out against it.
    "root_flows_from": lambda s: s.get_root_flows(limit=GRAPH_LIMIT, from_date=_FROM),
    "root_flows_to": lambda s: s.get_root_flows(limit=GRAPH_LIMIT, to_date=_TO),
    "root_nodes_from": lambda s: s.get_root_nodes(limit=GRAPH_LIMIT, from_date=_FROM),
    "root_flows_unfiltered": lambda s: s.get_root_flows(limit=GRAPH_LIMIT),
    "run_summaries": lambda s: s.get_task_run_summaries(),
    "unique_task_names": lambda s: s.get_unique_task_names(),
}


@pytest.mark.parametrize("scan", SCANS)
def test_scan_holds_the_store_lock_for_work_that_does_not_grow_with_the_store(
    scan: str, small_store: GraphStore, big_store: GraphStore
) -> None:
    run = SCANS[scan]
    # Flow times are cached for an unchanged store; time the warm path (the
    # cold compute is a separate limitation).
    run(small_store)
    run(big_store)

    small = _longest_hold(small_store, run)
    big = _longest_hold(big_store, run)

    # 6x the runs may add a few events (a longer dict iteration is one C call),
    # never work per run.
    assert big <= small + 100, f"{scan}: held {small} events at {SMALL}, {big} at {BIG}"
    # A graph page snapshots each root's children too, about 105 events a root
    # (the task list's ~62 a row, plus the children), so 150 a row of headroom.
    assert big <= 150 * LIMIT, f"{scan}: held {big} events for a page of {LIMIT}"


class _TimedLock:
    """An RLock that records the wall-clock time of every outermost hold."""

    def __init__(self, lock: Any) -> None:
        self._lock = lock
        self._depth = 0
        self._since = 0.0
        self.holds: list[float] = []

    def __enter__(self) -> None:
        self._lock.acquire()
        self._depth += 1
        if self._depth == 1:
            self._since = time.perf_counter()

    def __exit__(self, *exc: object) -> None:
        if self._depth == 1:
            self.holds.append(time.perf_counter() - self._since)
        self._depth -= 1
        self._lock.release()


def _best_hold_s(
    store: GraphStore, scan: Callable[[GraphStore], object], *, tries: int = HOLD_TRIES
) -> float:
    """The smallest total lock hold of one ``scan`` call over several tries (C work included)."""
    real = store._lock
    timed = _TimedLock(real)
    store._lock = timed  # type: ignore[assignment]  # same protocol
    best = float("inf")
    gc_was_on = gc.isenabled()
    gc.disable()  # a collection inside a hold would time the whole heap
    try:
        for _ in range(tries):
            timed.holds.clear()
            scan(store)
            best = min(best, sum(timed.holds))
    finally:
        if gc_was_on:
            gc.enable()
        store._lock = real
    return best


# Graph lists read a published snapshot of the flow order and times: their holds
# copy nothing per root. Two deterministic checks guard that, because timing is
# not one (a host's cache costs flaked it on CI):
# - bytes allocated in a hold: a copy of any container grows it by 8+ bytes a root;
# - elements read in a hold from every container field of the published snapshot
#   (``_FlowTimes``), through proxies that count the access paths they allow
#   (iterate, contain, index, slice, keys, values, items, get, set, insert) and
#   raise on any other. A scan, a search, a max or a reversed walk of those
#   containers is counted or raises.
# Covered: the holds of the four graph scans on a static store, and with one root
# added after the publish (the late-root path: timing the root, ``extra_order``, the
# merge in ``_merged_order``). Not covered: work on a container outside the snapshot
# that neither allocates nor raises, such as a non-allocating scan of the graph's
# node dict; late roots in numbers (one late root a measurement, not a burst).
GRAPH_SCANS = {
    "root_flows_unfiltered",
    "root_flows_from",
    "root_flows_to",
    "root_nodes_from",
}
_FLOW_SCAN = SCANS["root_flows_unfiltered"]
ALLOC_SLACK_BYTES = 4_096  # a copy of 30k more roots is 240,000
TASK_FACTOR, TASK_SLACK_S = 2.0, 0.003


class _Meter:
    """Counts the elements a store lock holder reads of the instrumented containers."""

    def __init__(self) -> None:
        self.holding = False
        self.reads = 0

    def add(self, count: int) -> None:
        if self.holding:
            self.reads += count


class _Proxy:
    """Base of the snapshot proxies: counts what a hold reads; refuses unlisted access.

    Not a list, dict or frozenset subclass: C code can't take a fast path around
    it, and an operation it doesn't define raises instead of passing unseen.
    """

    def __init__(self, items: Any, meter: _Meter) -> None:
        self._items = items
        self._meter = meter

    def __len__(self) -> int:
        return len(self._items)

    def __iter__(self) -> Iterator[Any]:
        for item in self._items:
            self._meter.add(1)
            yield item

    def __contains__(self, item: object) -> bool:
        self._meter.add(len(self._items) if self._scans_to_contain else 1)
        return item in self._items

    def __eq__(self, other: object) -> bool:
        raise TypeError("compare of a snapshot container is not instrumented")

    __hash__ = None  # type: ignore[assignment]  # a proxy is not hashable

    def __reversed__(self) -> Iterator[Any]:
        raise TypeError("reversed() of a snapshot container is not instrumented")

    _scans_to_contain = False


class _ListProxy(_Proxy):
    _scans_to_contain = True

    def __getitem__(self, key: Any) -> Any:
        found = self._items[key]
        self._meter.add(len(found) if isinstance(key, slice) else 1)
        return found

    def index(self, *args: Any, **kwargs: Any) -> int:
        self._meter.add(len(self._items))
        return self._items.index(*args, **kwargs)

    def count(self, item: object) -> int:
        self._meter.add(len(self._items))
        return self._items.count(item)

    def insert(self, position: int, item: Any) -> None:
        self._meter.add(1)
        self._items.insert(position, item)


class _DictProxy(_Proxy):
    def __getitem__(self, key: str) -> Any:
        self._meter.add(1)
        return self._items[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self._meter.add(1)
        self._items[key] = value

    def get(self, key: str, default: Any = None) -> Any:
        self._meter.add(1)
        return self._items.get(key, default)

    def keys(self) -> Iterator[str]:
        return iter(self)

    def values(self) -> Iterator[Any]:
        return (self._items[key] for key in iter(self))

    def items(self) -> Iterator[tuple[str, Any]]:
        return ((key, self._items[key]) for key in iter(self))


class _SetProxy(_Proxy):
    pass


def _proxied(value: object, meter: _Meter, field: str) -> object:
    """The value itself if it is a number, else its counting proxy; any other type fails."""
    if isinstance(value, (int, float)):
        return value
    for kind, proxy in (
        (list, _ListProxy),
        (dict, _DictProxy),
        (frozenset, _SetProxy),
    ):
        if isinstance(value, kind):
            return proxy(value, meter)
    raise AssertionError(
        f"_FlowTimes.{field} is a {type(value).__name__}: instrument it"
    )


class _AllocLock:
    """An RLock that records, over every outermost hold, the peak bytes allocated and elements read."""

    def __init__(self, lock: Any, meter: _Meter | None = None) -> None:
        self._lock = lock
        self._meter = meter
        self._depth = 0
        self._base = 0
        self.peak = 0
        self.reads = 0

    def __enter__(self) -> None:
        self._lock.acquire()
        self._depth += 1
        if self._depth == 1:
            tracemalloc.reset_peak()
            self._base = tracemalloc.get_traced_memory()[0]
            if self._meter is not None:
                self._meter.reads = 0
                self._meter.holding = True

    def __exit__(self, *exc: object) -> None:
        if self._depth == 1:
            self.peak = max(self.peak, tracemalloc.get_traced_memory()[1] - self._base)
            if self._meter is not None:
                self._meter.holding = False
                self.reads = max(self.reads, self._meter.reads)
        self._depth -= 1
        self._lock.release()


def _peak_hold_bytes(store: GraphStore, scan: Callable[[GraphStore], object]) -> int:
    """The most bytes any one store-lock hold of ``scan`` allocated."""
    return _measure_hold(store, scan, None)[0]


def _measure_hold(
    store: GraphStore, scan: Callable[[GraphStore], object], meter: _Meter | None
) -> tuple[int, int]:
    """The most bytes allocated and the most elements read by one hold of ``scan``."""
    real = store._lock
    tracked = _AllocLock(real, meter)
    store._lock = tracked  # type: ignore[assignment]  # same protocol
    tracemalloc.start()
    try:
        scan(store)
    finally:
        tracemalloc.stop()
        store._lock = real
    return tracked.peak, tracked.reads


def _hold_reads(store: GraphStore, scan: Callable[[GraphStore], object]) -> int:
    """The most snapshot elements one hold of ``scan`` read; every container field is proxied."""
    cache = store._flow_cache
    assert cache is not None, "run a scan first so the flow order is published"
    meter = _Meter()
    store._flow_cache = type(cache)(
        *(_proxied(getattr(cache, f), meter, f) for f in cache._fields)
    )
    try:
        return _measure_hold(store, scan, meter)[1]
    finally:
        store._flow_cache = cache


@pytest.mark.parametrize("scan", sorted(GRAPH_SCANS))
def test_graph_scan_hold_allocates_no_more_at_more_roots(
    scan: str, mid_roots_store: GraphStore, many_roots_store: GraphStore
) -> None:
    """A hold that copies the order, the times or the node keys allocates per root."""
    run = SCANS[scan]
    # The first scan publishes the flow order; measure the warm path.
    run(mid_roots_store)
    run(many_roots_store)
    small = _peak_hold_bytes(mid_roots_store, run)
    big = _peak_hold_bytes(many_roots_store, run)
    assert big <= small + ALLOC_SLACK_BYTES, (
        f"{scan}: a hold allocated {small} bytes at {GRAPH_MID} roots, {big} at {GRAPH_BIG}"
    )


@pytest.mark.parametrize("scan", sorted(GRAPH_SCANS))
def test_graph_scan_hold_reads_no_more_of_the_flow_snapshot_at_more_roots(
    scan: str, mid_roots_store: GraphStore, many_roots_store: GraphStore
) -> None:
    """A hold that scans, searches or aggregates the order or times reads per root."""
    run = SCANS[scan]
    run(mid_roots_store)
    run(many_roots_store)
    small = _hold_reads(mid_roots_store, run)
    big = _hold_reads(many_roots_store, run)
    assert big <= small, (
        f"{scan}: a hold read {small} elements at {GRAPH_MID} roots, {big} at {GRAPH_BIG}"
    )


def _under_lock(
    read: Callable[[Any, GraphStore], object],
) -> Callable[[GraphStore], None]:
    """A scan that does ``read(snapshot, store)`` in one store-lock hold."""

    def scan(store: GraphStore) -> None:
        with store._lock:
            read(store._flow_cache, store)

    return scan


_O_N_READS: dict[str, Callable[[Any, GraphStore], object]] = {
    "iterate_order": lambda c, s: sum(1 for _ in c.order),
    "list_of_order": lambda c, s: list(c.order),
    "order_contains": lambda c, s: "zz" in c.order,
    "max_of_times_values": lambda c, s: max(c.times.values()),
    "dict_of_times": lambda c, s: dict(c.times),
    "max_of_roots": lambda c, s: max(c.roots),
}
_REFUSED_READS: dict[str, Callable[[Any, GraphStore], object]] = {
    "reversed_order": lambda c, s: max(reversed(c.order)),
    "roots_subset_of_node_keys": lambda c, s: c.roots <= s._graph.nodes.keys(),
    "order_equality": lambda c, s: c.order == [],
}


def _add_late_root(store: GraphStore, task_id: str) -> None:
    """A root first seen after the snapshot was published."""
    store.add_event(
        TaskEvent(
            task_id=task_id, name="app.flow", state=TaskState.SUCCESS, timestamp=NOW
        )
    )


@pytest.mark.parametrize("scan", sorted(GRAPH_SCANS))
def test_graph_scan_hold_reads_no_more_with_a_late_root_at_more_roots(
    scan: str, late_mid_store: GraphStore, late_many_store: GraphStore
) -> None:
    """The first scan after a new root times it and, unfiltered, merges the late roots in."""
    run = SCANS[scan]
    run(late_mid_store)
    run(late_many_store)
    # A fresh root for each measurement: a root that was timed is not timed again.
    _add_late_root(late_mid_store, f"late-{scan}")
    _add_late_root(late_many_store, f"late-{scan}")
    small = _hold_reads(late_mid_store, run)
    big = _hold_reads(late_many_store, run)
    assert small > 0, f"{scan}: the late-root path was not metered"
    assert big <= small, (
        f"{scan}: a hold read {small} elements at {GRAPH_MID} roots, {big} at {GRAPH_BIG}"
    )


@pytest.mark.parametrize("name", sorted(_O_N_READS))
def test_snapshot_proxies_count_a_read_of_every_root(
    name: str, mid_roots_store: GraphStore
) -> None:
    """Positive control: each known O(roots) read meters at least one element a root."""
    _FLOW_SCAN(mid_roots_store)
    assert _hold_reads(mid_roots_store, _under_lock(_O_N_READS[name])) >= GRAPH_MID


def test_snapshot_proxy_counts_a_read_of_the_late_roots() -> None:
    """Positive control for ``extra_order``: empty in a static store, so it needs a late root."""
    store = _roots_store(50, frozen_clock=True)
    _FLOW_SCAN(store)
    _add_late_root(store, "late")
    _FLOW_SCAN(store)  # times the late root: it joins ``extra_order``
    cache = store._flow_cache
    assert cache is not None
    assert cache.extra_order == ["late"]
    assert _hold_reads(store, _under_lock(lambda c, s: list(c.extra_order))) == 1


@pytest.mark.parametrize("name", sorted(_REFUSED_READS))
def test_snapshot_proxies_refuse_reads_they_do_not_count(
    name: str, mid_roots_store: GraphStore
) -> None:
    """A read path the proxies don't count raises instead of passing unseen."""
    _FLOW_SCAN(mid_roots_store)
    with pytest.raises(
        TypeError, match=r"not instrumented|unsupported operand|not supported"
    ):
        _hold_reads(mid_roots_store, _under_lock(_REFUSED_READS[name]))


def test_snapshot_fields_are_all_numbers_or_instrumented_containers(
    mid_roots_store: GraphStore,
) -> None:
    """A new ``_FlowTimes`` field of another type fails here until it is instrumented."""
    _FLOW_SCAN(mid_roots_store)
    cache = mid_roots_store._flow_cache
    assert cache is not None
    meter = _Meter()
    kinds = {
        f: type(_proxied(getattr(cache, f), meter, f)).__name__ for f in cache._fields
    }
    assert kinds == {
        "changes": "int",
        "ready_at": "float",
        "times": "_DictProxy",
        "order": "_ListProxy",
        "roots": "_SetProxy",
        "extra_order": "_ListProxy",
    }
    with pytest.raises(AssertionError, match="instrument it"):
        _proxied(("a", "tuple"), meter, "new_field")


@pytest.mark.parametrize("scan", sorted(set(SCANS) - GRAPH_SCANS))
def test_scan_lock_hold_in_wall_clock_stays_near_the_smaller_store(
    scan: str, small_store: GraphStore, big_store: GraphStore
) -> None:
    """C-level work (a sort, a copy) is invisible to the trace count; time it."""
    run = SCANS[scan]
    run(small_store)
    run(big_store)
    small = _best_hold_s(small_store, run)
    big = _best_hold_s(big_store, run)
    assert big <= TASK_FACTOR * small + TASK_SLACK_S, (
        f"{scan}: {small * 1000:.2f} ms at {SMALL}, {big * 1000:.2f} ms at {BIG}"
    )
