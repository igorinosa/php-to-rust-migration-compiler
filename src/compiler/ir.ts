import { matchLaravelMappingsForCode } from './laravel-mappings';
import {
  ConversionMode,
  IrClass,
  IrDiagnostic,
  IrFunction,
  IrModule,
  IrNodeSummary,
  IrType,
  PhpExpr,
  PhpFunction,
  PhpProgram,
  PhpStmt,
} from './types';

export function toSnakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-\s]+/g, '_')
    .toLowerCase();
}

export function mapPhpTypeToIr(phpType: string | null | undefined): IrType {
  if (!phpType) {
    return {
      rustType: 'PhpValue',
      category: 'php_compat',
      nullable: false,
      needsCompatShim: true,
    };
  }

  const trimmed = phpType.trim();
  const isNullable = trimmed.startsWith('?') || /\bnull\b/i.test(trimmed);
  const clean =
    trimmed
      .replace(/^\?/, '')
      .split('|')
      .filter((t) => t.toLowerCase() !== 'null')[0]
      ?.trim() ?? 'mixed';

  const lower = clean.toLowerCase();
  let base: IrType;

  if (lower === 'int' || lower === 'integer') {
    base = { rustType: 'i64', category: 'primitive', nullable: false, needsCompatShim: false };
  } else if (lower === 'float' || lower === 'double') {
    base = { rustType: 'f64', category: 'primitive', nullable: false, needsCompatShim: false };
  } else if (lower === 'bool' || lower === 'boolean') {
    base = { rustType: 'bool', category: 'primitive', nullable: false, needsCompatShim: false };
  } else if (lower === 'string') {
    base = { rustType: 'String', category: 'primitive', nullable: false, needsCompatShim: false };
  } else if (lower === 'void' || lower === 'never') {
    base = { rustType: '()', category: 'unit', nullable: false, needsCompatShim: false };
  } else if (lower === 'array') {
    base = { rustType: 'PhpArray', category: 'php_compat', nullable: false, needsCompatShim: true };
  } else if (lower.endsWith('[]')) {
    const inner = mapPhpTypeToIr(lower.slice(0, -2));
    base = {
      rustType: `Vec<${inner.rustType}>`,
      category: 'vec',
      nullable: false,
      needsCompatShim: inner.needsCompatShim,
    };
  } else if (lower === 'mixed' || lower === 'object') {
    base = { rustType: 'PhpValue', category: 'php_compat', nullable: false, needsCompatShim: true };
  } else {
    const shortName = clean.split('\\').pop() ?? clean;
    base = { rustType: shortName, category: 'struct', nullable: false, needsCompatShim: false };
  }

  if (isNullable && base.rustType !== '()') {
    return {
      rustType: `Option<${base.rustType}>`,
      category: 'option',
      nullable: true,
      needsCompatShim: base.needsCompatShim,
    };
  }

  return base;
}

interface ScanResult {
  hasDynamicMethod: boolean;
  hasEval: boolean;
  hasThrow: boolean;
  mutatesSelf: boolean;
  needsSerde: boolean;
  needsLaravelCore: boolean;
  diagnostics: IrDiagnostic[];
}

function isThisPropertyAccess(expr: PhpExpr): boolean {
  return (
    expr.kind === 'PropertyAccessExpr' &&
    expr.object.kind === 'Variable' &&
    expr.object.name === 'this' &&
    expr.property !== 'app'
  );
}

