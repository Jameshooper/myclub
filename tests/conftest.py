"""The integration lives inside the add-on's folder; Home Assistant looks in custom_components."""
from __future__ import annotations

from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).parent.parent
SRC = ROOT / "maiklubi" / "ha_integration" / "maiklubi_mcp"
LINK = ROOT / "custom_components" / "maiklubi_mcp"
if not LINK.exists():
    LINK.parent.mkdir(exist_ok=True)
    (LINK.parent / "__init__.py").touch()
    LINK.symlink_to(SRC, target_is_directory=True)
sys.path.insert(0, str(ROOT))


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    yield
