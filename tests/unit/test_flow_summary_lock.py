"""A graph page summarizes its flows without holding the store lock for the flow's size.

Spec: ``.context/features/flow-summary-lock.md``. Before, ``get_root_flows`` ran
``flow_summary`` and ``member_row_ends`` over each root's whole graph, and snapshotted
every child of a GROUP/CHORD root, inside one hold: 836,359 profile events (70 ms) at
8,800 members. Now the page hold copies the roots and each flow is read in short holds.
"""

from __future__ import annotations

import gc
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI

from stemtrace.core.events import TaskEvent, TaskState
from stemtrace.core.graph import NodeType, flow_summary, member_row_ends
from stemtrace.server.api.routes import create_api_router
from stemtrace.server.store import GraphStore, RootFlows, _snapshot
from tests.conftest import InterleavingLock
from tests.unit.test_store_bounded_reads import _longest_hold, _TimedLock
from tests.unit.test_summary_routes_off_loop import (
    MAX_LOOP_WORK,
    _get,
    _longest_loop_hold,
)

T0 = datetime(2026, 1, 1, tzinfo=timezone.utc)
SMALL, BIG = 50, 8_800
# M10's headroom for a graph page: about 150 profile events a row, 50 rows.
MAX_HOLD_EVENTS = 150 * 50
_CAPTURES: dict[str, list[dict[str, Any]]] = json.loads(
    (Path(__file__).parents[1] / "data" / "celery_flows.json").read_text()
)


def _member(
    store: GraphStore,
    i: int,
    *,
    state: TaskState = TaskState.SUCCESS,
    group: str | None = "G",
    parent: str | None = None,
    prefix: str = "m",
) -> None:
    store.add_event(
        TaskEvent(
            task_id=f"{prefix}{i}",
            name="app.fetch",
            state=state,
            timestamp=T0 + timedelta(seconds=i),
            group_id=group,
            parent_id=parent,
            kwargs={"site": "shop.eu"},
        )
    )


def _group_store(members: int) -> GraphStore:
    store = GraphStore(max_nodes=members + 100)
    for i in range(members):
        _member(store, i)
    gc.collect()  # a collection inside a timed hold would time the whole heap
    return store


def _chain_store(length: int) -> GraphStore:
    store = GraphStore(max_nodes=length + 100)
    _member(store, 0, group=None)
    for i in range(1, length):
        _member(store, i, group=None, parent=f"m{i - 1}")
    return store


def _old_flows(store: GraphStore, *, with_member_ends: bool) -> RootFlows:
    """What ``get_root_flows`` returned before: everything read in one hold."""
    live_ids = [r.task_id for r in store.get_root_nodes(limit=100)[0]]
    with store._lock:
        nodes = store._graph.nodes
        roots = [_snapshot(nodes[rid]) for rid in live_ids]
        related = {root.task_id: root for root in roots}
        containers: set[str] = set()
        for root in roots:
            for child_id in root.children:
                child = nodes.get(child_id)
                if child is None or child.node_type != NodeType.TASK:
                    containers.add(child_id)
                if child is not None and not root.events and child_id not in related:
                    related[child_id] = _snapshot(child)
        summaries = {}
        member_ends = {}
        for rid in live_ids:
            graph = store._graph_locked(rid)
            ends = member_row_ends(graph, rid) if with_member_ends else None
            summaries[rid] = flow_summary(graph, rid, ends)
            if ends is not None:
                member_ends[rid] = [(e.task_id, e.name, list(e.events)) for e in ends]
    return RootFlows(roots, related, summaries, 0, containers, member_ends)  # type: ignore[arg-type]  # tuples stand in for NodeNaming


def _as_comparable(page: RootFlows) -> dict[str, Any]:
    ends = page.member_ends
    return {
        "roots": [r.model_dump() for r in page.roots],
        "related": {k: v.model_dump() for k, v in sorted(page.related.items())},
        "summaries": {k: v.model_dump() for k, v in sorted(page.summaries.items())},
        "containers": sorted(page.containers),
        "member_ends": None
        if ends is None
        else {k: [tuple(n) for n in v] for k, v in sorted(ends.items())},
    }


