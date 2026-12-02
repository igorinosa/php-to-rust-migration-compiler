import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { SourceMapEntry } from '../../compiler/types';
import { CompilerState } from '../services/compiler-state';
import { PipelineBar } from './pipeline-bar';

@Component({
  selector: 'app-workbench-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatIconModule, PipelineBar],
  template: `
    <div class="space-y-6">
      <!-- Top Acquisition & Sample Chooser -->
      <section aria-label="Choose or import a PHP package" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div class="max-w-2xl">
            <h1 class="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              Turn PHP & Laravel packages into fast, safe Rust
            </h1>
            <p class="text-sm text-slate-600 mt-1">
              Pick an example below, paste your own PHP code, or fetch metadata from Packagist. Every rule runs step-by-step so outputs match the original package.
            </p>
          </div>

          <form
            [formGroup]="packagistForm"
            (ngSubmit)="importPackagist()"
            class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0"
          >
            <label for="packagist-input" class="sr-only">Composer package name</label>
            <input
              id="packagist-input"
              type="text"
              formControlName="packageName"
              placeholder="e.g. monolog/monolog"
              class="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 placeholder:text-slate-400 focus:outline-2 focus:outline-orange-700 min-h-[44px] sm:w-56"
            />
            <button
              type="submit"
              [disabled]="state.packagistLoading()"
              class="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100 disabled:opacity-60 transition-colors min-h-[44px] whitespace-nowrap shrink-0"
            >
              <mat-icon class="!text-[18px] !w-[18px] !h-[18px]" aria-hidden="true">cloud_download</mat-icon>
              <span>{{ state.packagistLoading() ? 'Fetching...' : 'Fetch Packagist' }}</span>
            </button>
          </form>
        </div>

        @if (state.packagistError(); as err) {
          <div role="alert" class="flex items-center gap-2 text-xs sm:text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
            <mat-icon class="!text-[18px] !w-[18px] !h-[18px] shrink-0" aria-hidden="true">error_outline</mat-icon>
            <span>{{ err }}</span>
          </div>
        }

        <!-- Easy Sample Package Buttons -->
        <div class="pt-3 border-t border-slate-200">
          <div class="text-xs font-medium text-slate-600 mb-2">
            Try a ready-made example package:
          </div>
          <div class="flex flex-wrap gap-2">
            @for (sample of state.samples; track sample.id) {
              <button
                type="button"
                (click)="state.loadSample(sample.id)"
                [attr.aria-pressed]="activeSourceId() === sample.id"
                class="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-3 py-2 text-xs font-medium rounded-lg border transition-colors min-h-[40px] max-w-full text-left"
                [class]="
                  activeSourceId() === sample.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                "
              >
                <span>{{ sample.name }}</span>
                <span class="opacity-70 font-normal">· {{ sample.priorityLabel }}</span>
              </button>
            }
          </div>
        </div>
      </section>

      <!-- 7-Stage Pipeline Stepper -->
      <app-pipeline-bar [stages]="report().stages" />

      <!-- Side-by-Side PHP Input and Rust Output -->
      <section aria-label="PHP Input and Rust Output" class="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <!-- Left Pane: Original PHP & Composer -->
        <div class="border border-slate-200 bg-white rounded-xl overflow-hidden flex flex-col">
          <div class="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg" role="tablist" aria-label="Input file selector">
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="inputTab() === 'php'"
                (click)="state.workbenchInputTab.set('php')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                [class]="inputTab() === 'php' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
              >
                PHP Source (.php)
              </button>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="inputTab() === 'composer'"
                (click)="state.workbenchInputTab.set('composer')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                [class]="inputTab() === 'composer' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
              >
                composer.json
              </button>
            </div>

            <div class="text-xs text-slate-600 tabular-nums">
              {{ report().packageSource.vendorPackage }} · v{{ report().packageSource.version }}
              @if (report().packageSource.files; as files) {
                <span> · {{ files.length }} file(s)</span>
              }
            </div>
          </div>

          <div class="p-4 flex-1 flex flex-col gap-3">
            @if (inputTab() === 'php') {
              @if (state.activeFiles().length > 1) {
                <div class="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="PHP source files">
                  @for (file of state.activeFiles(); track file.path) {
                    <button
                      type="button"
                      role="tab"
                      [attr.aria-selected]="state.activeFileIndex() === $index"
                      (click)="state.selectPhpFile($index)"
                      class="px-2.5 py-1.5 text-xs font-mono rounded-md border transition-colors min-h-[34px]"
                      [class]="
                        state.activeFileIndex() === $index
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      "
                    >
                      {{ file.path }}
                    </button>
                  }
                </div>
              }
              <label for="php-editor" class="text-xs font-medium text-slate-700">
                Original PHP code (edit below to test live conversion)
              </label>
              <textarea
                #phpTextarea
                id="php-editor"
                [formControl]="phpControl"
                spellcheck="false"
                rows="16"
                class="w-full flex-1 font-mono text-xs sm:text-[13px] leading-relaxed p-3.5 rounded-lg border border-slate-300 bg-slate-950 text-slate-100 focus:outline-2 focus:outline-orange-600 code-scroll resize-y min-h-[340px]"
              ></textarea>
            } @else {
              <label for="composer-editor" class="text-xs font-medium text-slate-700">
                Composer package metadata & license
              </label>
              <textarea
                id="composer-editor"
                [formControl]="composerControl"
                spellcheck="false"
                rows="16"
                class="w-full flex-1 font-mono text-xs sm:text-[13px] leading-relaxed p-3.5 rounded-lg border border-slate-300 bg-slate-950 text-slate-100 focus:outline-2 focus:outline-orange-600 code-scroll resize-y min-h-[340px]"
              ></textarea>
            }

            @if (report().program.errors.length > 0) {
              <div role="alert" class="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 space-y-1">
                <div class="font-semibold flex items-center gap-1.5">
                  <mat-icon class="!text-[16px] !w-4 !h-4" aria-hidden="true">warning</mat-icon>
                  <span>PHP Syntax Error Found</span>
                </div>
                @for (err of report().program.errors; track $index) {
                  <div class="font-mono">Line {{ err.line }}:{{ err.col }} — {{ err.message }}</div>
                }
              </div>
            }

            @if (highlightedLink(); as link) {
              <div class="p-2.5 rounded-lg bg-orange-50 border border-orange-200 text-xs text-orange-950 flex items-center justify-between gap-2">
                <span>
                  Trace link: <strong class="font-mono">{{ link.label }}</strong> — PHP line {{ link.phpLine }} maps to Rust lines {{ link.rustLineStart }}–{{ link.rustLineEnd }}
                </span>
                <button
                  type="button"
                  (click)="state.highlightedLink.set(null)"
                  class="text-xs font-medium underline hover:no-underline shrink-0"
                >
                  Clear
                </button>
              </div>
            }
          </div>
        </div>

        <!-- Right Pane: Generated Rust Crate -->
        <div class="border border-slate-200 bg-white rounded-xl overflow-hidden flex flex-col">
          <div class="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full" role="tablist" aria-label="Rust output files">
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="outputTab() === 'lib'"
                (click)="state.workbenchOutputTab.set('lib')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                [class]="outputTab() === 'lib' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
              >
                src/lib.rs
              </button>
              @if (report().rust.laravelRustModRs) {
                <button
                  type="button"
                  role="tab"
                  [attr.aria-selected]="outputTab() === 'laravel_mod'"
                  (click)="state.workbenchOutputTab.set('laravel_mod')"
                  class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                  [class]="outputTab() === 'laravel_mod' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
                >
                  src/laravel_rust.rs
                </button>
              }
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="outputTab() === 'cargo'"
                (click)="state.workbenchOutputTab.set('cargo')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                [class]="outputTab() === 'cargo' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
              >
                Cargo.toml
              </button>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="outputTab() === 'tests'"
                (click)="state.workbenchOutputTab.set('tests')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                [class]="outputTab() === 'tests' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
              >
                tests/spec.rs
              </button>
              <button
                type="button"
                role="tab"
                [attr.aria-selected]="outputTab() === 'map'"
                (click)="state.workbenchOutputTab.set('map')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap"
                [class]="outputTab() === 'map' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'"
              >
                Line Links ({{ report().rust.sourceMap.length }})
              </button>
            </div>

            <div class="flex items-center gap-2">
              <button
                type="button"
                (click)="copyActiveOutput()"
                class="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 transition-colors min-h-[34px]"
              >
                <mat-icon class="!text-[15px] !w-[15px] !h-[15px]" aria-hidden="true">content_copy</mat-icon>
                <span>{{ copyStatus() === 'copied' ? 'Copied' : copyStatus() === 'error' ? 'Copy failed' : 'Copy' }}</span>
              </button>
              <button
                type="button"
                (click)="downloadCrate()"
                class="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 transition-colors min-h-[34px]"
              >
                <mat-icon class="!text-[15px] !w-[15px] !h-[15px]" aria-hidden="true">download</mat-icon>
                <span>Download</span>
              </button>
            </div>
          </div>

          <div class="p-4 flex-1 flex flex-col">
            @if (outputTab() === 'map') {
              <div class="text-xs text-slate-600 mb-3">
                Permanent traceability between original PHP lines and generated Rust lines. Click a row to highlight and jump to both lines.
              </div>
              <div class="overflow-x-auto border border-slate-200 rounded-lg">
                <table class="w-full text-left text-xs">
                  <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th class="px-3 py-2 font-medium">Component</th>
                      <th class="px-3 py-2 font-medium text-right">PHP Line</th>
                      <th class="px-3 py-2 font-medium text-right">Rust Lines</th>
                      <th class="px-3 py-2 font-medium">Mode</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-200">
                    @for (entry of report().rust.sourceMap; track $index + '-' + entry.irId) {
                      <tr
                        class="hover:bg-orange-50/50 cursor-pointer"
                        (click)="selectTraceLink(entry)"
                      >
                        <td class="px-3 py-2 font-mono text-slate-900">
                          <button
                            type="button"
                            (click)="selectTraceLink(entry); $event.stopPropagation()"
                            class="font-mono text-left text-orange-800 hover:underline focus:outline-2 focus:outline-orange-700 rounded"
                          >
                            {{ entry.label }}
                          </button>
                        </td>
                        <td class="px-3 py-2 text-right font-mono tabular-nums text-slate-700">{{ entry.phpLine }}</td>
                        <td class="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                          {{ entry.rustLineStart }}–{{ entry.rustLineEnd }}
                        </td>
                        <td class="px-3 py-2 text-slate-700">{{ modeLabel(entry.mode) }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            } @else {
              <div class="text-xs font-medium text-slate-700 mb-3">
                Generated deterministic Rust output ({{ report().rust.crateName }})
              </div>
              <div
                #rustCodePane
                role="region"
                aria-label="Generated Rust code"
                class="flex-1 font-mono text-xs sm:text-[13px] leading-relaxed py-3 rounded-lg border border-slate-800 bg-slate-950 text-emerald-100 overflow-auto code-scroll min-h-[340px] max-h-[460px]"
              >
                @for (line of activeOutputLines(); track line.num) {
                  <div
                    [attr.data-rust-line]="line.num"
                    class="px-3.5 flex gap-3"
                    [class]="line.highlighted ? 'bg-orange-500/25 text-orange-100' : ''"
                  >
                    <span class="w-7 shrink-0 text-right select-none text-slate-500 tabular-nums">{{ line.num }}</span>
                    <span class="whitespace-pre">{{ line.text || ' ' }}</span>
                  </div>
                }
              </div>
            }
          </div>
        </div>
      </section>

      <!-- Conversion Summary, Diagnostics, Optional AI Gate & Publish Bar -->
      <section aria-label="Verification checks and publication" class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <!-- Left 2 cols: Diagnostics & Optional AI Escalation -->
        <div class="lg:col-span-2 border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-4">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 class="text-base font-semibold text-slate-900">
                Conversion Mode & Safety Diagnostics
              </h2>
              <p class="text-xs text-slate-600 mt-0.5">
                Native deterministic rules run first. Compatibility types or AI proposals are only used when PHP is dynamic.
              </p>
            </div>
            <div class="text-xs font-mono tabular-nums text-slate-700 whitespace-nowrap">
              {{ report().rust.modeBreakdown.nativePercent }}% Native ·
              {{ report().rust.modeBreakdown.compatibilityCount }} Compat ·
              {{ report().rust.modeBreakdown.llmAssistedCount }} AI-Verified ·
              {{ report().rust.modeBreakdown.isolatedCount }} Isolated
            </div>
          </div>

          @if (state.aiError(); as aiErr) {
            <div role="alert" class="p-3 rounded-lg bg-red-50 border border-red-200 text-xs sm:text-sm text-red-900 flex items-start gap-2">
              <mat-icon class="!text-[18px] !w-[18px] !h-[18px] mt-0.5 shrink-0" aria-hidden="true">error_outline</mat-icon>
              <span>{{ aiErr }}</span>
            </div>
          }

          @if (report().ir.diagnostics.length === 0) {
            <div class="p-4 rounded-lg bg-emerald-50/70 border border-emerald-200 flex items-start gap-3">
              <mat-icon class="!text-[20px] !w-5 !h-5 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true">
                verified
              </mat-icon>
              <div>
                <div class="text-sm font-semibold text-emerald-950">
                  100% Deterministic Native Conversion
                </div>
                <p class="text-xs text-emerald-900 mt-0.5">
                  No dynamic dispatch or unsafe runtime eval() detected. No AI assistance was needed to convert this package.
                </p>
              </div>
            </div>
          } @else {
            <div class="space-y-3">
              @for (diag of report().ir.diagnostics; track diag.id) {
                <div class="p-4 rounded-lg border border-amber-200 bg-amber-50/50 space-y-2.5">
                  <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <mat-icon class="!text-[18px] !w-[18px] !h-[18px] text-amber-800 shrink-0" aria-hidden="true">
                        {{ diag.severity === 'error' ? 'block' : 'warning_amber' }}
                      </mat-icon>
                      <span class="text-sm font-semibold text-slate-900">{{ diag.title }}</span>
                      <span class="text-xs font-mono text-slate-600">Line {{ diag.phpLine }} · {{ diag.code }}</span>
                    </div>

                    @if (diag.canEscalateToAi) {
                      <button
                        type="button"
                        (click)="state.requestAiRepair(diag)"
                        [disabled]="state.aiLoadingId() === diag.id"
                        class="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-orange-700 text-white hover:bg-orange-800 disabled:opacity-60 transition-colors min-h-[38px] whitespace-nowrap shrink-0"
                      >
                        <mat-icon class="!text-[16px] !w-4 !h-4" aria-hidden="true">auto_fix_high</mat-icon>
                        <span>{{ state.aiLoadingId() === diag.id ? 'Asking Gemini...' : 'Ask AI to Propose Fix' }}</span>
                      </button>
                    }
                  </div>

                  <p class="text-xs sm:text-sm text-slate-800">{{ diag.plainExplanation }}</p>
                  <div class="font-mono text-xs bg-slate-900 text-slate-100 px-3 py-2 rounded-md overflow-x-auto">
                    {{ diag.phpSnippet || '(expression on line ' + diag.phpLine + ')' }}
                  </div>

                  @if (diag.aiProposal; as prop) {
                    <div
                      class="p-3 rounded-lg border text-xs space-y-2"
                      [class]="prop.accepted ? 'bg-emerald-50 border-emerald-200 text-emerald-950' : 'bg-red-50 border-red-200 text-red-950'"
                    >
                      <div class="flex items-center justify-between gap-2 font-semibold">
                        <span>
                          AI Proposal ({{ prop.modelName }}) — {{ prop.accepted ? 'Passed Verification Gate & Applied' : 'Rejected by Safety Gate' }}
                        </span>
                      </div>
                      <p>{{ prop.explanation }}</p>
                      <pre class="font-mono bg-slate-950 text-emerald-100 p-2.5 rounded overflow-x-auto">{{ prop.proposedRustCode }}</pre>
                      @if (!prop.rulesPassed || !prop.accepted) {
                        <ul class="list-disc pl-4">
                          @for (v of prop.ruleViolations; track $index) {
                            <li>{{ v }}</li>
                          }
                        </ul>
                      }
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>

        <!-- Right 1 col: Release Readiness & Publish Gate -->
        <div class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div class="space-y-3">
            <h2 class="text-base font-semibold text-slate-900">
              Release & Verification Gate
            </h2>

            <div class="space-y-2 text-xs">
              @for (chk of report().rust.staticChecks; track chk.id) {
                <div class="flex items-start gap-2">
                  <mat-icon
                    class="!text-[16px] !w-4 !h-4 mt-0.5 shrink-0"
                    [class]="chk.passed ? 'text-emerald-700' : 'text-amber-700'"
                    aria-hidden="true"
                  >
                    {{ chk.passed ? 'check_circle' : 'warning' }}
                  </mat-icon>
                  <div>
                    <div class="font-medium text-slate-900">{{ chk.label }}</div>
                    <div class="text-slate-600">{{ chk.detail }}</div>
                  </div>
                </div>
              }

              <div class="flex items-start gap-2 pt-2 border-t border-slate-200">
                <mat-icon
                  class="!text-[16px] !w-4 !h-4 mt-0.5 shrink-0"
                  [class]="report().licenseCheck.compatible ? 'text-emerald-700' : 'text-red-700'"
                  aria-hidden="true"
                >
                  {{ report().licenseCheck.compatible ? 'gavel' : 'policy' }}
                </mat-icon>
                <div>
                  <div class="font-medium text-slate-900">
                    License: {{ report().licenseCheck.spdx }}
                  </div>
                  <div class="text-slate-600">{{ report().licenseCheck.note }}</div>
                </div>
              </div>

              <div class="flex items-start gap-2 pt-2 border-t border-slate-200">
                <mat-icon
                  class="!text-[16px] !w-4 !h-4 mt-0.5 shrink-0"
                  [class]="report().totalTests > 0 && report().passedTests === report().totalTests ? 'text-emerald-700' : 'text-amber-700'"
                  aria-hidden="true"
                >
                  science
                </mat-icon>
                <div>
                  <div class="font-medium text-slate-900 tabular-nums">
                    Behavioural Equivalence: {{ report().passedTests }}/{{ report().totalTests }} Matched
                  </div>
                  <div class="text-slate-600">
                    Compares PHP AST outputs against generated Rust src/lib.rs.
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="space-y-2.5 pt-3 border-t border-slate-200">
            @if (state.publishStatus(); as pub) {
              <div
                role="status"
                class="p-2.5 rounded-lg text-xs border"
                [class]="
                  pub.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-red-50 border-red-200 text-red-950'
                "
              >
                {{ pub.message }}
              </div>
            }

            <button
              type="button"
              (click)="state.publishCurrentToRegistry()"
              class="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg transition-colors min-h-[44px]"
              [class]="
                report().allGatesPassed
                  ? 'bg-orange-700 text-white hover:bg-orange-800'
                  : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
              "
            >
              <mat-icon class="!text-[18px] !w-[18px] !h-[18px]" aria-hidden="true">publish</mat-icon>
              <span>Publish Verified Crate</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  `,
})
export class WorkbenchView {
  readonly state = inject(CompilerState);
  private readonly destroyRef = inject(DestroyRef);

