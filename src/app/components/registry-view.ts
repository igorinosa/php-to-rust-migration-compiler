import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { RegistryPackage } from '../../compiler/types';
import { CompilerState } from '../services/compiler-state';

@Component({
  selector: 'app-registry-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatIconModule],
  template: `
    <div class="space-y-6">
      <!-- Registry Header -->
      <section class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div class="max-w-2xl">
          <h1 class="text-xl font-bold text-slate-900">
            Verified Rust Package Registry
          </h1>
          <p class="text-sm text-slate-600 mt-1">
            Only packages that pass static checks, license review, and differential behavioural equivalence appear here. Click any crate to reopen it in the Workbench.
          </p>
        </div>

        <form [formGroup]="searchForm" class="flex items-center gap-2 shrink-0">
          <label for="registry-search" class="sr-only">Search converted crates</label>
          <input
            id="registry-search"
            type="text"
            formControlName="query"
            placeholder="Search crate or PHP package..."
            class="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 placeholder:text-slate-400 min-h-[44px] sm:w-64"
          />
          <button
            type="button"
            (click)="state.refreshRegistry()"
            class="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium rounded-lg border border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100 min-h-[44px]"
          >
            <mat-icon class="!text-[18px] !w-[18px] !h-[18px]" aria-hidden="true">refresh</mat-icon>
            <span class="hidden sm:inline">Refresh</span>
          </button>
        </form>
      </section>

      @if (state.registryError(); as err) {
        <div role="alert" class="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-900">
          {{ err }}
        </div>
      }

      <!-- Registry Table / Cards -->
      @if (state.registryLoading() && filteredPackages().length === 0) {
        <div class="border border-slate-200 bg-white rounded-xl p-6 space-y-3" aria-busy="true">
          <div class="h-5 bg-slate-200 rounded w-1/3"></div>
          <div class="h-10 bg-slate-100 rounded w-full"></div>
          <div class="h-10 bg-slate-100 rounded w-full"></div>
        </div>
      } @else if (filteredPackages().length === 0) {
        <div class="border border-slate-200 bg-white rounded-xl p-8 text-center space-y-3">
          <div class="text-sm font-semibold text-slate-900">
            No converted crates match your search
          </div>
          <p class="text-xs text-slate-600">
            Compile any PHP or Laravel package in the Workbench and click "Publish Verified Crate" to add it here.
          </p>
          <button
            type="button"
            (click)="state.setTab('workbench')"
            class="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-orange-700 text-white hover:bg-orange-800 min-h-[40px]"
          >
            <mat-icon class="!text-[16px] !w-4 !h-4" aria-hidden="true">arrow_back</mat-icon>
            <span>Go to Workbench</span>
          </button>
        </div>
      } @else {
        <section aria-label="Published Rust Crates" class="border border-slate-200 bg-white rounded-xl overflow-hidden">
          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs sm:text-sm">
              <thead class="bg-slate-50 text-slate-600 border-b border-slate-200 text-xs">
                <tr>
                  <th class="px-4 py-3 font-medium">Rust Crate / Upstream PHP</th>
                  <th class="px-4 py-3 font-medium">Target & License</th>
                  <th class="px-4 py-3 font-medium text-right">Native Rust</th>
                  <th class="px-4 py-3 font-medium text-right">Tests Passed</th>
                  <th class="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200">
                @for (pkg of filteredPackages(); track pkg.id) {
                  <tr class="hover:bg-slate-50/80">
                    <td class="px-4 py-3.5">
                      <div class="font-semibold font-mono text-slate-900">{{ pkg.crateName }}</div>
                      <div class="text-xs text-slate-600 mt-0.5">
                        {{ pkg.phpPackage }} · v{{ pkg.version }}
                      </div>
                      <div class="text-xs text-slate-500 mt-0.5 line-clamp-1">{{ pkg.summary }}</div>
                    </td>
                    <td class="px-4 py-3.5 text-xs text-slate-700">
                      <div>{{ pkg.laravelTarget }}</div>
                      <div class="text-slate-500 mt-0.5">License: {{ pkg.license }}</div>
                    </td>
                    <td class="px-4 py-3.5 text-right font-mono tabular-nums font-medium text-slate-900">
                      {{ pkg.nativePercent }}%
                    </td>
                    <td class="px-4 py-3.5 text-right font-mono tabular-nums">
                      <span class="inline-flex items-center gap-1 font-semibold text-emerald-700">
                        <mat-icon class="!text-[15px] !w-4 !h-4" aria-hidden="true">verified</mat-icon>
                        <span>{{ pkg.passedTests }}/{{ pkg.totalTests }}</span>
                      </span>
                    </td>
                    <td class="px-4 py-3.5 text-right whitespace-nowrap">
                      <div class="inline-flex items-center gap-2">
                        <button
                          type="button"
                          (click)="inspectingPkg.set(pkg)"
                          class="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 min-h-[36px]"
                        >
                          <mat-icon class="!text-[15px] !w-4 !h-4" aria-hidden="true">code</mat-icon>
                          <span>Inspect</span>
                        </button>
                        <button
                          type="button"
                          (click)="state.openFromRegistry(pkg)"
                          class="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 min-h-[36px]"
                        >
                          <mat-icon class="!text-[15px] !w-4 !h-4" aria-hidden="true">open_in_new</mat-icon>
                          <span>Open</span>
                        </button>

                        @if (confirmDeleteId() === pkg.id) {
                          <button
                            type="button"
                            [attr.aria-label]="'Confirm remove ' + pkg.crateName"
                            (click)="confirmRemove(pkg.id)"
                            class="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-red-700 text-white hover:bg-red-800 min-h-[36px]"
                          >
                            <span>Confirm</span>
                          </button>
                          <button
                            type="button"
                            (click)="confirmDeleteId.set(null)"
                            class="inline-flex items-center px-2 py-1.5 text-xs font-medium rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 min-h-[36px]"
                          >
                            Cancel
                          </button>
                        } @else {
                          <button
                            type="button"
                            [attr.aria-label]="'Remove ' + pkg.crateName"
                            (click)="confirmDeleteId.set(pkg.id)"
                            class="inline-flex items-center justify-center p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:text-red-700 hover:border-red-200 hover:bg-red-50 min-h-[36px] min-w-[36px]"
                          >
                            <mat-icon class="!text-[16px] !w-4 !h-4" aria-hidden="true">delete_outline</mat-icon>
                          </button>
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      }

      @if (inspectingPkg(); as pkg) {
        <section aria-label="Crate source preview" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h2 class="text-base font-semibold text-slate-900 font-mono">
                {{ pkg.crateName }} — Generated Crate Snapshot
              </h2>
              <p class="text-xs text-slate-600">
                Upstream {{ pkg.phpPackage }} v{{ pkg.version }} · Verified {{ pkg.passedTests }}/{{ pkg.totalTests }} tests
              </p>
            </div>
            <button
              type="button"
              (click)="inspectingPkg.set(null)"
              class="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
            >
              <mat-icon class="!text-[16px] !w-4 !h-4" aria-hidden="true">close</mat-icon>
              <span>Close</span>
            </button>
          </div>
          <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div class="border border-slate-200 rounded-lg overflow-hidden">
              <div class="px-3 py-1.5 bg-slate-100 border-b border-slate-200 text-xs font-mono font-medium text-slate-700">
                src/lib.rs
              </div>
              <pre class="font-mono text-xs p-3.5 bg-slate-950 text-emerald-100 overflow-auto max-h-80 code-scroll"><code>{{ pkg.libRs }}</code></pre>
            </div>
            <div class="border border-slate-200 rounded-lg overflow-hidden">
              <div class="px-3 py-1.5 bg-slate-100 border-b border-slate-200 text-xs font-mono font-medium text-slate-700">
                Cargo.toml
              </div>
              <pre class="font-mono text-xs p-3.5 bg-slate-950 text-slate-200 overflow-auto max-h-80 code-scroll"><code>{{ pkg.cargoToml }}</code></pre>
            </div>
            @if (pkg.laravelRustModRs) {
              <div class="lg:col-span-2 border border-slate-200 rounded-lg overflow-hidden">
                <div class="px-3 py-1.5 bg-slate-100 border-b border-slate-200 text-xs font-mono font-medium text-slate-700">
                  src/laravel_rust.rs
                </div>
                <pre class="font-mono text-xs p-3.5 bg-slate-950 text-emerald-100 overflow-auto max-h-80 code-scroll"><code>{{ pkg.laravelRustModRs }}</code></pre>
              </div>
            }
          </div>
        </section>
      }
    </div>
  `,
})
export class RegistryView {
  readonly state = inject(CompilerState);
  readonly query = this.state.registrySearchQuery;
  readonly inspectingPkg = signal<RegistryPackage | null>(null);
  readonly confirmDeleteId = signal<string | null>(null);

  readonly searchForm = new FormGroup({
    query: new FormControl(this.query(), { nonNullable: true }),
  });

  readonly filteredPackages = computed(() => {
    const q = this.query().trim().toLowerCase();
    const list = this.state.registryPackages();
    if (!q) return list;
    return list.filter(
      (p) =>
        p.crateName.toLowerCase().includes(q) ||
        p.phpPackage.toLowerCase().includes(q) ||
        p.summary.toLowerCase().includes(q),
    );
  });

  constructor() {
    this.searchForm.controls.query.valueChanges.pipe(takeUntilDestroyed()).subscribe((val) => {
      this.query.set(val);
    });
  }

  confirmRemove(id: string): void {
    this.confirmDeleteId.set(null);
    if (this.inspectingPkg()?.id === id) {
      this.inspectingPkg.set(null);
    }
    void this.state.deleteRegistryPackage(id);
  }
}
