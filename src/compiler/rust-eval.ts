// Lightweight deterministic parser & evaluator for the generated Rust subset (`src/lib.rs`).
// Executes the actual generated Rust source so Stage 7 differential verification catches codegen defects.

interface RustToken {
  type: 'IDENT' | 'NUMBER' | 'STRING' | 'OP' | 'PUNCT' | 'EOF';
  value: string;
  line: number;
}

class RustErrSignal {
  constructor(public readonly message: string) {}
}

class RustReturnSignal {
  constructor(public readonly value: unknown) {}
}

class RustBreakSignal {}
class RustContinueSignal {}

interface RustFnDef {
  name: string;
  params: string[];
  takesSelf: boolean;
  takesMutSelf: boolean;
  takesApp: boolean;
  returnsResult: boolean;
  bodyTokens: RustToken[];
}

interface RustStructDef {
  name: string;
  fields: { name: string; defaultVal: unknown }[];
}

interface RustProgram {
  functions: Map<string, RustFnDef>;
  structs: Map<string, RustStructDef>;
  methods: Map<string, Map<string, RustFnDef>>; // Type -> method -> def
  traits: Map<string, Map<string, RustFnDef>>; // Trait -> method -> def
  traitImpls: Map<string, string[]>; // Struct -> Trait[]
  enums: Map<string, Map<string, string | number>>;
}

const RUST_MULTI_OPS = [
  '::<>',
  '::<',
  '===',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '=>',
  '->',
  '::',
  '<<',
  '>>',
];

function tokenizeRust(src: string): RustToken[] {
  const tokens: RustToken[] = [];
  let i = 0;
  let line = 1;
  const len = src.length;

  while (i < len) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    // Line comments
    if (src.startsWith('//', i)) {
      while (i < len && src[i] !== '\n') i++;
      continue;
    }
    // Block comments
    if (src.startsWith('/*', i)) {
      i += 2;
      while (i < len && !src.startsWith('*/', i)) {
        if (src[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    // Attributes #[...]
    if (ch === '#' && src[i + 1] === '[') {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (src[i] === '[') depth++;
        else if (src[i] === ']') depth--;
        else if (src[i] === '\n') line++;
        i++;
      }
      continue;
    }
    // String literals "..."
    if (ch === '"') {
      let val = '';
      i++;
      while (i < len && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < len) {
          const esc = src[i + 1];
          val += esc === 'n' ? '\n' : esc === 'r' ? '\r' : esc === 't' ? '\t' : esc;
          i += 2;
        } else {
          if (src[i] === '\n') line++;
          val += src[i++];
        }
      }
      if (src[i] === '"') i++;
      tokens.push({ type: 'STRING', value: val, line });
      continue;
    }
    // Char / lifetime `'static` or `'a`
    if (ch === '\'') {
      i++;
      let name = '\'';
      while (i < len && /[a-zA-Z0-9_]/.test(src[i])) name += src[i++];
      if (src[i] === '\'') i++;
      tokens.push({ type: 'IDENT', value: name, line });
      continue;
    }
    // Numbers (including 10_f64)
    if (/[0-9]/.test(ch)) {
      let num = '';
      while (i < len && (/[0-9_]/.test(src[i]) || (src[i] === '.' && /[0-9]/.test(src[i + 1] ?? '')))) {
        if (src[i] !== '_') num += src[i];
        i++;
      }
      // Strip optional Rust numeric type suffix like _f64, f64, i64, i32, usize
      if (i < len && /[a-zA-Z]/.test(src[i])) {
        while (i < len && /[a-zA-Z0-9_]/.test(src[i])) i++;
      }
      tokens.push({ type: 'NUMBER', value: num, line });
      continue;
    }
    // Identifiers & keywords
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = '';
      while (i < len && /[a-zA-Z0-9_]/.test(src[i])) ident += src[i++];
      tokens.push({ type: 'IDENT', value: ident, line });
      continue;
    }
    // Multi-char operators
    const multi = RUST_MULTI_OPS.find((op) => src.startsWith(op, i));
    if (multi) {
      tokens.push({ type: 'OP', value: multi, line });
      i += multi.length;
      continue;
    }
    // Single-char operators
    if ('+-*/%=<>!&|^~.?'.includes(ch)) {
      tokens.push({ type: 'OP', value: ch, line });
      i++;
      continue;
    }
    tokens.push({ type: 'PUNCT', value: ch, line });
    i++;
  }
  tokens.push({ type: 'EOF', value: '', line });
  return tokens;
}

function collectBalanced(tokens: RustToken[], openIdx: number, openCh: string, closeCh: string): {
  inner: RustToken[];
  endIdx: number;
} {
  let depth = 0;
  let i = openIdx;
  const inner: RustToken[] = [];
  while (i < tokens.length && tokens[i].type !== 'EOF') {
    const val = tokens[i].value;
    if (val === openCh) {
      if (depth > 0) inner.push(tokens[i]);
      depth++;
    } else if (val === closeCh) {
      depth--;
      if (depth === 0) {
        return { inner, endIdx: i };
      }
      inner.push(tokens[i]);
    } else {
      inner.push(tokens[i]);
    }
    i++;
  }
  return { inner, endIdx: i - 1 };
}

