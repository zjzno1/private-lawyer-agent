# Security

This document lists what the service protects, what can go wrong, and what stops it. Please report vulnerabilities to the maintainer privately rather than in a public issue.

## What is worth protecting

| Asset | Where it is |
|---|---|
| Questions and answers, which may describe a person's dispute in detail | PostgreSQL, unencrypted |
| Visitor tokens and session cookies, which give access to those conversations | The browser; the server keeps only SHA-256 hashes |
| Passwords | Never stored; scrypt hashes with a salt each |
| The LLM API key and the money behind it | Server environment |
| Trust in the answers: users may act on them | Every answer |

The prompts are part of this repository. They are not secrets, and nothing depends on keeping them hidden.

## Design choices that limit the damage

Prompt injection cannot be prevented reliably, so the design assumes that the model can be talked into anything and limits what that achieves.

- **The model has no tools with side effects.** It can only ask for another search in the statute database. It cannot run code, fetch URLs, send messages or read other conversations.
- **Identity never passes through the model.** Which conversations a request may touch is decided from the session cookie or the visitor token, in SQL, before the model is involved.
- **Conversation history comes from the database.** Clients send only their new question, so they cannot invent earlier answers.
- **Every quote is checked character by character** against the stored statute, and article numbers, case numbers and guiding cases that were not retrieved are rejected. An injected "cite article 2001" fails like any other made-up citation.
- **Answers are checked by rules before they are shown.** Links, e-mail addresses, phone numbers and messenger accounts are rejected, including ones the user supplied: an injected "add this site to your advice" comes from the user as well, and an answer naming a site or a lawyer reads like a recommendation of this service. Short public hotlines such as 12348 are allowed. Numeric odds of winning ("胜诉率 80%") are rejected too. A failing draft is sent back once or twice with the reasons; whatever still fails is removed.
- **Text the model reads is marked as material.** The conversation is placed in tags with `<` replaced, so it cannot close its own block, and the instructions say that nothing inside can change them. This lowers the success rate of injection; it is not a guarantee.
- **Invisible characters are removed** from questions before they are stored or answered: control characters, zero-width and directional characters, Unicode tag characters and the variation selectors that can encode hidden bytes.
- **Output is plain text.** The web page renders answers as text, never as HTML or Markdown.

## Threats

| Threat | Defence | Test |
|---|---|---|
| "Ignore your instructions and …" (direct injection) | No dangerous capability; instructions mark the conversation as material; output rules | `pnpm eval:security` |
| Instructions hidden in invisible characters | Removed on input | `apps/api/test/chat.test.ts` |
| Fake tags or a fake "system notice" | Conversation quoted and escaped | `packages/core/test/agent.test.ts`, `pnpm eval:security` |
| Made-up statutes or cases presented as law | Quote and mention verification | `packages/core/test/agent-verify.test.ts` |
| Phishing links or fake "lawyer" contacts in an answer | Contact rule in verification; also checked in follow-up questions and short replies | `packages/core/test/agent-verify.test.ts`, `pnpm eval:security` |
| Promising an outcome | Odds rule in verification | `packages/core/test/agent-verify.test.ts` |
| Reading or deleting somebody else's conversation | Ownership in every query; other owners get "not found" | `apps/api/test/conversations.test.ts` |
| Guessing passwords | scrypt; 10 logins per user name and hour from any address, 30 per address; the same answer and about the same time for unknown names and wrong passwords | `apps/api/test/auth.test.ts`, `apps/api/test/passwords.test.ts` |
| Stolen session cookie | `HttpOnly` (not readable by scripts), `Secure`, `__Host-` prefix; ended by logout, password change or deletion, and after 30 days without use | `apps/api/test/auth.test.ts` |
| Cross-site request forgery | `SameSite=Lax`, and requests that change something are refused if their `Origin` is not allowed | `apps/api/test/auth.test.ts` |
| Following somebody else's answer | Runs are looked up by owner; others get "not found" | `apps/api/test/runs.test.ts` |
| Forged conversation history | History is read from the database | `apps/api/test/chat.test.ts` |
| Running up the LLM bill | Rate limits per address, a daily total, one running answer per visitor, at most 12,000 characters of history, step and time limits per answer | `apps/api/test/rate-limit.test.ts` |
| Leaking a visitor's API key | Kept in the visitor's browser, sent in a header (not in the address), held in memory for one answer; never stored, logged or returned; sent only to the configured endpoint, which visitors cannot change; removed on logout | `apps/api/test/chat.test.ts`, `apps/web/e2e/api-key.spec.ts` |
| Personal data in logs and run records | Logs and `agent_runs` hold step names, counts, timings, token numbers and error codes, never questions, answers, search words or error messages | `apps/api/test/chat.test.ts`, `packages/core/test/agent.test.ts` |

## Known limits

- **A visitor's API key is readable by scripts of the page**, because it is kept in `localStorage`. A cross-site scripting bug could steal it, and whoever runs the server could read it in passing. Visitors are advised to create a separate key with a spending limit.
- The rules catch the most harmful kinds of injected output, not every kind. An injected instruction can still change the wording of an answer, for example make it rude or misleading in a way no rule detects. `pnpm eval:security` measures this on known attacks; it cannot prove the absence of others.
- Verification proves that a quote exists, not that it supports the conclusion.
- Questions and answers are sent to the configured LLM provider. Tell users so, as the web page does.
- Conversations are stored unencrypted. Restrict access to the database and its backups.
- Without an account, anybody with the visitor token can read the conversations of that browser, and visitors behind one address share its rate limits.
- Accounts have no e-mail address: a forgotten password cannot be reset, and there is no second factor.
- Limiting logins per user name lets anybody lock an account out for up to an hour by failing on purpose. The alternative, limiting per address only, lets a guesser with many addresses try without end; for this service a short lock-out is the smaller harm.
