import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { CompilerState } from '../services/compiler-state';

interface EntryOption {
  label: string;
  entryFunction: string;
  className?: string;
}

@Component({
  selector: 'app-test-lab-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, MatIconModule],
  template: `
    <div class="space-y-6">
      <!-- Plain-Language Explainer -->
      <section class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div class="max-w-2xl">
          <h1 class="text-xl font-bold text-slate-900">
            Behavioural Equivalence Test Lab
          </h1>
          <p class="text-sm text-slate-600 mt-1">
            We run the exact same inputs on the original PHP AST and the generated Rust <code class="font-mono text-xs">src/lib.rs</code> code. A package can only be published when at least one test exists and all observable outputs agree.
          </p>
        </div>
        <div class="text-left md:text-right shrink-0">
          <div class="text-2xl font-bold tabular-nums text-slate-900">
            {{ report().passedTests }} / {{ report().totalTests }}
          </div>
          <div class="text-xs text-slate-600">
            Tests matching PHP behaviour
          </div>
        </div>
      </section>

      <!-- Live Custom Differential Test Runner -->
      <section aria-label="Run a custom PHP vs Rust test" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-4">
        <div>
          <h2 class="text-base font-semibold text-slate-900">
            Try Your Own Inputs (PHP vs Generated Rust)
          </h2>
          <p class="text-xs text-slate-600 mt-0.5">
            Pick a function from your active package, type comma-separated inputs (or JSON array), and compare outputs immediately.
          </p>
        </div>

        @if (entryOptions().length === 0) {
          <div class="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
            No runnable functions or methods found in the current PHP source. Add a function in the Workbench first.
          </div>
        } @else {
          <form
            [formGroup]="customTestForm"
            (ngSubmit)="runCustomCheck()"
            class="grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
          >
            <div class="md:col-span-4">
              <label for="test-entry" class="block text-xs font-medium text-slate-700 mb-1">
                Function or Method
              </label>
              <select
                id="test-entry"
                formControlName="entryKey"
                class="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 min-h-[44px]"
              >
                @for (opt of entryOptions(); track opt.label) {
                  <option [value]="opt.label">{{ opt.label }}</option>
                }
              </select>
            </div>

            <div class="md:col-span-5">
              <label for="test-args" class="block text-xs font-medium text-slate-700 mb-1">
                Inputs (comma-separated, e.g. 25.5, 4)
              </label>
              <input
                id="test-args"
                type="text"
                formControlName="argsInput"
                placeholder="e.g. 25.5, 4"
                class="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg bg-white text-slate-900 min-h-[44px]"
              />
            </div>

            <div class="md:col-span-3">
              <button
                type="submit"
                class="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-orange-700 text-white hover:bg-orange-800 transition-colors min-h-[44px]"
              >
                <mat-icon class="!text-[18px] !w-[18px] !h-[18px]" aria-hidden="true">play_circle</mat-icon>
                <span>Run PHP vs Rust Check</span>
              </button>
            </div>
          </form>

          @if (formError(); as err) {
            <div role="alert" class="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {{ err }}
            </div>
          }
        }
      </section>

      <!-- Differential Comparison Table -->
      <section aria-label="Differential verification results" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-3">
        <h2 class="text-base font-semibold text-slate-900">
          Side-by-Side Execution Results
        </h2>

        @if (report().testResults.length === 0) {
          <div class="p-6 text-center text-sm text-slate-600 border border-dashed border-slate-300 rounded-lg">
            No behavioural tests defined for this package yet. Add a custom input check above to verify equivalence before publishing.
          </div>
        } @else {
          <div class="overflow-x-auto border border-slate-200 rounded-lg">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th class="px-3 py-2.5 font-medium">Scenario</th>
                  <th class="px-3 py-2.5 font-medium">Function</th>
                  <th class="px-3 py-2.5 font-medium">Inputs</th>
                  <th class="px-3 py-2.5 font-medium">PHP Output</th>
                  <th class="px-3 py-2.5 font-medium">Rust Output</th>
                  <th class="px-3 py-2.5 font-medium">Verdict</th>
                  <th class="px-3 py-2.5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200">
                @for (res of report().testResults; track res.testId) {
                  <tr class="hover:bg-slate-50">
                    <td class="px-3 py-2.5">
                      <div class="font-medium text-slate-900">{{ res.name }}</div>
                      <div class="text-[11px] text-slate-500">{{ res.detail }}</div>
                    </td>
                    <td class="px-3 py-2.5 font-mono text-slate-800">{{ res.entryFunction }}</td>
                    <td class="px-3 py-2.5 font-mono tabular-nums text-slate-700">{{ res.argsDisplay }}</td>
                    <td class="px-3 py-2.5 font-mono tabular-nums text-slate-900">{{ res.phpOutput }}</td>
                    <td class="px-3 py-2.5 font-mono tabular-nums text-slate-900">{{ res.rustExpectedOutput }}</td>
                    <td class="px-3 py-2.5 whitespace-nowrap">
                      @if (res.matched) {
                        <span class="inline-flex items-center gap-1 font-semibold text-emerald-700">
                          <mat-icon class="!text-[16px] !w-4 !h-4" aria-hidden="true">check_circle</mat-icon>
                          <span>Match</span>
                        </span>
                      } @else {
                        <span class="inline-flex items-center gap-1 font-semibold text-amber-800">
                          <mat-icon class="!text-[16px] !w-4 !h-4" aria-hidden="true">warning</mat-icon>
                          <span>Divergence</span>
                        </span>
                      }
                    </td>
                    <td class="px-3 py-2.5 text-right whitespace-nowrap">
                      @if (res.testId.startsWith('custom-')) {
                        <button
                          type="button"
                          (click)="state.removeCustomTest(res.testId)"
                          [attr.aria-label]="'Remove custom test ' + res.name"
                          class="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md border border-slate-200 text-slate-700 hover:text-red-700 hover:border-red-200 hover:bg-red-50 min-h-[32px]"
                        >
                          <mat-icon class="!text-[15px] !w-4 !h-4" aria-hidden="true">delete_outline</mat-icon>
                          <span>Remove</span>
                        </button>
                      } @else {
                        <span class="text-[11px] text-slate-400">
                          {{ res.kind === 'boundary' ? 'Auto' : 'Package' }}
                        </span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>

      <!-- Mutation Testing Strength Check -->
      <section aria-label="Mutation testing check" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5 space-y-3">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 class="text-base font-semibold text-slate-900">
              Test Suite Strength (Mutation Check)
            </h2>
            <p class="text-xs text-slate-600 mt-0.5">
              Automatically flips math and comparison operators across your PHP code to see if your test suite catches deliberate bugs.
            </p>
          </div>
          <div class="text-xs font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
            {{ report().mutationSummary.killedMutants }} / {{ report().mutationSummary.totalMutants }} mutants caught
          </div>
        </div>

        @if (report().mutationSummary.details.length === 0) {
          <div class="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
            No arithmetic or comparison operators available to mutate in this package.
          </div>
        } @else {
          <div class="divide-y divide-slate-200 border border-slate-200 rounded-lg">
            @for (m of report().mutationSummary.details; track $index) {
              <div class="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                <span class="font-mono text-slate-800">{{ m.label }}</span>
                @if (m.caught) {
                  <span class="inline-flex items-center gap-1 font-semibold text-emerald-700 shrink-0">
                    <mat-icon class="!text-[15px] !w-4 !h-4" aria-hidden="true">check_circle</mat-icon>
                    <span>Caught by tests</span>
                  </span>
                } @else {
                  <span class="inline-flex items-center gap-1 font-semibold text-amber-800 shrink-0">
                    <mat-icon class="!text-[15px] !w-4 !h-4" aria-hidden="true">warning</mat-icon>
                    <span>Add test coverage</span>
                  </span>
                }
              </div>
            }
          </div>
        }
      </section>
    </div>
  `,
})
export class TestLabView {
  readonly state = inject(CompilerState);
  readonly report = this.state.report;
  readonly formError = signal<string | null>(null);

