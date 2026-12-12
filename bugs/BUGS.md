# Retrek — Known Bugs & Gaps

Review of the Razorpay Buildathon (Track 3: AI Revenue Recovery) submission against the brief's bar:

> Show **measured money recovered across a batch**, with compliant escalation, clear stopping rules, bounded recovery actions, explainable decisions, and a complete audit trail.

Ordered by likely impact on judging.

| # | Issue | Severity |
|---|-------|----------|
| 1 | Recovery yield counts links/pending approvals as "recovered" | Critical |
| 2 | Recovery messages never reach the customer | Critical |
| 3 | Webhook HMAC verification is effectively disabled | Critical |
| 4 | Unauthenticated `/confirm` endpoint can mark anything RECOVERED | Critical |
| 5 | Webhook idempotency lock does not block duplicates | High |
| 6 | AI probability is a hardcoded formula echoed by the LLM | High |
| 7 | Most scenarios are labels, not real workflows | High |
| 8 | No multi-tenancy and weak security basics | High |
| 9 | Submission is hard to evaluate (no demo, video, screenshots) | High |
| 10 | Smaller hygiene issues | Medium |

---

## 1. Recovery yield counts links/pending approvals as "recovered"

**Where:** `backend/routes/benchmark.js:133`, `backend/routes/benchmark.js:118-120`

- A transaction is counted as recovered if status is `LINK_SENT` or `PENDING_APPROVAL`. That means "a link was created" or "waiting for a human", not "customer paid".
- If Razorpay order creation fails, the benchmark substitutes a fake `https://rzp.io/i/mock_<id>` URL with status `LINK_SENT_MOCK` and still counts the revenue as auto-executed.
- The headline "87% recovery yield" in `benchmark_results.json` / `docs/BENCHMARK.md` is therefore routing rate, not money recovered — the exact metric the brief asked for.

**Fix:** Only count `RECOVERED` confirmed by a signature-verified webhook. Report a funnel: `diagnosed → link_sent → paid`. Never substitute mock links in benchmark metrics; count failures as failures.

---

## 2. Recovery messages never reach the customer

**Where:** `backend/services/razorpayService.js`, `backend/services/pipelineService.js`

- The LLM generates Hinglish/English recovery messages, but there is no SMS, email, or WhatsApp delivery anywhere in the codebase.
- The "Act" step creates a Razorpay **Order** and builds a relative URL (`/checkout?...`, `razorpayService.js:47`) — not a shareable payment link.
- README and CLAUDE.md claim "Razorpay Payment Links API"; code uses Orders + a custom checkout page. Docs and code disagree.

**Fix:** Use Razorpay Payment Links (`POST /v1/payment_links`) with `reference_id`, `customer`, `notify: { sms, email }`, and `expire_by`. Store the absolute `short_url`. Optionally add an email/WhatsApp channel that sends the LLM-generated message.

---

## 3. Webhook HMAC verification is effectively disabled

**Where:** `backend/routes/webhooks.js:140-163`

- On signature mismatch, the handler logs a warning and prints "Continuing processing".
- A missing signature header, or a missing `RAZORPAY_WEBHOOK_SECRET`, is also allowed through.
- README advertises "HMAC SHA-256 verification". For a payments track this is a red flag.

**Fix:** Reject with `400` when the secret is missing, the header is missing, or the signature does not match. Use `crypto.timingSafeEqual` and verify against `req.rawBody` only.

---

## 4. Unauthenticated `/confirm` endpoint can mark anything RECOVERED

**Where:** `backend/routes/webhooks.js:9`, `backend/public/checkout.html`

- `POST /api/webhooks/razorpay/confirm` has no auth and does not verify `razorpay_signature`.
- Anyone can `curl` it with any `transaction_id` and flip it to `RECOVERED`, inflating ROI.

**Fix:** Require `razorpay_order_id`, `razorpay_payment_id`, `razorpay_signature`; verify `HMAC_SHA256(order_id + "|" + payment_id, key_secret)`; check the order's `notes.transaction_id` matches. Or remove the endpoint and rely only on verified webhooks.

