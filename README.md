# aws-notes-pipeline

Terraform infrastructure for transcribing photos of handwritten notes into text files on an existing static website.

## Architecture

```
[Discord: /note + photo] ──signed webhook──▶ [API Gateway HTTP API]
                                                       │
                                                       ▼
                                    [Lambda: discord-interaction]
                                       verifies Ed25519 signature,
                                       downloads the attachment,
                                       PutObject → raw-images bucket
                                                       │
                                                       │ S3 ObjectCreated
                                                       ▼
                                        [Lambda: transcribe]
                                       Textract DetectDocumentText,
                                       joins LINE blocks, extracts a
                                       "Subject: ..." line if present,
                                       PutObject → transcripts/<subject>/,
                                       updates transcripts/index.json,
                                       CreateInvalidation on both paths
                                                       │
                                                       ▼
                                      [aws-static-site's S3 + CloudFront]
                                                       ▲
                                                       │ GET/PUT /admin/notes...
                                                       │ (Bearer token)
                                        [Lambda: admin] ◀── transcripts/admin.html
                                       edits or deletes a note (or a whole
                                       subject), re-files it if the subject
                                       changed, updates index.json, invalidates
```

- **S3 (raw-images)** — private bucket this project owns; landing zone for phone photos, objects expire after `raw_image_retention_days`.
- **Lambda (discord-interaction)** — verifies Discord's Ed25519 request signature with `tweetnacl`, acknowledges `/note` immediately with a deferred response, then re-invokes itself asynchronously to download the attachment from Discord's CDN, write it to S3, and edit the original message via Discord's webhook API once done.
- **Lambda (transcribe)** — calls Amazon Textract's `DetectDocumentText` (which classifies each line `PRINTED` or `HANDWRITING`), joins the `LINE` blocks in reading order. If one of the first few lines reads `Subject: <text>` (write it by hand on the page), that becomes the note's subject and is stripped from the body; otherwise the note falls under `General`. Writes the transcript to `transcripts/<subject-slug>/<timestamp>.txt` and appends an entry to `transcripts/index.json`.
- **Website bucket + CloudFront** — not managed here. This project reads the bucket name and distribution ID from [`aws-static-site`](../aws-static-site)'s Terraform state via `terraform_remote_state`, so it never hardcodes them. This project deploys two static assets into it directly: `transcripts/index.html`, a client-side renderer over `index.json` grouped by subject and sorted by date; and `transcripts/admin.html`, a password-protected page for editing a note's subject and/or text after the fact.
- **Lambda (admin)** — a small authenticated API (`GET /admin/notes`, `GET /admin/notes/{key}`, `PUT /admin/notes/{key}`, `DELETE /admin/notes/{key}`, `DELETE /admin/subjects/{slug}`) behind the same API Gateway used for Discord. Every request requires `Authorization: Bearer <admin_token>`, checked with a timing-safe comparison against the token in SSM Parameter Store (`/notes-pipeline/admin-token`, encrypted). Editing a note's text overwrites its `.txt` object in place; editing its subject moves the object to the new `transcripts/<subject>/` folder, deletes the old one, and updates the matching entry in `index.json`. Deleting a note removes its object and index entry; deleting a subject removes every note filed under it in one call. All of these invalidate whatever paths changed. Never calls Textract, so edits/deletes cost nothing beyond the S3/CloudFront calls already used elsewhere.

## Prerequisites

