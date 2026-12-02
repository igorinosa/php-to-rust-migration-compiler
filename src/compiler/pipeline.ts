import { generateRustCrate } from './codegen';
import { buildIr, toSnakeCase } from './ir';
import { parsePhp, parsePhpFiles } from './parser';
import {
  AiRepairProposal,
  CompilationReport,
  CompilerStageSummary,
  ComposerDependency,
  LicenseCheck,
  PackageSource,
} from './types';
import { runBehaviouralVerification, runMutationCheck } from './verifier';

export function evaluateLicense(spdx: string): LicenseCheck {
  const norm = spdx.trim().toUpperCase();
  if (norm === 'MIT' || norm === 'BSD-3-CLAUSE' || norm === 'BSD-2-CLAUSE' || norm === 'ISC') {
    return {
      spdx,
      compatible: true,
      attributionRequired: true,
      note: `${spdx} is permissive. Keep upstream copyright notice in generated Cargo crate.`,
    };
  }
  if (norm.startsWith('APACHE')) {
    return {
      spdx,
      compatible: true,
      attributionRequired: true,
      note: `${spdx} is permissive with patent grant; preserve NOTICE file on publication.`,
    };
  }
  if (norm.includes('GPL')) {
    return {
      spdx,
      compatible: false,
      attributionRequired: true,
      note: `${spdx} is copyleft. Converted Rust crate must retain compatible copyleft licensing before publishing.`,
    };
  }
  return {
    spdx: spdx || 'UNSPECIFIED',
    compatible: false,
    attributionRequired: true,
    note: 'License unspecified or custom. Verify redistribution rights before publishing.',
  };
}

export function parseComposerMetadata(
  composerJsonText: string,
  fallback: PackageSource,
): {
  vendorPackage: string;
  version: string;
  license: string;
  phpVersion: string;
  laravelVersion: string;
  dependencies: ComposerDependency[];
} {
  try {
    const parsed = JSON.parse(composerJsonText) as {
      name?: string;
      version?: string;
      license?: string | string[];
      require?: Record<string, string>;
    };
    const license = Array.isArray(parsed.license)
      ? parsed.license.join(' OR ')
      : parsed.license ?? fallback.license;

    const existingByName = new Map(fallback.dependencies.map((d) => [d.name, d]));
    const hasExplicitRequire = parsed.require !== undefined && parsed.require !== null;
    const deps: ComposerDependency[] = Object.entries(parsed.require ?? {}).map(([name, constraint]) => {
      const existing = existingByName.get(name);
      if (name === 'php') {
        return {
          name,
          constraint,
          category: 'php',
          rustTarget: existing?.rustTarget ?? 'Rust 2024 std',
          targetStatus: existing?.targetStatus ?? 'native_crate',
        };
      }
      if (name.startsWith('illuminate/') || name.startsWith('laravel/')) {
        return {
          name,
          constraint,
          category: 'laravel',
          rustTarget: existing?.rustTarget ?? `laravel_rust::${name.split('/')[1] ?? 'core'}`,
          targetStatus: existing?.targetStatus ?? 'verified_package',
        };
      }
      return {
        name,
        constraint,
        category: 'composer',
        rustTarget: existing?.rustTarget ?? `converted_${toSnakeCase(name.replace('/', '_'))}`,
        targetStatus: existing?.targetStatus ?? 'pending_conversion',
      };
    });

    return {
      vendorPackage: parsed.name ?? fallback.vendorPackage,
      version: parsed.version ?? fallback.version,
      license,
      phpVersion: parsed.require?.['php'] ?? fallback.phpVersion,
      laravelVersion:
        parsed.require?.['illuminate/support'] ??
        parsed.require?.['laravel/framework'] ??
        fallback.laravelVersion,
      dependencies: hasExplicitRequire ? deps : fallback.dependencies,
    };
  } catch {
    return {
      vendorPackage: fallback.vendorPackage,
      version: fallback.version,
      license: fallback.license,
      phpVersion: fallback.phpVersion,
      laravelVersion: fallback.laravelVersion,
      dependencies: fallback.dependencies,
    };
  }
}

