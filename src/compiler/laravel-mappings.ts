import { LaravelMappingRule } from './types';

export const LARAVEL_MAPPING_CATALOG: LaravelMappingRule[] = [
  {
    id: 'laravel-service-provider',
    category: 'Container & Lifecycle',
    phpFeature: 'Service Providers',
    phpExample: 'class PaymentServiceProvider extends ServiceProvider { public function register(): void { ... } }',
    rustEquivalent: 'impl ServiceProvider for PaymentServiceProvider',
    rustExample: 'impl ServiceProvider for PaymentServiceProvider { fn register(&self, app: &mut Container) { ... } }',
    supportStatus: 'deterministic',
    notes: 'Maps register() and boot() lifecycle hooks to the Laravel Rust container bootstrap trait.',
  },
  {
    id: 'laravel-di-singleton',
    category: 'Container & Lifecycle',
    phpFeature: 'Dependency Injection & Singletons',
    phpExample: '$this->app->singleton(PaymentGateway::class, StripeGateway::class);',
    rustEquivalent: 'app.singleton::<dyn PaymentGateway, StripeGateway>()',
    rustExample: 'app.singleton::<dyn PaymentGateway>(|| Arc::new(StripeGateway::default()));',
    supportStatus: 'deterministic',
    notes: 'Converts string/class-string container bindings into thread-safe Arc<dyn Trait> registrations.',
  },
  {
    id: 'laravel-facades',
    category: 'Container & Lifecycle',
    phpFeature: 'Facades (Cache, Log, DB, Event, Gate)',
    phpExample: 'Cache::remember("key", 60, fn() => ...)',
    rustEquivalent: 'Scoped container service accessors (CacheService, LogService)',
    rustExample: 'laravel_rust::facades::cache().remember("key", 60, || ...)',
    supportStatus: 'deterministic',
    notes: 'Replaces static magic __callStatic facade proxies with explicit, typed container accessors.',
  },
  {
    id: 'laravel-eloquent',
    category: 'Database & Eloquent',
    phpFeature: 'Eloquent Models & Relationships',
    phpExample: 'Order::where("status", "paid")->get()',
    rustEquivalent: 'Typed QueryBuilder + Model Repository trait',
    rustExample: 'Order::query().where_eq("status", "paid").get(&db).await?',
    supportStatus: 'adapter',
    notes: 'Dynamic attribute magic is lowered to strongly typed Rust structs with Serde & SQL query builders.',
  },
  {
    id: 'laravel-collections',
    category: 'Data & Collections',
    phpFeature: 'Laravel Collections',
    phpExample: 'collect($items)->filter(fn($x) => $x > 0)->sum()',
    rustEquivalent: 'Collection<T> / Rust Iterator chains',
    rustExample: 'Collection::from(items).filter(|x| *x > 0).sum()',
    supportStatus: 'deterministic',
    notes: 'Higher-order collection pipelines map cleanly to zero-cost Rust iterators.',
  },
  {
    id: 'laravel-events',
    category: 'Async & Events',
    phpFeature: 'Events & Listeners',
    phpExample: 'Event::dispatch(new OrderPaid($order))',
    rustEquivalent: 'Typed EventDispatcher::dispatch(OrderPaid)',
    rustExample: 'events.dispatch(OrderPaid { order }).await?;',
    supportStatus: 'deterministic',
    notes: 'Converts PHP event classes into Send + Sync Rust structs dispatched through typed listeners.',
  },
  {
    id: 'laravel-jobs',
    category: 'Async & Events',
    phpFeature: 'Queued Jobs',
    phpExample: 'class SendReceiptJob implements ShouldQueue',
    rustEquivalent: 'impl QueueJob for SendReceiptJob (async trait)',
    rustExample: '#[async_trait] impl QueueJob for SendReceiptJob { async fn handle(&self) -> Result<()> { ... } }',
    supportStatus: 'deterministic',
    notes: 'Serializable job payloads derive serde::Serialize and Deserialize automatically.',
  },
  {
    id: 'laravel-middleware',
    category: 'HTTP & Middleware',
    phpFeature: 'HTTP Middleware',
    phpExample: 'public function handle(Request $request, Closure $next): Response',
    rustEquivalent: 'Tower / Laravel Rust Middleware layer',
    rustExample: 'async fn handle(&self, req: Request, next: Next) -> Result<Response, HttpError>',
    supportStatus: 'deterministic',
    notes: 'Maps request pipeline closures to async Tower-compatible service layers.',
  },
  {
    id: 'laravel-validation',
    category: 'HTTP & Middleware',
    phpFeature: 'Validation Rules',
    phpExample: 'Validator::make($input, ["email" => "required|email"])',
    rustEquivalent: 'Typed Validator::validate(&input, rules)',
    rustExample: 'Validator::make(&input)?.rule("email", &[Rule::Required, Rule::Email]).validate()',
    supportStatus: 'deterministic',
    notes: 'Transforms string-pipe validation rules into compile-time checked Rule enums.',
  },
  {
    id: 'laravel-notifications',
    category: 'Async & Events',
    phpFeature: 'Notifications',
    phpExample: '$user->notify(new InvoicePaid($invoice))',
    rustEquivalent: 'Notifier::send(&user, InvoicePaid { invoice })',
    rustExample: 'notifier.send(&user, InvoicePaid::new(invoice)).await?;',
    supportStatus: 'adapter',
    notes: 'Routes mail/database channels through Laravel Rust notification transports.',
  },
  {
    id: 'laravel-migrations',
    category: 'Database & Eloquent',
    phpFeature: 'Schema Migrations',
    phpExample: 'Schema::create("orders", function (Blueprint $table) { ... })',
    rustEquivalent: 'Schema::create("orders", |table| { ... })',
    rustExample: 'schema.create("orders", |table| { table.id(); table.string("status"); }).await?',
    supportStatus: 'deterministic',
    notes: 'Translates Blueprint column builders directly to SQLx / SeaORM schema migrations.',
  },
  {
    id: 'php-dynamic-compat',
    category: 'PHP Standard Library',
    phpFeature: 'Dynamic Objects, Mixed Arrays & Weak Types',
    phpExample: '$value = $object->{$methodName}();',
    rustEquivalent: 'PhpValue / PhpObject compatibility enum',
    rustExample: 'object.call_dynamic(&method_name, &[])?',
    supportStatus: 'compat_shim',
    notes: 'Used strictly when static analysis cannot prove fixed types; preserves exact PHP semantics.',
  },
];

