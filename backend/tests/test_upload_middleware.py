import anyio

from app.main import UploadLimitMiddleware


def test_chunked_upload_is_rejected_after_the_total_body_limit():
    sent = []
    chunks = iter(
        [
            {"type": "http.request", "body": b"x" * (128 * 1024), "more_body": True},
            {"type": "http.request", "body": b"12345", "more_body": False},
        ]
    )

    async def downstream(_scope, receive, send):
        while True:
            message = await receive()
            if message["type"] == "http.request" and not message.get("more_body", False):
                break
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    async def receive():
        return next(chunks)

    async def send(message):
        sent.append(message)

    anyio.run(
        UploadLimitMiddleware(downstream, limit=4),
        {"type": "http", "method": "POST", "path": "/api/reports", "headers": []},
        receive,
        send,
    )

    assert sent[0]["status"] == 413
    assert b"5 MB or smaller" in sent[1]["body"]
