"""Camera relay with fake sources: no camera, no network."""
import asyncio
import logging
import struct
from types import SimpleNamespace

import httpx
import pytest

from app import cameras

JPG = b"\xff\xd8picture\xff\xd9"


def _http(monkeypatch, handler):
    real = httpx.AsyncClient
    monkeypatch.setattr(cameras.httpx, "AsyncClient",
                        lambda **kw: real(transport=httpx.MockTransport(handler), **kw))


def _snap(source):
    async def main():
        feed = cameras.Feed("1/main", source)
        try:
            return await feed.snapshot()
        finally:
            await feed.stop()

    return asyncio.run(main())


def test_concurrent_snapshots_share_one_request(monkeypatch):
    requests = []

    def handler(request):
        requests.append(request)
        return httpx.Response(200, content=JPG)

    _http(monkeypatch, handler)

    async def main():
        relay = cameras.Relay()
        source = {"kind": "snapshot", "url": "http://cam.invalid/s"}
        feed = relay.feed("1/main", source)
        assert relay.feed("1/main", dict(source)) is feed
        other = relay.feed("11/main", source)
        try:
            assert await asyncio.gather(feed.snapshot(), feed.snapshot()) == [JPG, JPG]
            assert len(requests) == 1
            relay.drop("1/")  # printer 1 removed: printer 11 keeps its camera
            assert list(relay.feeds) == ["11/main"] and relay.feed("11/main", source) is other
        finally:
            await feed.stop()
            await relay.stop()

    asyncio.run(main())


def test_cached_picture_expires(monkeypatch):
    pictures = iter([JPG, b"\xff\xd8newer\xff\xd9"])
    _http(monkeypatch, lambda request: httpx.Response(200, content=next(pictures)))
    now = [100.0]
    monkeypatch.setattr(cameras, "time", SimpleNamespace(monotonic=lambda: now[0]))

    async def main():
        feed = cameras.Feed("1/main", {"kind": "snapshot", "url": "http://cam.invalid/s"})
        try:
            assert await feed.snapshot() == JPG
            await feed.stop()
            assert await feed.snapshot() == JPG  # still fresh: no new picture needed
            await feed.stop()
            now[0] += 10
            assert await feed.snapshot() != JPG
        finally:
            await feed.stop()

    asyncio.run(main())


@pytest.mark.parametrize("response", [httpx.Response(500, content=JPG), httpx.Response(200, content=b"<html>login</html>")])
def test_snapshot_that_is_not_a_picture_is_an_error(monkeypatch, response):
    _http(monkeypatch, lambda request: response)
    with pytest.raises(cameras.CameraError, match="camera_unavailable"):
        _snap({"kind": "snapshot", "url": "http://cam.invalid/s"})


def _bambu(monkeypatch, wire):
    written = []

    async def connect(host, port, ssl=None):
        assert (host, port) == ("printer.invalid", 6000) and ssl is not None
        reader = asyncio.StreamReader()
        reader.feed_data(wire)
        reader.feed_eof()

        async def drain():
            pass

        return reader, type("W", (), {"write": lambda s, b: written.append(b), "drain": lambda s: drain(),
                                      "close": lambda s: None})()

    monkeypatch.setattr(cameras.asyncio, "open_connection", connect)
    return written


def test_bambu_logs_in_with_access_code_and_returns_the_picture(monkeypatch):
    written = _bambu(monkeypatch, struct.pack("<IIII", len(JPG), 0, 0, 0) + JPG)
    assert _snap({"kind": "bambu", "host": "printer.invalid", "code": "12345678"}) == JPG
    assert written == [struct.pack("<IIII", 0x40, 0x3000, 0, 0) + b"bblp".ljust(32, b"\0") + b"12345678".ljust(32, b"\0")]


def test_ffmpeg_failure_does_not_log_the_access_code(tmp_path, monkeypatch, caplog):
    fake = tmp_path / "ffmpeg"
    fake.write_text('#!/bin/sh\necho "rtsps://bblp:s3cretcode@cam.invalid: 401 Unauthorized" >&2\n')
    fake.chmod(0o755)
    monkeypatch.setattr(cameras.shutil, "which", lambda name: str(fake))
    caplog.set_level(logging.INFO, logger="plateful.cameras")
    with pytest.raises(cameras.CameraError, match="camera_unavailable"):
        _snap({"kind": "rtsps", "url": "rtsps://bblp:s3cretcode@cam.invalid/live", "code": "s3cretcode"})
    assert "401 Unauthorized" in caplog.text and "s3cretcode" not in caplog.text
