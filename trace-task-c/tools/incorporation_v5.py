#!/usr/bin/env python3
"""REVISE Incorporation protocol v5 for reasoning-anatomy: python incorporation_v5.py <package folder>

Apply it to the package BOTH before the judge validation and before the full run: that keeps the two pipelines identical.
It changes the package's source, once (a second run changes nothing), and stops without changing anything if the source is
not the one it knows. Only the measure "revision propagation" is affected:

1. The question "which steps use the slot" no longer asks for `work`, a note written before the answer. The judge thinks
   before it answers anyway, and its evidence is the quote of each use. The provider's documentation names reasoning fields
   filled in before the answer as a cause of `reasoning_extraction` refusals, and asks to change such prompts.
2. The code check "does the quote show the value" accepts a correctly rounded number: 82303 states 82302.77. The coarser
   number needs four significant digits, and a number that also fits the other value is not accepted.
3. The protocol is named revise_incorporation_v5 and its frozen fingerprints are updated, as frozen.py asks.
"""
import subprocess
import sys
from pathlib import Path

OLD, NEW = "revise_incorporation_v4", "revise_incorporation_v5"

ROUNDING = '''
_PLAIN_NUMBER = re.compile(r"(?<![\\d.])\\d+(?:\\.\\d+)?(?!\\d)")


def _decimals(number):
    return len(number.partition(".")[2])


def _same_rounded(a, b):
    """Whether one number is the other one rounded; the coarser needs at least 4 significant digits."""
    coarse, fine = sorted((a, b), key=_decimals)
    if a == b:
        return True
    if len(coarse.replace(".", "").lstrip("0")) < 4:
        return False
    return Decimal(fine).quantize(Decimal(1).scaleb(-_decimals(coarse)), ROUND_HALF_UP) == Decimal(coarse)


def _shows_rounded(text, ev, other_ev):
    """The text states a value's distinguishing number rounded (82303 for 82302.77), and not equally the other value's."""
    def numbers(evidence_set):
        plain = (e[len(TERM):] if e.startswith(TERM) else e for e in evidence_set)
        return [e for e in plain if _PLAIN_NUMBER.fullmatch(e)]
    own, other = numbers(ev), numbers(other_ev)
    return any(_same_rounded(n, v) and not any(_same_rounded(n, o) for o in other)
               for n in _PLAIN_NUMBER.findall((text or "").replace(",", "")) for v in own)


def shows_value(text, ev, other_ev):
    """Evidence for an "asserts" reading: the value as written, or correctly rounded."""
    return _shows_exact(text, ev, other_ev) or _shows_rounded(text, ev, other_ev)


def numeric(ev):
'''

EDITS = {
    "prompts.py": [(
        "1. work: in at most 30 words, say which steps refer to the question.\n"
        "2. uses: for each step that uses the slot, its ID and 3-20 words copied from it that show the use. Empty if none.\n"
        "</procedure>\n\n<output>\nwork, uses.\n</output>",
        "uses: for each step that uses the slot, its ID and 3-20 words copied from it that show the use. Empty if none.\n"
        "</procedure>\n\n<output>\nuses.\n</output>")],
    "revise_incorporation.py": [
        (f'PROTOCOL = "{OLD}"', f'PROTOCOL = "{NEW}"'),
        ("class IncorporationUses(StrictModel):\n    work: str\n", "class IncorporationUses(StrictModel):\n"),
        ("\ndef shows_value(text, ev, other_ev):\n", "\ndef _shows_exact(text, ev, other_ev):\n"),
        ("\ndef numeric(ev):\n", ROUNDING),
        ("\nfrom pathlib import Path\n", "\nfrom decimal import ROUND_HALF_UP, Decimal\nfrom pathlib import Path\n")],
    "frozen.py": [(f'"protocol": "{OLD}"', f'"protocol": "{NEW}"')],
}
FINGERPRINT = ("import json, sys; sys.path.insert(0, sys.argv[1]); from reasoning_anatomy import frozen as f; "
               "print(json.dumps([f.REVISE_INCORPORATION_FROZEN, f.revise_incorporation_fingerprint()]))")


def main(folder):
    import json
    src = Path(folder) / "src"
    package = src / "reasoning_anatomy"
    if f'PROTOCOL = "{NEW}"' in (package / "revise_incorporation.py").read_text(encoding="utf-8"):
        return print(f"{NEW}: already applied")
    before, after = {}, {}
    for name, edits in EDITS.items():
        text = before[name] = (package / name).read_text(encoding="utf-8")
        for old, new in edits:
            if text.count(old) != 1:
                raise SystemExit(f"{name} is not the source this change was written for ({old.strip()[:60]!r}); nothing was changed")
            text = text.replace(old, new)
        after[name] = text
    try:
        for name, text in after.items():
            (package / name).write_text(text, encoding="utf-8")
        frozen, now = json.loads(subprocess.run([sys.executable, "-c", FINGERPRINT, str(src)], capture_output=True, text=True,
                                                check=True).stdout)
        if frozen["parameters_sha256"] != now["parameters_sha256"]:
            raise RuntimeError("the parameters differ from the frozen ones")
        text = after["frozen.py"]
        for k in ("prompts_sha256", "schemas_sha256"):
            assert text.count(frozen[k]) == 1
            text = text.replace(frozen[k], now[k])
        (package / "frozen.py").write_text(text, encoding="utf-8")
    except BaseException:
        for name, text in before.items():
            (package / name).write_text(text, encoding="utf-8")
        raise
    print(f"{NEW}: applied to {package}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
