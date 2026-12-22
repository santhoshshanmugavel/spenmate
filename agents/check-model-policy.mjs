#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function checkRegistry(registry) {
  const problems = [];
  for (const agent of registry.agents ?? []) {
    for (const key of ['model', 'variant']) {
      if (Object.hasOwn(agent, key)) problems.push(`${agent.slug}: remove registry ${key}`);
    }
  }
  return problems;
}

export function checkFrontmatter(name, text) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!block) return [`${name}: missing frontmatter`];
  return block[1].split(/\r?\n/)
    .filter((line) => /^(?:model|variant)\s*:/.test(line))
    .map((line) => `${name}: remove agent ${line.split(':')[0]}`);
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
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const problems = await checkFiles();
    if (problems.length) {
      for (const problem of problems) console.error(problem);
      process.exitCode = 1;
    } else {
      console.log('Agent registry and definitions have no model pins.');
    }
  } catch (error) {
    console.error(`Agent model policy check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