function scanExpr(
  expr: PhpExpr,
  sourceLines: string[],
  out: ScanResult,
  fnName: string,
): void {
  const snippet = (line: number) => (sourceLines[line - 1] ?? '').trim();

  switch (expr.kind) {
    case 'MethodCallExpr':
      if (expr.isDynamicMethod) {
        out.hasDynamicMethod = true;
        out.diagnostics.push({
          id: `diag-dyn-${expr.line}`,
          severity: 'warning',
          code: 'E_DYNAMIC_DISPATCH',
          title: `Dynamic method call in ${fnName}()`,
          plainExplanation:
            'PHP decides which method to run while the program is running. Rust wants to know the method ahead of time, so we wrap it safely or let AI propose a fixed Rust match.',
          technicalDetail: `Runtime-computed method dispatch ->{$${expr.dynamicMethodVar ?? 'method'}}() cannot be resolved statically without enumerating target implementations.`,
          phpLine: expr.line,
          phpSnippet: snippet(expr.line),
          mode: 'compatibility',
          canEscalateToAi: true,
        });
      }
      scanExpr(expr.object, sourceLines, out, fnName);
      expr.args.forEach((a) => scanExpr(a, sourceLines, out, fnName));
      break;
    case 'EvalExpr':
      out.hasEval = true;
      out.diagnostics.push({
        id: `diag-eval-${expr.line}`,
        severity: 'error',
        code: 'E_RUNTIME_EVAL',
        title: `Runtime eval() isolated in ${fnName}()`,
        plainExplanation:
          'eval() runs raw text as new code on the fly. Rust compiles everything before running, so this block is safely isolated and must be replaced with normal logic.',
        technicalDetail: 'Arbitrary runtime eval() cannot be compiled to deterministic native Rust.',
        phpLine: expr.line,
        phpSnippet: snippet(expr.line),
        mode: 'isolated',
        canEscalateToAi: true,
      });
      scanExpr(expr.codeExpr, sourceLines, out, fnName);
      break;
    case 'StaticCallExpr':
      if (
        ['Cache', 'Log', 'DB', 'Event', 'Gate', 'Validator', 'Schema'].includes(
          expr.className.split('\\').pop() ?? expr.className,
        )
      ) {
        out.needsLaravelCore = true;
      }
      expr.args.forEach((a) => scanExpr(a, sourceLines, out, fnName));
      break;
    case 'CallExpr':
      if (expr.callee === 'json_encode' || expr.callee === 'json_decode') {
        out.needsSerde = true;
      }
      if (expr.callee === 'collect') {
        out.needsLaravelCore = true;
      }
      expr.args.forEach((a) => scanExpr(a, sourceLines, out, fnName));
      break;
    case 'InterpolatedStringExpr':
      expr.parts.forEach((p) => scanExpr(p, sourceLines, out, fnName));
      break;
    case 'BinaryExpr':
      scanExpr(expr.left, sourceLines, out, fnName);
      scanExpr(expr.right, sourceLines, out, fnName);
      break;
    case 'UnaryExpr':
      if ((expr.op === '++' || expr.op === '--') && isThisPropertyAccess(expr.expr)) {
        out.mutatesSelf = true;
      }
      scanExpr(expr.expr, sourceLines, out, fnName);
      break;
    case 'TernaryExpr':
      scanExpr(expr.condition, sourceLines, out, fnName);
      scanExpr(expr.whenTrue, sourceLines, out, fnName);
      scanExpr(expr.whenFalse, sourceLines, out, fnName);
      break;
    case 'ArrayLiteral':
      expr.entries.forEach((e) => {
        if (e.key) scanExpr(e.key, sourceLines, out, fnName);
        scanExpr(e.value, sourceLines, out, fnName);
      });
      break;
    case 'NewExpr':
      expr.args.forEach((a) => scanExpr(a, sourceLines, out, fnName));
      break;
    case 'PropertyAccessExpr':
      scanExpr(expr.object, sourceLines, out, fnName);
      break;
    case 'IndexExpr':
      scanExpr(expr.array, sourceLines, out, fnName);
      if (expr.index) scanExpr(expr.index, sourceLines, out, fnName);
      break;
    case 'ClosureExpr':
      expr.body.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      break;
    case 'MatchExpr':
      scanExpr(expr.subject, sourceLines, out, fnName);
      expr.arms.forEach((a) => {
        a.patterns.forEach((p) => scanExpr(p, sourceLines, out, fnName));
        scanExpr(a.body, sourceLines, out, fnName);
      });
      break;
    default:
      break;
  }
}