- [Terraform](https://www.terraform.io/downloads) >= 1.11
- Node.js 24.x and npm (to install Lambda dependencies before packaging)
- AWS CLI configured with appropriate credentials
- A [Discord Application](https://discord.com/developers/applications) (free) with its Public Key
- `aws-static-site` already applied — this project reads its state outputs

## One-time Discord setup

1. Create an Application at the [Discord Developer Portal](https://discord.com/developers/applications).
2. Copy its **Public Key** from *General Information* — this becomes `discord_public_key`.
3. Invite the bot to a private server (or your own account, if enabling user-installable apps) with the `applications.commands` scope only — it never needs to read messages.
4. Register the `/note` slash command with an `ATTACHMENT` option, once, via Discord's REST API:

   ```bash
   curl -X POST "https://discord.com/api/v10/applications/<APPLICATION_ID>/commands" \
     -H "Authorization: Bot <BOT_TOKEN>" \
     -H "Content-Type: application/json" \
     -d '{
       "name": "note",
       "description": "Transcribe a photo of handwritten notes",
       "options": [
         { "name": "photo", "description": "Photo of your notes", "type": 11, "required": true }
       ]
     }'
   ```

5. After `terraform apply` (below), set the Application's **Interactions Endpoint URL** to the `interactions_endpoint_url` output. Discord sends a `PING` immediately to verify it — the Lambda must be deployed first.

6. Add your numeric Discord user ID to `discord_allowed_user_ids`. To find it, turn on *Settings > Advanced > Developer Mode* in Discord, then right-click your name and choose *Copy User ID*. Running `/note` before you're on the list also replies with your ID.
7. Turn off **Public Bot** in the Developer Portal, so nobody else can install the app.

## One-time admin setup

The admin page (`transcripts/admin.html`) lets you edit a note's subject and/or text, or delete a note or an entire subject (and every note in it), after the fact. It's protected by a single shared bearer token, not a full auth system — reasonable for a single-user personal project, not something to reuse for anything more sensitive.

1. Generate a token: `openssl rand -hex 32`.
2. Set it as `admin_token` (a `.tfvars` file, `-var`, or a CI secret — same pattern as `discord_public_key`). It has no default; `terraform plan`/`apply` will prompt for it if you don't supply one.
3. After `apply`, open the `admin_page_url` output in a browser, paste the token in once — it's remembered in that browser's `localStorage` from then on.

## Usage

```bash
# Install Lambda dependencies so they're included in the deployment zips
(cd src/discord-interaction && npm install --omit=dev)
(cd src/transcribe && npm install --omit=dev)
(cd src/admin && npm install --omit=dev)

cd terraform
terraform init
terraform plan -var="discord_public_key=<your-discord-public-key>" -var="admin_token=<your-admin-token>"
terraform apply -var="discord_public_key=<your-discord-public-key>" -var="admin_token=<your-admin-token>"
```

## Variables

| Name | Description | Type | Default |
|------|-------------|------|---------|
| `region` | AWS region | `string` | `us-east-1` |
| `project_name` | Name prefix used for resource naming | `string` | `notes-pipeline` |
| `discord_public_key` | Discord Application's Public Key, for signature verification | `string` | *required* |
| `discord_allowed_user_ids` | Numeric Discord user IDs allowed to run `/note`; an empty list refuses everyone | `list(string)` | the owner's ID |
| `admin_token` | Bearer token required by the admin (edit) API | `string` | *required* |
| `admin_token_version` | Increase by one whenever `admin_token` changes, so Terraform updates the stored value | `number` | `1` |
| `admin_allowed_origin` | Origin allowed to call the admin API (CORS) | `string` | `https://rdconsult.ing` |
| `raw_image_retention_days` | Days to retain raw photos before S3 expires them | `number` | `30` |
| `log_retention_days` | Days to keep the Lambda functions' logs | `number` | `90` |
| `transcripts_prefix` | Key prefix in the website bucket for transcript files | `string` | `transcripts/` |
| `lambda_runtime` | Node.js runtime for all Lambdas | `string` | `nodejs24.x` |
| `website_state_bucket` | S3 bucket holding `aws-static-site`'s Terraform state | `string` | `tf-state-replication-source-350726165848` |
| `website_state_key` | State file key for `aws-static-site` | `string` | `terraform-aws-static-site.tfstate` |
| `website_state_region` | Region of the `aws-static-site` state backend | `string` | `us-east-2` |

## Outputs

| Name | Description |
|------|-------------|
| `interactions_endpoint_url` | URL to register as the Discord Application's Interactions Endpoint URL |
| `raw_images_bucket_name` | S3 bucket that raw phone photos land in |
| `discord_interaction_function_name` | Lambda function name for the Discord interaction handler |
| `transcribe_function_name` | Lambda function name for the Textract transcription handler |
| `admin_function_name` | Lambda function name for the notes admin (list/edit) API |
| `admin_page_url` | URL of the password-protected page for editing a note's subject/text |
| `website_bucket_name` | Website bucket (from `aws-static-site` state) transcripts are written into |

## Known limitations (v1)

- **`index.json` is read-modify-write, not transactional**: fine at personal-note volume (one upload in flight at a time); would need a real datastore (DynamoDB) if this ever saw concurrent writers.
- **Subject detection is a simple regex over Textract's first 3 lines**: reliable for a deliberately-written `Subject: ...` header, not a general classifier.
- **Textract handwriting accuracy**: works best on clear printed handwriting; cursive is noticeably less reliable. Worth testing against real note pages before relying on it.
- **Admin auth is a single shared bearer token**, not per-user auth or short-lived sessions. Fine for one person; rotate it if it ever leaks: set a new `admin_token`, increase `admin_token_version` by one, and apply. It takes effect within about a minute.

## Tests

```bash
(cd src/discord-interaction && npm ci --omit=dev --ignore-scripts)
node --test tests/*.test.mjs
```

## CI/CD

GitHub Actions workflows are provided:

- **tf-create.yml** — Plans on push/PR, applies on manual dispatch
- **tf-destroy.yml** — Manual destroy with confirmation
- **tfsec.yml** — Security scanning with tfsec

`discord_public_key` has a default so CI doesn't need it, but `admin_token` is sensitive and intentionally has no default — set it as the `ADMIN_TOKEN` repository secret. `secrets: inherit` forwards it to the shared `aws-github-workflows` workflow, which sets `TF_VAR_admin_token` directly.

The shared workflow uploads the Terraform plan as a build artifact, which anyone signed in to GitHub can download from a public repository. `admin_token` is therefore an ephemeral variable stored through a write-only argument, so it never appears in plan or state files. Handle any new secret the same way.
