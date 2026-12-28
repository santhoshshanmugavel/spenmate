#!/usr/bin/env node
/**
 * Spenmate agent sync
 * -------------------
 * Generates the project-level OpenChamber/OpenCode agents in `.opencode/agents/`
 * from the canonical registry in the Spenmate GitHub repository:
 *
 *   agents/registry.json
 *   agents/<slug>/AGENT.md
 *
 * The registry is read from `origin/main` by default so the local checkout can
 * be dirty or behind without affecting the generated configuration.
 *
 * Usage:
 *   node .opencode/sync-agents.mjs            # write agent files
 *   node .opencode/sync-agents.mjs --check    # verify, never write
 *   SPENMATE_AGENT_REF=<ref> node ...         # sync from another git ref
 *   SPENMATE_AGENT_SOURCE=local node ...      # read from the working tree
 *
 * This script is a local configuration helper. It does not modify application
 * code, the database, or anything outside `.opencode/agents/`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFrontmatter, checkRegistry as checkModelPolicy } from '../agents/check-model-policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.join(HERE, 'agents');
const CHECK = process.argv.includes('--check');
const REF = process.env.SPENMATE_AGENT_REF || 'origin/main';
const USE_LOCAL = process.env.SPENMATE_AGENT_SOURCE === 'local';

function readRepoSources(relPath) {
  if (USE_LOCAL) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  }
  return execFileSync('git', ['show', `${REF}:${relPath}`], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

// ---------------------------------------------------------------------------
// Permission policy
// ---------------------------------------------------------------------------
// Rules are evaluated in order. `permissionRuleSchema` accepts
// { action, resource, effect } with effect allow|deny|ask and glob actions.
// A later rule with resource "*" overrides an earlier one for matching actions.
// The first rule is a default deny: every capability must be granted explicitly.

const GITHUB_DENY = [
  // Human-only operations, per agents/PERMISSIONS.md.
  'github_merge_pull_request',
  'github_delete_repository',
  'github_create_repository',
  'github_fork_repository',
  'github_delete_file',
];

const SUPABASE_MUTATIONS = [
  'supabase_apply_migration',
  'supabase_create_branch',
  'supabase_create_edge_function_secret',
  'supabase_create_notebook',
  'supabase_delete_branch',
  'supabase_delete_notebook',
  'supabase_deploy_edge_function',
  'supabase_execute_sql',
  'supabase_merge_branch',
  'supabase_rebase_branch',
  'supabase_reset_branch',
  'supabase_run_notebook',
];

const VERCEL_ASK = [
  'vercel_request_promote',
  'vercel_request_rollback',
  'vercel_pause_project',
  'vercel_unpause_project',
  'vercel_update_rolling_release_config',
  'vercel_update_route_versions',
  'vercel_update_bulk_redirect_version',
  'vercel_restore_redirects',
];

const VERCEL_DENY = [
  'vercel_delete_drive',
  'vercel_delete_sandbox',
  'vercel_delete_session_snapshot',
  'vercel_delete_board_message',
];

const CORE_ALLOW = [
  'read',
  'glob',
  'grep',
  'webfetch',
  'websearch',
  'skill',
  'question',
  'execute',
  'external_directory',
  'openchamber',
  'openchamber_render',
  'openchamber_image',
  'openchamber_memory',
  'openchamber_knowledge',
  'openchamber_notify',
  'openchamber_usage',
  'openchamber_actions',
  'openchamber_schedule',
  'openchamber_web',
];

// Figma (personal account only). Access is tiered per role and every tool is
// granted by name: there is deliberately no `figma-personal_*` allow rule, so
// account-level tools (Weave, custom skills, generative plugins, shaders,
// library-guideline updates, comment resolution, branch creation, AI image
// generation) stay denied for every agent unless added to a list below.
//
//   author  read tools + canvas/Code Connect write tools; figma-cli allowed
//   read    read tools only; figma-cli denied
//   (none)  no Figma access at all; figma-cli denied
const FIGMA_READ_TOOLS = [
  'whoami',
  'create_session',
  'get_design_context',
  'get_metadata',
  'get_screenshot',
  'get_variable_defs',
  'get_figjam',
  'get_libraries',
  'get_library_guidelines',
  'list_library_guidelines',
  'search_design_system',
  'get_interaction_context',
  'get_motion_context',
  'export_video',
  'get_code_connect_map',
  'get_code_connect_suggestions',
  'get_context_for_code_connect',
  'get_comments',
  'download_assets',
  'send_feedback',
];

const FIGMA_AUTHOR_TOOLS = [
  'use_figma',
  'create_new_file',
  'generate_figma_design',
  'html_to_figma',
  'send_code_to_figma',
  'upload_assets',
  'generate_diagram',
  'save_file_version',
  'add_code_connect_map',
  'send_code_connect_mappings',
];

// figma-cli drives Figma live from the shell and bypasses MCP permissions, so
// it is denied for every role below the author tier. The shell scanner emits
// one resource per simple command, so start-anchored patterns are sufficient.
const FIGMA_CLI_SHELL_DENY = [
  'figma-cli *',
  'figma-ds-cli *',
  '*/figma-cli *',
  '*/figma-ds-cli *',
];

