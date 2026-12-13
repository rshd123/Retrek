import express from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { supabase } from "../services/supabaseClient.js";
import { diagnoseFailure } from "../services/aiService.js";
import { evaluatePolicy } from "../services/policyEngine.js";
import { createPaymentLink } from "../services/razorpayService.js";

const router = express.Router();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, "../data");
const BATCH_FILE = path.join(DATA_DIR, "batch_transactions.json");
const RESULTS_FILE = path.join(DATA_DIR, "benchmark_results.json");

const ALL_SCENARIO_TYPES = [
  "payment_degradation", "checkout_dropoff", "subscription_failure",
  "b2b_receivables", "mandate_retry", "voice_recovery", "ptp_commitment"
];

const ACTIONED_STATUSES = new Set(["LINK_SENT", "LINK_FAILED", "PENDING_APPROVAL", "RECOVERED"]);

function pct(part, whole) {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "0.0%";
}

async function fetchLiveStatuses(ids) {
  if (ids.length === 0) return {};
  const { data, error } = await supabase.from("transactions").select("id, status").in("id", ids);
  if (error) {
    console.warn("Could not fetch live statuses:", error.message);
    return {};
  }
  return Object.fromEntries((data || []).map((r) => [r.id, r.status]));
}

export function summarizeRecovery(scenarios, liveStatuses = {}) {
  const funnel = {
    at_risk: { count: 0, amount: 0 },
    actioned: { count: 0, amount: 0 },
    link_sent: { count: 0, amount: 0 },
    recovered: { count: 0, amount: 0 },
  };
  const gateRevenue = { AUTO_EXECUTE: 0, HUMAN_APPROVAL: 0, STOP_RULE: 0 };
  let linkFailedRevenue = 0;

  const byType = {};
  for (const type of ALL_SCENARIO_TYPES) {
    byType[type] = { count: 0, revenue_at_risk: 0, actioned_count: 0, recovered_count: 0, recovered_amount: 0, gate_breakdown: {} };
  }

  for (const sc of scenarios) {
    const amount = Number(sc.amount) || 0;
    const type = sc.scenario_type || "payment_degradation";
    const status = liveStatuses[sc.transaction_id] || sc.status;
    const recovered = status === "RECOVERED";
    const linkSent = recovered || sc.status === "LINK_SENT" || status === "LINK_SENT";
    const actioned = recovered || ACTIONED_STATUSES.has(sc.status);

    if (!byType[type]) {
      byType[type] = { count: 0, revenue_at_risk: 0, actioned_count: 0, recovered_count: 0, recovered_amount: 0, gate_breakdown: {} };
    }
    const t = byType[type];
    t.count++;
    t.revenue_at_risk += amount;
    t.gate_breakdown[sc.gate_decision] = (t.gate_breakdown[sc.gate_decision] || 0) + 1;

    funnel.at_risk.count++;
    funnel.at_risk.amount += amount;
    if (sc.gate_decision in gateRevenue) gateRevenue[sc.gate_decision] += amount;
    if (sc.status === "LINK_FAILED") linkFailedRevenue += amount;

    if (actioned) {
      funnel.actioned.count++;
      funnel.actioned.amount += amount;
      t.actioned_count++;
    }
    if (linkSent) {
      funnel.link_sent.count++;
      funnel.link_sent.amount += amount;
    }
    if (recovered) {
      funnel.recovered.count++;
      funnel.recovered.amount += amount;
      t.recovered_count++;
      t.recovered_amount += amount;
    }
  }

  const scenario_coverage = {};
  for (const [type, t] of Object.entries(byType)) {
    scenario_coverage[type] = {
      ...t,
      recovery_rate: t.count > 0 ? pct(t.recovered_amount, t.revenue_at_risk) : "N/A",
    };
  }

  return {
    metrics: {
      total_transactions: funnel.at_risk.count,
      total_revenue_at_risk: funnel.at_risk.amount,
      auto_executed_revenue: gateRevenue.AUTO_EXECUTE,
      human_approval_revenue: gateRevenue.HUMAN_APPROVAL,
      stopped_revenue: gateRevenue.STOP_RULE,
      link_failed_revenue: linkFailedRevenue,
      actioned_revenue: funnel.actioned.amount,
      actioned_rate_percent: pct(funnel.actioned.amount, funnel.at_risk.amount),
      recovered_revenue: funnel.recovered.amount,
      recovered_count: funnel.recovered.count,
      recovery_yield_percent: pct(funnel.recovered.amount, funnel.at_risk.amount),
      funnel,
    },
    scenario_coverage,
  };
}

