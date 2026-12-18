#!/usr/bin/env node
// Qodana SARIF verification gate (§11.1.4).
// Enforces: readable SARIF, completed invocation, enabled inspections > 0, no tool errors,
// expected source scope present, and total result count === 0 (including warnings).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REQUIRED_SCOPE_PREFIXES = Object.freeze(['engine/', 'local/', 'web/']);

function isRuleEnabled(rule, disabledRuleIds) {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.enabled === false) return false;
  if (rule.defaultConfiguration && rule.defaultConfiguration.enabled === false) return false;
  if (typeof rule.id === 'string' && disabledRuleIds.has(rule.id)) return false;
  return true;
}

/**
 * Verify a parsed SARIF 2.1.0 report object against §11.1.4 requirements.
 * @param {any} sarif
 * @param {{ requiredScopePrefixes?: string[] }} [opts]
 */
export function verifySarifObject(sarif, opts = {}) {
  const failures = [];
  if (!sarif || typeof sarif !== 'object' || !Array.isArray(sarif.runs) || sarif.runs.length === 0) {
    return {
      status: 'HOLD',
      failures: ['missing_or_empty_sarif_runs'],
      totalResults: null,
      enabledRules: 0,
      scannedArtifactCount: 0
    };
  }

  let totalResults = 0;
  let enabledRules = 0;
  let completedInvocations = 0;
  let toolErrorCount = 0;
  const scannedArtifacts = new Set();

  for (let i = 0; i < sarif.runs.length; i++) {
    const run = sarif.runs[i];
    const invocations = Array.isArray(run?.invocations) ? run.invocations : [];
    const disabledRuleIds = new Set();
    for (const inv of invocations) {
      if (inv?.executionSuccessful === true) completedInvocations++;
      else failures.push(`run[${i}]: invocation did not complete successfully`);

      const notifications = Array.isArray(inv?.toolExecutionNotifications) ? inv.toolExecutionNotifications : [];
      for (const n of notifications) {
        if (n?.level === 'error') {
          toolErrorCount++;
          failures.push(`run[${i}]: tool execution error: ${n.message?.text ?? 'unknown'}`);
        }
      }

      const overrides = Array.isArray(inv?.ruleConfigurationOverrides) ? inv.ruleConfigurationOverrides : [];
      for (const ov of overrides) {
        if (ov?.configuration?.enabled === false && typeof ov?.descriptor?.id === 'string') {
          disabledRuleIds.add(ov.descriptor.id);
        }
      }
    }

    const driver = run?.tool?.driver;
    const rules = Array.isArray(driver?.rules) ? driver.rules : [];
    const extRules = (run?.tool?.extensions ?? []).flatMap((ext) => (Array.isArray(ext?.rules) ? ext.rules : []));
    for (const rule of [...rules, ...extRules]) {
      if (isRuleEnabled(rule, disabledRuleIds)) {
        enabledRules++;
      }
    }

    for (const art of run?.artifacts ?? []) {
      const uri = art?.location?.uri;
      if (typeof uri === 'string' && uri.trim().length > 0) {
        scannedArtifacts.add(uri.replace(/\\/g, '/'));
      }
    }

    const results = Array.isArray(run?.results) ? run.results : [];
    totalResults += results.length;
  }

  if (completedInvocations === 0) failures.push('no_completed_invocation');
  if (enabledRules <= 0) failures.push('zero_enabled_inspections');
  if (totalResults > 0) failures.push(`nonzero_findings_${totalResults}`);
  if (scannedArtifacts.size === 0) failures.push('zero_scanned_artifacts');

  const required = opts.requiredScopePrefixes ?? [];
  if (required.length > 0) {
    for (const prefix of required) {
      const found = Array.from(scannedArtifacts).some((u) => u.startsWith(prefix) || u.includes(`/${prefix}`));
      if (!found) failures.push(`missing_expected_scope_${prefix}`);
    }
  }

  return {
    status: failures.length === 0 ? 'PASS' : 'HOLD',
    completedInvocations,
    enabledRules,
    toolErrorCount,
    totalResults,
    scannedArtifactCount: scannedArtifacts.size,
    failures
  };
}

function main() {
  const sarifPath = process.argv[2];
  if (!sarifPath || !fs.existsSync(sarifPath)) {
    console.log(
      JSON.stringify(
        {
          tool: 'verify-sarif',
          status: 'HOLD',
          failures: ['sarif_file_missing']
        },
        null,
        2
      )
    );
    process.exitCode = 1;
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(sarifPath, 'utf8'));
  } catch {
    console.log(
      JSON.stringify(
        {
          tool: 'verify-sarif',
          status: 'HOLD',
          failures: ['sarif_json_unparseable']
        },
        null,
        2
      )
    );
    process.exitCode = 1;
    return;
  }

  const res = verifySarifObject(parsed, { requiredScopePrefixes: DEFAULT_REQUIRED_SCOPE_PREFIXES });
  console.log(JSON.stringify({ tool: 'verify-sarif', ...res }, null, 2));
  if (res.status !== 'PASS') process.exitCode = 1;
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main();
}
