import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', redirectTo: 'workbench', pathMatch: 'full' },
  {
    path: 'workbench',
    loadComponent: () => import('./components/workbench-view').then((m) => m.WorkbenchView),
    title: 'Workbench · PHP-to-Rust Migration Compiler',
  },
  {
    path: 'ir-mappings',
    loadComponent: () => import('./components/ir-mappings-view').then((m) => m.IrMappingsView),
    title: 'IR & Mappings · PHP-to-Rust Migration Compiler',
  },
  {
    path: 'test-lab',
    loadComponent: () => import('./components/test-lab-view').then((m) => m.TestLabView),
    title: 'Test Lab · PHP-to-Rust Migration Compiler',
  },
  {
    path: 'registry',
    loadComponent: () => import('./components/registry-view').then((m) => m.RegistryView),
    title: 'Registry · PHP-to-Rust Migration Compiler',
  },
  { path: '**', redirectTo: 'workbench' },
];