---

## 5. Webhook idempotency lock does not block duplicates

**Where:** `backend/routes/webhooks.js:185-199`, `backend/routes/benchmark.js:293`

- Duplicate events log "already locked" or "race condition — proceeding anyway" — and then process anyway.
- Event ID is derived from the entity ID, not Razorpay's event identity, so different events for the same payment can collide.
- Benchmark reports "Deduplicated **10/9**" concurrent duplicates — more than 100%, which reads as fabricated.

**Fix:** `INSERT` into `webhook_events` first; on unique-violation return `200` immediately without processing. Use the `x-razorpay-event-id` header as the key. Fix the benchmark counter.

---

## 6. AI probability is a hardcoded formula echoed by the LLM

**Where:** `backend/services/aiService.js:232-243`

- Probability is computed in code (`base + loyalty − retries ± ticket`) and the expected answer is put in the prompt (`~${calculatedBaseline}`). The LLM mostly repeats it and writes prose.
- Judges in an AI track look for what the AI does that rules can't. Here, the value-add is unclear.

**Fix:** Give the LLM a job rules can't do: choose channel and send time, personalize based on customer history, cluster failure patterns across a merchant's batch, or classify free-text gateway error descriptions. Keep the deterministic score as a guardrail, and show where AI changed the outcome.

---

## 7. Most scenarios are labels, not real workflows

**Where:** `backend/services/policyEngine.js`, `backend/services/aiService.js`

- `mandate_retry`: no NACH / e-mandate / Razorpay recurring API usage.
- `voice_recovery`: no voice or IVR — only a different prompt.
- `subscription_failure`: no Razorpay Subscriptions integration.
- Per-scenario retry limits rarely trigger: the −15%/retry penalty drops probability below 50% first (`policyEngine.js:57` runs before `:67`). Example: `pay_Rx7721e` is documented as "Max Retries Stopped", but stops on low probability (0.88 − 0.45 = 0.43).
- Fraud cases also hit the probability check first, so the audit reason says "below 50%" instead of "fraud".

**Fix:** Pick 2–3 scenarios and make them real end-to-end. Reorder gates so fraud and max-retry are checked before probability, so the audit trail shows the correct rule.

---

## 8. No multi-tenancy and weak security basics

**Where:** `backend/routes/auth.js:152`, `backend/routes/auth.js:209`, `backend/routes/transactions.js:32`, `backend/server.js:51`

- No merchant scoping — every user sees every transaction.
- `GET /api/auth/users` returns all users' emails to any logged-in user.
- Demo credentials are hardcoded (`testuser@email.com` / `123456`).
- `router.all("/reset")` lets any logged-in user (including demo) wipe the entire database, via any HTTP method.
- XSS on `/checkout`: the `message` query param is injected raw into a `<script>` block via `JSON.stringify`, which does not escape `</script>`.

**Fix:** Add `merchant_id` to tables and filter by it; remove or admin-gate `/users` and `/reset`; escape `<` as `<` when embedding JSON in HTML (or pass data via a `data-` attribute).

---

## 9. Submission is hard to evaluate

**Where:** `README.md`, `.gitignore`

- No live demo link, no demo video, no screenshots (`/pics` is git-ignored).
- README leans heavily on badges and terms ("ISO-8583", "actuarial", "2 AM resilience") relative to the depth of the implementation.

**Fix:** Put a 2-minute demo video and live URL at the top of the README. Show one transaction going failed → diagnosed → link sent → paid → recovered, with the audit row.

---

## 10. Smaller hygiene issues

- ngrok domain hardcoded in `backend/server.js:86` — use an env var.
- No tests; `npm test` exits with an error.
- `GET /api/benchmark/run` (`benchmark.js:334`) mutates data — should be `POST`.
- Frontend lint warnings (refs accessed during render in `SwipeToApprove.jsx`, unused vars, setState in effect in `SystemHealth.jsx`).
- Frontend bundle > 500 kB with no code splitting.
- AI-assistant scaffolding (`CLAUDE.md`, `docs/MEMORY.md`) committed to the repo.
