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

Automatic Graph directory sync and outgoing email are separate integrations. The package includes the existing group CSV reconciliation and notification log.

## Local verification

Use **npm ci**, **npm run build**, and **npm test** in the included source. The tests use synthetic identities and temporary storage. Live Entra consent and managed MySQL connectivity need a test in your GoDaddy account.