# --- L1: lock hold ------------------------------------------------------------------


@pytest.mark.parametrize("with_member_ends", [False, True])
def test_get_root_flows_longest_hold_does_not_grow_with_flow_size(
    with_member_ends: bool,
) -> None:
    def scan(store: GraphStore) -> object:
        return store.get_root_flows(limit=2, with_member_ends=with_member_ends)

    small, big = _group_store(SMALL), _group_store(BIG)
    scan(small)
    scan(big)

    small_hold = _longest_hold(small, scan)
    big_hold = _longest_hold(big, scan)

    assert big_hold <= small_hold + 100, (
        f"held {small_hold} events at {SMALL} members, {big_hold} at {BIG}"
    )
    assert big_hold <= MAX_HOLD_EVENTS, f"held {big_hold} events at {BIG} members"


@pytest.mark.parametrize("with_member_ends", [False, True])
def test_get_root_flows_longest_hold_in_wall_clock_stays_near_the_small_flow(
    with_member_ends: bool,
) -> None:
    """C-level work (a list copy, a sort) is invisible to the trace count; time each hold."""

    def best_holds_s(store: GraphStore) -> tuple[float, float]:
        """The page hold and the longest flow-slice hold, each the best of 9 calls."""
        real = store._lock
        timed = _TimedLock(real)
        store._lock = timed  # type: ignore[assignment]  # same protocol
        page, slice_ = float("inf"), float("inf")
        gc.disable()  # a collection inside a hold would time the whole heap
        try:
            for _ in range(9):
                timed.holds.clear()
                store.get_root_flows(limit=2, with_member_ends=with_member_ends)
                page = min(page, timed.holds[0])
                slice_ = min(slice_, max(timed.holds[1:]))
        finally:
            gc.enable()
            store._lock = real
        return page, slice_

    small_page, small_slice = best_holds_s(_group_store(SMALL))
    big_page, big_slice = best_holds_s(_group_store(BIG))

    # The page hold copies the root, whose 8,800 child IDs cost 0.3 to 0.9 ms (8 runs).
    assert big_page <= 2 * small_page + 0.002, (
        f"page hold {small_page * 1000:.2f} ms at {SMALL}, {big_page * 1000:.2f} ms at {BIG}"
    )
    # A slice copies 32 nodes at either size: C work over the whole store shows here.
    assert big_slice <= 2 * small_slice + 0.0005, (
        f"slice hold {small_slice * 1000:.2f} ms at {SMALL}, {big_slice * 1000:.2f} ms at {BIG}"
    )


# --- R2, R3: intake while a summary is read ----------------------------------------


def _count_at_each_hold(store: GraphStore, act: Any) -> InterleavingLock:
    """Run ``act(n)`` before the n-th lock acquisition after the first (the page hold)."""
    calls = 0

    def before() -> None:
        nonlocal calls
        calls += 1
        if calls > 1:
            act(calls - 1)

    lock = InterleavingLock(store._lock, before)
    store._lock = lock  # type: ignore[assignment]  # same protocol
    return lock


def test_get_root_flows_with_nodes_added_between_holds_counts_a_consistent_subset() -> (
    None
):
    store = _chain_store(40)
    added: list[str] = []

    def act(n: int) -> None:
        tail = f"m{39 + len(added)}"
        added.append(f"x{n}")
        _member(store, 1000 + n, group=None, parent=tail, prefix="x")

    lock = _count_at_each_hold(store, act)

    page = store.get_root_flows(limit=1, with_member_ends=True)

    summary = page.summaries["m0"]
    assert lock.interleavings > 10, "the read must span many holds"
    assert summary.task_count == sum(summary.state_counts.values())
    assert 40 <= summary.task_count <= 40 + len(added)
    assert summary.state_counts == {"SUCCESS": summary.task_count}


