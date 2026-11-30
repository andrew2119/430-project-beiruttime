"""Lets the other care modules in this service load the files above by path."""
import importlib.util
import sys
from pathlib import Path


def load(name: str):
    key = 'bt_care_cases_' + name
    if key not in sys.modules:
        spec = importlib.util.spec_from_file_location(key, Path(__file__).with_name(name + '.py'))
        module = importlib.util.module_from_spec(spec)
        sys.modules[key] = module
        spec.loader.exec_module(module)
    return sys.modules[key]
