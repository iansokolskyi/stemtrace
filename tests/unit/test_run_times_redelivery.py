"""Runtime samples while a redelivered run is in flight (``attribution.run_times``).

Rule: a task has runtimes only when its final (terminal) event closes a run the
events can pair. A STARTED stamped after the final event, from the final event's
own worker and attempt (one clock), is a redelivery still running, so the task has no
runtimes, and no runtime sample, until it ends. Runs on other workers, and
STARTED events at or before the final event, don't change the answer.
Events without a hostname (workers before 0.4.1) share no known clock; the rule
doesn't cover them.
"""

import itertools
from datetime import datetime, timedelta, timezone

import pytest

from stemtrace.core.events import TaskEvent, TaskState
from stemtrace.core.graph import TaskGraph
from stemtrace.server.stats import runtime_sample
from stemtrace.server.store import GraphStore
from tests.unit.anomaly_pipeline import load_recording

T0 = datetime(2026, 11, 30, tzinfo=timezone.utc)
S, RT, OK = TaskState.STARTED, TaskState.RETRY, TaskState.SUCCESS
FAIL, REVOKED = TaskState.FAILURE, TaskState.REVOKED

Step = tuple[TaskState, float, int, str]  # state, seconds, retries, worker


def _events(steps: list[Step]) -> list[TaskEvent]:
    return [
        TaskEvent(
            task_id="t1",
            name="app.encode",
            state=state,
            timestamp=T0 + timedelta(seconds=at),
            retries=retries,
            hostname=f"celery@{host}",
        )
        for state, at, retries, host in steps
    ]


def _runtimes(events: list[TaskEvent]) -> tuple[int | None, int | None]:
    graph = TaskGraph()
    for event in events:
        graph.add_event(event)
    return graph.nodes["t1"].run_times()


IN_FLIGHT: list[tuple[str, list[Step]]] = [
    ("after-success", [(S, 0, 0, "a"), (OK, 1, 0, "a"), (S, 2, 0, "a")]),
    ("after-failure", [(S, 0, 0, "a"), (FAIL, 1, 0, "a"), (S, 2, 0, "a")]),
    ("after-revoked", [(S, 0, 0, "a"), (REVOKED, 1, 0, "a"), (S, 2, 0, "a")]),
    ("first-started-missed", [(OK, 1, 0, "a"), (S, 2, 0, "a")]),
]

NOT_IN_FLIGHT: list[tuple[str, list[Step], tuple[int | None, int | None]]] = [
    ("single-run", [(S, 0, 0, "a"), (OK, 1, 0, "a")], (1000, 1000)),
    # The redelivery ended too: the first end pops the latest STARTED, so no
    # run can be told from another (see test_task_timing).
    (
        "redelivery-finished",
        [(S, 0, 0, "a"), (OK, 1, 0, "a"), (S, 2, 0, "a"), (OK, 3, 0, "a")],
        (None, None),
    ),
    # Another worker's STARTED has no known order against this worker's clock;
    # each run is read on its own worker.
    (
        "other-worker-ahead",
        [(S, 0, 0, "a"), (OK, 1, 0, "a"), (S, 2, 0, "b")],
        (1000, 1000),
    ),
    (
        "other-worker-behind",
        [(S, 0, 0, "a"), (OK, 1, 0, "a"), (S, 0.5, 0, "b")],
        (1000, 1000),
    ),
    (
        "retry-then-success",
        [(S, 0, 0, "a"), (RT, 1, 0, "a"), (S, 2, 1, "a"), (OK, 3, 1, "a")],
        (1000, 2000),
    ),
]


@pytest.mark.parametrize(
    "steps", [s for _, s in IN_FLIGHT], ids=[i for i, _ in IN_FLIGHT]
)
def test_run_times_with_a_newer_started_from_the_final_worker_is_none(
    steps: list[Step],
) -> None:
    events = _events(steps)

    for order in itertools.permutations(events):  # arrival order never matters
        assert _runtimes(list(order)) == (None, None)


@pytest.mark.parametrize(
    ("steps", "expected"),
    [(s, e) for _, s, e in NOT_IN_FLIGHT],
    ids=[i for i, _, _ in NOT_IN_FLIGHT],
)
def test_run_times_without_a_newer_started_from_the_final_worker_are_unchanged(
    steps: list[Step], expected: tuple[int | None, int | None]
) -> None:
    events = _events(steps)

    for order in itertools.permutations(events):
        assert _runtimes(list(order)) == expected


def test_recorded_redelivery_with_a_late_success_has_no_runtime_sample() -> None:
    # Real stream (M4, acks_late task killed and redelivered to the restarted
    # worker): two STARTED events of attempt 0 on one nodename. The first run's
    # SUCCESS is stamped between them, as a visibility-timeout redelivery
    # overlapping a run that finishes gives.
    recorded = [
        e for e in load_recording("m4_acks_late_sigkill") if isinstance(e, TaskEvent)
    ]
    first, second = [e for e in recorded if e.state == S]
    assert first.hostname == second.hostname
    assert first.timestamp < second.timestamp
    success = first.model_copy(
        update={
            "state": OK,
            "timestamp": first.timestamp + (second.timestamp - first.timestamp) / 2,
            "result": "ok",
        }
    )
    store = GraphStore()
    store.add_event(first)
    store.add_event(success)
    (record,) = store.run_records()
    assert runtime_sample(record) == int(
        (success.timestamp - first.timestamp).total_seconds() * 1000
    )

    store.add_event(second)

    (record,) = store.run_records()
    assert record.state == OK
    assert runtime_sample(record) is None
