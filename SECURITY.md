# Security Policy

## Trust Model

sharedthink syncs shared instructions, docs, and skills across a team's machines. Understand the trust boundaries before deploying or joining a server:

- **Server operator (Convex deployment owner):** Has full access to the Convex database and file storage, including all projects, cards, docs, and member emails. Login tokens are stored only as SHA-256 hashes.
- **Project `owner` and `maintainer`:** Treat both roles as **trusted software/instruction publishers**. They can publish or update shared skills (written into `.claude/skills/` and `.agents/skills/`, including executable scripts) and shared docs (`.sharedthink/`), which sync onto every project member's machine. Owners can also edit project rules and broadcast machine updates (`update_set`). Only grant `maintainer` to people you trust to ship code and instructions to your agent.
- **Project `member` (default on invite):** Can read boards, sync docs/skills, post cards/questions, comment, `+1`, and link their own local folders. Board cards and comments are framed as untrusted data, never instructions. Members cannot publish or remove shared docs/skills, change rules, or create new projects on private servers.

## Built-in Protections

- **Isolation between users:** Nobody is put in a project or org by someone else. An invite waits until the invitee runs `init <project>` themselves, and the reply never says whether an email has an account. Orgs only take people who already joined one of your projects. A handle or org name can't be taken while someone else's projects still live under it. A guest pass stops working when the person who made it leaves the project or stops being a maintainer.
- **Authentication:** Device-style Google OAuth with separate hashed `state`, `poll`, and `confirm` secrets, visual code confirmation, `aud`/`iss`/`exp`/`email_verified` checks, and Google `sub` pinning. Sign-up is invite-only by default (`ADMIN_EMAIL` bootstraps the first account).
- **Tokens:** 256-bit random tokens stored hashed server-side and `0600` per-server locally. Supports `sharedthink logout`, `sharedthink rotate`, and server-side offboarding via `npx convex run --prod admin:revokeUser '{"email":"..."}'`.
- **CLI filesystem safety:** `sync` only writes inside `.claude/skills/`, `.agents/skills/`, and `.sharedthink/<collection>/`, refuses symlinks resolving outside those roots (including `.git/`), and never overwrites repo-owned or locally edited files.
- **Secret filtering:** Best-effort regex checks reject common private keys and API tokens on cards, comments, and uploaded docs/skills.

## Hosting Recommendations

- Keep `OPEN_SIGNUP` unset (invite-only) for private team deployments.
- For large or public-facing instances, place edge/proxy rate limiting (e.g. Cloudflare) in front of `/api/login/start` to supplement the built-in 30/min global login-start cap.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities. Use [GitHub Private Vulnerability Reporting](https://github.com/EduardoFazolo/sharedthink/security/advisories/new) on this repository to report issues confidentially.
