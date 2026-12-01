"""``SimilarNameCache``: similar names are scored once per set of live names (D5)."""

import random
import sys
import threading
from typing import Any

import pytest
from fastapi import FastAPI

from stemtrace.core import anomalies
from stemtrace.core.anomalies import SimilarNameCache, _live_by_module, _similar_name
from stemtrace.core.events import TaskState
from stemtrace.server.api import routes
from stemtrace.server.store import GraphStore, WorkerRegistry
from tests.unit.anomaly_api import NOW_S, freeze_clock, get, make_app
from tests.unit.anomaly_pipeline import at, task_event

LIVE = frozenset({"app.mod.sync_customer", "app.mod.sync_invoices", "app.mod.other"})
RENAMED = "app.mod.sync_customers"
BROKER = "redis://broker:6379/0"


@pytest.fixture
def scored(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The names ``_similar_name`` scored, in order (the full similarity computation)."""
    calls: list[str] = []
    real = anomalies._similar_name

    def counting(name: str, by_module: Any) -> str | None:
        calls.append(name)
        return real(name, by_module)

    monkeypatch.setattr(anomalies, "_similar_name", counting)
    return calls


def test_lookup_with_unchanged_names_scores_nothing_the_second_time(
    scored: list[str],
) -> None:
    cache = SimilarNameCache()
    names = ["app.mod.sync_customer_v2", "app.mod.sync_invoicez"]

    first = cache.lookup(names, LIVE)
    after_first = len(scored)
    second = cache.lookup(names, LIVE)

    assert (
        first
        == second
        == {
            "app.mod.sync_customer_v2": "app.mod.sync_customer",
            "app.mod.sync_invoicez": "app.mod.sync_invoices",
        }
    )
    assert after_first == 2
    assert len(scored) == 2


def test_lookup_after_the_live_names_change_scores_every_name_again(
    scored: list[str],
) -> None:
    cache = SimilarNameCache()
    names = ["app.mod.sync_customer_v2", "app.mod.sync_invoicez"]
    cache.lookup(names, LIVE)

    changed = cache.lookup(names, (LIVE - {"app.mod.sync_customer"}) | {RENAMED})

    assert len(scored) == 4

    assert changed["app.mod.sync_customer_v2"] == RENAMED


def test_lookup_after_an_unregistered_name_is_added_scores_only_that_name(
    scored: list[str],
) -> None:
    cache = SimilarNameCache()
    cache.lookup(["app.mod.sync_customer_v2"], LIVE)

    grown = cache.lookup(["app.mod.sync_customer_v2", "app.mod.sync_invoicez"], LIVE)

    assert scored == ["app.mod.sync_customer_v2", "app.mod.sync_invoicez"]
    assert grown["app.mod.sync_invoicez"] == "app.mod.sync_invoices"


def test_lookup_keeps_only_the_names_asked_about_last(scored: list[str]) -> None:
    cache = SimilarNameCache()
    cache.lookup(["app.mod.a_v2", "app.mod.b_v2"], LIVE)
    cache.lookup(["app.mod.a_v2"], LIVE)

    cache.lookup(["app.mod.a_v2", "app.mod.b_v2"], LIVE)

    assert scored == ["app.mod.a_v2", "app.mod.b_v2", "app.mod.b_v2"]


def _random_name(rng: random.Random) -> str:
    module = rng.choice(["app.a", "app.b", "app"])
    stem = "".join(rng.choice("abc_") for _ in range(rng.randint(1, 6)))
    return f"{module}.{stem}{rng.choice(['', '_v2', 'x'])}"


@pytest.mark.parametrize("seed", range(20))
def test_lookup_equals_the_uncached_function_over_changing_sets(seed: int) -> None:
    rng = random.Random(seed)
    cache = SimilarNameCache()
    for _ in range(15):
        live = frozenset(_random_name(rng) for _ in range(rng.randint(0, 12)))
        names = {_random_name(rng) for _ in range(rng.randint(0, 8))} - live
        by_module = _live_by_module(live)
        expected = {name: _similar_name(name, by_module) for name in names}

        assert cache.lookup(sorted(names), live) == expected
        assert cache.lookup(sorted(names), live) == expected


def test_concurrent_lookups_score_each_name_once(scored: list[str]) -> None:
    cache = SimilarNameCache()
    names = [f"app.mod.sync_customer_{i}" for i in range(20)]
    results: list[dict[str, str | None]] = []
    threads = [
        threading.Thread(target=lambda: results.append(cache.lookup(names, LIVE)))
        for _ in range(4)
    ]

    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)

    assert len(results) == 4
    assert len(scored) == 20


def test_concurrent_lookups_on_changing_live_sets_answer_for_their_own_set() -> None:
    """Threads that alternate two live sets never fail and never get the other set's answer.

    A tiny switch interval makes the threads interleave inside ``lookup``; without the
    lock this raises KeyError or stores an answer scored against the other set.
    """
    live_a = frozenset(f"app.mod.task_{i}" for i in range(150))
    live_b = frozenset(f"app.mod.job_{i}" for i in range(150))
    names = [f"app.mod.task_{i}x" for i in range(20)] + [
        f"app.mod.job_{i}x" for i in range(20)
    ]
    expected = {
        live: {name: _similar_name(name, _live_by_module(live)) for name in names}
        for live in (live_a, live_b)
    }
    assert expected[live_a] != expected[live_b]
    cache = SimilarNameCache()
    errors: list[BaseException] = []
    wrong: list[str] = []

    def run(live: frozenset[str]) -> None:
        for _ in range(5):
            try:
                got = cache.lookup(names, live)
            except BaseException as exc:  # noqa: BLE001  # any failure is the finding
                errors.append(exc)
                continue
            wrong.extend(n for n in names if got[n] != expected[live][n])

    previous = sys.getswitchinterval()
    sys.setswitchinterval(1e-6)
    try:
        threads = [
            threading.Thread(target=run, args=(live,)) for live in (live_a, live_b) * 2
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
    finally:
        sys.setswitchinterval(previous)

    assert errors == []
    assert wrong == []


# --- The evaluator keeps one cache across requests ------------------------------


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    freeze_clock(monkeypatch)
    monkeypatch.setattr(routes, "_get_inspector", lambda _url, **_: None)


def _app(*names: str) -> tuple[FastAPI, GraphStore, WorkerRegistry]:
    registry = WorkerRegistry()
    registry.apply_stats_reply({}, {"w@a": (1, sorted(LIVE))}, now=at(NOW_S - 30))
    store = GraphStore()
    for i, name in enumerate(names):
        store.add_event(task_event(f"t{i}", TaskState.PENDING, 10, name=name))
    return make_app(store, registry=registry, broker_url=BROKER), store, registry


def _similar_names(body: Any) -> dict[str, str | None]:
    return {a["name"]: a["similar_name"] for a in body["anomalies"]}


async def test_two_anomaly_polls_with_unchanged_names_score_once(
    scored: list[str],
) -> None:
    app, _, _ = _app("app.mod.sync_customer_v2")

    first = (await get(app, "/api/anomalies")).json()
    second = (await get(app, "/api/anomalies")).json()

    assert (
        _similar_names(first)
        == _similar_names(second)
        == {"app.mod.sync_customer_v2": "app.mod.sync_customer"}
    )
    assert scored == ["app.mod.sync_customer_v2"]


async def test_poll_after_a_new_unregistered_name_scores_that_name(
    scored: list[str],
) -> None:
    app, store, _ = _app("app.mod.sync_customer_v2")
    await get(app, "/api/anomalies")
    store.add_event(
        task_event("t9", TaskState.PENDING, 10, name="app.mod.sync_invoicez")
    )

    body = (await get(app, "/api/anomalies")).json()

    assert scored == ["app.mod.sync_customer_v2", "app.mod.sync_invoicez"]
    assert _similar_names(body)["app.mod.sync_invoicez"] == "app.mod.sync_invoices"


async def test_poll_after_the_registered_names_change_scores_again(
    scored: list[str],
) -> None:
    app, _, registry = _app("app.mod.sync_customer_v2")
    await get(app, "/api/anomalies")
    registry.apply_stats_reply(
        {},
        {"w@a": (1, sorted((LIVE - {"app.mod.sync_customer"}) | {RENAMED}))},
        now=at(NOW_S - 20),
    )

    body = (await get(app, "/api/anomalies")).json()

    assert scored == ["app.mod.sync_customer_v2"] * 2
    assert _similar_names(body) == {"app.mod.sync_customer_v2": RENAMED}
