import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "places_proxy"))

from nyc_leisure_proxy import (  # noqa: E402
    BASELINE_TYPES, EXTRA_TYPES, MIDTOWN, NoRedirects, PlacesProxy, ProxyError, count_city, lookup_place, main, proxy_error_hint, smoke_test,
)


class PlacesProxyTest(unittest.TestCase):
    def setUp(self):
        self.proxy = PlacesProxy("test-secret&encoding")
        self.proxy.opener = Mock()

    def set_responses(self, *responses):
        self.proxy.opener.open.side_effect = [io.BytesIO(json.dumps(r).encode()) for r in responses]

    def test_localized_provider_errors_keep_their_english_classifications(self):
        for message, expected in [
            ("\u8bf7\u6c42\u9891\u7387\u8fc7\u9ad8", "rate limit"),
            ("\u4f59\u989d\u4e0d\u8db3", "quota or balance"),
            ("\u5361\u53f7\u5df2\u8fc7\u671f", "key, endpoint permission or billing"),
        ]:
            with self.subTest(expected=expected):
                self.assertEqual(proxy_error_hint(io.BytesIO(message.encode())), expected)

    def test_count_preserves_original_scope_and_sends_proxy_key_in_query(self):
        self.set_responses({"count": "7141"}, {"count": 7293})
        result = count_city(self.proxy, expanded=True)
        self.assertEqual(result["difference"], 0)
        self.assertEqual(result["differenceFromBaseline"], 152)
        original, expanded = [call.args[0] for call in self.proxy.opener.open.call_args_list]
        self.assertEqual(urlsplit(original.full_url).path, "/v1:computeInsights")
        self.assertEqual(parse_qs(urlsplit(original.full_url).query), {"key": [self.proxy.key]})
        self.assertEqual(json.loads(original.data), {
            "insights": ["INSIGHT_COUNT"],
            "filter": {
                "locationFilter": {"region": {"place": "places/ChIJOwg_06VPwokRYv534QaPC8g"}},
                "typeFilter": {"includedPrimaryTypes": list(BASELINE_TYPES)},
                "ratingFilter": {"minRating": 3.5},
                "operatingStatus": ["OPERATING_STATUS_OPERATIONAL"],
            },
        })
        self.assertEqual(len(BASELINE_TYPES), 29)
        self.assertEqual(json.loads(expanded.data)["filter"]["typeFilter"]["includedPrimaryTypes"],
                         list(BASELINE_TYPES + EXTRA_TYPES))

    def test_catalog_field_fallback_still_requires_an_exact_match(self):
        with patch.object(self.proxy, "request", side_effect=[
            ProxyError("Field unavailable", status=400), {"id":"another", "displayName":{"text":"Garden"}},
        ]) as request:
            with self.assertRaises(ProxyError) as error:
                self.proxy.details("garden", extra_fields="location")
            self.assertEqual(error.exception.status, 422)
            self.assertIn("rating", request.call_args.kwargs["mask"])
            self.assertNotIn("editorialSummary", request.call_args.kwargs["mask"])

    def test_run_without_arguments_asks_for_key_and_runs_smoke(self):
        with (
            patch.object(sys, "argv", ["nyc_leisure_proxy.py"]),
            patch.object(sys, "stdout", new_callable=io.StringIO) as output,
            patch("nyc_leisure_proxy.getpass.getpass", return_value=self.proxy.key) as prompt,
            patch("nyc_leisure_proxy.PlacesProxy", return_value=self.proxy) as client,
            patch("nyc_leisure_proxy.count_city", return_value={"count": 7141}) as count,
            patch("nyc_leisure_proxy.smoke_test", return_value={"nearbySearchReturnedPlaceId": True}) as smoke,
        ):
            main()
        prompt.assert_called_once_with("Google Maps proxy key (card number): ")
        client.assert_called_once_with(self.proxy.key)
        count.assert_called_once_with(self.proxy, expanded=False)
        smoke.assert_called_once_with(self.proxy)
        self.assertNotIn(self.proxy.key, output.getvalue())

    def test_sample_rejects_duplicate_or_missing_ids(self):
        for payload in (
            {"count": "2", "placeInsights": [{"place": "places/A"}, {"place": "places/A"}]},
            {"count": "101"},
        ):
            with self.subTest(payload=payload):
                self.set_responses(payload)
                with self.assertRaises(ProxyError):
                    self.proxy.insights(MIDTOWN, with_ids=True)

    def test_smoke_fails_if_details_no_longer_match_the_query(self):
        client = Mock()
        client.insights.return_value = (1, ["A"])
        for rating, status in [(3.4, "OPERATIONAL"), (4.0, "CLOSED_TEMPORARILY")]:
            client.details.return_value = {"id": "A", "rating": rating, "businessStatus": status}
            with self.subTest(rating=rating), patch.object(sys, "stdout", io.StringIO()):
                with self.assertRaisesRegex(ProxyError, "rating or operating-status"):
                    smoke_test(client)
            client.photo.assert_not_called()

    def test_lookup_falls_back_to_full_address_and_keeps_photo_author(self):
        self.set_responses({
            "id": "A", "displayName": {"text": "Test Park"}, "formattedAddress": "Test Ave",
            "photos": [{"name": "places/A/photos/One", "authorAttributions": [{"displayName": "Author"}]}],
        }, {"photoUri": "https://example.com/photo.jpg"})
        result = lookup_place(self.proxy, "A", True)
        self.assertEqual(result["shortAddress"], "Test Ave")
        self.assertIsNone(result["editorialSummary"])
        self.assertEqual(result["photos"], [{"slot": 1, "uri": "https://example.com/photo.jpg",
                                             "authorAttributions": [{"displayName": "Author"}]}])

    def test_failed_requests_and_redirects_do_not_disclose_key(self):
        self.proxy.opener.open.side_effect = HTTPError(
            f"https://example.com/?key={self.proxy.key}", 403, self.proxy.key, {}, None)
        with self.assertRaises(ProxyError) as failure:
            count_city(self.proxy)
        self.assertEqual(str(failure.exception), "/v1:computeInsights: HTTP 403")
        self.assertIsNone(NoRedirects().redirect_request(None, None, 302, "", {}, "https://example.com"))

    def test_provider_rate_limit_keeps_retry_delay_without_repeating_body(self):
        body = io.BytesIO(b'{"error":{"status":"RESOURCE_EXHAUSTED","reason":"RATE_LIMIT_EXCEEDED","token":"secret"}}')
        self.proxy.opener.open.side_effect = HTTPError(
            "https://example.com", 400, "Bad Request", {"Retry-After": "45"}, body)
        with self.assertRaises(ProxyError) as failure:
            self.proxy.details("A")
        self.assertEqual(failure.exception.hint, "rate limit")
        self.assertEqual(failure.exception.retry_after, 45)
        self.assertNotIn("secret", str(failure.exception))

    def test_place_alias_mismatch_is_classified_as_a_record_error(self):
        self.set_responses({"id":"Canonical", "displayName":{"text":"Example Park"}})
        with self.assertRaises(ProxyError) as failure:
            self.proxy.details("Old")
        self.assertEqual(failure.exception.status, 422)

    def test_photo_lookup_only_requests_id_and_photo_references(self):
        result = {"id": "A", "photos": [{"name": "places/A/photos/One"}]}
        self.set_responses(result)
        self.assertEqual(self.proxy.details("A", photos_only=True), result)
        request = self.proxy.opener.open.call_args.args[0]
        self.assertEqual(request.get_header("X-goog-fieldmask"), "id,photos")


if __name__ == "__main__":
    unittest.main()
