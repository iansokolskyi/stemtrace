"""The graph list reuses its flow times for up to a second (rows L1-L4 of the flow-time spec).

The store counts changes (a stored event or an eviction); the list recomputes the flow times only
for a changed store and once ``FLOW_TIMES_REFRESH_SECONDS`` passed since the last compute. The
clock is injected, so nothing sleeps. The differential test compares a cached list with the
brute-force oracle of ``test_flow_time`` whenever the cache is fresh.
"""

import random
import threading
import time
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi import FastAPI

from stemtrace.core.events import TaskEvent, TaskState
from stemtrace.core.graph import NodeType, TaskNode
from stemtrace.server.api import params
from stemtrace.server.api.routes import create_api_router
from stemtrace.server.store import (
    FLOW_TIMES_REFRESH_SECONDS,
    GraphStore,
    WorkerRegistry,
    _merged_order,
    _newest_first_key,
    _root_of_each,
)
from tests.unit.test_flow_time import (
    _CAPTURES,
    HOUR,
    NOW,
    _ending,
    _ev,
    _fuzz_events,
    _oracle,
    _recorded,
    _roots,
    ungated_store,
)


class FakeClock:
    """A monotonic reading that moves only when a test says so."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class CountingStore(GraphStore):
    """A store that counts how often the flow times are worked out."""

    computes = 0
    cost = 0.0  # seconds a compute takes on ``ticker``
    ticker: "FakeClock | None" = None

    def _flow_times_locked(self) -> dict[str, tuple[datetime, datetime]]:
        self.computes += 1
        if self.ticker is not None:
            self.ticker.advance(self.cost)
        return super()._flow_times_locked()


def _store(clock: FakeClock, max_nodes: int = 10_000) -> CountingStore:
    return CountingStore(max_nodes=max_nodes, clock=clock)


def test_two_lists_within_a_second_compute_once() -> None:
    """L1, also with a change between them."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("a", 3 * HOUR))
    store.add_event(_ev("b", 2 * HOUR))
    first = _roots(store)
    # A change inside the second: it moves "a" up only after the second.
    store.add_event(_ev("a-kid", timedelta(minutes=1), parent_id="a"))
    clock.advance(FLOW_TIMES_REFRESH_SECONDS - 0.001)
    second = _roots(store)
    assert store.computes == 1
    assert first == ["b", "a"]
    assert second == ["b", "a"]


def test_a_change_is_listed_once_a_second_has_passed() -> None:
    """L2: the second a change waits, and not before."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("a", 3 * HOUR))
    assert _roots(store) == ["a"]
    store.add_event(_ev("b", HOUR))
    clock.advance(FLOW_TIMES_REFRESH_SECONDS)
    assert _roots(store) == ["b", "a"]
    assert store.computes == 2


def test_a_new_event_of_a_known_flow_moves_it_after_the_second() -> None:
    """L2 for a flow's time, not only for a new root."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("a", 5 * HOUR))
    store.add_event(_ev("b", 3 * HOUR))
    assert _roots(store, from_date=NOW - 2 * HOUR) == []
    store.add_event(_ev("a-child", timedelta(minutes=1), parent_id="a"))
    assert _roots(store, from_date=NOW - 2 * HOUR) == []
    clock.advance(FLOW_TIMES_REFRESH_SECONDS)
    assert _roots(store, from_date=NOW - 2 * HOUR) == ["a"]


