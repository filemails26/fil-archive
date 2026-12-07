"""Reconcile mail files with Drive A, upload new bytes to Drive B and review links."""
import argparse
import base64
import csv
import hashlib
import re
from html import unescape
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qs, urlsplit

from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaInMemoryUpload

from . import PRIVATE, items, open_cache
from .google import FOLDER, SCOPE, gmail_read, put
from .transfer import CHECKSUMS, FIELDS, archive_key, authorized, find_copy, manifest

URL = re.compile(r'https://(?:docs|drive)\.google\.com/[^\s<>"\']+', re.I)
ID = re.compile(r"[A-Za-z0-9_-]{10,}")
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp",
                    ".tif", ".tiff", ".heic", ".heif", ".avif", ".ico", ".jfif"}


def is_image(part):
    return (part["mime"].lower().startswith("image/") or
            PurePosixPath(part["name"]).suffix.lower() in IMAGE_EXTENSIONS)


def drive_links(text):
    links = {}
    for match in URL.finditer(unescape(text)):
        url = match.group().rstrip(".,);]")
        parsed = urlsplit(url)
        segments = parsed.path.split("/")
        file_id = next((segments[index+1] for index, name in enumerate(segments[:-1])
                        if name in {"d", "folders"}), None)
        if not file_id and parsed.hostname == "drive.google.com":
            file_id = parse_qs(parsed.query).get("id", [None])[0]
        if file_id and ID.fullmatch(file_id):
            links[url] = file_id
    return links


def verified_copies(db, cfg):
    return [row for row in items(db, "document_copies") if row["status"] == "verified"
            and row["root"] == cfg["documents_root"]
            and row["account"].casefold() == cfg["documents"].casefold()]


def live_file(files, file_id):
    try:
        result = files.get(fileId=file_id, fields=FIELDS, supportsAllDrives=True).execute(num_retries=4)
    except HttpError as error:
        if error.resp.status in (403, 404):
            return None
        raise
    return None if result.get("trashed") or not result.get("ownedByMe") else result


def reconcile_links(db, approved, copies):
    lookup = {row["id"]: row["destination"]["id"] for row in copies}
    lookup.update({file_id:file_id for file_id in list(lookup.values())})
    plain = dict(db.execute("SELECT id,text FROM bodies"))
    html = dict(db.execute("SELECT id,text FROM body_html"))
    messages = approved["diagnostics"]["messages"]
    if any(m["id"] not in plain or m["id"] not in html for m in messages):
        raise ValueError("Run archive.mail stage first so all selected bodies and HTML are available.")
    unresolved = []
    with db:
        db.execute("DELETE FROM items WHERE collection='mail_drive_links'")
        for message in messages:
            mid = message["id"]
            for url, file_id in drive_links(plain[mid] + "\n" + html[mid]).items():
                destination = lookup.get(file_id)
                entry = dict(id=archive_key(mid,url),message=mid,subject=message["subject"],
                             source_url=url,source_id=file_id,drive_id=destination,
                             status="linked" if destination else "quarantined")
                put(db,"mail_drive_links",entry)
                if not destination:
                    unresolved.append(entry)
    path = PRIVATE / "quarantined-drive-links.csv"
    with path.open("w",newline="",encoding="utf-8-sig") as stream:
        writer = csv.writer(stream)
        writer.writerow(["message_id","subject","source_drive_id","source_url"])
        for row in unresolved:
            fields = [row[k] for k in ("message","subject","source_id","source_url")]
            writer.writerow(["'"+v if v.lstrip().startswith(("=","+","-","@")) else v for v in fields])
    print(f"Quarantined {len(unresolved):,} link occurrences in {path}.",flush=True)


def attachment_bytes(api, message_id, part, payloads):
    if part.get("attachment_id"):
        body = gmail_read(api.attachments().get(userId="me",messageId=message_id,id=part["attachment_id"]))
    else:
        if message_id not in payloads:
            payloads.clear()
            message = gmail_read(api.get(userId="me",id=message_id,format="full"))
            root = message["payload"]
            stack = [root]
            payloads[message_id] = {}
            while stack:
                node = stack.pop()
                payloads[message_id][node.get("partId","")] = node.get("body",{})
                stack.extend(node.get("parts",[]))
        body = payloads[message_id][part["id"]]
    encoded = body.get("data","")
    data = base64.urlsafe_b64decode(encoded + "="*(-len(encoded)%4))
    if len(data) != part["bytes"]:
        raise ValueError("Attachment size differs from diagnostic metadata.")
    return data


def ensure_folder(files,parent,name):
    key = archive_key("mail-folder",parent,name)
    existing = find_copy(files,parent,key)
    if existing and (existing["mimeType"] != FOLDER or not existing.get("ownedByMe")):
        raise ValueError("Existing attachment folder could not be verified.")
    return (existing or files.create(body=dict(name=name,mimeType=FOLDER,parents=[parent],
                    appProperties={"archiveKey":key}),fields=FIELDS).execute())["id"]


