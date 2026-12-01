"""``shared_last_segment``: the name the members of a flow share, for the flows list title."""

from collections.abc import Iterator

import pytest

from stemtrace.core.graph import shared_last_segment


@pytest.mark.parametrize(
    ("names", "expected"),
    [
        (["app.tasks.fetch"], "fetch"),
        (["app.tasks.fetch", "app.tasks.fetch", "app.tasks.fetch"], "fetch"),
        (["fetch", "fetch"], "fetch"),
        (["app.tasks.fetch", "app.tasks.store"], None),
        (["app.tasks.fetch", "other.tasks.fetch"], None),
        ([], None),
        (["app."], None),
        (["app.", "app."], None),
    ],
)
def test_shared_last_segment_returns_the_shared_segment_or_none(
    names: list[str], expected: str | None
) -> None:
    assert shared_last_segment(names) == expected


def test_shared_last_segment_stops_at_the_first_name_that_differs() -> None:
    pulled: list[str] = []

    def names() -> Iterator[str]:
        for name in ["a.x", "a.y", "a.x", "a.x"]:
            pulled.append(name)
            yield name

    assert shared_last_segment(names()) is None
    assert pulled == ["a.x", "a.y"]
