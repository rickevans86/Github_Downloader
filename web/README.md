# GitHub Downloader for Unraid

This first web version builds locally from the repository. The Windows Electron app is packaged separately.

1. Clone the repository on Unraid. Create the host folders mapped to `/config` and `/backups` and give your container user write access. Compose defaults to Unraid's UID 99 and GID 100. The backup destination filesystem must support hard links.
2. In the checkout, create a local `.env` file with `WEB_PASSWORD` set to a strong password of at least 12 non-space ASCII characters. Optionally set `CONFIG_PATH`, `BACKUP_PATH`, `PUID`, `PGID`, or `TZ`. The defaults are `/mnt/user/appdata/github-downloader`, `/mnt/user/GitHubBackups`, and `Australia/Melbourne`.
3. Run `docker compose up -d --build` from the checkout. Open `http://<unraid-ip>:50926` and sign in as `admin` with that password. This uses HTTP Basic authentication for a trusted LAN. For access beyond that LAN, use a VPN or a TLS proxy.
4. Optional. For private repositories or starred imports, mount a read-only token file with `GITHUB_TOKEN_FILE` pointing to its path inside the container, or place `github-token.txt` in the config share with restricted file permissions. Keep both the token and `.env` out of Git.

The web app can read the Electron app's existing `repositories.json` if you copy it into `/config`. You can point `/backups` at the existing destination to reuse ZIPs in the supported layout. Run one container per backup destination. If using a share with an existing Electron install, avoid scheduling both copies for the same time.

Use the dashboard to manage repositories, import GitHub accounts or stars, and start or cancel backups. Daily backups run while the container is running and use the latest-release-only option. The schedule is saved in `/config`. Backups missed while the container is stopped wait for the next scheduled day. Backup progress and results are held in memory, and the ZIPs persist in `/backups`.
