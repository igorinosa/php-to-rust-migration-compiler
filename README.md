# PHP-to-Rust Migration Compiler

[![CI](https://github.com/OWNER/php-to-rust-migration-compiler/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/php-to-rust-migration-compiler/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-orange.svg)](LICENSE)

**Deterministic 7-stage compiler that transforms PHP and Laravel Composer packages into verified, behaviour-preserving native Rust crates—with optional, safety-gated AI assistance only for dynamic PHP edge cases.**

Instead of embedding a PHP runtime inside Rust, this compiler parses PHP & `composer.json` sources into a typed Intermediate Representation (IR), applies deterministic PHP-to-Rust and Laravel-to-Rust (`laravel_rust`) mappings, generates a self-contained Rust 2024 crate (`Cargo.toml`, `src/lib.rs`, `src/laravel_rust.rs`, `tests/behavioural_spec.rs`), and differentially tests PHP AST execution against the generated Rust source.

---

## Key Features

- **Deterministic by Default**: Pure, predictable rules handle typed functions, classes, interfaces (Rust traits), PHP 8 `match` expressions, backed enums, constructor promotion, early returns, exceptions (`thiserror::Error` / `Result<T, crate::Error>`), and control flow without requiring any LLM.
- **7-Stage Compiler Pipeline**:
  1. **Source Acquisition & Dependencies** — Parses `composer.json`, evaluates SPDX license compatibility, and fetches real PHP sources from Packagist + GitHub repositories (with multi-file PSR-4 support).
  2. **Lexing & AST Parsing** — Tokenizes and parses single-file or multi-file PHP packages into a structured AST (`src/compiler/lexer.ts`, `src/compiler/parser.ts`).
  3. **Typed Intermediate Representation (IR)** — Infers types, detects `&mut self` mutations, flags dynamic dispatch (`E_DYNAMIC_DISPATCH`) and `eval()` (`E_RUNTIME_EVAL`), and computes conversion modes (`native`, `compatibility`, `llm_assisted`, `isolated`).
  4. **Laravel API & Stdlib Mappings** — Maps Laravel ServiceProviders (`Container::singleton` / `bind`), Collections, Facades, and PHP standard library calls into a self-contained `src/laravel_rust.rs` module.
  5. **Deterministic Rust Codegen** — Emits `Cargo.toml` (Rust Edition 2024), `src/lib.rs`, `src/laravel_rust.rs` (when needed), `tests/behavioural_spec.rs`, and bidirectional PHP-to-Rust line source maps.
  6. **Static Safety Checks & Optional AI Gate** — Checks block/paren balance, zero `unsafe` blocks, manifest validity, and explicit dynamic/eval isolation. Only when dynamic constructs appear can users optionally request a Gemini proposal (`POST /api/llm/propose`), which must pass safety-rule checks and differential tests before being accepted.
  7. **Behavioural Equivalence & Mutation Testing** — Runs identical inputs on the PHP AST interpreter (`src/compiler/verifier.ts`) and the generated Rust evaluator (`src/compiler/rust-eval.ts`), adds automatic zero-boundary checks, and mutates arithmetic/comparison operators to measure test suite strength.
- **Interactive Workspace UI**:
  - **Workbench**: Side-by-side PHP/multi-file/`composer.json` editor and generated Rust crate viewer with clickable `Line Links` source mapping and crate download.
  - **IR & Mappings**: Inspect IR nodes, diagnostics, and searchable Laravel-to-Rust rule tables.
  - **Test Lab**: Run custom PHP-vs-Rust differential inputs, add/remove custom test scenarios, and inspect mutation-testing coverage.
  - **Verified Registry**: Persists verified crates to `.data/registry.json` via Express API after server-side re-verification of all gates and AI proposals.

---

## Scope & Current Limitations

- **In-Process Differential Verification**: Stage 7 executes the PHP AST and parses/evaluates the generated `src/lib.rs` subset in TypeScript (`src/compiler/verifier.ts` and `src/compiler/rust-eval.ts`). It does **not** invoke external `php`, `rustc`, or `cargo` binaries on the host. Always run `cargo test` in your Rust toolchain when integrating exported crates into production Rust builds.
- **Dynamic PHP Isolation**: Constructs such as `eval()` and variable method calls (`$obj->{$method}()`) are isolated or routed through `PhpValue` shims by default unless replaced with a verified static match.

---

## Tech Stack

- **Frontend**: Angular 21 (zoneless, `OnPush`, Signals, Reactive Forms), Tailwind CSS v4, Angular Material Icons
- **Backend**: Express 5 + Angular SSR (`src/server.ts`)
- **Compiler & Verifier**: TypeScript (`src/compiler/*`)
- **Optional AI Escalation**: `@google/genai` (server-side only via `GEMINI_API_KEY`)
- **Testing & Linting**: Vitest (`ng test`), Angular ESLint (`ng lint`)

---

## Quick Start

### Prerequisites

- Node.js `>= 20`
- npm `>= 10`

### Installation & Local Development

```bash
git clone https://github.com/OWNER/php-to-rust-migration-compiler.git
cd php-to-rust-migration-compiler
npm install
cp .env.example .env
```

Start the development server on `http://localhost:3000`:

```bash
npm run dev
```

> **Note**: `GEMINI_API_KEY` in `.env` is optional. Without it, the deterministic compiler, Laravel mappings, differential Test Lab, Packagist import, and Registry all work normally; only the optional "Ask AI to Propose Fix" button returns a `503` notice.

### Production Build & Run

```bash
npm run build
npm start
```

### Verification Commands

```bash
# Run unit & differential compiler tests
npm test -- --watch=false

# Lint TypeScript & Angular templates
npm run lint

# Build client + SSR server bundles
npm run build
```

---

## Project Structure

```text
├── .env.example                 # Environment variable template (GEMINI_API_KEY, APP_URL)
├── .github/                     # CI workflow, issue templates, PR template
├── src/
│   ├── server.ts                # Express API (/api/registry, /api/packagist, /api/llm/propose) & SSR
│   ├── compiler/
│   │   ├── lexer.ts             # PHP tokenizer
│   │   ├── parser.ts            # Single & multi-file PHP AST parser
│   │   ├── ir.ts                # Typed IR builder & diagnostic/Laravel mapping analyzer
│   │   ├── laravel-mappings.ts  # Deterministic PHP/Laravel -> Rust mapping rules
│   │   ├── codegen.ts           # Rust 2024 crate & laravel_rust.rs generator + static checks
│   │   ├── rust-eval.ts         # Generated src/lib.rs subset parser & evaluator
│   │   ├── verifier.ts          # PHP AST vs Rust differential runner, mutation check & AI gate
│   │   ├── pipeline.ts          # 7-stage compiler pipeline orchestrator
│   │   ├── samples.ts           # Built-in Tier 1–6 sample PHP/Laravel packages
│   │   ├── types.ts             # Shared AST, IR, Rust, and Registry types
│   │   └── compiler.spec.ts     # Vitest compiler & differential test suite
│   └── app/
│       ├── services/
│       │   └── compiler-state.ts # Reactive Angular Signals state & API client
│       └── components/
│           ├── pipeline-bar.ts   # 7-stage interactive pipeline stepper
│           ├── workbench-view.ts # Side-by-side PHP/Rust workbench & source-map trace
│           ├── ir-mappings-view.ts # IR inspector & Laravel mapping rules
│           ├── test-lab-view.ts  # Differential test runner & mutation checker
│           └── registry-view.ts  # Verified crate registry & inspector
└── LICENSE                      # MIT License
```

---

## Server API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/registry` | Lists verified crates persisted in `.data/registry.json` (auto-seeds on first run). |
| `POST` | `/api/registry` | Re-runs the 7-stage pipeline and re-validates any AI proposals server-side before publishing. |
| `DELETE` | `/api/registry/:id` | Removes a crate from the local registry. |
| `GET` | `/api/packagist?package=vendor/pkg` | Fetches Packagist metadata and up to 6 PSR-4 `.php` files from GitHub with path/SSRF guards. |
| `POST` | `/api/llm/propose` | Optional server-side Gemini escalation for dynamic/eval diagnostics, validated via safety + differential gates. |

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before opening a pull request.

## Security

Please review [SECURITY.md](SECURITY.md) for reporting vulnerabilities and details on server-side validation boundaries.

## License

Licensed under the [MIT License](LICENSE).