export function runCompilerPipeline(
  source: PackageSource,
  aiProposals: AiRepairProposal[] = [],
): CompilationReport {
  const t0 = Date.now();
  const meta = parseComposerMetadata(source.composerJson, source);
  const hydratedSource: PackageSource = {
    ...source,
    ...meta,
  };
  const licenseCheck = evaluateLicense(hydratedSource.license);

  // Stage 2: Parse PHP (single file or multi-file package)
  const useMultiFile = hydratedSource.files && hydratedSource.files.length > 1;
  const combinedPhp = useMultiFile
    ? hydratedSource.files!.map((f) => `// === ${f.path} ===\n${f.content}`).join('\n\n')
    : hydratedSource.phpCode;
  const program = useMultiFile
    ? parsePhpFiles(hydratedSource.files!)
    : parsePhp(hydratedSource.phpCode);

  // Stage 3 & 4: IR & Laravel Mappings
  const crateName = toSnakeCase(
    (hydratedSource.vendorPackage.split('/').pop() ?? hydratedSource.name).replace(/[^a-zA-Z0-9_]/g, '_'),
  ) || 'converted_crate';
  const ir = buildIr(program, combinedPhp, crateName);

  for (const diag of ir.diagnostics) {
    const match = aiProposals.find((p) => p.diagnosticId === diag.id);
    if (match) {
      diag.aiProposal = match;
    }
  }

  // Stage 5 & 6: Deterministic Rust Codegen & Static Verification
  const rust = generateRustCrate(ir, hydratedSource.tests, aiProposals);

  // Stage 7: Differential Behavioural Verification (PHP AST vs Generated Rust src/lib.rs) & Mutation Check
  const testResults = runBehaviouralVerification(program, ir, hydratedSource.tests, rust.libRs);
  const mutationSummary = runMutationCheck(program, hydratedSource.tests);
  const passedTests = testResults.filter((t) => t.matched).length;
  const totalTests = testResults.length;

  const hasParseErrors = program.errors.length > 0;
  const hasFailedChecks = rust.staticChecks.some((c) => !c.passed);
  const hasDiagnosticsWarning = ir.diagnostics.some((d) => !d.aiProposal?.accepted);
  const allBehavioralPassed = totalTests > 0 && passedTests === totalTests;
  const allGatesPassed = !hasParseErrors && !hasFailedChecks && allBehavioralPassed && licenseCheck.compatible;

  const totalDuration = Math.max(1, Date.now() - t0);

  const stages: CompilerStageSummary[] = [
    {
      id: 1,
      key: 'acquisition',
      title: '1. Source Acquisition & Dependencies',
      plainTitle: '1. Gather Package',
      plainDescription: 'Checks Composer dependencies, PHP/Laravel versions, and open-source license.',
      status: licenseCheck.compatible ? 'passed' : 'warning',
      durationMs: Math.max(1, Math.round(totalDuration * 0.12)),
      summary: `${hydratedSource.dependencies.length} dependencies · License ${licenseCheck.spdx}`,
    },
    {
      id: 2,
      key: 'parsing',
      title: '2. Parsing & Semantic Analysis',
      plainTitle: '2. Read PHP Code',
      plainDescription: 'Turns raw PHP files into a structured tree of classes, functions, and types.',
      status: hasParseErrors ? 'failed' : 'passed',
      durationMs: Math.max(1, Math.round(totalDuration * 0.18)),
      summary: hasParseErrors
        ? `${program.errors.length} syntax error(s) found`
        : `${program.classes.length} classes, ${program.functions.length} functions parsed`,
    },
    {
      id: 3,
      key: 'ir',
      title: '3. Intermediate Representation (IR)',
      plainTitle: '3. Blueprint (IR)',
      plainDescription: 'Resolves PHP quirks into strict types before writing any Rust code.',
      status: ir.diagnostics.length > 0 ? 'warning' : 'passed',
      durationMs: Math.max(1, Math.round(totalDuration * 0.16)),
      summary: `${ir.nodes.length} IR nodes · ${ir.diagnostics.length} diagnostic(s)`,
    },
    {
      id: 4,
      key: 'mapping',
      title: '4. Laravel API & Language Mapping',
      plainTitle: '4. Laravel Map',
      plainDescription: 'Maps Laravel providers, collections, and facades to Rust equivalents.',
      status: 'passed',
      durationMs: Math.max(1, Math.round(totalDuration * 0.12)),
      summary: `${ir.appliedMappings.length} framework/stdlib mapping(s) applied`,
    },
    {
      id: 5,
      key: 'codegen',
      title: '5. Deterministic Rust Codegen',
      plainTitle: '5. Write Rust Files',
      plainDescription: 'Generates Cargo.toml, src/lib.rs, tests, and PHP-to-Rust line links.',
      status: hasParseErrors ? 'failed' : 'passed',
      durationMs: Math.max(1, Math.round(totalDuration * 0.16)),
      summary: `${rust.modeBreakdown.nativePercent}% native Rust (${rust.libRs.split('\n').length} lines)`,
    },
    {
      id: 6,
      key: 'compile_repair',
      title: '6. Static Check & Optional AI Gate',
      plainTitle: '6. Safety Check',
      plainDescription: 'Verifies safe Rust rules; escalates to AI only if an unsupported pattern appears.',
      status: hasFailedChecks ? 'warning' : hasDiagnosticsWarning ? 'warning' : 'passed',
      durationMs: Math.max(1, Math.round(totalDuration * 0.12)),
      summary: `${rust.staticChecks.filter((c) => c.passed).length}/${rust.staticChecks.length} safety checks passed`,
    },
    {
      id: 7,
      key: 'verification',
      title: '7. Behavioural Equivalence Gate',
      plainTitle: '7. Prove It Matches',
      plainDescription: 'Runs identical inputs on the PHP AST and generated Rust src/lib.rs to prove equivalence.',
      status: totalTests === 0 || !allBehavioralPassed ? 'warning' : 'passed',
      durationMs: Math.max(1, Math.round(totalDuration * 0.14)),
      summary:
        totalTests === 0
          ? '0 tests — add a test in Test Lab'
          : `${passedTests}/${totalTests} behavioural tests matched`,
    },
  ];

  return {
    packageSource: hydratedSource,
    licenseCheck,
    stages,
    program,
    ir,
    rust,
    testResults,
    mutationSummary,
    passedTests,
    totalTests,
    allGatesPassed,
    compiledAt: new Date().toISOString(),
  };
}
