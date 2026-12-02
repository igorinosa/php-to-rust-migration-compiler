import { tokenizePhp } from './lexer';
import {
  PackageFile,
  PhpCatchClause,
  PhpClass,
  PhpExpr,
  PhpFunction,
  PhpParam,
  PhpParseError,
  PhpProgram,
  PhpProperty,
  PhpStmt,
  PhpSwitchCase,
  PhpToken,
} from './types';

function parseDocComment(doc: string | null): {
  paramTypes: Record<string, string>;
  returnType: string | null;
} {
  const paramTypes: Record<string, string> = {};
  let returnType: string | null = null;
  if (!doc) return { paramTypes, returnType };

  const lines = doc.split('\n');
  for (const raw of lines) {
    const paramMatch = raw.match(/@param\s+([^\s]+)\s+\$([a-zA-Z_][a-zA-Z0-9_]*)/);
    if (paramMatch) {
      paramTypes[paramMatch[2]] = paramMatch[1];
    }
    const retMatch = raw.match(/@return\s+([^\s*]+)/);
    if (retMatch) {
      returnType = retMatch[1];
    }
  }
  return { paramTypes, returnType };
}

function parseInterpolatedString(raw: string, line: number): PhpExpr {
  // Fast path: no unescaped '$'
  if (!raw.includes('$')) {
    return { kind: 'StringLiteral', value: raw, line };
  }

  const parts: PhpExpr[] = [];
  let buf = '';
  let i = 0;

  const flushText = () => {
    if (buf.length > 0) {
      parts.push({ kind: 'StringLiteral', value: buf, line });
      buf = '';
    }
  };

  while (i < raw.length) {
    if (raw[i] === '\\' && raw[i + 1] === '$') {
      buf += '$';
      i += 2;
      continue;
    }

    // {$expr}
    if (raw[i] === '{' && raw[i + 1] === '$') {
      let depth = 1;
      let j = i + 2;
      while (j < raw.length && depth > 0) {
        if (raw[j] === '{') depth++;
        else if (raw[j] === '}') depth--;
        j++;
      }
      if (depth === 0) {
        flushText();
        const innerCode = raw.slice(i + 1, j - 1);
        const subProg = parsePhp(`<?php return ${innerCode};`);
        const first = subProg.topStatements[0];
        if (first && first.kind === 'ReturnStmt' && first.expr) {
          parts.push({ ...first.expr, line });
        } else {
          parts.push({ kind: 'StringLiteral', value: raw.slice(i, j), line });
        }
        i = j;
        continue;
      }
    }

    // $var or $var->prop
    if (raw[i] === '$' && i + 1 < raw.length && /[a-zA-Z_]/.test(raw[i + 1])) {
      flushText();
      let end = i + 2;
      while (end < raw.length && /[a-zA-Z0-9_]/.test(raw[end])) {
        end++;
      }
      let expr: PhpExpr = { kind: 'Variable', name: raw.slice(i + 1, end), line };
      while (raw.startsWith('->', end) && /[a-zA-Z_]/.test(raw[end + 2] ?? '')) {
        let propEnd = end + 3;
        while (propEnd < raw.length && /[a-zA-Z0-9_]/.test(raw[propEnd])) {
          propEnd++;
        }
        expr = {
          kind: 'PropertyAccessExpr',
          object: expr,
          property: raw.slice(end + 2, propEnd),
          line,
        };
        end = propEnd;
      }
      parts.push(expr);
      i = end;
      continue;
    }

    buf += raw[i];
    i++;
  }

  flushText();

  if (parts.length === 0) {
    return { kind: 'StringLiteral', value: '', line };
  }
  if (parts.length === 1 && parts[0].kind === 'StringLiteral') {
    return parts[0];
  }
  return { kind: 'InterpolatedStringExpr', parts, line };
}

