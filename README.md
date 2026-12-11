# ReportDesk

ReportDesk is an employee suspicious-email reporting and analyst triage workflow. It extracts observable evidence from an uploaded `.eml` file and gives a human analyst a private queue to review, ask follow-up questions, and record an assessment. Extracted signals are not a maliciousness verdict.

## Live demo

[Open the deployed ReportDesk sign-in page](https://reportdesk-demo.onrender.com).

Accounts are provisioned by the workspace administrator in Supabase. Render’s free service can sleep after inactivity, so the first visit may take about a minute to load. Use synthetic email files only.

The localhost addresses later in this README are for local development; the deployed demo is linked above.

## Interface previews

These static UI previews illustrate the sign-in screen and employee reporting flow without exposing an account or report. Employees attach an `.eml` file, select what they noticed and what they did, then send the report to a human analyst for review.

![ReportDesk organization sign-in page preview](docs/images/sign-in-preview.svg)

![ReportDesk employee email reporting form preview](docs/images/employee-report-preview.svg)

## What the app does

### Employee

- Sign in through the organization’s Cognito user pool in AWS.
- Submit an `.eml` file up to 5 MB with an optional note.
- See only reports submitted by that account and check their status.
- Reply to an analyst’s request for more information from **My reports**.
- Submissions are attributed to the signed-in organization account. ReportDesk does not collect a separate, employee-entered name or contact email.

### Analyst

- Review the shared triage queue and search by case, subject, sender, or reporter.
- Inspect From, Reply-To, Return-Path, the submitted Authentication-Results header, text body, link domains, and attachment metadata.
- Download the original message as an `.eml` file for controlled review.
- Assign or take a case, record an assessment, add private notes, request employee context, and view the audit trail.

The app flags exact From/Reply-To and From/Return-Path domain differences and recorded SPF/DKIM/DMARC fail or softfail values. Authentication results are copied from the submitted message and are not independently verified. Links are shown as text and are never fetched or activated. Attachments are not extracted, scanned, or executed by ReportDesk. Email content is untrusted and rendered as text.

## Local development

Use Python 3.12+, Node.js 22+, and Docker Compose.

From the repository root, start the local demo:

```powershell
docker compose up --build
```

Open <http://localhost:8080>. The demo uses a local-only analyst/employee role switch, PostgreSQL in Docker, and a synthetic email case. The API is bound to loopback for local use. If those ports are already in use, set `REPORTDESK_BACKEND_PORT` and `REPORTDESK_FRONTEND_PORT` before starting Compose. The local demo authentication is deliberately rejected when `APP_ENV=production`.

For a separate Vite/FastAPI development setup, install the Python dependencies and run the API and frontend in two terminals:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements-dev.txt
cd backend
..\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```

In another terminal:

```powershell
cd frontend
npm ci
npm run dev
```

Open <http://localhost:5173>. SQLite is the default for this development mode. `DEMO_SEED=false` disables the synthetic case. Local original email bytes are stored in the local database; AWS uses the private S3 adapter.

To review the branded sign-in entry screen locally, open <http://localhost:5173/?preview=signin>. This local-only preview does not authenticate or accept passwords; hosted authentication becomes available after configuring the identity provider for the selected deployment.

## Verification

Run these from the repository root. The backend command changes into its directory because the API package is imported as `app` there.

```powershell
cd backend
..\.venv\Scripts\python.exe -m pytest
..\.venv\Scripts\ruff.exe check app migrations tests
..\.venv\Scripts\ruff.exe format --check app migrations tests
..\.venv\Scripts\pip-audit.exe -r requirements.txt
cd ..\frontend
npm ci
npm test
npm run build
npm audit --audit-level=moderate
cd ..\infra
npm ci
npm test
npm run synth
npm audit --audit-level=moderate
```

`npm run synth` creates a local CloudFormation template only. It does not create AWS resources.

The current infrastructure dependency audit reports a low-severity advisory for `minimatch@11.0.9` bundled inside `aws-cdk-lib@2.278.0`. AWS bundles that copy with the CDK library, so npm overrides cannot replace it; the affected code runs during CDK synthesis and is not shipped in the application containers. CI blocks moderate and higher findings. Review the [upstream advisory](https://github.com/advisories/GHSA-3924-r96c-gp9w) again when updating CDK.

## AWS architecture

The CDK stack provisions an HTTPS application load balancer with AWS WAF; separate private Fargate services for the React site and FastAPI; a private encrypted RDS PostgreSQL database; a private KMS-encrypted S3 bucket for original messages; a Cognito user pool; Secrets Manager database credentials; CloudWatch logs; and a daily EventBridge-triggered retention task. The API validates Cognito access-token signatures and group claims itself, then enforces employee ownership and analyst permissions on each route.

```mermaid
flowchart LR
  E[Employee browser] -->|HTTPS| W[ALB + AWS WAF]
  A[Analyst browser] -->|HTTPS| W
  W -->|Pages| F[Private ECS Fargate · React/Nginx]
  W -->|/api/*| B[Private ECS Fargate · FastAPI]
  E -. sign-in .-> C[Cognito]
  A -. sign-in .-> C
  B -->|verified roles, owned case checks| D[(Private RDS PostgreSQL)]
  B -->|KMS-encrypted original .eml| S[(Private S3 bucket)]
  R[Daily EventBridge task] -->|purge expired cases and messages| D
  R -->|delete expired originals| S
  M[Secrets Manager] -->|database password| B
```

The ECS tasks run in private subnets with outbound NAT so the API can fetch Cognito’s signing keys and the task agent can reach required AWS services. The database is isolated from public subnets. The stack starts with one API task, one web task, a single-AZ small RDS instance, and one NAT gateway to keep the demo footprint modest; it is not a high-availability configuration. These AWS resources incur charges. Review AWS pricing and set an account budget before deployment.

### Free public demo without AWS

For a portfolio demo, the repository also includes a single-container Render deployment (`Dockerfile` and `render.yaml`). It serves the React app and FastAPI API from the same origin, uses Supabase Auth for email/password sign-in, and stores report data and original `.eml` bytes in the Supabase PostgreSQL database. Employees can select the concerns they noticed, record any actions they took, and add optional context; analysts see these answers with the report. Users are provisioned by an administrator in Supabase rather than through open sign-up. New users receive employee access. To grant analyst access, an administrator must set the user’s **App Metadata** to `{"role":"analyst"}` in the Supabase dashboard; the API reads only this server-managed field, never user-editable metadata. This avoids relying on Supabase’s restricted default email sender or requiring a separate SMTP account.

This is a demo configuration, not a production security boundary. Render’s free web service sleeps after inactivity and has an ephemeral local filesystem. Supabase Free projects can pause after a week of inactivity and have storage/egress limits. The demo keeps uploaded originals in the database and runs retention cleanup on startup and daily while the service is awake. It does not include AWS’s private S3, KMS, WAF, or managed production network controls. Use only synthetic `.eml` files; do not submit employee or company email. No custom domain is required—the service uses its free `onrender.com` address. Free-plan limits can change; check the providers’ current plans before deployment.

To deploy this demo:

1. Create a Supabase Free project and copy its project URL, publishable/anon key, and **Session pooler** PostgreSQL connection string. Use SSL (`sslmode=require`) and keep the database password private.
2. Connect a GitHub repository to Render as a Blueprint using `render.yaml`. The blueprint asks for `DATABASE_URL`, `SUPABASE_URL`, and `SUPABASE_ANON_KEY`; do not commit these values into the repository. Use the Supabase Session pooler URI, with the username and password supplied by Supabase and `sslmode=require`.
3. In Supabase Authentication settings, turn off public sign-ups. The login screen is for accounts the workspace owner provisions in Supabase Authentication → Users. No email sender is required for this flow.
4. Wait for the Render deploy and `/api/health/ready` check to succeed. Create one employee account in Supabase Authentication → Users. To create an analyst, create a separate user and set its **App Metadata** JSON to `{"role":"analyst"}`. Share the initial passwords privately. The analyst must sign out and back in after a role change.
5. Verify employee submission, report status, analyst queue and review, context requests/replies, notes, audit history, and original `.eml` download using synthetic messages. Delete demo records and the Supabase project when finished if you no longer need them.

Render free web services can take about a minute to wake after idle. Supabase Free projects pause after a week of inactivity; the first visit after a pause may need time to resume. The demo’s 14-day retention is best-effort and runs while the app is awake and when it starts. The service’s free filesystem is never used for report persistence.

### Before the first AWS deployment

The CDK app includes safe defaults for **synthesis only** (`reportdesk.example.com` and a placeholder certificate ARN). Replace both with real values before deployment:

- An AWS account and target region, AWS CLI credentials, and CDK bootstrap in that region.
- A domain name you control and an issued ACM certificate for that name in the same region as the ALB. Complete DNS validation first.
- The Cognito hosted UI prefix defaults to `reportdesk-<account-id>`; set the optional `cognitoDomainPrefix` CDK context if it is already in use or you deploy another stack in that account and region.
- A DNS alias from the chosen hostname to the ALB after the stack outputs its DNS name.
- Organization-approved Cognito users. Self sign-up is disabled. Users not assigned to `Analysts` or `Admins` receive employee permissions; analysts must be explicitly placed in `Analysts` (or `Admins`).
- Multi-factor authentication is required for all Cognito users with a time-based authenticator app; SMS MFA is disabled. New users must enroll an authenticator at first sign-in.
- A reviewed retention period (default 90 days) and understanding that RDS automated backups retain case metadata for seven days after a purge. Original `.eml` objects have a daily purge and an S3 lifecycle expiry backstop 14 days later.

The deployment commands are intentionally not run as part of local development. Once you are ready to create AWS resources:

```powershell
cd infra
npm ci
npx cdk bootstrap aws://<account-id>/<region>
npx cdk deploy ReportDeskStack `
  -c domainName=reports.your-company.example `
  -c certificateArn=arn:aws:acm:<region>:<account-id>:certificate/<certificate-id> `
  -c retentionDays=90 `
  -c uploadRateLimit=60
```

Set the domain’s DNS alias to the `LoadBalancerDnsName` output. Use the `CognitoUserPoolId` output to create organization-managed users with `aws cognito-idp admin-create-user`, then add security reviewers to the `Analysts` group with `aws cognito-idp admin-add-user-to-group`. Do not use the placeholder domain or ACM ARN from `infra/cdk.json` for deployment.

The API runs Alembic migrations at startup. The daily retention task removes the original object and then its report, notes, messages, and activity records. If S3 deletion fails, the database row remains so a later run can retry. The bucket is retained when the stack is removed; deleting it or the retained RDS instance requires a separate deliberate data-removal operation.

## Data handling and current limits

- Original `.eml` files, including their embedded attachments, are stored in S3 with KMS encryption in AWS. The database stores the extracted plain-text body and evidence fields for analyst review, plus the S3 object key. IAM grants object access to the API task, and only analysts can download originals through the API.
- Case ownership comes from the verified Cognito `sub`; the displayed reporter account comes from the signed access token. Analyst-only routes protect the queue, message bodies, original downloads, internal notes, assignments, audit events, and review actions.
- Employee updates and context requests appear in **My reports**. ReportDesk does not send email notifications, so employees need to sign in to check updates.
- The parser uses lightweight header checks. It does not validate SPF/DKIM/DMARC itself, inspect URLs on the network, scan attachments, query threat intelligence, or decide whether a message is malicious. A human reviewer remains responsible for the assessment.
- No real user data belongs in the included synthetic sample. Before handling real organization messages, confirm the deployment region, access policy, retention period, backups, and incident-response process with the organization’s security and privacy owners.
