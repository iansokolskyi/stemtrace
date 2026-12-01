"""Where the off-loop JSON body prints a float differently from FastAPI's old path."""

import json

import pytest
from pydantic import BaseModel

from stemtrace.server.api.routes import _json_response


class _Value(BaseModel):
    x: float


_SAMPLES = [
    sign * mantissa * 10.0**exponent
    for exponent in range(-14, 3)
    for mantissa in (1.0, 1.5, 9.99)
    for sign in (1, -1)
]


@pytest.mark.parametrize("value", _SAMPLES)
def test_json_response_prints_a_float_like_json_dumps_outside_the_named_range(
    value: float,
) -> None:
    body = bytes(_json_response(_Value(x=value)).body).decode()

    assert json.loads(body) == {"x": value}
    differs = body != json.dumps({"x": value}, separators=(",", ":"))
    assert differs == (1e-9 <= abs(value) < 1e-4)
