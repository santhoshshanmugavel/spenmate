# Default AI: PAUSED — NOT CANCELLED

Owner decision, 2026-12-22, for budget reasons. May resume in about six months. **No automatic restart: only the owner can resume it.**

## Rules while paused
- Do not implement, fix, test or ship the OpenCode platform-default AI.
- Do not add another AI provider, subscription or paid service.
- Do not change BYOK as part of this.

## Where things stand
- The committed default AI does not work: it lacks the `x-opencode-session` header.
- The fixes (that header, safer logging and errors, the OpenAI/Gemini BYOK tool round trip) and migrations `20261222000010`–`000016` are **not in GitHub**. They sit uncommitted in the owner's local `main` checkout. Do not stash, reset or clean it.
- Some of those migrations are security fixes that are not about AI. Ask the owner how to handle them.
- Pausing switched nothing off in production.

## To resume (after the owner says so)
1. Read the [Notion feature page](https://app.notion.com/p/43e3d7cf72b78175b246f1a9105df590), then check all branches, worktrees and uncommitted changes.
2. Confirm the budget, and that OpenCode's terms allow one shared key for end users.
3. Check: credential logging, the session header, pending production migrations, privacy policy wording, spend limit.
4. Get the owner's approval, then plan.
