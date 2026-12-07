"""Read-only inventory. Network operations run only from explicitly enabled cells."""
import base64
import json
import random
import time
from email.message import Message
from email.utils import getaddresses
from html.parser import HTMLParser
from pathlib import PurePosixPath

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

from . import PRIVATE, config, review

SCOPE = "https://www.googleapis.com/auth/"
FOLDER = "application/vnd.google-apps.folder"
FILE_FIELDS = "id,name,mimeType,parents,size,modifiedTime,capabilities(canCopy,canShare),ownedByMe,trashed"
EXTENSIONS = set("pdf doc docx docm ppt pptx pptm pps ppsx xls xlsx xlsm xlsb".split())
NATIVE = {"application/vnd.google-apps." + x for x in ("document", "spreadsheet", "presentation")}
OFFICE = {"application/pdf", "application/msword", "application/vnd.ms-excel",
          "application/vnd.ms-powerpoint"}


def connect(db, cfg):
    if len({cfg[r].casefold() for r in ("source", "documents", "attachments")}) != 3:
        raise ValueError("Configure three distinct Google accounts.")
    services = {}
    for role in ("source", "documents", "attachments"):
        scopes = [SCOPE + "drive.metadata.readonly"]
        if role == "source":
            scopes.append(SCOPE + "gmail.readonly")
        token = PRIVATE / f"{role}-token.json"
        creds = Credentials.from_authorized_user_file(str(token), scopes) if token.exists() else None
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())
        if not creds or not creds.valid:
            flow = InstalledAppFlow.from_client_secrets_file(str(PRIVATE / "desktop.json"), scopes)
            creds = flow.run_local_server(port=0, login_hint=cfg[role], prompt="select_account consent")
        drive = build("drive", "v3", credentials=creds)
        about = drive.about().get(fields="user(emailAddress),storageQuota").execute(num_retries=4)
        email = about["user"]["emailAddress"]
        if email.casefold() != cfg[role].casefold():
            raise ValueError(f"Expected {cfg[role]} for {role}; signed in as {email}.")
        previous = db.execute("SELECT data FROM accounts WHERE role=?", (role,)).fetchone()
        if previous and json.loads(previous[0])["email"].casefold() != email.casefold():
            raise ValueError("Use a separate cache for a different account set.")
        info = dict(email=email, quota=about.get("storageQuota", {}))
        if role != "source":
            folder = drive.files().get(fileId=cfg[role+"_root"], fields=FILE_FIELDS).execute(num_retries=4)
            if folder["mimeType"] != FOLDER or folder.get("trashed") or not folder.get("ownedByMe"):
                raise ValueError(f"Select a folder owned by the {role} account.")
            info.update(root=cfg[role+"_root"], folder=folder["name"])
        else:
            services["drive"] = drive
            services["gmail"] = build("gmail", "v1", credentials=creds)
        token.write_text(creds.to_json())
        with db:
            db.execute("INSERT OR REPLACE INTO accounts VALUES (?,?)", (role, json.dumps(info)))
    return services


def put(db, collection, item):
    db.execute("INSERT OR REPLACE INTO items VALUES (?,?,?)",
               (collection, item["id"], json.dumps(item)))


def scan(db, key, initial, page, refresh):
    row = db.execute("SELECT cursor,complete FROM scans WHERE collection=?", (key,)).fetchone()
    if row and row[1] and not refresh:
        return
    if row and not row[1]:
        cursor = json.loads(row[0])
    else:
        cursor = initial
        with db:
            db.execute("DELETE FROM items WHERE collection=?", (key,))
            db.execute("INSERT OR REPLACE INTO scans VALUES (?,?,0)", (key, json.dumps(cursor)))
    while cursor is not None:
        records, following = page(cursor)
        with db:
            for record in records:
                put(db, key, record)
            db.execute("UPDATE scans SET cursor=?,complete=? WHERE collection=?",
                       (json.dumps(following), int(following is None), key))
        cursor = following


