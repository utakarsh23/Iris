# Deployment Guide

How to deploy a Node/TypeScript backend to the server, and how to update it afterwards.

Do the one-time server setup (swap, Node, pm2, Caddy) first, following `SERVER_SETUP.md`. Server IP, username, key and the list of deployed apps are in `SERVER_ACCESS.md`, which git ignores.

---

Example: Iris. Replace the names, paths and port for other apps.

## First-time deploy

**a) MongoDB Atlas:** Network Access → Add IP Address → the server's public IP. Without this, the app can't connect to the database.

**b) On the server: get the code and build it**
```bash
mkdir -p ~/deployments && cd ~/deployments
git clone https://github.com/<user>/<repo>.git
cd <repo>/backend
npm ci                    # installs the exact versions from package-lock.json, dev tools included
npm run build             # compiles TypeScript src/ → dist/
ls dist                   # must show index.js
```
`dist/` is gitignored, so it **never comes with a clone**. You always have to build on the server.

**c) On your Mac: copy the secrets** (`.env` is never on GitHub)
```bash
scp -i ~/.ssh/<key>.pem ./backend/.env <user>@<ip>:~/deployments/<repo>/backend/.env
```
Then on the server:
```bash
sed -i 's/^NODE_ENV=.*/NODE_ENV=production/' .env
chmod 600 .env            # only your user can read it
ls -a                     # .env is hidden from a plain `ls`
```

**d) Start it with pm2**
```bash
pm2 start dist/index.js --name <app>
pm2 save                  # ⚠️ so it comes back after a reboot
pm2 logs <app>            # check for "connected" / "running on port …", then Ctrl+C
```

**e) Expose it through Caddy.** Add a block to `/etc/caddy/Caddyfile`:
```
<ip-with-dashes>.sslip.io {
    reverse_proxy localhost:<port>
}
```
```bash
sudo systemctl reload caddy
curl https://<ip-with-dashes>.sslip.io/health
```
`sslip.io` is a free service that turns an IP address into a domain name (`1-2-3-4.sslip.io` → `1.2.3.4`), so Caddy can get real HTTPS without you buying a domain. With several apps, use subdomains such as `app2.1-2-3-4.sslip.io`. Those also work.

**f) Point your clients** (menubar `.env`, Siri Shortcuts, frontend) at the new URL, and **turn off the old host** (Render and so on). Two copies running means scheduled jobs and email processing happen twice.

## Updating after you push new code
```bash
cd ~/deployments/<repo> && git pull
cd backend && npm ci && npm run build
pm2 restart <app>
```

## Automatic deploys (GitHub Actions)

`.github/workflows/deploy-backend.yml` runs the update steps above automatically **on every push to `main` that changes `backend/`**. You can also start it by hand: GitHub → Actions → "Deploy backend" → Run workflow.

How it works:
```
git push → GitHub starts a temporary Linux machine → it SSHes into your server with a deploy key
        → git pull → npm ci → npm run build → pm2 restart → curl /health
        → green ✅ if /health answers, red ❌ (and an email from GitHub) if any step fails
```

### One-time setup

**1. Make a separate key just for GitHub** (on your Mac). Don't reuse your personal key: if this one ever leaks, you can delete it without locking yourself out.
```bash
ssh-keygen -t ed25519 -f ~/.ssh/iris-deploy -N "" -C "github-actions-deploy"
```

**2. Allow that key on the server**
```bash
ssh-copy-id -i ~/.ssh/iris-deploy.pub -o "IdentityFile ~/.ssh/iris-key-to-azure-server.pem" <user>@<ip>
ssh -i ~/.ssh/iris-deploy <user>@<ip> 'echo works'     # test it
```

**3. Get the server's fingerprint**, so GitHub can verify it's really your server and not an impostor:
```bash
ssh-keyscan -H <ip>
```

**4. Add 4 secrets:** GitHub repo → Settings → Secrets and variables → Actions → New repository secret

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | the server IP |
| `DEPLOY_USER` | the server username |
| `DEPLOY_SSH_KEY` | the whole contents of `~/.ssh/iris-deploy` (the private key, **not** `.pub`), from `-----BEGIN` to `END-----` |
| `DEPLOY_KNOWN_HOSTS` | the output of step 3 |

Or use the CLI: `gh secret set DEPLOY_SSH_KEY < ~/.ssh/iris-deploy` (and so on for the others).

**5. Push** a change under `backend/` and watch it run in the Actions tab.

### Notes
- Secrets are never shown in logs and aren't available to pull requests from forks, so this is safe on a public repo.
- The server's copy of the repo must have **no local edits**, or `git pull` fails. Never edit code on the server. Change it on your Mac and push.
- `.env` is **not** deployed by this workflow. Update secrets by hand with `scp` (see `SERVER_ACCESS.md`).

## Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| `Cannot find module dist/index.js` | Never built (`dist/` isn't in git) | `npm run build` |
| `This is not the tsc command you are looking for` | An unrelated npm package called `tsc` got installed and replaced TypeScript's real `tsc` command | `git checkout -- package.json package-lock.json && rm -rf node_modules && npm ci` |
| `scp: No such file or directory` | Wrong destination path | Check the path on the server with `pwd` |
| HTTPS: `tlsv1 alert internal error` | Caddy hasn't got the certificate yet | Wait 10–30 seconds and retry |
| Port 80 shows Caddy's welcome page | Caddy didn't reload its config | `sudo systemctl reload caddy` |
| Azure: `RequestDisallowedByAzure` | Region not allowed for a student subscription | Use an allowed region (check Policy) |
