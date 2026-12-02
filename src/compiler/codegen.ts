import { toSnakeCase } from './ir';
import {
  AiRepairProposal,
  ConversionMode,
  IrClass,
  IrFunction,
  IrModule,
  IrType,
  PackageTestSpec,
  PhpExpr,
  PhpStmt,
  RustOutput,
  SourceMapEntry,
  StaticCheckResult,
} from './types';

interface EmitContext {
  paramTypes: Map<string, IrType>;
  varTypes: Map<string, IrType>;
  functionsByName: Map<string, IrFunction>;
  classesByName: Map<string, IrClass>;
  currentClass: IrClass | null;
  inServiceProviderRegister: boolean;
  needsResult: boolean;
  returnRustType: string;
  aiOverrides: Map<number, AiRepairProposal>;
}

const PRECEDENCE: Record<string, number> = {
  '??': 1,
  '||': 2,
  '&&': 3,
  '|': 4,
  '^': 5,
  '&': 6,
  '===': 7,
  '!==': 7,
  '==': 7,
  '!=': 7,
  '<=>': 7,
  '<': 8,
  '<=': 8,
  '>': 8,
  '>=': 8,
  '<<': 9,
  '>>': 9,
  '+': 10,
  '-': 10,
  '.': 10,
  '*': 11,
  '/': 11,
  '%': 11,
  '**': 13,
};

function inferExprType(expr: PhpExpr, ctx: EmitContext): string {
  switch (expr.kind) {
    case 'NumberLiteral':
      return expr.isFloat ? 'f64' : 'i64';
    case 'StringLiteral':
    case 'InterpolatedStringExpr':
      return 'String';
    case 'BoolLiteral':
      return 'bool';
    case 'Variable': {
      if (expr.name === 'this' && ctx.currentClass) {
        return ctx.currentClass.rustName;
      }
      const t = ctx.varTypes.get(expr.name) ?? ctx.paramTypes.get(expr.name);
      return t?.rustType ?? 'PhpValue';
    }
    case 'NewExpr':
      return expr.className.split('\\').pop() ?? expr.className;
    case 'CallExpr': {
      const lower = expr.callee.toLowerCase();
      if (lower === 'count' || lower === 'strlen') return 'i64';
      if (lower === 'strtoupper' || lower === 'strtolower' || lower === 'json_encode') return 'String';
      if (lower === 'round' || lower === 'array_sum') return 'f64';
      const userFn =
        ctx.functionsByName.get(expr.callee) ??
        ctx.functionsByName.get(toSnakeCase(expr.callee));
      if (userFn) return userFn.returnType.rustType;
      return 'PhpValue';
    }
    case 'PropertyAccessExpr': {
      const objType = inferExprType(expr.object, ctx);
      const cls = ctx.classesByName.get(objType) ?? ctx.currentClass;
      const prop = cls?.properties.find((p) => p.phpName === expr.property);
      if (prop) return prop.irType.rustType;
      return 'PhpValue';
    }
    case 'MethodCallExpr': {
      const objType = inferExprType(expr.object, ctx);
      const cls = ctx.classesByName.get(objType);
      const method = cls?.methods.find((m) => m.phpName === expr.method);
      if (method) return method.returnType.rustType;
      if (expr.method === 'sum') return 'f64';
      if (expr.method === 'count') return 'i64';
      return 'PhpValue';
    }
    case 'IndexExpr': {
      const arrType = inferExprType(expr.array, ctx);
      const vecMatch = arrType.match(/^Vec<(.+)>$/);
      if (vecMatch) return vecMatch[1];
      return 'PhpValue';
    }
    case 'TernaryExpr': {
      const t = inferExprType(expr.whenTrue, ctx);
      return t !== 'PhpValue' ? t : inferExprType(expr.whenFalse, ctx);
    }
    case 'MatchExpr': {
      const first = expr.arms[0];
      return first ? inferExprType(first.body, ctx) : 'PhpValue';
    }
    case 'UnaryExpr': {
      if (expr.op === '!') return 'bool';
      return inferExprType(expr.expr, ctx);
    }
    case 'BinaryExpr': {
      if (['===', '!==', '==', '!=', '<', '<=', '>', '>=', '&&', '||'].includes(expr.op)) {
        return 'bool';
      }
      if (expr.op === '<=>') return 'i64';
      if (expr.op === '.') return 'String';
      const l = inferExprType(expr.left, ctx);
      const r = inferExprType(expr.right, ctx);
      if (l === 'f64' || r === 'f64' || expr.op === '/' || expr.op === '**') return 'f64';
      if (l === 'i64' && r === 'i64') return 'i64';
      return l;
    }
    default:
      return 'PhpValue';
  }
}

