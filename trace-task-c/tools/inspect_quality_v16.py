#!/usr/bin/env python3
"""INSPECT Quality protocol v16 for reasoning-anatomy: python inspect_quality_v16.py <package folder>

Apply it to the package BOTH before the judge validation and before the full run: that keeps the two pipelines identical.
It changes one code check of the measure "inspection adequacy", once (a second run changes nothing), and stops without
changing anything if the source is not the one it knows. No prompt changes.

A check's conclusion often stands in the segment after its calculation. The judge quoted such conclusions correctly, but
v15 looked for the quote only in the check itself and in the later segments the judge had listed as the procedure, so the
answer became "missing". v16 also accepts a quote from the other segments after the check that the judge was shown (at most
three). The quote must still be copied exactly, and a check still needs a procedure to count as substantive.
"""
import sys
from pathlib import Path

OLD, NEW = "inspect_quality_v15", "inspect_quality_v16"
EDITS = [
    (f'PROTOCOL = "{OLD}"   # v15: the closing instruction names three questions',
     f'PROTOCOL = "{NEW}"   # v16: a verdict may be quoted from any shown segment after the check'),
    ("    # stated in that procedure's segments (an announced check whose work and outcome follow).\n",
     "    # stated in the shown segments after the check (its work and outcome follow).\n"),
    ('                 if u["unit_id"] in procedure_ids and u["unit_id"] > payload["unit_ids"][-1]]\n',
     '                 if u["unit_id"] > payload["unit_ids"][-1]]\n'),
    ('                           "linked procedure segments that follow it")\n',
     '                           "surrounding segments that follow it")\n'),
]


def main(folder):
    path = Path(folder) / "src" / "reasoning_anatomy" / "inspect_quality.py"
    text = path.read_text(encoding="utf-8")
    if f'PROTOCOL = "{NEW}"' in text:
        return print(f"{NEW}: already applied")
    for old, new in EDITS:
        if text.count(old) != 1:
            raise SystemExit(f"inspect_quality.py is not the source this change was written for ({old.strip()[:60]!r}); "
                             "nothing was changed")
        text = text.replace(old, new)
    path.write_text(text, encoding="utf-8")
    print(f"{NEW}: applied to {path.parent}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(sys.argv[1])
