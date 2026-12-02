import { generateRustCrate } from './codegen';
import { toSnakeCase } from './ir';
import { executeGeneratedRust } from './rust-eval';
import {
  AiRepairProposal,
  BehaviouralTestResult,
  IrModule,
  MutationSummary,
  PackageTestSpec,
  PhpClass,
  PhpExpr,
  PhpFunction,
  PhpProgram,
  PhpStmt,
} from './types';

interface ExecState {
  vars: Record<string, unknown>;
  selfObj: Record<string, unknown> | null;
  singletons: { abstract: string; concrete: string }[];
  returned: boolean;
  broken: boolean;
  continued: boolean;
  returnValue: unknown;
}

class PhpRuntimeException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhpRuntimeException';
  }
}

function findMethodInHierarchy(
  clsName: string,
  methodName: string,
  program: PhpProgram,
): { cls: PhpClass; fn: PhpFunction } | null {
  const cls = program.classes.find((c) => c.name === clsName);
  if (!cls) return null;

  const direct = cls.methods.find((m) => m.name === methodName);
  if (direct) return { cls, fn: direct };

  for (const traitRaw of cls.usesTraits) {
    const traitShort = traitRaw.split('\\').pop() ?? traitRaw;
    const traitCls = program.classes.find((c) => c.name === traitShort);
    const m = traitCls?.methods.find((fn) => fn.name === methodName);
    if (m && traitCls) return { cls: traitCls, fn: m };
  }

  if (cls.extendsName) {
    const parentShort = cls.extendsName.split('\\').pop() ?? cls.extendsName;
    return findMethodInHierarchy(parentShort, methodName, program);
  }
  return null;
}