def transfer(db, approved):
    cfg = approved["config"]
    staged = {mid for (mid,) in db.execute("SELECT id FROM bodies INTERSECT SELECT id FROM body_html")}
    if any(m["id"] not in staged for m in approved["diagnostics"]["messages"]):
        raise ValueError("Stage all selected mail before applying attachment transfers.")
    _, a = authorized("documents",cfg["documents"],[SCOPE+"drive"])
    _, b = authorized("attachments",cfg["attachments"],[SCOPE+"drive"])
    credentials, _ = authorized("source-mail",cfg["source"],
                                  [SCOPE+"drive.metadata.readonly",SCOPE+"gmail.readonly"])
    api = build("gmail","v1",credentials=credentials).users().messages()
    files = b.files()
    root = cfg["attachments_root"]
    folder = live_file(files,root)
    if not folder or folder["mimeType"] != FOLDER:
        raise ValueError("Account B must own the configured attachment folder.")
    hashes = {}
    copies = []
    for row in verified_copies(db,cfg):
        if current := live_file(a.files(),row["destination"]["id"]):
            copies.append(dict(row,destination=current))
            for field in CHECKSUMS:
                if value := current.get(field):
                    hashes.setdefault((field,value),("A",current["id"]))
    by_id = {key:row["destination"]["id"] for row in copies
             for key in (row["id"],row["destination"]["id"])}
    previous = {r["id"]:r for r in items(db,"attachment_transfers")
                if r.get("status")=="verified" and r["root"]==root
                and r.get("account")==cfg["attachments"]}
    checked = {}
    for prior in previous.values():
        target = (prior["drive"],prior["drive_id"])
        if target not in checked:
            checked[target] = live_file(a.files() if target[0]=="A" else files,target[1])
        if checked[target]:
            for field,value in prior.get("hashes",{}).items():
                if checked[target].get(field)==value:
                    hashes.setdefault((field,value),target)
    all_parts = approved["diagnostics"]["attachments"]
    parts = [part for part in all_parts if not is_image(part)]
    print(f"Attachments: {len(parts):,} to check, "
          f"{len(all_parts) - len(parts):,} images skipped.", flush=True)
    payloads = {}
    folders = {}
    failures = 0
    for number,part in enumerate(parts,1):
        mid = part["message"]
        key = archive_key(mid,part["id"])
        row = dict(id=key,message=mid,part_id=part["id"],filename=part["name"],
                   root=root,account=cfg["attachments"],status="pending")
        if not previous.get(key):
            with db:
                put(db,"attachment_transfers",row)
        try:
            prior = previous.get(key)
            owned_id = by_id.get(part.get("drive_id"))
            if owned_id:
                row.update(drive="A",drive_id=owned_id,action="reused-id")
            elif prior:
                target = (prior["drive"],prior["drive_id"])
                if target not in checked:
                    checked[target] = live_file(a.files() if target[0]=="A" else files,target[1])
                current = checked[target]
                sums = prior.get("hashes",{})
                if current and (not sums or any(current.get(f)==v for f,v in sums.items())):
                    row.update(drive=target[0],drive_id=target[1],action="reused-ledger",
                               hashes=prior.get("hashes",{}))
            if not row.get("drive_id"):
                data = attachment_bytes(api,mid,part,payloads)
                sums = dict(sha256Checksum=hashlib.sha256(data).hexdigest(),
                            sha1Checksum=hashlib.sha1(data).hexdigest(),
                            md5Checksum=hashlib.md5(data,usedforsecurity=False).hexdigest())
                row["hashes"] = sums
                existing = next((hashes[field,value] for field,value in sums.items()
                                 if (field,value) in hashes),None)
                if existing:
                    row.update(drive=existing[0],drive_id=existing[1],action="reused-hash")
                else:
                    parent = root
                    for name in part["path"][:-1]:
                        folder_key = (parent,name)
                        if folder_key not in folders:
                            folders[folder_key] = ensure_folder(files,parent,name)
                        parent = folders[folder_key]
                    stamp = archive_key("mail-bytes",root,sums["sha256Checksum"])
                    uploaded = find_copy(files,parent,stamp)
                    action = "recovered-upload" if uploaded else "uploaded"
                    if not uploaded:
                        upload = MediaInMemoryUpload(data,mimetype=part["mime"],resumable=True)
                        uploaded = files.create(body=dict(name=part["name"],parents=[parent],
                            appProperties={"archiveKey":stamp}),media_body=upload,fields=FIELDS).execute()
                    if (not uploaded.get("ownedByMe") or uploaded.get("parents") != [parent]
                        or not any(uploaded.get(f)==sums[f] for f in CHECKSUMS)
                        or any(uploaded.get(f) and uploaded[f]!=sums[f] for f in CHECKSUMS)):
                        raise ValueError("Upload could not be verified by ownership, folder and checksum.")
                    row.update(drive="B",drive_id=uploaded["id"],action=action)
                for field,value in sums.items():
                    hashes.setdefault((field,value),(row["drive"],row["drive_id"]))
            for field,value in row.get("hashes",{}).items():
                hashes.setdefault((field,value),(row["drive"],row["drive_id"]))
            row["status"] = "verified"
        except (HttpError,ValueError,KeyError,OSError) as error:
            row.update(status="error",error=str(error))
            failures += 1
        with db:
            put(db,"attachment_transfers",row)
        if number%25 == 0 or number == len(parts):
            print(f"Attachments: {number:,}/{len(parts):,} processed, {failures:,} errors.",flush=True)
    reconcile_links(db,approved,copies)
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest",type=Path)
    parser.add_argument("--apply",action="store_true",help="Verify Drive copies and upload unmatched attachments.")
    args = parser.parse_args()
    approved = manifest(args.manifest)
    db = open_cache()
    if args.apply:
        if transfer(db,approved):
            raise SystemExit("Some attachment transfers failed. See the SQLite attachment_transfers ledger.")
    else:
        print("Offline link review uses the last verified Drive copy records.")
        reconcile_links(db,approved,verified_copies(db,approved["config"]))


if __name__ == "__main__":
    main()
