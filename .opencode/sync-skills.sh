#!/usr/bin/env bash
# Installs the shared Spenmate skills from the canonical GitHub repository into
# the local skill root read by OpenChamber/OpenCode.
#
# Usage: .opencode/sync-skills.sh
# Env:   SPENMATE_SKILL_REF (default origin/main), SPENMATE_SKILLS_DIR (default ~/.agents/skills)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REF="${SPENMATE_SKILL_REF:-origin/main}"
DEST="${SPENMATE_SKILLS_DIR:-$HOME/.agents/skills}"

read_source() {
  if [[ "${SPENMATE_AGENT_SOURCE:-}" == local ]]; then
    cat "$ROOT/$1"
  else
    git -C "$ROOT" show "$REF:$1"
  fi
}

registry="$(read_source agents/registry.json)"
skills="$(node -e 'console.log(JSON.parse(process.argv[1]).sharedSkills.join("\n"))' "$registry")"
while IFS= read -r skill; do
  source="skills/$skill/SKILL.md"
  content="$(read_source "$source")"
  node --input-type=module - "$ROOT/agents/check-model-policy.mjs" "$source" "$content" <<'JS'
    const { checkFrontmatter } = await import(process.argv[2]);
    const problems = checkFrontmatter(process.argv[3], process.argv[4]);
    if (problems.length) throw new Error(problems.join("\n"));
JS
  mkdir -p "$DEST/$skill"
  printf '%s\n' "$content" > "$DEST/$skill/SKILL.md"
  echo "installed $skill -> $DEST/$skill/SKILL.md"
done <<< "$skills"