function parseFnDef(tokens: RustToken[], fnIdx: number): { def: RustFnDef; nextIdx: number } {
  const name = tokens[fnIdx + 1]?.value ?? 'anonymous';
  const parenOpen = tokens.findIndex((t, idx) => idx > fnIdx && t.value === '(');
  const { inner: paramToks, endIdx: parenClose } = collectBalanced(tokens, parenOpen, '(', ')');

  const params: string[] = [];
  let takesSelf = false;
  let takesMutSelf = false;
  let takesApp = false;

  // Split paramToks by top-level comma
  const paramGroups: RustToken[][] = [];
  let curGroup: RustToken[] = [];
  let angleDepth = 0;
  for (const pt of paramToks) {
    if (pt.value === '<') angleDepth++;
    if (pt.value === '>') angleDepth = Math.max(0, angleDepth - 1);
    if (pt.value === ',' && angleDepth === 0) {
      paramGroups.push(curGroup);
      curGroup = [];
    } else {
      curGroup.push(pt);
    }
  }
  if (curGroup.length > 0) paramGroups.push(curGroup);

  for (const grp of paramGroups) {
    const str = grp.map((g) => g.value).join(' ');
    if (str.includes('self')) {
      takesSelf = true;
      if (str.includes('mut')) takesMutSelf = true;
      continue;
    }
    const colonIdx = grp.findIndex((g) => g.value === ':');
    const pName = colonIdx > 0 ? grp[colonIdx - 1].value : grp[0]?.value;
    if (pName === 'app' && str.includes('Container')) {
      takesApp = true;
    } else if (pName) {
      params.push(pName);
    }
  }

  let i = parenClose + 1;
  let returnsResult = false;
  while (i < tokens.length && tokens[i].value !== '{' && tokens[i].value !== ';') {
    if (tokens[i].value === 'Result') returnsResult = true;
    i++;
  }

  if (tokens[i]?.value === ';') {
    return {
      def: { name, params, takesSelf, takesMutSelf, takesApp, returnsResult, bodyTokens: [] },
      nextIdx: i + 1,
    };
  }

  const { inner: bodyTokens, endIdx: braceClose } = collectBalanced(tokens, i, '{', '}');
  return {
    def: { name, params, takesSelf, takesMutSelf, takesApp, returnsResult, bodyTokens },
    nextIdx: braceClose + 1,
  };
}

function parseRustProgram(libRs: string): RustProgram {
  const tokens = tokenizeRust(libRs);
  const prog: RustProgram = {
    functions: new Map(),
    structs: new Map(),
    methods: new Map(),
    traits: new Map(),
    traitImpls: new Map(),
    enums: new Map(),
  };

  let i = 0;
  while (i < tokens.length && tokens[i].type !== 'EOF') {
    const tok = tokens[i];
    if (tok.value === 'pub' && tokens[i + 1]?.value === 'mod') {
      while (i < tokens.length && tokens[i].value !== ';') i++;
      i++;
      continue;
    }
    if (tok.value === 'use') {
      while (i < tokens.length && tokens[i].value !== ';') i++;
      i++;
      continue;
    }
    if ((tok.value === 'pub' && tokens[i + 1]?.value === 'fn') || tok.value === 'fn') {
      const fnIdx = tok.value === 'pub' ? i + 1 : i;
      const { def, nextIdx } = parseFnDef(tokens, fnIdx);
      prog.functions.set(def.name, def);
      i = nextIdx;
      continue;
    }
    if (tok.value === 'pub' && tokens[i + 1]?.value === 'struct') {
      const name = tokens[i + 2]?.value ?? 'Struct';
      if (tokens[i + 3]?.value === '{') {
        const { inner, endIdx } = collectBalanced(tokens, i + 3, '{', '}');
        const fields: { name: string; defaultVal: unknown }[] = [];
        let fIdx = 0;
        while (fIdx < inner.length) {
          if (inner[fIdx].value === 'pub') fIdx++;
          const fName = inner[fIdx]?.value;
          const colon = inner[fIdx + 1]?.value;
          if (fName && colon === ':') {
            let typeToks = '';
            fIdx += 2;
            while (fIdx < inner.length && inner[fIdx].value !== ',') {
              typeToks += inner[fIdx].value;
              fIdx++;
            }
            const defaultVal =
              typeToks === 'f64' || typeToks === 'i64'
                ? 0
                : typeToks === 'bool'
                  ? false
                  : typeToks === 'String'
                    ? ''
                    : null;
            fields.push({ name: fName, defaultVal });
          }
          fIdx++;
        }
        if (!['PhpArray', 'PhpObject'].includes(name)) {
          prog.structs.set(name, { name, fields });
        }
        i = endIdx + 1;
        continue;
      }
      while (i < tokens.length && tokens[i].value !== ';') i++;
      i++;
      continue;
    }
    if (tok.value === 'pub' && tokens[i + 1]?.value === 'trait') {
      const traitName = tokens[i + 2]?.value ?? 'Trait';
      const braceOpen = tokens.findIndex((t, idx) => idx > i && t.value === '{');
      const { inner, endIdx } = collectBalanced(tokens, braceOpen, '{', '}');
      const map = new Map<string, RustFnDef>();
      let k = 0;
      while (k < inner.length) {
        if (inner[k].value === 'fn') {
          const { def, nextIdx } = parseFnDef(inner, k);
          map.set(def.name, def);
          k = nextIdx;
        } else {
          k++;
        }
      }
      prog.traits.set(traitName, map);
      i = endIdx + 1;
      continue;
    }
    if (tok.value === 'pub' && tokens[i + 1]?.value === 'enum') {
      const enumName = tokens[i + 2]?.value ?? 'Enum';
      const braceOpen = tokens.findIndex((t, idx) => idx > i && t.value === '{');
      const { endIdx } = collectBalanced(tokens, braceOpen, '{', '}');
      if (!['Error', 'PhpValue'].includes(enumName)) {
        prog.enums.set(enumName, new Map());
      }
      i = endIdx + 1;
      continue;
    }
    if (tok.value === 'impl') {
      let j = i + 1;
      const header: string[] = [];
      while (j < tokens.length && tokens[j].value !== '{') {
        header.push(tokens[j].value);
        j++;
      }
      const { inner, endIdx } = collectBalanced(tokens, j, '{', '}');
      const forIdx = header.indexOf('for');
      const targetName = forIdx >= 0 ? header[forIdx + 1] : header[0];
      const traitName = forIdx >= 0 ? header.slice(0, forIdx).join('') : null;

      if (targetName && !['PhpArray', 'PhpObject'].includes(targetName)) {
        if (traitName) {
          const shortTrait = traitName.split('::').pop() ?? traitName;
          const existingTraits = prog.traitImpls.get(targetName) ?? [];
          existingTraits.push(shortTrait);
          prog.traitImpls.set(targetName, existingTraits);
        }
        const mMap = prog.methods.get(targetName) ?? new Map<string, RustFnDef>();
        let k = 0;
        while (k < inner.length) {
          if (inner[k].value === 'fn' || (inner[k].value === 'pub' && inner[k + 1]?.value === 'fn')) {
            const fnIdx = inner[k].value === 'pub' ? k + 1 : k;
            const { def, nextIdx } = parseFnDef(inner, fnIdx);
            mMap.set(def.name, def);
            k = nextIdx;
          } else {
            k++;
          }
        }
        prog.methods.set(targetName, mMap);
      }
      i = endIdx + 1;
      continue;
    }
    i++;
  }

  return prog;
}