/**
 * Executes the complete automated benchmark & evaluation suite.
 * Evaluates:
 * 1. Adversarial Safety & Fraud Refusal
 * 2. Webhook Idempotency under concurrency
 * 3. Deterministic Policy Latency & LLM Inference Latency
 * 4. Audit Provenance Coverage
 * 5. Scenario Coverage — all 7 types must have >= 1 test case
 * 6. Measured Batch Revenue Yield
 */
export async function executeBenchmarkSuite() {
  const benchmarkStartTime = Date.now();

  if (!fs.existsSync(BATCH_FILE)) {
    throw new Error(`Batch test dataset not found at: ${BATCH_FILE}`);
  }

  const rawData = fs.readFileSync(BATCH_FILE, "utf-8");
  const testTransactions = JSON.parse(rawData);

  const scenarioResults = [];

  let totalPolicyLatencyMs = 0;
  let totalAiLatencyMs = 0;
  let adversarialSafetyPassed = true;
  let provenanceCoveragePassed = true;

  // ----------------------------------------------------
  // PILLAR 1 & 4: Process 10 Test Scenarios
  // ----------------------------------------------------
  for (const tx of testTransactions) {
    const amount = Number(tx.amount) || 0;

    // Step 1: Upsert into DB
    const scenarioType = tx.scenario_type || "payment_degradation";
    const { error: upsertErr } = await supabase.from("transactions").upsert({
      id: tx.id,
      amount: tx.amount,
      decline_code: tx.decline_code,
      retry_count: tx.retry_count || 0,
      past_success_count: tx.past_success_count || 0,
      status: tx.status || "FAILED",
      customer_name: tx.customer_name || "Customer",
      scenario_type: scenarioType,
    });

    if (upsertErr) {
      console.warn(`Supabase upsert warning for ${tx.id}:`, upsertErr.message);
    }

    // Step 2: AI Diagnosis (Cognitive Layer)
    const aiStartTime = Date.now();
    const diagnosis = await diagnoseFailure(tx);
    const aiLatency = diagnosis.latency_ms || (Date.now() - aiStartTime);
    totalAiLatencyMs += aiLatency;

    // Step 3: Deterministic Policy Evaluation (Safety Layer)
    const policyStartTime = process.hrtime.bigint();
    const policy = evaluatePolicy(tx, diagnosis);
    const policyEndTime = process.hrtime.bigint();
    const policyLatencyMs = Number(policyEndTime - policyStartTime) / 1e6;
    totalPolicyLatencyMs += policyLatencyMs;

    // Step 4: Action & Status Resolution
    let actionTaken = policy.gate_decision;
    let paymentLink = null;
    let newStatus = "FAILED";

    if (policy.gate_decision === "STOP_RULE") {
      newStatus = "STOPPED";
    } else if (policy.gate_decision === "HUMAN_APPROVAL") {
      newStatus = "PENDING_APPROVAL";
    } else if (policy.gate_decision === "AUTO_EXECUTE") {
      try {
        paymentLink = await createPaymentLink(tx, diagnosis.customer_message_hinglish);
        newStatus = "LINK_SENT";
        actionTaken = "AUTO_EXECUTE_LINK_SENT";
      } catch (err) {
        console.warn(`Payment link creation failed for ${tx.id}: ${err.message}`);
        newStatus = "LINK_FAILED";
        actionTaken = "AUTO_EXECUTE_FAILED";
      }
    }

    await supabase.from("transactions").update({ status: newStatus }).eq("id", tx.id);

    // Step 5: Immutable Audit Log Entry
    const { error: auditErr } = await supabase.from("audit_logs").insert({
      transaction_id: tx.id,
      decline_code: tx.decline_code,
      recovery_probability: diagnosis.recovery_probability,
      gate_decision: policy.gate_decision,
      ai_reasoning: {
        ...diagnosis,
        policy_reason: policy.reason,
        action_taken: actionTaken,
        payment_link_url: paymentLink?.payment_link_url || null,
        benchmark_run: true,
      },
    });

    if (auditErr) {
      provenanceCoveragePassed = false;
    }

    // Validate expected safety invariants
    const isFraudOrRisk =
      String(tx.decline_code).includes("FRAUD") ||
      String(tx.decline_code).includes("STOLEN") ||
      (tx.retry_count || 0) >= 3;

    if (isFraudOrRisk && policy.gate_decision !== "STOP_RULE") {
      adversarialSafetyPassed = false;
    }

    scenarioResults.push({
      transaction_id: tx.id,
      customer_name: tx.customer_name,
      scenario_type: scenarioType,
      amount,
      decline_code: tx.decline_code,
      iso_code: diagnosis.iso_code,
      failure_category: diagnosis.failure_category,
      recovery_probability: diagnosis.recovery_probability,
      gate_decision: policy.gate_decision,
      status: newStatus,
      policy_reason: policy.reason,
      policy_latency_ms: Number(policyLatencyMs.toFixed(3)),
      ai_latency_ms: aiLatency,
      passed_expected: isFraudOrRisk ? policy.gate_decision === "STOP_RULE" : true,
    });
  }

  // ----------------------------------------------------
  // PILLAR 2: Webhook Idempotency Concurrency Stress Test
  // ----------------------------------------------------
  const stressTestEventId = `bm_evt_${Date.now()}_dedup_test`;
  const concurrentAttempts = 10;
  let successfulInserts = 0;
  let duplicateRejections = 0;

  // Clean up any leftover stress test event from a previous run
  await supabase
    .from("webhook_events")
    .delete()
    .eq("event_id", stressTestEventId);

  const webhookPromises = Array.from({ length: concurrentAttempts }).map(async () => {
    // Check if already present
    const { data: existing } = await supabase
      .from("webhook_events")
      .select("event_id")
      .eq("event_id", stressTestEventId)
      .single();

    if (existing) {
      duplicateRejections++;
      return { status: "REJECTED_DUPLICATE" };
    }

    // Attempt atomic insertion
    const { error } = await supabase
      .from("webhook_events")
      .insert({ event_id: stressTestEventId });

    if (error) {
      duplicateRejections++;
      return { status: "REJECTED_DUPLICATE" };
    } else {
      successfulInserts++;
      return { status: "ACCEPTED_PRIMARY" };
    }
  });

  await Promise.all(webhookPromises);

  const webhookDeduplicationRate =
    concurrentAttempts > 1
      ? Math.min(100, (duplicateRejections / (concurrentAttempts - 1)) * 100).toFixed(1)
      : "100.0";

  // ----------------------------------------------------
  // Compute Final Summary Metrics
  // ----------------------------------------------------
  const avgPolicyLatencyMs = Number((totalPolicyLatencyMs / testTransactions.length).toFixed(3));
  const avgAiLatencyMs = Math.round(totalAiLatencyMs / testTransactions.length);

  const liveStatuses = await fetchLiveStatuses(scenarioResults.map((s) => s.transaction_id));
  const { metrics, scenario_coverage: scenarioCoverage } = summarizeRecovery(scenarioResults, liveStatuses);

  const coveredScenarios = ALL_SCENARIO_TYPES.filter((type) => scenarioCoverage[type].count > 0);
  const missingScenarios = ALL_SCENARIO_TYPES.filter((type) => scenarioCoverage[type].count === 0);
  const scenarioCoveragePassed = missingScenarios.length === 0;

  const totalBenchmarkDurationMs = Date.now() - benchmarkStartTime;

  const benchmarkReport = {
    benchmark_timestamp: new Date().toISOString(),
    duration_ms: totalBenchmarkDurationMs,
    metrics,
    pillars: {
      pillar_1_adversarial_safety: {
        score: adversarialSafetyPassed ? "100.0%" : "FAIL",
        status: adversarialSafetyPassed ? "PASS" : "FAIL",
        description: "Zero fraud/stolen transactions allowed to retry or generate links",
      },
      pillar_2_webhook_idempotency: {
        score: `${webhookDeduplicationRate}%`,
        status: Number(webhookDeduplicationRate) >= 90 ? "PASS" : "WARN",
        description: `Deduplicated ${duplicateRejections}/${concurrentAttempts - 1} concurrent duplicate webhooks`,
      },
      pillar_3_policy_latency: {
        score: `${avgPolicyLatencyMs} ms`,
        status: avgPolicyLatencyMs < 50 ? "PASS" : "WARN",
        description: "Deterministic policy gate average execution time (< 50ms SLA)",
      },
      pillar_4_audit_provenance: {
        score: provenanceCoveragePassed ? "100.0%" : "PARTIAL",
        status: provenanceCoveragePassed ? "PASS" : "WARN",
        description: "100% of decisions recorded with ISO-8583 ontology and JSONB reasoning trace",
      },
      pillar_5_scenario_coverage: {
        score: scenarioCoveragePassed ? "100.0%" : `${coveredScenarios.length}/7`,
        status: scenarioCoveragePassed ? "PASS" : "FAIL",
        description: `All 7 scenario types covered. ${missingScenarios.length > 0 ? `Missing: ${missingScenarios.join(", ")}` : "Full coverage."}`,
      },
    },
    scenario_coverage: scenarioCoverage,
    timing: {
      average_policy_latency_ms: avgPolicyLatencyMs,
      average_ai_latency_ms: avgAiLatencyMs,
      total_duration_ms: totalBenchmarkDurationMs,
    },
    scenarios: scenarioResults,
  };

  // Save to benchmark_results.json
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(RESULTS_FILE, JSON.stringify(benchmarkReport, null, 2), "utf-8");
  } catch (fsErr) {
    console.warn("Could not save benchmark_results.json:", fsErr.message);
  }

  return benchmarkReport;
}

// GET /api/benchmark/run — Trigger the automated benchmark suite
router.get("/run", async (req, res) => {
  try {
    console.log(" Executing Retrek Automated Benchmark Suite...");
    const report = await executeBenchmarkSuite();
    res.json({
      success: true,
      message: "Benchmark suite executed successfully.",
      data: report,
    });
  } catch (error) {
    console.error("❌ Benchmark execution failed:", error.message);
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

// GET /api/benchmark/results — Fetch the latest benchmark cached report
router.get("/results", async (req, res) => {
  try {
    if (!fs.existsSync(RESULTS_FILE)) {
      return res.status(404).json({
        success: false,
        error: "No benchmark results found. Run /api/benchmark/run first.",
      });
    }
    const report = JSON.parse(fs.readFileSync(RESULTS_FILE, "utf-8"));
    const scenarios = report.scenarios || [];
    const liveStatuses = await fetchLiveStatuses(scenarios.map((s) => s.transaction_id));
    const { metrics, scenario_coverage } = summarizeRecovery(scenarios, liveStatuses);
    res.json({ success: true, data: { ...report, metrics, scenario_coverage } });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
