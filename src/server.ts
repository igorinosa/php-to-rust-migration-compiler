import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import { GoogleGenAI, Type } from '@google/genai';
import express from 'express';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIr, toSnakeCase } from './compiler/ir';
import { parsePhp, parsePhpFiles } from './compiler/parser';
import { parseComposerMetadata, runCompilerPipeline } from './compiler/pipeline';
import { SAMPLE_PACKAGES } from './compiler/samples';
import {
  AiRepairProposal,
  PackageFile,
  PackageSource,
  PackageTestSpec,
  RegistryPackage,
} from './compiler/types';
import { validateAiProposal } from './compiler/verifier';

const browserDistFolder = join(import.meta.dirname, '../browser');
const dataDir = join(process.cwd(), '.data');
const registryFile = join(dataDir, 'registry.json');

const app = express();
app.use(express.json({ limit: '1mb' }));

const angularApp = new AngularNodeAppEngine();

let writeQueue: Promise<void> = Promise.resolve();

function buildSeedRegistry(): RegistryPackage[] {
  const seedIds = ['pure-billing-calc', 'laravel-payment-provider', 'spatie-permission-guard'];
  return seedIds
    .map((id) => SAMPLE_PACKAGES.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
    .map((pkg) => {
      const report = runCompilerPipeline(pkg);
      return {
        id: `reg-${pkg.id}`,
        crateName: report.rust.crateName,
        phpPackage: pkg.vendorPackage,
        version: pkg.version,
        laravelTarget: pkg.laravelVersion,
        license: report.licenseCheck.spdx,
        nativePercent: report.rust.modeBreakdown.nativePercent,
        passedTests: report.passedTests,
        totalTests: report.totalTests,
        verifiedAt: '2026-12-01T09:00:00.000Z',
        summary: pkg.description,
        dependencies: pkg.dependencies,
        phpCode: pkg.phpCode,
        files: pkg.files,
        composerJson: pkg.composerJson,
        tests: pkg.tests,
        libRs: report.rust.libRs,
        cargoToml: report.rust.cargoToml,
        laravelRustModRs: report.rust.laravelRustModRs,
      };
    });
}

function loadRegistry(): RegistryPackage[] {
  try {
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
    }
    if (!existsSync(registryFile)) {
      const seeded = buildSeedRegistry();
      const tmp = `${registryFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(seeded, null, 2), 'utf-8');
      renameSync(tmp, registryFile);
      return seeded;
    }
    const raw = readFileSync(registryFile, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return buildSeedRegistry();
    }
    const seeds = buildSeedRegistry();
    const seedById = new Map(seeds.map((s) => [s.id, s]));
    const seedByPkg = new Map(seeds.map((s) => [s.phpPackage, s]));
    let migrated = false;
    const hydrated = (parsed as RegistryPackage[]).map((pkg) => {
      const seed = seedById.get(pkg.id) ?? seedByPkg.get(pkg.phpPackage);
      const isStaleSeed =
        seed &&
        (!pkg.tests ||
          pkg.tests.length === 0 ||
          (seed.laravelRustModRs && !pkg.laravelRustModRs) ||
          pkg.libRs.includes('2026.1-laravel-rust-1.x') ||
          pkg.cargoToml.includes('laravel_rust = "0.4"'));
      if (isStaleSeed && seed) {
        migrated = true;
        return {
          ...pkg,
          nativePercent: seed.nativePercent,
          passedTests: seed.passedTests,
          totalTests: seed.totalTests,
          tests: pkg.tests && pkg.tests.length > 0 ? pkg.tests : seed.tests,
          libRs: seed.libRs,
          cargoToml: seed.cargoToml,
          laravelRustModRs: seed.laravelRustModRs,
        };
      }
      return pkg;
    });
    if (migrated) {
      const tmp = `${registryFile}.${process.pid}.migrate.tmp`;
      writeFileSync(tmp, JSON.stringify(hydrated, null, 2), 'utf-8');
      renameSync(tmp, registryFile);
    }
    return hydrated;
  } catch {
    return buildSeedRegistry();
  }
}

function mutateRegistrySerialized<T>(mutator: (current: RegistryPackage[]) => { next: RegistryPackage[]; result: T }): Promise<T> {
  const run = writeQueue.then(() => {
    const current = loadRegistry();
    const { next, result } = mutator(current);
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
    }
    const tmp = `${registryFile}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
    renameSync(tmp, registryFile);
    return result;
  });
  writeQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

// --- API: Registry ---
app.get('/api/registry', (_req, res) => {
  res.json({ packages: loadRegistry() });
});

app.post('/api/registry', async (req, res) => {
  const body = req.body as {
    phpPackage?: unknown;
    version?: unknown;
    summary?: unknown;
    phpCode?: unknown;
    composerJson?: unknown;
    files?: unknown;
    tests?: unknown;
    aiProposals?: unknown;
  };

  if (
    !body ||
    typeof body.phpPackage !== 'string' ||
    typeof body.phpCode !== 'string' ||
    !body.phpPackage.trim()
  ) {
    res.status(400).json({ error: 'Missing required phpPackage or phpCode for registry publication.' });
    return;
  }

  if (body.phpCode.length > 100_000) {
    res.status(400).json({ error: 'PHP source exceeds maximum allowed registry size (100 KB).' });
    return;
  }

  if (body.composerJson !== undefined && (typeof body.composerJson !== 'string' || body.composerJson.length > 32_000)) {
    res.status(400).json({ error: 'composerJson must be a string of at most 32 KB.' });
    return;
  }

  if (body.tests !== undefined && (!Array.isArray(body.tests) || body.tests.length > 100)) {
    res.status(400).json({ error: 'tests must be an array of at most 100 test cases.' });
    return;
  }

  if (body.files !== undefined && (!Array.isArray(body.files) || body.files.length > 20)) {
    res.status(400).json({ error: 'files must be an array of at most 20 PHP files.' });
    return;
  }

  const vendorPkg = body.phpPackage.trim();
  const tests: PackageTestSpec[] = Array.isArray(body.tests)
    ? (body.tests as PackageTestSpec[]).filter(
        (t) => t && typeof t.entryFunction === 'string' && Array.isArray(t.args),
      )
    : [];

  let files: PackageFile[] | undefined;
  if (Array.isArray(body.files)) {
    const validFiles: PackageFile[] = [];
    let totalFileChars = 0;
    for (const f of body.files as PackageFile[]) {
      if (
        !f ||
        typeof f.path !== 'string' ||
        typeof f.content !== 'string' ||
        !f.path.trim() ||
        f.path.length > 260 ||
        f.path.split('/').some((seg) => seg === '..') ||
        f.content.length > 100_000
      ) {
        res.status(400).json({ error: 'Invalid or oversized file entry in files bundle.' });
        return;
      }
      totalFileChars += f.content.length;
      if (totalFileChars > 200_000) {
        res.status(400).json({ error: 'Combined multi-file bundle exceeds maximum allowed size (200 KB).' });
        return;
      }
      validFiles.push({ path: f.path.trim(), content: f.content });
    }
    if (validFiles.length > 0) {
      files = validFiles;
    }
  }

  const source: PackageSource = {
    id: `verify-${Date.now()}`,
    name: vendorPkg,
    vendorPackage: vendorPkg,
    version: typeof body.version === 'string' && body.version.trim() ? body.version.trim() : '1.0.0',
    description:
      typeof body.summary === 'string' && body.summary.trim()
        ? body.summary.trim()
        : 'Deterministically converted and verified PHP package.',
    priorityTier: 3,
    priorityLabel: 'Verified Crate',
    phpVersion: '^8.2',
    laravelVersion: 'Auto-detected',
    license: 'MIT',
    composerJson: typeof body.composerJson === 'string' ? body.composerJson : '{}',
    phpCode: body.phpCode,
    files,
    tests,
    dependencies: [],
  };

  // Re-validate any incoming AI proposals server-side so clients cannot forge `accepted: true`
  const rawProposals = Array.isArray(body.aiProposals) ? body.aiProposals.slice(0, 20) : [];
  const aiProposals: AiRepairProposal[] = [];
  if (rawProposals.length > 0) {
    const meta = parseComposerMetadata(source.composerJson, source);
    const hydratedPkg = meta.vendorPackage;
    const crateName =
      toSnakeCase((hydratedPkg.split('/').pop() ?? vendorPkg).replace(/[^a-zA-Z0-9_]/g, '_')) ||
      'converted_crate';
    const useMulti = files && files.length > 1;
    const combinedPhp = useMulti
      ? files!.map((f) => `// === ${f.path} ===\n${f.content}`).join('\n\n')
      : source.phpCode;
    const program = useMulti ? parsePhpFiles(files!) : parsePhp(source.phpCode);
    const ir = buildIr(program, combinedPhp, crateName);
    const differentialContext = tests.length > 0 ? { program, ir, specs: tests } : undefined;

    for (const raw of rawProposals) {
      const cand = raw as Partial<AiRepairProposal> | null;
      if (!cand || typeof cand.diagnosticId !== 'string' || typeof cand.proposedRustCode !== 'string') {
        continue;
      }
      const validated = validateAiProposal(
        cand.diagnosticId,
        cand.proposedRustCode,
        typeof cand.explanation === 'string' ? cand.explanation.slice(0, 500) : '',
        typeof cand.modelName === 'string' ? cand.modelName.slice(0, 80) : 'server-revalidated',
        differentialContext,
      );
      aiProposals.push(validated);
    }
  }

  // Re-run deterministic compiler pipeline server-side so verification gates cannot be bypassed
  const report = runCompilerPipeline(source, aiProposals);
  if (report.totalTests === 0) {
    res.status(422).json({
      error: 'Verification gate blocked publication: at least 1 behavioural test must pass before publishing.',
    });
    return;
  }
  if (!report.allGatesPassed) {
    const reasons: string[] = [];
    if (report.program.errors.length > 0) reasons.push(`${report.program.errors.length} PHP syntax error(s)`);
    if (!report.licenseCheck.compatible) reasons.push(`license ${report.licenseCheck.spdx} requires review`);
    if (report.rust.staticChecks.some((c) => !c.passed)) reasons.push('static safety check failed');
    if (report.passedTests < report.totalTests) {
      reasons.push(`${report.passedTests}/${report.totalTests} behavioural tests matched`);
    }
    res.status(422).json({
      error: `Server verification gate blocked publication: ${reasons.join(', ')}.`,
    });
    return;
  }

  const entry: RegistryPackage = {
    id: `reg-${report.rust.crateName}-${Date.now()}`,
    crateName: report.rust.crateName,
    phpPackage: report.packageSource.vendorPackage,
    version: report.packageSource.version,
    laravelTarget: report.packageSource.laravelVersion,
    license: report.licenseCheck.spdx,
    nativePercent: report.rust.modeBreakdown.nativePercent,
    passedTests: report.passedTests,
    totalTests: report.totalTests,
    verifiedAt: new Date().toISOString(),
    summary: report.packageSource.description,
    dependencies: report.packageSource.dependencies,
    phpCode: report.packageSource.phpCode,
    files: report.packageSource.files,
    composerJson: report.packageSource.composerJson,
    tests: report.packageSource.tests,
    libRs: report.rust.libRs,
    cargoToml: report.rust.cargoToml,
    laravelRustModRs: report.rust.laravelRustModRs,
  };

  try {
    const { saved, packages } = await mutateRegistrySerialized((items) => {
      const updated = [entry, ...items.filter((i) => i.phpPackage !== entry.phpPackage)];
      return { next: updated, result: { saved: entry, packages: updated } };
    });
    res.status(201).json({ package: saved, packages });
  } catch {
    res.status(500).json({ error: 'Failed to persist crate to registry.' });
  }
});

app.delete('/api/registry/:id', async (req, res) => {
  const id = req.params.id;
  try {
    const packages = await mutateRegistrySerialized((items) => {
      const next = items.filter((p) => p.id !== id);
      return { next, result: next };
    });
    res.json({ packages });
  } catch {
    res.status(500).json({ error: 'Failed to remove crate from registry.' });
  }
});

interface GitHubTreeItem {
  name?: string;
  path?: string;
  type?: string;
  download_url?: string;
}

function sanitizeRepoRelPath(rawPath: string): string | null {
  const cleaned = rawPath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return null;
  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !/^[a-zA-Z0-9._-]+$/.test(seg)) {
      return null;
    }
  }
  return segments.map((seg) => encodeURIComponent(seg)).join('/');
}

function isAllowedGitHubDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'raw.githubusercontent.com' || parsed.hostname === 'github.com')
    );
  } catch {
    return false;
  }
}

async function fetchGitHubPhpFiles(
  ownerRepo: string,
  rootDirs: string[],
  maxFiles = 6,
  maxTotalBytes = 48_000,
): Promise<PackageFile[]> {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(ownerRepo)) {
    return [];
  }
  const collected: PackageFile[] = [];
  let totalBytes = 0;

  const visitDir = async (dirPath: string, depth: number): Promise<void> => {
    if (depth > 2 || collected.length >= maxFiles || totalBytes >= maxTotalBytes) return;
    const safeEncodedPath = sanitizeRepoRelPath(dirPath);
    if (!safeEncodedPath) return;
    try {
      const resp = await fetch(`https://api.github.com/repos/${ownerRepo}/contents/${safeEncodedPath}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'php-to-rust-migration-compiler' },
        signal: AbortSignal.timeout(3000),
      });
      if (!resp.ok) return;
      const entries = (await resp.json()) as GitHubTreeItem[];
      if (!Array.isArray(entries)) return;

      for (const e of entries) {
        if (collected.length >= maxFiles || totalBytes >= maxTotalBytes) break;
        if (
          e.type === 'file' &&
          typeof e.name === 'string' &&
          e.name.endsWith('.php') &&
          typeof e.download_url === 'string' &&
          isAllowedGitHubDownloadUrl(e.download_url)
        ) {
          const rawResp = await fetch(e.download_url, { signal: AbortSignal.timeout(2500) });
          if (rawResp.ok) {
            const content = await rawResp.text();
            if (content.length > 0 && content.length <= 24_000 && totalBytes + content.length <= maxTotalBytes) {
              collected.push({ path: e.path ?? `${dirPath}/${e.name}`, content });
              totalBytes += content.length;
            }
          }
        }
      }

      for (const e of entries) {
        if (collected.length >= maxFiles || totalBytes >= maxTotalBytes) break;
        if (e.type === 'dir' && typeof e.path === 'string' && sanitizeRepoRelPath(e.path)) {
          await visitDir(e.path, depth + 1);
        }
      }
    } catch {
      // Non-fatal: continue with already collected files
    }
  };

  for (const root of rootDirs) {
    if (collected.length >= maxFiles) break;
    await visitDir(root, 0);
  }
  return collected;
}

// --- API: Packagist Acquisition Proxy ---
app.get('/api/packagist', async (req, res) => {
  const pkgParam = String(req.query['package'] ?? '').trim().toLowerCase();
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(pkgParam)) {
    res.status(400).json({
      error: 'Enter a valid Composer package name in vendor/package format (for example, spatie/laravel-permission).',
    });
    return;
  }

  try {
    const response = await fetch(`https://packagist.org/packages/${pkgParam}.json`, {
      headers: { Accept: 'application/json', 'User-Agent': 'php-to-rust-migration-compiler' },
    });
    if (!response.ok) {
      res.status(response.status === 404 ? 404 : 502).json({
        error:
          response.status === 404
            ? `Package "${pkgParam}" was not found on Packagist.`
            : `Packagist returned HTTP ${response.status}.`,
      });
      return;
    }

    const data = (await response.json()) as {
      package?: {
        name?: string;
        description?: string;
        repository?: string;
        versions?: Record<
          string,
          {
            version?: string;
            license?: string[];
            require?: Record<string, string>;
            autoload?: { 'psr-4'?: Record<string, string | string[]> };
          }
        >;
      };
    };

    const pkg = data.package;
    if (!pkg || !pkg.versions) {
      res.status(502).json({ error: 'Unexpected response structure from Packagist.' });
      return;
    }

    const versionKeys = Object.keys(pkg.versions).filter(
      (v) => !v.includes('dev') && !v.includes('alpha') && !v.includes('beta') && !v.includes('RC'),
    );
    const latestKey = versionKeys[0] ?? Object.keys(pkg.versions)[0];
    const latest = pkg.versions[latestKey];

    const composerObj = {
      name: pkg.name ?? pkgParam,
      version: latest?.version ?? latestKey ?? '1.0.0',
      description: pkg.description ?? '',
      license: latest?.license ?? ['MIT'],
      require: latest?.require ?? { php: '^8.2' },
    };

    const psr4Dirs = Object.values(latest?.autoload?.['psr-4'] ?? {})
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .filter((d): d is string => typeof d === 'string' && sanitizeRepoRelPath(d) !== null);
    const searchRoots = psr4Dirs.length > 0 ? psr4Dirs : ['src', 'lib', 'app'];

    let fetchedFiles: PackageFile[] = [];
    const repoUrl = pkg.repository ?? '';
    const ghMatch = repoUrl.match(/github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+?)(?:\.git)?$/i);
    if (ghMatch) {
      fetchedFiles = await fetchGitHubPhpFiles(ghMatch[1], searchRoots);
    }

    const fetchedPhpSource =
      fetchedFiles.length === 1
        ? fetchedFiles[0].content
        : fetchedFiles.length > 1
          ? fetchedFiles.map((f) => `// === ${f.path} ===\n${f.content}`).join('\n\n')
          : null;
    const fetchedFilePath =
      fetchedFiles.length > 0 ? fetchedFiles.map((f) => f.path).join(', ') : null;

    res.json({
      name: composerObj.name,
      version: composerObj.version,
      description: composerObj.description,
      license: Array.isArray(composerObj.license) ? composerObj.license[0] ?? 'MIT' : 'MIT',
      repository: repoUrl,
      require: composerObj.require,
      composerJson: JSON.stringify(composerObj, null, 2),
      fetchedPhpSource,
      fetchedFilePath,
      fetchedFiles,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error reaching Packagist.';
    res.status(502).json({ error: `Could not reach Packagist: ${message}` });
  }
});

