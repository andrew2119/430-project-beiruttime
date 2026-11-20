import os
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import jwt
import pytest
from bt_contracts_core.errors import PublicError
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat

from service_app import catalog_dependencies
from service_app.app import create_app


@pytest.fixture(scope="module")
def signing_keys():
    return [rsa.generate_private_key(public_exponent=65537, key_size=2048) for _ in range(2)]


def pem(key):
    return key.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode()


@pytest.fixture
def request_factory(tmp_path):
    settings = Settings(
        service_name="catalog",
        database_url="postgresql://unused/unused",
        modules_path=tmp_path,
        auth_issuer="test-catalog-issuer",
    )
    return lambda: SimpleNamespace(app=create_app(settings))


@pytest.fixture
def signing_calls(monkeypatch):
    load = Mock(wraps=catalog_dependencies.load_pem_private_key)
    send = AsyncMock()
    monkeypatch.setattr(catalog_dependencies, "load_pem_private_key", load)
    monkeypatch.setattr(catalog_dependencies, "upstream", send)
    return load, send


async def test_service_signing_loads_once_per_app_and_preserves_token_contract(
    monkeypatch, request_factory, signing_calls, signing_keys,
):
    load, send = signing_calls
    key = signing_keys[0]
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", pem(key))
    encode = Mock(wraps=jwt.encode)
    monkeypatch.setattr(jwt, "encode", encode)
    clock = Mock()
    monkeypatch.setattr(catalog_dependencies, "time", clock)
    request = request_factory()
    destinations = (
        "identity", "pricing", "orders", "auction", "communications", "trust",
        "service-operations", "eligibility", *catalog_dependencies.COMMUNICATIONS_EVENT_CLIENTS,
        "identity",
    )

    for offset, destination in enumerate(destinations):
        now = 1_800_000_000 + offset
        clock.time.return_value = now
        await catalog_dependencies.service_request(request, destination, "POST", "/internal/v1/example")
        assert send.call_args.args == (request, destination, "POST", "/internal/v1/example")
        scheme, token = send.call_args.kwargs["headers"]["Authorization"].split(" ")
        assert scheme == "Bearer"
        assert jwt.get_unverified_header(token) == {"alg": "RS256", "typ": "JWT"}
        assert jwt.decode(
            token, key.public_key(), algorithms=["RS256"], audience=destination, issuer="test-catalog-issuer",
            options={"verify_iat": False, "verify_exp": False},
        ) == {
            "sub": "catalog", "type": "service", "iss": "test-catalog-issuer", "aud": destination,
            "iat": now, "exp": now + 60,
        }

    assert load.call_count == 1
    assert encode.call_count == len(destinations)
    parsed_key = encode.call_args_list[0].args[1]
    assert isinstance(parsed_key, rsa.RSAPrivateKey)
    assert all(call.args[1] is parsed_key for call in encode.call_args_list)
    await catalog_dependencies.service_request(request_factory(), "identity", "GET", "/internal/v1/example")
    assert load.call_count == 2


@pytest.mark.parametrize("invalid", ["malformed", "wrong_algorithm"])
async def test_invalid_service_signing_key_fails_closed(monkeypatch, request_factory, signing_calls, invalid):
    load, send = signing_calls
    configured = "test-invalid-key"
    if invalid == "wrong_algorithm":
        configured = pem(ec.generate_private_key(ec.SECP256R1()))
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", configured)
    request = request_factory()

    for _ in range(2):
        with pytest.raises(PublicError) as error:
            await catalog_dependencies.service_request(request, "orders", "GET", "/internal/v1/example")
        assert error.value.status == 503
        assert error.value.code == "orders_unavailable"
    assert load.call_count == 1
    send.assert_not_awaited()


@pytest.mark.parametrize("previously_configured", [False, True])
async def test_non_utf8_service_signing_configuration_fails_closed(
    monkeypatch, request_factory, signing_calls, signing_keys, previously_configured,
):
    load, send = signing_calls
    request = request_factory()
    if previously_configured:
        monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", pem(signing_keys[0]))
        await catalog_dependencies.service_request(request, "orders", "GET", "/internal/v1/example")
        send.reset_mock()

    monkeypatch.setitem(os.environb, b"BT_SERVICE_AUTH_PRIVATE_KEY", b"test-invalid-\xff")

    with pytest.raises(PublicError) as error:
        await catalog_dependencies.service_request(request, "orders", "GET", "/internal/v1/example")

    assert error.value.status == 503
    assert error.value.code == "orders_unavailable"
    assert load.call_count == int(previously_configured)
    send.assert_not_awaited()


@pytest.mark.parametrize("replacement", ["valid", "invalid", "removed"])
async def test_replaced_service_signing_configuration_fails_closed(
    monkeypatch, request_factory, signing_calls, signing_keys, replacement,
):
    load, send = signing_calls
    monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", pem(signing_keys[0]))
    request = request_factory()
    await catalog_dependencies.service_request(request, "orders", "GET", "/internal/v1/example")
    send.reset_mock()

    if replacement == "removed":
        monkeypatch.delenv("BT_SERVICE_AUTH_PRIVATE_KEY")
    else:
        configured = pem(signing_keys[1]) if replacement == "valid" else "test-invalid-replacement"
        monkeypatch.setenv("BT_SERVICE_AUTH_PRIVATE_KEY", configured)

    with pytest.raises(PublicError) as error:
        await catalog_dependencies.service_request(request, "orders", "GET", "/internal/v1/example")
    assert error.value.status == 503
    assert error.value.code == "orders_unavailable"
    assert load.call_count == 1
    send.assert_not_awaited()

    if replacement == "valid":
        await catalog_dependencies.service_request(request_factory(), "orders", "GET", "/internal/v1/example")
        token = send.call_args.kwargs["headers"]["Authorization"].split(" ")[1]
        jwt.decode(token, signing_keys[1].public_key(), algorithms=["RS256"], audience="orders")
        assert load.call_count == 2
