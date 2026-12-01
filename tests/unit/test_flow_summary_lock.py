"""A graph page summarizes its flows without holding the store lock for the flow's size.

Spec: ``.context/features/flow-summary-lock.md``. Before, ``get_root_flows`` ran
``flow_summary`` and ``member_row_ends`` over each root's whole graph, and snapshotted
every child of a GROUP/CHORD root, inside one hold: 836,359 profile events (70 ms) at
8,800 members. Now the page hold copies the roots and each flow is read in short holds.
"""

from __future__ import annotations

import gc
import json
import statistics
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI

from stemtrace.core.events import TaskEvent, TaskState
from stemtrace.core.graph import NodeType, TaskNode, flow_summary, member_row_ends
from stemtrace.server.api.routes import create_api_router
from stemtrace.server.store import FLOW_SLICE, GraphStore, RootFlows, _snapshot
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
        """The page hold and the median flow-slice hold, each the best of 9 calls.

        The median, not the longest: a flow with 276 slices has more chances than one
        with 2 to catch a scheduler pause, while work over the whole store shows in every slice.
        """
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
                slice_ = min(slice_, statistics.median(timed.holds[1:]))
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
    # A slice copies 32 nodes at either size: C work over the whole store shows in the median.
    assert big_slice <= 2 * small_slice + 0.0005, (
        f"median slice hold {small_slice * 1000:.2f} ms at {SMALL}, {big_slice * 1000:.2f} ms at {BIG}"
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
    store = _chain_store(400)
    added: list[str] = []

    def act(n: int) -> None:
        tail = f"m{399 + len(added)}"
        added.append(f"x{n}")
        _member(store, 1000 + n, group=None, parent=tail, prefix="x")

    lock = _count_at_each_hold(store, act)

    page = store.get_root_flows(limit=1, with_member_ends=True)

    summary = page.summaries["m0"]
    assert lock.interleavings > 10, "the read must span many holds"
    assert summary.task_count == sum(summary.state_counts.values())
    assert 400 <= summary.task_count <= 400 + len(added)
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
    elif name == "rows":  # each member is a two-task row: the end is the second task
        for i in range(4):
            _member(store, i)
            _member(store, 10 + i, group=None, parent=f"m{i}")
            store._graph.nodes[f"m{i}"].group_id = None
    else:  # nested
        _member(store, 0, group=None)
        for i in range(1, 7):
            _member(store, i, group="N", parent="m0")
            _member(store, 10 + i, group=None, parent=f"m{i}")
    return store


FLOWS = [*_CAPTURES, "chain100", "group50", "group1", "nested", "rows"]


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


# --- L3, L4: what a read copies, and how many holds it takes -----------------------


def _fan_store(width: int) -> GraphStore:
    store = GraphStore(max_nodes=width + 100)
    _member(store, 0, group=None)
    for i in range(1, width):
        _member(store, i, group=None, parent="m0")
    return store


def _comb_store(length: int) -> GraphStore:
    """A chain whose every node also has a leaf child."""
    store = GraphStore(max_nodes=2 * length + 100)
    _member(store, 0, group=None)
    for i in range(1, length):
        _member(store, i, group=None, parent=f"m{i - 1}")
    for i in range(length):
        _member(store, i, group=None, parent=f"m{i}", prefix="leaf")
    return store


SHAPES = {
    "chain": _chain_store,
    "fan": _fan_store,
    "comb": _comb_store,
    "group": _group_store,
}


@pytest.mark.parametrize("shape", ["chain", "fan", "comb"])
def test_get_root_flows_on_a_task_rooted_flow_copies_no_events_but_the_roots(
    shape: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = SHAPES[shape](300)
    full_copies: list[str] = []
    real = TaskNode.snapshot

    def counting(self: TaskNode) -> TaskNode:
        full_copies.append(self.task_id)
        return real(self)

    monkeypatch.setattr(TaskNode, "snapshot", counting)

    page = store.get_root_flows(limit=5, with_member_ends=True)

    assert full_copies == ["m0"], "only the page's root is a full copy"
    graph, with_events = store._read_flow(page.roots[0])
    assert with_events == {"m0"}
    assert page.summaries["m0"].task_count == len(graph) >= 300
    assert all(not n.events for i, n in graph.items() if i != "m0")


def test_get_root_flows_copies_the_events_of_a_failed_member_but_not_of_the_rest() -> (
    None
):
    store = GraphStore()
    _member(store, 0, group=None)
    for i in range(1, 6):
        _member(
            store,
            i,
            group=None,
            parent="m0",
            state=TaskState.FAILURE if i == 3 else TaskState.SUCCESS,
        )

    graph, with_events = store._read_flow(_snapshot(store._graph.nodes["m0"]))

    assert with_events == {"m0", "m3"}
    assert [len(n.events) for n in graph.values()] == [
        1 if i in with_events else 0 for i in graph
    ]


def _best_ms(call: Any) -> float:
    best = float("inf")
    for _ in range(3):
        start = time.perf_counter()
        call()
        best = min(best, time.perf_counter() - start)
    return best * 1000


@pytest.mark.parametrize("shape", ["chain", "fan"])
def test_get_root_flows_costs_a_fraction_of_a_full_copy_of_the_flow(
    shape: str,
) -> None:
    """L3 in time: copying every node whole costs more than the read (0.62 on 3.11 in CI)."""
    store = SHAPES[shape](BIG)
    nodes = list(store._graph.nodes.values())

    read_ms = _best_ms(lambda: store.get_root_flows(limit=50))
    full_ms = _best_ms(lambda: [_snapshot(n) for n in nodes])

    assert read_ms <= 0.85 * full_ms, (
        f"read {read_ms:.1f} ms, a full copy of {len(nodes)} nodes {full_ms:.1f} ms"
    )


@pytest.mark.parametrize("shape", ["chain", "fan", "comb", "group"])
@pytest.mark.parametrize("size", [1, 31, 32, 33, 330, 1_000])
def test_get_root_flows_takes_about_one_hold_per_slice_of_nodes_on_any_shape(
    shape: str, size: int
) -> None:
    store = SHAPES[shape](size)
    lock = _count_at_each_hold(store, lambda n: None)

    page = store.get_root_flows(limit=5)

    nodes = sum(s.task_count for s in page.summaries.values())
    assert lock.interleavings <= 1 + -(-nodes // FLOW_SLICE) + len(page.roots)
    assert nodes >= size


def test_get_root_flows_with_a_repeated_or_looping_child_reads_each_node_once() -> None:
    store = _chain_store(5)
    nodes = store._graph.nodes
    nodes["m1"].children.extend(["m1", "m2", "m2", "m0", "m1"])
    nodes["m4"].children.append("m2")
    nodes["m0"].children.append("m1")

    def act(n: int) -> None:
        assert n < 100, "the read does not end"

    lock = _count_at_each_hold(store, act)

    page = store.get_root_flows(limit=1)

    assert page.summaries["m0"].task_count == 5
    assert lock.interleavings == 2


# --- R2 again: a copy does not change after it is taken ----------------------------


@pytest.mark.parametrize("shape", ["group", "chain"])
def test_get_root_flows_keeps_the_state_a_node_had_when_it_was_copied(
    shape: str,
) -> None:
    store = SHAPES[shape](100)
    live_events = store._graph.nodes["m1"].events

    def act(n: int) -> None:
        if n == 3:  # m0..m1 were copied by the first slice hold
            _member(
                store,
                1,
                state=TaskState.FAILURE,
                group="G" if shape == "group" else None,
                parent=None if shape == "group" else "m0",
            )

    lock = _count_at_each_hold(store, act)

    page = store.get_root_flows(limit=1, with_member_ends=True)

    assert lock.interleavings >= 3
    summary = next(iter(page.summaries.values()))
    assert store._graph.nodes["m1"].state == TaskState.FAILURE, "intake changed m1"
    assert len(live_events) == 2
    assert summary.state_counts == {"SUCCESS": 100}
    assert summary.state == TaskState.SUCCESS
    if shape == "group":
        assert page.related["m1"].state == TaskState.SUCCESS
        ends = {e.task_id: e for e in next(iter((page.member_ends or {}).values()))}
        assert ends["m1"].events is not live_events
        assert len(ends["m1"].events) == 1


def test_get_root_flows_copies_the_events_of_a_row_end_that_is_not_a_child() -> None:
    store = _generated("rows")  # each member's row ends in a grandchild of the root
    live_events = store._graph.nodes["m11"].events

    page = store.get_root_flows(limit=1, with_member_ends=True)

    ends = {e.task_id: e for e in next(iter((page.member_ends or {}).values()))}
    assert set(ends) == {"m11", "m12", "m13"}
    assert ends["m11"].events == live_events
    assert ends["m11"].events is not live_events


def test_get_root_flows_reads_a_node_with_more_children_than_a_slice() -> None:
    store = GraphStore()
    _member(store, 0, group=None)
    _member(store, 1, group=None, parent="m0")
    for i in range(2, 2 + 3 * FLOW_SLICE):
        _member(store, i, group=None, parent="m1")

    page = store.get_root_flows(limit=1)

    assert page.summaries["m0"].task_count == 2 + 3 * FLOW_SLICE


def test_get_root_flows_with_a_node_evicted_before_its_slice_leaves_it_out() -> None:
    store = _chain_store(100)

    def act(n: int) -> None:
        if n == 2:
            del store._graph.nodes["m40"]  # the third slice would have copied it

    _count_at_each_hold(store, act)

    page = store.get_root_flows(limit=1)

    count = page.summaries["m0"].task_count
    assert count == sum(page.summaries["m0"].state_counts.values())
    assert 40 <= count < 100


def test_get_root_flows_with_a_row_end_evicted_before_its_events_are_read_names_it_bare() -> (
    None
):
    store = _generated("rows")
    real = store._events_of

    def evicting(ids: list[str]) -> dict[str, list[Any]]:
        del store._graph.nodes["m11"]
        return real(ids)

    store._events_of = evicting  # type: ignore[method-assign]  # a seam for the race

    page = store.get_root_flows(limit=5, with_member_ends=True)

    ends = {
        e.task_id: len(e.events) for e in next(iter((page.member_ends or {}).values()))
    }
    assert ends == {"m11": 0, "m12": 1, "m13": 1}


def test_get_root_flows_with_the_flow_evicted_after_the_page_hold_reads_a_slice_a_hold() -> (
    None
):
    """Missing IDs count toward a slice too, so draining an evicted flow is no one long hold."""
    store = _group_store(1_000)
    root = _snapshot(store._graph.nodes[store.get_root_flows(limit=1).roots[0].task_id])
    kept = _longest_hold(store, lambda s: s._read_flow(root))
    store._max_nodes = 50  # newer tasks evict the whole group, as between two holds
    for i in range(50):
        _member(store, i, group=None, prefix="new")
    gone = sum(member not in store._graph.nodes for member in root.children)
    assert gone >= 900, f"only {gone} members were evicted"

    drained = _longest_hold(store, lambda s: s._read_flow(root))

    assert drained <= kept, (
        f"one hold did {drained} events; a slice of copies did {kept}"
    )
