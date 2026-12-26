# osu!mate osu! login service

This Cloudflare Worker keeps the shared osu! OAuth client secret on the server. It never saves osu! access tokens or refresh tokens. osu!mate stores those tokens locally, encrypted for the current Windows user.

## Deploy

1. In GitHub **Settings → Secrets and variables → Actions**, add these repository secrets:

   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
   - `OSU_CLIENT_ID`
   - `OSU_CLIENT_SECRET`

   Create a Cloudflare API token with permission to deploy Workers. Rotate the OAuth secret first if it has been shared publicly; enter the replacement directly into the GitHub secret field.

2. Deploy once: open **Actions → Deploy osu!mate OAuth Worker → Run workflow**. The first run creates the Worker. Its URL appears in the workflow log and follows the pattern `https://osu-mate-oauth.<your-account>.workers.dev`.

   For local deployment instead, install Node.js, then run `npx wrangler login` from this folder and set the OAuth app values as Worker secrets:

   ```powershell
   npx wrangler secret put OSU_CLIENT_ID
   npx wrangler secret put OSU_CLIENT_SECRET
   ```

   Enter each value when Wrangler prompts, then run `npx wrangler deploy`.

3. In the osu! OAuth app settings, set its callback URL to `<Worker URL>/oauth/callback`.
4. In GitHub **Settings → Secrets and variables → Actions → Variables**, add `OSU_MATE_OAUTH_API_URL` with the Worker URL (without a trailing slash). Release builds embed this public URL; the OAuth secret stays in Cloudflare/GitHub secrets.
5. Add the Actions variable `DEPLOY_OSU_MATE_OAUTH` with value `true` to deploy future Worker changes automatically when they reach `main`.

For a local desktop build, set the same `OSU_MATE_OAUTH_API_URL` environment variable before running the Tauri build.