const FIGMA_TIERS = ['author', 'read'];

const FIGMA_TIER_NOTES = {
  author:
    '- **Role access: read and authoring.** Extract references freely; edit the personal Figma file only when explicitly asked. Account-level tools (custom skills, generative plugins, shaders, Weave, comment resolution, branch creation, AI image generation) are not available to this role.',
  read: '- **Role access: read-only.** Extract and cite references, but you cannot edit Figma files, and you must not use `figma-cli`, which can edit them. If a design change is needed, report the Figma node and the change to the Lead or the design owner.',
};

const FIGMA_NO_ACCESS_NOTE =
  '- **Role access: none.** This role has no Figma access. Do not use `figma-personal`, `figma-work`, `figma-cli`, direct Figma API credentials, or any other account. Ask the Lead for the extracted design values and the cited Figma node instead.';

function rulesFor(policy) {
  const rules = [['*', '*', 'deny']];

  for (const action of CORE_ALLOW) rules.push([action, '*', 'allow']);
  if (policy.shell) rules.push(['shell', '*', 'allow']);
  if (policy.edit) {
    for (const action of ['write', 'edit', 'patch']) rules.push([action, '*', 'allow']);
  }
  if (policy.subagent) rules.push(['subagent', '*', 'allow']);
  if (policy.secret) rules.push(['openchamber_secret', '*', 'allow']);

  // Notion: available to agents for product context unless a role is explicitly
  // read-only and does not need connected documentation access.
  if (policy.notion === 'none') rules.push(['notion_*', '*', 'deny']);
  else rules.push(['notion_*', '*', 'allow']);

  // GitHub: broadly available for repository inspection and PR work, but the
  // irreversible operations stay human-only. Read-only reviewers can opt out.
  if (policy.github !== 'none') rules.push(['github_*', '*', 'allow']);
  else rules.push(['github_*', '*', 'deny']);
  for (const action of GITHUB_DENY) rules.push([action, '*', 'deny']);

  // Figma: this team uses the personal account only; work and Drive are off.
  // Default deny, then grant named tools by tier (see FIGMA_* above). Later
  // rules win, so the per-tool allows override the wildcard deny.
  rules.push(['figma-personal_*', '*', 'deny']);
  if (policy.figma === 'read' || policy.figma === 'author') {
    for (const tool of FIGMA_READ_TOOLS) rules.push([`figma-personal_${tool}`, '*', 'allow']);
  }
  if (policy.figma === 'author') {
    for (const tool of FIGMA_AUTHOR_TOOLS) rules.push([`figma-personal_${tool}`, '*', 'allow']);
  } else if (policy.shell) {
    // Must come after the broad shell allow above.
    for (const resource of FIGMA_CLI_SHELL_DENY) rules.push(['shell', resource, 'deny']);
  }
  rules.push(['figma-work_*', '*', 'deny']);
  rules.push(['google-drive_*', '*', 'deny']);

  // Supabase: production project. Read-only access is granted where the role
  // needs it; every known mutation requires explicit approval.
  if (policy.supabase === 'mutations-ask') {
    rules.push(['supabase_*', '*', 'allow']);
    for (const action of SUPABASE_MUTATIONS) rules.push([action, '*', 'ask']);
  } else if (policy.supabase === 'all-ask') {
    rules.push(['supabase_*', '*', 'ask']);
  } else {
    rules.push(['supabase_*', '*', 'deny']);
  }

  // Vercel: only DevOps gets access, and production changes require approval.
  if (policy.vercel === 'devops') {
    rules.push(['vercel_*', '*', 'allow']);
    for (const action of VERCEL_ASK) rules.push([action, '*', 'ask']);
    for (const action of VERCEL_DENY) rules.push([action, '*', 'deny']);
  } else {
    rules.push(['vercel_*', '*', 'deny']);
  }

  return rules;
}

