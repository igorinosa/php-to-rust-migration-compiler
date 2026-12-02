import { PackageSource } from './types';

export const SAMPLE_PACKAGES: PackageSource[] = [
  {
    id: 'pure-billing-calc',
    name: 'Acme Billing Math',
    vendorPackage: 'acme/billing-math',
    version: '1.4.2',
    description: 'Pure strongly-typed PHP pricing, discount, and tax calculations (Priority Tier 1).',
    priorityTier: 1,
    priorityLabel: 'Tier 1 · Pure Typed PHP',
    phpVersion: '^8.3',
    laravelVersion: 'Standalone PHP',
    license: 'MIT',
    composerJson: `{
  "name": "acme/billing-math",
  "version": "1.4.2",
  "license": "MIT",
  "require": {
    "php": "^8.3"
  }
}`,
    phpCode: `<?php

namespace Acme\\Billing;

function calculateTotal(float $price, int $quantity): float {
    return $price * $quantity;
}

function applyDiscount(float $subtotal, float $rate): float {
    if ($rate < 0.0 || $rate > 0.9) {
        throw new \\InvalidArgumentException("Discount rate out of bounds");
    }
    $discount = $subtotal * $rate;
    return round($subtotal - $discount, 2);
}

function formatInvoiceSummary(string $customer, float $total): string {
    return strtoupper($customer) . ": $" . $total;
}`,
    dependencies: [
      {
        name: 'php',
        constraint: '^8.3',
        category: 'php',
        rustTarget: 'Rust 2024 std',
        targetStatus: 'native_crate',
      },
    ],
    tests: [
      {
        id: 't-calc-1',
        name: 'Calculate total for 3 items',
        entryFunction: 'calculateTotal',
        args: [19.5, 3],
        expectedBehavior: '58.5',
      },
      {
        id: 't-disc-1',
        name: 'Apply 20% discount',
        entryFunction: 'applyDiscount',
        args: [100.0, 0.2],
        expectedBehavior: '80',
      },
      {
        id: 't-disc-err',
        name: 'Reject invalid 150% discount',
        entryFunction: 'applyDiscount',
        args: [100.0, 1.5],
        expectedBehavior: 'Err(Domain error)',
      },
      {
        id: 't-fmt-1',
        name: 'Format customer invoice summary',
        entryFunction: 'formatInvoiceSummary',
        args: ['Ada Lovelace', 80],
        expectedBehavior: '"ADA LOVELACE: $80"',
      },
    ],
  },
  {
    id: 'laravel-payment-provider',
    name: 'Laravel Payment Provider',
    vendorPackage: 'laravel-pkg/payments',
    version: '2.1.0',
    description: 'Laravel ServiceProvider registering payment gateway singletons and fee calculation (Priority Tier 3).',
    priorityTier: 3,
    priorityLabel: 'Tier 3 · Laravel Contracts',
    phpVersion: '^8.2',
    laravelVersion: '^12.0',
    license: 'MIT',
    composerJson: `{
  "name": "laravel-pkg/payments",
  "version": "2.1.0",
  "license": "MIT",
  "require": {
    "php": "^8.2",
    "illuminate/support": "^12.0"
  }
}`,
    phpCode: `<?php

namespace App\\Providers;

use Illuminate\\Support\\ServiceProvider;
use App\\Contracts\\PaymentGateway;
use App\\Services\\StripeGateway;

interface PaymentGateway {
    public function charge(float $amount): float;
}

class StripeGateway implements PaymentGateway {
    public float $feeRate = 0.029;

    public function charge(float $amount): float {
        if ($amount <= 0.0) {
            throw new \\InvalidArgumentException("Charge amount must be positive");
        }
        return round($amount + ($amount * $this->feeRate), 2);
    }
}

class PaymentServiceProvider extends ServiceProvider {
    public function register(): void {
        $this->app->singleton(
            PaymentGateway::class,
            StripeGateway::class
        );
    }
}`,
    dependencies: [
      {
        name: 'illuminate/support',
        constraint: '^12.0',
        category: 'laravel',
        rustTarget: 'laravel_rust::Container',
        targetStatus: 'native_crate',
      },
    ],
    tests: [
      {
        id: 't-pay-1',
        name: 'StripeGateway calculates 2.9% fee',
        entryFunction: 'charge',
        className: 'StripeGateway',
        args: [100.0],
        expectedBehavior: '102.9',
      },
      {
        id: 't-pay-err',
        name: 'StripeGateway rejects negative charge',
        entryFunction: 'charge',
        className: 'StripeGateway',
        args: [-10.0],
        expectedBehavior: 'Err(Charge amount must be positive)',
      },
      {
        id: 't-pay-sp',
        name: 'ServiceProvider registers PaymentGateway singleton',
        entryFunction: 'register',
        className: 'PaymentServiceProvider',
        args: [],
        expectedBehavior: 'Registers PaymentGateway -> StripeGateway',
      },
    ],
  },
  {
    id: 'spatie-permission-guard',
    name: 'Permission & Role Guard',
    vendorPackage: 'spatie/laravel-permission',
    version: '6.9.0',
    description: 'Dependency-aware Laravel authorization package with collections and validation (Priority Tier 4).',
    priorityTier: 4,
    priorityLabel: 'Tier 4 · Eloquent & Collections',
    phpVersion: '^8.2',
    laravelVersion: '^11.0 || ^12.0',
    license: 'MIT',
    composerJson: `{
  "name": "spatie/laravel-permission",
  "version": "6.9.0",
  "license": "MIT",
  "require": {
    "php": "^8.2",
    "illuminate/auth": "^12.0",
    "illuminate/collections": "^12.0",
    "illuminate/validation": "^12.0"
  }
}`,
    phpCode: `<?php

namespace Spatie\\Permission;

use Illuminate\\Support\\Facades\\Validator;

class PermissionChecker {
    public function countActivePermissions(array $permissions): int {
        return count($permissions);
    }

    public function validateRolePayload(string $roleName): bool {
        if (strlen($roleName) < 2) {
            throw new \\InvalidArgumentException("Role name too short");
        }
        return true;
    }

    public function totalWeight(array $weights): float {
        return collect($weights)->sum();
    }
}`,
    dependencies: [
      {
        name: 'illuminate/auth',
        constraint: '^12.0',
        category: 'laravel',
        rustTarget: 'laravel_rust::auth',
        targetStatus: 'verified_package',
      },
      {
        name: 'illuminate/collections',
        constraint: '^12.0',
        category: 'laravel',
        rustTarget: 'laravel_rust::Collection',
        targetStatus: 'native_crate',
      },
      {
        name: 'illuminate/validation',
        constraint: '^12.0',
        category: 'laravel',
        rustTarget: 'laravel_rust::Validator',
        targetStatus: 'verified_package',
      },
    ],
    tests: [
      {
        id: 't-perm-1',
        name: 'Count active permissions list',
        entryFunction: 'countActivePermissions',
        className: 'PermissionChecker',
        args: [['edit-posts', 'publish-posts', 'delete-posts']],
        expectedBehavior: '3',
      },
      {
        id: 't-perm-2',
        name: 'Reject single-char role name',
        entryFunction: 'validateRolePayload',
        className: 'PermissionChecker',
        args: ['x'],
        expectedBehavior: 'Err(Role name too short)',
      },
      {
        id: 't-perm-3',
        name: 'Sum collection weights',
        entryFunction: 'totalWeight',
        className: 'PermissionChecker',
        args: [[10, 20, 15]],
        expectedBehavior: '45',
      },
    ],
  },
  {
    id: 'dynamic-method-dispatch',
    name: 'Dynamic Method Dispatch',
    vendorPackage: 'legacy/dynamic-router',
    version: '0.9.4',
    description: 'Demonstrates runtime $object->{$methodName}() dispatch requiring PhpValue shim or AI repair gate (Priority Tier 5).',
    priorityTier: 5,
    priorityLabel: 'Tier 5 · Dynamic PHP Fallback',
    phpVersion: '^8.1',
    laravelVersion: 'Standalone PHP',
    license: 'Apache-2.0',
    composerJson: `{
  "name": "legacy/dynamic-router",
  "version": "0.9.4",
  "license": "Apache-2.0",
  "require": {
    "php": "^8.1"
  }
}`,
    phpCode: `<?php

namespace Legacy\\Router;

function dispatchHandler(object $handler, string $methodName, string $payload): mixed {
    return $handler->{$methodName}($payload);
}`,
    dependencies: [
      {
        name: 'php',
        constraint: '^8.1',
        category: 'php',
        rustTarget: 'PhpValue compatibility shim',
        targetStatus: 'adapter_needed',
      },
    ],
    tests: [
      {
        id: 't-dyn-1',
        name: 'Dynamic method call flags compatibility divergence',
        entryFunction: 'dispatchHandler',
        args: [{}, 'handleOrder', 'order-42'],
        expectedBehavior: 'Requires static enum match or AI proposal',
      },
    ],
  },
  {
    id: 'runtime-eval-isolation',
    name: 'Unsafe Eval Isolation',
    vendorPackage: 'legacy/formula-eval',
    version: '0.3.0',
    description: 'Demonstrates safe isolation of eval() while converting safe typed functions natively (Priority Tier 6).',
    priorityTier: 6,
    priorityLabel: 'Tier 6 · Eval Isolation',
    phpVersion: '^8.0',
    laravelVersion: 'Standalone PHP',
    license: 'GPL-3.0-only',
    composerJson: `{
  "name": "legacy/formula-eval",
  "version": "0.3.0",
  "license": "GPL-3.0-only",
  "require": {
    "php": "^8.0"
  }
}`,
    phpCode: `<?php

namespace Legacy\\Formula;

function safeTax(float $amount, float $taxRate): float {
    return round($amount * (1.0 + $taxRate), 2);
}

function runRawFormula(string $code): mixed {
    return eval($code);
}`,
    dependencies: [
      {
        name: 'php',
        constraint: '^8.0',
        category: 'php',
        rustTarget: 'Isolated adapter boundary',
        targetStatus: 'adapter_needed',
      },
    ],
    tests: [
      {
        id: 't-eval-1',
        name: 'Safe tax function converts natively',
        entryFunction: 'safeTax',
        args: [50.0, 0.1],
        expectedBehavior: '55',
      },
      {
        id: 't-eval-2',
        name: 'Runtime eval() is cleanly isolated',
        entryFunction: 'runRawFormula',
        args: ['return 1 + 1;'],
        expectedBehavior: 'Err(IsolatedEval)',
      },
    ],
  },
];
