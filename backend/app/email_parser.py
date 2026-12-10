from __future__ import annotations

import re
from email import policy
from email.message import Message
from email.parser import BytesParser
from email.utils import getaddresses
from html.parser import HTMLParser
from urllib.parse import urlsplit

MAX_EMAIL_BYTES = 5 * 1024 * 1024
URL_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)
TRAILING_URL_PUNCTUATION = ".,;:!?)]}"
AUTH_RESULT_RE = re.compile(
    r"\b(spf|dkim|dmarc)\s*=\s*(pass|fail|softfail|neutral|none|temperror|permerror)\b",
    re.IGNORECASE,
)


class _VisibleHTML(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.links: list[str] = []
        self._hidden_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style", "head"}:
            self._hidden_depth += 1
        if self._hidden_depth:
            return
        if tag in {"br", "p", "div", "li", "tr", "h1", "h2", "h3"}:
            self.parts.append("\n")
        for name, value in attrs:
            if name.lower() == "href" and value:
                self.links.append(value.strip())

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style", "head"} and self._hidden_depth:
            self._hidden_depth -= 1
        elif not self._hidden_depth and tag in {"p", "div", "li", "tr"}:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._hidden_depth:
            self.parts.append(data)

    def text(self) -> str:
        return _clean_text("".join(self.parts))


def _clean_text(value: str) -> str:
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in value.replace("\x00", "").splitlines()]
    compact: list[str] = []
    for line in lines:
        if line or (compact and compact[-1]):
            compact.append(line)
    return "\n".join(compact).strip()


def _decode_part(part: Message) -> str:
    try:
        value = part.get_content()
        if isinstance(value, bytes):
            return value.decode(part.get_content_charset() or "utf-8", errors="replace")
        return str(value)
    except (LookupError, UnicodeError, TypeError):
        payload = part.get_payload(decode=True) or b""
        return payload.decode(part.get_content_charset() or "utf-8", errors="replace")


def _email_address(header_value: str) -> tuple[str, str]:
    parsed = getaddresses([header_value])
    if not parsed:
        return "", ""
    name, address = parsed[0]
    return name.strip(), address.strip()


def _extract_body_and_attachments(
    message: Message,
) -> tuple[str, list[str], list[dict]]:
    plain_parts: list[str] = []
    html_parts: list[str] = []
    html_links: list[str] = []
    attachments: list[dict] = []
    parts = message.walk() if message.is_multipart() else [message]

    for part in parts:
        if part.is_multipart():
            continue
        filename = part.get_filename()
        disposition = part.get_content_disposition()
        content_type = part.get_content_type()
        payload = part.get_payload(decode=True) or b""
        if filename or disposition == "attachment":
            attachments.append(
                {
                    "filename": str(filename or "unnamed attachment")[:255],
                    "content_type": content_type[:120],
                    "size_bytes": len(payload),
                }
            )
            continue
        if content_type == "text/plain":
            plain_parts.append(_decode_part(part))
        elif content_type == "text/html":
            html = _VisibleHTML()
            html.feed(_decode_part(part))
            html.close()
            html_parts.append(html.text())
            html_links.extend(html.links)

    body = _clean_text("\n".join(plain_parts)) if plain_parts else _clean_text("\n".join(html_parts))
    return body[:100_000], html_links, attachments


def _extract_links(body: str, html_links: list[str]) -> list[dict]:
    found: dict[str, dict] = {}
    for raw_url in [*URL_RE.findall(body), *html_links]:
        value = raw_url.strip().rstrip(TRAILING_URL_PUNCTUATION)
        try:
            parsed = urlsplit(value)
            host = (parsed.hostname or "").lower()
            if parsed.scheme.lower() not in {"http", "https"} or not host:
                continue
        except ValueError:
            continue
        key = value.lower()
        found.setdefault(key, {"url": value[:2048], "host": host[:253]})
    return list(found.values())[:100]


def _findings(from_address: str, reply_to: str, return_path: str, auth_results: str) -> list[dict]:
    findings: list[dict] = []
    from_domain = from_address.rsplit("@", 1)[-1].lower() if "@" in from_address else ""
    reply_domain = reply_to.rsplit("@", 1)[-1].lower() if "@" in reply_to else ""
    if from_domain and reply_domain and from_domain != reply_domain:
        findings.append(
            {
                "code": "reply_to_domain_mismatch",
                "title": "From and Reply-To domains differ",
                "detail": f"{from_domain} and {reply_domain}",
                "source": "From and Reply-To headers",
                "kind": "review",
            }
        )
    return_domain = return_path.rsplit("@", 1)[-1].lower() if "@" in return_path else ""
    if from_domain and return_domain and from_domain != return_domain:
        findings.append(
            {
                "code": "return_path_domain_mismatch",
                "title": "From and Return-Path domains differ",
                "detail": f"{from_domain} and {return_domain}",
                "source": "From and Return-Path headers",
                "kind": "review",
            }
        )

    for match in AUTH_RESULT_RE.finditer(auth_results):
        method, result = match.group(1).lower(), match.group(2).lower()
        if result in {"fail", "softfail"}:
            findings.append(
                {
                    "code": f"{method}_{result}",
                    "title": f"{method.upper()} result recorded as {result}",
                    "detail": "This value was read from Authentication-Results and was not independently verified.",
                    "source": "Authentication-Results header",
                    "kind": "review",
                }
            )
    return findings


def parse_email(raw_email: bytes) -> dict:
    if not raw_email:
        raise ValueError("The uploaded file is empty.")
    if len(raw_email) > MAX_EMAIL_BYTES:
        raise ValueError("Email files must be 5 MB or smaller.")
    try:
        message = BytesParser(policy=policy.default).parsebytes(raw_email)
    except Exception as exc:
        raise ValueError("This file could not be parsed as an email message.") from exc
    if not message.items():
        raise ValueError("This file does not contain recognizable email headers.")

    from_header = str(message.get("From", ""))
    from_name, from_address = _email_address(from_header)
    _, reply_to = _email_address(str(message.get("Reply-To", "")))
    _, return_path = _email_address(str(message.get("Return-Path", "")))
    auth_results = "\n".join(str(value) for value in message.get_all("Authentication-Results", []))
    body, html_links, attachments = _extract_body_and_attachments(message)
    links = _extract_links(body, html_links)

    return {
        "subject": str(message.get("Subject", "")).strip()[:998] or "(no subject)",
        "from_name": from_name[:255],
        "from_address": from_address[:320],
        "reply_to": reply_to[:512],
        "return_path": return_path[:512],
        "email_date": str(message.get("Date", ""))[:255],
        "authentication_results": auth_results[:4000],
        "body_text": body,
        "links": links,
        "attachments": attachments[:100],
        "findings": _findings(from_address, reply_to, return_path, auth_results),
    }