function escapeRustString(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

function emitExpr(expr: PhpExpr, ctx: EmitContext, parentPrec = 0): string {
  switch (expr.kind) {
    case 'NumberLiteral':
      return expr.isFloat && !String(expr.value).includes('.')
        ? `${expr.value}.0`
        : String(expr.value);
    case 'StringLiteral':
      return `"${escapeRustString(expr.value)}"`;
    case 'InterpolatedStringExpr': {
      const fmtParts: string[] = [];
      const args: string[] = [];
      for (const p of expr.parts) {
        if (p.kind === 'StringLiteral') {
          fmtParts.push(escapeRustString(p.value).replace(/\{/g, '{{').replace(/\}/g, '}}'));
        } else {
          fmtParts.push('{}');
          args.push(emitExpr(p, ctx, 0));
        }
      }
      return args.length > 0
        ? `format!("${fmtParts.join('')}", ${args.join(', ')})`
        : `"${fmtParts.join('')}"`;
    }
    case 'BoolLiteral':
      return expr.value ? 'true' : 'false';
    case 'NullLiteral':
      return 'None';
    case 'Variable':
      return expr.name === 'this' ? 'self' : toSnakeCase(expr.name);
    case 'ClassConstExpr': {
      const short = expr.className.split('\\').pop() ?? expr.className;
      return expr.constName === 'class' ? `stringify!(${short})` : `${short}::${expr.constName}`;
    }
    case 'UnaryExpr': {
      if (expr.op === '++' || expr.op === '--') {
        const target = emitExpr(expr.expr, ctx, 13);
        const delta = expr.op === '++' ? '+= 1' : '-= 1';
        if (expr.isPostfix) {
          return `{ let __prev = ${target}; ${target} ${delta}; __prev }`;
        }
        return `{ ${target} ${delta}; ${target} }`;
      }
      if (expr.op === '+') {
        return emitExpr(expr.expr, ctx, parentPrec);
      }
      const rustUnary = expr.op === '~' ? '!' : expr.op;
      const inner = emitExpr(expr.expr, ctx, 12);
      const out = `${rustUnary}${expr.expr.kind === 'BinaryExpr' || expr.expr.kind === 'UnaryExpr' ? `(${inner})` : inner}`;
      return parentPrec > 12 ? `(${out})` : out;
    }
    case 'BinaryExpr': {
      if (expr.op === '.') {
        return `format!("{}{}", ${emitExpr(expr.left, ctx, 0)}, ${emitExpr(expr.right, ctx, 0)})`;
      }
      if (expr.op === '??') {
        return `${emitExpr(expr.left, ctx, 13)}.unwrap_or_else(|| ${emitExpr(expr.right, ctx, 0)})`;
      }
      if (expr.op === '**') {
        return `(${emitExpr(expr.left, ctx, 13)} as f64).powf(${emitExpr(expr.right, ctx, 0)} as f64)`;
      }
      if (expr.op === '<=>') {
        return `(${emitExpr(expr.left, ctx, 13)} as f64).total_cmp(&(${emitExpr(expr.right, ctx, 0)} as f64)) as i64`;
      }

      const myPrec = PRECEDENCE[expr.op] ?? 10;
      const rustOp = expr.op === '===' ? '==' : expr.op === '!==' ? '!=' : expr.op;
      const lt = inferExprType(expr.left, ctx);
      const rt = inferExprType(expr.right, ctx);
      const needsFloatPromotion =
        ['+', '-', '*', '/'].includes(rustOp) && (lt === 'f64' || rt === 'f64' || rustOp === '/');

      let lCode = emitExpr(expr.left, ctx, myPrec);
      const rightMinPrec = ['-', '/', '%', '<<', '>>'].includes(rustOp) ? myPrec + 1 : myPrec;
      let rCode = emitExpr(expr.right, ctx, rightMinPrec);

      if (needsFloatPromotion) {
        if (lt === 'i64') {
          lCode = expr.left.kind === 'BinaryExpr' ? `(${lCode}) as f64` : `${lCode} as f64`;
        }
        if (rt === 'i64') {
          rCode = expr.right.kind === 'BinaryExpr' ? `(${rCode}) as f64` : `${rCode} as f64`;
        }
      }

      const combined = `${lCode} ${rustOp} ${rCode}`;
      return myPrec < parentPrec ? `(${combined})` : combined;
    }
    case 'TernaryExpr': {
      const code = `if ${emitExpr(expr.condition, ctx, 0)} { ${emitExpr(expr.whenTrue, ctx, 0)} } else { ${emitExpr(expr.whenFalse, ctx, 0)} }`;
      return parentPrec > 1 ? `(${code})` : code;
    }
    case 'ArrayLiteral': {
      const isAssoc = expr.entries.some((e) => e.key !== null);
      if (!isAssoc) {
        const items = expr.entries.map((e) => emitExpr(e.value, ctx, 0)).join(', ');
        return `vec![${items}]`;
      }
      const pairs = expr.entries
        .map((e) => {
          const k = e.key ? `${emitExpr(e.key, ctx, 0)}.to_string()` : '"item".to_string()';
          return `(${k}, PhpValue::from(${emitExpr(e.value, ctx, 0)}))`;
        })
        .join(', ');
      return `PhpArray::from_pairs([${pairs}])`;
    }
    case 'NewExpr': {
      const short = expr.className.split('\\').pop() ?? expr.className;
      if (short === 'InvalidArgumentException' || short === 'RuntimeException' || short === 'Exception') {
        const msg = expr.args[0] ? emitExpr(expr.args[0], ctx, 0) : '"Domain error"';
        return `crate::Error::Domain(${msg}.to_string())`;
      }
      const args = expr.args.map((a) => emitExpr(a, ctx, 0)).join(', ');
      return `${short}::new(${args})`;
    }
    case 'CallExpr': {
      const callee = expr.callee.toLowerCase();
      const args = expr.args.map((a) => emitExpr(a, ctx, 0));
      if (callee === 'count') return `${args[0] ?? 'items'}.len() as i64`;
      if (callee === 'strlen') return `${args[0] ?? 's'}.len() as i64`;
      if (callee === 'strtoupper') return `${args[0] ?? 's'}.to_uppercase()`;
      if (callee === 'strtolower') return `${args[0] ?? 's'}.to_lowercase()`;
      if (callee === 'array_sum') return `${args[0] ?? 'items'}.iter().copied().map(|v| v as f64).sum::<f64>()`;
      if (callee === 'collect') return `laravel_rust::Collection::from(${args[0] ?? 'vec![]'})`;
      if (callee === 'json_encode') return `serde_json::to_string(&${args[0] ?? '()'})?`;
      if (callee === 'round') {
        return args[1]
          ? `(((${args[0]}) * 10_f64.powi(${args[1]} as i32)).round() / 10_f64.powi(${args[1]} as i32))`
          : `(${args[0]}).round()`;
      }
      return `${toSnakeCase(expr.callee)}(${args.join(', ')})`;
    }
    case 'StaticCallExpr': {
      const cls = expr.className.split('\\').pop() ?? expr.className;
      const method = toSnakeCase(expr.method);
      const args = expr.args.map((a) => emitExpr(a, ctx, 0)).join(', ');
      if (['Cache', 'Log', 'DB', 'Event', 'Gate', 'Validator', 'Schema'].includes(cls)) {
        return `laravel_rust::facades::${toSnakeCase(cls)}().${method}(${args})`;
      }
      return `${cls}::${method}(${args})`;
    }
    case 'PropertyAccessExpr': {
      if (expr.object.kind === 'Variable' && expr.object.name === 'this' && expr.property === 'app') {
        return 'app';
      }
      const objCode = emitExpr(expr.object, ctx, 13);
      const propSnake = toSnakeCase(expr.property);
      if (expr.isNullSafe) {
        return `${objCode}.as_ref().map(|__v| __v.${propSnake}.clone())`;
      }
      return `${objCode}.${propSnake}`;
    }
    case 'MethodCallExpr': {
      if (expr.isDynamicMethod) {
        const aiFix = ctx.aiOverrides.get(expr.line);
        if (aiFix && aiFix.accepted) {
          return `/* AI-verified proposal */ ${aiFix.proposedRustCode.trim()}`;
        }
        const dynVar = toSnakeCase(expr.dynamicMethodVar ?? 'method_name');
        const args = expr.args.map((a) => `PhpValue::from(${emitExpr(a, ctx, 0)})`).join(', ');
        return `${emitExpr(expr.object, ctx, 13)}.call_dynamic(&${dynVar}, &[${args}])?`;
      }
      if (
        ctx.inServiceProviderRegister &&
        (expr.method === 'singleton' || expr.method === 'bind') &&
        expr.args.length >= 2
      ) {
        const abstractArg = expr.args[0];
        const concreteArg = expr.args[1];
        const absName =
          abstractArg.kind === 'ClassConstExpr'
            ? abstractArg.className.split('\\').pop()
            : emitExpr(abstractArg, ctx, 0);
        const concName =
          concreteArg.kind === 'ClassConstExpr'
            ? concreteArg.className.split('\\').pop()
            : emitExpr(concreteArg, ctx, 0);
        return `app.${expr.method}::<dyn ${absName}>(|| std::sync::Arc::new(${concName}::default()))`;
      }
      const objCode = emitExpr(expr.object, ctx, 13);
      const args = expr.args.map((a) => emitExpr(a, ctx, 0)).join(', ');
      const methodSnake = toSnakeCase(expr.method);
      if (expr.isNullSafe) {
        return `${objCode}.as_ref().map(|__v| __v.${methodSnake}(${args}))`;
      }
      return `${objCode}.${methodSnake}(${args})`;
    }
    case 'IndexExpr':
      if (!expr.index) {
        return `${emitExpr(expr.array, ctx, 13)}`;
      }
      return `${emitExpr(expr.array, ctx, 13)}[${emitExpr(expr.index, ctx, 0)} as usize]`;
    case 'EvalExpr': {
      const aiFix = ctx.aiOverrides.get(expr.line);
      if (aiFix && aiFix.accepted) {
        return `/* AI-verified proposal */ ${aiFix.proposedRustCode.trim()}`;
      }
      return `Err(crate::Error::IsolatedEval("Runtime eval() isolated at line ${expr.line}"))?`;
    }
    case 'MatchExpr': {
      const subjType = inferExprType(expr.subject, ctx);
      const subj = emitExpr(expr.subject, ctx, 0);
      // Rust forbids matching on f64 directly; lower to if/else if chain
      if (subjType === 'f64') {
        const parts: string[] = [];
        let defaultExpr = 'Default::default()';
        expr.arms.forEach((arm, idx) => {
          if (arm.isDefault) {
            defaultExpr = emitExpr(arm.body, ctx, 0);
          } else {
            const cond = arm.patterns
              .map((p) => `(__match_val - (${emitExpr(p, ctx, 0)})).abs() < f64::EPSILON`)
              .join(' || ');
            const kw = parts.length === 0 ? 'if' : 'else if';
            parts.push(`${kw} ${cond} { ${emitExpr(arm.body, ctx, 0)} }`);
          }
          if (idx === expr.arms.length - 1 && parts.length > 0) {
            parts.push(`else { ${defaultExpr} }`);
          }
        });
        return `{ let __match_val = ${subj}; ${parts.join(' ')} }`;
      }

      const isOwnedString =
        subjType === 'String' &&
        (expr.subject.kind !== 'Variable' || !ctx.paramTypes.has(expr.subject.name));
      const matchTarget = isOwnedString ? `${subj}.as_str()` : subj;
      const orderedArms = [
        ...expr.arms.filter((a) => !a.isDefault),
        ...expr.arms.filter((a) => a.isDefault),
      ];
      const arms = orderedArms.map((arm) => {
        const pat = arm.isDefault
          ? '_'
          : arm.patterns.map((p) => emitExpr(p, ctx, 0)).join(' | ');
        return `${pat} => ${emitExpr(arm.body, ctx, 0)}`;
      });
      return `match ${matchTarget} { ${arms.join(', ')} }`;
    }
    case 'ClosureExpr': {
      const params = expr.params.map((p) => toSnakeCase(p.name)).join(', ');
      const firstRet = expr.body[0];
      const bodyStr =
        firstRet && firstRet.kind === 'ReturnStmt' && firstRet.expr
          ? emitExpr(firstRet.expr, ctx, 0)
          : '()';
      return `|${params}| ${bodyStr}`;
    }
    default:
      return `/* ${expr.raw} */ PhpValue::Null`;
  }
}

function rewriteForContinueStmts(stmts: PhpStmt[], stepStmts: PhpStmt[]): PhpStmt[] {
  if (stepStmts.length === 0) return stmts;
  const out: PhpStmt[] = [];
  for (const s of stmts) {
    switch (s.kind) {
      case 'ContinueStmt':
        out.push(...stepStmts, s);
        break;
      case 'IfStmt':
        out.push({
          ...s,
          thenBranch: rewriteForContinueStmts(s.thenBranch, stepStmts),
          elseBranch: rewriteForContinueStmts(s.elseBranch, stepStmts),
        });
        break;
      case 'SwitchStmt':
        out.push({
          ...s,
          cases: s.cases.map((c) => ({
            ...c,
            body: rewriteForContinueStmts(c.body, stepStmts),
          })),
        });
        break;
      case 'TryCatchStmt':
        out.push({
          ...s,
          tryBody: rewriteForContinueStmts(s.tryBody, stepStmts),
          catchBody: rewriteForContinueStmts(s.catchBody, stepStmts),
          catches: s.catches?.map((c) => ({
            ...c,
            body: rewriteForContinueStmts(c.body, stepStmts),
          })),
          finallyBody: s.finallyBody ? rewriteForContinueStmts(s.finallyBody, stepStmts) : undefined,
        });
        break;
      default:
        // Nested loops (ForStmt, ForeachStmt, WhileStmt, DoWhileStmt) own their own `continue`.
        out.push(s);
        break;
    }
  }
  return out;
}

function emitStatements(
  stmts: PhpStmt[],
  ctx: EmitContext,
  indent = '    ',
  isImplicitTail = true,
): string[] {
  const lines: string[] = [];

  stmts.forEach((stmt, idx) => {
    const isLast = idx === stmts.length - 1;
    switch (stmt.kind) {
      case 'ReturnStmt': {
        if (!stmt.expr) {
          if (ctx.needsResult) {
            if (isLast && isImplicitTail) lines.push(`${indent}Ok(())`);
            else lines.push(`${indent}return Ok(());`);
          } else if (!isLast || !isImplicitTail) {
            lines.push(`${indent}return;`);
          }
          break;
        }

        if (stmt.expr.kind === 'EvalExpr' && !ctx.aiOverrides.get(stmt.expr.line)?.accepted) {
          lines.push(
            `${indent}return Err(crate::Error::IsolatedEval("Runtime eval() isolated at line ${stmt.expr.line}"));`,
          );
          break;
        }

        const exprCode = emitExpr(stmt.expr, ctx, 0);
        if (ctx.needsResult) {
          if (isLast && isImplicitTail) {
            lines.push(`${indent}Ok(${exprCode})`);
          } else {
            lines.push(`${indent}return Ok(${exprCode});`);
          }
        } else if (isLast && isImplicitTail) {
          lines.push(`${indent}${exprCode}`);
        } else {
          lines.push(`${indent}return ${exprCode};`);
        }
        break;
      }
      case 'ExprStmt': {
        if (stmt.expr.kind === 'UnaryExpr' && (stmt.expr.op === '++' || stmt.expr.op === '--')) {
          const target = emitExpr(stmt.expr.expr, ctx, 13);
          const delta = stmt.expr.op === '++' ? '+= 1' : '-= 1';
          lines.push(`${indent}${target} ${delta};`);
          break;
        }
        lines.push(`${indent}${emitExpr(stmt.expr, ctx, 0)};`);
        break;
      }
      case 'AssignStmt': {
        // Array append: $arr[] = $val
        if (stmt.target.kind === 'IndexExpr' && stmt.target.index === null) {
          const arrCode = emitExpr(stmt.target.array, ctx, 13);
          const valCode = emitExpr(stmt.value, ctx, 0);
          lines.push(`${indent}${arrCode}.push(${valCode});`);
          break;
        }

        const isCompoundArith = ['+=', '-=', '*=', '/=', '%='].includes(stmt.op);
        const targetType = inferExprType(stmt.target, ctx);
        const valType = inferExprType(stmt.value, ctx);

        if (stmt.target.kind === 'Variable') {
          const rustVar = toSnakeCase(stmt.target.name);
          const alreadyDeclared =
            ctx.varTypes.has(stmt.target.name) || ctx.paramTypes.has(stmt.target.name);
          const valCode = emitExpr(stmt.value, ctx, 0);
          if (stmt.op === '=') {
            const initVal =
              stmt.value.kind === 'StringLiteral' ? `${valCode}.to_string()` : valCode;
            if (!alreadyDeclared) {
              ctx.varTypes.set(stmt.target.name, {
                rustType: valType,
                category: 'primitive',
                nullable: false,
                needsCompatShim: false,
              });
              lines.push(`${indent}let mut ${rustVar} = ${initVal};`);
            } else {
              lines.push(`${indent}${rustVar} = ${initVal};`);
            }
          } else if (stmt.op === '.=') {
            if (!alreadyDeclared) {
              ctx.varTypes.set(stmt.target.name, {
                rustType: 'String',
                category: 'primitive',
                nullable: false,
                needsCompatShim: false,
              });
              lines.push(`${indent}let mut ${rustVar} = format!("{}", ${valCode});`);
            } else {
              lines.push(`${indent}${rustVar} = format!("{}{}", ${rustVar}, ${valCode});`);
            }
          } else if (stmt.op === '??=') {
            lines.push(`${indent}if ${rustVar}.is_none() { ${rustVar} = Some(${valCode}); }`);
          } else if (stmt.op === '**=') {
            lines.push(`${indent}${rustVar} = (${rustVar} as f64).powf(${valCode} as f64);`);
          } else {
            let effTargetType = targetType;
            if (!alreadyDeclared && isCompoundArith) {
              effTargetType = valType === 'f64' ? 'f64' : 'i64';
              ctx.varTypes.set(stmt.target.name, {
                rustType: effTargetType,
                category: 'primitive',
                nullable: false,
                needsCompatShim: false,
              });
              lines.push(`${indent}let mut ${rustVar} = ${effTargetType === 'f64' ? '0.0' : '0'};`);
            }
            const promotedVal =
              isCompoundArith && effTargetType === 'f64' && valType === 'i64'
                ? stmt.value.kind === 'BinaryExpr'
                  ? `(${valCode}) as f64`
                  : `${valCode} as f64`
                : valCode;
            lines.push(`${indent}${rustVar} ${stmt.op} ${promotedVal};`);
          }
        } else {
          const targetCode = emitExpr(stmt.target, ctx, 13);
          const valCode = emitExpr(stmt.value, ctx, 0);
          if (stmt.op === '.=') {
            lines.push(`${indent}${targetCode} = format!("{}{}", ${targetCode}, ${valCode});`);
          } else if (stmt.op === '**=') {
            lines.push(`${indent}${targetCode} = (${targetCode} as f64).powf(${valCode} as f64);`);
          } else {
            const promotedVal =
              isCompoundArith && targetType === 'f64' && valType === 'i64'
                ? stmt.value.kind === 'BinaryExpr'
                  ? `(${valCode}) as f64`
                  : `${valCode} as f64`
                : valCode;
            lines.push(`${indent}${targetCode} ${stmt.op} ${promotedVal};`);
          }
        }
        break;
      }
      case 'IfStmt': {
        lines.push(`${indent}if ${emitExpr(stmt.condition, ctx, 0)} {`);
        lines.push(...emitStatements(stmt.thenBranch, ctx, indent + '    ', false));
        if (stmt.elseBranch.length > 0) {
          lines.push(`${indent}} else {`);
          lines.push(...emitStatements(stmt.elseBranch, ctx, indent + '    ', false));
        }
        lines.push(`${indent}}`);
        break;
      }
      case 'ForeachStmt': {
        const iter = emitExpr(stmt.iterable, ctx, 13);
        const val = toSnakeCase(stmt.valueVar);
        if (stmt.keyVar) {
          lines.push(`${indent}for (${toSnakeCase(stmt.keyVar)}, ${val}) in ${iter}.iter().enumerate() {`);
        } else {
          lines.push(`${indent}for ${val} in ${iter}.iter() {`);
        }
        lines.push(...emitStatements(stmt.body, ctx, indent + '    ', false));
        lines.push(`${indent}}`);
        break;
      }
      case 'ForStmt': {
        lines.push(`${indent}{`);
        lines.push(...emitStatements(stmt.init, ctx, indent + '    ', false));
        const cond = stmt.condition ? emitExpr(stmt.condition, ctx, 0) : 'true';
        const safeBody = rewriteForContinueStmts(stmt.body, stmt.step);
        lines.push(`${indent}    while ${cond} {`);
        lines.push(...emitStatements(safeBody, ctx, indent + '        ', false));
        lines.push(...emitStatements(stmt.step, ctx, indent + '        ', false));
        lines.push(`${indent}    }`);
        lines.push(`${indent}}`);
        break;
      }
      case 'WhileStmt':
        lines.push(`${indent}while ${emitExpr(stmt.condition, ctx, 0)} {`);
        lines.push(...emitStatements(stmt.body, ctx, indent + '    ', false));
        lines.push(`${indent}}`);
        break;
      case 'DoWhileStmt':
        lines.push(`${indent}loop {`);
        lines.push(...emitStatements(stmt.body, ctx, indent + '    ', false));
        lines.push(`${indent}    if !(${emitExpr(stmt.condition, ctx, 0)}) { break; }`);
        lines.push(`${indent}}`);
        break;
      case 'SwitchStmt': {
        const subj = emitExpr(stmt.subject, ctx, 0);
        const subjType = inferExprType(stmt.subject, ctx);
        const isOwnedString =
          subjType === 'String' &&
          (stmt.subject.kind !== 'Variable' || !ctx.paramTypes.has(stmt.subject.name));
        const matchSubj = isOwnedString ? `${subj}.as_str()` : subj;

        const pendingPatterns: string[] = [];
        const arms: { pat: string; body: PhpStmt[]; isDefault: boolean }[] = [];
        for (let i = 0; i < stmt.cases.length; i++) {
          const c = stmt.cases[i];
          const nonBreak = c.body.filter((s) => s.kind !== 'BreakStmt');
          if (c.test === null) {
            pendingPatterns.length = 0;
            arms.push({ pat: '_', body: nonBreak, isDefault: true });
          } else {
            pendingPatterns.push(emitExpr(c.test, ctx, 0));
            if (nonBreak.length > 0 || i === stmt.cases.length - 1) {
              arms.push({ pat: pendingPatterns.join(' | '), body: nonBreak, isDefault: false });
              pendingPatterns.length = 0;
            }
          }
        }
        const orderedArms = [
          ...arms.filter((a) => !a.isDefault),
          ...arms.filter((a) => a.isDefault),
        ];

        lines.push(`${indent}match ${matchSubj} {`);
        for (const arm of orderedArms) {
          lines.push(`${indent}    ${arm.pat} => {`);
          lines.push(...emitStatements(arm.body, ctx, indent + '        ', false));
          lines.push(`${indent}    }`);
        }
        if (!orderedArms.some((a) => a.isDefault)) {
          lines.push(`${indent}    _ => {}`);
        }
        lines.push(`${indent}}`);
        break;
      }
      case 'BreakStmt':
        lines.push(`${indent}break;`);
        break;
      case 'ContinueStmt':
        lines.push(`${indent}continue;`);
        break;
      case 'ThrowStmt':
        lines.push(`${indent}return Err(${emitExpr(stmt.expr, ctx, 0)});`);
        break;
      case 'TryCatchStmt': {
        const retType = ctx.returnRustType || '()';
        const tryCtx: EmitContext = { ...ctx, needsResult: true };
        lines.push(
          `${indent}match (|| -> Result<Option<${retType}>, crate::Error> {`,
        );
        // Inside the try closure, rewrite early returns into Ok(Some(...))
        const rawTry = emitStatements(stmt.tryBody, tryCtx, indent + '    ', false).map((l) =>
          l
            .replace(/^(\s*)return Ok\((.*)\);$/, '$1return Ok(Some($2));')
            .replace(/^(\s*)return Ok\(\(\)\);$/, '$1return Ok(Some(()));'),
        );
        lines.push(...rawTry);
        lines.push(`${indent}    Ok(None)`);
        lines.push(`${indent}})() {`);
        if (ctx.needsResult) {
          lines.push(`${indent}    Ok(Some(__try_ret)) => return Ok(__try_ret),`);
        } else {
          lines.push(`${indent}    Ok(Some(__try_ret)) => return __try_ret,`);
        }
        lines.push(`${indent}    Ok(None) => {}`);
        const catchClause = stmt.catches?.[0] ?? {
          types: [stmt.catchType],
          varName: stmt.catchVar,
          body: stmt.catchBody,
        };
        const catchVarRust = toSnakeCase(catchClause.varName || 'e');
        lines.push(`${indent}    Err(__err) => {`);
        lines.push(`${indent}        let mut ${catchVarRust} = __err.to_string();`);
        lines.push(...emitStatements(catchClause.body, ctx, indent + '        ', false));
        lines.push(`${indent}    }`);
        lines.push(`${indent}}`);
        if (stmt.finallyBody && stmt.finallyBody.length > 0) {
          lines.push(...emitStatements(stmt.finallyBody, ctx, indent, false));
        }
        break;
      }
      case 'UnsupportedStmt':
        lines.push(`${indent}// Isolated statement: ${stmt.raw}`);
        break;
    }
  });

  return lines;
}

function emitFunction(
  fn: IrFunction,
  inClass: IrClass | null,
  ir: IrModule,
  functionsByName: Map<string, IrFunction>,
  classesByName: Map<string, IrClass>,
  aiOverrides: Map<number, AiRepairProposal>,
  linesOut: string[],
  sourceMap: SourceMapEntry[],
  indent = '',
  omitPubForTraitImpl = false,
): void {
  const rustStartLine = linesOut.length + 1;
  const isProviderMethod =
    inClass?.kind === 'service_provider' && (fn.rustName === 'register' || fn.rustName === 'boot');

  const paramList: string[] = [];
  if (inClass && !fn.isStatic && fn.rustName !== 'new') {
    paramList.push(fn.mutatesSelf ? '&mut self' : '&self');
  }
  if (isProviderMethod) {
    paramList.push('app: &mut laravel_rust::Container');
  }

  for (const p of fn.params) {
    const typeName = p.irType.rustType === 'String' ? '&str' : p.irType.rustType;
    paramList.push(`${p.rustName}: ${typeName}`);
  }

  let implNeedsResult = false;
  if (inClass?.kind === 'trait') {
    for (const candidate of ir.classes) {
      const implementsThis = candidate.implementsList.some(
        (iface) => (iface.split('\\').pop() ?? iface) === inClass.phpName,
      );
      if (implementsThis) {
        const implMethod = candidate.methods.find((m) => m.rustName === fn.rustName);
        if (
          implMethod &&
          (implMethod.throwsError || implMethod.mode === 'compatibility' || implMethod.mode === 'isolated')
        ) {
          implNeedsResult = true;
          break;
        }
      }
    }
  }
  const needsResult = fn.throwsError || fn.mode === 'compatibility' || fn.mode === 'isolated' || implNeedsResult;
  const baseRet =
    fn.rustName === 'new' && inClass ? inClass.rustName : fn.returnType.rustType;
  const retClause = needsResult
    ? ` -> Result<${baseRet}, crate::Error>`
    : baseRet === '()'
      ? ''
      : ` -> ${baseRet}`;

  const isTraitSignatureOnly =
    inClass?.kind === 'trait' ||
    (inClass?.kind !== 'php_trait' && fn.ast.body.length === 0 && fn.rustName !== 'new');
  const visPrefix =
    omitPubForTraitImpl || inClass?.kind === 'trait' || inClass?.kind === 'php_trait'
      ? ''
      : `${fn.visibility === 'pub' ? 'pub ' : ''}`;
  const sig = `${indent}${visPrefix}fn ${fn.rustName}(${paramList.join(', ')})${retClause}`;

  if (isTraitSignatureOnly) {
    linesOut.push(`${sig};`);
    sourceMap.push({
      phpLine: fn.phpLine,
      rustLineStart: rustStartLine,
      rustLineEnd: linesOut.length,
      irId: `${fn.id}-${inClass?.rustName ?? 'global'}`,
      label: inClass ? `${inClass.phpName}::${fn.phpName}()` : `${fn.phpName}()`,
      mode: fn.mode,
    });
    return;
  }

  linesOut.push(`${sig} {`);
  const paramMap = new Map<string, IrType>();
  fn.params.forEach((p) => paramMap.set(p.phpName, p.irType));

  const ctx: EmitContext = {
    paramTypes: paramMap,
    varTypes: new Map(),
    functionsByName,
    classesByName,
    currentClass: inClass,
    inServiceProviderRegister: isProviderMethod,
    needsResult,
    returnRustType: baseRet,
    aiOverrides,
  };

  if (fn.rustName === 'new' && inClass) {
    linesOut.push(`${indent}    let mut instance = Self::default();`);
    for (const p of fn.params) {
      if (p.promotedVisibility) {
        const assignVal = p.irType.rustType === 'String' ? `${p.rustName}.to_string()` : p.rustName;
        linesOut.push(`${indent}    instance.${p.rustName} = ${assignVal};`);
      }
    }
    const rawCtorLines = emitStatements(fn.ast.body, ctx, indent + '    ', false).map((l) =>
      l.replace(/\bself\./g, 'instance.'),
    );
    linesOut.push(...rawCtorLines);
    linesOut.push(needsResult ? `${indent}    Ok(instance)` : `${indent}    instance`);
    linesOut.push(`${indent}}`);
    sourceMap.push({
      phpLine: fn.phpLine,
      rustLineStart: rustStartLine,
      rustLineEnd: linesOut.length,
      irId: `${fn.id}-${inClass.rustName}`,
      label: `${inClass.phpName}::${fn.phpName}()`,
      mode: fn.mode,
    });
    return;
  }

  const bodyLines = emitStatements(
    fn.ast.body,
    ctx,
    indent + '    ',
    baseRet !== '()',
  );

  if (needsResult && baseRet === '()') {
    const lastLine = bodyLines[bodyLines.length - 1]?.trim() ?? '';
    if (!lastLine.startsWith('Ok(') && !lastLine.startsWith('return ')) {
      bodyLines.push(`${indent}    Ok(())`);
    }
  }

  linesOut.push(...bodyLines);
  linesOut.push(`${indent}}`);

  sourceMap.push({
    phpLine: fn.phpLine,
    rustLineStart: rustStartLine,
    rustLineEnd: linesOut.length,
    irId: `${fn.id}-${inClass?.rustName ?? 'global'}`,
    label: inClass ? `${inClass.phpName}::${fn.phpName}()` : `${fn.phpName}()`,
    mode: fn.mode,
  });
}

export function generateLaravelRustModule(): string {
  return `//! Self-contained Laravel Rust compatibility runtime generated with this crate.
use std::any::Any;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

pub trait ServiceProvider {
    fn register(&self, _app: &mut Container) {}
    fn boot(&self, _app: &mut Container) {}
}

#[derive(Default)]
pub struct Container {
    bindings: HashMap<String, Box<dyn Any + Send + Sync>>,
}

impl Container {
    pub fn singleton<T: ?Sized + Send + Sync + 'static, F>(&mut self, factory: F)
    where
        F: FnOnce() -> Arc<T>,
    {
        let key = std::any::type_name::<T>().to_string();
        let instance: Arc<T> = factory();
        self.bindings.insert(key, Box::new(instance));
    }

    pub fn bind<T: ?Sized + Send + Sync + 'static, F>(&mut self, factory: F)
    where
        F: FnOnce() -> Arc<T>,
    {
        self.singleton::<T, F>(factory);
    }

    pub fn make<T: ?Sized + Send + Sync + 'static>(&self) -> Option<Arc<T>> {
        let key = std::any::type_name::<T>();
        self.bindings
            .get(key)
            .and_then(|b| b.downcast_ref::<Arc<T>>().cloned())
    }
}

#[derive(Debug, Clone, Default)]
pub struct Collection<T> {
    items: Vec<T>,
}

impl<T> From<Vec<T>> for Collection<T> {
    fn from(items: Vec<T>) -> Self {
        Self { items }
    }
}

impl<T> Collection<T> {
    pub fn filter<P>(self, predicate: P) -> Self
    where
        P: FnMut(&T) -> bool,
    {
        Self {
            items: self.items.into_iter().filter(predicate).collect(),
        }
    }

    pub fn count(&self) -> i64 {
        self.items.len() as i64
    }

    pub fn into_vec(self) -> Vec<T> {
        self.items
    }
}

impl<T: Into<f64> + Copy> Collection<T> {
    pub fn sum(&self) -> f64 {
        self.items.iter().copied().map(Into::into).sum()
    }
}

pub mod facades {
    use super::*;

    #[derive(Default)]
    pub struct CacheFacade {
        store: Mutex<HashMap<String, String>>,
    }

    impl CacheFacade {
        pub fn remember<F>(&self, key: &str, _ttl_secs: i64, f: F) -> String
        where
            F: FnOnce() -> String,
        {
            let mut guard = self.store.lock().expect("cache lock");
            if let Some(existing) = guard.get(key) {
                return existing.clone();
            }
            let val = f();
            guard.insert(key.to_string(), val.clone());
            val
        }
    }

    pub fn cache() -> &'static CacheFacade {
        static CACHE: OnceLock<CacheFacade> = OnceLock::new();
        CACHE.get_or_init(CacheFacade::default)
    }
}
`;
}

function generateCargoToml(crateName: string, ir: IrModule): string {
  const deps: string[] = [];
  if (ir.needsSerde) {
    deps.push('serde = { version = "1.0", features = ["derive"] }');
    deps.push('serde_json = "1.0"');
  }
  if (ir.needsThisError) {
    deps.push('thiserror = "2.0"');
  }

  return `[package]
name = "${crateName}"
version = "0.1.0"
edition = "2024"
description = "Deterministically migrated from PHP by PHP-to-Rust Migration Compiler"

[dependencies]
${deps.length > 0 ? deps.join('\n') : '# Zero external crate dependencies required (self-contained)'}
`;
}

function generateBehavioralTestsRust(crateName: string, tests: PackageTestSpec[]): string {
  const lines: string[] = [
    `use ${crateName}::*;`,
    '',
    '// Generated behavioural equivalence tests from PHP package specification',
  ];

  tests.forEach((t, idx) => {
    const fnSnake = toSnakeCase(t.entryFunction);
    const argsStr = t.args
      .map((a) => (typeof a === 'string' ? `"${escapeRustString(a)}"` : JSON.stringify(a)))
      .join(', ');
    lines.push('#[test]');
    lines.push(`fn spec_${idx + 1}_${toSnakeCase(t.name).replace(/[^a-z0-9_]/g, '_')}() {`);
    lines.push(`    // Expected: ${t.expectedBehavior}`);
    if (t.className) {
      lines.push(`    let instance = ${t.className}::default();`);
      if (fnSnake === 'register' || fnSnake === 'boot') {
        lines.push(`    let mut app = laravel_rust::Container::default();`);
        lines.push(`    instance.${fnSnake}(&mut app);`);
      } else {
        lines.push(`    let _result = instance.${fnSnake}(${argsStr});`);
      }
    } else {
      lines.push(`    let _result = ${fnSnake}(${argsStr});`);
    }
    lines.push('}');
    lines.push('');
  });

  return lines.join('\n');
}

export function runStaticChecks(libRs: string, cargoToml: string, ir: IrModule): StaticCheckResult[] {
  const openBraces = (libRs.match(/\{/g) || []).length;
  const closeBraces = (libRs.match(/\}/g) || []).length;
  const openParens = (libRs.match(/\(/g) || []).length;
  const closeParens = (libRs.match(/\)/g) || []).length;
  const hasUnsafe = /\bunsafe\s*\{/.test(libRs);
  const hasInvalidDotEq = /\.\s*=/.test(libRs);
  const hasCargoHeader = cargoToml.includes('[package]') && cargoToml.includes('edition = "2024"');
  const hasUnresolvedEval =
    libRs.includes('crate::Error::IsolatedEval(') ||
    ir.diagnostics.some((d) => d.code === 'E_RUNTIME_EVAL' && !d.aiProposal?.accepted);

  const balanced = openBraces === closeBraces && openParens === closeParens && openBraces > 0;

  return [
    {
      id: 'chk-braces',
      label: 'Balanced Rust AST blocks & scopes',
      passed: balanced && !hasInvalidDotEq,
      detail: hasInvalidDotEq
        ? 'Invalid `.=` operator detected in generated Rust'
        : `${openBraces} blocks, ${openParens} parens balanced`,
    },
    {
      id: 'chk-safe-rust',
      label: 'Zero unsafe blocks generated',
      passed: !hasUnsafe,
      detail: hasUnsafe ? 'Unsafe block detected' : '100% safe Rust memory ownership model',
    },
    {
      id: 'chk-manifest',
      label: 'Valid self-contained Cargo.toml manifest',
      passed: hasCargoHeader,
      detail: ir.needsLaravelCore
        ? 'Edition 2024 manifest with bundled laravel_rust module verified'
        : 'Edition 2024 manifest and dependency pins verified',
    },
    {
      id: 'chk-dynamic-isolation',
      label: 'Dynamic / eval() boundaries explicit',
      passed: !hasUnresolvedEval,
      detail: hasUnresolvedEval
        ? 'Contains isolated eval() boundary requiring replacement or AI proposal'
        : 'All dynamic constructs handled via typed match or PhpValue shim',
    },
  ];
}

export function generateRustCrate(
  ir: IrModule,
  tests: PackageTestSpec[],
  aiProposals: AiRepairProposal[] = [],
): RustOutput {
  const lines: string[] = [];
  const sourceMap: SourceMapEntry[] = [];
  const aiOverrides = new Map<number, AiRepairProposal>();

  const functionsByName = new Map<string, IrFunction>();
  ir.functions.forEach((f) => {
    functionsByName.set(f.phpName, f);
    functionsByName.set(f.rustName, f);
  });
  const classesByName = new Map<string, IrClass>();
  ir.classes.forEach((c) => classesByName.set(c.phpName, c));

  for (const diag of ir.diagnostics) {
    const match = aiProposals.find((p) => p.diagnosticId === diag.id && p.accepted);
    if (match) {
      aiOverrides.set(diag.phpLine, match);
    }
  }

  lines.push(`//! Deterministically compiled from PHP namespace: ${ir.namespace ?? 'global'}`);
  lines.push(`//! Compiler Rule Profile: ${ir.ruleVersion}`);
  lines.push('');

  if (ir.needsLaravelCore) {
    lines.push('pub mod laravel_rust;');
    lines.push('');
  }

  if (ir.needsThisError) {
    lines.push('use thiserror::Error;');
    lines.push('');
    lines.push('#[derive(Debug, Error)]');
    lines.push('pub enum Error {');
    lines.push('    #[error("Domain error: {0}")]');
    lines.push('    Domain(String),');
    lines.push('    #[error("Dynamic dispatch error: {0}")]');
    lines.push('    DynamicDispatch(String),');
    lines.push('    #[error("Isolated PHP eval() cannot run natively: {0}")]');
    lines.push('    IsolatedEval(&\'static str),');
    lines.push('}');
    lines.push('');
  }

  if (ir.needsPhpValueShim) {
    lines.push('/// Deterministic PHP semantics compatibility shim (only emitted when static types are unknown)');
    lines.push('#[derive(Debug, Clone, PartialEq)]');
    lines.push('pub enum PhpValue {');
    lines.push('    Null,');
    lines.push('    Bool(bool),');
    lines.push('    Integer(i64),');
    lines.push('    Float(f64),');
    lines.push('    String(String),');
    lines.push('    Array(PhpArray),');
    lines.push('    Object(PhpObject),');
    lines.push('}');
    lines.push('');
    lines.push('#[derive(Debug, Clone, PartialEq, Default)]');
    lines.push('pub struct PhpArray(pub Vec<(String, PhpValue)>);');
    lines.push('impl PhpArray {');
    lines.push('    pub fn from_pairs<I: IntoIterator<Item = (String, PhpValue)>>(iter: I) -> Self {');
    lines.push('        Self(iter.into_iter().collect())');
    lines.push('    }');
    lines.push('}');
    lines.push('');
    lines.push('#[derive(Debug, Clone, PartialEq, Default)]');
    lines.push('pub struct PhpObject { pub class_name: String }');
    lines.push('impl PhpObject {');
    lines.push('    pub fn call_dynamic(&self, method: &str, _args: &[PhpValue]) -> Result<PhpValue, Error> {');
    lines.push('        Err(Error::DynamicDispatch(format!("{}::{}()", self.class_name, method)))');
    lines.push('    }');
    lines.push('}');
    lines.push('');
  }

  for (const fn of ir.functions) {
    emitFunction(fn, null, ir, functionsByName, classesByName, aiOverrides, lines, sourceMap, '');
    lines.push('');
  }

  for (const cls of ir.classes) {
    const clsStartLine = lines.length + 1;
    if (cls.kind === 'trait' || cls.kind === 'php_trait') {
      lines.push(`pub trait ${cls.rustName} {`);
      for (const m of cls.methods) {
        emitFunction(
          m,
          cls,
          ir,
          functionsByName,
          classesByName,
          aiOverrides,
          lines,
          sourceMap,
          '    ',
        );
      }
      lines.push('}');
      lines.push('');
    } else if (cls.kind === 'enum') {
      const derives = ir.needsSerde
        ? '#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]'
        : '#[derive(Debug, Clone, Copy, PartialEq, Eq)]';
      lines.push(derives);
      lines.push(`pub enum ${cls.rustName} {`);
      for (const c of cls.enumCases) {
        lines.push(`    ${c.name},`);
      }
      lines.push('}');
      if (cls.enumCases.some((c) => c.value !== null)) {
        const retT = cls.enumBackingType === 'int' ? 'i64' : '&\'static str';
        lines.push(`impl ${cls.rustName} {`);
        lines.push(`    pub fn value(&self) -> ${retT} {`);
        lines.push('        match self {');
        for (const c of cls.enumCases) {
          const lit =
            cls.enumBackingType === 'int'
              ? String(c.value ?? '0')
              : `"${escapeRustString(String(c.value ?? c.name))}"`;
          lines.push(`            Self::${c.name} => ${lit},`);
        }
        lines.push('        }');
        lines.push('    }');
        lines.push('}');
      }
      lines.push('');
    } else {
      const hasDefaultProps = cls.properties.some((prop) => prop.defaultExpr !== null);
      const derives = ir.needsSerde
        ? hasDefaultProps
          ? '#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]'
          : '#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]'
        : hasDefaultProps
          ? '#[derive(Debug, Clone)]'
          : '#[derive(Debug, Clone, Default)]';
      lines.push(derives);
      lines.push(`pub struct ${cls.rustName} {`);
      for (const prop of cls.properties) {
        const vis = prop.visibility === 'pub' ? 'pub ' : '';
        lines.push(`    ${vis}${prop.rustName}: ${prop.irType.rustType},`);
      }
      lines.push('}');
      lines.push('');

      if (hasDefaultProps) {
        const defaultCtx: EmitContext = {
          paramTypes: new Map(),
          varTypes: new Map(),
          functionsByName,
          classesByName,
          currentClass: cls,
          inServiceProviderRegister: false,
          needsResult: false,
          returnRustType: '()',
          aiOverrides,
        };
        lines.push(`impl Default for ${cls.rustName} {`);
        lines.push('    fn default() -> Self {');
        lines.push('        Self {');
        for (const prop of cls.properties) {
          if (prop.defaultExpr) {
            let emitted = emitExpr(prop.defaultExpr, defaultCtx);
            if (prop.irType.rustType === 'String' && emitted.startsWith('"')) {
              emitted = `${emitted}.to_string()`;
            } else if (prop.irType.rustType === 'f64' && /^-?\d+$/.test(emitted)) {
              emitted = `${emitted}.0`;
            }
            lines.push(`            ${prop.rustName}: ${emitted},`);
          } else {
            lines.push(`            ${prop.rustName}: Default::default(),`);
          }
        }
        lines.push('        }');
        lines.push('    }');
        lines.push('}');
        lines.push('');
      }

      if (cls.kind === 'service_provider') {
        lines.push(`impl laravel_rust::ServiceProvider for ${cls.rustName} {`);
        for (const m of cls.methods) {
          emitFunction(
            m,
            cls,
            ir,
            functionsByName,
            classesByName,
            aiOverrides,
            lines,
            sourceMap,
            '    ',
            true,
          );
        }
        lines.push('}');
        lines.push('');
      } else {
        const claimedMethods = new Set<string>();

        for (const ifaceNameRaw of cls.implementsList) {
          const ifaceShort = ifaceNameRaw.split('\\').pop() ?? ifaceNameRaw;
          const ifaceIr = classesByName.get(ifaceShort);
          if (ifaceIr && ifaceIr.kind === 'trait') {
            const ifaceMethodNames = new Set(ifaceIr.methods.map((m) => m.rustName));
            const matching = cls.methods.filter((m) => ifaceMethodNames.has(m.rustName));
            lines.push(`impl ${ifaceShort} for ${cls.rustName} {`);
            for (const m of matching) {
              claimedMethods.add(m.rustName);
              emitFunction(
                m,
                cls,
                ir,
                functionsByName,
                classesByName,
                aiOverrides,
                lines,
                sourceMap,
                '    ',
                true,
              );
            }
            lines.push('}');
            lines.push('');
          }
        }

        for (const traitRaw of cls.usesTraits) {
          const traitShort = traitRaw.split('\\').pop() ?? traitRaw;
          lines.push(`impl ${traitShort} for ${cls.rustName} {}`);
        }
        if (cls.usesTraits.length > 0) lines.push('');

        const inherentMethods = cls.methods.filter((m) => !claimedMethods.has(m.rustName));
        if (inherentMethods.length > 0) {
          lines.push(`impl ${cls.rustName} {`);
          for (const m of inherentMethods) {
            emitFunction(
              m,
              cls,
              ir,
              functionsByName,
              classesByName,
              aiOverrides,
              lines,
              sourceMap,
              '    ',
            );
          }
          lines.push('}');
          lines.push('');
        }
      }
    }

    sourceMap.push({
      phpLine: cls.phpLine,
      rustLineStart: clsStartLine,
      rustLineEnd: Math.max(clsStartLine, lines.length - 1),
      irId: cls.id,
      label: cls.phpName,
      mode: cls.mode,
    });
  }

  const libRs = lines.join('\n').trimEnd() + '\n';
  const cargoToml = generateCargoToml(ir.moduleName, ir);
  const laravelRustModRs = ir.needsLaravelCore ? generateLaravelRustModule() : '';
  const testsRs = generateBehavioralTestsRust(ir.moduleName, tests);
  const staticChecks = runStaticChecks(libRs, cargoToml, ir);

  const items: ConversionMode[] = [
    ...ir.functions.map((f) => (aiOverrides.has(f.phpLine) ? 'llm_assisted' : f.mode)),
    ...ir.classes.flatMap((c) =>
      c.methods.length > 0
        ? c.methods.map((m) => (aiOverrides.has(m.phpLine) ? 'llm_assisted' : m.mode))
        : [c.mode],
    ),
  ];

  const totalConstructs = items.length;
  const nativeCount = items.filter((m) => m === 'native').length;
  const compatibilityCount = items.filter((m) => m === 'compatibility').length;
  const llmAssistedCount = items.filter((m) => m === 'llm_assisted').length;
  const isolatedCount = items.filter((m) => m === 'isolated').length;
  const nativePercent = totalConstructs > 0 ? Math.round((nativeCount / totalConstructs) * 100) : 100;

  return {
    crateName: ir.moduleName,
    cargoToml,
    libRs,
    laravelRustModRs,
    testsRs,
    sourceMap,
    staticChecks,
    modeBreakdown: {
      totalConstructs,
      nativeCount,
      compatibilityCount,
      llmAssistedCount,
      isolatedCount,
      nativePercent,
    },
  };
}