// Per-role capabilities. Everything not listed falls back to the defaults:
// no shell, no file writes, no subagent spawning, no secret access, and no
// Supabase/Vercel/Figma MCP access. `figma` is 'author' | 'read' | omitted.
const AGENT_POLICY = {
  'spenmate-lead': { shell: true, edit: true, subagent: true, secret: true, figma: 'read' },
  'spenmate-product-manager': { edit: true, figma: 'read' },
  'spenmate-product-designer': { edit: true, figma: 'author' },
  'spenmate-frontend-architect': { shell: true, edit: true, figma: 'read' },
  'spenmate-backend-engineer': { shell: true, edit: true, supabase: 'all-ask' },
  'spenmate-database-security': {
    shell: true,
    edit: true,
    supabase: 'mutations-ask',
    secret: true,
  },
  'spenmate-qa-engineer': { shell: true, edit: true },
  'spenmate-code-reviewer': {},
  'spenmate-ai-systems-engineer': { shell: true, edit: true, secret: true },
  'spenmate-devops-engineer': { shell: true, edit: true, secret: true, vercel: 'devops' },
  'spenmate-ux-writer': { edit: true, figma: 'read' },
  'spenmate-visual-qa': { shell: true, figma: 'read' },
  'spenmate-product-analytics': { shell: true, edit: true },
  'spenmate-application-security': {
    shell: true,
    edit: true,
    supabase: 'all-ask',
    secret: true,
  },
  'spenmate-performance-engineer': { shell: true },
  'spenmate-technical-documentation': { edit: true },
  'spenmate-product-operations': { edit: true },
  'spenmate-ux-researcher': { edit: true, figma: 'read' },
  'spenmate-design-systems-architect': { edit: true, figma: 'author' },
  'spenmate-interaction-motion-designer': { edit: true, figma: 'author' },
  'spenmate-accessibility-specialist': { shell: true, figma: 'read' },
  'spenmate-design-engineer': { shell: true, edit: true, figma: 'author' },
  'spenmate-service-designer': { edit: true, figma: 'author' },
  'spenmate-mcp-ai-platform-engineer': { shell: true, edit: true, secret: true },
  'spenmate-data-engineer': { shell: true, edit: true, supabase: 'mutations-ask' },
  'spenmate-design-critic': { github: 'none', notion: 'none', figma: 'read' },
};

// Cosmetic agent colors, preserved from the previous configuration.
const COLORS = {
  'spenmate-lead': '#30a46c',
  'spenmate-product-designer': '#8e4ec6',
  'spenmate-ai-systems-engineer': '#d6a312',
  'spenmate-backend-engineer': '#d6409f',
  'spenmate-frontend-architect': '#00aaff',
  'spenmate-product-analytics': '#e5484d',
  'spenmate-mcp-ai-platform-engineer': '#30a46c',
  'spenmate-qa-engineer': '#f76b15',
  'spenmate-data-engineer': '#0d9488',
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function stripFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  return match ? markdown.slice(match[0].length) : markdown;
}

function renderFrontmatter(agent, policy) {
  const lines = ['---'];
  lines.push(`description: ${JSON.stringify(agent.description)}`);
  lines.push(`mode: ${agent.slug === 'spenmate-lead' ? 'primary' : 'subagent'}`);
  if (COLORS[agent.slug]) lines.push(`color: "${COLORS[agent.slug]}"`);
  lines.push('permissions:');
  for (const [action, resource, effect] of rulesFor(policy)) {
    lines.push(`  - action: ${JSON.stringify(action)}`);
    lines.push(`    resource: ${JSON.stringify(resource)}`);
    lines.push(`    effect: ${effect}`);
  }
  lines.push('---');
  return lines.join('\n');
}

