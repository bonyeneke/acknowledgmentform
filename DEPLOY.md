# Staff Acknowledgments on GoDaddy

Use this ZIP with **GoDaddy Node.js Hosting**. The app runs on Node.js 22, uses GoDaddy’s managed MySQL for private records and attachments, and signs staff in directly with Microsoft Entra.

## Upload the ZIP

In your GoDaddy Node.js Hosting dashboard, select **Upload ZIP**, choose **staff-acknowledgments-godaddy.zip**, and deploy. The ZIP contains package.json, the start and build commands, and the application at its root. GoDaddy installs the dependencies and supplies the PORT and DB environment variables. The app displays a setup page until Entra and MySQL are configured. [GoDaddy upload guide](https://www.godaddy.com/en-uk/help/upload-my-ai-generated-app-to-nodejs-hosting-42987)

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

The server checks every minute without a signed-in browser and after admin saves. Only staff with enabled local Entra sign-in in the matching tenant qualify. Use their correct work email. New assignments trigger a separate notification. Existing and imported assignments enter the reminder schedule without a new assignment blast. The first eligible run after 08:00 Africa/Lagos can contact all outstanding staff. Each person receives one summary per organization per reminder run. A new assignment email counts towards that item's interval. Daily schedules use calendar days. Hourly schedules use elapsed hours. Existing custom frequencies are preserved. Declines remain outstanding until acknowledgment and agreement are both recorded.

In Settings choose the interval. Notifications shows the most recent 500 email attempts per organization. Refresh log reads history without sending. Send due emails can run before 08:00 but respects prior sends and retry delays. Failed attempts retry after 15 minutes with exponential backoff up to one day. A gateway receipt confirms acceptance only. After an ambiguous timeout or crash, a retry may duplicate an accepted message. History and send times use separate MySQL records and are not included in browser backups.

Before importing real staff, test with one enabled test account and a new assignment. Check the receipt and inbox, leave the item outstanding through the next scheduled run, then complete both steps and confirm the reminders stop.

## Local verification

Use **npm ci**, **npm run build**, and **npm test** in the included source. The tests use synthetic identities and temporary storage. Live Entra consent and managed MySQL connectivity need a test in your GoDaddy account.

## Organization roles

The application owner is configured through OWNER_TENANT_ID and OWNER_OBJECT_ID. Under Settings → Access rights, the owner or organization administrator assigns one role per person per organization. Enable sign-in separately after verifying the Entra identity.

- Organization Administrator manages organization staff, permissions, content, reports, notifications and settings. Only the owner can manage organizations, change tenant IDs or import a migration backup.
- IT Administrator can enable or disable existing linked Staff and Partner sign-ins. They cannot link new accounts, edit roles or read assignments.
- Notification Coordinator can review email attempts and trigger due messages. They cannot edit settings or read response records.
- Reports Viewer can view and export response reports, including decline reasons.
- Partner and Staff can review their own assignments and respond.

Only Partner and Staff have personal response access. Administrative and reporting roles do not inherit it. The demo previews permissions locally and is unsuitable for confidential data.
