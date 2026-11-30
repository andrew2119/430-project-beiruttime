"""Run the Orders service proofs and its selected lane suite."""

import os
from pathlib import Path
import re
import sys

import pytest

runtime = Path(__file__).resolve().parent
repository = next(
    (parent for parent in runtime.parents if (parent / "tests/lanes/L00").is_dir()),
    None,
)
image_lanes = Path("/source/tests/lanes")
lane_root = repository / "tests/lanes" if repository else image_lanes
if not lane_root.is_dir():
    lane_root = Path("/lane-tests")
foundation = repository / "tests/foundation" if repository else Path("/foundation-tests")
modules = repository / "services/orders/modules" if repository else runtime / "modules"
os.environ.setdefault("BT_MODULES_PATH", str(modules))

lane = os.environ.get("BT_TEST_LANE", "L00")
if not re.fullmatch(r"L(0[0-9]|1[0-9]|2[0-5])", lane):
    raise SystemExit("BT_TEST_LANE must be L00 through L25")

paths = [runtime / "tests", modules, foundation, lane_root / "L00"]
orders_suites = {
    "L13": ("orders", "MONEY", "O03", "WIRE-L13"),
    "L21": ("C14",),
    "L24": ("O05", "O07", "O08"),
}
if lane in orders_suites:
    paths.extend(lane_root / lane / task for task in orders_suites[lane])
elif lane != "L00":
    root = lane_root / lane
    service_root = root / "orders"
    paths.append(service_root if service_root.is_dir() else root)

if repository is not None:
    sys.path.insert(0, str(repository))

raise SystemExit(pytest.main([
    "-c", str(runtime / "pyproject.toml"), *(str(path) for path in paths),
    "-q", "-o", "cache_dir=/tmp/pytest-cache",
]))
