"""Bounded public-web previews. Remote bytes never reach the browser unchanged."""

import http.client
import io
import ipaddress
import json
import re
import socket
import ssl
import subprocess
import sys
import threading
from contextlib import closing
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, urljoin, urlsplit


HTML_LIMIT = 192 * 1024
IMAGE_LIMIT = 2 * 1024 * 1024
MAX_PIXELS = 8_000_000
SOCKET_TIMEOUT = 2
TOTAL_TIMEOUT = 9
REDIRECT_LIMIT = 3
_workers = threading.BoundedSemaphore(2)
_translation_nets = tuple(ipaddress.ip_network(cidr) for cidr in (
    "64:ff9b::/96", "64:ff9b:1::/48", "2001::/32", "2002::/16"))


@dataclass(frozen=True)
class Preview:
    title: str | None = None
    image: bytes | None = None


@dataclass(frozen=True)
class Resource:
    url: str
    content_type: str
    data: bytes


def public_ip(value):
    ip = ipaddress.ip_address(value)
    if (not ip.is_global or ip.is_multicast or ip.is_reserved
            or isinstance(ip, ipaddress.IPv6Address) and (
                ip.ipv4_mapped or ip.scope_id or ip.is_site_local or any(ip in net for net in _translation_nets))):
        raise ValueError("Non-public address")
    return ip


def parse_target(url):
    if (len(url) > 4096 or "\\" in url or any(ord(char) < 32 or ord(char) == 127 for char in url)):
        raise ValueError("Invalid reference")
    parts = urlsplit(url)
    host = parts.hostname
    if parts.scheme not in ("http", "https") or not host or parts.username is not None or parts.password is not None:
        raise ValueError("Unsupported URL")
    port = 443 if parts.scheme == "https" else 80
    if parts.port not in (None, port):
        raise ValueError("Unsupported port")
    host = host.rstrip(".").encode("idna").decode("ascii").lower()
    if (not host or "%" in host or host == "localhost" or host.endswith((".localhost", ".local", ".internal", ".home.arpa"))):
        raise ValueError("Non-public hostname")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        if "." not in host or len(host) > 253 or not all(
            re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in host.split(".")
        ):
            raise ValueError("Invalid hostname") from None
    else:
        public_ip(host)
    return parts, host, port


def connected_socket(host, port, secure):
    # Resolve once per hop, reject mixed public/private responses, then connect to
    # the exact numeric result without invoking a hostname-resolving socket API.
    records = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    candidates = []
    for family, kind, proto, _, addr in records:
        if family not in (socket.AF_INET, socket.AF_INET6):
            raise ValueError("Unsupported address family")
        address = public_ip(addr[0])
        candidates.append((family, kind, proto, address))
    for family, kind, proto, address in sorted(candidates, key=lambda item: item[0] != socket.AF_INET)[:4]:
        raw = socket.socket(family, kind, proto)
        try:
            raw.settimeout(SOCKET_TIMEOUT)
            raw.connect((str(address), port))
            if public_ip(raw.getpeername()[0]) != address:
                raise ValueError("Address changed")
            return ssl.create_default_context().wrap_socket(raw, server_hostname=host) if secure else raw
        except OSError:
            raw.close()
        except Exception:
            raw.close()
            raise
    raise OSError("No reachable public address")


def read_body(response, *, image):
    content_type = response.headers.get("Content-Type", "").lower()
    media = content_type.split(";", 1)[0].strip()
    if response.headers.get("Content-Encoding", "identity").lower() != "identity":
        raise ValueError("Unsupported encoding")
    if image:
        if media not in {"image/jpeg", "image/png", "image/webp", "image/gif"}:
            raise ValueError("Unsupported image")
        if int(response.headers.get("Content-Length", 0)) > IMAGE_LIMIT:
            raise ValueError("Image too large")
        data = response.read(IMAGE_LIMIT + 1)
        if len(data) > IMAGE_LIMIT:
            raise ValueError("Image too large")
        return content_type, data
    if media not in {"text/html", "application/xhtml+xml"}:
        raise ValueError("Unsupported document")
    # Large pages may still declare useful tags in the first few KiB.
    return content_type, response.read(HTML_LIMIT)


