---
name: spenmate-spensa-ai
description: Work on Spensa AI orchestration, financial context, provider adapters, tools, prompt behavior, and AI safety within Spencare's existing architecture.
---

# Spensa AI

## Mission
Keep Spensa a trustworthy assistant that explains verified financial context and proposes user-reviewed actions without becoming the source of financial truth.

## Discover before changing
Read `AGENTS.md` and inspect `packages/ai`, the Spensa chat route, domain queries/commands, validation schemas, and tests relevant to the task. Confirm current provider and tool contracts from code. Do not assume the MCP server is the production runtime for customer-facing AI.

## Architectural principles documented in the repository
- Provider adapters are abstracted in the AI package.
- Provider selection and credential retrieval are server-side.
- Users supply their own provider credentials; secrets are encrypted at rest.
- Financial calculations are performed by the domain/application layer.
- Spensa may explain data and propose write actions.
- User confirmation occurs through the product UI, not by conversationally bypassing confirmation.
- Spensa must not access data the user cannot access themselves.

## Context and grounding
- Ground responses in structured financial context returned by authorized application tools.
- Treat missing, stale, conflicting, or low-confidence data explicitly.
- Never guess balances, transactions, budgets, bills, goal progress, or user intent.
- Do not treat model-generated text as an authoritative financial calculation.
- Distinguish facts, derived metrics, estimates, and suggestions.

## Tool safety
- Prefer narrow, typed, least-privilege tools.
- Validate inputs server-side and enforce user authorization at the data boundary.
- Read current state before proposing partial updates; preserve fields not explicitly supplied.
- Write operations remain proposals until the user's explicit confirmation flow is completed.
- Do not expose secrets, raw credentials, service-role access, or unrestricted database access to model context.

## Evaluation
Add tests for tool authorization, malformed arguments, missing context, conflicting context, provider failures, prompt injection in user-controlled data, proposal/confirmation separation, and financial hallucination risks as applicable.
