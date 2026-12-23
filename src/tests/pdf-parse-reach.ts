/**
 * Which PDF parses can the worker daemon run on its OWN thread? DISCOVERED
 * from the daemon's entry file, never listed.
 *
 * A module that is loaded is not a function that is run (CLAUDE.md rule 4),
 * and nearly every engine here holds a plain parse beside the injected reader
 * the daemon uses. So the walk is over DECLARATIONS, not modules: from the
 * entry's own statements, through every function, class or constant a reached
 * one mentions, asked of the type checker. A declaration that mentions a PDF
 * parser is a finding, with the path that reached it.
 *
 * TWO THINGS ARE NOT FOLLOWED, and the caller must justify each:
 *  - the right side of `x.key ?? plain`, the house form of an injected
 *    reader with a default, when `supplied` says the daemon supplies that
 *    key. Each is reported, so a stale entry can be seen;
 *  - the declarations named in `cut`.
 */
import type * as TS from "typescript";
import { createRequire } from "node:module";
import path from "node:path";
import { REPO_ROOT, rel, valueImportGraph } from "./spawn-sites";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;

/** One top-level declaration, or a module's own loose statements. */
interface Unit {
  /** `src/lib/x.ts#name`. */
  readonly id: string;
  readonly nodes: TS.Node[];
}

export interface ParseFinding {
  /** The parser's name: `PDFDocument.load`, `getDocument`, ... */
  readonly parser: string;
  /** From the entry to the declaration that calls it. */
  readonly path: readonly string[];
}

export interface ParseReach {
  readonly modules: number;
  /** Every declaration reached, by its id, with the path that reached it. */
  readonly reached: ReadonlyMap<string, readonly string[]>;
  readonly findings: readonly ParseFinding[];
  /** The `supplied` entries whose default was met and not followed. */
  readonly spared: ReadonlySet<string>;
}

/** pdf-lib's classes that read a file's syntax. */
const PDF_LIB_PARSERS = /^(?:PDF\w*Parser|ByteStream)$/;

const isTypeOnly = (node: TS.Node) =>
  ts.isTypeNode(node) ||
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  ts.isImportDeclaration(node) ||
  ts.isExportDeclaration(node) ||
  ts.isTypeParameterDeclaration(node);

