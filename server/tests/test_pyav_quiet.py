"""komfy-pyav-quiet: PyAV's log relay stays off, whoever calls set_level
and in whatever order the packs load."""

import types

from conftest import load_pack

quiet = load_pack("komfy-pyav-quiet")


def fake_avlog():
    """Stand-in for av.logging: records which level is in force."""
    avlog = types.SimpleNamespace(ERROR=16, calls=[])

    def set_level(level):
        avlog.calls.append(level)
        avlog.level = level

    avlog.set_level = set_level
    avlog.level = avlog.ERROR  # torchvision.io was imported before the pack
    return avlog


def test_install_turns_the_relay_off():
    avlog = fake_avlog()
    assert quiet.install(avlog) is True
    assert avlog.level is None


def test_a_later_set_level_keeps_it_off():
    avlog = fake_avlog()
    quiet.install(avlog)
    avlog.set_level(avlog.ERROR)  # torchvision.io imported after the pack
    assert avlog.level is None
    avlog.set_level(None)
    assert avlog.level is None


def test_install_is_idempotent():
    avlog = fake_avlog()
    quiet.install(avlog)
    guard = avlog.set_level
    assert quiet.install(avlog) is False
    assert avlog.set_level is guard
    assert avlog.level is None