function evalExpr(expr: PhpExpr, state: ExecState, program: PhpProgram): unknown {
  switch (expr.kind) {
    case 'NumberLiteral':
      return expr.value;
    case 'StringLiteral':
      return expr.value;
    case 'InterpolatedStringExpr':
      return expr.parts
        .map((p) => {
          const val = evalExpr(p, state, program);
          return val === null || val === undefined ? '' : String(val);
        })
        .join('');
    case 'BoolLiteral':
      return expr.value;
    case 'NullLiteral':
      return null;
    case 'Variable':
      if (expr.name === 'this') return state.selfObj ?? {};
      return expr.name in state.vars ? state.vars[expr.name] : null;
    case 'ClassConstExpr':
      return expr.className.split('\\').pop() ?? expr.className;
    case 'ArrayLiteral': {
      const isAssoc = expr.entries.some((e) => e.key !== null);
      if (!isAssoc) {
        return expr.entries.map((e) => evalExpr(e.value, state, program));
      }
      const obj: Record<string, unknown> = {};
      for (const e of expr.entries) {
        const k = e.key ? String(evalExpr(e.key, state, program)) : '0';
        obj[k] = evalExpr(e.value, state, program);
      }
      return obj;
    }
    case 'UnaryExpr': {
      if (expr.op === '++' || expr.op === '--') {
        const delta = expr.op === '++' ? 1 : -1;
        if (expr.expr.kind === 'Variable') {
          const prev = Number(state.vars[expr.expr.name] ?? 0);
          state.vars[expr.expr.name] = prev + delta;
          return expr.isPostfix ? prev : prev + delta;
        }
        if (
          expr.expr.kind === 'PropertyAccessExpr' &&
          expr.expr.object.kind === 'Variable' &&
          expr.expr.object.name === 'this' &&
          state.selfObj
        ) {
          const prev = Number(state.selfObj[expr.expr.property] ?? 0);
          state.selfObj[expr.expr.property] = prev + delta;
          return expr.isPostfix ? prev : prev + delta;
        }
      }
      const v = evalExpr(expr.expr, state, program);
      if (expr.op === '!') return !v;
      if (expr.op === '-') return -Number(v);
      if (expr.op === '+') return Number(v);
      if (expr.op === '~') return ~Number(v);
      return v;
    }
    case 'BinaryExpr': {
      if (expr.op === '??') {
        const l = evalExpr(expr.left, state, program);
        return l !== null && l !== undefined ? l : evalExpr(expr.right, state, program);
      }
      const l = evalExpr(expr.left, state, program);
      const r = evalExpr(expr.right, state, program);
      switch (expr.op) {
        case '+':
          return Number(l) + Number(r);
        case '-':
          return Number(l) - Number(r);
        case '*':
          return Number(l) * Number(r);
        case '/':
          if (Number(r) === 0) throw new PhpRuntimeException('DivisionByZeroError');
          return Number(l) / Number(r);
        case '%':
          return Number(l) % Number(r);
        case '**':
          return Math.pow(Number(l), Number(r));
        case '.':
          return `${l ?? ''}${r ?? ''}`;
        case '===':
          return l === r;
        case '!==':
          return l !== r;
        case '==':
          return l == r;
        case '!=':
          return l != r;
        case '<=>':
          return Number(l) < Number(r) ? -1 : Number(l) > Number(r) ? 1 : 0;
        case '<':
          return Number(l) < Number(r);
        case '<=':
          return Number(l) <= Number(r);
        case '>':
          return Number(l) > Number(r);
        case '>=':
          return Number(l) >= Number(r);
        case '&&':
          return Boolean(l) && Boolean(r);
        case '||':
          return Boolean(l) || Boolean(r);
        case '&':
          return Number(l) & Number(r);
        case '|':
          return Number(l) | Number(r);
        case '^':
          return Number(l) ^ Number(r);
        case '<<':
          return Number(l) << Number(r);
        case '>>':
          return Number(l) >> Number(r);
        default:
          return null;
      }
    }
    case 'TernaryExpr':
      return evalExpr(expr.condition, state, program)
        ? evalExpr(expr.whenTrue, state, program)
        : evalExpr(expr.whenFalse, state, program);
    case 'NewExpr': {
      const clsName = expr.className.split('\\').pop() ?? expr.className;
      const args = expr.args.map((a) => evalExpr(a, state, program));
      if (clsName.includes('Exception')) {
        throw new PhpRuntimeException(String(args[0] ?? clsName));
      }
      const clsDef = program.classes.find((c) => c.name === clsName);
      const instance: Record<string, unknown> = { __class: clsName };
      if (clsDef) {
        for (const prop of clsDef.properties) {
          instance[prop.name] = prop.defaultValue
            ? evalExpr(prop.defaultValue, state, program)
            : null;
        }
        const ctor = clsDef.methods.find((m) => m.name === '__construct');
        if (ctor) {
          executePhpFunction(ctor, args, program, clsDef, instance);
        }
      }
      return instance;
    }
    case 'ClosureExpr':
      return { __closure: expr, capturedVars: { ...state.vars } };
    case 'CallExpr': {
      const fnName = expr.callee.toLowerCase();
      const args = expr.args.map((a) => evalExpr(a, state, program));
      if (fnName === 'count') {
        const target = args[0];
        if (Array.isArray(target)) return target.length;
        if (target && typeof target === 'object') return Object.keys(target).length;
        return 0;
      }
      if (fnName === 'strlen') return String(args[0] ?? '').length;
      if (fnName === 'strtoupper') return String(args[0] ?? '').toUpperCase();
      if (fnName === 'strtolower') return String(args[0] ?? '').toLowerCase();
      if (fnName === 'array_sum') {
        return Array.isArray(args[0]) ? args[0].reduce((acc, x) => acc + Number(x), 0) : 0;
      }
      if (fnName === 'round') {
        const val = Number(args[0] ?? 0);
        const precision = Number(args[1] ?? 0);
        const factor = Math.pow(10, precision);
        return Math.round(val * factor) / factor;
      }
      if (fnName === 'collect') {
        return Array.isArray(args[0]) ? args[0] : [];
      }
      if (fnName === 'json_encode') {
        return JSON.stringify(args[0]);
      }
      const targetFn = program.functions.find((f) => f.name === expr.callee);
      if (targetFn) {
        return executePhpFunction(targetFn, args, program).raw;
      }
      return null;
    }
    case 'PropertyAccessExpr': {
      if (expr.object.kind === 'Variable' && expr.object.name === 'this' && expr.property === 'app') {
        return { __isContainer: true };
      }
      const obj = evalExpr(expr.object, state, program) as Record<string, unknown> | null;
      if (expr.isNullSafe && (obj === null || obj === undefined)) return null;
      return obj && typeof obj === 'object' ? (obj[expr.property] ?? null) : null;
    }
    case 'MethodCallExpr': {
      const targetObj = evalExpr(expr.object, state, program);
      if (expr.isNullSafe && (targetObj === null || targetObj === undefined)) return null;
      const args = expr.args.map((a) => evalExpr(a, state, program));

      if (expr.isDynamicMethod) {
        const dynName = String(state.vars[expr.dynamicMethodVar ?? ''] ?? expr.method);
        return `dynamic_call:${dynName}(${args.map((a) => JSON.stringify(a)).join(',')})`;
      }

      if (
        targetObj &&
        typeof targetObj === 'object' &&
        '__isContainer' in targetObj &&
        (expr.method === 'singleton' || expr.method === 'bind')
      ) {
        state.singletons.push({
          abstract: String(args[0] ?? 'Service'),
          concrete: String(args[1] ?? 'Impl'),
        });
        return null;
      }

      if (Array.isArray(targetObj)) {
        if (expr.method === 'filter') {
          const cl = args[0] as { __closure?: PhpExpr; capturedVars?: Record<string, unknown> } | undefined;
          if (cl?.__closure?.kind === 'ClosureExpr') {
            return targetObj.filter((item) => {
              const fn: PhpFunction = {
                kind: 'FunctionDecl',
                name: '__closure',
                params: cl.__closure!.kind === 'ClosureExpr' ? cl.__closure!.params : [],
                returnType: null,
                docReturnType: null,
                docParamTypes: {},
                body: cl.__closure!.kind === 'ClosureExpr' ? cl.__closure!.body : [],
                line: 0,
                endLine: 0,
              };
              return Boolean(executePhpFunction(fn, [item], program).raw);
            });
          }
        }
        if (expr.method === 'sum') {
          return targetObj.reduce((acc, item) => acc + Number(item), 0);
        }
        if (expr.method === 'count') {
          return targetObj.length;
        }
      }

      if (targetObj && typeof targetObj === 'object' && '__class' in targetObj) {
        const clsName = String((targetObj as { __class: string }).__class);
        const found = findMethodInHierarchy(clsName, expr.method, program);
        if (found) {
          return executePhpFunction(
            found.fn,
            args,
            program,
            found.cls,
            targetObj as Record<string, unknown>,
          ).raw;
        }
      }

      return null;
    }
    case 'StaticCallExpr': {
      const cls = expr.className.split('\\').pop() ?? expr.className;
      const args = expr.args.map((a) => evalExpr(a, state, program));
      if (cls === 'Validator' && expr.method === 'make') {
        const input = (args[0] ?? {}) as Record<string, unknown>;
        const rules = (args[1] ?? {}) as Record<string, string>;
        for (const [field, rule] of Object.entries(rules)) {
          if (String(rule).includes('required') && (input[field] === undefined || input[field] === '')) {
            throw new PhpRuntimeException(`Validation failed: ${field} is required`);
          }
        }
        return { valid: true, data: input };
      }
      const found = findMethodInHierarchy(cls, expr.method, program);
      if (found) {
        return executePhpFunction(found.fn, args, program, found.cls).raw;
      }
      return { facade: cls, method: expr.method, args };
    }
    case 'IndexExpr': {
      const arr = evalExpr(expr.array, state, program);
      const idx = expr.index ? evalExpr(expr.index, state, program) : null;
      if (Array.isArray(arr) && idx !== null) return arr[Number(idx)] ?? null;
      if (arr && typeof arr === 'object' && idx !== null) {
        return (arr as Record<string, unknown>)[String(idx)] ?? null;
      }
      return null;
    }
    case 'EvalExpr':
      throw new PhpRuntimeException('IsolatedEval: runtime eval() executed in PHP');
    case 'MatchExpr': {
      const subj = evalExpr(expr.subject, state, program);
      for (const arm of expr.arms) {
        if (arm.isDefault) continue;
        const hit = arm.patterns.some((p) => evalExpr(p, state, program) === subj);
        if (hit) return evalExpr(arm.body, state, program);
      }
      const defArm = expr.arms.find((a) => a.isDefault);
      if (defArm) return evalExpr(defArm.body, state, program);
      throw new PhpRuntimeException('UnhandledMatchError');
    }
    default:
      return null;
  }
}

