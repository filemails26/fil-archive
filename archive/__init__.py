"""Offline diagnostics for the institutional archive."""
import csv
import hashlib
import json
import sqlite3
from collections import defaultdict
from pathlib import Path

PRIVATE = Path(".archive")


def open_cache(path=PRIVATE / "inventory.sqlite"):
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS items (
            collection TEXT, id TEXT, data TEXT NOT NULL, PRIMARY KEY(collection,id)
        );
        CREATE TABLE IF NOT EXISTS scans (collection TEXT PRIMARY KEY, cursor TEXT, complete INTEGER);
        CREATE TABLE IF NOT EXISTS bodies (id TEXT PRIMARY KEY, text TEXT);
        CREATE TABLE IF NOT EXISTS body_html (id TEXT PRIMARY KEY, text TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS accounts (role TEXT PRIMARY KEY, data TEXT);
    """)
    return db


def items(db, collection):
    return [json.loads(row[0]) for row in db.execute(
        "SELECT data FROM items WHERE collection=? ORDER BY id", (collection,)
    )]


def config():
    path = Path("config.json")
    return json.loads((path if path.exists() else Path("config.example.json")).read_text())


def review(db, cfg):
    watched = {a.strip().casefold() for a in cfg["watched"]}
    own = {a.casefold() for a in [cfg["source"], *cfg["aliases"]]}
    messages = items(db, "mail")
    reasons = defaultdict(set)
    contacts = {}
    for m in messages:
        for role, name, address in m["people"]:
            if address in watched:
                reasons[m["thread"]].add(f"{role}: {address}")
            if m["sent"] and role != "from" and address not in own:
                contacts[address] = name or contacts.get(address, "")
        if m["sent"]:
            reasons[m["thread"]].add("sent")
    selected = [m for m in messages if m["thread"] in reasons]
    docs = {}
    for root in ["owned", *cfg["shared_folders"]]:
        for doc in items(db, "drive:" + root):
            docs.setdefault(doc["id"], doc)
    attachments = []
    for m in selected:
        addresses = [a for role, _, a in m["people"]
                     if (role != "from" if m["sent"] else role == "from") and a not in own]
        folder = addresses[0] if addresses else "Unknown correspondent"
        direction = "Sent by me" if m["sent"] else "Received"
        for part in m["attachments"]:
            attachments.append(dict(part, message=m["id"], path=[folder, direction, part["name"]]))
    scans = dict(db.execute("SELECT collection,complete FROM scans"))
    missing = [s for s in ["mail", "drive:owned", *("drive:"+r for r in cfg["shared_folders"])]
               if not scans.get(s)]
    pending_details = sum(m.get("metadata_only", False) for m in selected)
    if pending_details:
        missing.append(f"Gmail details for {pending_details:,} selected messages")
    accounts = {role: json.loads(data) for role, data in db.execute("SELECT * FROM accounts")}
    for role in ("source", "documents", "attachments"):
        account = accounts.get(role, {})
        if account.get("email", "").casefold() != cfg[role].casefold() or (
            role != "source" and account.get("root") != cfg[role + "_root"]
        ):
            missing.append("verify " + role)
    text_bytes = sum(m["text_bytes"] for m in selected)
    metadata_bytes = sum(len(json.dumps(m).encode()) for m in selected)
    stats = dict(threads=len(reasons), messages=len(selected), documents=len(docs),
                 attachments=sum(not p["inline"] for p in attachments),
                 inline=sum(p["inline"] for p in attachments),
                 attachment_bytes=sum(p["bytes"] for p in attachments),
                 mime_text_bytes=text_bytes, sent_contacts=len(contacts),
                 messages_pending_details=pending_details,
                 estimated_indexed_bytes_before_attachment_text=3*(text_bytes+metadata_bytes))
    return dict(stats=stats, missing=missing, accounts=accounts, contacts=contacts,
                threads={k:sorted(v) for k,v in reasons.items()}, messages=selected,
                documents=list(docs.values()), attachments=attachments)


def body_stats(db, result):
    selected = {m["id"] for m in result["messages"]}
    sizes = [size for mid, size in db.execute(
        "SELECT id,length(CAST(text AS BLOB)) FROM bodies"
    ) if mid in selected]
    return dict(measured_messages=len(sizes), measured_utf8_bytes=sum(sizes),
                unsampled_messages=len(selected) - len(sizes),
                estimated_body_bytes=round(sum(sizes)*len(selected)/len(sizes)) if sizes else None)


def save_manifest(result, cfg, directory=PRIVATE):
    if result["missing"]:
        raise ValueError(f"Incomplete inventory: {result['missing']}")
    manifest = dict(schema=1, status="for review", config=cfg, diagnostics=result)
    content = json.dumps(manifest, sort_keys=True, ensure_ascii=False, indent=2).encode()
    version = hashlib.sha256(content).hexdigest()
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"review-{version}.json"
    path.write_bytes(content)
    return path


def export_contacts(result, path=PRIVATE / "contacts.csv"):
    with path.open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.writer(stream)
        writer.writerow(["email", "name"])
        writer.writerows(sorted(result["contacts"].items()))
    return path
