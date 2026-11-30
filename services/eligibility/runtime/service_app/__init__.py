"""Service-local discovery bounds for runtime and migration entrypoints."""
import re

from bt_runtime import modules

# Keep the shared path, duplicate, ordering and checksum validation intact.
modules.MODULE_ID = re.compile(r'^L(0[0-9]|1[0-9]|2[0-5])\.[a-z][a-z0-9.-]+$')
modules.MIGRATION = re.compile(r'^L(0[0-9]|1[0-9]|2[0-5])_[0-9]{4}_[a-z0-9_]+\.sql$')
