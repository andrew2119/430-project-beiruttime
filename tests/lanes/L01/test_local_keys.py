"""Local keys let every service sign and verify service tokens."""
import shutil
import subprocess
import time
from pathlib import Path

import jwt
import pytest

SCRIPT = Path(__file__).with_name('local-keys.sh')


def generated(folder):
    shutil.copy(SCRIPT, folder / 'local-keys.sh')
    subprocess.run(['bash', str(folder / 'local-keys.sh')], check=True, capture_output=True)
    values = {}
    for line in (folder / 'local-config.key').read_text().splitlines():
        name, _, value = line.partition('=')
        values[name] = value.strip("'").replace('\\n', '\n')
    return values


@pytest.mark.skipif(shutil.which('openssl') is None, reason='Local keys are generated with openssl')
def test_local_keys_include_a_service_signing_key_that_matches_its_public_key(tmp_path):
    values = generated(tmp_path)
    now = int(time.time())
    token = jwt.encode({'sub': 'communications', 'type': 'service', 'aud': 'orders', 'iss': 'beirut-time-identity',
        'iat': now, 'exp': now + 60}, values['BT_SERVICE_AUTH_PRIVATE_KEY'], algorithm='RS256')
    claims = jwt.decode(token, values['BT_SERVICE_AUTH_PUBLIC_KEY'], algorithms=['RS256'],
        audience='orders', issuer='beirut-time-identity')
    assert claims['sub'] == 'communications'