def mail_record(message, metadata_only=False):
    payload = message.get("payload", {})
    def headers(part, name):
        return [h["value"] for h in part.get("headers", []) if h["name"].lower() == name]
    people = []
    for role in ("from", "to", "cc", "bcc"):
        for name, addr in getaddresses(headers(payload, role), strict=False):
            if addr:
                people.append([role, name, addr.casefold()])
    parts = []
    text_bytes = 0
    def visit(part):
        nonlocal text_bytes
        mime = part.get("mimeType", "")
        body = part.get("body", {})
        meta = Message()
        meta["Content-Disposition"] = next(iter(headers(part, "content-disposition")), "")
        inline = meta.get_content_disposition() == "inline" or bool(headers(part, "content-id"))
        if part.get("filename") or meta.get_content_disposition() == "attachment" or (
                inline and not mime.startswith(("multipart/", "text/"))):
            parts.append(dict(id=part.get("partId", ""), name=part.get("filename") or "unnamed",
                              mime=mime, bytes=body.get("size", 0), inline=inline,
                              attachment_id=body.get("attachmentId")))
        elif mime.startswith("text/"):
            text_bytes += body.get("size", 0)
        elif mime.startswith("multipart/") and "parts" not in part:
            raise ValueError(f"Incomplete MIME tree in {message['id']}")
        for child in part.get("parts", []):
            visit(child)
    if not metadata_only:
        visit(payload)
    return dict(id=message["id"], thread=message["threadId"], date=int(message["internalDate"]),
                subject=next(iter(headers(payload, "subject")), ""), people=people,
                sent="SENT" in message.get("labelIds", []), preview=message.get("snippet", ""),
                attachments=parts, text_bytes=text_bytes, metadata_only=metadata_only)


def is_rate_limited(error):
    reasons = {item.get("reason") for item in error.error_details if isinstance(item, dict)}
    return error.resp.status == 429 or (error.resp.status == 403 and
        bool(reasons & {"rateLimitExceeded", "userRateLimitExceeded"}))


def execute_with_backoff(request, service, *, write=False):
    for attempt in range(7):
        try:
            # Writes may have succeeded when a transport or server response fails.
            return request.execute(num_retries=0 if write else 4)
        except HttpError as error:
            if not is_rate_limited(error) or attempt == 6:
                raise
            delay = min(60, 5 * 2**attempt) + random.random()
            retry_after = str(error.resp.get("retry-after", ""))
            if retry_after.isascii() and retry_after.isdecimal():
                delay = max(delay, int(retry_after))
            print(f"{service} rate limit reached. Retrying in {delay:.0f} seconds.", flush=True)
            time.sleep(delay)


def gmail_read(request):
    return execute_with_backoff(request, "Gmail")


def inventory_mail(db, gmail, refresh=False, cfg=None):
    api = gmail.users().messages()
    cfg = config() if cfg is None else cfg
    print("Checking Gmail headers for sent messages and watched addresses.", flush=True)

    def page(cursor):
        result = gmail_read(api.list(userId="me", q="-in:drafts -in:trash -in:spam",
                                     maxResults=100, pageToken=cursor or None))
        done = db.execute("SELECT count(*) FROM items WHERE collection='mail'").fetchone()[0]
        estimate = result.get("resultSizeEstimate")
        print(f"Gmail headers: {done:,} processed"
              + (f" (Gmail estimate: {estimate:,} total)" if estimate and not cursor else "")
              + ".", flush=True)
        records = []
        for entry in result.get("messages", []):
            cached = db.execute("SELECT data FROM items WHERE collection='headers' AND id=?",
                                (entry["id"],)).fetchone()
            if cached:
                records.append(json.loads(cached[0]))
                continue
            try:
                message = gmail_read(api.get(
                    userId="me", id=entry["id"], format="metadata",
                    metadataHeaders=["From", "To", "Cc", "Bcc", "Subject"]))
            except HttpError as error:
                if error.resp.status == 404:
                    # A message may disappear between listing its ID and reading it.
                    continue
                raise
            record = mail_record(message, metadata_only=True)
            with db:
                put(db, "headers", record)
            records.append(record)
        return records, result.get("nextPageToken")
    scan(db, "mail", "", page, refresh)
    selected = review(db, cfg)["messages"]
    pending = [m for m in selected if m.get("metadata_only")]
    print(f"Gmail selection: {len(selected):,} messages qualify. "
          f"{len(pending):,} still need attachment and size metadata.", flush=True)
    part = "partId,mimeType,filename,headers,body(size,attachmentId)"
    tree = part
    for _ in range(12):
        tree = part + ",parts(" + tree + ")"
    for index, message in enumerate(pending, 1):
        full = gmail_read(api.get(
            userId="me", id=message["id"], format="full",
            fields=f"id,threadId,labelIds,internalDate,snippet,payload({tree})"))
        record = mail_record(full)
        with db:
            put(db, "mail", record)
            put(db, "headers", record)
        if index % 25 == 0 or index == len(pending):
            print(f"Gmail details: {index:,}/{len(pending):,} fetched "
                  f"({len(pending)-index:,} remaining).", flush=True)