function applyOp(cur: unknown, op: string, val: unknown): unknown {
  if (op === '=') return val;
  if (op === '+=') return Number(cur ?? 0) + Number(val);
  if (op === '-=') return Number(cur ?? 0) - Number(val);
  if (op === '*=') return Number(cur ?? 0) * Number(val);
  if (op === '/=') {
    if (Number(val) === 0) throw new PhpRuntimeException('DivisionByZeroError');
    return Number(cur ?? 0) / Number(val);
  }
  if (op === '%=') return Number(cur ?? 0) % Number(val);
  if (op === '**=') return Math.pow(Number(cur ?? 0), Number(val));
  if (op === '.=') return `${cur ?? ''}${val ?? ''}`;
  if (op === '??=') return cur !== null && cur !== undefined ? cur : val;
  return val;
}

function evalStmts(stmts: PhpStmt[], state: ExecState, program: PhpProgram): void {
  for (const stmt of stmts) {
    if (state.returned || state.broken || state.continued) return;
    switch (stmt.kind) {
      case 'ReturnStmt':
        state.returnValue = stmt.expr ? evalExpr(stmt.expr, state, program) : null;
        state.returned = true;
        return;
      case 'BreakStmt':
        state.broken = true;
        return;
      case 'ContinueStmt':
        state.continued = true;
        return;
      case 'ExprStmt':
        evalExpr(stmt.expr, state, program);
        break;
      case 'AssignStmt': {
        const val = evalExpr(stmt.value, state, program);
        if (stmt.target.kind === 'Variable') {
          state.vars[stmt.target.name] = applyOp(state.vars[stmt.target.name], stmt.op, val);
        } else if (
          stmt.target.kind === 'PropertyAccessExpr' &&
          stmt.target.object.kind === 'Variable' &&
          stmt.target.object.name === 'this' &&
          state.selfObj
        ) {
          const prop = stmt.target.property;
          state.selfObj[prop] = applyOp(state.selfObj[prop], stmt.op, val);
        } else if (stmt.target.kind === 'IndexExpr') {
          const arr = evalExpr(stmt.target.array, state, program);
          if (Array.isArray(arr)) {
            if (stmt.target.index === null) {
              arr.push(val);
            } else {
              const idx = Number(evalExpr(stmt.target.index, state, program));
              arr[idx] = applyOp(arr[idx], stmt.op, val);
            }
          }
        }
        break;
      }
      case 'IfStmt': {
        const cond = evalExpr(stmt.condition, state, program);
        if (cond) evalStmts(stmt.thenBranch, state, program);
        else evalStmts(stmt.elseBranch, state, program);
        break;
      }
      case 'ForeachStmt': {
        const iter = evalExpr(stmt.iterable, state, program);
        if (Array.isArray(iter)) {
          for (let i = 0; i < iter.length; i++) {
            if (stmt.keyVar) state.vars[stmt.keyVar] = i;
            state.vars[stmt.valueVar] = iter[i];
            evalStmts(stmt.body, state, program);
            if (state.returned) return;
            if (state.broken) {
              state.broken = false;
              break;
            }
            if (state.continued) state.continued = false;
          }
        }
        break;
      }
      case 'ForStmt': {
        evalStmts(stmt.init, state, program);
        let guard = 0;
        while ((!stmt.condition || evalExpr(stmt.condition, state, program)) && guard < 1000) {
          guard++;
          evalStmts(stmt.body, state, program);
          if (state.returned) return;
          if (state.broken) {
            state.broken = false;
            break;
          }
          if (state.continued) state.continued = false;
          evalStmts(stmt.step, state, program);
        }
        break;
      }
      case 'WhileStmt': {
        let guard = 0;
        while (evalExpr(stmt.condition, state, program) && guard < 1000) {
          guard++;
          evalStmts(stmt.body, state, program);
          if (state.returned) return;
          if (state.broken) {
            state.broken = false;
            break;
          }
          if (state.continued) state.continued = false;
        }
        break;
      }
      case 'DoWhileStmt': {
        let guard = 0;
        do {
          guard++;
          evalStmts(stmt.body, state, program);
          if (state.returned) return;
          if (state.broken) {
            state.broken = false;
            break;
          }
          if (state.continued) state.continued = false;
        } while (evalExpr(stmt.condition, state, program) && guard < 1000);
        break;
      }
      case 'SwitchStmt': {
        const subj = evalExpr(stmt.subject, state, program);
        let matched = false;
        for (const c of stmt.cases) {
          if (!matched && c.test !== null) {
            if (evalExpr(c.test, state, program) == subj) matched = true;
          } else if (!matched && c.test === null) {
            matched = true;
          }
          if (matched) {
            evalStmts(c.body, state, program);
            if (state.returned) return;
            if (state.broken) {
              state.broken = false;
              break;
            }
          }
        }
        break;
      }
      case 'ThrowStmt': {
        evalExpr(stmt.expr, state, program);
        throw new PhpRuntimeException('Thrown exception');
      }
      case 'TryCatchStmt': {
        try {
          evalStmts(stmt.tryBody, state, program);
        } catch (err) {
          const clause = stmt.catches?.[0] ?? {
            types: [stmt.catchType],
            varName: stmt.catchVar,
            body: stmt.catchBody,
          };
          state.vars[clause.varName] = err instanceof Error ? err.message : String(err);
          evalStmts(clause.body, state, program);
        } finally {
          if (stmt.finallyBody && stmt.finallyBody.length > 0) {
            evalStmts(stmt.finallyBody, state, program);
          }
        }
        break;
      }
      default:
        break;
    }
  }
}