  readonly report = this.state.report;
  readonly activeSourceId = computed(() => this.state.activeSource().id);
  readonly inputTab = this.state.workbenchInputTab;
  readonly outputTab = this.state.workbenchOutputTab;
  readonly highlightedLink = this.state.highlightedLink;
  readonly copyStatus = signal<'idle' | 'copied' | 'error'>('idle');
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  readonly rustCodePane = viewChild<ElementRef<HTMLDivElement>>('rustCodePane');
  readonly phpTextarea = viewChild<ElementRef<HTMLTextAreaElement>>('phpTextarea');

  readonly packagistForm = new FormGroup({
    packageName: new FormControl('', { nonNullable: true }),
  });

  readonly phpControl = new FormControl(this.state.draftPhpCode(), { nonNullable: true });
  readonly composerControl = new FormControl(this.state.draftComposerJson(), { nonNullable: true });

  readonly activeOutputCode = computed(() => {
    const out = this.report().rust;
    const tab = this.outputTab();
    if (tab === 'laravel_mod') return out.laravelRustModRs || '// No Laravel compatibility module needed';
    if (tab === 'cargo') return out.cargoToml;
    if (tab === 'tests') return out.testsRs;
    return out.libRs;
  });

  readonly activeOutputLines = computed(() => {
    const tab = this.outputTab();
    const link = tab === 'lib' ? this.highlightedLink() : null;
    return this.activeOutputCode()
      .split('\n')
      .map((text, idx) => {
        const num = idx + 1;
        const highlighted =
          link !== null && num >= link.rustLineStart && num <= link.rustLineEnd;
        return { num, text, highlighted };
      });
  });

