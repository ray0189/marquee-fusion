"""TorBox CDN links embed the account key. The key never reaches a browser: a key-free CDN link is offered only
when TorBox really serves the file that way, otherwise the file stays on the relay."""

import httpx
import pytest

from app import rds, settings_store as store, torbox
from app.config import cfg
from app.db import init_db
from app.torbox import keyless_link, strip_key
from tests.mockhttp import mock_http

KEY = "tb-key-12345678"


@pytest.fixture(scope="module", autouse=True)
async def _db():
    await init_db()


@pytest.fixture(autouse=True)
async def _clean(monkeypatch):
    await rds.redis.flushall()
    monkeypatch.setattr(cfg, "torbox_api_key", "")
    await store.put("torbox_key", KEY, secret=True)
    yield
    await store.remove("torbox_key")


def test_strip_key_removes_only_the_key_parameter():
    assert strip_key("https://cdn.example/f/1?token=SECRET&exp=9", "SECRET") == "https://cdn.example/f/1?exp=9"


def test_strip_key_refuses_when_key_is_elsewhere():
    assert strip_key("https://cdn.example/SECRET/f?token=SECRET", "SECRET") is None
    assert strip_key("https://cdn.example/f?exp=9", "SECRET") is None
    assert strip_key("https://cdn.example/f?token=SECRET", "") is None


async def test_keyless_link_used_when_cdn_serves_the_file_without_the_key():
    def handler(req: httpx.Request):
        assert KEY not in str(req.url)  # the probe itself never carries the key
        return httpx.Response(206, content=b"\x1a", headers={"content-range": "bytes 0-0/1000"})

    with mock_http(handler) as calls:
        url = await keyless_link(f"https://cdn.example/dl/9?token={KEY}&exp=1")
    assert url == "https://cdn.example/dl/9?exp=1" and KEY not in url and len(calls) == 1


@pytest.mark.parametrize("resp", [
    httpx.Response(403, content=b"denied"),
    httpx.Response(200, content=b"<html>login</html>", headers={"content-type": "text/html"}),  # an error page
    httpx.Response(206, content=b"x", headers={"content-range": "bytes 5-5/1000"}),  # not what was asked
])
async def test_relay_kept_when_cdn_needs_the_key(resp):
    with mock_http(lambda req: resp):
        assert await keyless_link(f"https://cdn.example/dl/9?token={KEY}") is None
    # remembered: the next play doesn't probe again
    with mock_http(lambda req: pytest.fail("probed again")):
        assert await keyless_link(f"https://cdn.example/dl/10?token={KEY}") is None


async def test_key_in_redirect_target_is_refused():
    def handler(req: httpx.Request):
        if "redir" not in str(req.url):
            return httpx.Response(302, headers={"location": f"https://cdn.example/redir?token={KEY}"})
        return httpx.Response(206, content=b"x", headers={"content-range": "bytes 0-0/1000"})

    with mock_http(handler):
        assert await keyless_link(f"https://cdn.example/dl/9?token={KEY}") is None


async def test_play_never_returns_a_link_with_the_key(monkeypatch):
    from app import playback

    async def raw_link(*a, **k):
        return f"https://cdn.example/dl/9?token={KEY}"

    monkeypatch.setattr(torbox, "request_dl_raw", raw_link)
    item = {"id": 1, "name": "Film.2160p.mkv", "provider": "torbox"}
    f = {"id": 2, "name": "Film.2160p.mkv", "size": 10}

    async def locate(*a, **k):
        return item, f

    monkeypatch.setattr(playback, "locate", locate)
    with mock_http(lambda req: httpx.Response(403)):
        res = await playback.play("a" * 40, None, None, "direct", "1.2.3.4", None, None, 1, None, 1, None)
    assert KEY not in str(res) and res["url"].startswith("/api/media/") and res.get("proxied")


SITE = "https://watch.example"


async def test_cors_refusal_keeps_the_relay():
    ok_but_no_cors = httpx.Response(206, content=b"x", headers={"content-range": "bytes 0-0/1000"})
    with mock_http(lambda req: ok_but_no_cors):
        assert await keyless_link(f"https://cdn.example/dl/9?token={KEY}", SITE) is None


async def test_cors_allowed_gives_direct_link_and_probe_sends_origin():
    def handler(req: httpx.Request):
        assert req.headers.get("origin") == SITE and req.headers.get("range") == "bytes=0-0"
        return httpx.Response(206, content=b"x", headers={"content-range": "bytes 0-0/1000", "access-control-allow-origin": SITE,
                                                         "access-control-expose-headers": "Content-Range, Content-Length"})

    with mock_http(handler):
        assert await keyless_link(f"https://cdn.example/dl/9?token={KEY}&exp=1", SITE) == "https://cdn.example/dl/9?exp=1"


async def test_probe_report_never_contains_the_key_or_link():
    from app.torbox import probe_keyless

    resp = httpx.Response(206, content=b"x", headers={"content-range": "bytes 0-0/1000", "access-control-allow-origin": "*"})
    with mock_http(lambda req: resp):
        report = await probe_keyless(f"https://cdn.example/dl/9?token={KEY}&sig=abc123", SITE)
    text = str(report)
    assert KEY not in text and "abc123" not in text and "/dl/9" not in text
    assert report["key_params"] == ["token"] and report["other_params"] == ["sig"] and report["ok"] is True
    assert report["cors_allows_origin"] and not report["cors_exposes_content_range"]
