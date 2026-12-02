export type ConversionMode = 'native' | 'compatibility' | 'llm_assisted' | 'isolated';

export type StageStatus = 'pending' | 'running' | 'passed' | 'warning' | 'failed';

export interface CompilerStageSummary {
  id: number;
  key:
    | 'acquisition'
    | 'parsing'
    | 'ir'
    | 'mapping'
    | 'codegen'
    | 'compile_repair'
    | 'verification';
  title: string;
  plainTitle: string;
  plainDescription: string;
  status: StageStatus;
  durationMs: number;
  summary: string;
}

export interface ComposerDependency {
  name: string;
  constraint: string;
  category: 'php' | 'laravel' | 'composer';
  rustTarget: string;
  targetStatus: 'native_crate' | 'verified_package' | 'adapter_needed' | 'pending_conversion';
}

export interface LicenseCheck {
  spdx: string;
  compatible: boolean;
  attributionRequired: boolean;
  note: string;
}

export interface PackageTestSpec {
  id: string;
  name: string;
  entryFunction: string;
  className?: string;
  args: unknown[];
  expectedBehavior: string;
}

export interface PackageFile {
  path: string;
  content: string;
}

export interface PackageSource {
  id: string;
  name: string;
  vendorPackage: string;
  version: string;
  description: string;
  priorityTier: 1 | 2 | 3 | 4 | 5 | 6;
  priorityLabel: string;
  phpVersion: string;
  laravelVersion: string;
  license: string;
  composerJson: string;
  phpCode: string;
  files?: PackageFile[];
  tests: PackageTestSpec[];
  dependencies: ComposerDependency[];
}

// --- Lexer & AST ---

export type TokenType =
  | 'PHP_OPEN'
  | 'COMMENT'
  | 'DOC_COMMENT'
  | 'ATTRIBUTE'
  | 'KEYWORD'
  | 'IDENTIFIER'
  | 'VARIABLE'
  | 'NUMBER'
  | 'STRING'
  | 'OPERATOR'
  | 'PUNCTUATION'
  | 'EOF';

export interface PhpToken {
  type: TokenType;
  value: string;
  quote?: '"' | "'" | '<<<';
  line: number;
  col: number;
}

export interface PhpParam {
  name: string;
  typeHint: string | null;
  defaultValue?: PhpExpr | null;
  promotedVisibility?: 'public' | 'protected' | 'private' | null;
  promotedReadonly?: boolean;
  line: number;
}

export interface PhpProperty {
  name: string;
  visibility: 'public' | 'protected' | 'private';
  isStatic: boolean;
  isReadonly: boolean;
  typeHint: string | null;
  defaultValue: PhpExpr | null;
  line: number;
}

export interface PhpFunction {
  kind: 'FunctionDecl';
  name: string;
  visibility?: 'public' | 'protected' | 'private';
  isStatic?: boolean;
  params: PhpParam[];
  returnType: string | null;
  docReturnType: string | null;
  docParamTypes: Record<string, string>;
  body: PhpStmt[];
  line: number;
  endLine: number;
}

export interface PhpClass {
  kind: 'ClassDecl' | 'InterfaceDecl' | 'TraitDecl' | 'EnumDecl';
  name: string;
  extendsName: string | null;
  implementsList: string[];
  usesTraits: string[];
  enumBackingType?: string | null;
  enumCases: { name: string; value: string | null; line: number }[];
  constants?: { name: string; value: PhpExpr; line: number }[];
  properties: PhpProperty[];
  methods: PhpFunction[];
  line: number;
  endLine: number;
}

export interface PhpCatchClause {
  types: string[];
  varName: string;
  body: PhpStmt[];
}

export interface PhpSwitchCase {
  test: PhpExpr | null; // null = default
  body: PhpStmt[];
}