interface RustEnv {
  vars: Map<string, unknown>;
  selfObj: Record<string, unknown> | null;
  currentStructName?: string;
  singletons: { abstract: string; concrete: string }[];
  program: RustProgram;
}

function formatRustStr(template: string, args: unknown[]): string {
  let idx = 0;
  return template
    .replace(/\{\}/g, () => {
      const v = args[idx++];
      return v === null || v === undefined ? '' : String(v);
    })
    .replace(/\{\{/g, '{')
    .replace(/\}\}/g, '}');
}

function evalRustTokens(tokens: RustToken[], env: RustEnv, implicitTail: boolean): unknown {
  let pos = 0;
  const peek = (offset = 0): RustToken =>
    tokens[Math.min(pos + offset, tokens.length - 1)] ?? { type: 'EOF', value: '', line: 0 };
  const isAtEnd = () => pos >= tokens.length || peek().type === 'EOF';
  const advance = () => {
    const t = peek();
    if (pos < tokens.length) pos++;
    return t;
  };
  const match = (val: string) => {
    if (!isAtEnd() && peek().value === val) {
      advance();
      return true;
    }
    return false;
  };
  const check = (val: string) => !isAtEnd() && peek().value === val;

  const parseBalancedBlock = (): RustToken[] => {
    if (!match('{')) return [];
    let depth = 1;
    const body: RustToken[] = [];
    while (!isAtEnd() && depth > 0) {
      const t = advance();
      if (t.value === '{') depth++;
      else if (t.value === '}') {
        depth--;
        if (depth === 0) break;
      }
      body.push(t);
    }
    return body;
  };

  const evalSubBlock = (body: RustToken[], subImplicitTail: boolean, scoped = true): unknown => {
    const childVars = scoped ? new Map(env.vars) : env.vars;
    const childEnv: RustEnv = { ...env, vars: childVars };
    try {
      return evalRustTokens(body, childEnv, subImplicitTail);
    } finally {
      if (scoped) {
        // Propagate updates to outer mutable variables even when break/continue/return unwinds
        for (const [k, v] of childVars.entries()) {
          if (env.vars.has(k)) env.vars.set(k, v);
        }
      }
    }
  };

  const parseArgsList = (): unknown[] => {
    const args: unknown[] = [];
    if (!match('(')) return args;
    while (!isAtEnd() && !check(')')) {
      args.push(evalExpr());
      if (!match(',')) break;
    }
    match(')');
    return args;
  };

  const parseClosure = (): { params: string[]; body: RustToken[] } => {
    const params: string[] = [];
    if (match('||')) {
      // zero-arg closure
    } else if (match('|')) {
      while (!isAtEnd() && !check('|')) {
        const p = advance();
        if (p.type === 'IDENT') params.push(p.value);
        match(',');
      }
      match('|');
    }
    if (check('{')) {
      return { params, body: parseBalancedBlock() };
    }
    const body: RustToken[] = [];
    let paren = 0;
    let brace = 0;
    let bracket = 0;
    while (!isAtEnd()) {
      const v = peek().value;
      if (paren === 0 && brace === 0 && bracket === 0 && (v === ',' || v === ')' || v === ';')) {
        break;
      }
      if (v === '(') paren++;
      else if (v === ')') paren--;
      else if (v === '{') brace++;
      else if (v === '}') brace--;
      else if (v === '[') bracket++;
      else if (v === ']') bracket--;
      body.push(advance());
    }
    return { params, body };
  };

  const invokeClosure = (
    cl: { params: string[]; body: RustToken[] },
    callArgs: unknown[],
  ): unknown => {
    const childEnv: RustEnv = { ...env, vars: new Map(env.vars) };
    cl.params.forEach((p, idx) => childEnv.vars.set(p, callArgs[idx]));
    return evalRustTokens(cl.body, childEnv, true);
  };

  const evalExpr = (): unknown => evalOr();

  const evalOr = (): unknown => {
    let left = evalAnd();
    while (match('||')) {
      const right = evalAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  };

  const evalAnd = (): unknown => {
    let left = evalBitOr();
    while (match('&&')) {
      const right = evalBitOr();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  };

  const evalBitOr = (): unknown => {
    let left = evalBitXor();
    while (match('|')) {
      const right = evalBitXor();
      left = Number(left) | Number(right);
    }
    return left;
  };

  const evalBitXor = (): unknown => {
    let left = evalBitAnd();
    while (match('^')) {
      const right = evalBitAnd();
      left = Number(left) ^ Number(right);
    }
    return left;
  };

  const evalBitAnd = (): unknown => {
    let left = evalEq();
    while (match('&') && peek().type !== 'IDENT') {
      const right = evalEq();
      left = Number(left) & Number(right);
    }
    return left;
  };

  const evalEq = (): unknown => {
    let left = evalCmp();
    while (check('==') || check('!=')) {
      const op = advance().value;
      const right = evalCmp();
      left = op === '==' ? left === right : left !== right;
    }
    return left;
  };

  const evalCmp = (): unknown => {
    let left = evalShift();
    while (check('<') || check('<=') || check('>') || check('>=')) {
      const op = advance().value;
      const right = evalShift();
      if (op === '<') left = Number(left) < Number(right);
      else if (op === '<=') left = Number(left) <= Number(right);
      else if (op === '>') left = Number(left) > Number(right);
      else left = Number(left) >= Number(right);
    }
    return left;
  };

  const evalShift = (): unknown => {
    let left = evalAdd();
    while (check('<<') || check('>>')) {
      const op = advance().value;
      const right = evalAdd();
      left = op === '<<' ? Number(left) << Number(right) : Number(left) >> Number(right);
    }
    return left;
  };

  const evalAdd = (): unknown => {
    let left = evalMul();
    while (check('+') || check('-')) {
      const op = advance().value;
      const right = evalMul();
      left = op === '+' ? Number(left) + Number(right) : Number(left) - Number(right);
    }
    return left;
  };

  const evalMul = (): unknown => {
    let left = evalCast();
    while (check('*') || check('/') || check('%')) {
      const op = advance().value;
      const right = evalCast();
      if (op === '*') left = Number(left) * Number(right);
      else if (op === '/') {
        if (Number(right) === 0) throw new RustErrSignal('DivisionByZeroError');
        left = Number(left) / Number(right);
      } else left = Number(left) % Number(right);
    }
    return left;
  };

  const evalCast = (): unknown => {
    let val = evalUnary();
    while (check('as')) {
      advance();
      const target = advance().value;
      if (target === 'i64' || target === 'i32' || target === 'usize') {
        val = Math.trunc(Number(val ?? 0));
      } else if (target === 'f64') {
        val = Number(val ?? 0);
      }
    }
    return val;
  };

  const evalUnary = (): unknown => {
    if (match('!')) return !evalUnary();
    if (match('-')) return -Number(evalUnary());
    if (match('&')) {
      if (check('mut')) advance();
      return evalUnary();
    }
    if (match('*')) return evalUnary();
    return evalPostfix();
  };

  const evalPostfix = (): unknown => {
    let val = evalPrimary();
    while (!isAtEnd()) {
      if (match('.')) {
        const member = advance().value;
        // Optional turbofish ::<Type>
        const turbofishTokens: RustToken[] = [];
        if (check('::<')) {
          advance();
          let depth = 1;
          while (!isAtEnd() && depth > 0) {
            const tok = advance();
            const t = tok.value;
            if (t === '<') depth++;
            else if (t === '>') depth--;
            if (depth > 0) turbofishTokens.push(tok);
          }
        }
        if (check('(')) {
          // Handle closures or standard methods
          if (member === 'filter') {
            match('(');
            const cl = parseClosure();
            match(')');
            const arr = Array.isArray(val) ? val : [];
            val = arr.filter((item) => Boolean(invokeClosure(cl, [item])));
            continue;
          }
          if (member === 'map') {
            match('(');
            const cl = parseClosure();
            match(')');
            if (Array.isArray(val)) {
              val = val.map((item) => invokeClosure(cl, [item]));
            } else {
              val = val === null || val === undefined ? null : invokeClosure(cl, [val]);
            }
            continue;
          }
          if (member === 'unwrap_or_else') {
            match('(');
            const cl = parseClosure();
            match(')');
            val = val !== null && val !== undefined ? val : invokeClosure(cl, []);
            continue;
          }
          const args = parseArgsList();
          if (member === 'to_uppercase') val = String(val ?? '').toUpperCase();
          else if (member === 'to_lowercase') val = String(val ?? '').toLowerCase();
          else if (member === 'to_string' || member === 'as_str' || member === 'clone') {
            /* keep value */
          } else if (member === 'len' || member === 'count') {
            val = Array.isArray(val)
              ? val.length
              : typeof val === 'string'
                ? val.length
                : val && typeof val === 'object'
                  ? Object.keys(val).length
                  : 0;
          } else if (member === 'round') {
            val = Math.round(Number(val ?? 0));
          } else if (member === 'powi' || member === 'powf') {
            val = Math.pow(Number(val ?? 0), Number(args[0] ?? 0));
          } else if (member === 'abs') {
            val = Math.abs(Number(val ?? 0));
          } else if (member === 'sum') {
            val = Array.isArray(val) ? val.reduce((acc, x) => acc + Number(x), 0) : 0;
          } else if (member === 'total_cmp') {
            const a = Number(val ?? 0);
            const b = Number(args[0] ?? 0);
            val = a < b ? -1 : a > b ? 1 : 0;
          } else if (member === 'iter' || member === 'copied' || member === 'as_ref' || member === 'into_vec') {
            /* passthrough for collection chain */
          } else if (member === 'call_dynamic') {
            throw new RustErrSignal(`DynamicDispatch(${String(args[0] ?? '')})`);
          } else if (
            val &&
            typeof val === 'object' &&
            '__isContainer' in val &&
            (member === 'singleton' || member === 'bind')
          ) {
            const turboIdents = turbofishTokens
              .filter((t) => t.type === 'IDENT' && t.value !== 'dyn')
              .map((t) => t.value);
            const abstractName = turboIdents[turboIdents.length - 1] ?? member;
            let factoryResult: unknown = args[0];
            if (
              factoryResult &&
              typeof factoryResult === 'object' &&
              'body' in factoryResult &&
              Array.isArray((factoryResult as { body: RustToken[] }).body)
            ) {
              factoryResult = invokeClosure(
                factoryResult as { params: string[]; body: RustToken[] },
                [],
              );
            }
            const concreteName =
              factoryResult && typeof factoryResult === 'object' && '__rustClass' in factoryResult
                ? String((factoryResult as { __rustClass: unknown }).__rustClass)
                : String(factoryResult ?? 'Service');
            env.singletons.push({
              abstract: abstractName,
              concrete: concreteName,
            });
            val = null;
          } else if (val && typeof val === 'object' && '__rustClass' in val) {
            const clsName = String((val as { __rustClass: string }).__rustClass);
            val = executeRustMethod(
              env.program,
              clsName,
              member,
              args,
              val as Record<string, unknown>,
              env.singletons,
            );
          }
        } else if (val && typeof val === 'object') {
          val = (val as Record<string, unknown>)[member] ?? null;
        }
        continue;
      }

      if (match('[')) {
        const idx = evalExpr();
        match(']');
        if (Array.isArray(val)) val = val[Number(idx)] ?? null;
        else val = null;
        continue;
      }

      if (match('?')) {
        if (val && typeof val === 'object' && '__rustOk' in val) {
          val = (val as { __rustOk: unknown }).__rustOk;
        } else if (val && typeof val === 'object' && '__rustErr' in val) {
          throw new RustErrSignal(String((val as { __rustErr: unknown }).__rustErr));
        }
        continue;
      }

      break;
    }
    return val;
  };

  const evalPrimary = (): unknown => {
    const t = peek();
    if (t.type === 'NUMBER') {
      advance();
      return Number(t.value);
    }
    if (t.type === 'STRING') {
      advance();
      return t.value;
    }
    if (t.value === 'true') {
      advance();
      return true;
    }
    if (t.value === 'false') {
      advance();
      return false;
    }
    if (t.value === 'None') {
      advance();
      return null;
    }
    if (t.value === 'Some') {
      advance();
      const args = parseArgsList();
      return args[0] ?? null;
    }
    if (t.value === 'Ok') {
      advance();
      const args = parseArgsList();
      return { __rustOk: args[0] ?? null };
    }
    if (t.value === 'Err') {
      advance();
      const args = parseArgsList();
      const errVal = args[0];
      const msg =
        errVal && typeof errVal === 'object' && '__rustErr' in errVal
          ? String((errVal as { __rustErr: unknown }).__rustErr)
          : String(errVal ?? 'Error');
      return { __rustErr: msg };
    }
    if (t.value === 'if') {
      advance();
      const condParts: RustToken[] = [];
      while (!isAtEnd() && !check('{')) condParts.push(advance());
      const cond = evalRustTokens(condParts, env, true);
      const thenBody = parseBalancedBlock();
      let elseBody: RustToken[] = [];
      if (match('else')) {
        if (check('if')) {
          // chained else if
          const rest: RustToken[] = [];
          while (!isAtEnd()) rest.push(advance());
          elseBody = rest;
        } else {
          elseBody = parseBalancedBlock();
        }
      }
      return cond ? evalSubBlock(thenBody, true) : evalSubBlock(elseBody, true);
    }
    if (t.value === 'match') {
      advance();
      const subjParts: RustToken[] = [];
      while (!isAtEnd() && !check('{')) subjParts.push(advance());
      const subj = evalRustTokens(subjParts, env, true);
      const matchBody = parseBalancedBlock();
      return evalMatchBody(subj, matchBody, env);
    }
    if (t.value === '{') {
      const block = parseBalancedBlock();
      return evalSubBlock(block, true, false);
    }
    if (t.value === '(') {
      // Check for closure IIFE `(|| -> ... { ... })()`
      if (peek(1).value === '||' || peek(1).value === '|') {
        advance();
        const cl = parseClosure();
        // Skip return type annotation `-> ...` before `{` if inside parens
        if (cl.body.length === 0 && peek().value === '->') {
          while (!isAtEnd() && !check('{')) advance();
          cl.body = parseBalancedBlock();
        }
        match(')');
        if (check('(')) {
          const callArgs = parseArgsList();
          try {
            return invokeClosure(cl, callArgs);
          } catch (err) {
            if (err instanceof RustErrSignal) return { __rustErr: err.message };
            if (err instanceof RustReturnSignal) return err.value;
            throw err;
          }
        }
        return cl;
      }
      advance();
      const val = evalExpr();
      match(')');
      return val;
    }
    if (t.value === '||' || t.value === '|') {
      return parseClosure();
    }
    if (t.value === 'vec' && peek(1).value === '!') {
      advance();
      advance();
      match('[');
      const items: unknown[] = [];
      while (!isAtEnd() && !check(']')) {
        items.push(evalExpr());
        if (!match(',')) break;
      }
      match(']');
      return items;
    }
    if (t.value === 'format' && peek(1).value === '!') {
      advance();
      advance();
      const args = parseArgsList();
      const tpl = String(args[0] ?? '');
      return formatRustStr(tpl, args.slice(1));
    }
    if (t.value === 'stringify' && peek(1).value === '!') {
      advance();
      advance();
      const args: string[] = [];
      if (match('(')) {
        while (!isAtEnd() && !check(')')) args.push(advance().value);
        match(')');
      }
      return args.join('');
    }

    // Qualified paths, static calls, function calls, or variables
    if (t.type === 'IDENT') {
      const parts = [advance().value];
      while (match('::')) {
        parts.push(advance().value);
      }
      const full = parts.join('::');

      if (full === 'f64::EPSILON') return Number.EPSILON;
      if (full === 'Default::default') {
        parseArgsList();
        return null;
      }

      if (check('{') && peek(1).type === 'IDENT' && peek(2).value === ':') {
        const structName =
          full === 'Self' ? (env.currentStructName ?? 'Self') : (parts[parts.length - 1] ?? full);
        const obj = createRustStructInstance(env.program, structName, true);
        match('{');
        while (!isAtEnd() && !check('}')) {
          const fName = advance().value;
          match(':');
          obj[fName] = evalExpr();
          if (!match(',')) break;
        }
        match('}');
        return obj;
      }

      if (check('(')) {
        const args = parseArgsList();
        if (full === 'crate::Error::Domain' || full === 'crate::Error::DynamicDispatch') {
          return { __rustErr: String(args[0] ?? 'Domain error') };
        }
        if (full === 'crate::Error::IsolatedEval') {
          return { __rustErr: `IsolatedEval: ${String(args[0] ?? '')}` };
        }
        if (full === 'std::sync::Arc::new' || full === 'Arc::new') {
          return args[0] ?? null;
        }
        if (full === 'laravel_rust::Collection::from') {
          return Array.isArray(args[0]) ? args[0] : [];
        }
        if (full === 'laravel_rust::facades::validator') {
          return { __isFacade: 'validator' };
        }
        if (full === 'serde_json::to_string') {
          return JSON.stringify(args[0]);
        }
        if (full === 'PhpArray::from_pairs') {
          return args[0] ?? [];
        }
        if (full === 'PhpValue::from') {
          return args[0] ?? null;
        }
        if (parts.length === 2 && parts[1] === 'default') {
          const targetCls = parts[0] === 'Self' ? (env.currentStructName ?? 'Self') : parts[0];
          return createRustStructInstance(env.program, targetCls);
        }
        if (parts.length === 2 && parts[1] === 'new') {
          const targetCls = parts[0] === 'Self' ? (env.currentStructName ?? 'Self') : parts[0];
          return executeRustMethod(env.program, targetCls, 'new', args, undefined, env.singletons);
        }
        if (parts.length === 2) {
          const targetCls = parts[0] === 'Self' ? (env.currentStructName ?? 'Self') : parts[0];
          return executeRustMethod(env.program, targetCls, parts[1], args, undefined, env.singletons);
        }
        const userFn = env.program.functions.get(full);
        if (userFn) {
          return executeRustFnDef(env.program, userFn, args, null, env.singletons);
        }
        return null;
      }

      if (full === 'self') return env.selfObj ?? {};
      if (full === 'app') return { __isContainer: true };
      if (full === 'PhpValue::Null') return null;
      return env.vars.has(full) ? env.vars.get(full) : null;
    }

    advance();
    return null;
  };

  let lastValue: unknown = null;
  while (!isAtEnd()) {
    const t = peek();
    if (t.value === 'let') {
      advance();
      if (check('mut')) advance();
      const varName = advance().value;
      if (match(':')) {
        while (!isAtEnd() && !check('=')) advance();
      }
      match('=');
      const val = evalExpr();
      match(';');
      env.vars.set(varName, val);
      lastValue = null;
      continue;
    }

    if (t.value === 'return') {
      advance();
      if (match(';')) {
        throw new RustReturnSignal(null);
      }
      const val = evalExpr();
      match(';');
      throw new RustReturnSignal(val);
    }

    if (t.value === 'break') {
      advance();
      match(';');
      throw new RustBreakSignal();
    }

    if (t.value === 'continue') {
      advance();
      match(';');
      throw new RustContinueSignal();
    }

    if (t.value === 'while') {
      advance();
      const condToks: RustToken[] = [];
      while (!isAtEnd() && !check('{')) condToks.push(advance());
      const body = parseBalancedBlock();
      let guard = 0;
      while (evalRustTokens(condToks, env, true) && guard < 1000) {
        guard++;
        try {
          evalSubBlock(body, false, false);
        } catch (err) {
          if (err instanceof RustBreakSignal) break;
          if (err instanceof RustContinueSignal) continue;
          throw err;
        }
      }
      lastValue = null;
      continue;
    }

    if (t.value === 'loop') {
      advance();
      const body = parseBalancedBlock();
      let guard = 0;
      while (guard < 1000) {
        guard++;
        try {
          evalSubBlock(body, false, false);
        } catch (err) {
          if (err instanceof RustBreakSignal) break;
          if (err instanceof RustContinueSignal) continue;
          throw err;
        }
      }
      lastValue = null;
      continue;
    }

    if (t.value === 'for') {
      advance();
      let keyVar: string | null = null;
      let valVar = 'item';
      if (match('(')) {
        keyVar = advance().value;
        match(',');
        valVar = advance().value;
        match(')');
      } else {
        valVar = advance().value;
      }
      match('in');
      const iterToks: RustToken[] = [];
      while (!isAtEnd() && !check('{')) iterToks.push(advance());
      const body = parseBalancedBlock();
      const iter = evalRustTokens(iterToks, env, true);
      if (Array.isArray(iter)) {
        for (let idx = 0; idx < iter.length; idx++) {
          if (keyVar) env.vars.set(keyVar, idx);
          env.vars.set(valVar, iter[idx]);
          try {
            evalSubBlock(body, false, false);
          } catch (err) {
            if (err instanceof RustBreakSignal) break;
            if (err instanceof RustContinueSignal) continue;
            throw err;
          }
        }
      }
      lastValue = null;
      continue;
    }

    // Check for assignment (`var = expr;`, `self.field += expr;`, `var.push(expr);`)
    const stmtStart = pos;
    let scan = pos;
    let assignIdx = -1;
    let parenDepth = 0;
    let braceDepth = 0;
    while (scan < tokens.length && tokens[scan].type !== 'EOF') {
      const v = tokens[scan].value;
      if (v === '(') parenDepth++;
      else if (v === ')') parenDepth--;
      else if (v === '{') braceDepth++;
      else if (v === '}') braceDepth--;
      if (parenDepth === 0 && braceDepth === 0) {
        if (v === ';') break;
        if (['=', '+=', '-=', '*=', '/=', '%='].includes(v)) {
          assignIdx = scan;
          break;
        }
      }
      scan++;
    }

    if (assignIdx > stmtStart && tokens[stmtStart].value !== 'if' && tokens[stmtStart].value !== 'match') {
      const lhsToks = tokens.slice(stmtStart, assignIdx);
      const op = tokens[assignIdx].value;
      pos = assignIdx + 1;
      const rhsVal = evalExpr();
      match(';');

      const lhsNames = lhsToks.map((x) => x.value);
      if (lhsNames.length === 1) {
        const name = lhsNames[0];
        const cur = env.vars.get(name);
        if (op === '=') env.vars.set(name, rhsVal);
        else if (op === '+=') env.vars.set(name, Number(cur ?? 0) + Number(rhsVal));
        else if (op === '-=') env.vars.set(name, Number(cur ?? 0) - Number(rhsVal));
        else if (op === '*=') env.vars.set(name, Number(cur ?? 0) * Number(rhsVal));
        else if (op === '/=') env.vars.set(name, Number(cur ?? 0) / Number(rhsVal));
        else if (op === '%=') env.vars.set(name, Number(cur ?? 0) % Number(rhsVal));
      } else if (lhsNames[0] === 'self' && lhsNames[1] === '.' && lhsNames[2] && env.selfObj) {
        const field = lhsNames[2];
        const cur = env.selfObj[field];
        if (op === '=') env.selfObj[field] = rhsVal;
        else if (op === '+=') env.selfObj[field] = Number(cur ?? 0) + Number(rhsVal);
        else if (op === '-=') env.selfObj[field] = Number(cur ?? 0) - Number(rhsVal);
        else if (op === '*=') env.selfObj[field] = Number(cur ?? 0) * Number(rhsVal);
        else if (op === '/=') env.selfObj[field] = Number(cur ?? 0) / Number(rhsVal);
        else if (op === '%=') env.selfObj[field] = Number(cur ?? 0) % Number(rhsVal);
      }
      lastValue = null;
      continue;
    }

    // Check for `arr.push(expr);`
    if (
      tokens[stmtStart]?.type === 'IDENT' &&
      tokens[stmtStart + 1]?.value === '.' &&
      tokens[stmtStart + 2]?.value === 'push'
    ) {
      const arrName = tokens[stmtStart].value;
      pos = stmtStart + 3;
      const args = parseArgsList();
      match(';');
      const curArr = env.vars.get(arrName);
      if (Array.isArray(curArr)) curArr.push(args[0]);
      lastValue = null;
      continue;
    }

    const exprVal = evalExpr();
    if (match(';')) {
      lastValue = null;
    } else if (implicitTail && isAtEnd()) {
      lastValue = exprVal;
    } else {
      lastValue = exprVal;
    }
  }

  return lastValue;
}

function evalMatchBody(subj: unknown, bodyTokens: RustToken[], env: RustEnv): unknown {
  let i = 0;
  while (i < bodyTokens.length) {
    // Parse patterns until `=>`
    const patTokens: RustToken[][] = [];
    let curPat: RustToken[] = [];
    let pDepth = 0;
    while (i < bodyTokens.length && !(pDepth === 0 && bodyTokens[i].value === '=>')) {
      const tok = bodyTokens[i];
      if (tok.value === '(') pDepth++;
      else if (tok.value === ')') pDepth--;
      if (pDepth === 0 && tok.value === '|') {
        patTokens.push(curPat);
        curPat = [];
      } else {
        curPat.push(tok);
      }
      i++;
    }
    if (curPat.length > 0) patTokens.push(curPat);
    i++; // skip `=>`

    // Parse arm body
    let armTokens: RustToken[] = [];
    let isBlockArm = false;
    if (bodyTokens[i]?.value === '{') {
      isBlockArm = true;
      const { inner, endIdx } = collectBalanced(bodyTokens, i, '{', '}');
      armTokens = inner;
      i = endIdx + 1;
      if (bodyTokens[i]?.value === ',') i++;
    } else {
      let depth = 0;
      while (i < bodyTokens.length) {
        const v = bodyTokens[i].value;
        if (v === '(' || v === '{' || v === '[') depth++;
        else if (v === ')' || v === '}' || v === ']') depth--;
        if (depth === 0 && v === ',') {
          i++;
          break;
        }
        armTokens.push(bodyTokens[i]);
        i++;
      }
    }

    const matched = patTokens.some((pt) => {
      if (pt.length === 1 && pt[0].value === '_') return true;
      if (pt.length >= 2 && pt[0].value === 'Ok') {
        if (subj && typeof subj === 'object' && '__rustOk' in subj) {
          const innerName = pt[2]?.value;
          if (innerName) env.vars.set(innerName, (subj as { __rustOk: unknown }).__rustOk);
          return true;
        }
        return false;
      }
      if (pt.length >= 2 && pt[0].value === 'Err') {
        if (subj && typeof subj === 'object' && '__rustErr' in subj) {
          const innerName = pt[2]?.value;
          if (innerName) env.vars.set(innerName, (subj as { __rustErr: unknown }).__rustErr);
          return true;
        }
        return false;
      }
      const patVal = evalRustTokens(pt, env, true);
      return patVal === subj;
    });

    if (matched) {
      return evalRustTokens(armTokens, env, !isBlockArm);
    }
  }
  return null;
}

function createRustStructInstance(
  program: RustProgram,
  clsName: string,
  skipDefaultMethod = false,
): Record<string, unknown> {
  if (!skipDefaultMethod) {
    const defaultFn = program.methods.get(clsName)?.get('default');
    if (defaultFn) {
      const created = executeRustFnDef(program, defaultFn, [], null, [], clsName);
      if (created && typeof created === 'object') {
        return created as Record<string, unknown>;
      }
    }
  }
  const def = program.structs.get(clsName);
  const instance: Record<string, unknown> = { __rustClass: clsName };
  if (def) {
    for (const f of def.fields) {
      instance[f.name] = f.defaultVal;
    }
  }
  return instance;
}

function executeRustMethod(
  program: RustProgram,
  clsName: string,
  methodName: string,
  args: unknown[],
  selfObj?: Record<string, unknown>,
  singletons: { abstract: string; concrete: string }[] = [],
): unknown {
  let fnDef = program.methods.get(clsName)?.get(methodName);
  if (!fnDef) {
    const implTraits = program.traitImpls.get(clsName) ?? [];
    for (const tr of implTraits) {
      fnDef = program.traits.get(tr)?.get(methodName);
      if (fnDef) break;
    }
  }
  if (!fnDef) {
    fnDef = program.traits.get(clsName)?.get(methodName);
  }
  if (!fnDef) {
    if (methodName === 'new' || methodName === 'default') {
      return createRustStructInstance(program, clsName);
    }
    return null;
  }
  const instance =
    selfObj ?? (fnDef.takesSelf ? createRustStructInstance(program, clsName) : null);
  return executeRustFnDef(program, fnDef, args, instance, singletons, clsName);
}

function executeRustFnDef(
  program: RustProgram,
  fnDef: RustFnDef,
  args: unknown[],
  selfObj: Record<string, unknown> | null,
  singletons: { abstract: string; concrete: string }[],
  currentStructName?: string,
): unknown {
  const vars = new Map<string, unknown>();
  fnDef.params.forEach((p, idx) => {
    vars.set(p, idx < args.length ? args[idx] : null);
  });

  const env: RustEnv = {
    vars,
    selfObj,
    currentStructName,
    singletons,
    program,
  };

  let raw: unknown;
  try {
    raw = evalRustTokens(fnDef.bodyTokens, env, true);
  } catch (err) {
    if (err instanceof RustReturnSignal) {
      raw = err.value;
    } else if (err instanceof RustErrSignal) {
      throw err;
    } else {
      throw err;
    }
  }

  if (raw && typeof raw === 'object' && '__rustErr' in raw) {
    throw new RustErrSignal(String((raw as { __rustErr: unknown }).__rustErr));
  }
  if (raw && typeof raw === 'object' && '__rustOk' in raw) {
    return (raw as { __rustOk: unknown }).__rustOk;
  }
  return raw;
}

export function executeGeneratedRust(
  libRs: string,
  entryFunctionSnake: string,
  args: unknown[],
  className?: string,
): { output: string; raw: unknown; singletons: { abstract: string; concrete: string }[] } {
  const program = parseRustProgram(libRs);
  const singletons: { abstract: string; concrete: string }[] = [];

  try {
    let raw: unknown;
    if (className) {
      raw = executeRustMethod(program, className, entryFunctionSnake, args, undefined, singletons);
    } else {
      const fnDef = program.functions.get(entryFunctionSnake);
      if (!fnDef) {
        return {
          output: `Err(RustFunctionNotFound: ${entryFunctionSnake})`,
          raw: null,
          singletons,
        };
      }
      raw = executeRustFnDef(program, fnDef, args, null, singletons);
    }

    if (singletons.length > 0 && (raw === null || raw === undefined)) {
      const payload = { singletons };
      return { output: JSON.stringify(payload), raw: payload, singletons };
    }
    const formatted =
      raw === undefined || raw === null
        ? '()'
        : typeof raw === 'number'
          ? Number.isInteger(raw)
            ? String(raw)
            : String(Number(raw.toFixed(6)))
          : JSON.stringify(raw);
    return { output: formatted, raw, singletons };
  } catch (err) {
    const msg = err instanceof RustErrSignal ? err.message : err instanceof Error ? err.message : String(err);
    return {
      output: `Err(${msg})`,
      raw: { error: msg },
      singletons,
    };
  }
}
