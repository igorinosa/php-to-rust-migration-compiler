import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';
import { CompilerState } from './services/compiler-state';

describe('App & CompilerState', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes)],
    }).compileComponents();
  });

  it('should create the app with router navigation', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('compiles sample packages and preserves debounced editor edits cleanly', () => {
    const state = TestBed.inject(CompilerState);
    expect(state.report().allGatesPassed).toBe(true);

    state.loadSample('laravel-payment-provider');
    expect(state.report().rust.laravelRustModRs).toContain('pub struct Container');
    expect(state.report().passedTests).toBe(state.report().totalTests);

    state.updatePhpCode(`<?php
function calc($a, $b, $c): float {
    return ($a + $b) * $c;
}`);
    state.flushPendingUpdates();
    expect(state.report().rust.libRs).toContain('pub fn calc');
  });

  it('navigates between workspace routes while keeping search state', async () => {
    const router = TestBed.inject(Router);
    const state = TestBed.inject(CompilerState);

    state.irSearchQuery.set('calculate');
    await router.navigateByUrl('/ir-mappings');
    expect(router.url).toBe('/ir-mappings');
    expect(state.irSearchQuery()).toBe('calculate');

    state.setTab('test_lab');
    expect(state.activeTab()).toBe('test_lab');
  });

  it('preserves multi-file bundles across composer edits and supports adding/removing custom tests', () => {
    const state = TestBed.inject(CompilerState);
    state.openFromRegistry({
      id: 'reg-multi',
      crateName: 'multi_crate',
      phpPackage: 'acme/multi',
      version: '1.0.0',
      laravelTarget: 'Standalone PHP',
      license: 'MIT',
      nativePercent: 100,
      passedTests: 1,
      totalTests: 1,
      verifiedAt: '2026-12-01T00:00:00.000Z',
      summary: 'Multi-file registry item',
      dependencies: [],
      phpCode: '<?php\nfunction baseRate(): float { return 2.0; }',
      files: [
        { path: 'src/Base.php', content: '<?php\nfunction baseRate(): float { return 2.0; }' },
        { path: 'src/Calc.php', content: '<?php\nfunction scaled(float $x): float { return $x * baseRate(); }' },
      ],
      composerJson: '{"name":"acme/multi","version":"1.0.0","license":"MIT","require":{}}',
      tests: [
        {
          id: 't-1',
          name: 'Scaled by 2',
          entryFunction: 'scaled',
          args: [5],
          expectedBehavior: '10',
        },
      ],
      libRs: '',
      cargoToml: '',
    });

    expect(state.activeFiles().length).toBe(2);
    state.updateComposerJson('{"name":"acme/multi","version":"1.1.0","license":"MIT","require":{}}');
    state.flushPendingUpdates();
    expect(state.activeFiles().length).toBe(2);

    state.selectPhpFile(1);
    expect(state.activeFileIndex()).toBe(1);
    state.updatePhpCode('<?php\nfunction scaled(float $x): float { return $x * baseRate() + 1.0; }');
    state.flushPendingUpdates();
    expect(state.activeFiles()[0].content).toContain('baseRate');
    expect(state.report().rust.libRs).toContain('base_rate() + 1.0');

    state.addCustomTest({
      id: 'custom-99',
      name: 'Custom check',
      entryFunction: 'scaled',
      args: [3],
      expectedBehavior: '7',
    });
    expect(state.activeSource().tests.some((t) => t.id === 'custom-99')).toBe(true);

    state.removeCustomTest('custom-99');
    expect(state.activeSource().tests.some((t) => t.id === 'custom-99')).toBe(false);
  });
});
