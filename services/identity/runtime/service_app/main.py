from bt_runtime.app.main import create_app as runtime_app
from bt_runtime.app.settings import Settings
from .caller_address import CallerAddress


def foundation_app(settings):
    app = runtime_app(settings)
    app.add_middleware(CallerAddress)
    return app


def create_app(settings=None):
    settings = settings or Settings()
    settings.auth_public_key = settings.auth_public_key.replace('\\n','\n')
    settings.service_auth_public_key = settings.service_auth_public_key.replace('\\n','\n')
    app = foundation_app(settings)
    modules = {module.id: module for module in app.state.modules}
    accounts, requests = modules.get('L01.accounts'), modules.get('L19.data-requests')
    if accounts and requests:
        app.state.data_requests_provider = requests.load('provider.py:compose')(accounts)
    return app
