"""Intake does not scan a terminal node's events (``GraphStore._index_run``).

Rule: ``RunRecord.runtime_ms`` and ``queue_wait_ms`` are computed when a reader
asks, at most once per change of the node, never per event at intake. The
values every reader sees equal what ``attribution`` gives for the node's events
(the oracle below), for every arrival order. Spec:
``.context/features/terminal-first-intake.md``.
"""

import functools
import os
import random
from collections.abc import Callable
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from stemtrace.core import attribution
from stemtrace.core.attribution import TERMINAL_STATES
from stemtrace.core.events import TaskEvent, TaskState
from stemtrace.core.graph import TaskGraph
from stemtrace.server.stats import (
    RunRecord,
    queue_wait_sort_value,
    runtime_sort_value,
)
from stemtrace.server.store import GraphStore, _Ranked, _slowest_first
from tests.attribution_golden import load_flows, variants

T0 = datetime(2026, 12, 1, tzinfo=timezone.utc)
S, RT, OK = TaskState.STARTED, TaskState.RETRY, TaskState.SUCCESS
SEEDS = tuple(range(int(os.environ.get("TERMINAL_FIRST_SEEDS", "1"))))
# The default run replays ``celery_flows.json``; the sweep that sets
# TERMINAL_FIRST_SEEDS also replays the chord-truth flows and the drop-one variants.
_SWEEP = "TERMINAL_FIRST_SEEDS" in os.environ
_FLOWS = {k: v for k, v in load_flows().items() if _SWEEP or k.startswith("flows:")}