function scanStmt(
  stmt: PhpStmt,
  sourceLines: string[],
  out: ScanResult,
  fnName: string,
): void {
  switch (stmt.kind) {
    case 'ReturnStmt':
      if (stmt.expr) scanExpr(stmt.expr, sourceLines, out, fnName);
      break;
    case 'ExprStmt':
      scanExpr(stmt.expr, sourceLines, out, fnName);
      break;
    case 'AssignStmt':
      if (isThisPropertyAccess(stmt.target)) {
        out.mutatesSelf = true;
      }
      if (stmt.target.kind === 'IndexExpr' && isThisPropertyAccess(stmt.target.array)) {
        out.mutatesSelf = true;
      }
      scanExpr(stmt.target, sourceLines, out, fnName);
      scanExpr(stmt.value, sourceLines, out, fnName);
      break;
    case 'IfStmt':
      scanExpr(stmt.condition, sourceLines, out, fnName);
      stmt.thenBranch.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      stmt.elseBranch.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      break;
    case 'ForeachStmt':
      scanExpr(stmt.iterable, sourceLines, out, fnName);
      stmt.body.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      break;
    case 'ForStmt':
      stmt.init.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      if (stmt.condition) scanExpr(stmt.condition, sourceLines, out, fnName);
      stmt.step.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      stmt.body.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      break;
    case 'WhileStmt':
      scanExpr(stmt.condition, sourceLines, out, fnName);
      stmt.body.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      break;
    case 'DoWhileStmt':
      stmt.body.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      scanExpr(stmt.condition, sourceLines, out, fnName);
      break;
    case 'SwitchStmt':
      scanExpr(stmt.subject, sourceLines, out, fnName);
      stmt.cases.forEach((c) => {
        if (c.test) scanExpr(c.test, sourceLines, out, fnName);
        c.body.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      });
      break;
    case 'ThrowStmt':
      out.hasThrow = true;
      scanExpr(stmt.expr, sourceLines, out, fnName);
      break;
    case 'TryCatchStmt': {
      stmt.tryBody.forEach((s) => scanStmt(s, sourceLines, out, fnName));
      const catches = stmt.catches ?? [
        { types: [stmt.catchType], varName: stmt.catchVar, body: stmt.catchBody },
      ];
      catches.forEach((c) => c.body.forEach((s) => scanStmt(s, sourceLines, out, fnName)));
      (stmt.finallyBody ?? []).forEach((s) => scanStmt(s, sourceLines, out, fnName));
      break;
    }
    default:
      break;
  }
}

function convertFunctionToIr(
  fn: PhpFunction,
  sourceLines: string[],
  scanOut: ScanResult,
  ownerClassName?: string,
): IrFunction {
  const localScan: ScanResult = {
    hasDynamicMethod: false,
    hasEval: false,
    hasThrow: false,
    mutatesSelf: false,
    needsSerde: false,
    needsLaravelCore: false,
    diagnostics: [],
  };

  fn.body.forEach((s) => scanStmt(s, sourceLines, localScan, fn.name));

  scanOut.hasDynamicMethod ||= localScan.hasDynamicMethod;
  scanOut.hasEval ||= localScan.hasEval;
  scanOut.hasThrow ||= localScan.hasThrow;
  scanOut.needsSerde ||= localScan.needsSerde;
  scanOut.needsLaravelCore ||= localScan.needsLaravelCore;
  scanOut.diagnostics.push(...localScan.diagnostics);

  const params = fn.params.map((p) => {
    const inferredHint = p.typeHint ?? fn.docParamTypes[p.name] ?? null;
    const irType = mapPhpTypeToIr(inferredHint);
    return {
      phpName: p.name,
      rustName: toSnakeCase(p.name),
      irType,
      promotedVisibility: p.promotedVisibility ?? null,
    };
  });

  const inferredReturn =
    fn.returnType ??
    fn.docReturnType ??
    (fn.name === '__construct' ? (ownerClassName ?? 'void') : null);
  const returnType = mapPhpTypeToIr(inferredReturn);

  let mode: ConversionMode = 'native';
  if (localScan.hasEval) {
    mode = 'isolated';
  } else if (
    localScan.hasDynamicMethod ||
    params.some((p) => p.irType.needsCompatShim) ||
    returnType.needsCompatShim
  ) {
    mode = 'compatibility';
  }

  return {
    id: `ir-fn-${toSnakeCase(fn.name)}-${fn.line}`,
    phpName: fn.name,
    rustName: fn.name === '__construct' ? 'new' : toSnakeCase(fn.name),
    visibility: fn.visibility === 'private' ? 'private' : 'pub',
    isStatic: Boolean(fn.isStatic),
    mutatesSelf: localScan.mutatesSelf,
    params,
    returnType,
    throwsError: localScan.hasThrow,
    mode,
    phpLine: fn.line,
    endLine: fn.endLine,
    ast: fn,
  };
}

