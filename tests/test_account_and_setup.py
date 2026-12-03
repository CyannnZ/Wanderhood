import json
import os
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from serve import Application, Handler


class ExplorerTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {
            "CATALOG_DB": str(Path(folder) / "absent.sqlite"),
            "PERSONAL_DB": str(Path(folder) / "personal.sqlite"),
        }, clear=True))
        self.server = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        self.server.application = Application(self.server.server_port)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02})
        self.thread.start()
        self.addCleanup(self.thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, endpoint, body=None, cookies=None, method=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            headers = {"Content-Type": "application/json", "Cookie": "; ".join(
                f"{name}={value}" for name, value in (cookies or {}).items())}
            connection.request(method or ("GET" if body is None else "POST"), "/api/v1/" + endpoint,
                               json.dumps(body) if body is not None else None, headers)
            response = connection.getresponse()
            jar = SimpleCookie()
            for header in response.headers.get_all("Set-Cookie") or []:
                jar.load(header)
            return response.status, json.load(response), {k: v.value for k, v in jar.items()}
        finally:
            connection.close()

    def test_fresh_checkout_opens_sample_and_respects_explicit_sqlite(self):
        self.assertEqual(self.request("config")[1]["placeSource"], "sample")
        self.assertEqual(len(self.request("map/markers")[1]), 4)
        os.environ["PLACE_SOURCE"] = "sqlite"
        self.server.application = Application(self.server.server_port)
        self.assertEqual(self.request("map/markers")[1], [])

    def test_logout_revokes_only_that_login_and_password_change_revokes_all(self):
        form = {"name": "Test", "email": "test@example.org", "password": "first"}
        status, _, first = self.request("auth/signup", form)
        self.assertEqual(status, 201)
        status, _, second = self.request("auth/login", form)
        self.assertEqual(status, 200)
        status, _, cleared = self.request("auth/logout", {}, {"wanderhood_session": first["wanderhood_session"]})
        self.assertEqual(status, 200)
        self.assertEqual(cleared, {"wanderhood_session": "", "wanderhood_recovery": ""})
        changed = dict(form, password="second")
        self.assertEqual(self.request("auth/reset", changed, first)[0], 403)
        self.assertEqual(self.request("me", cookies=first)[0], 401)
        self.assertEqual(self.request("me", cookies=second)[0], 200)
        self.assertEqual(self.request("auth/reset", changed, {"wanderhood_recovery": second["wanderhood_recovery"]})[0], 200)
        self.assertEqual(self.request("me", cookies=second)[0], 401)
        self.assertEqual(self.request("auth/login", changed)[0], 200)

    def test_edit_trip_in_place_and_keep_memories_private(self):
        form = {"name": "Trip editor", "email": "owner@example.org", "password": "first"}
        _, _, owner = self.request("auth/signup", form)
        _, _, other = self.request("auth/signup", dict(form, email="other@example.org"))
        ids = [p["id"] for p in self.request("map/markers")[1]]
        trip = {"id": "weekend", "name": "Weekend", "stops": ids[:2]}
        self.assertLess(self.request("me/trips", trip, owner)[0], 300)
        revised = dict(trip, stops=[ids[2], ids[1]], orderConfirmed=True)
        self.assertEqual(self.request("me/trips", revised, owner)[0], 409)
        self.assertEqual(self.request("me/trips/weekend", revised, other, "PUT")[0], 404)
        status, notebook, _ = self.request("me/trips/weekend", revised, owner, "PUT")
        self.assertEqual(status, 200)
        self.assertEqual(len(notebook["trips"]), 1)
        saved = self.request("me/trips/weekend", cookies=owner)[1]
        self.assertTrue(saved["orderConfirmed"])
        self.assertEqual((saved["id"], saved["stops"]), ("weekend", revised["stops"]))
        self.assertEqual({m["place"] for m in notebook["memories"]}, set(ids[:3]))