export function executePhpFunction(
  fn: PhpFunction,
  args: unknown[],
  program: PhpProgram,
  cls?: PhpClass,
  existingInstance?: Record<string, unknown>,
): { output: string; raw: unknown; singletons: { abstract: string; concrete: string }[] } {
  const vars: Record<string, unknown> = {};
  const selfObj: Record<string, unknown> | null = existingInstance
    ? existingInstance
    : cls
      ? { __class: cls.name }
      : null;

  const tempState: ExecState = {
    vars,
    selfObj,
    singletons: [],
    returned: false,
    broken: false,
    continued: false,
    returnValue: null,
  };

  if (cls && selfObj && !existingInstance) {
    for (const prop of cls.properties) {
      selfObj[prop.name] = prop.defaultValue
        ? evalExpr(prop.defaultValue, tempState, program)
        : prop.typeHint === 'float' || prop.typeHint === 'int'
          ? 0
          : prop.typeHint === 'bool'
            ? false
            : prop.typeHint === 'string'
              ? ''
              : null;
    }
  }

  fn.params.forEach((p, idx) => {
    let val = idx < args.length ? args[idx] : null;
    if (val === null && p.defaultValue) {
      val = evalExpr(p.defaultValue, tempState, program);
    }
    vars[p.name] = val;
    if (p.promotedVisibility && selfObj) {
      selfObj[p.name] = val;
    }
  });

  const state: ExecState = {
    vars,
    selfObj,
    singletons: [],
    returned: false,
    broken: false,
    continued: false,
    returnValue: null,
  };

  try {
    evalStmts(fn.body, state, program);
    if (fn.name === '__construct' && selfObj) {
      return { output: JSON.stringify(selfObj), raw: selfObj, singletons: state.singletons };
    }
    if (state.singletons.length > 0 && (state.returnValue === null || state.returnValue === undefined)) {
      const payload = { singletons: state.singletons };
      return { output: JSON.stringify(payload), raw: payload, singletons: state.singletons };
    }
    const formatted =
      state.returnValue === undefined || state.returnValue === null
        ? '()'
        : typeof state.returnValue === 'number'
          ? Number.isInteger(state.returnValue)
            ? String(state.returnValue)
            : String(Number(state.returnValue.toFixed(6)))
          : JSON.stringify(state.returnValue);
    return { output: formatted, raw: state.returnValue, singletons: state.singletons };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      output: `Exception(${msg})`,
      raw: { error: msg },
      singletons: state.singletons,
    };
  }
}

