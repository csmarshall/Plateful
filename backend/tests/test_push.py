"""Push notifications: who gets what, and when. webpush is faked, nothing leaves the machine."""
import asyncio
import json
import stat

import pytest
import pywebpush
import requests

from app import db, push
from app.printers.manager import manager

KEYS = {"p256dh": "p", "auth": "a"}


@pytest.fixture(autouse=True)
def key_file(tmp_path, monkeypatch):
    monkeypatch.setattr(push, "KEY_FILE", tmp_path / "vapid.pem")
    monkeypatch.setattr(push, "_public_key", None)
    monkeypatch.setattr(push, "manual_pause", {})
    return tmp_path / "vapid.pem"


@pytest.fixture()
def sent(monkeypatch):
    """Endpoints the fake push service was called with; /gone answers 410, /missing 404, /busy 500."""
    calls = []

    def fake(sub, data, **kw):
        name = sub["endpoint"].rsplit("/", 1)[1]  # a local: sends run in parallel threads
        calls.append((name, json.loads(data)))
        code = {"gone": 410, "missing": 404, "busy": 500}.get(name)
        assert sub["keys"] == KEYS and kw["vapid_private_key"] == str(push.KEY_FILE)
        if code:
            response = requests.Response()  # the real class: it is falsy for 4xx and 5xx
            response.status_code = code
            raise pywebpush.WebPushException("no", response=response)

    monkeypatch.setattr(pywebpush, "webpush", fake)
    return calls


def _subscribe(client, name, **prefs):
    r = client.post("/api/push/subscribe",
                    json={"endpoint": f"https://push.invalid/{name}", "keys": KEYS, "prefs": prefs})
    assert r.status_code == 200, r.text


def _endpoints():
    conn = db.connect()
    try:
        return sorted(r[0].rsplit("/", 1)[1] for r in conn.execute("SELECT endpoint FROM push_subs"))
    finally:
        conn.close()


def test_key_survives_restart_and_is_private(key_file, monkeypatch):
    first = push.public_key()
    monkeypatch.setattr(push, "_public_key", None)
    assert push.public_key() == first  # a new key would silently break every subscription
    assert stat.S_IMODE(key_file.stat().st_mode) == 0o600


def test_subscribe_rejects_bad_input(client, admin):
    for body in ({"endpoint": "http://push.invalid/x", "keys": KEYS},
                 {"endpoint": "https://push.invalid/x", "keys": {"p256dh": "p"}}):
        assert client.post("/api/push/subscribe", json=body).status_code == 400
    assert _endpoints() == []


def test_notify_respects_prefs_and_forgets_dead_devices(client, admin, sent):
    assert client.post("/api/push/test").status_code == 409  # no device yet
    _subscribe(client, "ok")
    _subscribe(client, "muted", finished=False)
    _subscribe(client, "gone")
    _subscribe(client, "missing")
    _subscribe(client, "busy")
    assert asyncio.run(push.notify("finished", "U1", "done")) == 1
    assert sorted(n for n, _ in sent) == ["busy", "gone", "missing", "ok"]
    assert _endpoints() == ["busy", "muted", "ok"]  # 410 and 404 are removed, a temporary 500 is kept
    assert client.post("/api/push/test").json() == {"sent": 2}  # "ok" and "muted"; "busy" fails
    assert asyncio.run(push.notify("finished", "U1", "done", user_id=admin["id"] + 1)) == 0


def _events(monkeypatch, *changes):
    got = []

    async def record(kind, title, body, url="#/", tag=None, user_id=None):
        got.append((kind, title, body))

    monkeypatch.setattr(push, "notify", record)
    monkeypatch.setitem(manager.rows, 7, {"name": "U1"})
    for was, cur in changes:
        asyncio.run(push.on_printer_change(7, {"status": was}, cur))
    return got


def test_finished_and_problem_messages(monkeypatch):
    got = _events(monkeypatch,
                  ("printing", {"status": "finished", "job_name": "gcodes/Benchy_blue_12.gcode"}),
                  ("printing", {"status": "error", "error": "Nozzle clog"}))
    assert [g[0] for g in got] == ["finished", "problem"]
    assert got[0][1].startswith("U1") and "„Benchy blue“" in got[0][2]
    assert got[1][2] == "Nozzle clog"


def test_a_paused_print_that_ends_is_reported(monkeypatch):
    assert [g[0] for g in _events(monkeypatch, ("paused", {"status": "finished"}))] == ["finished"]


def test_no_message_without_a_real_event(monkeypatch):
    assert _events(monkeypatch,
                   (None, {"status": "finished"}),  # first state after start
                   ("finished", {"status": "finished"}),
                   ("offline", {"status": "error"}),
                   ("offline", {"status": "finished"}),
                   ("error", {"status": "error"}),  # only the job file changed
                   (None, {"status": "error"}),
                   ("printing", {"status": "paused", "stage": "paused_user"})) == []


def test_pause_is_reported_unless_someone_just_pressed_pause(monkeypatch):
    change = ("printing", {"status": "paused", "message": "filament runout"})
    got = _events(monkeypatch, change)
    assert got[0][0] == "paused" and "filament runout" in got[0][2]
    push.manual_pause[7] = push.time.time()
    assert _events(monkeypatch, change) == []


def test_pause_alerts_return_after_the_manual_pause_window(monkeypatch):
    push.manual_pause[7] = push.time.time() - 121
    assert [g[0] for g in _events(monkeypatch, ("printing", {"status": "paused"}))] == ["paused"]
