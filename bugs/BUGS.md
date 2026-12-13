# Retrek — Known Bugs & Gaps

Review of the Razorpay Buildathon (Track 3: AI Revenue Recovery) submission against the brief's bar:

> Show **measured money recovered across a batch**, with compliant escalation, clear stopping rules, bounded recovery actions, explainable decisions, and a complete audit trail.

Ordered by likely impact on judging. Change ⬜ to ✅ when fixed.

## Tracker

| Done | # | Bug | Fix | Severity |
|:---:|:---:|-----|-----|:---:|
| ✅ | 1 | Recovery yield counts links / pending approvals as "recovered" | Count only webhook-verified `RECOVERED`; show sent → paid funnel | Critical |
| ⬜ | 2 | Recovery messages never reach the customer | Absolute checkout URL + email sandbox / WhatsApp test / Outbox page | Critical |
| ⬜ | 3 | Webhook HMAC verification is effectively disabled | Reject missing or bad signatures; use `timingSafeEqual` | Critical |
| ⬜ | 4 | Unauthenticated `/confirm` can mark anything RECOVERED | Verify `razorpay_signature` or remove the endpoint | Critical |
| ⬜ | 5 | Webhook idempotency lock does not block duplicates | Insert-first lock; on conflict return 200 and skip | High |
| ⬜ | 6 | AI probability is a hardcoded formula echoed by the LLM | Give the LLM real decisions (channel, timing, patterns) | High |
| ⬜ | 7 | Most scenarios are labels, not real workflows | Make 2–3 scenarios real; check fraud / max-retry before probability | High |
| ⬜ | 8 | No multi-tenancy and weak security basics | Add `merchant_id`; gate `/users` and `/reset`; fix checkout XSS | High |
| ⬜ | 9 | Submission is hard to evaluate | Add live link, 2-min demo video, screenshots to README | High |
| ⬜ | 10 | Smaller hygiene issues | ngrok env var, tests, POST for benchmark, lint, code splitting | Medium |
| ⬜ | 11 | `payment_link_url` column missing in live DB | `alter table transactions add column payment_link_url text;` | Critical |
| ⬜ | 12 | No simulated gateway for batch demos (Razorpay link limit) | `PAYMENT_PROVIDER=simulated` + customer simulator + baseline | High |

---

## 1. Recovery yield counts links/pending approvals as "recovered"

**Where:** `backend/routes/benchmark.js:133`, `backend/routes/benchmark.js:118-120`

- A transaction is counted as recovered if status is `LINK_SENT` or `PENDING_APPROVAL`. That means "a link was created" or "waiting for a human", not "customer paid".
- If Razorpay order creation fails, the benchmark substitutes a fake `https://rzp.io/i/mock_<id>` URL with status `LINK_SENT_MOCK` and still counts the revenue as auto-executed.
- The headline "87% recovery yield" in `benchmark_results.json` / `docs/BENCHMARK.md` is therefore routing rate, not money recovered — the exact metric the brief asked for.

