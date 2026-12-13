# Retrek — Future Roadmap

What we plan to build after the current fixes, in order. Bug fixes live in [`bugs/BUGS.md`](../bugs/BUGS.md).

| Done | # | Item | Why |
|:---:|:---:|------|-----|
| ⬜ | 1 | Messaging system (Gmail) | Customers actually receive the recovery message |
| ⬜ | 2 | RAG over official payment rules | AI decisions cite real rules instead of guessing |
| ⬜ | 3 | Learn recovery chances from outcomes (light ML) | Replace hand-picked numbers with measured ones |
| ⬜ | 4 | AI chooses channel and timing | Give the AI a real decision (fixes BUGS #6) |
| ⬜ | 5 | Calibration report | Prove the AI's predictions match what happened |

---

## 1. Messaging system (next)

**Problem:** The AI writes Hinglish/English messages, but nothing sends them.

**Plan:** Real emails through one Gmail account using **plus-addressing**.

- Gmail ignores everything after `+`, so `you+rahul-sharma@gmail.com` lands in `you@gmail.com`.
- Each fake customer gets their own address; all emails arrive in one inbox, each with a different "To:".
- Sent with **nodemailer + Gmail App Password** (free, ~500/day).
- Email contains the AI message (English + Hinglish), amount, and a **Pay ₹X now** button.
- Sent when a link is auto-executed or human-approved. Benchmark runs do not send.
- Guard: max 1 email per transaction per 24h. Missing SMTP config → logged as `OUTBOX_ONLY`.
- New **Outbox** page in the dashboard lists every message.
- Checkout link becomes an absolute URL (`PUBLIC_BASE_URL`) so it opens on a phone.

**Needs from you:** add `payment_link_url` column (BUGS #11), create a Gmail App Password, add `SMTP_USER`, `SMTP_PASS`, `DEMO_INBOX`, `PUBLIC_BASE_URL` to `backend/.env`.

**Tip:** Gmail may file self-sent mail under Sent/All Mail. Add a filter: To contains `+` → label "Retrek", never spam.

---

## 2. RAG over official payment rules

**Problem:** The AI's decision feels like a human guess. There is no public "failed payment → recovered?" dataset, but there **are** official rules.

**Plan:** Index these documents and make the AI cite the rule behind every decision.

| Source | What it says | Example in Retrek |
|---|---|---|
| [Visa decline categories](https://checkout.com/docs/developer-resources/codes/visa-response-codes-categories) | Cat 1 = never retry; Cat 2 = retry later | Stolen card → "Visa Cat 1, never retry" |
| [Visa retry limits](https://usa.visa.com/content/dam/VCOM/global/support-legal/documents/updates-to-rules-for-declined-transaction-resubmission-and-use-of-authorization-response-codes.pdf) | Max retries per card in 30 days (sources say 15 or 20 — verify current rules) | Retry cap backed by a real rule |
| [Mastercard Merchant Advice Codes](https://chargebacks911.com/merchant-advice-codes/) | 01 = fix details then retry; 02 = retry later; 03 = never retry | MAC 03 → stop |
| [Razorpay error reasons](https://razorpay.com/docs/errors/payments/list) | Official `error_reason` values and suggested fixes | Replace guessed mapping in `webhooks.js` |
| [RBI recovery rules](https://www.business-standard.com/amp/article/finance/rbi-directs-loan-recovery-agents-not-to-intimidate-borrowers-no-calling-before-8am-after-7pm-122081201144_1.html) | No recovery calls before 8 AM or after 7 PM; no harassment | Quiet hours + polite tone |

**Result:** "Stopped because Visa Category 1 says never retry" instead of "AI thinks 0%". Explainable and auditable.

---

## 3. Learn recovery chances from outcomes (light ML)

**Problem:** The current formula (`base + loyalty − retries ± amount` in `aiService.js`) uses hand-picked numbers with no data behind them. Calling it "actuarial" overstates it.

**Plan:**
- Short term: label it honestly as a heuristic score; cite published vendor figures where available.
- Once the simulator (BUGS #12) or test payments produce outcomes, update each decline code's base rate from real results.
  - Example: "OTP timeout recovered 7 of 9 → 78%".
- Only move to a trained model when there are 100+ real outcomes.

**Why not full ML now:** no real data; training on simulated data just learns our own made-up rules back.

**Proxy datasets (optional, close but not exact):**
- UCI "Default of Credit Card Clients" — like promise-to-pay / B2B.
- UCI "Online Shoppers Purchasing Intention" — like checkout drop-off.
- Kaggle Telco Churn — like subscription failure.

---

## 4. AI chooses channel and timing

**Problem:** The AI mostly repeats the formula's number (BUGS #6).

**Plan:** Let the AI make a real choice; rules still have the final say.
- Channel: B2B → formal email, checkout drop-off → WhatsApp, voice recovery → call script.
- Timing: within RBI hours, best time based on scenario.
- Policy engine validates the choice; anything invalid falls back to rules.

---

## 5. Calibration report

**Problem:** We can't prove the AI's predicted chances are right.

**Plan:** A report that compares predicted vs actual.
- Example: "AI said 80% for OTP timeouts → 8 of 10 paid ✅" or "→ 4 of 10 paid ❌, lower it".
- Shown on the Benchmark page next to the recovery funnel.

---

## How the AI is controlled (reference)

1. **Hard rules first** — fraud, retry limits, amount caps. AI can't override.
2. **Fixed menu** — AI can only answer `AUTO_RETRY` / `MANUAL_REVIEW` / `HARD_STOP_REFUSAL` + a 0–100% score; anything else is rejected.
3. **AI suggests, rules decide** — policy engine applies thresholds.
4. **Human for unsure cases** — medium confidence or big amounts.
5. **Everything logged** — audit trail of what the AI said and why.
6. **Check against results** — calibration report (item 5).
7. **Fallback** — if the AI fails, rules alone decide.

**Rule of thumb:** AI for language (explain, write messages, read messy text). Rules + data for money decisions.

---

## What others built (same Buildathon track)

| Project | Strong points | Gap |
|---|---|---|
| [Revyn](https://github.com/26Naitik/Revyn) | Webhook-only "recovered", guardrails, 90 tests, live link | No messages, no AI wired in |
| [REVA](https://dev.to/itssubhamoy/why-llms-should-never-touch-money-directly-building-an-ai-payment-recovery-agent-solo-493o) | AI proposes / rules decide, 1,000-case simulation vs baselines | No messages, no live demo |
| [Recovery Copilot](https://builder.aws.com/content/3LkRBRUZE3QgLHGTZwFikN3PWo3/recovery-copilot-what-failed-payments-actually-cost-and-why-i-started-with-rules) | Clear reasons for every suggestion | No measured results |

Razorpay itself already offers [smart retries + WhatsApp recovery links](https://razorpay.com/blog/upi-autopay-with-intelligent-revenue-protect/) for UPI Autopay.

**Where Retrek can stand out:** real messages reaching the customer, 7 scenarios with Hinglish + voice scripts, human swipe approval, rule-cited decisions (RAG), and honest measured results.
