"""The browser caller's address, as the website names it."""
import os
from ipaddress import IPv6Network, ip_address, ip_network

HEADER = b'x-bt-caller-address'
# Only the website has a public address, and it reaches Identity over the private network.
# A connection from anywhere else is counted against its own address.
PRIVATE_NETWORKS = tuple(ip_network(value) for value in (
    '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'))


def parsed(value):
    try:
        address = ip_address(value)
    except ValueError:
        return None
    return getattr(address, 'ipv4_mapped', None) or address


def private(value):
    address = parsed(value)
    return address is not None and any(address in network for network in PRIVATE_NETWORKS)


def counted(value):
    """The form of a named address that an attempt limit is counted against."""
    address = parsed(value)
    if address is None:
        return None
    # One IPv6 connection usually holds a whole /64, so the /64 shares one budget.
    return str(address if address.version == 4 else IPv6Network((int(address), 64), strict=False).network_address)


class CallerAddress:
    """Puts the named caller in place of the website's own address for every route."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        client = scope.get('client')
        # Without Railway's edge nobody can vouch for a browser address, so no name is believed.
        if scope['type'] == 'http' and os.environ.get('RAILWAY_ENVIRONMENT_ID') and client and private(client[0]):
            named = [value for key, value in scope['headers'] if key == HEADER]
            caller = counted(named[0].decode('latin-1')) if len(named) == 1 else None
            if caller:
                scope['client'] = (caller, 0)
        await self.app(scope, receive, send)
