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

## Copy the reviewed documents to Drive A

The root Python package and notebooks are the archive tools. The client and authenticated API live together in `apps/web`. Supabase migrations live under `supabase/migrations`.

Set `$manifest` to the `review-*.json` path printed by notebook 03. Start with a one-file pilot:

```powershell
uv run --locked python -m archive.transfer $manifest --limit 1
uv run --locked python -m archive.transfer $manifest --limit 1 --apply
```

Approve the Drive OAuth prompts as the source and account A. These grants are separate from the diagnostic tokens. The copy command can grant account A reader access to the source files and makes server-side copies under the configured destination root. Check the pilot from account A, then rerun with `--apply` and omit `--limit` for the bulk copy. Run one publisher at a time. Retries look up previously created folders and files before creating another. SQLite records errors, source and destination Drive IDs, and available Drive checksums. Native Google files may have no API checksum. Their file IDs remain available for matching links.

## Start local Supabase and import mail text

```powershell
pnpm install --frozen-lockfile
pnpm dlx supabase start
pnpm dlx supabase migration up --local
uv run --locked python -m archive.mail stage $manifest
$env:ARCHIVE_IMPORT_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
uv run --locked python -m archive.mail publish $manifest
```

Stage caches selected body text in SQLite and keeps original HTML locally for the later Drive-link pass. Publish imports mail text, participants, document copy records, contact details and attachment metadata in one transaction. It does not request a Drive B write grant or upload attachment files. Retry the same approved snapshot to reconcile changes to its contents. For a different selection use a fresh database if you want to exclude older imported records.

Use `pnpm dlx supabase migration new <name>` for schema changes. After verifying the local import, use `pnpm dlx supabase link --project-ref <ref>` and `pnpm dlx supabase db push` for your chosen hosted project. Set the importer URL to the hosted database connection and run the same publish command. Measure the archive with `select pg_size_pretty(sum(pg_total_relation_size(quote_ident(schemaname)||'.'||quote_ident(tablename)))) from pg_tables where schemaname='archive';`.

## Run the web app

Copy `apps/web/.env.example` to `apps/web/.env.local`. Set the Supabase project URL, publishable key and `ARCHIVE_ALLOWED_EMAILS`. The web app uses Supabase Auth users and sends Supabase bearer tokens to the archive API. The API validates ES256 tokens against the project's JWKS and applies the archive email allowlist. The auth project can be hosted while `DATABASE_URL` still points to local Postgres.

Enable Google under Supabase Authentication providers and enter the Web OAuth client ID and secret there. In Google Cloud, use the callback URL shown by Supabase, normally `https://<project-ref>.supabase.co/auth/v1/callback`. In Supabase Auth URL Configuration, allow `http://localhost:3000/` for development and your deployed site URL for production. Set the hosted project's active JWT signing key to ES256. For a fully local Auth setup, enable the Google provider in the CLI config and use its Auth callback URL. The dev server accepts default local HS256 tokens only after checking them with the loopback Supabase Auth service.

```powershell
pnpm --filter @archive/web dev
```

Use the local URL from the environment example for development. For hosting, provision a dedicated login and grant it the migration's `archive_web` role through the database administrator connection. Put that login's connection URL in the web app's server environment. Keep the importer credential separate. The optional Drive content search uses an account A read grant and intersects Google results with published archive IDs. Without that grant, document titles remain searchable. Host the Next.js app with the same server environment and set its production callback URL.

## Reconcile attachments and review Drive links

After copying the Drive documents and staging mail, run the offline preview to write `.archive/quarantined-drive-links.csv`. The CSV contains the Gmail message ID, subject, source Drive ID and original URL. It includes links embedded in HTML as well as links in plain text.

```powershell
uv run --locked python -m archive.attachments $manifest
uv run --locked python -m archive.attachments $manifest --apply
pnpm dlx supabase migration up --local
uv run --locked python -m archive.mail publish $manifest
```

The apply pass verifies known copies with the destination accounts, reuses equivalent file IDs or matching content checksums, and uploads unmatched attachment bytes to Drive B. Gmail MIME IDs identify message parts and are distinct from Drive IDs. Filenames are preserved for display and never establish byte equivalence. The SQLite collections `document_copy_inventory`, `document_copies`, `attachment_transfers`, and `mail_drive_links` record what was processed and the outcome. Each attachment occurrence retains a link to its original message, even when multiple messages reuse the same file. Run only one publisher at a time.

Quarantined links remain in the report for manual selection. The script does not share or copy source files referenced by those links during this pass.