def test_a_store_that_did_not_change_never_recomputes() -> None:
    """L3: any amount of time, any filter."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("a", 3 * HOUR))
    store.add_event(_ev("b", HOUR))
    for hours in (0, 1, 24, 24 * 30):
        clock.advance(hours * 3600)
        _roots(store)
        _roots(store, from_date=NOW - 2 * HOUR)
        store.get_root_nodes_with_children(limit=1, to_date=NOW)
    assert store.computes == 1


def test_a_duplicate_event_is_not_a_change() -> None:
    """The counter moves for stored events only."""
    clock = FakeClock()
    store = _store(clock)
    event = _ev("a", HOUR)
    store.add_event(event)
    _roots(store)
    clock.advance(5)
    store.add_event(event)
    _roots(store)
    assert store.computes == 1


def test_a_change_inside_the_second_is_not_forgotten() -> None:
    """The cache stays marked stale: the first list after the second sees it."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("a", 3 * HOUR))
    store.add_event(_ev("b", 2 * HOUR))
    assert _roots(store) == ["b", "a"]
    clock.advance(0.5)
    store.add_event(_ev("a-kid", timedelta(minutes=1), parent_id="a"))
    assert _roots(store) == ["b", "a"]
    clock.advance(0.6)
    assert _roots(store) == ["a", "b"]
    assert store.computes == 2


def test_evicting_outside_an_event_invalidates() -> None:
    """L4 at the eviction itself: ``_maybe_evict`` marks the store changed."""
    clock = FakeClock()
    store = _store(clock, max_nodes=100)
    for i in range(10):
        store.add_event(_ev(f"f{i}", (10 - i) * HOUR))
    assert len(_roots(store)) == 10
    store._max_nodes = 5
    store._maybe_evict()
    clock.advance(FLOW_TIMES_REFRESH_SECONDS)
    assert _roots(store) == ["f9", "f8", "f7", "f6"]
    assert store.computes == 2


def test_evicting_inside_add_event_invalidates() -> None:
    """L4 through ingest: evicted flows leave the list after the second."""
    clock = FakeClock()
    store = _store(clock, max_nodes=10)
    for i in range(10):
        store.add_event(_ev(f"f{i}", (30 - i) * HOUR))
    assert len(_roots(store)) == 10
    store.add_event(_ev("new", HOUR))
    assert store.node_count == 9
    clock.advance(FLOW_TIMES_REFRESH_SECONDS)
    assert _roots(store) == ["new", *(f"f{i}" for i in range(9, 1, -1))]


def test_roots_that_left_or_joined_the_store_are_live_inside_the_second() -> None:
    """Eviction drops roots at once, a new root is listed, and the total is the live count."""
    clock = FakeClock()
    store = _store(clock, max_nodes=10)
    for i in range(10):
        store.add_event(_ev(f"f{i}", (30 - i) * HOUR))
    _roots(store)
    store.add_event(_ev("new", HOUR))  # evicts f0 and f1
    listed = _roots(store)
    assert store.computes == 1
    assert listed == ["new", *(f"f{i}" for i in range(9, 1, -1))]
    page, total = store.get_root_nodes(limit=3, offset=1)
    assert [n.task_id for n in page] == ["f9", "f8", "f7"]
    assert total == 9


def test_a_flow_stamped_ahead_of_the_server_stays_first_until_it_is_evicted() -> None:
    """C4: the clock is not clamped, so a fast worker keeps its flow on top."""
    clock = FakeClock()
    store = _store(clock, max_nodes=20)
    store.add_event(_ev("fast", 2 * HOUR))
    store.add_event(_ev("fast-child", -5 * 24 * HOUR, parent_id="fast"))
    for i in range(5):
        store.add_event(_ev(f"real{i}", timedelta(minutes=i)))
    clock.advance(FLOW_TIMES_REFRESH_SECONDS)
    assert _roots(store)[0] == "fast"
    assert _roots(store, from_date=NOW + 4 * 24 * HOUR) == ["fast"]
    for i in range(40):
        store.add_event(_ev(f"later{i}", timedelta(seconds=i)))
    assert store.get_node("fast") is None
    clock.advance(FLOW_TIMES_REFRESH_SECONDS)
    assert "fast" not in _roots(store)


