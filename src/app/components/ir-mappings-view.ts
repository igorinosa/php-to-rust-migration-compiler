import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { LARAVEL_MAPPING_CATALOG } from '../../compiler/laravel-mappings';
import { CompilerState } from '../services/compiler-state';

@Component({
  selector: 'app-ir-mappings-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatIconModule],
  template: `
    <div class="space-y-6">
      <!-- Intro Header -->
      <section class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5">
        <h1 class="text-xl font-bold text-slate-900">
          Universal Blueprint (IR) & Laravel-to-Rust Mappings
        </h1>
        <p class="text-sm text-slate-600 mt-1">
          Inspect how your PHP package is translated into typed Intermediate Representation nodes, how Composer dependencies resolve to Rust crates, and how Laravel features map cleanly.
        </p>
      </section>

      <!-- IR Nodes Table -->
      <section aria-label="Intermediate Representation Nodes" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-4">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 class="text-base font-semibold text-slate-900">
              Intermediate Representation (IR) for {{ report().rust.crateName }}
            </h2>
            <p class="text-xs text-slate-600">
              Every PHP class, method, and function resolved before Rust generation.
            </p>
          </div>
          <div class="text-xs font-mono tabular-nums text-slate-600">
            {{ report().ir.nodes.length }} IR node(s) · PhpValue shim: {{ report().ir.needsPhpValueShim ? 'Active' : 'Not needed' }}
          </div>
        </div>

        @if (report().ir.nodes.length === 0) {
          <div class="p-6 text-center text-sm text-slate-600 border border-dashed border-slate-300 rounded-lg">
            No classes or functions parsed yet. Add PHP functions or classes in the Workbench to inspect their IR nodes.
          </div>
        } @else {
          <div class="overflow-x-auto border border-slate-200 rounded-lg">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th class="px-3 py-2.5 font-medium">Kind</th>
                  <th class="px-3 py-2.5 font-medium">Symbol</th>
                  <th class="px-3 py-2.5 font-medium">Inferred Rust Signature</th>
                  <th class="px-3 py-2.5 font-medium text-right">PHP Line</th>
                  <th class="px-3 py-2.5 font-medium">Conversion Mode</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200">
                @for (node of report().ir.nodes; track $index + '-' + node.id) {
                  <tr class="hover:bg-slate-50">
                    <td class="px-3 py-2.5 font-medium text-slate-800">{{ node.kind }}</td>
                    <td class="px-3 py-2.5 font-mono text-slate-900">{{ node.name }}</td>
                    <td class="px-3 py-2.5 font-mono text-slate-700">{{ node.inferredType }}</td>
                    <td class="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700">{{ node.phpLine }}</td>
                    <td class="px-3 py-2.5">
                      <span
                        class="inline-flex items-center gap-1 font-medium"
                        [class]="
                          node.mode === 'native'
                            ? 'text-emerald-700'
                            : node.mode === 'compatibility'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        "
                      >
                        <mat-icon class="!text-[14px] !w-3.5 !h-3.5" aria-hidden="true">
                          {{ node.mode === 'native' ? 'check_circle' : node.mode === 'compatibility' ? 'sync_alt' : 'block' }}
                        </mat-icon>
                        <span>{{ modeText(node.mode) }}</span>
                      </span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>

      <!-- Composer Dependency Graph -->
      <section aria-label="Composer Dependency Resolution" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-4">
        <h2 class="text-base font-semibold text-slate-900">
          Composer Dependency & Crate Resolution
        </h2>
        <div class="overflow-x-auto border border-slate-200 rounded-lg">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th class="px-3 py-2.5 font-medium">Composer Dependency</th>
                <th class="px-3 py-2.5 font-medium">Version Constraint</th>
                <th class="px-3 py-2.5 font-medium">Rust Target Equivalent</th>
                <th class="px-3 py-2.5 font-medium">Resolution Status</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200">
              @for (dep of report().packageSource.dependencies; track dep.name) {
                <tr class="hover:bg-slate-50">
                  <td class="px-3 py-2.5 font-mono text-slate-900">{{ dep.name }}</td>
                  <td class="px-3 py-2.5 font-mono tabular-nums text-slate-700">{{ dep.constraint }}</td>
                  <td class="px-3 py-2.5 font-mono text-orange-800">{{ dep.rustTarget }}</td>
                  <td class="px-3 py-2.5 text-slate-700">{{ depStatusText(dep.targetStatus) }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </section>

      <!-- Laravel-to-Rust Deterministic Mapping Reference -->
      <section aria-label="Laravel to Rust Mapping Catalog" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-4">
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 class="text-base font-semibold text-slate-900">
              Deterministic Laravel-to-Rust Framework Mappings
            </h2>
            <p class="text-xs text-slate-600">
              Rules matched in your active package are marked "Active in package".
            </p>
          </div>

          <form [formGroup]="filterForm" class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <label for="mapping-search" class="sr-only">Search mappings</label>
            <input
              id="mapping-search"
              type="text"
              formControlName="query"
              placeholder="Search feature (e.g. Service Provider)..."
              class="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 placeholder:text-slate-400 min-h-[40px]"
            />
            <div class="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              <button
                type="button"
                (click)="onlyActive.set(false)"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                [class]="!onlyActive() ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
              >
                All Rules ({{ catalog.length }})
              </button>
              <button
                type="button"
                (click)="onlyActive.set(true)"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                [class]="onlyActive() ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
              >
                Active ({{ activeMappingIds().size }})
              </button>
            </div>
          </form>
        </div>

        <div class="divide-y divide-slate-200 border border-slate-200 rounded-lg">
          @for (rule of filteredMappings(); track rule.id) {
            <div class="p-4 space-y-2.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="text-sm font-semibold text-slate-900">
                  {{ rule.phpFeature }}
                  <span class="text-xs font-normal text-slate-500">· {{ rule.category }}</span>
                </div>
                <div class="flex items-center gap-3 text-xs">
                  @if (activeMappingIds().has(rule.id)) {
                    <span class="font-semibold text-emerald-700 flex items-center gap-1">
                      <mat-icon class="!text-[14px] !w-3.5 !h-3.5" aria-hidden="true">check_circle</mat-icon>
                      <span>Active in package</span>
                    </span>
                  }
                  <span class="text-slate-600">{{ rule.rustEquivalent }}</span>
                </div>
              </div>
              <p class="text-xs text-slate-600">{{ rule.notes }}</p>
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono">
                <div class="p-2.5 rounded bg-slate-950 text-slate-200 overflow-x-auto">
                  <div class="text-[10px] text-slate-400 mb-1">PHP / Laravel</div>
                  {{ rule.phpExample }}
                </div>
                <div class="p-2.5 rounded bg-slate-950 text-emerald-200 overflow-x-auto">
                  <div class="text-[10px] text-slate-400 mb-1">Laravel Rust Target</div>
                  {{ rule.rustExample }}
                </div>
              </div>
            </div>
          } @empty {
            <div class="p-6 text-center text-xs text-slate-600">
              No mapping rules match your filter.
            </div>
          }
        </div>
      </section>
    </div>
  `,
})
export class IrMappingsView {
  readonly state = inject(CompilerState);
  readonly report = this.state.report;
  readonly catalog = LARAVEL_MAPPING_CATALOG;

