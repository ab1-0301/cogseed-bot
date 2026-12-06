// Enforce the source contract, including type-only edges and literal dynamic imports.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const roots = ['src/main', 'src/shared'];
const files = roots.flatMap(root => fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.[cm]?[jt]s$/.test(entry.name))
  .map(entry => path.resolve(entry.parentPath, entry.name))).sort();
const graph = new Map(files.map(file => [file, new Set()]));
const failures = [], counts = { anyTypes: 0, emptyCatches: 0, moduleLets: 0, consoleUses: 0, syncFs: 0, tsIgnores: 0 };
let lines = 0, largest = { file: '', lines: 0 };
const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, resolveJsonModule: true, allowJs: true };
for (const file of files) {
  const source = fs.readFileSync(file, 'utf8'), tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const loc = source.split(/\r?\n/).length - Number(source.endsWith('\n'));
  lines += loc;
  if (loc > largest.lines) largest = { file: path.relative('.', file), lines: loc };
  const fsObjects = new Set(), syncNames = new Set();
  function edge(specifier) {
    if (!specifier?.startsWith('.')) return;
    const target = ts.resolveModuleName(specifier, file, options, ts.sys).resolvedModule?.resolvedFileName;
    if (graph.has(target)) graph.get(file).add(target);
    if (!target) failures.push(file + ' unresolved ' + specifier);
  }
  function flag(kind, node) {
    counts[kind]++;
    failures.push(path.relative('.', file) + ':' + (tree.getLineAndCharacterOfPosition(node.getStart()).line + 1) + ' ' + kind);
  }
  for (const directive of tree.commentDirectives ?? []) {
    if (directive.type !== ts.CommentDirectiveType.Ignore) continue;
    counts.tsIgnores++;
    failures.push(path.relative('.', file) + ':' + (tree.getLineAndCharacterOfPosition(directive.range.pos).line + 1) + ' @ts-ignore');
  }
  for (const node of tree.statements) {
    if (ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Let)) flag('moduleLets', node);
    if (!ts.isImportDeclaration(node) || !['node:fs', 'fs'].includes(node.moduleSpecifier.text)) continue;
    const clause = node.importClause;
    if (clause?.name) fsObjects.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) fsObjects.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements)
      if ((binding.propertyName ?? binding.name).text.endsWith('Sync')) syncNames.add(binding.name.text);
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) edge(node.moduleSpecifier?.text);
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) edge(node.argument.literal.text);
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === 'require') edge(node.arguments[0]?.text);
      if (syncNames.has(node.expression.getText())) flag('syncFs', node);
    }
    if (node.kind === ts.SyntaxKind.AnyKeyword) flag('anyTypes', node);
    if (ts.isCatchClause(node) && !node.block.statements.length) flag('emptyCatches', node);
    if (ts.isPropertyAccessExpression(node)) {
      if (node.expression.getText() === 'console' || node.expression.getText() === 'globalThis.console') flag('consoleUses', node);
      if (fsObjects.has(node.expression.getText()) && node.name.text.endsWith('Sync')) flag('syncFs', node);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}
const done = new Set(), visiting = new Set(), cycles = [];
function check(file, trail) {
  if (visiting.has(file)) { cycles.push([...trail.slice(trail.indexOf(file)), file].map(f => path.relative('.', f))); return; }
  if (done.has(file)) return;
  visiting.add(file);
  for (const dependency of graph.get(file)) check(dependency, [...trail, file]);
  visiting.delete(file);
  done.add(file);
}
for (const file of files) check(file, []);
process.stdout.write(JSON.stringify({ files: files.length, lines, importEdges: [...graph.values()].reduce((n, edges) => n + edges.size, 0),
  cycles: cycles.length, ...counts, largest }, null, 2) + '\n');
if (cycles.length || failures.length || largest.lines >= 350) {
  process.stderr.write(JSON.stringify({ cycles, failures, lineLimit: 349 }) + '\n');
  process.exitCode = 1;
}