def inventory_drive(db, drive, cfg, refresh=False):
    api = drive.files()
    folders = {}
    def folder_path(fid):
        if fid not in folders:
            f = api.get(fileId=fid, supportsAllDrives=True, fields="name,parents").execute(num_retries=4)
            parent = f.get("parents", [])
            folders[fid] = (folder_path(parent[0]) if parent else []) + [f["name"]]
        return folders[fid]
    for root in ["owned", *cfg["shared_folders"]]:
        if root != "owned":
            folder = api.get(fileId=root, supportsAllDrives=True,
                             fields="name,mimeType,trashed,driveId").execute(num_retries=4)
            if folder["mimeType"] != FOLDER or folder.get("trashed"):
                raise ValueError(f"Shared source {root} must be an active folder.")
        else:
            folder = {}
        corpus = dict(corpora="drive", driveId=folder["driveId"]) if folder.get("driveId") else {}
        def page(cursor):
            queue = cursor["queue"]
            fid, prefix = queue[0]
            owned = root == "owned"
            query = "'me' in owners" if owned else f"'{fid}' in parents"
            result = api.list(q=query+" and trashed=false", pageSize=1000, pageToken=cursor["token"],
                              supportsAllDrives=True, includeItemsFromAllDrives=True,
                              fields=f"incompleteSearch,nextPageToken,files({FILE_FIELDS})", **corpus).execute(num_retries=4)
            if result.get("incompleteSearch"):
                raise RuntimeError("Drive reported an incomplete search. Retry the inventory.")
            docs = []
            for f in result.get("files", []):
                mime = f["mimeType"]
                if mime == FOLDER:
                    if not owned:
                        queue.append([f["id"], prefix+[f["name"]]])
                    continue
                if mime == "application/vnd.google-apps.shortcut":
                    continue
                ext = PurePosixPath(f["name"]).suffix.lower().lstrip(".")
                if mime in NATIVE | OFFICE or ext in EXTENSIONS or mime.startswith("application/vnd.openxmlformats-officedocument."):
                    parents = f.get("parents", [])
                    path = folder_path(parents[0]) if owned and parents else prefix
                    docs.append(dict(f, path=path+[f["name"]]))
            token = result.get("nextPageToken")
            if not token:
                queue.pop(0)
            return docs, dict(queue=queue, token=token) if queue else None
        label = [] if root == "owned" else [folder["name"]]
        scan(db, "drive:"+root, dict(queue=[[root,label]], token=None), page, refresh)


def sample_bodies(db, gmail, messages, limit=20):
    """Fetch only the individually chosen sample; keep plain text or HTML for offline review."""
    sample = random.Random(42).sample(sorted(m["id"] for m in messages), min(limit,len(messages)))
    cache_bodies(db, gmail, sample)


class BodyText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.chunks = []
        self.hidden = None

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script"):
            self.hidden = tag
        if tag in ("br", "p", "div", "li", "tr"):
            self.chunks.append("\n")

    def handle_endtag(self, tag):
        if self.hidden == tag:
            self.hidden = None

    def handle_data(self, data):
        if not self.hidden:
            self.chunks.append(data)


def cache_bodies(db, gmail, message_ids, preserve_html=False):
    """Cache display text, without downloading separate attachment parts."""
    for mid in message_ids:
        table = "body_html" if preserve_html else "bodies"
        if db.execute(f"SELECT 1 FROM {table} WHERE id=?", (mid,)).fetchone():
            continue
        msg = gmail_read(gmail.users().messages().get(userId="me", id=mid, format="full"))
        plain, html = [], []
        def visit(part):
            disposition = next((h["value"] for h in part.get("headers", [])
                                if h["name"].lower() == "content-disposition"), "")
            if part.get("filename") or disposition.lower().startswith("attachment"):
                return
            if part.get("mimeType") in ("text/plain", "text/html"):
                body = part["body"]
                if body.get("attachmentId"):
                    body = gmail_read(gmail.users().messages().attachments().get(
                        userId="me", messageId=mid, id=body["attachmentId"]))
                data = base64.urlsafe_b64decode(body.get("data", ""))
                meta = Message()
                meta["Content-Type"] = next((h["value"] for h in part.get("headers", [])
                                              if h["name"].lower()=="content-type"), "text/plain")
                target = plain if part["mimeType"] == "text/plain" else html
                target.append(data.decode(meta.get_content_charset() or "utf-8", errors="replace"))
            for child in part.get("parts", []):
                visit(child)
        visit(msg["payload"])
        parser = BodyText()
        if not plain:
            parser.feed("\n".join(html))
            parser.close()
        text = "\n".join(plain) if plain else "".join(parser.chunks)
        with db:
            db.execute("INSERT OR REPLACE INTO bodies VALUES (?,?)", (mid, text))
            if preserve_html:
                db.execute("INSERT OR REPLACE INTO body_html VALUES (?,?)", (mid, "\n".join(html)))
