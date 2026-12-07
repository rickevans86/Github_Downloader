# GitHub Downloader

GitHub Downloader archives GitHub repositories into timestamped ZIPs on Windows. Repository ZIPs contain the default-branch working files and a bare Git mirror. GitHub releases and their assets are saved in separate ZIPs.


For the separate Docker web app, see [Unraid setup](web/README.md).
## Install on Windows

1. Open a successful **Build Windows Electron App** run in [GitHub Actions](https://github.com/rickevans86/Github_Downloader/actions/workflows/build-windows.yml). Sign in to GitHub with access to the repository.
2. Download the **Github-Downloader-Windows** artifact and extract it. You can then either run the **Setup** executable to install the app, run the **Portable** executable directly, or extract the **zip** build to a folder and run `GitHub Downloader.exe` from there. All are unsigned x64 Windows builds and include Git for Windows. The zip build keeps Git for Windows as real files beside the executable with no self-extraction, so prefer it if the portable build reports that it cannot start the bundled Git executable. Node.js and a system Git installation are used for development.

The artifact becomes available after a successful run on a self-hosted Windows x64 runner and is retained for 30 days.

## Back up repositories

1. Enter a GitHub repository URL or `owner/repo`. Select up to 1,000 repositories per batch using the repository list checkboxes. To add every repository owned by an account at once, enter a GitHub username or organisation (or a profile URL) and click **Add all from user**. This adds all repositories owned by that account, forks included; with a token that belongs to the same account it also finds private repositories. Tick **Keep syncing this account's new repositories on the daily backup** before adding to have the scheduled backup pick up repositories created later. To import every repository your token has starred, click **Add starred repos**; this uses the saved token, or a token entered in the token field. Tick **Also add newly starred repositories on the daily backup** under the schedule to re-import starred repositories on each scheduled run.
2. For a private repository, enter a token with read access. A fine-grained token needs access to the repository and **Contents: Read** permission. Public repositories work with the field blank and **Use saved token** unchecked.
3. To share a token between machines, click **Save shared token**. **Clear saved token** deletes the shared token for every machine using that copy of the app.
4. The default destination is the `Downloads` folder beside the executable. Use **Browse** to select another local NTFS folder if needed, or **Use default** to return to the folder beside the executable, then click **Create selected ZIP archives**. The app archives repositories in sequence. **Cancel** stops the current archive and skips the rest of the batch. **Open folder** opens the destination after a ZIP is saved.

Each repository has an `owner_repo` folder inside the destination. If Git refs and the default branch match the latest backup, the app skips the repository ZIP and still checks for new releases. An older ZIP without a stored fingerprint needs one new backup to establish a baseline. Repository ZIPs use GitHub's repository spelling and local time, such as `rickevans86_Github_Downloader(20261124-1430).zip`. If that filename already exists, keep the existing archive and retry in a different minute or choose another folder. The destination must support hard links so a completed ZIP can be published without overwriting an existing file. Large backups need space for staging in the system temporary directory and for the ZIP in the destination.

## Archive contents

- `source/` contains the default branch's working files. Symbolic links are represented as files containing their targets for Windows compatibility. Repositories with paths that Git for Windows cannot check out can fail to archive.
- `git-mirror.git/` is a bare Git mirror with the refs advertised by GitHub, including branches, tags, and their reachable history. Use `git clone path/to/git-mirror.git` after extracting the archive to create a working copy.
- `repository.json` and `ARCHIVE_INFO.txt` describe the repository and archive.

The ZIP is unencrypted. Git LFS content, submodule repositories, wikis, Actions artifacts, Packages, issues, pull request discussion, and attachments linked from Markdown are outside the backup. Git LFS pointer files and submodule references remain in the Git mirror. Deleted releases and refs unavailable to the authenticated user are outside the archive.

## Develop and build

Use Node.js 22 and Git. Run the following from a Windows checkout.

```powershell
npm ci
npm test
npm start
npm run build:win
```

The build produces an NSIS installer and a portable executable in `dist/`. The GitHub workflow runs the same tests before packaging and checks for both executables before uploading the artifact.

## Release ZIPs

Use **Download only the latest release** to download only the published release GitHub marks as latest. Existing release ZIPs are kept. With the checkbox off, the app checks all visible releases.

Each release is saved as `Downloads/owner_repo/Releases/<version-tag>.zip` (or under the destination you select with **Browse**). Each ZIP contains the release and asset metadata and the attached files visible to your credentials. Later backups add new release IDs and skip existing ZIPs. On the next backup, existing ID-named ZIPs for visible releases are renamed using their version tags without redownloading. Tags that collide after Windows filename sanitisation get an ID suffix. To capture edits or replacement assets for a saved release, move its ZIP out of that folder and back up again. The first run with this layout saves visible releases separately from any older combined backups.

## Shared settings

Run the same portable executable from a network folder to share its settings. The app reads `repositories.json`, `owners.json` and `github-token.txt` beside the executable. The list is a JSON array of repository names in `owner/repo` format. `owners.json` is a JSON array of the GitHub usernames or organisations whose new repositories scheduled backups keep in sync. Reload the app to see list changes made by another machine. Updating the list or token requires write permission to the network folder. If there is no shared list yet, the first list edit seeds it from that machine's previous local list. The destination selected via **Browse** is still a local preference.

`github-token.txt` contains the token in plain text. Restrict read access to the file and use a fine-grained token with read-only Contents access. A previously saved Windows-encrypted token remains usable on the machine that saved it until you replace or clear it there.

## LAN repository entry

Turn on **Start LAN server** while the app is open. Open the shown address on another device on the same trusted network, enter the access code shown in the app, and submit a GitHub repository URL. To add every repository owned by an account instead, enter a username or organisation and tick **Add every repository owned by this account** on the page (forks included; private repositories use the app's saved token). A separate **Add starred repos** button on the page imports every repository the app's saved token has starred. The app updates the shared list without starting a backup. The server uses HTTP port `50926` on a private IPv4 address and generates a fresh access code on each start. On a host with more than one network (for example a Hyper-V machine with virtual switches), pick the reachable address under **Network address** before starting — avoid isolated adapters that other devices cannot reach. The choice is remembered. Select **Allow LAN additions without an access code** before starting the server to let anyone who can reach the page add repositories. Stop the server before changing this option. Windows Firewall may require allowing access on private networks.

## Scheduled backups

Enable **Run a daily backup**, choose a local time and click **Save schedule**. The schedule is saved on this computer. The app backs up the shared repository list using its saved token, if present, and downloads latest releases only. Leave the app open at the scheduled time. If you added accounts with **Keep syncing this account's new repositories on the daily backup**, each scheduled run first adds any new repositories those accounts have created to the shared list, then backs everything up. The synced accounts are listed under the schedule; use **Stop syncing accounts** to clear them. An account that cannot be read at that moment is skipped so the backup still runs. If a backup is already running, the scheduled one waits until it finishes. Opening the app after the scheduled time schedules the next daily run.

## Bundled Git for Windows

Windows builds include the unmodified Git for Windows MinGit distribution and its third-party notices under `resources/git`. The build script pins and verifies the official archive before packaging. See the bundled `LICENSE.txt`, the component licenses, and `THIRD_PARTY_SOURCES.txt` for [Git source code](https://github.com/git-for-windows/git/tree/v2.56.1.windows.1) and [build and dependency sources](https://github.com/git-for-windows/build-extra).
