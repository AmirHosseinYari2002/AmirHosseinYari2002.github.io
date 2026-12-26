"""The rounding rule of protocol v5 (tools/incorporation_v5.py): python trace-task-c/tests/incorporation_v5_test.py"""
import re
import sys
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "tools"))
from incorporation_v5 import ROUNDING

space = {"re": re, "Decimal": Decimal, "ROUND_HALF_UP": ROUND_HALF_UP, "TERM": "term:",
         "_shows_exact": lambda text, ev, other: False}
exec(ROUNDING.rsplit("def numeric", 1)[0], space)
shows = space["shows_value"]
A, B = {"82302.76764", "term:82302.76764"}, {"82200.0"}
assert shows("so the answer is 82303 cm^-1", A, B)               # correctly rounded
assert shows("that is 82,302.77", A, B)
assert not shows("so the answer is 82302 cm^-1", A, B)           # cut off, not rounded
assert not shows("so the answer is 82203 cm^-1", A, B)           # another number
assert not shows("about 82", {"82.4"}, {"81.1"})                 # too few digits
assert not shows("it is 2.681", {"2.6813"}, {"2.6808"})          # fits both values
assert shows("it is 11.3155", {"11.315", "term:11.315"}, {"11.321"}) is False   # 11.3155 rounds to 11.316
assert shows("it is 11.3152", {"11.315"}, {"11.321"})            # more digits of the same value
print("rounding rule v5: ok")