def test_nodes_on_a_parent_loop_belong_to_no_flow() -> None:
    """A loop has no root: its times count for no flow and the list still works."""
    store = GraphStore()
    store.add_event(_ev("a", 3 * HOUR))
    store.add_event(_ev("l1", HOUR, parent_id="l2"))
    store.add_event(_ev("l2", HOUR, parent_id="l1"))
    with (
        store._lock
    ):  # the graph never builds a loop from events; replace() can leave one
        store._graph.nodes["l2"].parent_id = "l1"
    assert store._graph.nodes["l1"].parent_id == "l2"
    assert _roots(store) == ["a", "l2"]
    assert _roots(store, from_date=NOW - 2 * HOUR) == []


def test_listing_snapshots_the_roots_and_not_their_task_children() -> None:
    """The response reads the roots, and only a root with no events needs its children."""
    store = GraphStore()
    store.add_event(_ev("root", 3 * HOUR))
    for i in range(30):
        store.add_event(_ev(f"child{i}", HOUR, parent_id="root"))
    page = store.get_root_nodes_with_children(limit=10)
    assert set(page.related) == {"root"}
    assert page.containers == set()
    assert page.total == 1


def test_a_root_group_is_snapshotted_with_its_members() -> None:
    """A GROUP root has no events: its timing comes from the members."""
    store = GraphStore()
    for member in ("m1", "m2"):
        store.add_event(_ev(member, HOUR, group_id="g1"))
    page = store.get_root_nodes_with_children(limit=10)
    assert [r.task_id for r in page.roots] == ["group:g1"]
    assert set(page.related) == {"group:g1", "m1", "m2"}
    assert page.containers == set()


