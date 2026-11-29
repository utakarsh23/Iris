# Server Setup Guide

How to set up a fresh Linux server to run several Node.js backends. Follow it top to bottom on a new machine.

No secrets in this file. The IP address, username and key live in `SERVER_ACCESS.md`, which git ignores.

---

## The big picture

```
            Internet
               │
     ┌─────────▼──────────┐
     │  Caddy (port 80/443)│  ← the front door: HTTPS + routes each domain to the right app
     └───┬───────┬───────┬─┘
         │       │       │
     ┌───▼──┐ ┌──▼───┐ ┌─▼────┐
     │ Iris │ │ App2 │ │ App3 │   ← your Node backends, each on its own port (3000, 3001, …)
     └──────┘ └──────┘ └──────┘
         ▲       ▲       ▲
         └───────┴───────┘
               pm2               ← the babysitter: keeps every app running, restarts on crash/reboot

     RAM (1 GB) + Swap (2 GB)    ← swap = emergency memory on disk so nothing crashes when RAM is full
```

---

## 1. Create the VM (Azure for Students)

Use the normal **Virtual machines → Create → Azure virtual machine** form. The "Free account virtual machine" shortcut only offers Windows.

| Setting | Value | Why |
|---|---|---|
| Region | **India South Central** | Azure for Students only lets you deploy in certain regions. Check Policy → Authoring → Assignments → "Allowed resource deployment regions". |
| Availability | No infrastructure redundancy required | Redundancy costs extra |
| Image | Ubuntu Server 24.04 LTS x64 Gen2 | LTS = supported for 5 years |
| Size | **Standard_B2ats_v2** (or B1s) | Covered by the free 750 hours a month. The default D2s_v3 costs about $77 a month. |
| Auth | SSH public key → generate new, download the `.pem` | Safer than a password |
| Inbound ports | 22, 80, 443 | SSH, HTTP, HTTPS |
| OS disk | **Premium SSD, 64 GiB** | The free offer covers P6 (64 GiB). A 30 GiB disk is a different, paid tier. |
| Network security group | Basic | |
| Delete public IP/NIC with VM | ✅ | Avoids leftover charges |
| Auto-shutdown | Off | Backends must run 24/7 |
| Backup | Off | Costs money |

After creating it:

```bash
mv ~/Downloads/<key>.pem ~/.ssh/
chmod 400 ~/.ssh/<key>.pem        # ssh refuses keys that other users can read
ssh -i ~/.ssh/<key>.pem <user>@<ip>
```

---

## 2. Swap: extra memory on disk

### What it is
RAM is fast but small (1 GB here). **Swap** is a file on the disk that Linux uses as overflow memory when RAM fills up. It's much slower than RAM, but it stops the server crashing.

### Why we need it
Each Node backend uses roughly 80–150 MB of RAM. Five of them plus Ubuntu itself is close to 1 GB. Without swap, when RAM runs out Linux's **OOM killer** (out-of-memory killer) picks a process and kills it, so one of your backends would just die. With swap, things slow down a little instead.

### Commands
```bash
sudo fallocate -l 2G /swapfile          # reserve a 2 GB file on disk
sudo chmod 600 /swapfile                # only root can read it (it can hold memory contents)
sudo mkswap /swapfile                   # format it as swap
sudo swapon /swapfile                   # start using it now
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab   # turn it on automatically at every boot
```

### Swappiness
```bash
echo 'vm.swappiness=10' | sudo tee -a /etc/sysctl.conf
sudo sysctl -p
```
`swappiness` (0–100) controls how eagerly Linux moves memory into swap. The default of 60 swaps early. **10** means "only use swap when RAM is nearly full", which keeps things fast.

### Check
```bash
free -h        # the Swap row should show 2.0Gi
```

---

## 3. System update and basic tools

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y git build-essential curl
```

| Package | Why |
|---|---|
| `git` | Pull your code from GitHub |
| `build-essential` | C/C++ compilers. Some npm packages (bcrypt, sharp, …) compile native code when installed. |
| `curl` | Download things from the command line |

If it asks about restarting services, press Enter to accept the defaults.

---

## 4. Node.js

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
node -v
```
Ubuntu's built-in Node is old, so we add NodeSource's package source to get Node 24 LTS.

