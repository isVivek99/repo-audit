# repo-audit

A local page that shows which git repos, `node_modules` folders, tool caches and agent skills on your machine you can free up, and lets you remove them. It is plain Node: no AI, no accounts, no network access, no dependencies.

Works on **macOS and Linux**. Needs Node 18+, `git` and `du`. Not supported on Windows.

```sh
git clone https://github.com/isVivek99/repo-audit.git && cd repo-audit
```

```sh
node server.mjs            # scans your home folder
node server.mjs ~/code     # or only the folders you give it
PORT=5000 node server.mjs  # change the port (default 4378)
```

Then open http://127.0.0.1:4378.

## What it shows
- **Repos:** how long each has been idle (later of last commit and last file edit), its size, its `node_modules` size, and risk chips: uncommitted files, unpushed commits, no remote, or living inside a dot-folder (`~/.something/`). A repo with none of those is marked safe to remove.
- **Caches:** uv, pip, npm, Yarn, pnpm, Hugging Face, Playwright (and Homebrew on macOS), listed only if they exist.
- **Skills:** folders in `~/.claude/skills`, `~/.codex/skills` and `~/.agents/skills`. If Claude Code session logs exist (`~/.claude/projects`) it counts how often each skill was used; otherwise usage is shown as unknown.

## Safety
- Nothing is deleted with `rm`. "Remove" moves the folder to the Trash (`~/.Trash` on macOS, the freedesktop Trash on Linux, so your file manager can restore it). Empty the Trash to actually free the space. The only exception is uv, whose cache is cleaned with `uv cache prune` / `uv cache clean`.
- Undo in the page works until you stop the server. After that, restore from the Trash.
- It only acts on repos from its own scan. It will not trash the repo it runs from.
- The server listens on 127.0.0.1 only, checks the Host header, and needs a random per-run token for every action.
- Scanning is read-only: it runs `git log/status/rev-list`, and `du`.
- A repo on a different disk than your Trash cannot be moved; the page reports that instead of deleting it.

## Test
`node test.mjs` runs the server against a throwaway home folder and checks scan, refusal of outside paths, trash and undo.

## License
MIT
