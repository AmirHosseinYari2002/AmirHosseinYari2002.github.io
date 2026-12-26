"""The in-place change of tools/inspect_quality_v16.py: python trace-task-c/tests/inspect_quality_v16_test.py"""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "tools"))
from inspect_quality_v16 import EDITS, NEW, main

with tempfile.TemporaryDirectory() as folder:
    path = Path(folder) / "src" / "reasoning_anatomy" / "inspect_quality.py"
    path.parent.mkdir(parents=True)
    path.write_text("".join(old if old.endswith("\n") else old + "\n" for old, _ in EDITS), encoding="utf-8")
    main(folder)
    once = path.read_text(encoding="utf-8")
    assert f'PROTOCOL = "{NEW}"' in once and all(new in once for _, new in EDITS)
    main(folder)                                                  # a second run changes nothing
    assert path.read_text(encoding="utf-8") == once
    unknown = "".join(old + "\n" for old, _ in EDITS[:-1])         # one place is missing: refuse, change nothing
    path.write_text(unknown, encoding="utf-8")
    try:
        main(folder)
    except SystemExit:
        pass
    else:
        raise AssertionError("an unknown source must be refused")
    assert path.read_text(encoding="utf-8") == unknown
print("inspect quality v16 change: ok")