// --- API: Optional LLM Escalation Gate (Gemini) ---
app.post('/api/llm/propose', async (req, res) => {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey) {
    res.status(503).json({
      error:
        'Optional AI repair is unavailable because GEMINI_API_KEY is not configured. The deterministic PhpValue compatibility fallback remains active.',
    });
    return;
  }

  const body = req.body as {
    diagnosticId?: unknown;
    code?: unknown;
    phpSnippet?: unknown;
    phpSource?: unknown;
    technicalDetail?: unknown;
    tests?: unknown;
  };

  if (
    typeof body.diagnosticId !== 'string' ||
    !/^[a-zA-Z0-9_-]{3,80}$/.test(body.diagnosticId) ||
    typeof body.phpSnippet !== 'string' ||
    body.phpSnippet.trim().length === 0
  ) {
    res.status(400).json({ error: 'Invalid diagnosticId or phpSnippet for AI proposal.' });
    return;
  }

  const snippet = body.phpSnippet.slice(0, 2000);
  const phpSource = typeof body.phpSource === 'string' ? body.phpSource.slice(0, 24_000) : snippet;
  const diagCode = typeof body.code === 'string' ? body.code.slice(0, 64) : 'E_DYNAMIC_DISPATCH';
  const techDetail = typeof body.technicalDetail === 'string' ? body.technicalDetail.slice(0, 500) : '';
  const specs: PackageTestSpec[] = Array.isArray(body.tests)
    ? (body.tests as PackageTestSpec[]).filter(
        (t) => t && typeof t.entryFunction === 'string' && Array.isArray(t.args),
      )
    : [];

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const prompt = `You are assisting a deterministic PHP-to-Rust Migration Compiler.
The deterministic compiler encountered an unsupported or dynamic PHP construct and emitted this diagnostic:
- Code: ${diagCode}
- Detail: ${techDetail}
- PHP Snippet: ${snippet}

Full PHP context:
\`\`\`php
${phpSource}
\`\`\`

Propose a safe, idiomatic, deterministic Rust expression (for example using an explicit \`match\` over known method names or returning \`Result<..., crate::Error>\`) that replaces the dynamic construct WITHOUT using \`unsafe\`, \`eval\`, or external processes.
Keep \`proposedRustCode\` to a concise valid Rust expression or block that compiles cleanly inside the function body.`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            proposedRustCode: {
              type: Type.STRING,
              description: 'Safe Rust replacement expression or match block without unsafe.',
            },
            explanation: {
              type: Type.STRING,
              description: 'Plain-language 1-2 sentence explanation of how the Rust code preserves PHP behaviour.',
            },
          },
          required: ['proposedRustCode', 'explanation'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      proposedRustCode?: string;
      explanation?: string;
    };

    let differentialContext:
      | { program: ReturnType<typeof parsePhp>; ir: ReturnType<typeof buildIr>; specs: PackageTestSpec[] }
      | undefined;
    if (specs.length > 0 && phpSource) {
      const program = parsePhp(phpSource);
      const ir = buildIr(program, phpSource, toSnakeCase('candidate_crate'));
      differentialContext = { program, ir, specs };
    }

    const proposal = validateAiProposal(
      body.diagnosticId,
      parsed.proposedRustCode ?? '',
      parsed.explanation ?? 'AI proposed a safe static dispatch replacement.',
      'gemini-4-hydrogen',
      differentialContext,
    );

    res.json({ proposal });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini request failed.';
    res.status(502).json({ error: `AI repair proposal failed: ${message}` });
  }
});

app.use(
  express.static(browserDistFolder, {
    maxAge: '1y',
    index: false,
    redirect: false,
  }),
);

app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) =>
      response ? writeResponseToNodeResponse(response, res) : next(),
    )
    .catch(next);
});

if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 3000;
  app.listen(port, (error) => {
    if (error) {
      throw error;
    }

    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

export const reqHandler = createNodeRequestHandler(app);