export function pdfParseReach(options: {
  entry: string;
  /** Declarations not walked into, as `src/lib/x.ts#name`. */
  cut?: readonly string[];
  /** Injected readers the daemon supplies, as `CompressionDeps.repack`. */
  supplied?: readonly string[];
  /** Other text for a file of the graph: how a test plants a mutant. */
  overlay?: Readonly<Record<string, string>>;
  root?: string;
}): ParseReach {
  const root = options.root ?? REPO_ROOT;
  const files = valueImportGraph([options.entry], root);
  const compiler: TS.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    esModuleInterop: true,
    resolveJsonModule: true,
    jsx: ts.JsxEmit.Preserve,
    baseUrl: root,
    paths: { "@/*": ["./src/*"] },
    typeRoots: [path.join(REPO_ROOT, "node_modules", "@types")],
    types: ["node"],
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  };
  const host = ts.createCompilerHost(compiler, true);
  const overlay = new Map(
    Object.entries(options.overlay ?? {}).map(([file, text]) => [file, text]),
  );
  const seenOverlay = new Set<string>();
  const readFile = host.readFile.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (file) => overlay.get(rel(file, root)) ?? readFile(file);
  host.getSourceFile = (file, ...rest) => {
    const text = overlay.get(rel(file, root));
    if (text === undefined) return getSourceFile(file, ...rest);
    seenOverlay.add(rel(file, root));
    return ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  };
  const program = ts.createProgram(files, compiler, host);
  for (const file of overlay.keys())
    if (!seenOverlay.has(file))
      throw new Error(`the overlay names no file of the graph: ${file}`);
  const checker = program.getTypeChecker();

  // Every top-level declaration of our own files, by the statement it is in.
  const units = new Map<string, Unit>();
  const unitOf = new Map<TS.Node, Unit>();
  const loose: Unit[] = [];
  const ours = new Set<TS.SourceFile>();
  const add = (source: TS.SourceFile, name: string, node: TS.Node): Unit => {
    const id = `${rel(source.fileName, root)}#${name}`;
    let unit = units.get(id);
    if (!unit) units.set(id, (unit = { id, nodes: [] }));
    unit.nodes.push(node);
    unitOf.set(node, unit);
    return unit;
  };
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`not in the program: ${rel(file, root)}`);
    ours.add(source);
    for (const statement of source.statements) {
      if (isTypeOnly(statement)) continue;
      if (
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isEnumDeclaration(statement)) &&
        statement.name
      )
        add(source, statement.name.text, statement);
      else if (ts.isVariableStatement(statement))
        for (const each of statement.declarationList.declarations)
          add(source, each.name.getText(source), each);
      else {
        const unit = add(source, "(top level)", statement);
        if (!loose.includes(unit)) loose.push(unit);
      }
    }
  }

  const holder = (node: TS.Node | undefined): Unit | null => {
    for (let at = node; at; at = at.parent) {
      const unit = unitOf.get(at);
      if (unit) return unit;
      if (isTypeOnly(at)) return null;
    }
    return null;
  };

  /** What an identifier means, through imports, re-exports and `await import`. */
  const meaning = (id: TS.Identifier): TS.Declaration[] => {
    let symbol = ts.isShorthandPropertyAssignment(id.parent)
      ? checker.getShorthandAssignmentValueSymbol(id.parent)
      : checker.getSymbolAtLocation(id);
    if (!symbol) return [];
    if (symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const found = [...(symbol.declarations ?? [])];
    // `const { f } = await import("./x")`: the binding is local, its type is f.
    if (
      found.some((d) => ts.isBindingElement(d) || ts.isVariableDeclaration(d))
    )
      found.push(...(checker.getTypeAtLocation(id).symbol?.declarations ?? []));
    return found;
  };

  /**
   * What `x["key"]` means. The key is read by its type, so a constant that
   * holds the word is the word; a key that could be any string means every
   * parser `x` has.
   */
  const keyed = (owner: TS.Expression, key: TS.Expression) => {
    const type = checker.getApparentType(checker.getTypeAtLocation(owner));
    const at = checker.getTypeAtLocation(key);
    const parts = at.isUnion() ? at.types : [at];
    const symbols: TS.Symbol[] = [];
    for (const part of parts)
      if (part.isStringLiteral()) {
        const one = checker.getPropertyOfType(type, part.value);
        if (one) symbols.push(one);
      } else if (part.flags & (ts.TypeFlags.String | ts.TypeFlags.Any))
        symbols.push(
          ...checker
            .getPropertiesOfType(type)
            .filter((s) => (s.declarations ?? []).some((d) => parserOf(d))),
        );
    return symbols.flatMap(
      (symbol) =>
        (symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol
        ).declarations ?? [],
    );
  };

  const parserOf = (declaration: TS.Declaration): string | null => {
    const file = declaration.getSourceFile().fileName;
    const named = declaration as { name?: TS.Node };
    const name = named.name?.getText() ?? "";
    if (/node_modules\/pdf-lib\//.test(file)) {
      if (PDF_LIB_PARSERS.test(name)) return name;
      return name === "load" &&
        ts.isClassDeclaration(declaration.parent) &&
        declaration.parent.name?.text === "PDFDocument"
        ? "PDFDocument.load"
        : null;
    }
    return null;
  };

  const seen = new Map<Unit, readonly string[]>();
  const findings: ParseFinding[] = [];
  const supplied = new Set(options.supplied ?? []);
  const spared = new Set<string>();
  const cut = new Set(options.cut ?? []);
  for (const name of cut)
    if (!units.has(name)) throw new Error(`the cut names nothing: ${name}`);

  /** What `node` mentions: other declarations, and parsers. */
  const mentions = (
    node: TS.Node,
    onUnit: (unit: Unit) => void,
    onParser: (name: string) => void,
  ): void => {
    const follow = (declarations: readonly TS.Declaration[]): void => {
      for (const declaration of declarations) {
        const parser = parserOf(declaration);
        if (parser) onParser(parser);
        else if (ours.has(declaration.getSourceFile())) {
          const unit = holder(declaration);
          if (unit) onUnit(unit);
        }
      }
    };
    const visit = (at: TS.Node): void => {
      if (isTypeOnly(at)) return;
      if (ts.isElementAccessExpression(at)) {
        const key = at.argumentExpression;
        if (ts.isStringLiteralLike(key) && key.text === "getDocument")
          onParser("getDocument");
        follow(keyed(at.expression, key));
      }
      if (
        ts.isBinaryExpression(at) &&
        at.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ) {
        // `a.k ?? b.k ?? plain` parses as `(a.k ?? b.k) ?? plain`.
        let left: TS.Expression = at.left;
        while (
          ts.isBinaryExpression(left) &&
          left.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
        )
          left = left.right;
        if (ts.isPropertyAccessExpression(left)) {
          const type = checker.getNonNullableType(
            checker.getTypeAtLocation(left.expression),
          );
          const owner = (type.aliasSymbol ?? type.symbol)?.name ?? "?";
          const name = `${owner}.${left.name.text}`;
          if (supplied.has(name)) {
            spared.add(name);
            return visit(at.left);
          }
        }
      }
      if (ts.isIdentifier(at)) {
        // pdf.js is loaded untyped in places, so by its name as well.
        if (at.text === "getDocument" && !ts.isImportSpecifier(at.parent))
          onParser("getDocument");
        return follow(meaning(at));
      }
      ts.forEachChild(at, visit);
    };
    visit(node);
  };

  const walk = (from: Unit, trail: readonly string[]): void => {
    const queue: { unit: Unit; trail: readonly string[] }[] = [
      { unit: from, trail },
    ];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (seen.has(next.unit) || cut.has(next.unit.id)) continue;
      const here = [...next.trail, next.unit.id];
      seen.set(next.unit, here);
      const parsers = new Set<string>();
      for (const node of next.unit.nodes)
        mentions(
          node,
          (unit) => {
            if (!seen.has(unit)) queue.push({ unit, trail: here });
          },
          (name) => parsers.add(name),
        );
      for (const parser of parsers) findings.push({ parser, path: here });
    }
  };

  const entry = loose.find((u) => u.id.startsWith(rel(options.entry, root)));
  if (!entry) throw new Error("the entry file runs nothing");
  walk(entry, []);
  // Loading a module runs its loose statements, whoever loads it.
  for (const unit of loose) walk(unit, ["(on load)"]);

  return {
    modules: files.length,
    reached: new Map([...seen].map(([unit, trail]) => [unit.id, trail])),
    findings,
    spared,
  };
}
