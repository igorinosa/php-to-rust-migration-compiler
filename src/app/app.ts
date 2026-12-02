import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { CompilerState, WorkspaceTab } from './services/compiler-state';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-root',
  imports: [MatIconModule, RouterOutlet, RouterLink, RouterLinkActive],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  readonly state = inject(CompilerState);

  readonly navItems: { id: WorkspaceTab; route: string; label: string }[] = [
    { id: 'workbench', route: '/workbench', label: 'Workbench' },
    { id: 'ir_mappings', route: '/ir-mappings', label: 'IR & Mappings' },
    { id: 'test_lab', route: '/test-lab', label: 'Test Lab' },
    { id: 'registry', route: '/registry', label: 'Registry' },
  ];

  compileAndFocus(): void {
    this.state.flushPendingUpdates();
    this.state.setTab('workbench');
    const current = this.state.activeSource();
    this.state.activeSource.set({ ...current });
  }
}
