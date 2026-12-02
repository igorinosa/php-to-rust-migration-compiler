## What Does This PR Do?

Describe the compiler rule, UI improvement, or server hardening included in this pull request.

## Verification Checklist

- [ ] `npm run lint` passes with zero errors
- [ ] `npm test -- --watch=false` passes with all existing and new tests green
- [ ] `npm run build` succeeds
- [ ] Deterministic rules remain the default (no simulated AI or unvalidated client bypasses)
- [ ] New PHP/Rust codegen changes include differential tests in `src/compiler/compiler.spec.ts`
