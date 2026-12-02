import { PhpToken } from './types';

const KEYWORDS = new Set([
  'namespace',
  'use',
  'class',
  'interface',
  'trait',
  'enum',
  'extends',
  'implements',
  'function',
  'fn',
  'public',
  'protected',
  'private',
  'static',
  'readonly',
  'abstract',
  'final',
  'const',
  'case',
  'return',
  'if',
  'else',
  'elseif',
  'foreach',
  'as',
  'for',
  'while',
  'do',
  'switch',
  'break',
  'continue',
  'match',
  'default',
  'try',
  'catch',
  'finally',
  'throw',
  'new',
  'true',
  'false',
  'null',
  'array',
  'eval',
  'void',
  'self',
  'parent',
  'declare',
]);

const MULTI_CHAR_OPERATORS = [
  '===',
  '!==',
  '<=>',
  '??=',
  '**=',
  '<<=',
  '>>=',
  '??',
  '?->',
  '::',
  '->',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '.=',
  '**',
  '<<',
  '>>',
];

const SINGLE_CHAR_OPERATORS = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '!',
  '&',
  '|',
  '^',
  '~',
  '.',
  '?',
]);
const PUNCTUATION = new Set(['{', '}', '(', ')', '[', ']', ';', ',', ':']);

function decodeEscape(ch: string, isDoubleQuote: boolean): string {
  if (!isDoubleQuote) {
    return ch === '\'' || ch === '\\' ? ch : `\\${ch}`;
  }
  switch (ch) {
    case 'n':
      return '\n';
    case 'r':
      return '\r';
    case 't':
      return '\t';
    case '\\':
      return '\\';
    case '"':
      return '"';
    case '$':
      return '\\$'; // keep escaped marker so parser does not interpolate \$var
    default:
      return ch;
  }
}

