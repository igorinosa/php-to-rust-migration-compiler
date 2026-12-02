import { isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { runCompilerPipeline } from '../../compiler/pipeline';
import { SAMPLE_PACKAGES } from '../../compiler/samples';
import {
  AiRepairProposal,
  CompilationReport,
  IrDiagnostic,
  PackageFile,
  PackageSource,
  PackageTestSpec,
  RegistryPackage,
  SourceMapEntry,
} from '../../compiler/types';

export type WorkspaceTab = 'workbench' | 'ir_mappings' | 'test_lab' | 'registry';

const TAB_ROUTES: Record<WorkspaceTab, string> = {
  workbench: '/workbench',
  ir_mappings: '/ir-mappings',
  test_lab: '/test-lab',
  registry: '/registry',
};

function routeToTab(url: string): WorkspaceTab {
  if (url.startsWith('/ir-mappings')) return 'ir_mappings';
  if (url.startsWith('/test-lab')) return 'test_lab';
  if (url.startsWith('/registry')) return 'registry';
  return 'workbench';
}

@Injectable({ providedIn: 'root' })
export class CompilerState {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly router = inject(Router);
  private compileTimer: ReturnType<typeof setTimeout> | null = null;

  readonly samples = SAMPLE_PACKAGES;
  readonly activeTab = signal<WorkspaceTab>('workbench');
  readonly selectedStageId = signal<number>(1);
  readonly activeSource = signal<PackageSource>(structuredClone(SAMPLE_PACKAGES[0]));

  // Live editor drafts so typing is instantaneous and compilation is debounced
  readonly draftPhpCode = signal<string>(SAMPLE_PACKAGES[0].phpCode);
  readonly draftComposerJson = signal<string>(SAMPLE_PACKAGES[0].composerJson);

  // Persistent UI state preserved across route transitions
  readonly activeFileIndex = signal<number>(0);
  readonly activeFiles = computed<PackageFile[]>(() => this.activeSource().files ?? []);
  readonly workbenchInputTab = signal<'php' | 'composer'>('php');
  readonly workbenchOutputTab = signal<'lib' | 'laravel_mod' | 'cargo' | 'tests' | 'map'>('lib');
  readonly highlightedLink = signal<SourceMapEntry | null>(null);
  readonly irOnlyActive = signal<boolean>(false);
  readonly irSearchQuery = signal<string>('');
  readonly registrySearchQuery = signal<string>('');

  readonly aiProposals = signal<AiRepairProposal[]>([]);

  readonly report = computed<CompilationReport>(() =>
    runCompilerPipeline(this.activeSource(), this.aiProposals()),
  );

  readonly registryPackages = signal<RegistryPackage[]>([]);
  readonly registryLoading = signal<boolean>(false);
  readonly registryError = signal<string | null>(null);

  readonly packagistLoading = signal<boolean>(false);
  readonly packagistError = signal<string | null>(null);

  readonly aiLoadingId = signal<string | null>(null);
  readonly aiError = signal<string | null>(null);

  readonly publishStatus = signal<{ type: 'success' | 'error'; message: string } | null>(null);

  constructor() {
    if (isPlatformBrowser(this.platformId)) {
      this.activeTab.set(routeToTab(this.router.url));
      this.router.events
        .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd))
        .subscribe((e) => {
          this.activeTab.set(routeToTab(e.urlAfterRedirects));
        });
      void this.refreshRegistry();
    }
  }

  setTab(tab: WorkspaceTab): void {
    this.flushPendingUpdates();
    this.activeTab.set(tab);
    this.publishStatus.set(null);
    void this.router.navigateByUrl(TAB_ROUTES[tab]);
  }

  selectStage(stageId: number): void {
    this.selectedStageId.set(stageId);
  }

  loadSample(sampleId: string): void {
    this.clearTimer();
    const found = this.samples.find((s) => s.id === sampleId);
    if (!found) return;
    const copy = structuredClone(found);
    this.aiProposals.set([]);
    this.aiError.set(null);
    this.packagistError.set(null);
    this.publishStatus.set(null);
    this.highlightedLink.set(null);
    this.activeFileIndex.set(0);
    const initialPhp =
      copy.files && copy.files.length > 0 ? copy.files[0].content : copy.phpCode;
    this.draftPhpCode.set(initialPhp);
    this.draftComposerJson.set(copy.composerJson);
    this.activeSource.set(copy);
  }

  selectPhpFile(index: number): void {
    this.flushPendingUpdates();
    const files = this.activeSource().files;
    if (!files || index < 0 || index >= files.length) return;
    this.activeFileIndex.set(index);
    this.draftPhpCode.set(files[index].content);
    this.highlightedLink.set(null);
  }

  updatePhpCode(phpCode: string): void {
    this.publishStatus.set(null);
    this.draftPhpCode.set(phpCode);
    this.scheduleCompile();
  }

  updateComposerJson(composerJson: string): void {
    this.publishStatus.set(null);
    this.draftComposerJson.set(composerJson);
    this.scheduleCompile();
  }

  flushPendingUpdates(): void {
    this.clearTimer();
    const php = this.draftPhpCode();
    const composer = this.draftComposerJson();
    const cur = this.activeSource();
    const hasMulti = Boolean(cur.files && cur.files.length > 1);
    const idx = Math.min(
      Math.max(0, this.activeFileIndex()),
      Math.max(0, (cur.files?.length ?? 1) - 1),
    );

    if (hasMulti && cur.files) {
      const targetFile = cur.files[idx];
      const phpChanged = targetFile ? targetFile.content !== php : false;
      const composerChanged = cur.composerJson !== composer;
      if (!phpChanged && !composerChanged) return;

      const updatedFiles = phpChanged
        ? cur.files.map((f, i) => (i === idx ? { ...f, content: php } : f))
        : cur.files;
      this.activeSource.update((prev) => ({
        ...prev,
        phpCode: idx === 0 ? php : prev.phpCode,
        composerJson: composer,
        files: updatedFiles,
      }));
      return;
    }

    if (cur.phpCode !== php || cur.composerJson !== composer) {
      const updatedFiles =
        cur.files && cur.files.length === 1
          ? [{ ...cur.files[0], content: php }]
          : cur.files;
      this.activeSource.update((prev) => ({
        ...prev,
        phpCode: php,
        composerJson: composer,
        files: updatedFiles,
      }));
    }
  }

  private clearTimer(): void {
    if (this.compileTimer !== null) {
      clearTimeout(this.compileTimer);
      this.compileTimer = null;
    }
  }

  private scheduleCompile(): void {
    this.clearTimer();
    this.compileTimer = setTimeout(() => {
      this.compileTimer = null;
      this.flushPendingUpdates();
    }, 220);
  }

  addCustomTest(spec: PackageTestSpec): void {
    this.flushPendingUpdates();
    this.activeSource.update((curr) => ({
      ...curr,
      tests: [spec, ...curr.tests],
    }));
  }

  removeCustomTest(testId: string): void {
    this.flushPendingUpdates();
    this.activeSource.update((curr) => ({
      ...curr,
      tests: curr.tests.filter((t) => t.id !== testId),
    }));
  }

  async fetchFromPackagist(packageName: string): Promise<void> {
    const trimmed = packageName.trim().toLowerCase();
    if (!trimmed) {
      this.packagistError.set('Please enter a Composer package name such as spatie/laravel-permission.');
      return;
    }

    this.packagistLoading.set(true);
    this.packagistError.set(null);

    try {
      const resp = await fetch(`/api/packagist?package=${encodeURIComponent(trimmed)}`);
      const data = (await resp.json()) as {
        error?: string;
        name?: string;
        version?: string;
        description?: string;
        license?: string;
        composerJson?: string;
        fetchedPhpSource?: string | null;
        fetchedFilePath?: string | null;
        fetchedFiles?: PackageFile[];
      };

      if (!resp.ok) {
        this.packagistError.set(data.error ?? 'Could not retrieve package from Packagist.');
        return;
      }

      const shortSlug = (data.name ?? trimmed).split('/').pop() ?? 'package';
      const classStub = shortSlug
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join('');

      const starterPhp = `<?php

namespace Imported\\${classStub || 'Package'};

use Illuminate\\Support\\ServiceProvider;

class ${classStub || 'Imported'}ServiceProvider extends ServiceProvider {
    public function register(): void {
        $this->app->singleton(
            ${classStub || 'Imported'}Contract::class,
            ${classStub || 'Imported'}Service::class
        );
    }
}

function packageHealthCheck(int $items): int {
    return $items;
}`;

      const files =
        Array.isArray(data.fetchedFiles) && data.fetchedFiles.length > 0
          ? data.fetchedFiles
          : undefined;
      const phpCode = files ? files[0].content : (data.fetchedPhpSource ?? starterPhp);
      const desc = data.fetchedFilePath
        ? `${data.description || data.name} (Loaded ${data.fetchedFilePath} from upstream repository)`
        : data.description || `Imported metadata from Packagist (${data.name}).`;

      this.clearTimer();
      this.aiProposals.set([]);
      this.highlightedLink.set(null);
      this.activeFileIndex.set(0);
      this.draftPhpCode.set(phpCode);
      this.draftComposerJson.set(data.composerJson ?? '{}');
      this.activeSource.set({
        id: `packagist-${Date.now()}`,
        name: data.name ?? trimmed,
        vendorPackage: data.name ?? trimmed,
        version: data.version ?? '1.0.0',
        description: desc,
        priorityTier: 3,
        priorityLabel: files ? `Packagist (${files.length} PHP file${files.length > 1 ? 's' : ''})` : 'Packagist Import',
        phpVersion: '^8.2',
        laravelVersion: 'Auto-detected',
        license: data.license ?? 'MIT',
        composerJson: data.composerJson ?? '{}',
        phpCode,
        files,
        dependencies: [],
        tests: files
          ? []
          : [
              {
                id: `t-pack-${Date.now()}`,
                name: 'Imported package health check',
                entryFunction: 'packageHealthCheck',
                args: [5],
                expectedBehavior: '5',
              },
            ],
      });
    } catch {
      this.packagistError.set('Network error while contacting Packagist.');
    } finally {
      this.packagistLoading.set(false);
    }
  }

  async requestAiRepair(diag: IrDiagnostic): Promise<void> {
    this.flushPendingUpdates();
    this.aiLoadingId.set(diag.id);
    this.aiError.set(null);

    try {
      const src = this.activeSource();
      const resp = await fetch('/api/llm/propose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          diagnosticId: diag.id,
          code: diag.code,
          phpSnippet: diag.phpSnippet,
          phpSource: src.phpCode,
          technicalDetail: diag.technicalDetail,
          tests: src.tests,
        }),
      });
      const data = (await resp.json()) as { proposal?: AiRepairProposal; error?: string };

      if (!resp.ok || !data.proposal) {
        this.aiError.set(data.error ?? 'AI proposal could not be generated.');
        return;
      }

      const proposal = data.proposal;
      this.aiProposals.update((prev) => [
        ...prev.filter((p) => p.diagnosticId !== proposal.diagnosticId),
        proposal,
      ]);
    } catch {
      this.aiError.set('Failed to reach AI repair service.');
    } finally {
      this.aiLoadingId.set(null);
    }
  }

  async refreshRegistry(): Promise<void> {
    this.registryLoading.set(true);
    this.registryError.set(null);
    try {
      const resp = await fetch('/api/registry');
      const data = (await resp.json()) as { packages?: RegistryPackage[]; error?: string };
      if (!resp.ok) {
        this.registryError.set(data.error ?? 'Failed to load package registry.');
        return;
      }
      this.registryPackages.set(data.packages ?? []);
    } catch {
      this.registryError.set('Network error loading package registry.');
    } finally {
      this.registryLoading.set(false);
    }
  }

  async publishCurrentToRegistry(): Promise<void> {
    this.flushPendingUpdates();
    const rep = this.report();
    this.publishStatus.set(null);

    if (rep.totalTests === 0) {
      this.publishStatus.set({
        type: 'error',
        message:
          'Add and run at least 1 behavioural test in the Test Lab before publishing to the verified registry.',
      });
      return;
    }

    if (!rep.allGatesPassed) {
      this.publishStatus.set({
        type: 'error',
        message:
          'All verification gates (syntax, static checks, license compatibility, and behavioural tests) must pass before publishing.',
      });
      return;
    }

    try {
      const resp = await fetch('/api/registry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phpPackage: rep.packageSource.vendorPackage,
          version: rep.packageSource.version,
          summary: rep.packageSource.description,
          phpCode: rep.packageSource.phpCode,
          files: rep.packageSource.files,
          composerJson: rep.packageSource.composerJson,
          tests: rep.packageSource.tests,
          aiProposals: this.aiProposals(),
        }),
      });
      const data = (await resp.json()) as { packages?: RegistryPackage[]; error?: string };
      if (!resp.ok) {
        this.publishStatus.set({
          type: 'error',
          message: data.error ?? 'Registry rejected package publication.',
        });
        return;
      }
      if (data.packages) {
        this.registryPackages.set(data.packages);
      }
      this.publishStatus.set({
        type: 'success',
        message: `Published crate "${rep.rust.crateName}" (${rep.passedTests}/${rep.totalTests} tests verified).`,
      });
    } catch {
      this.publishStatus.set({
        type: 'error',
        message: 'Could not reach registry server.',
      });
    }
  }

  async deleteRegistryPackage(id: string): Promise<void> {
    try {
      const resp = await fetch(`/api/registry/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = (await resp.json()) as { packages?: RegistryPackage[] };
      if (resp.ok && data.packages) {
        this.registryPackages.set(data.packages);
      }
    } catch {
      this.registryError.set('Could not remove package from registry.');
    }
  }

  openFromRegistry(pkg: RegistryPackage): void {
    this.clearTimer();
    this.aiProposals.set([]);
    this.aiError.set(null);
    this.publishStatus.set(null);
    this.highlightedLink.set(null);
    this.activeFileIndex.set(0);
    const files = pkg.files && pkg.files.length > 0 ? structuredClone(pkg.files) : undefined;
    const phpCode = files ? files[0].content : (pkg.phpCode || '<?php\n// Source archived in registry\n');
    const composerJson =
      pkg.composerJson ||
      `{\n  "name": "${pkg.phpPackage}",\n  "version": "${pkg.version}",\n  "license": "${pkg.license}"\n}`;
    this.draftPhpCode.set(phpCode);
    this.draftComposerJson.set(composerJson);
    this.activeSource.set({
      id: pkg.id,
      name: pkg.crateName,
      vendorPackage: pkg.phpPackage,
      version: pkg.version,
      description: pkg.summary,
      priorityTier: 3,
      priorityLabel: 'Registry Crate',
      phpVersion: '^8.2',
      laravelVersion: pkg.laravelTarget,
      license: pkg.license,
      composerJson,
      phpCode,
      files,
      dependencies: pkg.dependencies,
      tests: pkg.tests ?? [],
    });
    this.setTab('workbench');
  }
}