@pytest.mark.asyncio
async def test_graph_response_lists_task_children_before_containers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The route orders children without holding them: a container goes last."""
    monkeypatch.setattr(params, "utcnow", lambda: NOW)
    store = GraphStore()
    store.add_event(_ev("root", 3 * HOUR))
    for member in ("m1", "m2"):
        store.add_event(_ev(member, HOUR, parent_id="root", group_id="g1"))
    store.add_event(_ev("plain", HOUR, parent_id="root"))
    live = store._graph.nodes["root"]
    assert live.children.index("group:g1") < live.children.index("plain")
    app = FastAPI()
    app.include_router(create_api_router(store, worker_registry=WorkerRegistry()))
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        body = (await client.get("/api/graphs")).json()
    assert body["graphs"][0]["children"] == ["plain", "group:g1"]


def test_lists_and_events_from_threads_neither_fail_nor_tear() -> None:
    """Both sides take the store lock: no exception, and the final list is exact."""
    clock = FakeClock()
    store = _store(clock, max_nodes=200)
    errors: list[BaseException] = []
    barrier = threading.Barrier(5)

    def writer(worker: int) -> None:
        try:
            barrier.wait(timeout=30)
            for i in range(150):
                store.add_event(_ev(f"w{worker}-{i}", timedelta(minutes=i)))
                clock.advance(0.01)
        except BaseException as exc:  # noqa: BLE001 - reported on the main thread
            errors.append(exc)

    def reader() -> None:
        try:
            barrier.wait(timeout=30)
            for _ in range(150):
                _roots(store)
        except BaseException as exc:  # noqa: BLE001 - reported on the main thread
            errors.append(exc)

    threads = [threading.Thread(target=writer, args=(w,)) for w in range(4)]
    threads.append(threading.Thread(target=reader))
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)
    assert not any(t.is_alive() for t in threads)
    assert errors == []
    clock.advance(FLOW_TIMES_REFRESH_SECONDS)
    assert _roots(store) == _oracle(store, None, None, None)


def _check_unseen_times(
    store: CountingStore,
    twin: GraphStore,
    known: set[str],
    where: tuple[int, int],
) -> int:
    """Check the roots timed on demand since ``known`` against the full compute; count them.

    A root timed on demand has the time the full compute gives it, unless a
    cached root lies inside its flow: that root counts with its cached times,
    and a node two roots both claim (spec P3) can land in either flow until
    the next compute.
    """
    cache = store._flow_cache
    if cache is None:
        return 0
    fresh = set(cache.times) - known
    checked = 0
    with twin._lock:
        full = twin._flow_times_locked()
        flow_of = _root_of_each(twin._graph.nodes)
        for rid in fresh:
            if any(flow_of.get(o) == rid and o != rid for o in known):
                continue
            checked += 1
            assert cache.times[rid] == full[rid], (*where, rid)
    return checked


@pytest.mark.parametrize("chunk", range(5))
def test_cached_list_equals_the_oracle_whenever_the_cache_is_fresh(chunk: int) -> None:
    """Random recorded flows, with eviction, fed in bursts; the clock moves at random.

    The reference is the same events in an ungated store."""
    fresh_checks = 0
    stale_checks = 0
    unseen_checks = 0
    for seed in range(chunk * 12, chunk * 12 + 12):
        rng = random.Random(seed)
        events = _fuzz_events(rng)
        clock = FakeClock()
        distinct = len({e.task_id for e in events})
        capacity = max(10, int(distinct * rng.choice([0.5, 0.8, 5])))
        store = _store(clock, max_nodes=capacity)
        twin = ungated_store(capacity)
        stamps = sorted(e.timestamp for e in events)
        position = 0
        while position < len(events):
            batch = events[position : position + rng.randint(1, 6)]
            for event in batch:
                store.add_event(event)
                twin.add_event(event)
            position += len(batch)
            clock.advance(rng.choice([0, 0.3, 0.6, 1.0, 2.5]))
            from_date = rng.choice(
                [None, rng.choice(stamps), NOW - HOUR * rng.randint(1, 40)]
            )
            to_date = rng.choice(
                [None, datetime(2026, 10, rng.randint(14, 18), tzinfo=timezone.utc)]
            )
            # Membership is live even when the times are not.
            known = set(store._flow_cache.times) if store._flow_cache else set()
            everyone, everyone_total = store.get_root_nodes(limit=1000)
            unseen_checks += _check_unseen_times(store, twin, known, (seed, position))
            cached = store._flow_cache
            if cached is not None:  # the merge of the later roots keeps the order exact
                assert list(
                    _merged_order(cached.order, cached.extra_order, cached.times)
                ) == sorted(cached.times, key=_newest_first_key(cached.times)), (
                    seed,
                    position,
                )
            assert sorted(r.task_id for r in everyone) == sorted(
                store._graph.root_ids
            ), (seed, position)
            assert everyone_total == len(store._graph.root_ids), (seed, position)
            listed = store.get_root_nodes_with_children(
                limit=1000, from_date=from_date, to_date=to_date
            )
            cache = store._flow_cache
            assert cache is not None
            if cache.changes != store._changes:
                stale_checks += 1
                continue  # inside the second after a change: allowed to be older
            fresh_checks += 1
            # The uncached list (the same store with no gate), not the oracle:
            # the oracle walks children, the store walks parent chains, and
            # they differ while a flow's events are still arriving.
            plain = twin.get_root_nodes_with_children(
                limit=1000, from_date=from_date, to_date=to_date
            )
            where = (seed, position, from_date, to_date)
            assert [r.task_id for r in listed.roots] == [
                r.task_id for r in plain.roots
            ], where
            assert listed.total == plain.total, where
        clock.advance(FLOW_TIMES_REFRESH_SECONDS)
        assert _roots(store) == _oracle(store, None, None, None), seed
    assert fresh_checks > 20
    assert stale_checks > 5
    assert unseen_checks > 20


@pytest.mark.parametrize("flow", sorted(_CAPTURES))
def test_every_flow_is_listed_after_each_event_of_its_capture(flow: str) -> None:
    """A GET after each event lists exactly the live roots, inside the gated second."""
    clock = FakeClock()
    store = _store(clock)
    other = _ev("other", 40 * HOUR)
    store.add_event(other)
    _roots(store)  # the cache is warm; nothing below moves the clock
    for event in _recorded(flow, "x-", _ending(flow, timedelta(minutes=5))):
        store.add_event(event)
        listed, total = store.get_root_nodes(limit=1000)
        live = sorted(store._graph.root_ids)
        assert sorted(r.task_id for r in listed) == live, (flow, event.task_id)
        assert total == len(live)
    assert store.computes == 1


def test_a_parent_that_arrives_inside_the_second_replaces_its_child_in_the_list() -> (
    None
):
    """The reviewer's PoC: the new root is listed, placed by its own flow's time."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("other", 3 * HOUR))
    store.add_event(_ev("child", HOUR, parent_id="parent"))
    assert _roots(store) == ["child", "other"]
    store.add_event(_ev("parent", 5 * HOUR))
    assert _roots(store) == ["parent", "other"]
    assert _roots(store, from_date=NOW - 2 * HOUR) == ["parent"]
    assert store.computes == 1


