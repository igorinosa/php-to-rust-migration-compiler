# Contributing to PHP-to-Rust Migration Compiler

Thank you for your interest in contributing! This compiler is **deterministic by default**: improvements to PHP parsing, IR inference, Laravel-to-Rust mappings, Rust codegen, and differential verification are especially welcome.

## Development Setup

1. Fork and clone the repository.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` if you want to test optional Gemini repair escalation (not required for deterministic compiler work):
   ```bash
   cp .env.example .env
   ```
4. Start the local dev server on `http://localhost:3000`:
   ```bash
   npm run dev
   ```

## Architecture Principles

1. **Deterministic Rules First**: Never replace deterministic AST/IR translation with LLM calls. AI escalation (`POST /api/llm/propose`) is strictly optional and limited to dynamic constructs (`eval()`, dynamic method calls) gated by `validateAiProposal()`.
2. **Behavioural Equivalence**: Any new PHP construct added to `src/compiler/parser.ts` and `src/compiler/codegen.ts` should also work identically across `src/compiler/verifier.ts` (PHP AST evaluation) and `src/compiler/rust-eval.ts` (generated Rust `src/lib.rs` evaluation), with unit tests in `src/compiler/compiler.spec.ts`.
3. **Angular 21 & TypeScript Standards**:
   - Use standalone components with `ChangeDetectionStrategy.OnPush`, Signals (`signal`, `computed`), and `inject()`.
   - Use Reactive Forms (`FormGroup`, `FormControl`) — do not use `FormsModule` / `ngModel`.
   - Do not import legacy `@angular/animations`; use Tailwind CSS utilities or CSS transitions.
   - Keep UI labels clear and accessible (`<label>`, `aria-label`, semantic `<button>` / `<nav>`, responsive mobile & desktop layouts).
4. **Security & Validation**:
   - Never expose secrets or API keys in client-side code.
   - All `POST /api/registry` verification gates and AI proposal checks must remain enforced server-side in `src/server.ts`.

## Before Submitting a Pull Request

Run the full check suite and ensure everything passes with zero errors:

```bash
npm run lint
npm test -- --watch=false
npm run build
```

If your PR adds or updates UI flows, verify the rendered app in a browser on both desktop and mobile viewports and confirm zero console errors.