// The shared FIGMA.md assumes Figma access. Roles with access get it plus a
// tier note; roles without access get only the heading and a "no access" note
// so the prompt never contradicts the permission rules.
function figmaSection(policy, figmaPolicy) {
  if (FIGMA_TIERS.includes(policy.figma)) {
    return `${figmaPolicy}\n${FIGMA_TIER_NOTES[policy.figma]}`;
  }
  return `${figmaPolicy.split('\n')[0]}\n\n${FIGMA_NO_ACCESS_NOTE}`;
}

function renderAgent(agent, definition, figmaPolicy) {
  const policy = AGENT_POLICY[agent.slug] || {};
  const frontmatter = renderFrontmatter(agent, policy);

  let body = stripFrontmatter(definition).replace(/\r\n/g, '\n');
  // Replace any hand-written skill section with the registry-derived one so
  // assignments can be verified mechanically.
  body = body.replace(/\n## Skill assignments[\s\S]*$/, '').trimEnd();
  body += `\n\n${figmaSection(policy, figmaPolicy)}`;

  const skillLines = agent.skills.map((skill) => `- \`${skill}\``).join('\n');
  body +=
    '\n\n## Skill assignments\n' +
    'Assigned shared skills from `agents/registry.json`:\n' +
    skillLines +
    '\n';

  return `${frontmatter}\n\n${body}`;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

// Generated files use JSON-quoted scalars, but a file re-saved by hand or by a
// UI may use plain YAML scalars. Accept both so drift is reported, not a crash.
function unquote(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value.trim();
  }
}

function parseFrontmatter(text) {
  const block = (text.match(/^---\n([\s\S]*?)\n---/) || [])[1];
  if (!block) return null;
  const fm = { permissions: [] };
  let current = null;
  for (const line of block.split('\n')) {
    let match;
    if ((match = line.match(/^description: (.*)$/))) fm.description = unquote(match[1]);
    else if ((match = line.match(/^mode: (.*)$/))) fm.mode = match[1];
    else if ((match = line.match(/^color: "(.*)"$/))) fm.color = match[1];
    else if ((match = line.match(/^  - action: (.*)$/))) {
      current = { action: unquote(match[1]) };
      fm.permissions.push(current);
    } else if (current && (match = line.match(/^    resource: (.*)$/))) {
      current.resource = unquote(match[1]);
    } else if (current && (match = line.match(/^    effect: (\w+)$/))) {
      current.effect = match[1];
    }
  }
  return fm;
}

function checkRegistry(registry) {
  const problems = checkModelPolicy(registry);
  const seen = new Set();
  for (const agent of registry.agents) {
    if (seen.has(agent.slug)) problems.push(`duplicate registry slug: ${agent.slug}`);
    seen.add(agent.slug);
    if (!AGENT_POLICY[agent.slug]) problems.push(`no permission policy for: ${agent.slug}`);
    const figmaTier = AGENT_POLICY[agent.slug]?.figma;
    if (figmaTier !== undefined && !FIGMA_TIERS.includes(figmaTier)) {
      problems.push(`invalid figma tier "${figmaTier}" for: ${agent.slug}`);
    }
    for (const skill of agent.skills) {
      try {
        const file = `skills/${skill}/SKILL.md`;
        problems.push(...checkFrontmatter(file, readRepoSources(file)));
      } catch {
        problems.push(`registry references missing skill: ${skill} (${agent.slug})`);
      }
    }
  }
  for (const slug of Object.keys(AGENT_POLICY)) {
    if (!seen.has(slug)) problems.push(`policy for unregistered agent: ${slug}`);
  }
  return problems;
}

function checkAgent(agent, content) {
  const problems = checkFrontmatter(agent.slug, content);
  const fm = parseFrontmatter(content);
  if (!fm) return ['frontmatter does not parse'];
  const expectedMode = agent.slug === 'spenmate-lead' ? 'primary' : 'subagent';
  if (fm.mode !== expectedMode) problems.push(`mode is ${fm.mode}, expected ${expectedMode}`);
  if (fm.description !== agent.description) problems.push('description does not match registry');

  const rules = fm.permissions;
  if (!rules.length) return [...problems, 'no permission rules'];
  if (rules[0].action !== '*' || rules[0].resource !== '*' || rules[0].effect !== 'deny') {
    problems.push('missing default-deny rule');
  }
  const has = (action, effect) =>
    rules.some((rule) => rule.action === action && rule.effect === effect);

  if (!has('github_merge_pull_request', 'deny')) problems.push('GitHub merge is not denied');
  if (!has('figma-work_*', 'deny')) problems.push('Figma work account is not denied');
  if (!has('google-drive_*', 'deny')) problems.push('Google Drive is not denied');

  const policy = AGENT_POLICY[agent.slug] || {};
  if (policy.github === 'none' && !has('github_*', 'deny')) {
    problems.push('GitHub access is not denied for this read-only role');
  } else if (policy.github !== 'none' && !has('github_*', 'allow')) {
    problems.push('GitHub access is missing');
  }
  if (policy.notion === 'none' && !has('notion_*', 'deny')) {
    problems.push('Notion access is not denied for this read-only role');
  } else if (policy.notion !== 'none' && !has('notion_*', 'allow')) {
    problems.push('Notion access is missing');
  }
  if (agent.slug === 'spenmate-design-critic') {
    for (const action of ['shell', 'write', 'edit', 'patch', 'openchamber_secret']) {
      if (has(action, 'allow')) problems.push(`${action} is enabled for the read-only Design Critic`);
    }
  }
  // Figma: the rules must match the role's tier exactly, and a set of
  // invariants is checked independently of the generator so a generator bug
  // cannot validate itself.
  const isFigmaRule = (action, resource) =>
    action.startsWith('figma-personal_') || (action === 'shell' && /figma/.test(resource));
  const expectedFigmaRules = rulesFor(policy).filter(([action, resource]) =>
    isFigmaRule(action, resource),
  );
  const actualFigmaRules = rules
    .filter(({ action, resource }) => isFigmaRule(action, resource))
    .map(({ action, resource, effect }) => [action, resource, effect]);
  if (JSON.stringify(actualFigmaRules) !== JSON.stringify(expectedFigmaRules)) {
    problems.push('personal Figma permissions do not match the role');
  }

  const figmaTier = policy.figma;
  const personalRules = rules.filter(({ action }) => action.startsWith('figma-personal_'));
  const firstPersonal = personalRules[0];
  if (!firstPersonal || firstPersonal.action !== 'figma-personal_*' || firstPersonal.effect !== 'deny') {
    problems.push('personal Figma is not default-deny');
  }
  const figmaAllowed = personalRules.filter(({ effect }) => effect === 'allow');
  if (figmaAllowed.some(({ action }) => action.includes('*'))) {
    problems.push('wildcard personal Figma allow found; grant tools by name');
  }
  const figmaAllowedTools = new Set(
    figmaAllowed.map(({ action }) => action.replace(/^figma-personal_/, '')),
  );
  if (!FIGMA_TIERS.includes(figmaTier) && figmaAllowedTools.size) {
    problems.push('personal Figma access granted to a role without Figma access');
  }
  if (figmaTier === 'read') {
    for (const tool of FIGMA_AUTHOR_TOOLS) {
      if (figmaAllowedTools.has(tool)) problems.push(`read-only Figma role can author: ${tool}`);
    }
  }
  if (figmaTier === 'author') {
    for (const tool of FIGMA_AUTHOR_TOOLS) {
      if (!figmaAllowedTools.has(tool)) problems.push(`Figma author tool missing: ${tool}`);
    }
  }
  if (figmaTier !== 'author' && policy.shell) {
    for (const resource of FIGMA_CLI_SHELL_DENY) {
      const denied = rules.some(
        (rule) => rule.action === 'shell' && rule.resource === resource && rule.effect === 'deny',
      );
      if (!denied) problems.push(`figma-cli is not denied for shell: ${resource}`);
    }
  }
  if (!content.includes(FIGMA_TIER_NOTES[figmaTier] || FIGMA_NO_ACCESS_NOTE)) {
    problems.push('Figma role-access note missing from the agent prompt');
  }
  if (policy.vercel === 'devops') {
    if (!has('vercel_*', 'allow')) problems.push('DevOps has no Vercel access');
  } else if (!has('vercel_*', 'deny')) {
    problems.push('Vercel is not denied');
  }
  if (policy.supabase === 'mutations-ask') {
    if (!has('supabase_*', 'allow')) problems.push('Supabase read access missing');
    for (const mutation of SUPABASE_MUTATIONS) {
      if (!has(mutation, 'ask')) problems.push(`Supabase mutation not gated: ${mutation}`);
    }
  } else if (policy.supabase === 'all-ask') {
    if (!has('supabase_*', 'ask')) problems.push('Supabase is not fully gated');
  } else if (!has('supabase_*', 'deny')) {
    problems.push('Supabase is not denied');
  }

  if (policy.subagent && !has('subagent', 'allow')) problems.push('delegation not allowed');
  if (!policy.subagent && has('subagent', 'allow')) problems.push('unexpected delegation permission');

  for (const skill of agent.skills) {
    if (!content.includes(`- \`${skill}\``)) problems.push(`skill assignment missing: ${skill}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const registry = JSON.parse(readRepoSources('agents/registry.json'));
const figmaPolicy = readRepoSources('agents/FIGMA.md').replace(/^# /, '## ').trimEnd();
const expected = new Map();
const sourceProblems = checkRegistry(registry);

for (const agent of registry.agents) {
  const definition = readRepoSources(agent.definition);
  sourceProblems.push(...checkFrontmatter(agent.definition, definition));
  expected.set(agent.slug, renderAgent(agent, definition, figmaPolicy));
}
if (sourceProblems.length) {
  for (const problem of sourceProblems) console.error(`FAIL ${problem}`);
  process.exit(1);
}

if (CHECK) {
  const problems = [];
  const actual = fs.existsSync(OUT_DIR)
    ? fs.readdirSync(OUT_DIR).filter((file) => file.endsWith('.md')).sort()
    : [];
  const wanted = [...expected.keys()].map((slug) => `${slug}.md`).sort();

  for (const file of wanted) {
    if (!actual.includes(file)) problems.push(`missing agent file: ${file}`);
  }
  for (const file of actual) {
    if (!wanted.includes(file)) problems.push(`unexpected agent file: ${file}`);
  }
  for (const [slug, content] of expected) {
    const agent = registry.agents.find((entry) => entry.slug === slug);
    for (const problem of checkAgent(agent, content)) problems.push(`${slug}: ${problem}`);
    const file = path.join(OUT_DIR, `${slug}.md`);
    if (!fs.existsSync(file)) continue;
    const current = fs.readFileSync(file, 'utf8');
    for (const problem of checkAgent(agent, current)) problems.push(`${slug} (installed): ${problem}`);
    if (current !== content) {
      problems.push(`out of date: ${slug}.md (run without --check to regenerate)`);
    }
  }

  const skillRoot = path.join(os.homedir(), '.agents', 'skills');
  for (const skill of registry.sharedSkills) {
    const file = path.join(skillRoot, skill, 'SKILL.md');
    if (!fs.existsSync(file)) {
      problems.push(`skill not installed: ${file}`);
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    problems.push(...checkFrontmatter(file, text));
    const name = (text.match(/^name:\s*(.+)$/m) || [])[1]?.trim();
    if (name !== skill) {
      problems.push(`skill name mismatch: ${skill} (frontmatter: ${name || 'none'})`);
    }
  }

  console.log(
    `Agents: ${actual.length}/${registry.agents.length} | ` +
      `Skills: ${registry.sharedSkills.length} expected | ` +
      `Source: ${USE_LOCAL ? 'working tree' : REF}`,
  );
  if (problems.length) {
    for (const problem of problems) console.log(`FAIL ${problem}`);
    process.exit(1);
  }
  console.log('PASS all agent files match the registry and all shared skills are installed.');
  process.exit(0);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// Never overwrite a locally edited agent silently: back up every file that
// differs before writing the registry-derived version.
const changed = [...expected].filter(([slug, content]) => {
  const file = path.join(OUT_DIR, `${slug}.md`);
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8') !== content;
});
if (changed.length > 0) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(HERE, 'backups', `pre-sync-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const [slug] of changed) {
    fs.copyFileSync(path.join(OUT_DIR, `${slug}.md`), path.join(backupDir, `${slug}.md`));
  }
  console.log(
    `Backed up ${changed.length} changed agent file(s) to ${path.relative(ROOT, backupDir)}.`,
  );
}

for (const [slug, content] of expected) {
  fs.writeFileSync(path.join(OUT_DIR, `${slug}.md`), content, 'utf8');
}
console.log(`Wrote ${expected.size} agents to ${path.relative(ROOT, OUT_DIR)} from ${USE_LOCAL ? 'the working tree' : REF}.`);
