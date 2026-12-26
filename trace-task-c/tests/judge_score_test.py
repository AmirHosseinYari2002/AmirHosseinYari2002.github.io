"""Rules of the judge study's score: python3 trace-task-c/tests/judge_score_test.py (needs numpy)"""
import sys
from collections import Counter
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import taskc_judge_study as t  # noqa: E402

# A check is redundant only if the code offered an earlier check, as in the full run.
yes = {"is_check": "yes", "justified_reasons": ["voiced_doubt"], "substantive": "yes", "redundant": "yes"}
notes = Counter()
assert t.pipeline_human_labels({"type": "check"}, {"pairs": []}, yes, notes=notes)["adequate"][""] == "yes"
assert notes["... of these called redundant by the annotators"] == 1
assert t.pipeline_human_labels({"type": "check"}, {"pairs": [1]}, yes)["adequate"][""] == "no"
assert t.pipeline_human_labels({"type": "check"}, {"pairs": []}, {**yes, "justified_reasons": ["none"]})["adequate"][""] == "no"

# Check or revision comes from the operation label of the responding segment (idx = unit + 1); no label: the person's type.
doubt = {"is_doubt": "yes", "response_type": "check", "response_segments": [6], "substantive": "yes", "redundant": "no"}


def response(kind, a=doubt):
    return t.pipeline_human_labels({"type": "doubt"}, {"events": [{"kind": kind, "unit_ids": [5]}]}, a)["response"][""]


assert (response("check"), response("revise"), response("redirect")) == ("checked_verified", "revised", "abandoned")
assert t.pipeline_human_labels({"type": "doubt"}, {"events": []}, doubt)["response"][""] == "checked_verified"
assert response("check", {**doubt, "substantive": "no"}) == "checked_weak"
assert response("revise", {"is_doubt": "yes", "response_type": "none"}) == "dangling"
assert response("revise", {"is_doubt": "no"}) == "not_a_doubt"

# Known values: perfect agreement; AC1 stays high when one label dominates while alpha collapses.
assert t.alpha(np.diag([5, 5])) == 1 and t.ac1(np.diag([5, 5]), ["a", "b"]) == 1
skewed = np.array([[90, 5], [5, 0]])
assert t.alpha(skewed) < 0 and abs(t.ac1(skewed, ["a", "b"]) - (0.9 - 0.095) / (1 - 0.095)) < 1e-9

# The acceptance rule.
near, worse = {"ci": [-0.05, 0.1]}, {"ci": [-0.3, 0.1]}
for value, versus, want in ((.85, None, "supported"), (.7, near, "supported"), (.7, worse, "tentative"), (.7, None, "tentative"),
                            (.5, near, "tentative"), (.5, worse, "not supported"), (.5, None, "not supported")):
    assert t.verdict({"alpha": value}, versus)[0] == want, (value, versus)
print("judge score rules: ok")