class _Spy:
    """Counts the scans of a node's events that the store makes."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.run_times = 0
        self.waits = 0
        self.scanned = 0
        real_run_times, real_wait = attribution.run_times, attribution.queue_wait_ms

        def run_times(events: list[TaskEvent]) -> tuple[int | None, int | None]:
            self.run_times += 1
            self.scanned += len(events)
            return real_run_times(events)

        def wait(events: list[TaskEvent], parent: str | None) -> int | None:
            self.waits += 1
            self.scanned += len(events)
            return real_wait(events, parent)

        monkeypatch.setattr(attribution, "run_times", run_times)
        monkeypatch.setattr(attribution, "queue_wait_ms", wait)


def _history(retries: int) -> list[TaskEvent]:
    """PENDING, ``retries`` retried runs, then a run that succeeds, in time order."""

    def at(seconds: float, state: TaskState, attempt: int) -> TaskEvent:
        return TaskEvent(
            task_id="t",
            name="app.t",
            state=state,
            timestamp=T0 + timedelta(seconds=seconds),
            retries=attempt,
            hostname="celery@a",
        )

    events = [at(0, TaskState.PENDING, 0)]
    for attempt in range(retries):
        events += [at(1 + 2 * attempt, S, attempt), at(2 + 2 * attempt, RT, attempt)]
    events += [at(1 + 2 * retries, S, retries), at(2 + 2 * retries, OK, retries)]
    return events


def _terminal_first(events: list[TaskEvent]) -> list[TaskEvent]:
    final = max(events, key=lambda e: e.timestamp)
    return [final, *(e for e in events if e is not final)]


@pytest.mark.parametrize("later", [100, 1000])
def test_intake_after_final_event_scans_no_events(
    monkeypatch: pytest.MonkeyPatch, later: int
) -> None:
    events = _terminal_first(_history(later // 2))
    spy = _Spy(monkeypatch)
    store = GraphStore()

    for event in events:
        store.add_event(event)

    assert (spy.run_times, spy.waits, spy.scanned) == (0, 0, 0)
    (record,) = store.run_records()
    assert (spy.run_times, spy.waits) == (1, 1)
    assert spy.scanned == 2 * len(events)
    assert record.runtime_ms == 1000
    assert store.run_records() == [record]
    assert (spy.run_times, spy.waits) == (1, 1)


@pytest.mark.parametrize("later", [100, 1000])
def test_read_after_every_event_scans_once_per_change(
    monkeypatch: pytest.MonkeyPatch, later: int
) -> None:
    events = _terminal_first(_history(later // 2))
    spy = _Spy(monkeypatch)
    store = GraphStore()

    for event in events:
        store.add_event(event)
        store.run_records()
        store.run_records()

    assert (spy.run_times, spy.waits) == (len(events), len(events))


def test_slowest_first_list_fills_times_but_plain_list_does_not(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spy = _Spy(monkeypatch)
    store = GraphStore()
    for event in _terminal_first(_history(3)):
        store.add_event(event)

    store.get_nodes()
    assert spy.run_times == 0
    store.get_nodes(sort_key=runtime_sort_value)
    assert spy.run_times == 1


def test_name_readers_do_not_scan_events(monkeypatch: pytest.MonkeyPatch) -> None:
    spy = _Spy(monkeypatch)
    store = GraphStore()
    for event in _history(3):
        store.add_event(event)

    assert store.get_unique_task_names() == {"app.t"}
    assert store.get_task_run_summaries()["app.t"].execution_count == 1
    assert spy.scanned == 0


def test_event_after_a_read_refills_the_record() -> None:
    events = _history(2)
    store = GraphStore()
    for event in events:
        store.add_event(event)
    (first,) = store.run_records()
    # A STARTED after the final event, same worker and attempt: a redelivery in flight.
    store.add_event(
        events[-2].model_copy(update={"timestamp": T0 + timedelta(seconds=9)})
    )

    (second,) = store.run_records()

    assert first.runtime_ms == 1000
    assert second.runtime_ms is None


def test_event_arriving_during_a_fill_is_not_hidden_by_the_stored_result(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events = _history(2)
    store = GraphStore()
    for event in events:
        store.add_event(event)
    redelivery = events[-2].model_copy(update={"timestamp": T0 + timedelta(seconds=9)})
    real = attribution.run_times
    sent: list[bool] = []

    def ingesting(evs: list[TaskEvent]) -> tuple[int | None, int | None]:
        if not sent:  # the reader is between its copy and its store
            sent.append(True)
            store.add_event(redelivery)
        return real(evs)

    monkeypatch.setattr(attribution, "run_times", ingesting)

    (during,) = store.run_records()
    (after,) = store.run_records()

    assert during.runtime_ms == 1000  # the events it copied
    assert after.runtime_ms is None  # the redelivery is in flight


def test_evicted_nodes_leave_no_stale_marks() -> None:
    store = GraphStore(max_nodes=10)
    for i in range(30):
        store.add_event(
            TaskEvent(
                task_id=f"x{i}",
                name="app.x",
                state=OK,
                timestamp=T0 + timedelta(seconds=i),
            )
        )

    records = store.run_records()

    assert 0 < len(records) <= 10
    assert store._stale_times == set()


def test_non_terminal_node_is_not_scanned(monkeypatch: pytest.MonkeyPatch) -> None:
    spy = _Spy(monkeypatch)
    store = GraphStore()
    store.add_event(_history(0)[1])

    (record,) = store.run_records()

    assert (record.runtime_ms, record.queue_wait_ms) == (None, None)
    assert spy.scanned == 0


# Differential: the store's records equal an oracle on the same events.


def _oracle(events: list[TaskEvent]) -> dict[str, RunRecord]:
    """Eager records from a plain graph, with ``attribution`` called directly."""
    graph = TaskGraph()
    for event in events:
        graph.add_event(event)
    out: dict[str, RunRecord] = {}
    for node in graph.nodes.values():
        record = RunRecord.from_node(node, with_times=False)
        if record is None:
            continue
        done = record.state in TERMINAL_STATES
        out[node.task_id] = replace(
            record,
            runtime_ms=attribution.run_times(node.events)[0] if done else None,
            queue_wait_ms=(
                attribution.queue_wait_ms(node.events, node.reported_parent_id)
                if done
                else None
            ),
        )
    return out


def _orders(events: list[TaskEvent], seed: int) -> list[tuple[str, list[TaskEvent]]]:
    shuffled = events[:]
    random.Random(seed).shuffle(shuffled)
    terminal_first = sorted(events, key=lambda e: e.state not in TERMINAL_STATES)
    return [
        ("as-given", events),
        ("reversed", events[::-1]),
        ("terminal-first", terminal_first),
        ("shuffled", shuffled),
    ]


def _slowest(
    records: dict[str, RunRecord], key: Callable[[RunRecord], int | None]
) -> list[str]:
    ranked = [_Ranked(key(r), r.last_updated, r.task_id, r) for r in records.values()]
    return [r.task_id for r in _slowest_first(ranked)]


def _check(events: list[TaskEvent], seed: int, label: str) -> None:
    rng = random.Random(seed)
    store = GraphStore()
    for event in events:
        store.add_event(event)
        if rng.random() < 0.15:  # a read in the middle must not poison later ones
            store.run_records()
    want = _oracle(events)
    assert {r.task_id: r for r in store.run_records()} == want, f"seed={seed} {label}"
    for key in (runtime_sort_value, queue_wait_sort_value):
        page, total = store.get_nodes(limit=100000, sort_key=key)
        assert total == len(want), f"seed={seed} {label}"
        assert [n.task_id for n in page] == _slowest(want, key), f"seed={seed} {label}"


@pytest.mark.parametrize("seed", SEEDS)
@pytest.mark.parametrize("flow", sorted(_FLOWS))
def test_records_equal_oracle_on_recorded_flows(flow: str, seed: int) -> None:
    for name, events in variants(_FLOWS[flow]):
        if name.startswith("drop") and (
            not _SWEEP or random.Random(f"{flow}{name}").random() > 0.04
        ):
            continue
        for order, arrival in _orders(events, seed):
            _check(arrival, seed, f"{flow} {name} {order}")


def _generated_event(
    rng: random.Random,
    task: int,
    skew: timedelta,
    state: TaskState,
    at: float,
    *,
    attempt: int,
    host: str | None,
) -> TaskEvent:
    return TaskEvent(
        task_id=f"g{task}",
        name="app.g",
        state=state,
        timestamp=T0 + timedelta(seconds=at) + skew,
        retries=attempt,
        hostname=host,
        eta=T0 + timedelta(seconds=rng.random() * 3) if rng.random() < 0.2 else None,
    )


def _generated(seed: int) -> list[TaskEvent]:
    """Tasks with 0, 1, 5 or 30 retries, any final state, skew, redelivery, no worker."""
    rng = random.Random(seed)
    events: list[TaskEvent] = []
    for task in range(3):
        attempts = rng.choice([0, 1, 5, 30])
        skew = timedelta(milliseconds=rng.randint(-3000, 3000))
        hosted = rng.random() < 0.7
        final = rng.choice(
            [OK, TaskState.FAILURE, TaskState.REVOKED, TaskState.REJECTED]
        )
        clock = rng.random() * 5

        make = functools.partial(_generated_event, rng, task, skew)

        for attempt in range(attempts + 1):
            host = f"celery@{rng.choice('ab')}" if hosted else None
            if attempt == 0 and rng.random() < 0.9:
                events.append(make(TaskState.PENDING, clock, attempt=0, host=None))
            if rng.random() < 0.9:  # else this run's STARTED is missing
                events.append(make(S, clock + 1, attempt=attempt, host=host))
            if rng.random() < 0.15:  # a redelivery: another STARTED, later
                events.append(make(S, clock + 4, attempt=attempt, host=host))
            end = final if attempt == attempts else RT
            events.append(make(end, clock + 2, attempt=attempt, host=host))
            clock += 5
    return events


@pytest.mark.parametrize("seed", range(40))
def test_records_equal_oracle_on_generated_retry_histories(seed: int) -> None:
    for order, arrival in _orders(_generated(seed), seed):
        _check(arrival, seed, f"generated {order}")