export function runBehaviouralVerification(
  program: PhpProgram,
  ir: IrModule,
  specs: PackageTestSpec[],
  generatedLibRs?: string,
): BehaviouralTestResult[] {
  const libRs = generatedLibRs ?? generateRustCrate(ir, specs).libRs;
  const results: BehaviouralTestResult[] = [];

  for (const spec of specs) {
    let targetFn: PhpFunction | undefined;
    let targetCls: PhpClass | undefined;

    if (spec.className) {
      const found = findMethodInHierarchy(spec.className, spec.entryFunction, program);
      if (found) {
        targetCls = program.classes.find((c) => c.name === spec.className);
        targetFn = found.fn;
      }
    } else {
      targetFn = program.functions.find((f) => f.name === spec.entryFunction);
    }

    if (!targetFn) {
      results.push({
        testId: spec.id,
        name: spec.name,
        entryFunction: spec.entryFunction,
        argsDisplay: JSON.stringify(spec.args),
        phpOutput: 'NotFound',
        rustExpectedOutput: 'NotFound',
        matched: false,
        kind: 'unit',
        detail: `Entry function ${spec.entryFunction} was not found in parsed AST.`,
      });
      continue;
    }

    const phpRes = executePhpFunction(targetFn, spec.args, program, targetCls);
    const rustEntry = targetFn.name === '__construct' ? 'new' : toSnakeCase(targetFn.name);
    const rustRes = executeGeneratedRust(libRs, rustEntry, spec.args, spec.className);

    const normalizeErr = (s: string) => s.replace(/^Exception\(/, 'Err(');
    const isDynamicErr =
      phpRes.output.startsWith('"dynamic_call:') && rustRes.output.startsWith('Err(DynamicDispatch');
    const matched = normalizeErr(phpRes.output) === normalizeErr(rustRes.output) && !isDynamicErr;

    results.push({
      testId: spec.id,
      name: spec.name,
      entryFunction: spec.className ? `${spec.className}::${spec.entryFunction}` : spec.entryFunction,
      argsDisplay: spec.args.map((a) => JSON.stringify(a)).join(', ') || '()',
      phpOutput: phpRes.output,
      rustExpectedOutput: rustRes.output,
      matched,
      kind: 'differential',
      detail: matched
        ? `PHP AST and generated Rust src/lib.rs agree (${spec.expectedBehavior}).`
        : isDynamicErr
          ? 'Dynamic dispatch diverges without explicit match mapping or AI repair gate.'
          : `Output mismatch: PHP=${phpRes.output} vs Rust=${rustRes.output}.`,
    });
  }

  // Automatic zero-boundary check on the first numeric function when package defines behavioural specs
  const numericFn = program.functions.find((f) =>
    f.params.some((p) => p.typeHint === 'float' || p.typeHint === 'int'),
  );
  if (specs.length > 0 && numericFn) {
    const boundaryArgs = numericFn.params.map((p) =>
      p.typeHint === 'float' || p.typeHint === 'int' ? 0 : p.typeHint === 'bool' ? false : '',
    );
    const phpRes = executePhpFunction(numericFn, boundaryArgs, program);
    const rustRes = executeGeneratedRust(libRs, toSnakeCase(numericFn.name), boundaryArgs);
    const matched =
      phpRes.output.replace(/^Exception\(/, 'Err(') ===
      rustRes.output.replace(/^Exception\(/, 'Err(');

    results.push({
      testId: `boundary-zero-${numericFn.name}`,
      name: `Zero boundary check (${numericFn.name})`,
      entryFunction: numericFn.name,
      argsDisplay: boundaryArgs.map((a) => JSON.stringify(a)).join(', '),
      phpOutput: phpRes.output,
      rustExpectedOutput: rustRes.output,
      matched,
      kind: 'boundary',
      detail: matched
        ? 'Zero-value boundary behaviour matches across PHP and generated Rust.'
        : `Boundary divergence detected: PHP=${phpRes.output} vs Rust=${rustRes.output}.`,
    });
  }

  return results;
}

const MUTATION_SWAPS: Record<string, string> = {
  '+': '-',
  '-': '+',
  '*': '+',
  '/': '*',
  '<': '>',
  '<=': '>',
  '>': '<',
  '>=': '<',
  '===': '!==',
  '==': '!=',
};

function collectMutationsInExpr(
  expr: PhpExpr,
  mutateIndex: number,
  counter: { current: number; label: string },
): PhpExpr {
  switch (expr.kind) {
    case 'BinaryExpr': {
      let op = expr.op;
      if (MUTATION_SWAPS[expr.op]) {
        if (counter.current === mutateIndex) {
          op = MUTATION_SWAPS[expr.op];
          counter.label = `Mutate '${expr.op}' -> '${op}' on line ${expr.line}`;
        }
        counter.current++;
      }
      return {
        ...expr,
        op,
        left: collectMutationsInExpr(expr.left, mutateIndex, counter),
        right: collectMutationsInExpr(expr.right, mutateIndex, counter),
      };
    }
    case 'TernaryExpr':
      return {
        ...expr,
        condition: collectMutationsInExpr(expr.condition, mutateIndex, counter),
        whenTrue: collectMutationsInExpr(expr.whenTrue, mutateIndex, counter),
        whenFalse: collectMutationsInExpr(expr.whenFalse, mutateIndex, counter),
      };
    case 'CallExpr':
      return {
        ...expr,
        args: expr.args.map((a) => collectMutationsInExpr(a, mutateIndex, counter)),
      };
    case 'MatchExpr':
      return {
        ...expr,
        arms: expr.arms.map((arm) => ({
          ...arm,
          body: collectMutationsInExpr(arm.body, mutateIndex, counter),
        })),
      };
    default:
      return expr;
  }
}

function collectMutationsInStmt(
  stmt: PhpStmt,
  mutateIndex: number,
  counter: { current: number; label: string },
): PhpStmt {
  switch (stmt.kind) {
    case 'ReturnStmt':
      return stmt.expr
        ? { ...stmt, expr: collectMutationsInExpr(stmt.expr, mutateIndex, counter) }
        : stmt;
    case 'ExprStmt':
      return { ...stmt, expr: collectMutationsInExpr(stmt.expr, mutateIndex, counter) };
    case 'AssignStmt':
      return { ...stmt, value: collectMutationsInExpr(stmt.value, mutateIndex, counter) };
    case 'IfStmt':
      return {
        ...stmt,
        condition: collectMutationsInExpr(stmt.condition, mutateIndex, counter),
        thenBranch: stmt.thenBranch.map((s) => collectMutationsInStmt(s, mutateIndex, counter)),
        elseBranch: stmt.elseBranch.map((s) => collectMutationsInStmt(s, mutateIndex, counter)),
      };
    case 'WhileStmt':
    case 'ForeachStmt':
    case 'DoWhileStmt':
      return {
        ...stmt,
        body: stmt.body.map((s) => collectMutationsInStmt(s, mutateIndex, counter)),
      };
    case 'ForStmt':
      return {
        ...stmt,
        condition: stmt.condition
          ? collectMutationsInExpr(stmt.condition, mutateIndex, counter)
          : null,
        body: stmt.body.map((s) => collectMutationsInStmt(s, mutateIndex, counter)),
      };
    case 'TryCatchStmt':
      return {
        ...stmt,
        tryBody: stmt.tryBody.map((s) => collectMutationsInStmt(s, mutateIndex, counter)),
        catchBody: stmt.catchBody.map((s) => collectMutationsInStmt(s, mutateIndex, counter)),
      };
    default:
      return stmt;
  }
}

export function runMutationCheck(
  program: PhpProgram,
  specs: PackageTestSpec[],
): MutationSummary {
  const details: { label: string; caught: boolean }[] = [];
  const candidates: { fn: PhpFunction; cls?: PhpClass }[] = [
    ...program.functions.map((fn) => ({ fn })),
    ...program.classes.flatMap((cls) => cls.methods.map((fn) => ({ fn, cls }))),
  ];

  for (const { fn, cls } of candidates) {
    // Count total mutation sites in this function
    const countProbe = { current: 0, label: '' };
    fn.body.forEach((s) => collectMutationsInStmt(s, -1, countProbe));
    const totalSites = Math.min(countProbe.current, 6); // cap per function for responsiveness

    for (let idx = 0; idx < totalSites; idx++) {
      const counter = { current: 0, label: '' };
      const mutatedBody = fn.body.map((s) => collectMutationsInStmt(s, idx, counter));
      if (!counter.label) continue;

      const mutatedFn: PhpFunction = { ...fn, body: mutatedBody };
      const relevantSpecs = specs.filter(
        (s) => s.entryFunction === fn.name && (!s.className || s.className === cls?.name),
      );

      if (relevantSpecs.length === 0) {
        details.push({ label: `${fn.name}: ${counter.label}`, caught: false });
        continue;
      }

      let caught = false;
      for (const spec of relevantSpecs) {
        const origOut = executePhpFunction(fn, spec.args, program, cls).output;
        const mutOut = executePhpFunction(mutatedFn, spec.args, program, cls).output;
        if (origOut !== mutOut) {
          caught = true;
          break;
        }
      }
      details.push({ label: `${fn.name}: ${counter.label}`, caught });
    }
  }

  const totalMutants = details.length;
  const killedMutants = details.filter((d) => d.caught).length;
  return {
    totalMutants,
    killedMutants,
    survivedMutants: totalMutants - killedMutants,
    details,
  };
}

export function validateAiProposal(
  diagnosticId: string,
  proposedRustCode: string,
  explanation: string,
  modelName: string,
  differentialContext?: {
    program: PhpProgram;
    ir: IrModule;
    specs: PackageTestSpec[];
  },
): AiRepairProposal {
  const violations: string[] = [];
  const trimmed = proposedRustCode.trim();

  if (!trimmed) {
    violations.push('Proposal returned empty Rust code.');
  }
  if (/\bunsafe\b/.test(trimmed)) {
    violations.push('Proposal contains forbidden `unsafe` block.');
  }
  if (/\beval\s*\(/.test(trimmed) || /Command::new/.test(trimmed)) {
    violations.push('Proposal attempts forbidden dynamic process or eval execution.');
  }
  const open = (trimmed.match(/\{/g) || []).length;
  const close = (trimmed.match(/\}/g) || []).length;
  if (open !== close) {
    violations.push(`Unbalanced braces in proposed code (${open} open vs ${close} close).`);
  }
  const openP = (trimmed.match(/\(/g) || []).length;
  const closeP = (trimmed.match(/\)/g) || []).length;
  if (openP !== closeP) {
    violations.push(`Unbalanced parentheses in proposed code (${openP} open vs ${closeP} close).`);
  }

  const rulesPassed = violations.length === 0;
  let verifiedByDifferentialTests = false;

  if (rulesPassed && differentialContext && differentialContext.specs.length > 0) {
    const candidateProposal: AiRepairProposal = {
      diagnosticId,
      proposedRustCode: trimmed,
      explanation,
      modelName,
      rulesPassed: true,
      ruleViolations: [],
      verifiedByDifferentialTests: false,
      accepted: true,
    };
    const splicedRust = generateRustCrate(
      differentialContext.ir,
      differentialContext.specs,
      [candidateProposal],
    );
    const diffResults = runBehaviouralVerification(
      differentialContext.program,
      differentialContext.ir,
      differentialContext.specs,
      splicedRust.libRs,
    );
    verifiedByDifferentialTests =
      diffResults.length > 0 && diffResults.every((r) => r.matched);
    if (!verifiedByDifferentialTests) {
      violations.push('Proposed Rust code did not pass differential equivalence tests.');
    }
  }

  const accepted =
    violations.length === 0 &&
    (!differentialContext || differentialContext.specs.length === 0 || verifiedByDifferentialTests);

  return {
    diagnosticId,
    proposedRustCode: trimmed,
    explanation,
    modelName,
    rulesPassed,
    ruleViolations: violations,
    verifiedByDifferentialTests,
    accepted,
  };
}