def test_get_root_flows_with_a_member_failing_between_holds_still_sums_its_counts() -> (
    None
):
    store = _group_store(100)
    failed: list[int] = []

    def act(n: int) -> None:
        failed.append(n)
        _member(store, n, state=TaskState.FAILURE)

    lock = _count_at_each_hold(store, act)

    page = store.get_root_flows(limit=1)

    summary = next(iter(page.summaries.values()))
    assert lock.interleavings >= 2
    assert summary.task_count == 100
    assert sum(summary.state_counts.values()) == 100
    assert 0 <= summary.state_counts.get("FAILURE", 0) <= len(failed)
    assert (
        summary.state_counts.get("SUCCESS", 0) + summary.state_counts.get("FAILURE", 0)
        == 100
    )
    # The next read shows the settled state.
    store._lock = lock._inner
    settled = next(iter(store.get_root_flows(limit=1).summaries.values()))
    assert settled.state_counts["FAILURE"] == len(failed)


def test_get_root_flows_with_the_root_evicted_after_the_page_hold_still_summarizes_it() -> (
    None
):
    store = GraphStore(max_nodes=12)
    _member(store, 0, group=None)
    for i in range(1, 12):
        _member(store, i, group=None, parent=f"m{i - 1}")

    def act(n: int) -> None:
        _member(store, 5_000 + n, group=None, prefix="z")  # evicts the oldest unit

    _count_at_each_hold(store, act)

    page = store.get_root_flows(limit=1)

    assert [r.task_id for r in page.roots] == ["m0"]
    assert store.get_graph_from_root("m0") == {}, "the flow was evicted during the read"
    summary = page.summaries["m0"]
    assert 1 <= summary.task_count <= 12
    assert summary.task_count == sum(summary.state_counts.values())


# --- R1: a quiescent store gives what one hold gave ---------------------------------


def _generated(name: str) -> GraphStore:
    if name == "chain100":
        return _chain_store(100)
    store = GraphStore()
    if name == "group50":
        for i in range(50):
            _member(store, i)
    elif name == "group1":
        _member(store, 0)
    else:  # nested
        _member(store, 0, group=None)
        for i in range(1, 7):
            _member(store, i, group="N", parent="m0")
            _member(store, 10 + i, group=None, parent=f"m{i}")
    return store


FLOWS = [*_CAPTURES, "chain100", "group50", "group1", "nested"]


@pytest.mark.parametrize("with_member_ends", [False, True])
@pytest.mark.parametrize("flow", FLOWS)
def test_get_root_flows_on_a_quiet_store_equals_the_one_hold_reading(
    flow: str, with_member_ends: bool
) -> None:
    if flow in _CAPTURES:
        store = GraphStore()
        for raw in _CAPTURES[flow]:
            store.add_event(TaskEvent.model_validate(raw))
    else:
        store = _generated(flow)

    new = store.get_root_flows(limit=100, with_member_ends=with_member_ends)
    old = _old_flows(store, with_member_ends=with_member_ends)

    assert new.roots, "the flow lists at least one root"
    assert _as_comparable(new) == _as_comparable(old._replace(total=new.total))


# --- L2: loop work ------------------------------------------------------------------


@pytest.mark.slow
@pytest.mark.parametrize("key", [None, "site"])
@pytest.mark.parametrize(
    "path",
    ["/api/graphs?limit=50", "/api/graphs?limit=50&from_date=2025-12-31T00:00:00Z"],
)
async def test_graph_list_at_8800_members_keeps_loop_lag_within_budget(
    path: str, key: str | None
) -> None:
    app = FastAPI()
    app.include_router(
        create_api_router(_group_store(BIG), node_alias_from_arguments=key)
    )
    assert (await _get(app, "/api/health")).status_code == 200

    longest = await _longest_loop_hold(app, path)

    assert longest <= MAX_LOOP_WORK, f"loop did {longest} events (max {MAX_LOOP_WORK})"
