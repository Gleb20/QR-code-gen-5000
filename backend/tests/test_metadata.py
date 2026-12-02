import io
import socket
import subprocess
from unittest.mock import MagicMock

import pytest

import metadata


@pytest.mark.parametrize("value", [
    "https://localhost/", "https://admin.local/", "https://127.0.0.1/",
    "https://[::1]/", "https://10.1.2.3/", "https://169.254.169.254/",
    "https://[::ffff:127.0.0.1]/", "https://[64:ff9b::a00:1]/", "https://[fec0::1]/",
    "http://example.org:9000/", "file:///test", "https://user@example.org/",
])
def test_ineligible_targets_never_dial(value, monkeypatch):
    dial = MagicMock()
    monkeypatch.setattr(metadata.socket, "socket", dial)
    with pytest.raises(ValueError):
        metadata.fetch_resource(value, image=False)
    dial.assert_not_called()


def addresses(*ips):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in ips]


def test_mixed_public_and_private_answers_are_rejected(monkeypatch):
    monkeypatch.setattr(metadata.socket, "getaddrinfo", lambda *args, **kwargs: addresses("93.184.216.34", "10.0.0.5"))
    dial = MagicMock()
    monkeypatch.setattr(metadata.socket, "socket", dial)
    with pytest.raises(ValueError):
        metadata.fetch_resource("https://example.org/", image=False)
    dial.assert_not_called()


def test_pinned_connection_preserves_tls_and_http_hostname(monkeypatch):
    resolve = MagicMock(return_value=addresses("93.184.216.34"))
    raw = MagicMock()
    raw.getpeername.return_value = ("93.184.216.34", 443)
    tls = MagicMock()
    conn = MagicMock()
    response = conn.getresponse.return_value
    response.status = 200
    response.headers = {"Content-Type": "text/html"}
    response.read.return_value = b"<html>"
    monkeypatch.setattr(metadata.socket, "getaddrinfo", resolve)
    monkeypatch.setattr(metadata.socket, "socket", lambda *args: raw)
    monkeypatch.setattr(metadata.ssl, "create_default_context", lambda: tls)
    monkeypatch.setattr(metadata.http.client, "HTTPConnection", lambda *args, **kwargs: conn)
    assert metadata.fetch_resource("https://example.org/page?x=1", image=False).data == b"<html>"
    resolve.assert_called_once()
    raw.connect.assert_called_once_with(("93.184.216.34", 443))
    tls.wrap_socket.assert_called_once_with(raw, server_hostname="example.org")
    assert conn.sock is tls.wrap_socket.return_value
    assert conn.request.call_args.args[:2] == ("GET", "/page?x=1")
    assert conn.request.call_args.kwargs["headers"]["Host"] == "example.org"


def test_redirect_target_is_checked_before_connecting(monkeypatch):
    monkeypatch.setattr(metadata.socket, "getaddrinfo", lambda *args, **kwargs: addresses("93.184.216.34"))
    raw = MagicMock()
    raw.getpeername.return_value = ("93.184.216.34", 443)
    conn = MagicMock()
    response = conn.getresponse.return_value
    response.status = 302
    response.headers = {"Location": "http://127.0.0.1/"}
    monkeypatch.setattr(metadata.socket, "socket", lambda *args: raw)
    monkeypatch.setattr(metadata.ssl, "create_default_context", MagicMock())
    monkeypatch.setattr(metadata.http.client, "HTTPConnection", lambda *args, **kwargs: conn)
    with pytest.raises(ValueError):
        metadata.fetch_resource("https://example.org/", image=True)
    assert raw.connect.call_count == 1


def test_size_and_content_limits():
    response = MagicMock()
    response.headers = {"Content-Type": "image/png", "Content-Length": str(metadata.IMAGE_LIMIT + 1)}
    with pytest.raises(ValueError):
        metadata.read_body(response, image=True)
    response.read.assert_not_called()
    response.headers = {"Content-Type": "image/png"}
    response.read.return_value = b"x" * (metadata.IMAGE_LIMIT + 1)
    with pytest.raises(ValueError):
        metadata.read_body(response, image=True)
    response.read.assert_called_once_with(metadata.IMAGE_LIMIT + 1)
    response.reset_mock()
    response.headers = {"Content-Type": "text/html", "Content-Encoding": "gzip"}
    with pytest.raises(ValueError):
        metadata.read_body(response, image=False)
    response.read.assert_not_called()


def test_parse_entities_relative_image_and_trim_title():
    html = b'<head><base href="/assets/"><meta property="og:title" content=" A\x00 &amp; B "><meta property="og:image" content="pic.jpg?v=1&amp;x=2"></head>'
    assert metadata.page_tags(metadata.Resource("https://example.org/sub/page", "text/html", html)) == (
        "A & B", "https://example.org/assets/pic.jpg?v=1&x=2")


def test_image_is_reencoded_and_bounded():
    from PIL import Image, PngImagePlugin
    original = io.BytesIO()
    info = PngImagePlugin.PngInfo()
    info.add_text("comment", "discard-this-metadata")
    Image.new("RGB", (1100, 660), "red").save(original, "PNG", pnginfo=info)
    image = metadata.thumbnail(original.getvalue())
    with Image.open(io.BytesIO(image)) as result:
        assert result.format == "JPEG" and result.width <= 640 and result.height <= 360
    assert b"discard-this-metadata" not in image
    with pytest.raises(Exception):
        metadata.thumbnail(b"<svg></svg>")


def test_wall_clock_timeout_keeps_completed_title(monkeypatch):
    def too_slow(*args, **kwargs):
        assert 0 < kwargs["timeout"] <= 10
        raise subprocess.TimeoutExpired("metadata", kwargs["timeout"], output=b'"Fine"\npartial-image')
    monkeypatch.setattr(metadata.subprocess, "run", too_slow)
    assert metadata.fetch_metadata("https://example.org/") == metadata.Preview("Fine", None)


def test_private_url_returns_empty_preview_even_in_worker():
    assert metadata.fetch_metadata("http://127.0.0.1/") == metadata.Preview()


def test_html_limits_prefix_for_large_pages():
    response = MagicMock()
    response.headers = {"Content-Type": "text/html", "Content-Length": "99999999"}
    response.read.return_value = b"<head>"
    assert metadata.read_body(response, image=False)[1] == b"<head>"
    response.read.assert_called_once_with(metadata.HTML_LIMIT)


def test_invalid_image_does_not_discard_title(monkeypatch):
    def finished(*args, **kwargs):
        return subprocess.CompletedProcess(args, 1, stdout=b'"Title"\n')
    monkeypatch.setattr(metadata.subprocess, "run", finished)
    assert metadata.fetch_metadata("https://example.org") == metadata.Preview("Title")


def test_different_peer_address_aborts_before_http(monkeypatch):
    monkeypatch.setattr(metadata.socket, "getaddrinfo", lambda *args, **kwargs: addresses("93.184.216.34"))
    raw = MagicMock()
    raw.getpeername.return_value = ("10.0.0.1", 443)
    monkeypatch.setattr(metadata.socket, "socket", lambda *args: raw)
    with pytest.raises(ValueError):
        metadata.connected_socket("example.org", 443, True)
    raw.close.assert_called_once()