export function matchLaravelMappingsForCode(phpSource: string): LaravelMappingRule[] {
  const matched: LaravelMappingRule[] = [];
  const lower = phpSource.toLowerCase();

  const addIf = (id: string, condition: boolean) => {
    if (!condition) return;
    const rule = LARAVEL_MAPPING_CATALOG.find((r) => r.id === id);
    if (rule && !matched.some((m) => m.id === id)) {
      matched.push(rule);
    }
  };

  addIf('laravel-service-provider', lower.includes('extends serviceprovider') || lower.includes('serviceprovider'));
  addIf('laravel-di-singleton', lower.includes('->singleton(') || lower.includes('->bind('));
  addIf(
    'laravel-facades',
    /\b(cache|log|db|event|gate|auth|route|storage|config)::/i.test(phpSource),
  );
  addIf('laravel-eloquent', /\b(eloquent|model|::where\(|::find\(|hasmany|belongsto)\b/i.test(phpSource));
  addIf('laravel-collections', /\bcollect\(|->filter\(|->map\(|->sum\(/i.test(phpSource));
  addIf('laravel-events', /\bevent::dispatch\(|shouldbroadcast/i.test(phpSource));
  addIf('laravel-jobs', /\bshouldqueue\b|\bdispatch\(/i.test(phpSource));
  addIf('laravel-middleware', /closure\s+\$next/i.test(phpSource));
  addIf('laravel-validation', /\bvalidator::make\(/i.test(phpSource));
  addIf('laravel-notifications', /->notify\(/i.test(phpSource));
  addIf('laravel-migrations', /\bschema::create\(/i.test(phpSource));
  addIf('php-dynamic-compat', /->\{\s*\$[a-z_][a-z0-9_]*\s*\}/i.test(phpSource));

  return matched;
}
