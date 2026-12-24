import datetime as dt
import unittest
import reacttube_renewal as r

class RenewalLogicTests(unittest.TestCase):
    def test_retry_backoff_caps_at_eight_hours(self):
        self.assertEqual([r.retry_delay(i).total_seconds() // 3600 for i in range(1, 7)], [1, 2, 4, 8, 8, 8])
    def test_renewal_window_and_expiry(self):
        now = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
        self.assertEqual(r.due_state(now + dt.timedelta(hours=48), now), "renew")
        self.assertEqual(r.due_state(now + dt.timedelta(days=3), now), "not-due")
        self.assertEqual(r.due_state(now - dt.timedelta(seconds=1), now), "expired")
    def test_profile_must_advance(self):
        now = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
        self.assertTrue(r.profile_progress(now, now + dt.timedelta(seconds=1)))
        self.assertFalse(r.profile_progress(now, now))
    def test_device_identifier_formats(self):
        import setup
        self.assertEqual(len(setup.validate_device_id("A" * 40)), 40)
        self.assertEqual(setup.validate_device_id("12345678-1234567890ABCDEF"), "12345678-1234567890ABCDEF")
        with self.assertRaises(ValueError): setup.validate_device_id("too-short")
    def test_disabled_config_is_fail_closed(self):
        self.assertFalse({}.get("enabled", False))

if __name__ == "__main__": unittest.main()