def test_a_group_that_forms_inside_the_second_is_listed() -> None:
    """Two members of one group make a GROUP root; the members stop being roots."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("other", 3 * HOUR))
    store.add_event(_ev("m1", HOUR, group_id="g1"))
    assert _roots(store) == ["m1", "other"]
    store.add_event(_ev("m2", 2 * HOUR, group_id="g1"))
    assert _roots(store) == ["group:g1", "other"]
    assert store.computes == 1


def test_a_root_missing_from_the_cache_is_placed_by_its_whole_flow() -> None:
    """On-demand time: the new root's latest is its newest node, not its own."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("other", 3 * HOUR))
    _roots(store)
    store.add_event(_ev("new", 9 * HOUR))
    store.add_event(_ev("new-child", HOUR, parent_id="new"))
    assert _roots(store) == ["new", "other"]
    assert _roots(store, from_date=NOW - 2 * HOUR) == ["new"]
    assert _roots(store, to_date=NOW - 8 * HOUR) == ["new"]
    assert store.get_root_nodes(limit=1, offset=1)[1] == 2


def test_an_unseen_root_with_a_dangling_or_repeated_child_is_timed_once_per_node() -> (
    None
):
    """The on-demand walk skips a missing child and a child listed twice."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("other", 3 * HOUR))
    _roots(store)
    store.add_event(_ev("new", 9 * HOUR))
    store.add_event(_ev("kid", HOUR, parent_id="new"))
    with store._lock:
        store._graph.nodes["new"].children.extend(["ghost", "kid"])
    assert _roots(store) == ["new", "other"]
    assert _roots(store, from_date=NOW - 2 * HOUR) == ["new"]


class _ReadCountingNodes(dict[str, TaskNode]):
    """The graph's node map, counting the node reads a list makes."""

    reads = 0

    def __getitem__(self, key: str) -> TaskNode:
        self.reads += 1
        return super().__getitem__(key)

    def get(self, key: str, default: TaskNode | None = None) -> TaskNode | None:  # type: ignore[override]
        self.reads += 1
        return super().get(key, default)


def _count_reads(store: GraphStore) -> _ReadCountingNodes:
    counted = _ReadCountingNodes(store._graph.nodes)
    store._graph.__dict__["nodes"] = counted  # pydantic would copy a plain assignment
    return counted


