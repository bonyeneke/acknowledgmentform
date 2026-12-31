# Staff Acknowledgments on GoDaddy

Use this ZIP with **GoDaddy Node.js Hosting**. The app runs on Node.js 22, uses GoDaddy’s managed MySQL for private records and attachments, and supports Microsoft Entra, local passwords and emailed codes.

## Upload the ZIP

In your GoDaddy Node.js Hosting dashboard, select **Upload ZIP**, choose **staff-acknowledgments-godaddy.zip**, and deploy. The ZIP contains package.json, the start and build commands, and the application at its root. GoDaddy installs the dependencies and supplies the PORT and DB environment variables. The app displays a setup page until Entra and MySQL are configured. [GoDaddy upload guide](https://www.godaddy.com/en-uk/help/upload-my-ai-generated-app-to-nodejs-hosting-42987)

## Version 31.1 hybrid sign-in

Existing installations retain Microsoft sign-in by default. Back up MySQL and keep SESSION_KEY unchanged on upgrade. The first launch also binds the authentication store to AUTH_STORAGE_KEY (a separate persistent 64-character hex secret, recommended) or SESSION_KEY if omitted. Keep that key in your secret manager with a secure backup. To rotate SESSION_KEY later, keep the original authentication key as AUTH_STORAGE_KEY. An unexpected key change prevents startup.

Choose one application owner configuration.

- Existing Microsoft owner. Leave OWNER_MODE unset and use the Microsoft configuration below. Each organisation may separately permit local staff accounts.
- Standalone owner. Set OWNER_MODE=local and LOCAL_OWNER_EMAIL to a protected, verified owner mailbox. Set APP_ORIGIN, SESSION_KEY, managed MySQL and a working email gateway. Omit the Microsoft variables for a standalone deployment. Enter the configured owner email on the standard sign-in page, click Continue and choose Set or reset password. If this address is also registered as staff, use the staff invitation or explicit organisation code for staff access. This dedicated account is separate from staff. Staff start with their work email. Shared addresses require an email code before firm selection, then the selected firm’s normal sign-in. Sign in using organisation code remains available as a fallback. To also enable Microsoft sign-in configure the Entra client, secret and allowed tenant IDs including OWNER_TENANT_ID. Changing owner mode transfers application ownership. Protect environment access.

The owner and all privileged users, including delegated auditors, must enrol an authenticator after primary login. Scan the QR in an authenticator app, securely store the recovery key separately, and enter the six-digit code. An unused recovery key can replace a lost authenticator after primary login. Re-enrol immediately when prompted. First enrolment should be supervised. Never send a setup key or recovery key to support. Keep the service clock synchronised.

In Settings → Authentication select the available sign-in methods. Copy the organisation code from that panel. In Staff roster choose a method when editing or adding a person, or choose a default for an import batch. Verify the mailbox or Entra ID independently and enable the account under Settings → Access rights. Review the selected names under Invitations before queueing. The invitation link preselects the organisation and method. It cannot authenticate an employee. Changing a local email or method creates a separate identity and requires explicit enablement. Existing assignments remain attached to the staff record. Never reuse an employee record for a different individual. An Entra import flags matching local emails for review.

New and reset passwords require 8 to 256 characters including a letter and a number. Existing passwords remain valid. Setup and resets require an eight-digit email code. Both OTP and setup codes expire in ten minutes, can be used once and allow five incorrect attempts. Email codes require the GoDaddy gateway. Local sessions last one hour. Microsoft sessions last eight hours. Enhanced declarations require a fresh sign-in within five minutes. All local password users and all privileged users must verify an authenticator app at sign-in. Save the recovery key during enrolment. Per-account and network limits apply. Use a restricted pilot before rollout. Password hashing may require over 128 MiB per operation with up to two simultaneous operations per process. Allow sufficient hosting memory.

For testing with no external messages use npm test. ACK_EMAIL_ENABLED=false disables email codes and password resets, and cannot be used in standalone owner mode. Use a separate isolated test deployment and controlled mailboxes for provider checks. Sign-in history stores the latest 100 successful application sessions per staff identity from this release. Audit exports include a SignIns worksheet. No passwords or code values are exported.

## Configure Microsoft sign-in

In the Microsoft Entra admin center, register a **Web** application. Select single-tenant if all staff use one directory, or organizational multitenant if staff use multiple directories. Add the exact HTTPS redirect URI for the domain that will serve the app. For example, for **https://acknowledgments.example.com**, register **https://acknowledgments.example.com/auth/callback**. Create a client secret in Entra and enter its **value** in GoDaddy's environment secrets. [Microsoft redirect URI guide](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-redirect-uri)

Set the following in the environment for the GoDaddy deployment you’re configuring.

| Name | Value |
|---|---|
| APP_ORIGIN | The exact HTTPS origin, such as https://acknowledgments.example.com |
| ENTRA_CLIENT_ID | The app registration’s application client ID |
| ENTRA_CLIENT_SECRET | The client secret value from Entra |
| OWNER_TENANT_ID | Your administrator’s Entra directory tenant ID |
| OWNER_OBJECT_ID | Your administrator’s Entra user object ID |
| SESSION_KEY | A random 64-character hexadecimal value |
| ENTRA_ALLOWED_TENANTS | Optional comma-separated directory IDs. Defaults to the owner tenant. Include the owner tenant if setting this. |

Generate a session key locally using Node.js, then paste the result into the GoDaddy secret setting.

    node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

Enable the managed database. GoDaddy supplies DB_HOST, DB_PORT, DB_NAME, DB_USER, and DB_PASSWORD. The app creates its tables at startup and stores files privately in MySQL. Restart or redeploy after saving the environment settings. Register a separate redirect URI and set the matching APP_ORIGIN if testing on a preview hostname.

## Preserve existing responses

1. From the browser profile that contains the old records, open the private demo and choose **Admin → Reports → Download migration backup**.
2. Sign into the GoDaddy app as the configured owner. In **Reports**, select **Import a browser migration backup** before creating any organizations. Upload the JSON backup here, separately from the deployment ZIP.
3. Compare the staff and assignment totals and spot-check earlier responses. The importer checks the attachment hashes and preserves IDs, response timestamps, version history, declines, and prior agreement responses.
4. In **Settings → Microsoft Entra**, enter the organization’s tenant and group IDs and reconcile staff against its Entra group export. In **Settings → Access rights**, approve each verified Entra link and assign the role. Staff use their Microsoft work account and the backend checks their organization and role.

The initial import accepts one complete backup into an empty application. If different browser profiles contain different records, keep each export and reconcile them before importing. Imported sign-in links start disabled so a link can be verified before it grants access. Test migration in an unused deployment or database. A GoDaddy preview may share the published app’s database.

Automatic Graph directory sync is separate. The application uses the staff records and sign-in settings stored locally. Disable sign-in in this app for leavers.

## Automatic assignment emails and reminders

The server starts the worker by default. Set ACK_EMAIL_ENABLED=false before starting a preview or staging instance that must not email staff. Keep only the intended production deployment enabled. The worker uses the GoDaddy local JSON email gateway at http://127.0.0.1:2525/api/email/send with the hosting account's default sender. No SMTP password is required. Confirm that the hosting plan supplies this endpoint and keeps the Node.js process running. There is no external wake-up service. A stopped process checks again at startup.

The server checks every minute without a signed-in browser and after admin saves. Only enabled staff with an allowed sign-in method qualify. Use their correct work email. New assignments trigger a separate notification. Existing and imported assignments enter the reminder schedule without a new assignment blast. The first eligible run after 08:00 Africa/Lagos can contact all outstanding staff. Each person receives one summary per organization per reminder run. A new assignment email counts towards that item's interval. Daily schedules use calendar days. Hourly schedules use elapsed hours. Existing custom frequencies are preserved. Declines remain outstanding until acknowledgment and agreement are both recorded.

In Settings choose the interval. Notifications shows the most recent 500 email attempts per organization. Refresh log reads history without sending. Send due emails can run before 08:00 but respects prior sends and retry delays. Failed attempts retry after 15 minutes with exponential backoff up to one day. A gateway receipt confirms acceptance only. After an ambiguous timeout or crash, a retry may duplicate an accepted message. History and send times use separate MySQL records and are not included in browser backups.

Before importing real staff, test with one enabled test account and a new assignment. Check the receipt and inbox, leave the item outstanding through the next scheduled run, then complete both steps and confirm the reminders stop.

## Local verification

Use **npm ci**, **npm run build**, and **npm test** in the included source. The tests use synthetic identities and temporary storage. Live Entra consent and managed MySQL connectivity need a test in your GoDaddy account.

## Organization roles

The server identifies the Application Owner using OWNER_TENANT_ID and OWNER_OBJECT_ID. Link the matching staff record in each relevant organization for personal responses. Ownership is never a checkbox. Every linked employee retains personal acknowledgment rights. Use My acknowledgments to switch from administration to personal tasks. An owner linking their own account should use the configured identity and verify sign-in for reminders.

In Settings → Access rights, click the person's role and tick one or more additional roles. Clearing all selections restores Staff. Existing single-role records continue to work. Refresh after permission changes. The server checks current grants on each request.

- Organization Administrator manages organization staff, role assignments, documents, settings, reports and reminders. Only the owner manages organizations, tenant IDs, migrations and custom role definitions.
- IT Administrator manages Staff and Partner records, imports work emails, edits Entra object IDs, approves sign-in and resends invitations. They cannot change privileged accounts or roles. Configure the tenant first. New or changed links require approval under Sign-in access. Verify work email and identity before enabling. Invitations contain no credentials and use the configured mail gateway.
- Acknowledgment Administrator publishes and archives documents, assigns items to staff, views and exports reports, and sends reminders.
- Reports Viewer reads and exports reports including decline reasons.
- Notification Coordinator reviews email attempts and sends due messages.
- Partner and Staff only have personal response access unless given additional roles.

Under Roles & permissions the owner can create, edit or delete organization-specific roles. Combine directory management, reports, publishing (includes reports) and notifications. Grants are additive. Unassign a role before deleting it. The demo previews roles locally using simulated mail and identities.

## Compliance centre
Assign Compliance Officer under role management. This grants organisation-wide report access including issue reasons. Only an assigned officer or administrator can record review notes. Nobody can review their own case. A review never signs for an employee.
Edit each staff profile as administrator to set department, manager and officer. Check missing contacts in Compliance centre. Use verified accounts and test delivery before rollout.
Department matches are case-insensitive. Adding a department assigns matching active items. Transfers retain prior assignments. A replacement version archives the previous one for everyone.
New campaigns default to one manager alert after 5 elapsed days and one officer alert after 10, independent of reminder frequency. Pausing an employee through a Lagos calendar date also pauses their escalations. Older campaigns keep their original rules.
Enhanced responses need a true/false assessment, declaration and fresh sign-in using the verification button within five minutes. Reopen the item after signing in.
Check Notifications for scheduler health and gateway history. Monitor the hosting process externally for outages. JSON evidence covers the selected assignments and available policy metadata. Retain original attachments separately.

## Invitations and activation
Use Invitations → Select eligible → Preview invitations to review individual email recipients. Only enabled, verified accounts with valid work addresses qualify. The activation ledger starts with this release. Existing staff must sign in again before they appear as activated. Sign-ins are recorded when the application loads a new authenticated session. Link opens can include mail scanners and never grant access.

Existing organizations keep their invitation settings. New organizations automatically invite newly enabled staff by default. Change this in Invitations → Invitation settings. In Add staff, Save and send invitation confirms the account, enables sign-in and schedules an invitation even if automatic invitations are off. Save without invitation enables eligible manually added accounts and suppresses the invitation even when automatic sending is on. Unlinked Microsoft accounts remain pending. Existing disabled staff can be enabled from Staff roster, then invited separately. The background process polls every minute while the Node service is running. Default throughput is ten invitation-related attempts per organisation per minute, separate from document reminders. Configure this below the provider limit. Gateway acceptance does not confirm inbox delivery. Failed attempts retry after 15, 30 and 60 minutes before manual retry. If the gateway accepts a message but times out, a retry may duplicate it.

Links expire after seven days by default. Each lead time is measured from the first accepted invitation. The default follow-ups are days 1 and 3, line manager day 5 and assigned compliance officer day 7. Outstanding status starts on day 10. A successful sign-in stops follow-up and retires tracking links. Reminders for assigned documents are independent. Verify delivery and sign-in with a controlled pilot before bulk use. The activation ledger is stored separately in MySQL and is not part of demo migration.

## Version 31 — Audit evidence

Sign in as application owner or organisation administrator and open Audit evidence. The date range selects assignments by UTC assignment date, with both boundaries included. The latest recorded status is used. Undated assignments appear only when both date fields are empty. The population is assignment based. A person with multiple policies contributes one record per policy version.

Use the full ZIP for the registers, PDF reports, optional original files and certificates, and the SHA-256 manifest. Filtered exports omit the organisation-wide event trail. Only administrators can export administrative, delivery and account history. Exception text is withheld unless explicitly requested. Keep the downloaded material in restricted storage. The export limit is 120 MiB of included originals before ZIP overhead. Split large selections by policy. PDFs use Latin transliteration with unsupported characters replaced. Consult the Unicode Excel or CSV register for exact names.

A certificate records a response, not ongoing compliance or a legally qualified signature. The QR contains an opaque reference. Compare the returned person, policy, version, time and fingerprint in Audit evidence. A later changed response can invalidate the original reference. Each employee can generate their own current certificate from their document card. Documents first assigned with this release capture the employee profile and source digest. Older records are labelled as current profile or unavailable. A modified captured source blocks export. No approval or exception closure is inferred. The sample policy has no original attachment.

Grant temporary auditor access to an enabled staff-only account. Choose expiry, optional department and version, export permission and restricted details. Have the auditor reload after a grant. Existing separate roles remain in effect. Access expires on the server. Revocation cannot retrieve previously downloaded information. Read-only is an application control and cannot prevent screenshots. Text statements can be inspected in the register. File originals require authorised ZIP downloads.

Administrator packs use the same MySQL storage as other records. The default retention is 90 days from generation. Changes apply to new packs. Expired packs are denied and their payloads overwritten by the hourly cleanup task when running. Database backups and external copies follow their own retention policies. Staff, event logs and source records are separate from archive retention. Monitor storage and back up the database. The two SHA-256 event chains cover application changes and evidence actions beginning at upgrade. They detect changes against retained hashes but are not external immutable storage. Independently secure periodic exports and database backups. Activation records are summaries, with detailed assignment mail events available from this release. Monitor event growth and memory before large rollouts.

## Organization lifecycle

Back up the full hosted database before upgrading. Preview and published apps may share it. Use a separate database for destructive tests. Deploy the same version to all processes using one database. No schema migration or new secrets are required. Browser migration exports cover accessible workspaces only.

Under Manage organizations, the platform owner sees staff membership counts (a person in two firms counts twice). Suspend pauses access and scheduled mail. Archive closes the workspace indefinitely with records retained, subject to existing evidence-pack expiry. Previously removed organizations appear as archived. Restore resumes access and scheduled mail, including any overdue reminders. Messages already submitted may still arrive.

Schedule deletion requires the exact name, retention confirmation and a fresh authenticator code. Resolve legal holds outside the app before confirming. Restore before the displayed deadline to cancel. The service checks for due deletions on startup and hourly while running. The MySQL transaction removes the workspace, its audit ledger, delegations, files, evidence packs, invitations, notification history and current local staff authentication records. The retired ID and deletion time remain to prevent ID reuse. Shared identities, historic orphan credentials, provider backups and external exports have separate retention. Never restore an old backup without reconciling scheduled and completed deletions.

Transfer and leave requires a different enabled administrator who has enrolled MFA. After accepting, the successor becomes the protected organization owner with administrator rights. The platform owner retains directory and lifecycle controls but loses workspace access, even after a suspend and restore cycle. This action does not create a new login for the successor.

## Accounts, workspaces and subscriptions

Export the full hosted MySQL database before rollout. Keep SESSION_KEY and AUTH_STORAGE_KEY unchanged. Deploy one version to every service sharing the database. Do not run a registration pilot against live client data. The existing state document gains accounts, controls, requests and platformLog fields as needed. No SQL schema import, replacement of state.json or credential migration is required. Browser exports are not full platform backups.

- Existing platform owners keep the same sign-in. Platform Admin opens by default. Use My workspaces to enter a firm, or Manage organizations for lifecycle controls and the existing manual provisioning path. Prior owner-managed organizations retain their existing access rules, including prior transfers.
- New users choose Create account, verify their mailbox with the emailed code, set a password, sign in and enrol an authenticator. The email gateway must work. New self-service accounts are local accounts. Existing Microsoft and firm-specific logins remain separate. Matching email strings never merge existing credentials or permissions. A mailbox shared between independent and legacy accounts can select My workspaces or a specific firm after mailbox verification.
- In Registration settings, approval is the default. Verified applicants request organization creation and the platform reviews it. Open mode allows immediate creation. Invitation only limits new registration to email addresses authorised by the platform owner. Share /register.html directly with these people. Authorization alone does not send an email. Existing accounts keep access. Organization requests still need review in invitation mode. Check My requests for decisions.
- A self-service creator owns their workspace. Platform-wide directory and licence controls do not grant workspace content access. The platform can still suspend, restore or schedule deletion. To join, enter the code shown to the firm's administrators in My workspaces. Organizations must accept password sign-in. Administrators approve or reject in Membership requests. Approved users start as staff. People already on the staff roster should use their existing sign-in or invitation.
- Promote a verified member to administrator using Access rights. The organization owner can then request a transfer from Security settings using a fresh authenticator code. Transferring keeps the previous owner as an administrator until they leave or their role changes. Rejoining requires review. Departed users' historical staff records remain.
- The console counts distinct login identities, including legacy staff records, separately from memberships. The independent account count excludes the configured platform owner. Audit panels show the latest 100 platform events or 50 organization events. Existing detailed evidence tools remain separate.
- New self-service organizations start on a 30-day, 25-seat trial by default. Change future trial defaults in Platform Admin. Manual and pre-existing organizations remain on Legacy with no new cap until assigned a plan. A seat is an active, non-disabled roster entry, including the organization owner when listed. Adjust plan, seat count and inclusive UTC end date manually. Expiry blocks seat growth and preserves existing access. No charges, card collection, invoicing or automatic renewal are performed.
- Smoke test with two separate verified accounts. Check pending creation, approval, join, rejection, licence limits, private document visibility, switching, MFA and audit events. Verify settings after a restart before opening registration broadly.

## Optional domain verification

No domain is needed to register, create a workspace, invite people or publish policies. To claim one, open Workspaces → My workspaces → Company domains as the organization owner. Enter an exact domain, generate a record and add a TXT record at the full host shown. For ng.example.com in the example.com DNS zone, the relative host is _acknowledgments.ng. If the zone is ng.example.com, use _acknowledgments instead. Leave existing website and mail records unchanged. Copy the generated value exactly, then select Verify domain. The application uses the Node DNS resolver on the deployed host. Confirm outbound TXT resolution in your hosting environment before rollout.

- Pending challenges last seven days. Each successful verification lasts 90 days. Keep the TXT record in DNS and recheck it before expiry. Expired claims require a new challenge. There is no automatic renewal. DNS control does not verify legal ownership.
- Only one firm can verify an exact domain. Multiple domains can point to one firm. Parent and subsidiary domains need separate records. Pending claims do not reserve a domain. Suspended or archived workspaces are hidden from discovery. Platform owners may release disputed claims with fresh MFA. Reassignment still requires a new DNS check.
- Eligible signed-in independent accounts see exact verified matches in My workspaces. Approval is the default. Direct joining must be enabled for each domain with a fresh authenticator code. Users explicitly opt in and confirm a new email code. The server checks DNS again and applies roster, seat and subscription limits. The new role is Staff. Existing staff, disabled records and previously departed members cannot bypass access decisions this way. Domain removal stops further discovery without revoking existing memberships.
- In Platform Admin → Email provider rules, review the built-in lists and add public or disposable domains. Rules cover subdomains. The lists are curated and not exhaustive. Public mailboxes may register but cannot be claimed. Known disposable addresses cannot create new accounts. Existing credentials continue working. Applying a restrictive rule invalidates affected verification records. Removing the rule requires a new verification before discovery resumes.
- Duplicate names are checked after Unicode, case and whitespace normalization. Similar spelling, common legal suffixes and existing verified mailbox domains flag self-service requests for review even under open registration. No fuzzy match merges accounts or grants membership.

## Security settings and ownership

Back up the hosted database before deploying. The app stores policies and requests in existing workspace state. No manual SQL import is required. Open /workspaces.html#security after signing in.

- The default requires authenticator MFA for privileged users, delegated auditors and local password sign-ins. The Organization Owner can extend it to everyone or selected roles and individuals. The strictest applicable policy follows the account across memberships. Personal MFA is available even when optional.
- For transfers, select an active Organization Administrator with an enrolled authenticator. The recipient has seven days to accept or decline in Security settings. Each action requires a fresh code. Ownership remains unchanged until acceptance.
- Platform Owner recovery requires a documented authority check, reason and case reference. Keep evidence outside the app. Acceptance disables the previous owner's membership in that organization. Recovery requires an eligible administrator and does not give the platform operator workspace access.
- Review recent ownership events in Security settings. For a Microsoft platform owner set OWNER_NOTIFICATION_EMAIL to receive platform alerts. Local owners use LOCAL_OWNER_EMAIL. Check the mail gateway and verify notification delivery with test accounts. A delivery warning does not roll back a saved change.
