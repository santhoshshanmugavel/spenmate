---
name: spenmate-product-context
description: Understand Spencare's product purpose, terminology, user workflows, and source-of-truth documents before planning or implementing product changes.
---

# Spencare Product Context

## Mission
Help agents make changes that fit the real Spencare product rather than inventing features or assumptions.

## Product
Spencare is a personal finance management application for tracking spending, managing accounts, planning budgets, progressing savings goals, managing recurring bills, and understanding a user's financial picture with Spensa.

The repository handbook describes a single-user financial workspace with manually recorded or imported data. Do not assume bank syncing, shared ledgers, or capabilities not present in current code and specifications.

## Required discovery
1. Read the relevant parts of `AGENTS.md` and, when working in Claude Code, `CLAUDE.md`.
2. Inspect the actual route, components, domain use cases, schemas, tests, and current docs relevant to the task.
3. Prefer current implementation and explicitly maintained product specifications over stale reports or assumptions.
4. If two sources conflict, report the conflict and identify which source appears newer; do not silently reconcile it.
5. Keep scope aligned to the user's request. Current product implementation work is focused on the web application and responsive web layouts.

## Product principles
- Help users understand their financial situation and complete a clear task.
- Use plain language for financial concepts.
- Make currency, time range, status, and data completeness clear.
- Distinguish confirmed financial facts from estimates, projections, and AI suggestions.
- Never invent data, business rules, user intent, or product capabilities.
- Avoid shame, alarmism, manipulative urgency, and false certainty.

## Output expectations
For a substantial feature, state the user problem, evidence from the repository, intended outcome, assumptions, affected workflows, and acceptance criteria. For a small fix, keep this lightweight.
