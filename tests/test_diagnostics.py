import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock

from archive import body_stats, config, open_cache, review, save_manifest
from archive.google import FOLDER, inventory_drive, inventory_mail, mail_record, scan


class Diagnostics(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.db = open_cache(self.directory/"cache.sqlite")
        self.addCleanup(self.db.close)
        self.cfg = dict(config(), watched=["WATCH@example.org"])
        for role in ("source", "documents", "attachments"):
            info = dict(email=self.cfg[role], root=self.cfg.get(role+"_root"))
            self.db.execute("INSERT INTO accounts VALUES (?,?)", (role, json.dumps(info)))

    def message(self, mid, thread, sent=False, header="To", address="Other <other@example.org>"):
        return mail_record(dict(id=mid, threadId=thread, internalDate="100", labelIds=["SENT"] if sent else [],
            payload=dict(mimeType="multipart/mixed", headers=[dict(name=header,value=address)], parts=[
                dict(mimeType="text/plain",body=dict(size=8)),
                dict(mimeType="image/png",partId="2",filename="logo.png",body=dict(size=11),
                     headers=[dict(name="Content-ID",value="<logo>")])
            ])))

    def test_offline_selection_and_manifest(self):
        records = [self.message("1","a",True),self.message("2","a"),
                   self.message("3","b",header="Bcc",address="watch@example.org"),
                   self.message("4","c",address="unwatch@example.org")]
        scan(self.db,"mail","",lambda _: (records,None),False)
        scan(self.db,"drive:owned","",lambda _: ([],None),False)
        result = review(self.db,self.cfg)
        self.assertEqual(result["stats"]["messages"],3)
        self.assertEqual(result["stats"]["inline"],3)
        self.assertEqual(result["stats"]["attachment_bytes"],33)
        self.assertEqual(result["contacts"], {"other@example.org":"Other"})
        self.assertEqual(result["threads"]["b"],["bcc: watch@example.org"])
        self.assertEqual(result["attachments"][0]["path"][1],"Sent by me")
        path = save_manifest(result,self.cfg,self.directory)
        self.assertEqual(path,save_manifest(review(self.db,self.cfg),self.cfg,self.directory))
        self.assertEqual(review(self.db,dict(self.cfg,watched=[]))["stats"]["messages"],2)
        self.db.execute("INSERT INTO bodies VALUES ('1','abc')")
        self.assertEqual(body_stats(self.db,result)["estimated_body_bytes"],9)
        with self.assertRaises(ValueError):
            save_manifest(review(self.db,dict(self.cfg,shared_folders=["unknown"])),self.cfg,self.directory)

    def test_resume_at_last_completed_page(self):
        def interrupted(cursor):
            if cursor == "second":
                raise TimeoutError()
            return [dict(id="one")], "second"
        with self.assertRaises(TimeoutError):
            scan(self.db,"test","first",interrupted,False)
        def finish(cursor):
            self.assertEqual(cursor,"second")
            return [dict(id="two")],None
        scan(self.db,"test","first",finish,False)
        scan(self.db,"test","first",lambda _: self.fail("completed scan repeated"),False)
        self.assertEqual(self.db.execute("SELECT count(*) FROM items").fetchone()[0],2)

    def test_drive_inventory_routes_shared_folder_and_skips_other_files(self):
        service = MagicMock()
        files = service.files.return_value
        files.get.return_value.execute.return_value = dict(
            name="Research", mimeType=FOLDER, driveId="team")
        files.list.return_value.execute.side_effect = [
            {"files": [{"id":"own","name":"Slides","mimeType":"application/vnd.google-apps.presentation"}]},
            {"files": [{"id":"child","name":"Subfolder","mimeType":FOLDER}]},
            {"files": [{"id":"pdf","name":"Paper.pdf","mimeType":"application/pdf"},
                       {"id":"zip","name":"data.zip","mimeType":"application/zip"}]},
        ]
        cfg = dict(self.cfg, shared_folders=["shared"])
        inventory_drive(self.db, service, cfg)
        docs = review(self.db, cfg)["documents"]
        self.assertEqual([d["path"] for d in docs], [["Slides"],["Research","Subfolder","Paper.pdf"]])
        self.assertEqual(files.list.call_args.kwargs["driveId"], "team")
        self.assertEqual(len(review(self.db, self.cfg)["documents"]),1)

    def test_mail_refresh_reuses_cached_mime_metadata(self):
        service = MagicMock()
        api = service.users.return_value.messages.return_value
        api.list.return_value.execute.return_value = {"messages":[{"id":"one"}]}
        api.get.return_value.execute.return_value = dict(
            id="one", threadId="thread", internalDate="100", labelIds=["SENT"],
            payload=dict(mimeType="text/plain",body=dict(size=20)))
        inventory_mail(self.db,service)
        inventory_mail(self.db,service,refresh=True)
        self.assertEqual(api.get.call_count,2)
        self.assertEqual([call.kwargs["format"] for call in api.get.call_args_list],
                         ["metadata", "full"])
        self.assertNotIn("body(data",api.get.call_args.kwargs["fields"])
        self.assertEqual(review(self.db,self.cfg)["stats"]["mime_text_bytes"],20)

    def test_unselected_conversation_only_fetches_headers(self):
        service = MagicMock()
        api = service.users.return_value.messages.return_value
        api.list.return_value.execute.return_value = {"messages":[{"id":"one"}]}
        api.get.return_value.execute.return_value = dict(
            id="one", threadId="thread", internalDate="100",
            payload=dict(headers=[dict(name="From",value="other@example.org")]))
        inventory_mail(self.db, service, cfg=self.cfg)
        self.assertEqual(api.get.call_args.kwargs["format"], "metadata")
        self.assertEqual(api.get.call_count, 1)
        self.assertEqual(review(self.db,self.cfg)["stats"]["messages"], 0)