  readonly entryOptions = computed<EntryOption[]>(() => {
    const prog = this.report().program;
    const opts: EntryOption[] = [];
    for (const fn of prog.functions) {
      opts.push({ label: fn.name, entryFunction: fn.name });
    }
    for (const cls of prog.classes) {
      for (const m of cls.methods) {
        opts.push({
          label: `${cls.name}::${m.name}`,
          entryFunction: m.name,
          className: cls.name,
        });
      }
    }
    return opts;
  });

  readonly customTestForm = new FormGroup({
    entryKey: new FormControl('', { nonNullable: true }),
    argsInput: new FormControl('10, 2', { nonNullable: true }),
  });

  constructor() {
    effect(() => {
      const opts = this.entryOptions();
      const current = this.customTestForm.controls.entryKey.value;
      if (opts.length > 0 && !opts.some((o) => o.label === current)) {
        this.customTestForm.controls.entryKey.setValue(opts[0].label, { emitEvent: false });
      }
    });
  }

  private parseArguments(raw: string): unknown[] {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      return JSON.parse(trimmed) as unknown[];
    }
    return JSON.parse(`[${trimmed}]`) as unknown[];
  }

  runCustomCheck(): void {
    this.formError.set(null);
    const key = this.customTestForm.controls.entryKey.value;
    const match = this.entryOptions().find((o) => o.label === key);
    if (!match) {
      this.formError.set('Please select a valid function or method.');
      return;
    }

    let parsedArgs: unknown[] = [];
    try {
      parsedArgs = this.parseArguments(this.customTestForm.controls.argsInput.value);
    } catch {
      this.formError.set(
        'Could not parse inputs. Use comma-separated numbers or quoted strings (for example: 19.5, 3 or "Ada", 50).',
      );
      return;
    }

    this.state.addCustomTest({
      id: `custom-${Date.now()}`,
      name: `Custom check (${match.label})`,
      entryFunction: match.entryFunction,
      className: match.className,
      args: parsedArgs,
      expectedBehavior: 'User differential test',
    });
  }
}
