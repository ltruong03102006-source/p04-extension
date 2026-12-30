import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..');

const SOURCE_DIRS = [
  'core',
  'collectors',
  'delivery',
  'persistence',
  'infrastructure',
  'features',
  'shared',
  'entrypoints',
];

const collectFiles = (dir: string): string[] => {
  if (!existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      results.push(fullPath);
    }
  }
  return results;
};

const extractImports = (source: string): string[] => {
  const imports: string[] = [];
  const regex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null = regex.exec(source);
  while (match !== null) {
    const specifier = match[1];
    if (specifier) {
      imports.push(specifier);
    }
    match = regex.exec(source);
  }
  return imports;
};

const resolveInternalImport = (
  fromFile: string,
  specifier: string,
): string | null => {
  let candidateBase: string;
  if (specifier.startsWith('@/')) {
    candidateBase = resolve(ROOT, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    candidateBase = resolve(dirname(fromFile), specifier);
  } else {
    return null;
  }

  const candidates = [
    candidateBase,
    `${candidateBase}.ts`,
    `${candidateBase}.tsx`,
    join(candidateBase, 'index.ts'),
    join(candidateBase, 'index.tsx'),
  ];
  return candidates.find((path) => existsSync(path) && statSync(path).isFile()) ?? null;
};

const getAllSourceFiles = (): string[] =>
  SOURCE_DIRS.flatMap((dir) => collectFiles(join(ROOT, dir)));

describe('Architecture verification', () => {
  it('enforces core isolation from React, WXT, Dexie, browser APIs, and outer layers', () => {
    const coreFiles = collectFiles(join(ROOT, 'core'));
    for (const file of coreFiles) {
      const imports = extractImports(readFileSync(file, 'utf8'));
      for (const specifier of imports) {
        expect(specifier).not.toMatch(/^(react|react-dom|wxt|dexie)/);
        expect(specifier).not.toMatch(
          /^@\/(collectors|delivery|persistence|infrastructure|features|entrypoints)/,
        );
      }
    }
  });

  it('keeps persistence isolated from React, WXT, UI, and collectors', () => {
    const persistenceFiles = collectFiles(join(ROOT, 'persistence'));
    for (const file of persistenceFiles) {
      const imports = extractImports(readFileSync(file, 'utf8'));
      for (const specifier of imports) {
        expect(specifier).not.toMatch(/^(react|react-dom|wxt)/);
        expect(specifier).not.toMatch(
          /^@\/(collectors|delivery|features|entrypoints)/,
        );
      }
    }
  });

  it('prevents collectors from importing delivery, UI, or browser APIs', () => {
    const collectorFiles = collectFiles(join(ROOT, 'collectors'));
    for (const file of collectorFiles) {
      const imports = extractImports(readFileSync(file, 'utf8'));
      for (const specifier of imports) {
        expect(specifier).not.toMatch(/^(react|react-dom|wxt)/);
        expect(specifier).not.toMatch(
          /^@\/(delivery|features|entrypoints|infrastructure)/,
        );
      }
    }
  });

  it('prevents delivery contracts from importing collectors or UI', () => {
    const deliveryFiles = collectFiles(join(ROOT, 'delivery'));
    for (const file of deliveryFiles) {
      const imports = extractImports(readFileSync(file, 'utf8'));
      for (const specifier of imports) {
        expect(specifier).not.toMatch(/^(react|react-dom|wxt)/);
        expect(specifier).not.toMatch(
          /^@\/(collectors|features|entrypoints|infrastructure)/,
        );
      }
    }
  });

  it('prevents UI entrypoints and features from importing collectors, delivery, or persistence', () => {
    const uiFiles = [
      ...collectFiles(join(ROOT, 'features')),
      ...collectFiles(join(ROOT, 'entrypoints', 'popup')),
      ...collectFiles(join(ROOT, 'entrypoints', 'sidepanel')),
    ];
    for (const file of uiFiles) {
      const imports = extractImports(readFileSync(file, 'utf8'));
      for (const specifier of imports) {
        expect(specifier).not.toMatch(
          /^@\/(collectors\/adapters|collectors\/registry|delivery|persistence)/,
        );
      }
    }
  });

  it('has no circular dependencies across internal modules', () => {
    const files = getAllSourceFiles();
    const graph = new Map<string, string[]>();

    for (const file of files) {
      const imports = extractImports(readFileSync(file, 'utf8'));
      const resolved = imports
        .map((specifier) => resolveInternalImport(file, specifier))
        .filter((target): target is string => target !== null);
      graph.set(file, resolved);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();

    const visit = (node: string, stack: string[]): void => {
      if (visited.has(node)) {
        return;
      }
      if (visiting.has(node)) {
        const cycle = [...stack, node].map((p) => relative(ROOT, p)).join(' -> ');
        throw new Error(`Circular dependency detected: ${cycle}`);
      }
      visiting.add(node);
      for (const next of graph.get(node) ?? []) {
        visit(next, [...stack, node]);
      }
      visiting.delete(node);
      visited.add(node);
    };

    for (const file of files) {
      visit(file, []);
    }
  });

  it('keeps minimal least-privilege permissions in wxt.config.ts', () => {
    const configSource = readFileSync(join(ROOT, 'wxt.config.ts'), 'utf8');
    expect(configSource).not.toContain('<all_urls>');
    expect(configSource).not.toContain('cookies');
    expect(configSource).not.toContain('webRequest');
    expect(configSource).not.toContain('debugger');
    expect(configSource).not.toContain('history');
    expect(configSource).not.toContain('unlimitedStorage');
    expect(configSource).toContain('https://cafef.vn/*');
    expect(configSource).toContain('https://fireant.vn/*');
    expect(configSource).toContain('https://24hmoney.vn/*');
    expect(configSource).toContain('https://api.24hmoney.vn/*');
    expect(configSource).toContain('https://enterprise.24hmoney.vn/*');
    expect(configSource).toContain('https://api-common-t19.24hmoney.vn/*');
  });

  it('does not register the mock adapter in the production background', () => {
    const backgroundSource = readFileSync(join(ROOT, 'entrypoints', 'background.ts'), 'utf8');
    expect(backgroundSource).not.toContain('new MockSourceAdapter()');
  });
});
