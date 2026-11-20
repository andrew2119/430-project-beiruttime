pytest_plugins = ['bt_runtime.testing']


def pytest_configure(config):
    from bt_runtime.app import db, main
    from service_app.modules import discover
    main.discover = discover
    db.discover = discover
