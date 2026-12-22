#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const selectionFields = ['model', 'variant', 'defaultModel', 'defaultVariant', 'fallback',
  'fallbackModel', 'fallbackVariant', 'default_model', 'fallback_model'];

export function checkRegistry(registry) {
  const problems = [];
  for (const entry of [registry, ...(registry.agents ?? [])]) {
    for (const key of selectionFields) {
      if (Object.hasOwn(entry, key)) problems.push(`${entry.slug ?? 'registry'}: remove ${key}`);
    }
  }
  return problems;
}

export function checkFrontmatter(name, text) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!block) return [`${name}: missing frontmatter`];
  return block[1].split(/\r?\n/)
    .map((line) => line.match(/^["']?([a-zA-Z_]+)["']?\s*:/)?.[1])
    .filter((key) => selectionFields.includes(key))
    .map((key) => `${name}: remove ${key}`);
}

export async function checkFiles(base = root) {
  const registry = JSON.parse(await readFile(resolve(base, 'agents/registry.json'), 'utf8'));
  if (!Array.isArray(registry.agents) || registry.agents.length === 0) {
    throw new Error('Agent registry must contain agents');
  }
  const problems = checkRegistry(registry);
  for (const agent of registry.agents) {
    const text = await readFile(resolve(base, agent.definition), 'utf8');
    problems.push(...checkFrontmatter(agent.definition, text));
  }
  for (const skill of registry.sharedSkills) {
    const file = `skills/${skill}/SKILL.md`;
    const text = await readFile(resolve(base, file), 'utf8');
    problems.push(...checkFrontmatter(file, text));
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const problems = await checkFiles();
    if (problems.length) {
      for (const problem of problems) console.error(problem);
      process.exitCode = 1;
    } else {
      console.log('Agent registry, definitions, and shared skills have no model pins or fallbacks.');
    }
  } catch (error) {
    console.error(`Agent model policy check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