export function tokenizePhp(source: string): PhpToken[] {
  const tokens: PhpToken[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const len = source.length;

  const advance = (count = 1): void => {
    for (let k = 0; k < count; k++) {
      if (i >= len) break;
      if (source[i] === '\n') {
        line++;
        col = 1;
      } else {
        col++;
      }
      i++;
    }
  };

  while (i < len) {
    const ch = source[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }

    // <?php or <?= or ?>
    if (source.startsWith('<?php', i)) {
      tokens.push({ type: 'PHP_OPEN', value: '<?php', line, col });
      advance(5);
      continue;
    }
    if (source.startsWith('<?=', i)) {
      tokens.push({ type: 'PHP_OPEN', value: '<?=', line, col });
      advance(3);
      continue;
    }
    if (source.startsWith('?>', i)) {
      advance(2);
      continue;
    }

    // PHP 8 attributes #[...]
    if (ch === '#' && source[i + 1] === '[') {
      const startLine = line;
      const startCol = col;
      let val = '#[';
      let depth = 1;
      advance(2);
      while (i < len && depth > 0) {
        if (source[i] === '[') depth++;
        else if (source[i] === ']') depth--;
        val += source[i];
        advance();
      }
      tokens.push({ type: 'ATTRIBUTE', value: val, line: startLine, col: startCol });
      continue;
    }

    // Line comments // or #
    if (source.startsWith('//', i) || (ch === '#' && source[i + 1] !== '[')) {
      const startLine = line;
      const startCol = col;
      let val = '';
      while (i < len && source[i] !== '\n') {
        val += source[i];
        advance();
      }
      tokens.push({ type: 'COMMENT', value: val, line: startLine, col: startCol });
      continue;
    }

    // Block / PHPDoc comments
    if (source.startsWith('/*', i)) {
      const startLine = line;
      const startCol = col;
      const isDoc = source.startsWith('/**', i);
      let val = '';
      while (i < len && !source.startsWith('*/', i)) {
        val += source[i];
        advance();
      }
      if (source.startsWith('*/', i)) {
        val += '*/';
        advance(2);
      }
      tokens.push({
        type: isDoc ? 'DOC_COMMENT' : 'COMMENT',
        value: val,
        line: startLine,
        col: startCol,
      });
      continue;
    }

    // Heredoc / Nowdoc: <<<EOF or <<<'EOF' or <<<"EOF"
    if (source.startsWith('<<<', i)) {
      const rest = source.slice(i + 3);
      const docMatch = rest.match(/^[ \t]*(['"]?)([a-zA-Z_][a-zA-Z0-9_]*)\1[ \t]*\r?\n/);
      if (docMatch) {
        const startLine = line;
        const startCol = col;
        const isNowdoc = docMatch[1] === "'";
        const label = docMatch[2];
        advance(3 + docMatch[0].length);
        let content = '';
        while (i < len) {
          const lineEndIdx = source.indexOf('\n', i);
          const currentLine = lineEndIdx === -1 ? source.slice(i) : source.slice(i, lineEndIdx);
          const trimmedLine = currentLine.trim().replace(/;$/, '');
          if (trimmedLine === label) {
            // Advance only up to the label (leave trailing semicolon if present for parser)
            const labelOffset = currentLine.indexOf(label) + label.length;
            advance(labelOffset);
            break;
          }
          content += currentLine + (lineEndIdx === -1 ? '' : '\n');
          advance(currentLine.length + (lineEndIdx === -1 ? 0 : 1));
        }
        tokens.push({
          type: 'STRING',
          value: content.replace(/\r?\n$/, ''),
          quote: isNowdoc ? "'" : '<<<',
          line: startLine,
          col: startCol,
        });
        continue;
      }
    }

    // String literals
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      const isDouble = quote === '"';
      const startLine = line;
      const startCol = col;
      let val = '';
      advance(); // skip opening quote
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < len) {
          val += decodeEscape(source[i + 1], isDouble);
          advance(2);
        } else {
          val += source[i];
          advance();
        }
      }
      if (i < len && source[i] === quote) {
        advance(); // skip closing quote
      }
      tokens.push({ type: 'STRING', value: val, quote, line: startLine, col: startCol });
      continue;
    }

    // Variables $foo
    if (ch === '$' && i + 1 < len && /[a-zA-Z_]/.test(source[i + 1])) {
      const startLine = line;
      const startCol = col;
      let name = '';
      advance(); // skip $
      while (i < len && /[a-zA-Z0-9_]/.test(source[i])) {
        name += source[i];
        advance();
      }
      tokens.push({ type: 'VARIABLE', value: name, line: startLine, col: startCol });
      continue;
    }

    // Numbers: hex 0x..., binary 0b..., octal 0o..., int, float, scientific
    if (/[0-9]/.test(ch)) {
      const startLine = line;
      const startCol = col;
      if (ch === '0' && i + 1 < len && /[xXbBoO]/.test(source[i + 1])) {
        const prefix = source[i + 1].toLowerCase();
        advance(2);
        let digits = '';
        const regex =
          prefix === 'x' ? /[0-9a-fA-F_]/ : prefix === 'b' ? /[01_]/ : /[0-7_]/;
        while (i < len && regex.test(source[i])) {
          if (source[i] !== '_') digits += source[i];
          advance();
        }
        const radix = prefix === 'x' ? 16 : prefix === 'b' ? 2 : 8;
        const parsed = parseInt(digits || '0', radix);
        tokens.push({ type: 'NUMBER', value: String(parsed), line: startLine, col: startCol });
        continue;
      }

      let num = '';
      let seenDot = false;
      let seenExp = false;
      while (i < len) {
        const c = source[i];
        if (/[0-9]/.test(c)) {
          num += c;
          advance();
        } else if (c === '_') {
          advance();
        } else if (c === '.' && !seenDot && !seenExp && /[0-9]/.test(source[i + 1] ?? '')) {
          seenDot = true;
          num += c;
          advance();
        } else if ((c === 'e' || c === 'E') && !seenExp) {
          const next = source[i + 1] ?? '';
          const after = source[i + 2] ?? '';
          if (/[0-9]/.test(next) || ((next === '+' || next === '-') && /[0-9]/.test(after))) {
            seenExp = true;
            seenDot = true; // treat scientific notation as float
            num += c;
            advance();
            if (source[i] === '+' || source[i] === '-') {
              num += source[i];
              advance();
            }
          } else {
            break;
          }
        } else {
          break;
        }
      }
      tokens.push({ type: 'NUMBER', value: num, line: startLine, col: startCol });
      continue;
    }

    // Identifiers and Keywords
    if (/[a-zA-Z_]/.test(ch)) {
      const startLine = line;
      const startCol = col;
      let ident = '';
      while (i < len && /[a-zA-Z0-9_]/.test(source[i])) {
        ident += source[i];
        advance();
      }
      const lower = ident.toLowerCase();
      tokens.push({
        type: KEYWORDS.has(lower) ? 'KEYWORD' : 'IDENTIFIER',
        value: ident,
        line: startLine,
        col: startCol,
      });
      continue;
    }

    // Multi-char operators
    const multiOp = MULTI_CHAR_OPERATORS.find((op) => source.startsWith(op, i));
    if (multiOp) {
      tokens.push({ type: 'OPERATOR', value: multiOp, line, col });
      advance(multiOp.length);
      continue;
    }

    // Backslash for namespaces
    if (ch === '\\') {
      tokens.push({ type: 'OPERATOR', value: '\\', line, col });
      advance();
      continue;
    }

    // Single-char operators
    if (SINGLE_CHAR_OPERATORS.has(ch)) {
      tokens.push({ type: 'OPERATOR', value: ch, line, col });
      advance();
      continue;
    }

    // Punctuation
    if (PUNCTUATION.has(ch)) {
      tokens.push({ type: 'PUNCTUATION', value: ch, line, col });
      advance();
      continue;
    }

    // Fallback: emit single char as punctuation
    tokens.push({ type: 'PUNCTUATION', value: ch, line, col });
    advance();
  }

  tokens.push({ type: 'EOF', value: '', line, col });
  return tokens;
}
