"""Loads the komfy-* packs without ComfyUI.

The packs import ComfyUI's modules (folder_paths, server, comfy.*) at the
top: these stubs stand in for them, with folders under a temporary
directory. A pack folder name has a dash, so it is loaded from its path,
as ComfyUI does, under a valid module name.
"""

import importlib.util
import os
import sys
import tempfile
import types
from pathlib import Path

import pytest

SERVER = Path(__file__).resolve().parent.parent
ROOT = Path(tempfile.mkdtemp(prefix="komfy-tests-"))


def _module(name, **attrs):
    mod = types.ModuleType(name)
    mod.__dict__.update(attrs)
    sys.modules[name] = mod
    return mod


class _Routes:
    """aiohttp RouteTableDef stand-in: the decorators keep the handler."""

    def __getattr__(self, _method):
        return lambda _path: (lambda handler: handler)


class _PromptServer:
    def __init__(self):
        self.routes = _Routes()
        self.sent = []
        self.client_id = "komfy-test"
        self.last_prompt_id = "prompt-from-server"
        self.last_node_id = "node-from-server"

    def send_sync(self, event, data, sid=None):
        self.sent.append((event, data, sid))


class _ProgressBar:
    instances = []

    def __init__(self, total):
        self.total = total
        self.updates = []
        _ProgressBar.instances.append(self)

    def update_absolute(self, value, total=None, preview=None):
        self.updates.append((value, total, preview))


class _Interrupted(Exception):
    pass


def _install_stubs():
    folders = {name: ROOT / name for name in ("models", "input", "output", "temp", "loras")}
    for path in folders.values():
        path.mkdir(parents=True, exist_ok=True)

    def get_full_path(kind, name):
        path = folders["loras"] / name if kind == "loras" else None
        return str(path) if path and path.is_file() else None

    _module(
        "folder_paths",
        models_dir=str(folders["models"]),
        folder_names_and_paths={},
        get_input_directory=lambda: str(folders["input"]),
        get_output_directory=lambda: str(folders["output"]),
        get_temp_directory=lambda: str(folders["temp"]),
        get_full_path=get_full_path,
        get_filename_list=lambda kind: sorted(os.listdir(folders["loras"])) if kind == "loras" else [],
    )
    server = _module("server", PromptServer=_PromptServer)
    server.PromptServer.instance = _PromptServer()
    comfy = _module("comfy")
    comfy.utils = _module("comfy.utils", ProgressBar=_ProgressBar)
    comfy.model_management = _module(
        "comfy.model_management",
        processing_interrupted=lambda: False,
        InterruptProcessingException=_Interrupted,
        unload_all_models=lambda: None,
        soft_empty_cache=lambda: None,
    )
    return folders


FOLDERS = _install_stubs()


def load_pack(folder):
    """Imports server/<folder> (a ComfyUI custom node pack) as a package."""
    name = folder.replace("-", "_")
    if name in sys.modules:
        return sys.modules[name]
    path = SERVER / folder / "__init__.py"
    spec = importlib.util.spec_from_file_location(name, path, submodule_search_locations=[str(path.parent)])
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def prompt_server():
    srv = sys.modules["server"].PromptServer.instance
    srv.sent.clear()
    return srv


@pytest.fixture
def progress_bars():
    _ProgressBar.instances.clear()
    return _ProgressBar.instances


@pytest.fixture
def folders():
    return FOLDERS
