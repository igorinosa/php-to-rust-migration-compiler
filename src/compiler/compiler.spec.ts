import { describe, it, expect } from 'vitest';
import { parsePhp, parsePhpFiles } from './parser';
import { buildIr } from './ir';
import { generateRustCrate } from './codegen';
import { parseComposerMetadata, runCompilerPipeline } from './pipeline';
import { SAMPLE_PACKAGES } from './samples';
import { runBehaviouralVerification, validateAiProposal } from './verifier';

describe('PHP-to-Rust Migration Compiler', () => {
  it('deterministically converts calculateTotal PHP function into identical Rust output', () => {
    const php = `<?php
function calculateTotal(float $price, int $quantity): float {
    return $price * $quantity;
}`;
    const ast = parsePhp(php);
    expect(ast.errors.length).toBe(0);
    expect(ast.functions.length).toBe(1);

    const ir = buildIr(ast, php, 'billing_math');
    expect(ir.needsPhpValueShim).toBe(false);

    const rust1 = generateRustCrate(ir, []);
    const rust2 = generateRustCrate(ir, []);
    expect(rust1.libRs).toBe(rust2.libRs);
    expect(rust1.cargoToml).toBe(rust2.cargoToml);

    expect(rust1.libRs).toMatch(/pub fn calculate_total\(price: f64, quantity: i64\) -> f64/);
    expect(rust1.libRs).toMatch(/price \* quantity as f64/);

    const billingSample = SAMPLE_PACKAGES.find((p) => p.id === 'pure-billing-calc');
    expect(billingSample).toBeDefined();
    const billingReport = runCompilerPipeline(billingSample!);
    expect(billingReport.rust.libRs).toMatch(
      /\(\(subtotal - discount\) \* 10_f64\.powi\(2 as i32\)\)\.round\(\)/,
    );
    expect(billingReport.passedTests).toBe(billingReport.totalTests);
    expect(billingReport.allGatesPassed).toBe(true);
  });

  it('preserves operator precedence for parenthesized addition before multiplication', () => {
    const php = `<?php
function weightedSum(float $a, float $b, float $c): float {
    return ($a + $b) * $c;
}`;
    const report = runCompilerPipeline({
      id: 'prec-test',
      name: 'Precedence Test',
      vendorPackage: 'acme/prec-test',
      version: '1.0.0',
      description: 'Checks binary operator precedence preservation',
      priorityTier: 1,
      priorityLabel: 'Tier 1',
      phpVersion: '^8.2',
      laravelVersion: 'Standalone PHP',
      license: 'MIT',
      composerJson: '{"name":"acme/prec-test","license":"MIT","require":{}}',
      phpCode: php,
      dependencies: [],
      tests: [
        {
          id: 'p1',
          name: '(2 + 3) * 4 == 20',
          entryFunction: 'weightedSum',
          args: [2, 3, 4],
          expectedBehavior: '20',
        },
      ],
    });

    expect(report.program.errors.length).toBe(0);
    expect(report.rust.libRs).toMatch(/\(a \+ b\) \* c/);
    expect(report.passedTests).toBe(report.totalTests);
    expect(report.totalTests).toBeGreaterThanOrEqual(1);
    expect(report.allGatesPassed).toBe(true);
  });

  it('maps Laravel PaymentServiceProvider singleton registration and property defaults deterministically', () => {
    const sample = SAMPLE_PACKAGES.find((p) => p.id === 'laravel-payment-provider');
    expect(sample).toBeDefined();
    const report = runCompilerPipeline(sample!);
    expect(report.program.errors.length).toBe(0);
    expect(report.allGatesPassed).toBe(true);
    expect(report.rust.libRs).toMatch(/impl laravel_rust::ServiceProvider for PaymentServiceProvider/);
    expect(report.rust.libRs).toMatch(/impl Default for StripeGateway/);
    expect(report.rust.libRs).toMatch(/fee_rate: 0\.029/);
    expect(report.rust.libRs).toMatch(/app\.singleton::<dyn PaymentGateway>/);
    expect(report.rust.laravelRustModRs).toContain('pub struct Container');
    expect(report.passedTests).toBe(report.totalTests);
  });

  it('emits E_DYNAMIC_DISPATCH diagnostic and PhpValue shim for dynamic method calls', () => {
    const sample = SAMPLE_PACKAGES.find((p) => p.id === 'dynamic-method-dispatch');
    expect(sample).toBeDefined();
    const report = runCompilerPipeline(sample!);
    expect(report.ir.needsPhpValueShim).toBe(true);
    expect(report.ir.diagnostics.some((d) => d.code === 'E_DYNAMIC_DISPATCH')).toBe(true);
    expect(report.rust.libRs).toMatch(/pub enum PhpValue/);
    expect(report.rust.libRs).toMatch(/call_dynamic/);
  });

  it('isolates runtime eval() while converting safe functions natively', () => {
    const sample = SAMPLE_PACKAGES.find((p) => p.id === 'runtime-eval-isolation');
    expect(sample).toBeDefined();
    const report = runCompilerPipeline(sample!);
    expect(report.ir.diagnostics.some((d) => d.code === 'E_RUNTIME_EVAL' && d.mode === 'isolated')).toBe(true);
    expect(report.rust.libRs).toMatch(/pub fn safe_tax\(amount: f64, tax_rate: f64\) -> f64/);
    expect(report.licenseCheck.compatible).toBe(false);
  });

  it('validates AI proposals for safety rules and runs differential tests when context is supplied', () => {
    const unsafeProposal = validateAiProposal(
      'diag-dyn-6',
      'unsafe { std::mem::transmute(x) }',
      'Unsafe hack',
      'gemini-4-hydrogen',
    );
    expect(unsafeProposal.accepted).toBe(false);
    expect(unsafeProposal.ruleViolations.length).toBeGreaterThan(0);
    expect(unsafeProposal.verifiedByDifferentialTests).toBe(false);

    const safeProposal = validateAiProposal(
      'diag-dyn-6',
      'match method_name { "handleOrder" => handler.handle_order(payload), _ => Err(crate::Error::DynamicDispatch(method_name.to_string())) }',
      'Uses explicit static match on known handler methods',
      'gemini-4-hydrogen',
    );
    expect(safeProposal.accepted).toBe(true);
    expect(safeProposal.ruleViolations.length).toBe(0);
    expect(safeProposal.verifiedByDifferentialTests).toBe(false);

    const php = `<?php
function safeDouble(float $v): float {
    return $v * 2.0;
}`;
    const program = parsePhp(php);
    const ir = buildIr(program, php, 'safe_double');
    const verifiedProposal = validateAiProposal(
      'diag-dyn-99',
      'match method_name { "double" => Ok(val), _ => Err(crate::Error::DynamicDispatch(method_name.to_string())) }',
      'Explicit typed match branch',
      'gemini-4-hydrogen',
      {
        program,
        ir,
        specs: [
          {
            id: 'sd-1',
            name: 'Doubles float input',
            entryFunction: 'safeDouble',
            args: [5],
            expectedBehavior: '10',
          },
        ],
      },
    );
    expect(verifiedProposal.accepted).toBe(true);
    expect(verifiedProposal.verifiedByDifferentialTests).toBe(true);
  });

  it('converts PHP 8 match expressions, traits, enums, constructor promotion, and checks mutants', () => {
    const php = `<?php
trait TaxHelper {
    public function addTax(float $amount, float $rate): float {
        return $amount + ($amount * $rate);
    }
}

enum Tier: string {
    case Vip = "vip";
    case Standard = "standard";
}

class Counter {
    public function __construct(public int $total = 0) {}

    public function bump(int $step): int {
        $this->total += $step;
        return $this->total;
    }
}

function tierMultiplier(string $tier): float {
    return match ($tier) {
        "vip" => 0.8,
        "pro" => 0.9,
        default => 1.0,
    };
}`;
    const report = runCompilerPipeline({
      id: 'match-trait-test',
      name: 'Match Trait Test',
      vendorPackage: 'acme/match-trait',
      version: '1.0.0',
      description: 'Test match, trait, enum, and promoted ctor',
      priorityTier: 1,
      priorityLabel: 'Tier 1',
      phpVersion: '^8.3',
      laravelVersion: 'Standalone PHP',
      license: 'MIT',
      composerJson: '{"name":"acme/match-trait","license":"MIT","require":{}}',
      phpCode: php,
      dependencies: [],
      tests: [
        {
          id: 'm1',
          name: 'VIP tier multiplier',
          entryFunction: 'tierMultiplier',
          args: ['vip'],
          expectedBehavior: '0.8',
        },
        {
          id: 'm2',
          name: 'Tax helper calculation',
          entryFunction: 'addTax',
          className: 'TaxHelper',
          args: [100, 0.2],
          expectedBehavior: '120',
        },
        {
          id: 'm3',
          name: 'Counter mutates self via bump',
          entryFunction: 'bump',
          className: 'Counter',
          args: [5],
          expectedBehavior: '5',
        },
      ],
    });

    expect(report.program.errors.length).toBe(0);
    expect(report.rust.libRs).toMatch(/pub trait TaxHelper/);
    expect(report.rust.libRs).toMatch(/pub enum Tier/);
    expect(report.rust.libRs).toMatch(/pub fn value\(&self\) -> &'static str/);
    expect(report.rust.libRs).toMatch(/pub fn bump\(&mut self, step: i64\) -> i64/);
    expect(report.rust.libRs).toMatch(/match tier/);
    expect(report.passedTests).toBe(report.totalTests);
    expect(report.mutationSummary.totalMutants).toBeGreaterThanOrEqual(1);
    expect(report.mutationSummary.killedMutants).toBeGreaterThanOrEqual(1);
  });

  it('handles early returns in Result functions, for loops, and .= string concatenation', () => {
    const php = `<?php
function safeDivideSum(int $limit, float $divisor): float {
    if ($divisor == 0.0) {
        throw new \\InvalidArgumentException("Zero divisor");
    }
    if ($limit <= 0) {
        return 0.0;
    }
    $sum = 0.0;
    for ($i = 1; $i <= $limit; $i++) {
        $sum += $i;
    }
    return $sum / $divisor;
}

function buildGreeting(string $name): string {
    $out = "Hello, ";
    $out .= $name;
    return $out;
}`;
    const report = runCompilerPipeline({
      id: 'control-flow-test',
      name: 'Control Flow Test',
      vendorPackage: 'acme/control-flow',
      version: '1.0.0',
      description: 'Tests Result early return, for loops, and .= assignment',
      priorityTier: 1,
      priorityLabel: 'Tier 1',
      phpVersion: '^8.2',
      laravelVersion: 'Standalone PHP',
      license: 'MIT',
      composerJson: '{"name":"acme/control-flow","license":"MIT","require":{}}',
      phpCode: php,
      dependencies: [],
      tests: [
        {
          id: 'cf-1',
          name: 'Early return 0 when limit <= 0',
          entryFunction: 'safeDivideSum',
          args: [0, 2.0],
          expectedBehavior: '0',
        },
        {
          id: 'cf-2',
          name: 'Throws on zero divisor',
          entryFunction: 'safeDivideSum',
          args: [3, 0.0],
          expectedBehavior: 'Err(Zero divisor)',
        },
        {
          id: 'cf-3',
          name: 'Sums 1..4 divided by 2',
          entryFunction: 'safeDivideSum',
          args: [4, 2.0],
          expectedBehavior: '5',
        },
        {
          id: 'cf-4',
          name: 'String .= concatenation',
          entryFunction: 'buildGreeting',
          args: ['Rust'],
          expectedBehavior: '"Hello, Rust"',
        },
      ],
    });

    expect(report.program.errors.length).toBe(0);
    expect(report.rust.libRs).toMatch(/return Ok\(0\.0\);/);
    expect(report.rust.libRs).not.toMatch(/\.\s*=/);
    expect(report.rust.libRs).toMatch(/out = format!\("\{\}\{\}", out, name\);/);
    expect(report.passedTests).toBe(report.totalTests);
    expect(report.totalTests).toBeGreaterThanOrEqual(4);
    expect(report.allGatesPassed).toBe(true);
  });

  it('catches broken generated Rust output via differential evaluation', () => {
    const php = `<?php
function addTwo(int $x): int {
    return $x + 2;
}`;
    const program = parsePhp(php);
    const ir = buildIr(program, php, 'add_two');
    const brokenRust = `pub fn add_two(x: i64) -> i64 { x + 999 }`;
    const results = runBehaviouralVerification(
      program,
      ir,
      [
        {
          id: 'reg-diff',
          name: 'Detects broken Rust output',
          entryFunction: 'addTwo',
          args: [3],
          expectedBehavior: '5',
        },
      ],
      brokenRust,
    );
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].phpOutput).toBe('5');
    expect(results[0].rustExpectedOutput).toBe('1002');
    expect(results[0].matched).toBe(false);
  });

  it('blocks allGatesPassed when tests are empty and clears stale deps on empty require', () => {
    const baseSample = structuredClone(SAMPLE_PACKAGES[0]);
    const meta = parseComposerMetadata(
      '{"name":"acme/clean","version":"1.0.0","license":"MIT","require":{}}',
      baseSample,
    );
    expect(meta.dependencies.length).toBe(0);

    const reportNoTests = runCompilerPipeline({
      ...baseSample,
      tests: [],
    });
    expect(reportNoTests.totalTests).toBe(0);
    expect(reportNoTests.allGatesPassed).toBe(false);
    const stage7 = reportNoTests.stages.find((s) => s.id === 7);
    expect(stage7?.status).toBe('warning');
  });

  it('parses and compiles multi-file PHP packages cleanly', () => {
    const files = [
      {
        path: 'src/Models/Item.php',
        content: `<?php
function taxMultiplier(): float { return 1.1; }`,
      },
      {
        path: 'src/Calc.php',
        content: `<?php
function totalWithTax(float $amount): float { return $amount * taxMultiplier(); }`,
      },
    ];
    const parsed = parsePhpFiles(files);
    expect(parsed.errors.length).toBe(0);
    expect(parsed.functions.length).toBe(2);

    const report = runCompilerPipeline({
      id: 'multi-file',
      name: 'Multi File',
      vendorPackage: 'acme/multi-file',
      version: '1.0.0',
      description: 'Multi-file bundle test',
      priorityTier: 1,
      priorityLabel: 'Tier 1',
      phpVersion: '^8.2',
      laravelVersion: 'Standalone PHP',
      license: 'MIT',
      composerJson: '{"name":"acme/multi-file","license":"MIT","require":{}}',
      phpCode: files[0].content,
      files,
      dependencies: [],
      tests: [
        {
          id: 'mf-1',
          name: 'Cross-file helper call matches',
          entryFunction: 'totalWithTax',
          args: [10],
          expectedBehavior: '11',
        },
      ],
    });

    expect(report.passedTests).toBe(report.totalTests);
    expect(report.totalTests).toBeGreaterThanOrEqual(1);
    expect(report.allGatesPassed).toBe(true);
  });

  it('handles switch fallthrough on string params, f64 += i64 compound assignment, and for-loop continue', () => {
    const php = `<?php
function oddSumFloat(int $limit): float {
    $sum = 0.0;
    for ($i = 1; $i <= $limit; $i++) {
        if ($i % 2 === 0) {
            continue;
        }
        $sum += $i;
    }
    return $sum;
}

function tierLabel(string $tier): string {
    switch ($tier) {
        case "vip":
        case "pro":
            return "priority";
        default:
            return "standard";
    }
}`;
    const report = runCompilerPipeline({
      id: 'switch-for-continue',
      name: 'Switch & For Continue',
      vendorPackage: 'acme/switch-for-continue',
      version: '1.0.0',
      description: 'Verifies switch fallthrough, float compound assignment, and for continue',
      priorityTier: 1,
      priorityLabel: 'Tier 1',
      phpVersion: '^8.2',
      laravelVersion: 'Standalone PHP',
      license: 'MIT',
      composerJson: '{"name":"acme/switch-for-continue","license":"MIT","require":{}}',
      phpCode: php,
      dependencies: [],
      tests: [
        {
          id: 'sfc-1',
          name: 'Odd sum up to 5 equals 9',
          entryFunction: 'oddSumFloat',
          args: [5],
          expectedBehavior: '9',
        },
        {
          id: 'sfc-2',
          name: 'Switch fallthrough matches first empty case vip',
          entryFunction: 'tierLabel',
          args: ['vip'],
          expectedBehavior: '"priority"',
        },
        {
          id: 'sfc-3',
          name: 'Switch fallthrough matches pro',
          entryFunction: 'tierLabel',
          args: ['pro'],
          expectedBehavior: '"priority"',
        },
        {
          id: 'sfc-4',
          name: 'Switch default matches guest',
          entryFunction: 'tierLabel',
          args: ['guest'],
          expectedBehavior: '"standard"',
        },
      ],
    });

    expect(report.program.errors.length).toBe(0);
    expect(report.rust.libRs).toMatch(/sum \+= i as f64;/);
    expect(report.rust.libRs).toMatch(/match tier \{/);
    expect(report.rust.libRs).not.toMatch(/tier\.as_str\(\)/);
    expect(report.rust.libRs).toMatch(/"vip" \| "pro" =>/);
    expect(report.passedTests).toBe(report.totalTests);
    expect(report.allGatesPassed).toBe(true);
  });
});