export type PhpStmt =
  | { kind: 'ReturnStmt'; expr: PhpExpr | null; line: number }
  | { kind: 'ExprStmt'; expr: PhpExpr; line: number }
  | { kind: 'AssignStmt'; target: PhpExpr; op: string; value: PhpExpr; line: number }
  | {
      kind: 'IfStmt';
      condition: PhpExpr;
      thenBranch: PhpStmt[];
      elseBranch: PhpStmt[];
      line: number;
    }
  | {
      kind: 'ForeachStmt';
      iterable: PhpExpr;
      keyVar: string | null;
      valueVar: string;
      body: PhpStmt[];
      line: number;
    }
  | {
      kind: 'ForStmt';
      init: PhpStmt[];
      condition: PhpExpr | null;
      step: PhpStmt[];
      body: PhpStmt[];
      line: number;
    }
  | {
      kind: 'WhileStmt';
      condition: PhpExpr;
      body: PhpStmt[];
      line: number;
    }
  | {
      kind: 'DoWhileStmt';
      body: PhpStmt[];
      condition: PhpExpr;
      line: number;
    }
  | {
      kind: 'SwitchStmt';
      subject: PhpExpr;
      cases: PhpSwitchCase[];
      line: number;
    }
  | { kind: 'BreakStmt'; line: number }
  | { kind: 'ContinueStmt'; line: number }
  | { kind: 'ThrowStmt'; expr: PhpExpr; line: number }
  | {
      kind: 'TryCatchStmt';
      tryBody: PhpStmt[];
      catches?: PhpCatchClause[];
      catchType: string;
      catchVar: string;
      catchBody: PhpStmt[];
      finallyBody?: PhpStmt[];
      line: number;
    }
  | { kind: 'UnsupportedStmt'; raw: string; reason: string; line: number };

export type PhpExpr =
  | { kind: 'NumberLiteral'; value: number; isFloat: boolean; line: number }
  | { kind: 'StringLiteral'; value: string; line: number }
  | { kind: 'InterpolatedStringExpr'; parts: PhpExpr[]; line: number }
  | { kind: 'BoolLiteral'; value: boolean; line: number }
  | { kind: 'NullLiteral'; line: number }
  | { kind: 'Variable'; name: string; line: number }
  | { kind: 'ArrayLiteral'; entries: { key: PhpExpr | null; value: PhpExpr }[]; line: number }
  | { kind: 'BinaryExpr'; op: string; left: PhpExpr; right: PhpExpr; line: number }
  | { kind: 'UnaryExpr'; op: string; expr: PhpExpr; isPostfix?: boolean; line: number }
  | { kind: 'TernaryExpr'; condition: PhpExpr; whenTrue: PhpExpr; whenFalse: PhpExpr; line: number }
  | { kind: 'CallExpr'; callee: string; args: PhpExpr[]; line: number }
  | {
      kind: 'MethodCallExpr';
      object: PhpExpr;
      method: string;
      isDynamicMethod: boolean;
      isNullSafe?: boolean;
      dynamicMethodVar?: string;
      args: PhpExpr[];
      line: number;
    }
  | { kind: 'StaticCallExpr'; className: string; method: string; args: PhpExpr[]; line: number }
  | { kind: 'PropertyAccessExpr'; object: PhpExpr; property: string; isNullSafe?: boolean; line: number }
  | { kind: 'IndexExpr'; array: PhpExpr; index: PhpExpr | null; line: number }
  | { kind: 'NewExpr'; className: string; args: PhpExpr[]; line: number }
  | { kind: 'ClassConstExpr'; className: string; constName: string; line: number }
  | { kind: 'EvalExpr'; codeExpr: PhpExpr; line: number }
  | {
      kind: 'MatchExpr';
      subject: PhpExpr;
      arms: { patterns: PhpExpr[]; isDefault: boolean; body: PhpExpr }[];
      line: number;
    }
  | { kind: 'ClosureExpr'; params: PhpParam[]; body: PhpStmt[]; line: number }
  | { kind: 'UnknownExpr'; raw: string; line: number };

export interface PhpParseError {
  message: string;
  line: number;
  col: number;
}

export interface PhpProgram {
  namespace: string | null;
  uses: string[];
  classes: PhpClass[];
  functions: PhpFunction[];
  topStatements: PhpStmt[];
  errors: PhpParseError[];
}

// --- Intermediate Representation (IR) ---

export type IrPrimitiveType =
  | 'f64'
  | 'i64'
  | 'bool'
  | 'String'
  | '()'
  | 'PhpValue'
  | 'PhpArray'
  | 'PhpObject';

export interface IrType {
  rustType: string;
  category: 'primitive' | 'option' | 'vec' | 'map' | 'struct' | 'result' | 'php_compat' | 'unit';
  nullable: boolean;
  needsCompatShim: boolean;
}

export interface IrDiagnostic {
  id: string;
  severity: 'info' | 'warning' | 'error';
  code: string;
  title: string;
  plainExplanation: string;
  technicalDetail: string;
  phpLine: number;
  phpSnippet: string;
  mode: ConversionMode;
  canEscalateToAi: boolean;
  aiProposal?: AiRepairProposal | null;
}

export interface IrNodeSummary {
  id: string;
  kind: string;
  name: string;
  phpLine: number;
  inferredType: string;
  mode: ConversionMode;
  laravelMappingId?: string;
  notes: string[];
}

