"""Service Operations runtime composition."""
from pathlib import Path

import bt_contracts.service

# These contract leaves are distributed with this runtime until they enter the
# shared publication inventory. The other domains use the shared package.
bundled = Path(__file__).with_name('published') / 'bt_contracts' / 'service'
bt_contracts.service.__path__.append(str(bundled))
