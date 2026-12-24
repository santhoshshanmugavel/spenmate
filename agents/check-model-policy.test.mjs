import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { checkFrontmatter, checkRegistry } from './check-model-policy.mjs';

test('permits unpinned agents and model mentions in instructions', () => {
  assert.deepEqual(checkRegistry({ agents: [{ slug: 'reviewer' }] }), []);
  assert.deepEqual(checkFrontmatter('reviewer', '---\nmode: subagent\n---\nmodel: example\n'), []);
});

test('rejects registry model and variant settings', () => {
  assert.equal(checkRegistry({ agents: [{ slug: 'reviewer', model: 'provider/model', variant: 'high' }] }).length, 2);
});

test('rejects frontmatter model and variant settings', () => {
  assert.equal(checkFrontmatter('reviewer', '---\r\nmodel: provider/model\r\nvariant: high\r\n---\r\n').length, 2);
});

test('rejects defaults and fallbacks in registry and skill metadata', () => {
  assert.equal(checkRegistry({ defaultModel: 'provider/model', agents: [{ slug: 'reviewer', fallback: {} }] }).length, 2);
  assert.equal(checkFrontmatter('skill', '---\n"fallbackModel": provider/model\ndefault_model: provider/model\n---\n').length, 2);
});

test('rejects missing frontmatter', () => {
  assert.equal(checkFrontmatter('reviewer', 'No frontmatter').length, 1);
});
