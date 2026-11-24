# Institutional archive diagnostics

The three notebooks inventory Google metadata, estimate archive size and produce a local review manifest. Drive A is the document destination. Drive B is the attachment destination. The current milestone ends at review, before uploads, Drive sharing or hosting.

## Start on Windows

From the project directory run:

```powershell
uv sync --locked
Copy-Item config.example.json config.json
New-Item -ItemType Directory -Force .archive/workbooks
Copy-Item *.ipynb .archive/workbooks/
uv run --locked jupyter lab .archive/workbooks
```

Use the private workbook copies for real runs. Jupyter saves displayed mail and addresses into notebook outputs. The private directory also holds OAuth tokens, SQLite, reports and contact exports; keep it on an access-controlled, encrypted disk.

1. Enable the Gmail and Drive APIs for a Google Cloud project and configure its OAuth consent screen for the three accounts. Create a Desktop app OAuth client and save its downloaded JSON as `.archive/desktop.json`. Your institution may need to allow the OAuth client. API keys alone cannot read these accounts.
2. Set the three exact addresses in `config.json`. In each personal account create a private destination folder and enter its ID (the part after `/folders/` in its URL). List selected shared source folder IDs and watched email addresses. Aliases identify your own addresses when organizing contacts and files; Gmail's SENT label identifies sent messages.
3. Run notebook 01. Enable CONNECT for the initial inventory; sign in as the indicated account for each consent. Its Drive scope reads metadata only and its Gmail scope is read-only. Rerunning resumes unfinished pages. Set REFRESH_COMPLETED to rescan completed lists. A new shared folder requires an inventory pass; removing one works offline.
4. Run notebook 02 for counts and size estimates. FETCH_SAMPLE explicitly fetches a reproducible sample of up to 20 selected message bodies. The notebook distinguishes measured MIME sizes, sampled UTF-8 sizes and a rough indexed database projection. Attachment text and OCR volume remain unknown.
5. Run notebook 03 offline. Inspect selection reasons, sample conversations, copy restrictions and planned folder paths. SAVE_REVIEW writes a versioned JSON snapshot when required inventories are complete. SAVE_CONTACTS exports sent recipients locally. Review the report before bulk extraction or making the Supabase hosting decision.

If authentication selects the wrong Google account, choose the configured account when retrying. Existing per-role tokens are in the private directory. For a different source mailbox use a fresh private cache. The notebooks can also run offline on an empty cache and will identify the missing inventories.

## Verification

```powershell
uv run --locked python -m unittest discover -s tests
pnpm install --frozen-lockfile
```

The pnpm workspace reserves the web project for the post-review phase. The diagnostics use no Supabase credentials.