def test_an_unseen_root_is_timed_once_per_gap() -> None:
    """S6: the walk of 50 new flows costs once; later lists in the gap read only the page."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("old", 40 * HOUR))
    _roots(store)
    for flow in range(50):
        store.add_event(_ev(f"new{flow}", HOUR))
        for kid in range(10):
            store.add_event(_ev(f"new{flow}-{kid}", HOUR, parent_id=f"new{flow}"))
    nodes = _count_reads(store)
    first, _ = store.get_root_nodes(limit=5)
    walked = nodes.reads
    assert walked >= 50 * 11
    for _ in range(3):
        nodes.reads = 0
        second, _ = store.get_root_nodes(limit=5)
        assert nodes.reads == 5
        assert [n.task_id for n in second] == [n.task_id for n in first]
    assert store.computes == 1


def test_the_walk_of_an_unseen_root_folds_a_cached_root_without_entering_it() -> None:
    """S6: a parent that arrives counts its cached child flow with the cached times."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("kid", 5 * HOUR, parent_id="parent"))
    store.add_event(_ev("kid-sub", 6 * HOUR, parent_id="kid"))
    assert _roots(store) == ["kid"]
    store.add_event(_ev("kid-sub", HOUR, parent_id="kid", state=TaskState.FAILURE))
    store.add_event(_ev("parent", 9 * HOUR))
    nodes = _count_reads(store)
    assert _roots(store) == ["parent"]
    assert nodes.reads == 3  # the parent, its child kid (not entered), the page
    assert store._flow_cache is not None
    # The cached child flow ended 5 h ago; the walk didn't see the newer event.
    assert store._flow_cache.times["parent"][1] == NOW - 5 * HOUR