  readonly onlyActive = this.state.irOnlyActive;
  readonly searchQuery = this.state.irSearchQuery;

  readonly filterForm = new FormGroup({
    query: new FormControl(this.searchQuery(), { nonNullable: true }),
  });

  readonly activeMappingIds = computed(
    () => new Set(this.report().ir.appliedMappings.map((m) => m.id)),
  );

  readonly filteredMappings = computed(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const activeIds = this.activeMappingIds();
    return this.catalog.filter((rule) => {
      if (this.onlyActive() && !activeIds.has(rule.id)) return false;
      if (!q) return true;
      return (
        rule.phpFeature.toLowerCase().includes(q) ||
        rule.rustEquivalent.toLowerCase().includes(q) ||
        rule.category.toLowerCase().includes(q) ||
        rule.notes.toLowerCase().includes(q)
      );
    });
  });

  constructor() {
    this.filterForm.controls.query.valueChanges.pipe(takeUntilDestroyed()).subscribe((val) => {
      this.searchQuery.set(val);
    });
  }

  modeText(mode: string): string {
    if (mode === 'native') return 'Native deterministic';
    if (mode === 'compatibility') return 'Compatibility shim';
    if (mode === 'llm_assisted') return 'AI-verified';
    return 'Isolated';
  }

  depStatusText(status: string): string {
    if (status === 'native_crate') return 'Mapped to native Rust crate';
    if (status === 'verified_package') return 'Resolved via verified package';
    if (status === 'adapter_needed') return 'Requires compatibility adapter';
    return 'Queued for conversion';
  }
}
