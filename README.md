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

## How it works

```
 1 Scan  ──▶  2 Measure  ──▶  3 You choose  ──▶  4 Trash
 walk the     git + du for     idle time, size    items are moved,
 folders      each repo        and risk chips     never deleted
```

**1. Finding repos.** The server walks the folders you start it with (your home folder by default), up to 5 levels deep. A folder that contains `.git` is a repo, and the walk does not go inside it. It skips `node_modules`, `Library`, `.cache`, `.cargo`, `.venv`, `dist`, `build` and similar, plus the Trash. Symlinks are not followed. Scanning is read-only.

**2. What it measures.**

| Column | Where it comes from |
|---|---|
| Idle | The later of the last commit date (`git log`) and the newest file edit in the working tree (3 levels deep, ignoring `node_modules` and `.git`) |
| Size, node_modules | `du -sk` on the repo and on its `node_modules` |
| Uncommitted | Number of lines from `git status --porcelain` |
| Unpushed | `git rev-list --count @{u}..HEAD`, the commits not on the upstream branch |
| No remote | `git remote get-url origin` fails, so the only copy is on this disk |
| In a tool folder | The repo sits inside a dot-folder such as `~/.something/`, which usually means a tool installed it |

A repo with nothing uncommitted, nothing unpushed and a remote is marked **safe to remove**, because a copy exists elsewhere. Anything else gets a warning chip, and the Trash dialog asks you to confirm you accept losing that work.

**3. Caches and skills.** Known tool caches are listed only if the folder exists, and sizes are measured in the background because a big cache can take 20 seconds. uv is cleaned with its own `uv cache prune` or `uv cache clean`; the others are moved to the Trash. Prune only removes entries no environment uses, so it often frees little; Clean all empties the cache. Skills are the folders in `~/.claude/skills`, `~/.codex/skills` and `~/.agents/skills`. If Claude Code session logs exist, the server counts how many times each skill was called. Without them, usage shows as unknown, not zero. A folder that another install links to cannot be removed until the links go.

**4. What "remove" really does.** Nothing is ever deleted with `rm`. Each item is renamed into the Trash: `~/.Trash` on macOS, and the freedesktop Trash (`~/.local/share/Trash`, with a `.trashinfo` record) on Linux, so your file manager can restore it. Items move one at a time, and each row leaves the page as soon as its move succeeds. **The disk space comes back only after you empty the Trash.** Undo works until you stop the server. If the Trash is on a different disk than the folder, the move is refused and reported.

**Safety checks**
- The server listens on `127.0.0.1` only and rejects any other Host header (blocks DNS rebinding).
- A random per-run token must accompany every request, so another website cannot trigger a delete.
- Only paths from the latest scan can be trashed, and the tool will not trash the repo it runs from.
- Scanning only runs `git log`, `status`, `rev-list`, `remote`, `rev-parse` and `du`. Nothing is written until you confirm.

It does not use AI, make network requests or send data anywhere. Idle time and risk chips are signals, not a verdict on what is important; the decision is yours.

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