def test_folding_a_cached_root_with_no_timed_node_adds_no_time() -> None:
    """A hand-built group with no events, cached as a root, then claimed by a parent."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("other", 3 * HOUR))
    with store._lock:
        store._graph.nodes["group:g"] = TaskNode(
            task_id="group:g",
            name="group",
            state=TaskState.PENDING,
            node_type=NodeType.GROUP,
            group_id="g",
        )
        store._graph._roots["group:g"] = None
    assert _roots(store) == ["other", "group:g"]
    store.add_event(_ev("p", 9 * HOUR))
    with store._lock:
        store._graph.nodes["group:g"].parent_id = "p"
        store._graph.nodes["p"].children.append("group:g")
        store._graph._roots.pop("group:g")
    assert _roots(store) == ["other", "p"]
    assert store._flow_cache is not None
    assert store._flow_cache.times["p"] == (NOW - 9 * HOUR, NOW - 9 * HOUR)


def test_an_unseen_roots_time_follows_the_parent_chain_not_the_child_lists() -> None:
    """A node a root lists as a child but whose parent is another root counts for the latter."""
    clock = FakeClock()
    plain = ungated_store()
    store = _store(clock)
    store.add_event(_ev("anchor", 40 * HOUR))
    plain.add_event(_ev("anchor", 40 * HOUR))
    _roots(store)
    for target in (store, plain):
        target.add_event(_ev("x", 9 * HOUR))
        target.add_event(_ev("y", 5 * HOUR))
        target.add_event(_ev("k", timedelta(minutes=1), parent_id="y"))
        with target._lock:
            target._graph.nodes["x"].children.append("k")
    assert _roots(store) == _roots(plain) == ["y", "x", "anchor"]
    assert store._flow_cache is not None
    assert store._flow_cache.times["x"][1] == NOW - 9 * HOUR


def test_the_gate_runs_from_the_end_of_a_compute() -> None:
    """S3: a compute of 1.2 s keeps the next one at least 1.2 s after it ended."""
    clock = FakeClock()
    store = _store(clock)
    store.cost, store.ticker = 1.2, clock
    store.add_event(_ev("a", 3 * HOUR))
    store.add_event(_ev("b", 2 * HOUR))
    _roots(store)  # computes from t0 to t0 + 1.2
    assert store.computes == 1
    store.add_event(_ev("a-kid", HOUR, parent_id="a"))
    clock.advance(1.19)
    assert _roots(store) == ["b", "a"]
    assert store.computes == 1
    clock.advance(0.02)
    assert _roots(store) == ["a", "b"]
    assert store.computes == 2


def test_the_gap_after_a_fast_compute_is_still_the_interval() -> None:
    """S3: the gap is max(interval, duration)."""
    clock = FakeClock()
    store = _store(clock)
    store.cost, store.ticker = 0.1, clock
    store.add_event(_ev("a", 3 * HOUR))
    store.add_event(_ev("b", 2 * HOUR))
    _roots(store)
    store.add_event(_ev("a-kid", HOUR, parent_id="a"))
    clock.advance(FLOW_TIMES_REFRESH_SECONDS - 0.01)
    assert _roots(store) == ["b", "a"]
    clock.advance(0.02)
    assert _roots(store) == ["a", "b"]


def test_a_root_with_a_missing_child_lists_it_as_a_container() -> None:
    """A child ID with no node sorts after tasks, as an unknown node always did."""
    store = GraphStore()
    store.add_event(_ev("root", HOUR))
    store.add_event(_ev("kid", HOUR, parent_id="root"))
    with store._lock:
        store._graph.nodes["root"].children.append("ghost")
    page = store.get_root_nodes_with_children(limit=10)
    assert page.containers == {"ghost"}


def test_an_eviction_inside_the_gap_keeps_the_flows_old_times_until_the_next_compute() -> (
    None
):
    """S4: the evicted newest node still counts, for up to the gap."""
    clock = FakeClock()
    store = _store(clock, max_nodes=20)
    store.add_event(_ev("r", 25 * HOUR))
    # The earliest start and the newest end: the oldest node, evicted first.
    started = TaskEvent(
        task_id="long",
        name="t.task",
        state=TaskState.STARTED,
        timestamp=NOW - 60 * HOUR,
        parent_id="r",
    )
    store.add_event(started)
    store.add_event(_ev("long", timedelta(minutes=1), parent_id="r"))
    store.add_event(_ev("mid", 10 * HOUR))
    assert _roots(store, from_date=NOW - HOUR) == ["r"]
    for i in range(18):
        store.add_event(_ev(f"f{i}", 30 * HOUR - timedelta(minutes=i)))
    assert store.get_node("long") is None
    assert _roots(store, from_date=NOW - HOUR) == ["r"]
    clock.advance(FLOW_TIMES_REFRESH_SECONDS)
    assert _roots(store, from_date=NOW - HOUR) == []


def test_the_task_name_filter_reads_live_nodes_inside_the_gap() -> None:
    """S5: the filter is not part of the cache: a task added inside the gap matches."""
    clock = FakeClock()
    store = _store(clock)
    store.add_event(_ev("a", 3 * HOUR, name="t.one"))
    store.add_event(_ev("b", 2 * HOUR, name="t.one"))
    assert store.get_root_nodes_with_children(task_names={"t.two"}).total == 0
    store.add_event(_ev("a-kid", HOUR, parent_id="a", name="t.two"))
    page = store.get_root_nodes_with_children(task_names={"t.two"})
    assert [r.task_id for r in page.roots] == ["a"]
    assert store.computes == 1


def test_the_reference_store_lists_every_change_whatever_the_host_speed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A compute that took long must not hold the reference's list back.

    The gate lasts as long as the last compute took (see ``_cached_flow_times_locked``),
    so a reference on the real clock served an old list after a change on a slow
    host. The store's default clock is bound at definition time, so only a really
    slow compute (one 50 ms sleep) can stretch it.
    """
    compute = GraphStore._flow_times_locked

    def slow_compute(self: GraphStore) -> dict[str, tuple[datetime, datetime]]:
        time.sleep(0.05)
        return compute(self)

    monkeypatch.setattr(GraphStore, "_flow_times_locked", slow_compute)
    store = ungated_store()
    store.add_event(_ev("a", 3 * HOUR))
    store.add_event(_ev("b", 2 * HOUR))
    assert _roots(store) == ["b", "a"]
    store.add_event(_ev("a-kid", timedelta(minutes=1), parent_id="a"))
    assert _roots(store) == ["a", "b"]
