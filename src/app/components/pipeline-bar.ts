import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { CompilerStageSummary } from '../../compiler/types';
import { CompilerState, WorkspaceTab } from '../services/compiler-state';

@Component({
  selector: 'app-pipeline-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule],
  template: `
    <section aria-label="7-Stage Compiler Pipeline" class="border border-slate-200 bg-white rounded-xl p-4 sm:p-5">
      <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
        <div>
          <h2 class="text-sm font-semibold text-slate-900">
            How your PHP package becomes Rust (7 automatic steps)
          </h2>
          <p class="text-xs text-slate-600 mt-0.5">
            Click any step below to see what happens in plain language.
          </p>
        </div>
        <div class="text-xs text-slate-600 tabular-nums whitespace-nowrap">
          Rule profile: 2026.2 · Deterministic by default
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
        @for (stage of stages(); track stage.id) {
          <button
            type="button"
            (click)="selectStage(stage)"
            [attr.aria-pressed]="selectedId() === stage.id"
            class="text-left p-3 rounded-lg border transition-colors min-h-[44px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-700"
            [class]="
              selectedId() === stage.id
                ? 'border-orange-700 bg-orange-50/70'
                : 'border-slate-200 bg-slate-50/50 hover:bg-slate-100/70'
            "
          >
            <div class="flex items-center justify-between gap-1.5 mb-1.5">
              <span class="text-xs font-semibold text-slate-900 truncate">
                {{ stage.plainTitle }}
              </span>
              @if (stage.status === 'passed') {
                <mat-icon class="!text-[16px] !w-4 !h-4 text-emerald-700 shrink-0" aria-hidden="true">
                  check_circle
                </mat-icon>
              } @else if (stage.status === 'warning') {
                <mat-icon class="!text-[16px] !w-4 !h-4 text-amber-700 shrink-0" aria-hidden="true">
                  info
                </mat-icon>
              } @else {
                <mat-icon class="!text-[16px] !w-4 !h-4 text-red-700 shrink-0" aria-hidden="true">
                  error
                </mat-icon>
              }
            </div>
            <div class="text-[11px] leading-snug text-slate-600 line-clamp-2">
              {{ stage.summary }}
            </div>
          </button>
        }
      </div>

      @if (activeStage(); as current) {
        <div class="mt-4 pt-3 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-2.5">
            <mat-icon class="!text-[18px] !w-[18px] !h-[18px] text-orange-700 mt-0.5 shrink-0" aria-hidden="true">
              lightbulb
            </mat-icon>
            <div class="text-xs sm:text-sm text-slate-700">
              <span class="font-semibold text-slate-900">{{ current.title }}:</span>
              {{ current.plainDescription }}
            </div>
          </div>
          <div class="flex items-center gap-3 shrink-0">
            @if (quickTargetTab(current.key); as dest) {
              <button
                type="button"
                (click)="state.setTab(dest.tab)"
                class="inline-flex items-center gap-1 text-xs font-semibold text-orange-800 hover:text-orange-900 underline whitespace-nowrap"
              >
                <span>{{ dest.label }}</span>
                <mat-icon class="!text-[14px] !w-3.5 !h-3.5" aria-hidden="true">arrow_forward</mat-icon>
              </button>
            }
            <span class="text-xs font-mono tabular-nums text-slate-600 whitespace-nowrap">
              Status: {{ statusLabel(current.status) }} · {{ current.durationMs }} ms
            </span>
          </div>
        </div>
      }
    </section>
  `,
})
export class PipelineBar {
  readonly state = inject(CompilerState);

  readonly stages = input.required<CompilerStageSummary[]>();
  readonly selectedId = computed(() => this.state.selectedStageId());

  readonly activeStage = computed(
    () => this.stages().find((s) => s.id === this.selectedId()) ?? this.stages()[0],
  );

  selectStage(stage: CompilerStageSummary): void {
    this.state.selectStage(stage.id);
  }

  quickTargetTab(
    key: CompilerStageSummary['key'],
  ): { tab: WorkspaceTab; label: string } | null {
    if (key === 'ir' || key === 'mapping') {
      return { tab: 'ir_mappings', label: 'Inspect IR & Mappings' };
    }
    if (key === 'verification') {
      return { tab: 'test_lab', label: 'Open Test Lab' };
    }
    return null;
  }

  statusLabel(status: CompilerStageSummary['status']): string {
    if (status === 'passed') return 'Passed';
    if (status === 'warning') return 'Needs review';
    if (status === 'failed') return 'Action needed';
    return 'Pending';
  }
}