export interface IrModule {
  moduleName: string;
  namespace: string | null;
  ruleVersion: string;
  needsPhpValueShim: boolean;
  needsSerde: boolean;
  needsLaravelCore: boolean;
  needsThisError: boolean;
  nodes: IrNodeSummary[];
  diagnostics: IrDiagnostic[];
  appliedMappings: LaravelMappingRule[];
  functions: IrFunction[];
  classes: IrClass[];
}

export interface IrParam {
  phpName: string;
  rustName: string;
  irType: IrType;
  promotedVisibility?: 'public' | 'protected' | 'private' | null;
}

export interface IrFunction {
  id: string;
  phpName: string;
  rustName: string;
  visibility: 'pub' | 'pub(crate)' | 'private';
  isStatic: boolean;
  mutatesSelf: boolean;
  params: IrParam[];
  returnType: IrType;
  throwsError: boolean;
  mode: ConversionMode;
  phpLine: number;
  endLine: number;
  ast: PhpFunction;
}

export interface IrClass {
  id: string;
  kind: 'struct' | 'trait' | 'php_trait' | 'enum' | 'service_provider';
  phpName: string;
  rustName: string;
  extendsName: string | null;
  implementsList: string[];
  usesTraits: string[];
  enumBackingType?: string | null;
  enumCases: { name: string; value: string | null; line: number }[];
  properties: {
    phpName: string;
    rustName: string;
    visibility: 'pub' | 'private';
    irType: IrType;
    defaultExpr: PhpExpr | null;
    line: number;
  }[];
  methods: IrFunction[];
  mode: ConversionMode;
  phpLine: number;
  endLine: number;
}

// --- Laravel Mappings ---

export interface LaravelMappingRule {
  id: string;
  category:
    | 'Container & Lifecycle'
    | 'Database & Eloquent'
    | 'Data & Collections'
    | 'HTTP & Middleware'
    | 'Async & Events'
    | 'PHP Standard Library';
  phpFeature: string;
  phpExample: string;
  rustEquivalent: string;
  rustExample: string;
  supportStatus: 'deterministic' | 'compat_shim' | 'adapter';
  notes: string;
}

// --- Rust Codegen & Verification ---

export interface SourceMapEntry {
  phpLine: number;
  rustLineStart: number;
  rustLineEnd: number;
  irId: string;
  label: string;
  mode: ConversionMode;
}

export interface StaticCheckResult {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface ModeBreakdown {
  totalConstructs: number;
  nativeCount: number;
  compatibilityCount: number;
  llmAssistedCount: number;
  isolatedCount: number;
  nativePercent: number;
}

export interface RustOutput {
  crateName: string;
  cargoToml: string;
  libRs: string;
  laravelRustModRs: string;
  testsRs: string;
  sourceMap: SourceMapEntry[];
  staticChecks: StaticCheckResult[];
  modeBreakdown: ModeBreakdown;
}

export interface AiRepairProposal {
  diagnosticId: string;
  proposedRustCode: string;
  explanation: string;
  modelName: string;
  rulesPassed: boolean;
  ruleViolations: string[];
  verifiedByDifferentialTests: boolean;
  accepted: boolean;
}

export interface BehaviouralTestResult {
  testId: string;
  name: string;
  entryFunction: string;
  argsDisplay: string;
  phpOutput: string;
  rustExpectedOutput: string;
  matched: boolean;
  kind: 'unit' | 'boundary' | 'differential';
  detail: string;
}

export interface MutationSummary {
  totalMutants: number;
  killedMutants: number;
  survivedMutants: number;
  details: { label: string; caught: boolean }[];
}

export interface CompilationReport {
  packageSource: PackageSource;
  licenseCheck: LicenseCheck;
  stages: CompilerStageSummary[];
  program: PhpProgram;
  ir: IrModule;
  rust: RustOutput;
  testResults: BehaviouralTestResult[];
  mutationSummary: MutationSummary;
  passedTests: number;
  totalTests: number;
  allGatesPassed: boolean;
  compiledAt: string;
}

export interface RegistryPackage {
  id: string;
  crateName: string;
  phpPackage: string;
  version: string;
  laravelTarget: string;
  license: string;
  nativePercent: number;
  passedTests: number;
  totalTests: number;
  verifiedAt: string;
  summary: string;
  dependencies: ComposerDependency[];
  phpCode: string;
  files?: PackageFile[];
  composerJson: string;
  tests?: PackageTestSpec[];
  libRs: string;
  cargoToml: string;
  laravelRustModRs?: string;
}
