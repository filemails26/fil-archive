"""Copy the approved document inventory without downloading file contents."""
import argparse
import hashlib
import json
from pathlib import Path

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

from . import PRIVATE, open_cache
from .google import FOLDER, SCOPE, execute_with_backoff, is_rate_limited, put

CHECKSUMS = ("sha256Checksum", "sha1Checksum", "md5Checksum")
FIELDS = "id,name,mimeType,size,parents,ownedByMe,trashed,version," + ",".join(CHECKSUMS)


def drive_request(request, *, write=False):
    return execute_with_backoff(request, "Drive", write=write)


def authorized(role, email, scopes):
    path = PRIVATE / f"{role}-transfer-token.json"
    credentials = Credentials.from_authorized_user_file(str(path)) if path.exists() else None
    if credentials and credentials.expired and credentials.refresh_token:
        credentials.refresh(Request())
    if not credentials or not credentials.valid or not credentials.has_scopes(scopes):
        flow = InstalledAppFlow.from_client_secrets_file(str(PRIVATE / "desktop.json"), scopes)
        credentials = flow.run_local_server(port=0, login_hint=email, prompt="select_account consent")
    drive = build("drive", "v3", credentials=credentials)
    identity = drive_request(drive.about().get(fields="user(emailAddress)"))
    if identity["user"]["emailAddress"].casefold() != email.casefold():
        raise ValueError(f"Sign in as {email} for {role}.")
    path.write_text(credentials.to_json())
    return credentials, drive


def manifest(path):
    raw = path.read_bytes()
    value = json.loads(raw)
    if value["schema"] != 1 or value["diagnostics"]["missing"]:
        raise ValueError("Use a complete notebook 03 manifest.")
    if path.stem != "review-" + hashlib.sha256(raw).hexdigest():
        raise ValueError("The manifest differs from the notebook snapshot.")
    return value


def find_copy(files, parent, key):
    query = f"'{parent}' in parents and trashed=false and appProperties has {{ key='archiveKey' and value='{key}' }}"
    matches = []
    token = None
    while True:
        page = drive_request(files.list(q=query, fields=f"nextPageToken,files({FIELDS})",
                                       pageToken=token))
        matches.extend(page.get("files", []))
        token = page.get("nextPageToken")
        if not token:
            break
    if len(matches) > 1:
        raise ValueError("Multiple destination objects already exist for this archive key.")
    return matches[0] if matches else None


def archive_key(*values):
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()


def copy_documents(db, approved, limit=None):
    cfg = approved["config"]
    _, source = authorized("source-drive", cfg["source"], [SCOPE + "drive"])
    _, destination = authorized("documents", cfg["documents"], [SCOPE + "drive"])
    files = destination.files()
    root = cfg["documents_root"]
    folder = drive_request(files.get(fileId=root, fields=FIELDS))
    if not folder.get("ownedByMe") or folder.get("trashed") or folder["mimeType"] != FOLDER:
        raise ValueError("The destination root must be an active folder owned by account A.")
    folders = {(): root}
    docs = approved["diagnostics"]["documents"]
    failures = []
    for index, doc in enumerate(docs[:limit], 1):
        source_id = doc["id"]
        record = dict(id=source_id, path=doc["path"], account=cfg["documents"], root=root)
        with db:
            put(db, "document_copy_inventory", dict(record, status="processing"))
        throttled = False
        try:
            current = drive_request(source.files().get(fileId=source_id, fields=FIELDS,
                                                       supportsAllDrives=True))
            record["source"] = current
            with db:
                put(db, "document_copy_inventory", dict(record,status="processing"))
            if current.get("trashed"):
                raise ValueError("Source file is in the trash.")
            parent = root
            parts = tuple(doc["path"][:-1])
            for depth, name in enumerate(parts, 1):
                prefix = parts[:depth]
                if prefix not in folders:
                    key = archive_key("folder", root, prefix)
                    existing = find_copy(files, parent, key)
                    if not existing:
                        existing = drive_request(files.create(body=dict(name=name, mimeType=FOLDER, parents=[parent],
                                                          appProperties={"archiveKey": key}),
                                                fields=FIELDS), write=True)
                    folders[prefix] = existing["id"]
                parent = folders[prefix]
            key = archive_key("file", cfg["source"], source_id)
            copied = find_copy(files, parent, key)
            if not copied:
                try:
                    accessible = drive_request(files.get(fileId=source_id, fields="capabilities(canCopy)",
                                                        supportsAllDrives=True))
                except HttpError as error:
                    if error.resp.status != 404:
                        raise
                    drive_request(source.permissions().create(fileId=source_id, supportsAllDrives=True,
                        sendNotificationEmail=False,
                        body=dict(type="user", role="reader", emailAddress=cfg["documents"])), write=True)
                    accessible = drive_request(files.get(fileId=source_id, fields="capabilities(canCopy)",
                                                        supportsAllDrives=True))
                if not accessible.get("capabilities", {}).get("canCopy"):
                    raise ValueError("Account A cannot copy this source file.")
                copied = drive_request(files.copy(fileId=source_id, supportsAllDrives=True,
                    body=dict(name=current["name"], parents=[parent], appProperties={"archiveKey": key}),
                    fields=FIELDS), write=True)
            record["destination"] = copied
            if not copied.get("ownedByMe") or copied.get("parents") != [parent]:
                raise ValueError("Destination ownership or folder verification failed.")
            for field in CHECKSUMS:
                if current.get(field) and copied.get(field) and current[field] != copied[field]:
                    raise ValueError(f"Source and destination {field} differ.")
            record["status"] = "verified"
        except (HttpError, ValueError, OSError) as error:
            throttled = isinstance(error, HttpError) and is_rate_limited(error)
            record.update(status="error", error=str(error))
            failures.append(source_id)
        with db:
            put(db, "document_copies", record)
            put(db, "document_copy_inventory", dict(record))
        print(f"Drive A {index}/{len(docs[:limit])}: {record['status']} {source_id}", flush=True)
        if throttled:
            print("Drive quota still exceeded. Rerun the same command to continue.", flush=True)
            break
    return failures


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--apply", action="store_true", help="Share and copy the approved files.")
    args = parser.parse_args()
    approved = manifest(args.manifest)
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be positive")
    if not args.apply:
        print(f"{len(approved['diagnostics']['documents'][:args.limit])} files selected for Drive A.")
        return
    if copy_documents(open_cache(), approved, args.limit):
        raise SystemExit("Some documents could not be verified. See document_copies in SQLite.")


if __name__ == "__main__":
    main()