def fetch_resource(url, *, image):
    for _ in range(REDIRECT_LIMIT + 1):
        parts, host, port = parse_target(url)
        path = quote(parts.path or "/", safe="/%:@!$&'()*+,;=-._~")
        if parts.query:
            path += "?" + quote(parts.query, safe="/%?:@!$&'()*+,;=-._~")
        host_header = f"[{host}]" if ":" in host else host
        with closing(http.client.HTTPConnection(host, port, timeout=SOCKET_TIMEOUT)) as conn:
            conn.auto_open = False
            conn.sock = connected_socket(host, port, parts.scheme == "https")
            conn.request("GET", path, headers={"Host": host_header, "Accept-Encoding": "identity",
                         "Connection": "close", "User-Agent": "QR-Preview/1.0"})
            with closing(conn.getresponse()) as response:
                if response.status in (301, 302, 303, 307, 308):
                    location = response.headers.get("Location")
                    if not location:
                        raise ValueError("Missing redirect")
                    url = urljoin(url, location)
                    continue
                if response.status != 200:
                    raise ValueError("Unavailable")
                content_type, data = read_body(response, image=image)
                return Resource(url, content_type, data)
    raise ValueError("Too many redirects")


class HeadParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = {}
        self.base = ""
        self.finished = False

    def handle_starttag(self, tag, attrs):
        if self.finished:
            return
        values = dict(attrs)
        if tag == "body":
            self.finished = True
        elif tag == "base" and not self.base:
            self.base = values.get("href") or ""
        elif tag == "meta":
            key = (values.get("property") or values.get("name") or "").lower()
            content = (values.get("content") or "").strip()
            if key in {"og:title", "og:image", "og:image:secure_url", "og:image:url"} and content:
                self.tags.setdefault(key, content)

    def handle_endtag(self, tag):
        if tag == "head":
            self.finished = True


def page_tags(page):
    match = re.search(r"charset\s*=\s*[\x22']?([a-z0-9._-]+)", page.content_type, re.I)
    if not match:
        match = re.search(r"charset\s*=\s*[\x22']?([a-z0-9._-]+)", page.data[:4096].decode("ascii", "ignore"), re.I)
    parser = HeadParser()
    try:
        markup = page.data.decode(match[1] if match else "utf-8", "replace")
    except LookupError:
        markup = page.data.decode("utf-8", "replace")
    parser.feed(markup)
    title_content = parser.tags.get("og:title", "")
    title = " ".join("".join(c if c.isprintable() else " " for c in title_content).split())[:180] or None
    ref = parser.tags.get("og:image:secure_url") or parser.tags.get("og:image") or parser.tags.get("og:image:url")
    return title, urljoin(urljoin(page.url, parser.base), ref) if ref else None


def thumbnail(data):
    from PIL import Image, ImageOps
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP", "GIF"]) as source:
        if source.width * source.height > MAX_PIXELS:
            raise ValueError("Picture too large")
        source.thumbnail((640, 360))
        picture = ImageOps.exif_transpose(source).convert("RGB")
        picture.thumbnail((640, 360))
        picture.info.clear()
        encoded = io.BytesIO()
        picture.save(encoded, "JPEG", quality=78)
        return encoded.getvalue()


def _worker(url):
    # Make the title available even if a separate image request uses up the deadline.
    title, image_url = page_tags(fetch_resource(url, image=False))
    print(json.dumps(title, ensure_ascii=True), flush=True)
    if image_url:
        data = fetch_resource(image_url, image=True).data
        sys.stdout.buffer.write(thumbnail(data))


def fetch_metadata(url: str) -> Preview:
    """Fetch in a killable worker so even DNS or a trickling response has a wall-clock budget."""
    if not _workers.acquire(blocking=False):
        return Preview()
    try:
        try:
            result = subprocess.run([sys.executable, "-I", str(Path(__file__).resolve())],
                                    input=url.encode("utf-8"), stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, timeout=TOTAL_TIMEOUT, check=False)
            output, complete = result.stdout, result.returncode == 0
        except subprocess.TimeoutExpired as exc:
            output, complete = exc.stdout or b"", False
        title_line, newline, image = output.partition(b"\n")
        if not newline:
            return Preview()
        title = json.loads(title_line)
        return Preview(title, (image or None) if complete else None)
    except (OSError, ValueError):
        return Preview()
    finally:
        _workers.release()


if __name__ == "__main__":
    try:
        if sys.platform.startswith("linux"):
            # Keep malformed raster decoders and large HTTP headers within the child.
            import resource
            resource.setrlimit(resource.RLIMIT_AS, (384 * 1024**2, 384 * 1024**2))
        _worker(sys.stdin.buffer.read(16385).decode("utf-8"))
    except Exception:
        # A site's failure degrades only the optional preview. Never log target URLs.
        sys.exit(1)
