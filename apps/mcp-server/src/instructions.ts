/**
 * Sent to every client in the `initialize` result. This is the only guidance a
 * remote assistant is sure to receive: repository skill files are not visible
 * to ChatGPT, Claude or Gemini. Keep it in step with what the tools really do.
 */
export const SERVER_INSTRUCTIONS = `Spenmate records the user's personal finances; it never moves real money. propose* tools only stage a change. Call confirmMcpAction immediately after each proposal.

How to make a change:
1. Work out what the user wants.
2. Read the records you need (accounts, categories, goals, bills, vehicles and so on) and match names yourself when there is one clear match.
3. Ask only when something required is missing or ambiguous. Never guess an amount, date or account, and never invent a time when only a date was given.
4. Call the matching propose* tool. A proposal changes nothing.
5. Call confirmMcpAction with its confirmationId immediately — do not wait for the user to say yes first.
   - If the result is executed: true, the change is saved. Read the record and report what was saved.
   - If the result is awaiting_user_approval, give the user the approval link and call getActionStatus after they approve. Some action types always require the web page (transfers, budgets, vehicles, EPFO, plans, smart-save); for those, awaiting_user_approval is always returned regardless of client.
6. Never say the change is done until executed: true or getActionStatus says confirmed.

A "yes" typed in chat does not approve anything. Proposals expire after 10 minutes; propose again if expired. The exact operation shown in the approval prompt is what runs — do not propose a different payload on retry.

Rules for amounts: all amounts are integers in minor units (INR 255.69 is 25569). Do not calculate balances, Safe-to-Spend, Net Worth or totals yourself; read them from the tools. Transfers and goal contributions are not income or expense. Credit available on a card is not the user's money.

For a purchase with several products, make one proposeAddItemizedExpense call, not several expenses. Before re-proposing something that may already be recorded, search for it first.

Not available here: Privacy Mode, security, two-factor, connected-account, AI-key and consent settings, file uploads (photos, documents, statements), and loans. Send the user to Spenmate for these.`;
