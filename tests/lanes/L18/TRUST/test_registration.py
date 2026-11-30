"""Follow-up schema registration stays separate from the original module."""
import json
from pathlib import Path
import re

from bt_runtime import modules

ROOT = Path(__file__).resolve().parents[4]
MODERATION = ROOT / 'services/trust/modules/moderation'


def test_follow_up_has_its_own_lane_and_original_schema_dependency():
    original = json.loads((MODERATION / 'module.json').read_text())
    follow_up = json.loads((MODERATION / 'follow-up/module.json').read_text())
    assert original['id'] == 'L09.moderation'
    assert original['migrations'] == [
        'migrations/L09_0001_moderation.sql',
        'migrations/L09_0002_review_indexes.sql',
    ]
    assert follow_up['id'] == 'L18.moderation-follow-up'
    assert follow_up['migration_dependencies'] == ['L09.moderation']
    assert follow_up['migrations'] == ['migrations/L18_0001_follow_up.sql', 'migrations/L18_0002_application.sql', 'migrations/L18_0003_responsibility.sql']
    for registration in (original, follow_up):
        for migration in registration['migrations']:
            assert Path(migration).name.startswith(registration['id'][:3] + '_')


def test_discovery_with_published_lane_range(monkeypatch):
    # The shared runtime's expanded lane range is a separate prerequisite.
    monkeypatch.setattr(modules, 'MODULE_ID', re.compile(r'^L(0[1-9]|1[0-9]|2[0-5])\.[a-z][a-z0-9.-]+$'))
    monkeypatch.setattr(modules, 'MIGRATION', re.compile(r'^L(0[1-9]|1[0-9]|2[0-5])_[0-9]{4}_[a-z0-9_]+\.sql$'))
    discovered = modules.discover(MODERATION)
    assert [module.id for module in discovered] == ['L09.moderation', 'L18.moderation-follow-up']
    assert [path.name for module in discovered for path in module.migrations] == [
        'L09_0001_moderation.sql', 'L09_0002_review_indexes.sql', 'L18_0001_follow_up.sql', 'L18_0002_application.sql', 'L18_0003_responsibility.sql',
    ]
