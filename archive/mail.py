"""Stage approved email text locally and import it into a migrated Postgres database."""
import argparse
import os
from datetime import datetime, timezone
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb
from googleapiclient.discovery import build

from . import items, open_cache
from .google import SCOPE, cache_bodies
from .transfer import CHECKSUMS, authorized, manifest


def stage(db, approved):
    cfg = approved["config"]
    creds, _ = authorized("source-mail", cfg["source"],
                          [SCOPE+"drive.metadata.readonly", SCOPE+"gmail.readonly"])
    gmail = build("gmail", "v1", credentials=creds)
    ids = [m["id"] for m in approved["diagnostics"]["messages"]]
    for start in range(0, len(ids), 25):
        cache_bodies(db, gmail, ids[start:start+25], preserve_html=True)
        print(f"Mail text: {min(start+25,len(ids))}/{len(ids)} checked", flush=True)


def publish(db, approved, url):
    report = approved["diagnostics"]
    bodies = dict(db.execute("SELECT id,text FROM bodies"))
    if any(m["id"] not in bodies for m in report["messages"]):
        raise ValueError("Stage every selected message before importing.")
    cfg = approved["config"]
    copies = {c["id"]:c for c in items(db,"document_copies")
              if c["status"] == "verified" and c["root"] == cfg["documents_root"]
              and c["account"].casefold() == cfg["documents"].casefold()}
    transfers = {(a["message"],a["part_id"]):a for a in items(db,"attachment_transfers")
                 if a["status"]=="verified" and a["root"]==cfg.get("attachments_root")
                 and a.get("account")==cfg.get("attachments")}
    links = {}
    for link in items(db,"mail_drive_links"):
        links.setdefault(link["message"],[]).append(link)
    with psycopg.connect(url) as conn, conn.cursor() as cur:
        cur.executemany("INSERT INTO archive.threads VALUES (%s,%s) ON CONFLICT(id) DO UPDATE SET reasons=excluded.reasons",
                        [(key,Jsonb(value)) for key,value in report["threads"].items()])
        for m in report["messages"]:
            parts = m["attachments"]
            cur.execute("""
                INSERT INTO archive.messages (id,thread_id,received_at,subject,sender,recipients,
                  participants,body,attachment_names,attachment_types,has_attachment)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT(id) DO UPDATE SET thread_id=excluded.thread_id, received_at=excluded.received_at,
                  subject=excluded.subject, sender=excluded.sender, recipients=excluded.recipients,
                  participants=excluded.participants, body=excluded.body, attachment_names=excluded.attachment_names,
                  attachment_types=excluded.attachment_types, has_attachment=excluded.has_attachment
                """, (m["id"],m["thread"],datetime.fromtimestamp(m["date"]/1000,timezone.utc),m["subject"],
                      next((address for role,_,address in m["people"] if role=="from"),""),
                      [address for role,_,address in m["people"] if role!="from"], Jsonb(m["people"]),
                      bodies[m["id"]].replace("\x00",""),[p["name"] for p in parts],
                      sorted({p["mime"] for p in parts}),any(not p["inline"] for p in parts)))
            cur.execute("DELETE FROM archive.attachment_occurrences WHERE message_id=%s", (m["id"],))
            for part in parts:
                target = transfers.get((m["id"],part["id"]),{})
                cur.execute("""
                    INSERT INTO archive.attachment_occurrences
                    (message_id,part_id,filename,mime_type,inline,byte_size,drive_id,drive_account)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
                    """,(m["id"],part["id"],part["name"],part["mime"],part["inline"],part["bytes"],
                         target.get("drive_id"),target.get("drive")))
            cur.execute("DELETE FROM archive.message_drive_links WHERE message_id=%s",(m["id"],))
            cur.executemany("INSERT INTO archive.message_drive_links VALUES (%s,%s,%s,%s)",
                            [(m["id"],link["source_url"],link["source_id"],link["drive_id"])
                             for link in links.get(m["id"],[])])
        cur.executemany("""
            INSERT INTO archive.contacts VALUES (%s,%s) ON CONFLICT(email) DO UPDATE SET name=excluded.name
            """, list(report["contacts"].items()))
        for d in report["documents"]:
            dest = copies.get(d["id"], {}).get("destination", {})
            cur.execute("""
                INSERT INTO archive.documents VALUES (%s,%s,%s,%s,%s,%s,%s)
                ON CONFLICT(id) DO UPDATE SET drive_id=excluded.drive_id,title=excluded.title,path=excluded.path,
                    mime_type=excluded.mime_type,modified_at=excluded.modified_at,checksums=excluded.checksums
                """, (d["id"],dest.get("id"),d["name"],d["path"],d["mimeType"],d.get("modifiedTime"),
                      Jsonb({k:dest[k] for k in CHECKSUMS if k in dest})))
    print(f"Imported {len(report['messages']):,} emails and {len(report['documents']):,} document records.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("stage","publish"))
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    approved = manifest(args.manifest)
    db = open_cache()
    if args.action == "stage":
        stage(db, approved)
    else:
        publish(db, approved, os.environ["ARCHIVE_IMPORT_DATABASE_URL"])


if __name__ == "__main__":
    main()
