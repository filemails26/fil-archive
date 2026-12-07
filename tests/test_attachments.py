import base64
import unittest
from unittest.mock import MagicMock

from archive.attachments import attachment_bytes, drive_links


class AttachmentTests(unittest.TestCase):
    def test_links_in_html_and_plain_text(self):
        links = drive_links(
            '<a href="https://docs.google.com/spreadsheets/d/source123456/edit?x=1&amp;y=2">Sheet</a> '
            '(https://drive.google.com/open?id=source987654). https://example.com/?q=unknown'
        )
        self.assertEqual(set(links.values()), {"source123456", "source987654"})
        self.assertTrue(any("&y=2" in url for url in links))

    def test_inline_and_detached_bytes(self):
        api = MagicMock()
        data = base64.urlsafe_b64encode(b"abcde").decode().rstrip("=")
        api.attachments.return_value.get.return_value.execute.return_value = {"data":data}
        self.assertEqual(attachment_bytes(api,"m",{"attachment_id":"blob","bytes":5},{}),b"abcde")
        api.get.return_value.execute.return_value = {"payload":{"parts":[{"partId":"p","body":{"data":data}}]}}
        self.assertEqual(attachment_bytes(api,"m",{"id":"p","bytes":5},{}),b"abcde")
        with self.assertRaises(ValueError):
            attachment_bytes(api,"m",{"attachment_id":"blob","bytes":4},{})