**Fix:**
- Only count `RECOVERED` confirmed by a signature-verified webhook (from Razorpay or the simulated gateway — see [Demo Strategy](#demo-strategy-no-real-money-razorpay-limits)).
- Report a funnel: `diagnosed → link_sent → paid`, plus recovered ₹.
- Never substitute mock links in benchmark metrics; count failures as failures.
- Run the batch through the simulated gateway + customer simulator, and compare against a naive "link everyone" baseline on the same seeded batch.

**Done:**
- `benchmark.js`: new `summarizeRecovery()` — only `RECOVERED` counts as recovered; links and approvals are reported as "actioned". `/results` re-reads live DB status, so payments made after a run show up.
- `benchmark.js`: removed the fake `rzp.io/i/mock_*` fallback; a failed link is now `LINK_FAILED`.
- `transactions.js` `/scenarios`: recovered = `RECOVERED` only (was `LINK_SENT`).
- `audit.js` `/roi`: returns a `funnel` (at risk → actioned → link sent → recovered).
- New `RecoveryFunnel` component on ROI and Benchmark pages; labels changed to "Confirmed payments only".
- Docs: removed "> 65% yield" claims from README, BENCHMARK.md, SOLUTION.md.
- Old 87% is now shown as **87% actioned / 0% recovered** until payments are confirmed.

**Still depends on:** #3 and #4 (so `RECOVERED` can't be faked), #11 (DB column, so `LINK_SENT` status saves), #12 (simulator, to produce recovered payments in batch).

---

## 2. Recovery messages never reach the customer

**Where:** `backend/services/razorpayService.js`, `backend/services/pipelineService.js`

- The LLM generates Hinglish/English recovery messages, but there is no SMS, email, or WhatsApp delivery anywhere in the codebase.
- The "Act" step creates a Razorpay **Order** and builds a relative URL (`/checkout?...`, `razorpayService.js:47`) — not a shareable payment link.
- README and CLAUDE.md claim "Razorpay Payment Links API"; code uses Orders + a custom checkout page. Docs and code disagree.

**Fix:** Razorpay Payment Links are capped on this account, so don't depend on them.
- Keep **Orders + own `/checkout` page** (no link cap), but store an **absolute** URL (`${PUBLIC_BASE_URL}/checkout?...`) so it's actually shareable.
- Deliver the LLM message through a channel you control, behind a `NOTIFY_CHANNEL` env var:
  - `email` → Mailtrap / Ethereal sandbox inbox (free, nothing reaches real people)
  - `whatsapp` → Meta WhatsApp Cloud API test number, sending only to your own verified phone
  - `log` → write to a `notifications` table and show an "Outbox" page in the dashboard
- Log every send in the audit trail (`channel`, `sent_at`, `message`).
- Update README/CLAUDE.md to say "Razorpay Orders + Checkout", not "Payment Links API".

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

---

## 11. `payment_link_url` column missing in live DB

**Where:** Supabase `transactions` table, `backend/services/pipelineService.js`

- The README schema and the code both use `transactions.payment_link_url`, but the live table does not have it.
- When the policy engine auto-executes, the pipeline creates the Razorpay order and then fails to save the status update ("Could not find the 'payment_link_url' column"). The transaction errors out even though the order exists.
- `GET /api/transactions` hides this by reading status from the audit log instead.

**Fix:** Run in the Supabase SQL editor:

```sql
alter table transactions add column payment_link_url text;
```

---

## 12. No simulated gateway for batch demos

See [Demo Strategy](#demo-strategy-no-real-money-razorpay-limits) below.

---

## Demo Strategy (no real money, Razorpay limits)

Constraint: no real money or real customer data, and Razorpay test mode has a payment-link cap on this account.

### Two payment providers behind one interface

```env
PAYMENT_PROVIDER=razorpay    # live hero demo, 2–3 transactions
PAYMENT_PROVIDER=simulated   # batch runs, unlimited
```

`razorpayService.js` becomes one provider; a new `simulatedGateway.js` is the other. `pipelineService.js` calls whichever is configured, so the policy engine and audit flow stay identical.

### Razorpay provider (live demo only)

- Uses **Orders + `/checkout`** — no payment-link cap.
- On the test bank page click **Failure** → real `payment.failed` webhook → Retrek diagnoses and creates a new order.
- Pay it with a test card → real `payment.captured` webhook → `RECOVERED`.
- Keep to a handful of calls. If Orders are also limited, use 1–2 Payment Links and clean up with `scripts/deleteAllPaymentLinks.js`.

### Simulated gateway (batch runs)

- `createPaymentLink()` returns `/sim/checkout/:id` instead of calling Razorpay.
- That page has **Pay** / **Fail** buttons (clickable in a demo, or driven by a script).
- On Pay/Fail it POSTs a webhook in **exactly Razorpay's payload shape**, signed with `RAZORPAY_WEBHOOK_SECRET`, to the real `/api/webhooks/razorpay`.
- This exercises the real signature check, dedup, status update, and audit log — only the money source is fake.
- Depends on fixing bugs #3 and #5 first, otherwise it proves nothing.

### Customer simulator + baseline

- `scripts/simulateBatch.js` generates ~200 failed transactions with a fixed random seed (documented distributions for decline code, amount, loyalty, retries).
- For each link sent, a seeded "customer" decides to pay or not based on decline code and how many times they've been contacted, then hits the simulated checkout.
- Run the same batch twice:
  - **Naive:** send a link to everyone, every time
  - **Retrek:** policy engine decides
- Report recovered ₹, recovery rate, messages per customer, fraud cases blocked, and volume routed to human review.

### Labeling

- Add a `source` column on transactions: `razorpay_test` | `simulated`.
- Show a badge in the UI ("Live · Razorpay test mode" / "Simulated gateway").
- README states plainly that batch numbers come from simulated customers and why.

### Implementation order

1. Fix webhook verification, dedup, and `/confirm` (#3, #4, #5).
2. Add the provider interface + simulated gateway, absolute checkout URLs, and a notification channel (#2).
3. Add the customer simulator + baseline; benchmark counts only `RECOVERED` (#1).
4. Reorder policy gates so fraud/max-retry fire before probability (#7).
5. Record a 2-minute demo and add live link + video to the README (#9).