export function parsePhp(source: string): PhpProgram {
  const rawTokens = tokenizePhp(source);
  const tokens: PhpToken[] = [];
  let lastDoc: string | null = null;
  const docBeforeLine = new Map<number, string>();

  for (const tok of rawTokens) {
    if (tok.type === 'PHP_OPEN' || tok.type === 'COMMENT' || tok.type === 'ATTRIBUTE') {
      continue;
    }
    if (tok.type === 'DOC_COMMENT') {
      lastDoc = tok.value;
      continue;
    }
    if (lastDoc) {
      docBeforeLine.set(tok.line, lastDoc);
      lastDoc = null;
    }
    tokens.push(tok);
  }

  let pos = 0;
  const errors: PhpParseError[] = [];

  const peek = (offset = 0): PhpToken =>
    tokens[Math.min(pos + offset, tokens.length - 1)];

  const isAtEnd = (): boolean => peek().type === 'EOF';

  const advance = (): PhpToken => {
    const t = peek();
    if (!isAtEnd()) pos++;
    return t;
  };

  const matchValue = (val: string, caseInsensitive = false): boolean => {
    const t = peek();
    if (t.type === 'EOF') return false;
    const eq = caseInsensitive
      ? t.value.toLowerCase() === val.toLowerCase()
      : t.value === val;
    if (eq) {
      advance();
      return true;
    }
    return false;
  };

  const checkValue = (val: string, caseInsensitive = false): boolean => {
    const t = peek();
    if (t.type === 'EOF') return false;
    return caseInsensitive
      ? t.value.toLowerCase() === val.toLowerCase()
      : t.value === val;
  };

  const expectValue = (val: string, contextMsg: string): boolean => {
    if (matchValue(val)) return true;
    const t = peek();
    errors.push({
      message: `Expected '${val}' ${contextMsg}, found '${t.value || 'EOF'}'`,
      line: t.line,
      col: t.col,
    });
    return false;
  };

  const parseNameToken = (contextMsg: string): PhpToken => {
    const t = peek();
    if (t.type === 'IDENTIFIER' || t.type === 'KEYWORD') {
      return advance();
    }
    errors.push({
      message: `Expected identifier ${contextMsg}, found '${t.value || 'EOF'}'`,
      line: t.line,
      col: t.col,
    });
    return { type: 'IDENTIFIER', value: 'UnnamedSymbol', line: t.line, col: t.col };
  };

  const parseQualifiedName = (): string => {
    let name = '';
    while (!isAtEnd()) {
      const t = peek();
      if (t.type === 'IDENTIFIER' || t.type === 'KEYWORD' || t.value === '\\') {
        name += advance().value;
      } else {
        break;
      }
    }
    return name || 'Unknown';
  };

  const parseTypeAnnotation = (): string | null => {
    let typeStr = '';
    if (matchValue('?')) {
      typeStr += '?';
    }
    const readSingleType = (): string => {
      if (checkValue('array', true) || checkValue('void', true) || checkValue('self', true)) {
        return advance().value;
      }
      if (peek().type === 'IDENTIFIER' || peek().type === 'KEYWORD' || peek().value === '\\') {
        return parseQualifiedName();
      }
      return '';
    };
    const first = readSingleType();
    if (!first) return null;
    typeStr += first;
    while (matchValue('|') || matchValue('&')) {
      const sep = tokens[pos - 1].value;
      const next = readSingleType();
      if (next) typeStr += `${sep}${next}`;
    }
    return typeStr;
  };

  const parseParams = (): PhpParam[] => {
    const params: PhpParam[] = [];
    expectValue('(', 'for parameter list');
    while (!isAtEnd() && !checkValue(')')) {
      let promotedVisibility: 'public' | 'protected' | 'private' | null = null;
      let promotedReadonly = false;

      while (
        checkValue('public', true) ||
        checkValue('protected', true) ||
        checkValue('private', true) ||
        checkValue('readonly', true)
      ) {
        const mod = advance().value.toLowerCase();
        if (mod === 'public' || mod === 'protected' || mod === 'private') {
          promotedVisibility = mod;
        }
        if (mod === 'readonly') {
          promotedReadonly = true;
        }
      }

      let typeHint: string | null = null;
      if (peek().type !== 'VARIABLE') {
        typeHint = parseTypeAnnotation();
      }

      if (peek().type === 'VARIABLE') {
        const varTok = advance();
        let defaultValue: PhpExpr | null = null;
        if (matchValue('=')) {
          defaultValue = parseExpression();
        }
        params.push({
          name: varTok.value,
          typeHint,
          defaultValue,
          promotedVisibility,
          promotedReadonly,
          line: varTok.line,
        });
      } else {
        const bad = advance();
        errors.push({
          message: `Expected parameter variable, found '${bad.value}'`,
          line: bad.line,
          col: bad.col,
        });
      }

      if (!matchValue(',')) break;
    }
    expectValue(')', 'after parameter list');
    return params;
  };

  const skipUntilSemicolonOrBrace = (): string => {
    const parts: string[] = [];
    while (!isAtEnd() && !checkValue(';') && !checkValue('}')) {
      parts.push(advance().value);
    }
    matchValue(';');
    return parts.join(' ');
  };

  const parseBlock = (): PhpStmt[] => {
    const stmts: PhpStmt[] = [];
    if (!expectValue('{', 'to open block')) {
      return stmts;
    }
    while (!isAtEnd() && !checkValue('}')) {
      stmts.push(parseStatement());
    }
    expectValue('}', 'to close block');
    return stmts;
  };

  const isAssignOp = (): boolean =>
    checkValue('=') ||
    checkValue('+=') ||
    checkValue('-=') ||
    checkValue('*=') ||
    checkValue('/=') ||
    checkValue('%=') ||
    checkValue('**=') ||
    checkValue('.=') ||
    checkValue('??=');

  const parseSimpleExprOrAssign = (requireSemicolon: boolean): PhpStmt => {
    const startLine = peek().line;
    const expr = parseExpression();
    if (isAssignOp()) {
      const op = advance().value;
      const value = parseExpression();
      if (requireSemicolon) expectValue(';', 'after assignment');
      return { kind: 'AssignStmt', target: expr, op, value, line: startLine };
    }
    if (requireSemicolon) {
      if (!matchValue(';')) {
        if (!checkValue('}') && !isAtEnd()) {
          const cur = peek();
          errors.push({
            message: `Expected ';' after statement near '${cur.value}'`,
            line: cur.line,
            col: cur.col,
          });
          skipUntilSemicolonOrBrace();
        }
      }
    }
    return { kind: 'ExprStmt', expr, line: startLine };
  };

  const parseForHeaderExprList = (): PhpStmt[] => {
    const stmts: PhpStmt[] = [];
    if (checkValue(';') || checkValue(')')) return stmts;
    do {
      stmts.push(parseSimpleExprOrAssign(false));
    } while (matchValue(','));
    return stmts;
  };

  const parseStatement = (): PhpStmt => {
    if (checkValue('return', true)) {
      const line = advance().line;
      if (matchValue(';')) {
        return { kind: 'ReturnStmt', expr: null, line };
      }
      const expr = parseExpression();
      expectValue(';', 'after return expression');
      return { kind: 'ReturnStmt', expr, line };
    }

    if (checkValue('break', true)) {
      const line = advance().line;
      if (peek().type === 'NUMBER') advance();
      expectValue(';', 'after break');
      return { kind: 'BreakStmt', line };
    }

    if (checkValue('continue', true)) {
      const line = advance().line;
      if (peek().type === 'NUMBER') advance();
      expectValue(';', 'after continue');
      return { kind: 'ContinueStmt', line };
    }

    if (checkValue('if', true)) {
      const line = advance().line;
      expectValue('(', 'after if');
      const condition = parseExpression();
      expectValue(')', 'after if condition');
      const thenBranch = checkValue('{') ? parseBlock() : [parseStatement()];
      let elseBranch: PhpStmt[] = [];
      if (checkValue('elseif', true)) {
        const syntheticTok = { ...peek(), value: 'if' };
        tokens[pos] = syntheticTok;
        elseBranch = [parseStatement()];
      } else if (matchValue('else', true)) {
        elseBranch = checkValue('{') ? parseBlock() : [parseStatement()];
      }
      return { kind: 'IfStmt', condition, thenBranch, elseBranch, line };
    }

    if (checkValue('foreach', true)) {
      const line = advance().line;
      expectValue('(', 'after foreach');
      const iterable = parseExpression();
      expectValue('as', 'inside foreach');
      let keyVar: string | null = null;
      let valueVar = 'item';
      if (peek().type === 'VARIABLE') {
        const firstVar = advance().value;
        if (matchValue('=>')) {
          keyVar = firstVar;
          if (peek().type === 'VARIABLE') {
            valueVar = advance().value;
          }
        } else {
          valueVar = firstVar;
        }
      }
      expectValue(')', 'after foreach header');
      const body = checkValue('{') ? parseBlock() : [parseStatement()];
      return { kind: 'ForeachStmt', iterable, keyVar, valueVar, body, line };
    }

    if (checkValue('for', true)) {
      const line = advance().line;
      expectValue('(', 'after for');
      const init = parseForHeaderExprList();
      expectValue(';', 'after for initializer');
      const condition = checkValue(';') ? null : parseExpression();
      expectValue(';', 'after for condition');
      const step = parseForHeaderExprList();
      expectValue(')', 'after for step');
      const body = checkValue('{') ? parseBlock() : [parseStatement()];
      return { kind: 'ForStmt', init, condition, step, body, line };
    }

    if (checkValue('while', true)) {
      const line = advance().line;
      expectValue('(', 'after while');
      const condition = parseExpression();
      expectValue(')', 'after while condition');
      const body = checkValue('{') ? parseBlock() : [parseStatement()];
      return { kind: 'WhileStmt', condition, body, line };
    }

    if (checkValue('do', true)) {
      const line = advance().line;
      const body = parseBlock();
      expectValue('while', 'after do block');
      expectValue('(', 'after while');
      const condition = parseExpression();
      expectValue(')', 'after do-while condition');
      expectValue(';', 'after do-while');
      return { kind: 'DoWhileStmt', body, condition, line };
    }

    if (checkValue('switch', true)) {
      const line = advance().line;
      expectValue('(', 'after switch');
      const subject = parseExpression();
      expectValue(')', 'after switch subject');
      expectValue('{', 'to open switch');
      const cases: PhpSwitchCase[] = [];
      while (!isAtEnd() && !checkValue('}')) {
        let test: PhpExpr | null = null;
        if (matchValue('case', true)) {
          test = parseExpression();
          if (!matchValue(':')) matchValue(';');
        } else if (matchValue('default', true)) {
          test = null;
          if (!matchValue(':')) matchValue(';');
        } else {
          const bad = advance();
          errors.push({
            message: `Expected 'case' or 'default' in switch, found '${bad.value}'`,
            line: bad.line,
            col: bad.col,
          });
          continue;
        }
        const body: PhpStmt[] = [];
        while (
          !isAtEnd() &&
          !checkValue('}') &&
          !checkValue('case', true) &&
          !checkValue('default', true)
        ) {
          body.push(parseStatement());
        }
        cases.push({ test, body });
      }
      expectValue('}', 'to close switch');
      return { kind: 'SwitchStmt', subject, cases, line };
    }

    if (checkValue('throw', true)) {
      const line = advance().line;
      const expr = parseExpression();
      expectValue(';', 'after throw statement');
      return { kind: 'ThrowStmt', expr, line };
    }

    if (checkValue('try', true)) {
      const line = advance().line;
      const tryBody = parseBlock();
      const catches: PhpCatchClause[] = [];
      while (matchValue('catch', true)) {
        expectValue('(', 'after catch');
        const typeStr = parseTypeAnnotation() ?? 'Throwable';
        const types = typeStr.split('|').map((s) => s.trim()).filter(Boolean);
        let varName = 'e';
        if (peek().type === 'VARIABLE') {
          varName = advance().value;
        }
        expectValue(')', 'after catch header');
        const catchBody = parseBlock();
        catches.push({ types, varName, body: catchBody });
      }
      let finallyBody: PhpStmt[] = [];
      if (matchValue('finally', true)) {
        finallyBody = parseBlock();
      }
      const primaryCatch = catches[0];
      return {
        kind: 'TryCatchStmt',
        tryBody,
        catches,
        catchType: primaryCatch?.types[0] ?? 'Throwable',
        catchVar: primaryCatch?.varName ?? 'e',
        catchBody: primaryCatch?.body ?? [],
        finallyBody,
        line,
      };
    }

    if (checkValue('declare', true)) {
      const line = advance().line;
      const raw = skipUntilSemicolonOrBrace();
      return { kind: 'UnsupportedStmt', raw: `declare ${raw}`, reason: 'Runtime directive', line };
    }

    if (checkValue('use', true)) {
      const line = advance().line;
      const raw = skipUntilSemicolonOrBrace();
      return { kind: 'UnsupportedStmt', raw: `use ${raw}`, reason: 'Statement-level use import', line };
    }

    return parseSimpleExprOrAssign(true);
  };

  // --- Expressions (precedence climbing) ---
  const parseExpression = (): PhpExpr => parseTernary();

  const parseTernary = (): PhpExpr => {
    const cond = parseNullCoalesce();
    if (matchValue('?')) {
      // Support Elvis operator `$a ?: $b` as well as `$cond ? $a : $b`
      const whenTrue = checkValue(':') ? cond : parseExpression();
      expectValue(':', 'in ternary expression');
      const whenFalse = parseTernary();
      return { kind: 'TernaryExpr', condition: cond, whenTrue, whenFalse, line: cond.line };
    }
    return cond;
  };

  const parseNullCoalesce = (): PhpExpr => {
    let left = parseOr();
    while (matchValue('??')) {
      const right = parseNullCoalesce();
      left = { kind: 'BinaryExpr', op: '??', left, right, line: left.line };
    }
    return left;
  };

  const parseOr = (): PhpExpr => {
    let left = parseAnd();
    while (matchValue('||')) {
      const right = parseAnd();
      left = { kind: 'BinaryExpr', op: '||', left, right, line: left.line };
    }
    return left;
  };

  const parseAnd = (): PhpExpr => {
    let left = parseBitwiseOr();
    while (matchValue('&&')) {
      const right = parseBitwiseOr();
      left = { kind: 'BinaryExpr', op: '&&', left, right, line: left.line };
    }
    return left;
  };

  const parseBitwiseOr = (): PhpExpr => {
    let left = parseBitwiseXor();
    while (matchValue('|')) {
      const right = parseBitwiseXor();
      left = { kind: 'BinaryExpr', op: '|', left, right, line: left.line };
    }
    return left;
  };

  const parseBitwiseXor = (): PhpExpr => {
    let left = parseBitwiseAnd();
    while (matchValue('^')) {
      const right = parseBitwiseAnd();
      left = { kind: 'BinaryExpr', op: '^', left, right, line: left.line };
    }
    return left;
  };

  const parseBitwiseAnd = (): PhpExpr => {
    let left = parseEquality();
    while (matchValue('&')) {
      const right = parseEquality();
      left = { kind: 'BinaryExpr', op: '&', left, right, line: left.line };
    }
    return left;
  };

  const parseEquality = (): PhpExpr => {
    let left = parseComparison();
    while (
      checkValue('===') ||
      checkValue('!==') ||
      checkValue('==') ||
      checkValue('!=') ||
      checkValue('<=>')
    ) {
      const op = advance().value;
      const right = parseComparison();
      left = { kind: 'BinaryExpr', op, left, right, line: left.line };
    }
    return left;
  };

  const parseComparison = (): PhpExpr => {
    let left = parseShift();
    while (checkValue('<') || checkValue('<=') || checkValue('>') || checkValue('>=')) {
      const op = advance().value;
      const right = parseShift();
      left = { kind: 'BinaryExpr', op, left, right, line: left.line };
    }
    return left;
  };

  const parseShift = (): PhpExpr => {
    let left = parseAdditive();
    while (checkValue('<<') || checkValue('>>')) {
      const op = advance().value;
      const right = parseAdditive();
      left = { kind: 'BinaryExpr', op, left, right, line: left.line };
    }
    return left;
  };

  const parseAdditive = (): PhpExpr => {
    let left = parseMultiplicative();
    while (checkValue('+') || checkValue('-') || checkValue('.')) {
      const op = advance().value;
      const right = parseMultiplicative();
      left = { kind: 'BinaryExpr', op, left, right, line: left.line };
    }
    return left;
  };

  const parseMultiplicative = (): PhpExpr => {
    let left = parsePower();
    while (checkValue('*') || checkValue('/') || checkValue('%')) {
      const op = advance().value;
      const right = parsePower();
      left = { kind: 'BinaryExpr', op, left, right, line: left.line };
    }
    return left;
  };

  const parsePower = (): PhpExpr => {
    const left = parseUnary();
    if (matchValue('**')) {
      const right = parsePower(); // right-associative
      return { kind: 'BinaryExpr', op: '**', left, right, line: left.line };
    }
    return left;
  };

  const parseUnary = (): PhpExpr => {
    if (
      checkValue('!') ||
      checkValue('-') ||
      checkValue('+') ||
      checkValue('~') ||
      checkValue('++') ||
      checkValue('--')
    ) {
      const opTok = advance();
      const expr = parseUnary();
      return { kind: 'UnaryExpr', op: opTok.value, expr, isPostfix: false, line: opTok.line };
    }
    return parsePostfix();
  };

  const parseArgs = (): PhpExpr[] => {
    const args: PhpExpr[] = [];
    expectValue('(', 'for argument list');
    while (!isAtEnd() && !checkValue(')')) {
      if (peek().type === 'IDENTIFIER' && peek(1).value === ':') {
        advance();
        advance();
      }
      args.push(parseExpression());
      if (!matchValue(',')) break;
    }
    expectValue(')', 'after argument list');
    return args;
  };

  const parsePostfix = (): PhpExpr => {
    let expr = parsePrimary();
    while (!isAtEnd()) {
      if (checkValue('->') || checkValue('?->')) {
        const opTok = advance();
        const isNullSafe = opTok.value === '?->';
        const line = opTok.line;

        if (matchValue('{')) {
          const inner = parseExpression();
          expectValue('}', 'after dynamic member expression');
          const dynVar = inner.kind === 'Variable' ? inner.name : 'dynamic_expr';
          if (checkValue('(')) {
            const args = parseArgs();
            expr = {
              kind: 'MethodCallExpr',
              object: expr,
              method: dynVar,
              isDynamicMethod: true,
              isNullSafe,
              dynamicMethodVar: dynVar,
              args,
              line,
            };
          } else {
            expr = {
              kind: 'PropertyAccessExpr',
              object: expr,
              property: `{${dynVar}}`,
              isNullSafe,
              line,
            };
          }
          continue;
        }

        const memberTok = advance();
        const memberName = memberTok.value;
        if (checkValue('(')) {
          const args = parseArgs();
          expr = {
            kind: 'MethodCallExpr',
            object: expr,
            method: memberName,
            isDynamicMethod: false,
            isNullSafe,
            args,
            line,
          };
        } else {
          expr = {
            kind: 'PropertyAccessExpr',
            object: expr,
            property: memberName,
            isNullSafe,
            line,
          };
        }
        continue;
      }

      if (matchValue('[')) {
        const index = checkValue(']') ? null : parseExpression();
        expectValue(']', 'after array index');
        expr = { kind: 'IndexExpr', array: expr, index, line: expr.line };
        continue;
      }

      if (checkValue('++') || checkValue('--')) {
        const opTok = advance();
        expr = {
          kind: 'UnaryExpr',
          op: opTok.value,
          expr,
          isPostfix: true,
          line: opTok.line,
        };
        continue;
      }

      break;
    }
    return expr;
  };

  const parseArrayEntries = (closing: string): { key: PhpExpr | null; value: PhpExpr }[] => {
    const entries: { key: PhpExpr | null; value: PhpExpr }[] = [];
    while (!isAtEnd() && !checkValue(closing)) {
      const first = parseExpression();
      if (matchValue('=>')) {
        const val = parseExpression();
        entries.push({ key: first, value: val });
      } else {
        entries.push({ key: null, value: first });
      }
      if (!matchValue(',')) break;
    }
    expectValue(closing, 'to close array');
    return entries;
  };

  const parsePrimary = (): PhpExpr => {
    const t = peek();

    if (t.type === 'NUMBER') {
      advance();
      const isFloat = t.value.includes('.') || /[eE]/.test(t.value);
      return { kind: 'NumberLiteral', value: Number(t.value), isFloat, line: t.line };
    }

    if (t.type === 'STRING') {
      advance();
      if (t.quote === '"' || t.quote === '<<<') {
        return parseInterpolatedString(t.value, t.line);
      }
      return { kind: 'StringLiteral', value: t.value, line: t.line };
    }

    if (checkValue('true', true)) {
      advance();
      return { kind: 'BoolLiteral', value: true, line: t.line };
    }
    if (checkValue('false', true)) {
      advance();
      return { kind: 'BoolLiteral', value: false, line: t.line };
    }
    if (checkValue('null', true)) {
      advance();
      return { kind: 'NullLiteral', line: t.line };
    }

    if (checkValue('eval', true)) {
      const line = advance().line;
      expectValue('(', 'after eval');
      const codeExpr = parseExpression();
      expectValue(')', 'after eval argument');
      return { kind: 'EvalExpr', codeExpr, line };
    }

    if (checkValue('match', true)) {
      const line = advance().line;
      expectValue('(', 'after match');
      const subject = parseExpression();
      expectValue(')', 'after match subject');
      expectValue('{', 'to open match arms');
      const arms: { patterns: PhpExpr[]; isDefault: boolean; body: PhpExpr }[] = [];
      while (!isAtEnd() && !checkValue('}')) {
        let isDefault = false;
        const patterns: PhpExpr[] = [];
        if (matchValue('default', true)) {
          isDefault = true;
        } else {
          do {
            patterns.push(parseExpression());
          } while (matchValue(','));
        }
        expectValue('=>', 'after match arm pattern');
        const body = parseExpression();
        arms.push({ patterns, isDefault, body });
        if (!matchValue(',')) {
          if (!checkValue('}')) {
            expectValue(',', 'between match arms');
          }
          break;
        }
      }
      expectValue('}', 'to close match');
      return { kind: 'MatchExpr', subject, arms, line };
    }

    if (checkValue('fn', true)) {
      const line = advance().line;
      const params = parseParams();
      if (matchValue(':')) parseTypeAnnotation();
      expectValue('=>', 'in arrow function');
      const bodyExpr = parseExpression();
      return {
        kind: 'ClosureExpr',
        params,
        body: [{ kind: 'ReturnStmt', expr: bodyExpr, line }],
        line,
      };
    }

    if (checkValue('function', true)) {
      const line = advance().line;
      const params = parseParams();
      if (matchValue('use', true)) {
        expectValue('(', 'in closure use');
        while (!isAtEnd() && !checkValue(')')) advance();
        expectValue(')', 'after closure use');
      }
      if (matchValue(':')) parseTypeAnnotation();
      const body = parseBlock();
      return { kind: 'ClosureExpr', params, body, line };
    }

    if (checkValue('new', true)) {
      const line = advance().line;
      const className = parseQualifiedName();
      const args = checkValue('(') ? parseArgs() : [];
      return { kind: 'NewExpr', className, args, line };
    }

    if (matchValue('[')) {
      const entries = parseArrayEntries(']');
      return { kind: 'ArrayLiteral', entries, line: t.line };
    }

    if (checkValue('array', true) && peek(1).value === '(') {
      const line = advance().line;
      advance();
      const entries = parseArrayEntries(')');
      return { kind: 'ArrayLiteral', entries, line };
    }

    if (matchValue('(')) {
      const inner = parseExpression();
      expectValue(')', 'to close grouped expression');
      return inner;
    }

    if (t.type === 'VARIABLE') {
      advance();
      return { kind: 'Variable', name: t.value, line: t.line };
    }

    if (t.type === 'IDENTIFIER' || t.type === 'KEYWORD' || t.value === '\\') {
      const startLine = t.line;
      const name = parseQualifiedName();
      if (matchValue('::')) {
        const memberTok = parseNameToken('after ::');
        const member = memberTok.value;
        if (checkValue('(')) {
          const args = parseArgs();
          return { kind: 'StaticCallExpr', className: name, method: member, args, line: startLine };
        }
        return { kind: 'ClassConstExpr', className: name, constName: member, line: startLine };
      }
      if (checkValue('(')) {
        const args = parseArgs();
        return { kind: 'CallExpr', callee: name, args, line: startLine };
      }
      return { kind: 'UnknownExpr', raw: name, line: startLine };
    }

    const bad = advance();
    errors.push({
      message: `Unexpected token '${bad.value}' in expression`,
      line: bad.line,
      col: bad.col,
    });
    return { kind: 'UnknownExpr', raw: bad.value, line: bad.line };
  };

  const parseFunctionDecl = (
    visibility: 'public' | 'protected' | 'private' = 'public',
    isStatic = false,
    docComment: string | null = null,
  ): PhpFunction => {
    const fnTok = advance(); // 'function'
    const nameTok = parseNameToken('for function name');
    const params = parseParams();
    let returnType: string | null = null;
    if (matchValue(':')) {
      returnType = parseTypeAnnotation();
    }
    const { paramTypes: docParamTypes, returnType: docReturnType } = parseDocComment(docComment);
    let body: PhpStmt[] = [];
    if (matchValue(';')) {
      body = [];
    } else {
      body = parseBlock();
    }
    const endLine = tokens[Math.max(0, pos - 1)]?.line ?? fnTok.line;
    return {
      kind: 'FunctionDecl',
      name: nameTok.value,
      visibility,
      isStatic,
      params,
      returnType,
      docReturnType,
      docParamTypes,
      body,
      line: fnTok.line,
      endLine,
    };
  };

  const parseClassLike = (
    kind: 'ClassDecl' | 'InterfaceDecl' | 'TraitDecl' | 'EnumDecl',
  ): PhpClass => {
    const startTok = advance();
    const nameTok = parseNameToken(`for ${kind}`);
    const name = nameTok.value;
    let enumBackingType: string | null = null;
    let extendsName: string | null = null;
    const implementsList: string[] = [];
    const usesTraits: string[] = [];
    const enumCases: { name: string; value: string | null; line: number }[] = [];
    const constants: { name: string; value: PhpExpr; line: number }[] = [];
    const properties: PhpProperty[] = [];
    const methods: PhpFunction[] = [];

    if (kind === 'EnumDecl' && matchValue(':')) {
      enumBackingType = parseTypeAnnotation();
    }
    if (matchValue('extends', true)) {
      extendsName = parseQualifiedName();
    }
    if (matchValue('implements', true)) {
      do {
        implementsList.push(parseQualifiedName());
      } while (matchValue(','));
    }

    expectValue('{', `to open ${name}`);
    while (!isAtEnd() && !checkValue('}')) {
      const memberStartLine = peek().line;
      const memberDoc = docBeforeLine.get(memberStartLine) ?? null;

      if (matchValue('use', true)) {
        do {
          usesTraits.push(parseQualifiedName());
        } while (matchValue(','));
        // Skip optional trait conflict resolution `{ A::foo insteadof B; }`
        if (checkValue('{')) {
          let depth = 0;
          do {
            if (checkValue('{')) depth++;
            else if (checkValue('}')) depth--;
            advance();
          } while (!isAtEnd() && depth > 0);
        } else {
          matchValue(';');
        }
        continue;
      }

      if (matchValue('case', true)) {
        const caseTok = parseNameToken('for enum case');
        let val: string | null = null;
        if (matchValue('=')) {
          const valTok = advance();
          val = valTok.value;
        }
        matchValue(';');
        enumCases.push({ name: caseTok.value, value: val, line: caseTok.line });
        continue;
      }

      let visibility: 'public' | 'protected' | 'private' = 'public';
      let isStatic = false;
      let isReadonly = false;

      while (
        checkValue('public', true) ||
        checkValue('protected', true) ||
        checkValue('private', true) ||
        checkValue('static', true) ||
        checkValue('readonly', true) ||
        checkValue('abstract', true) ||
        checkValue('final', true)
      ) {
        const mod = advance().value.toLowerCase();
        if (mod === 'public' || mod === 'protected' || mod === 'private') visibility = mod;
        if (mod === 'static') isStatic = true;
        if (mod === 'readonly') isReadonly = true;
      }

      if (matchValue('const', true)) {
        const cNameTok = parseNameToken('for class constant');
        let cVal: PhpExpr = { kind: 'NullLiteral', line: cNameTok.line };
        if (matchValue('=')) {
          cVal = parseExpression();
        }
        matchValue(';');
        constants.push({ name: cNameTok.value, value: cVal, line: cNameTok.line });
        continue;
      }

      if (checkValue('function', true)) {
        const fnDecl = parseFunctionDecl(visibility, isStatic, memberDoc);
        if (fnDecl.name === '__construct') {
          for (const p of fnDecl.params) {
            if (p.promotedVisibility) {
              properties.push({
                name: p.name,
                visibility: p.promotedVisibility,
                isStatic: false,
                isReadonly: Boolean(p.promotedReadonly),
                typeHint: p.typeHint,
                defaultValue: p.defaultValue ?? null,
                line: p.line,
              });
            }
          }
        }
        methods.push(fnDecl);
        continue;
      }

      let typeHint: string | null = null;
      if (peek().type !== 'VARIABLE') {
        typeHint = parseTypeAnnotation();
      }
      if (peek().type === 'VARIABLE') {
        const varTok = advance();
        let defaultValue: PhpExpr | null = null;
        if (matchValue('=')) {
          defaultValue = parseExpression();
        }
        expectValue(';', 'after property declaration');
        properties.push({
          name: varTok.value,
          visibility,
          isStatic,
          isReadonly,
          typeHint,
          defaultValue,
          line: varTok.line,
        });
        continue;
      }

      advance();
    }
    expectValue('}', `to close ${name}`);
    const endLine = tokens[Math.max(0, pos - 1)]?.line ?? startTok.line;

    return {
      kind,
      name,
      extendsName,
      implementsList,
      usesTraits,
      enumBackingType,
      enumCases,
      constants,
      properties,
      methods,
      line: startTok.line,
      endLine,
    };
  };

  let namespace: string | null = null;
  const uses: string[] = [];
  const classes: PhpClass[] = [];
  const functions: PhpFunction[] = [];
  const topStatements: PhpStmt[] = [];

  while (!isAtEnd()) {
    const startLine = peek().line;
    const doc = docBeforeLine.get(startLine) ?? null;

    if (matchValue('namespace', true)) {
      namespace = parseQualifiedName();
      if (checkValue('{')) {
        // Braced namespace block
        advance();
      } else {
        matchValue(';');
      }
      continue;
    }

    if (matchValue('use', true)) {
      const imp = parseQualifiedName();
      if (matchValue('as', true)) {
        const alias = advance().value;
        uses.push(`${imp} as ${alias}`);
      } else {
        uses.push(imp);
      }
      matchValue(';');
      continue;
    }

    if (matchValue('declare', true)) {
      skipUntilSemicolonOrBrace();
      continue;
    }

    if (checkValue('abstract', true) || checkValue('final', true) || checkValue('readonly', true)) {
      advance();
    }

    if (checkValue('class', true)) {
      classes.push(parseClassLike('ClassDecl'));
      continue;
    }
    if (checkValue('interface', true)) {
      classes.push(parseClassLike('InterfaceDecl'));
      continue;
    }
    if (checkValue('trait', true)) {
      classes.push(parseClassLike('TraitDecl'));
      continue;
    }
    if (checkValue('enum', true)) {
      classes.push(parseClassLike('EnumDecl'));
      continue;
    }
    if (checkValue('function', true)) {
      functions.push(parseFunctionDecl('public', false, doc));
      continue;
    }
    if (checkValue('}')) {
      // Closing braced namespace
      advance();
      continue;
    }

    topStatements.push(parseStatement());
  }

  return { namespace, uses, classes, functions, topStatements, errors };
}

export function parsePhpFiles(files: PackageFile[]): PhpProgram {
  if (files.length === 0) {
    return parsePhp('');
  }
  if (files.length === 1) {
    return parsePhp(files[0].content);
  }

  const merged: PhpProgram = {
    namespace: null,
    uses: [],
    classes: [],
    functions: [],
    topStatements: [],
    errors: [],
  };

  for (const file of files) {
    const parsed = parsePhp(file.content);
    if (!merged.namespace && parsed.namespace) {
      merged.namespace = parsed.namespace;
    }
    merged.uses.push(...parsed.uses);
    merged.classes.push(...parsed.classes);
    merged.functions.push(...parsed.functions);
    merged.topStatements.push(...parsed.topStatements);
    for (const err of parsed.errors) {
      merged.errors.push({
        ...err,
        message: `${file.path}: ${err.message}`,
      });
    }
  }

  return merged;
}
