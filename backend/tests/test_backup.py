"""Backups: what was saved can be restored, old copies are pruned, failures lose nothing."""
import shutil
import sqlite3
from pathlib import Path

import pytest

from app import backup, config, db


@pytest.fixture()
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "plateful.db")
    monkeypatch.setattr(config, "BACKUP_DIR", tmp_path / "backups")
    db.migrate()
    conn = db.connect()  # stays open, like the running app: new rows are still in the WAL
    conn.execute("INSERT INTO users(id, username, password_hash) VALUES (1, 'anna', 'x')")
    yield conn
    conn.close()


def _users(path):
    conn = sqlite3.connect(path)
    try:
        return [r[0] for r in conn.execute("SELECT username FROM users ORDER BY id")]
    finally:
        conn.close()


def test_backup_restores_saved_data(data, tmp_path, monkeypatch):
    path = backup.backup_now()
    data.execute("DELETE FROM users")
    restored = tmp_path / "restored.db"
    shutil.copyfile(path, restored)  # restoring means copying this one file
    monkeypatch.setattr(config, "DB_PATH", restored)
    db.migrate()
    assert _users(restored) == ["anna"]


def test_failed_backup_keeps_the_previous_one(data, monkeypatch):
    path = backup.backup_now()

    class Broken:
        def backup(self, dst):
            dst.execute("DROP TABLE IF EXISTS users")  # half-written copy
            raise sqlite3.OperationalError("disk I/O error")

        def close(self):
            pass

    monkeypatch.setattr(backup.db, "connect", Broken)
    with pytest.raises(sqlite3.OperationalError):
        backup.backup_now()
    assert _users(path) == ["anna"]


def test_prune_keeps_the_newest_and_leaves_other_files(data, monkeypatch):
    monkeypatch.setattr(config, "BACKUP_KEEP", 3)
    config.BACKUP_DIR.mkdir()
    for day in range(1, 6):
        (config.BACKUP_DIR / f"plateful-2020-01-0{day}.db").write_bytes(b"old")
    (config.BACKUP_DIR / "my-own-copy.db").write_bytes(b"keep")
    path = backup.backup_now()
    assert sorted(p.name for p in config.BACKUP_DIR.iterdir()) == [
        "my-own-copy.db", "plateful-2020-01-04.db", "plateful-2020-01-05.db", Path(path).name]


def test_daily_job_backs_up_once_a_day_and_drops_only_expired_logins(data):
    for token, expires in (("old", "2000-01-01 00:00:00"), ("new", "2999-01-01 00:00:00")):
        data.execute("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, 1, ?)", (token, expires))
        data.execute("INSERT INTO password_resets(token_hash, user_id, expires_at) VALUES (?, 1, ?)", (token, expires))
    backup.daily_job()
    [path] = config.BACKUP_DIR.glob("*.db")
    data.execute("INSERT INTO users(id, username, password_hash) VALUES (2, 'ben', 'x')")
    backup.daily_job()
    assert _users(path) == ["anna"]  # the second run did not overwrite today's copy
    for table in ("sessions", "password_resets"):
        assert [r[0] for r in data.execute(f"SELECT token_hash FROM {table}")] == ["new"]


def test_scheduler_survives_a_failing_run(monkeypatch):
    runs = []

    class Runaway(BaseException):  # not an Exception, so the scheduler cannot swallow it
        pass

    def job():
        runs.append(1)
        if len(runs) > 2:
            raise Runaway
        raise OSError("disk full")

    waits = []

    class Clock:  # replaces the stop event so nothing really waits
        def wait(self, _):
            waits.append(1)
            return len(waits) >= 3  # stop after two rounds, whether or not the job ran

    monkeypatch.setattr(backup, "daily_job", job)
    s = backup.Scheduler()
    s._stop = Clock()
    s._run()
    assert len(runs) == 2