export function buildIr(program: PhpProgram, phpSource: string, crateName: string): IrModule {
  const sourceLines = phpSource.split('\n');
  const appliedMappings = matchLaravelMappingsForCode(phpSource);
  const nodes: IrNodeSummary[] = [];

  const scanOut: ScanResult = {
    hasDynamicMethod: false,
    hasEval: false,
    hasThrow: false,
    mutatesSelf: false,
    needsSerde: false,
    needsLaravelCore: appliedMappings.some((m) => m.category !== 'PHP Standard Library'),
    diagnostics: [],
  };

  const functions = program.functions.map((fn) => {
    const irFn = convertFunctionToIr(fn, sourceLines, scanOut);
    nodes.push({
      id: irFn.id,
      kind: 'Function',
      name: `${irFn.phpName} -> ${irFn.rustName}`,
      phpLine: irFn.phpLine,
      inferredType: `(${irFn.params.map((p) => p.irType.rustType).join(', ')}) -> ${irFn.returnType.rustType}`,
      mode: irFn.mode,
      notes: irFn.throwsError ? ['Converts throw to Result<T, crate::Error>'] : ['Pure typed signature'],
    });
    return irFn;
  });

  const classes: IrClass[] = program.classes.map((cls) => {
    const isServiceProvider =
      cls.extendsName?.endsWith('ServiceProvider') || cls.name.endsWith('ServiceProvider');
    if (isServiceProvider) {
      scanOut.needsLaravelCore = true;
    }

    const irMethods = cls.methods.map((m) => convertFunctionToIr(m, sourceLines, scanOut, cls.name));
    const irProps = cls.properties.map((p) => ({
      phpName: p.name,
      rustName: toSnakeCase(p.name),
      visibility: (p.visibility === 'private' ? 'private' : 'pub') as 'pub' | 'private',
      irType: mapPhpTypeToIr(p.typeHint),
      defaultExpr: p.defaultValue,
      line: p.line,
    }));

    const hasIsolated = irMethods.some((m) => m.mode === 'isolated');
    const hasCompat =
      irMethods.some((m) => m.mode === 'compatibility') ||
      irProps.some((p) => p.irType.needsCompatShim);

    const clsMode: ConversionMode = hasIsolated ? 'isolated' : hasCompat ? 'compatibility' : 'native';

    const kind: IrClass['kind'] = isServiceProvider
      ? 'service_provider'
      : cls.kind === 'InterfaceDecl'
        ? 'trait'
        : cls.kind === 'TraitDecl'
          ? 'php_trait'
          : cls.kind === 'EnumDecl'
            ? 'enum'
            : 'struct';

    nodes.push({
      id: `ir-cls-${toSnakeCase(cls.name)}-${cls.line}`,
      kind: isServiceProvider ? 'ServiceProvider' : kind.toUpperCase(),
      name: `${cls.name} (${irMethods.length} methods)`,
      phpLine: cls.line,
      inferredType: kind,
      mode: clsMode,
      laravelMappingId: isServiceProvider ? 'laravel-service-provider' : undefined,
      notes: [
        isServiceProvider ? 'Bound to Laravel Rust ServiceProvider trait' : `Mapped to Rust ${kind}`,
      ],
    });

    for (const m of irMethods) {
      nodes.push({
        id: `${m.id}-${toSnakeCase(cls.name)}`,
        kind: 'Method',
        name: `${cls.name}::${m.phpName} -> ${m.rustName}`,
        phpLine: m.phpLine,
        inferredType: `(${m.params.map((p) => p.irType.rustType).join(', ')}) -> ${m.returnType.rustType}`,
        mode: m.mode,
        notes: m.throwsError ? ['Returns Result<T, crate::Error>'] : ['Deterministic method body'],
      });
    }

    return {
      id: `ir-cls-${toSnakeCase(cls.name)}-${cls.line}`,
      kind,
      phpName: cls.name,
      rustName: cls.name,
      extendsName: cls.extendsName,
      implementsList: cls.implementsList,
      usesTraits: cls.usesTraits,
      enumBackingType: cls.enumBackingType ?? null,
      enumCases: cls.enumCases,
      properties: irProps,
      methods: irMethods,
      mode: clsMode,
      phpLine: cls.line,
      endLine: cls.endLine,
    };
  });

  const needsPhpValueShim =
    scanOut.hasDynamicMethod ||
    functions.some((f) => f.mode === 'compatibility') ||
    classes.some((c) => c.mode === 'compatibility');

  return {
    moduleName: crateName,
    namespace: program.namespace,
    ruleVersion: '2026.2-laravel-rust-1.x',
    needsPhpValueShim,
    needsSerde: scanOut.needsSerde || classes.some((c) => c.kind === 'struct' || c.kind === 'enum'),
    needsLaravelCore: scanOut.needsLaravelCore,
    needsThisError: scanOut.hasThrow || scanOut.hasDynamicMethod || scanOut.hasEval,
    nodes,
    diagnostics: scanOut.diagnostics,
    appliedMappings,
    functions,
    classes,
  };
}
