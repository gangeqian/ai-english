import os
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi.testclient import TestClient

import app as service

OFFER = b"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
URL = "/api/realtime/sdp"


class BackendTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {"DASHSCOPE_API_KEY": "private-key",
            "DASHSCOPE_WORKSPACE_ID": "test-space", "MAX_SESSION_SECONDS": "660"}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        service.attempts.clear()
        self.client = TestClient(service.app, base_url="http://localhost", client=("127.0.0.1", 5050))

    def exchange(self, body=OFFER, **headers):
        return self.client.post(URL, content=body, headers={"Content-Type": "application/sdp", **headers})

    def test_health_and_config(self):
        self.assertEqual(self.client.get("/health").json(), {"status": "ok"})
        result = self.client.get("/api/config")
        self.assertTrue(result.json()["configured"])
        self.assertEqual(result.json()["maxSeconds"], 660)
        self.assertNotIn("private-key", result.text)
        self.assertEqual(result.json()["version"], service.version)
        for path in ("/", "/index.html"):
            page = self.client.get(path)
            self.assertEqual(page.status_code, 200)
            self.assertIn(f"版本 v{service.version}", page.text)
            self.assertIn(f"/app.js?v={service.version}", page.text)

    def test_forward_bytes(self):
        with patch.object(service, "forward_offer", AsyncMock(return_value=httpx.Response(200, content=OFFER))) as mock:
            result = self.exchange()
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.content, OFFER)
        mock.assert_awaited_once_with("test-space.cn-beijing.maas.aliyuncs.com", "private-key", OFFER)

    def test_upstream_error_and_timeout(self):
        for answer, status in [(httpx.Response(401, text="private-key"), 502), (httpx.ReadTimeout("timeout"), 504)]:
            with self.subTest(status=status):
                mock = AsyncMock(side_effect=answer) if isinstance(answer, Exception) else AsyncMock(return_value=answer)
                with patch.object(service, "forward_offer", mock):
                    result = self.exchange()
                self.assertEqual(result.status_code, status)
                self.assertNotIn("private-key", result.text)

    def test_missing_credentials_and_invalid_host(self):
        with patch.dict(os.environ, {"DASHSCOPE_API_KEY": ""}):
            self.assertEqual(self.exchange().status_code, 503)
        with patch.dict(os.environ, {"DASHSCOPE_API_HOST": "invalid.example"}):
            self.assertEqual(self.exchange().status_code, 503)

    def test_validation(self):
        self.assertEqual(self.exchange(b"junk").status_code, 400)
        self.assertEqual(self.exchange(b"x" * 65537).status_code, 413)
        self.assertEqual(self.exchange(**{"Content-Type": "text/plain"}).status_code, 415)

    def test_access_controls(self):
        self.assertEqual(self.exchange(**{"Sec-Fetch-Site": "cross-site"}).status_code, 403)
        external = TestClient(service.app)
        self.assertEqual(external.post(URL, content=OFFER).status_code, 403)
        with patch.dict(os.environ, {"APP_ACCESS_TOKEN": "access"}):
            self.assertEqual(self.exchange().status_code, 401)
            self.assertNotIn('"access"', self.client.get("/api/config").text)

    def test_rate_limit(self):
        for _ in range(15):
            self.assertEqual(self.exchange(b"junk").status_code, 400)
        self.assertEqual(self.exchange().status_code, 429)
