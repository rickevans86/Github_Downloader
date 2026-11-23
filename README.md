# GitHub Downloader

Windows Electron application that creates timestamped ZIP archives of GitHub repositories, Git history, published releases and release assets.

## Features

- Enter a GitHub repository URL or `owner/repo`.
- Enter a GitHub personal access token for private repositories; optionally save it encrypted using Windows safeStorage.
- Automatically remember successfully archived repositories.
- Select multiple previous repositories with checkboxes and archive them again.
- Choose and remember the destination folder.
- Clone the default branch and create a Git mirror containing all Git refs.
- Download release metadata and attached assets.
- Create ZIPs named `owner_repo(YYYYMMDD-HHMM).zip` using local Windows time.

## Requirements

Windows 10/11, Node.js/npm, and Git for Windows available on PATH.

## Run

```powershell
npm install
npm start
```

## Build Windows installer and portable executable

```powershell
npm install
npm run build:win
```

Build output goes into `dist/`. The Windows build has not been tested here.

## Usage

Paste a GitHub repository URL, enter a read-only token if needed for a private repository, choose the output folder and click **Create selected ZIP archives**. Select previously downloaded repositories with checkboxes to archive them again.

## ZIP contents

- `source/`: default branch working tree and Git checkout
- `git-mirror.git/`: Git refs and history
- `releases/`: published release metadata and attached downloadable assets
- `repository.json`: repository metadata
- `ARCHIVE_INFO.txt`: archive summary

**Limitations:** Git LFS objects, submodule contents, GitHub Actions artifacts, GitHub Packages, wikis, and deleted releases are not automatically included. Archives are not encrypted. Files with the same minute-based name are not overwritten.

Never commit personal access tokens to GitHub.