  constructor() {
    effect(() => {
      const php = this.state.draftPhpCode();
      const comp = this.state.draftComposerJson();
      if (this.phpControl.value !== php) {
        this.phpControl.setValue(php, { emitEvent: false });
      }
      if (this.composerControl.value !== comp) {
        this.composerControl.setValue(comp, { emitEvent: false });
      }
    });

    this.phpControl.valueChanges.pipe(takeUntilDestroyed()).subscribe((val) => {
      this.state.updatePhpCode(val);
    });

    this.composerControl.valueChanges.pipe(takeUntilDestroyed()).subscribe((val) => {
      this.state.updateComposerJson(val);
    });

    this.destroyRef.onDestroy(() => {
      if (this.copyTimer !== null) clearTimeout(this.copyTimer);
    });
  }

  selectTraceLink(entry: SourceMapEntry): void {
    this.state.highlightedLink.set(entry);
    this.state.workbenchOutputTab.set('lib');
    this.state.workbenchInputTab.set('php');

    setTimeout(() => {
      const container = this.rustCodePane()?.nativeElement;
      const lineEl = container?.querySelector<HTMLElement>(
        `[data-rust-line="${entry.rustLineStart}"]`,
      );
      lineEl?.scrollIntoView({ block: 'center', behavior: 'smooth' });

      const ta = this.phpTextarea()?.nativeElement;
      if (ta && entry.phpLine >= 1) {
        const lines = ta.value.split('\n');
        let startOffset = 0;
        for (let i = 0; i < Math.min(entry.phpLine - 1, lines.length); i++) {
          startOffset += lines[i].length + 1;
        }
        const lineLen = lines[entry.phpLine - 1]?.length ?? 0;
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(startOffset, startOffset + lineLen);
        const lineHeight = 20;
        ta.scrollTop = Math.max(0, (entry.phpLine - 4) * lineHeight);
      }
    }, 30);
  }

  importPackagist(): void {
    void this.state.fetchFromPackagist(this.packagistForm.controls.packageName.value);
  }

  modeLabel(mode: SourceMapEntry['mode']): string {
    if (mode === 'native') return 'Native Rust';
    if (mode === 'compatibility') return 'PhpValue Shim';
    if (mode === 'llm_assisted') return 'AI-Verified';
    return 'Isolated';
  }

  async copyActiveOutput(): Promise<void> {
    const text = this.activeOutputCode();
    let ok = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    this.copyStatus.set(ok ? 'copied' : 'error');
    if (this.copyTimer !== null) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => this.copyStatus.set('idle'), 2000);
  }

  downloadCrate(): void {
    const out = this.report().rust;
    const modSection = out.laravelRustModRs
      ? `\n// === ${out.crateName}/src/laravel_rust.rs ===\n${out.laravelRustModRs}`
      : '';
    const bundle = `// === ${out.crateName}/Cargo.toml ===\n${out.cargoToml}\n// === ${out.crateName}/src/lib.rs ===\n${out.libRs}${modSection}\n// === ${out.crateName}/tests/behavioural_spec.rs ===\n${out.testsRs}`;
    const blob = new Blob([bundle], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${out.crateName}-rust-crate.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }
}
