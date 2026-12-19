#!/usr/bin/env python3
"""Generate the checked-in JIS X 0213:2004 EUC lookup data with stdlib only."""

from __future__ import annotations

import argparse
import codecs
import json
import platform
from pathlib import Path


ROWS = 94
CELLS = 94
CODEC_NAME = "euc_jis_2004"
PLANE_2_ASSIGNED_ROWS = frozenset((1, 3, 4, 5, 8, 12, 13, 14, 15, *range(78, 95)))


def decode_cell(plane: int, row: int, cell: int) -> str | None:
    # CPython's EUC-JIS-2004 codec also accepts JIS X 0212 compatibility
    # mappings in unassigned Plane 2 rows. Keep only the JIS X 0213:2004
    # Plane 2 rows so those fallback mappings cannot be mistaken for 0213.
    if plane == 2 and row not in PLANE_2_ASSIGNED_ROWS:
        return None
    if plane == 1:
        encoded = bytes((0xA0 + row, 0xA0 + cell))
    else:
        encoded = bytes((0x8F, 0xA0 + row, 0xA0 + cell))
    try:
        decoded = encoded.decode(CODEC_NAME, errors="strict")
    except UnicodeDecodeError:
        return None
    return decoded or None


def build_table() -> dict[str, object]:
    codecs.lookup(CODEC_NAME)
    planes: dict[str, list[str | None]] = {}
    for plane in (1, 2):
        entries: list[str | None] = []
        for row in range(1, ROWS + 1):
            for cell in range(1, CELLS + 1):
                entries.append(decode_cell(plane, row, cell))
        planes[f"plane{plane}"] = entries
    assigned_cells = {
        f"plane{plane}": sum(value is not None for value in planes[f"plane{plane}"])
        for plane in (1, 2)
    }
    if assigned_cells != {"plane1": 8797, "plane2": 2436}:
        raise ValueError(f"Unexpected JIS X 0213:2004 assignment counts: {assigned_cells}")
    return {
        "standard": "JIS X 0213:2004",
        "encoding": CODEC_NAME,
        "generator": f"CPython {platform.python_version()} standard library",
        "rows": ROWS,
        "cellsPerRow": CELLS,
        "assignedCells": assigned_cells,
        **planes,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    table = build_table()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(table, ensure_ascii=True, separators=(",", ":")) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    mapped = sum(table["assignedCells"].values())
    print(f"Generated {mapped} assigned cells across two planes.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