---

## 5. pm2: keeps your apps running

### What it is
If you run `node dist/index.js` over SSH, the app **dies when you close the terminal**, and it doesn't restart if it crashes. **pm2 is a process manager.** It runs your apps in the background and watches them:

- Runs apps in the background, so you can close SSH
- **Restarts an app automatically** if it crashes
- **Starts all apps again after a server reboot** (once `pm2 startup` + `pm2 save` are done)
- Collects logs per app (`pm2 logs iris`)
- Shows CPU and RAM per app (`pm2 list`, `pm2 monit`)

### Install
```bash
sudo npm install -g pm2       # -g = global, so the `pm2` command is available everywhere
```

### Start on boot: the `env PATH=...` command
```bash
pm2 startup
```
This doesn't change anything. It **prints** a command for you to run, like:
```bash
sudo env PATH=$PATH:/usr/bin /usr/lib/node_modules/pm2/bin/pm2 startup systemd -u <user> --hp /home/<user>
```

What each part does:

| Part | Meaning |
|---|---|
| `sudo` | Needs admin rights because it creates a system service |
| `env PATH=$PATH:/usr/bin` | `sudo` resets PATH (the list of folders where commands are found). This adds `/usr/bin` back so it can find `node`. |
| `/usr/lib/node_modules/pm2/bin/pm2` | The full path to pm2, because `sudo` might not find it otherwise |
| `startup systemd` | Create a **systemd service**. systemd is Linux's boot manager: it starts things when the machine boots. |
| `-u <user>` | Run pm2 as your user, not root (safer) |
| `--hp /home/<user>` | Your home folder, where pm2 keeps its app list in `~/.pm2` |

Check that it worked:
```bash
systemctl is-enabled pm2-<user>    # should print: enabled
```

### Everyday use
```bash
pm2 start dist/index.js --name iris    # start an app and give it a name
pm2 list                               # see all apps, status, RAM
pm2 logs iris                          # live logs (Ctrl+C to exit)
pm2 restart iris                       # after deploying new code
pm2 stop iris / pm2 delete iris
pm2 save                               # ⚠️ remember the current app list for reboot
```
**Always run `pm2 save` after starting or removing an app.** Otherwise a reboot brings back the old list.

---

## 6. Caddy: the front door (reverse proxy + HTTPS)

### What it is
Your backends listen on ports like 3000 and 3001, but browsers and apps expect **port 443 (HTTPS)**, and only one program can use port 443. **Caddy sits on 80/443 and forwards each request to the right backend.** That's called a **reverse proxy**.

```
https://iris.yourdomain.com  ─┐
https://app2.yourdomain.com  ─┼─► Caddy ─► localhost:3000 (Iris)
                              │          ─► localhost:3001 (App2)
```

### Why Caddy (instead of nginx)
- **Automatic HTTPS.** It gets free certificates from Let's Encrypt and renews them by itself, with no certbot or cron jobs.
- The config is a few lines.

### Install
```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```
The first two `curl` lines add Caddy's **signing key** (so apt can verify the download is genuine) and Caddy's **package source**. Then apt installs it like any other package. Caddy runs as a systemd service automatically.

### Config: `/etc/caddy/Caddyfile`
With a domain (HTTPS is automatic, and DNS A records must point at the server's IP):
```
iris.yourdomain.com {
    reverse_proxy localhost:3000
}

app2.yourdomain.com {
    reverse_proxy localhost:3001
}
```
Without a domain (plain HTTP on the IP, for testing):
```
:80 {
    handle_path /iris/* {
        reverse_proxy localhost:3000
    }
}
```
Apply the changes:
```bash
sudo nano /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

---

## 7. Deploy your apps

See **`DEPLOYMENT.md`**.

---

## 8. Verify everything

```bash
node -v && pm2 -v && caddy version && free -h
systemctl is-enabled pm2-<user>     # enabled
systemctl status caddy              # active (running)
```

---

## 9. Monitoring (optional, free)

- **UptimeRobot**: checks `https://<app>/health` every 5 minutes and emails you if an app goes down. Give each backend a `/health` route that returns 200.
- Check spending: Azure Portal → Cost Management → Cost analysis.
