// TEST TOOLING: a mechanical scan (TypeScript compiler API, type checker) of every database write that
// a server action can reach in lib/. Used by scripts/test-tx-options.ts (section 1c).
//
// Entry points: every exported function of a "use server" file in lib/. Edges: every reference to a
// function declared in lib/ (calls and functions passed as values, e.g. run(slug, addTable)), followed
// transitively. A WRITE is:
//   - a Prisma model call `<client>.<model>.<create|update|upsert|delete|createMany|updateMany|deleteMany|
//     createManyAndReturn|updateManyAndReturn>(...)`, where <client> is typed as a Prisma client or
//     transaction client (checker type text);
//   - a `$executeRaw` / `$queryRaw` (tagged or Unsafe) whose SQL writes (INSERT/UPDATE/DELETE) or takes a
//     row or advisory lock (FOR UPDATE / NO KEY UPDATE / SHARE / KEY SHARE, pg_*advisory*).
// Classification of each write:
//   GATED          lexically inside an interactive `$transaction(async (tx) => ...)` callback that calls
//                  gateRestaurant(...) BEFORE the write; or inside a helper whose client is a parameter
//                  and EVERY call site of that helper is itself gated (recursively);
//   GATE           the gate's own statements (lib/restaurant-lock.ts);
//   UNGATED-SINGLE one model call on the global client, outside any transaction (one statement; the test
//                  in scripts/test-reset-concurrency.ts family (ix) proves it at runtime);
//   UNGATED-TX     inside a transaction that does not call the gate first (or an array $transaction);
//   UNGATED-HELPER a helper whose client is a parameter, with at least one call site that is not gated.
// Everything that is not GATED/GATE must be on the caller's allow-list with a reason, or the test fails.
import { join, relative } from "node:path";
import { readdirSync } from "node:fs";
import ts from "typescript";

export type WriteKind = "GATED" | "GATE" | "UNGATED-SINGLE" | "UNGATED-TX" | "UNGATED-HELPER";
export type WriteSite = { key: string; file: string; line: number; fn: string; what: string; kind: WriteKind; why: string };

const MODEL_WRITES = new Set(["create", "update", "upsert", "delete", "createMany", "updateMany", "deleteMany", "createManyAndReturn", "updateManyAndReturn"]);
const RAW = new Set(["$executeRaw", "$queryRaw", "$executeRawUnsafe", "$queryRawUnsafe"]);
const RAW_WRITES = /\b(INSERT\s+INTO|UPDATE\s+"|DELETE\s+FROM)|FOR\s+(UPDATE|NO\s+KEY\s+UPDATE|SHARE|KEY\s+SHARE)\b|pg_(try_)?advisory/i;

function libFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return /generated|node_modules/.test(p) ? [] : libFiles(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration;
const isFn = (n: ts.Node): n is Fn => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n);

export function scanDemoWrites(root = process.cwd()) {
  const cfgPath = join(root, "tsconfig.json");
  const cfg = ts.parseJsonConfigFileContent(ts.readConfigFile(cfgPath, ts.sys.readFile).config, ts.sys, root);
  const files = libFiles(join(root, "lib"));
  const program = ts.createProgram(files, { ...cfg.options, noEmit: true, incremental: false });
  const checker = program.getTypeChecker();
  const rel = (f: string) => relative(root, f).split("\\").join("/");
  const inLib = (sf: ts.SourceFile) => rel(sf.fileName).startsWith("lib/") && !sf.fileName.includes("generated");

  // The declaration (function-like node) a reference resolves to, if it is a function in lib/.
  const fnOf = (id: ts.Node): Fn | null => {
    let sym = checker.getSymbolAtLocation(id);
    if (!sym) return null;
    if (sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    for (const d of sym.declarations ?? []) {
      if (!inLib(d.getSourceFile())) continue;
      if (isFn(d)) return d;
      if (ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) return d.initializer;
    }
    return null;
  };
  const nameOf = (f: Fn): string => {
    if ((ts.isFunctionDeclaration(f) || ts.isMethodDeclaration(f)) && f.name) return f.name.getText();
    if (ts.isVariableDeclaration(f.parent) && ts.isIdentifier(f.parent.name)) return f.parent.name.text;
    return "(anonymous)";
  };
  const outerFn = (n: ts.Node): Fn | null => {
    let best: Fn | null = null;
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (isFn(p)) best = p;
    return best;
  };
  const enclosingFns = (n: ts.Node): Fn[] => { const out: Fn[] = []; for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (isFn(p)) out.push(p); return out; };

  // 1. Entry points and reachability.
  const entries: Fn[] = [];
  for (const sf of program.getSourceFiles().filter(inLib)) {
    const first = sf.statements[0];
    if (!(first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use server")) continue;
    for (const st of sf.statements) {
      const exported = ts.canHaveModifiers(st) && (ts.getModifiers(st) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!exported) continue;
      if (ts.isFunctionDeclaration(st)) entries.push(st);
      if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) entries.push(d.initializer);
    }
  }
  const reached = new Set<Fn>();
  const edges = new Map<Fn, Set<Fn>>(); // function -> the lib functions it references
  const callSites = new Map<Fn, ts.CallExpression[]>(); // helper -> the calls that invoke it
  const queue = [...entries];
  while (queue.length) {
    const f = queue.pop()!;
    if (reached.has(f)) continue;
    reached.add(f);
    const visit = (n: ts.Node) => {
      if (ts.isIdentifier(n) && n !== (f as { name?: ts.Node }).name) {
        const target = fnOf(n);
        if (target && target !== f) {
          queue.push(target);
          if (!edges.has(f)) edges.set(f, new Set());
          edges.get(f)!.add(target);
          if (ts.isCallExpression(n.parent) && n.parent.expression === n) callSites.set(target, [...(callSites.get(target) ?? []), n.parent]);
        }
      }
      ts.forEachChild(n, visit);
    };
    if (f.body) visit(f.body);
  }
  // Every call site of every lib function (also outside the reached set), for the helper rule.
  for (const sf of program.getSourceFiles().filter(inLib)) {
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const target = fnOf(ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression);
        if (target && !(callSites.get(target) ?? []).includes(n)) callSites.set(target, [...(callSites.get(target) ?? []), n]);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  const reachedOuter = (n: ts.Node) => enclosingFns(n).some((f) => reached.has(f));

  // 2. Gate context of a node: inside an interactive $transaction callback that calls the gate before it.
  const txCallbackOf = (n: ts.Node): ts.ArrowFunction | ts.FunctionExpression | null => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isCallExpression(p.parent) && p.parent.arguments[0] === p
        && ts.isPropertyAccessExpression(p.parent.expression) && p.parent.expression.name.text === "$transaction") return p;
    }
    return null;
  };
  const gateBefore = (cb: ts.Node, pos: number) => {
    let found = false;
    const visit = (n: ts.Node) => {
      if (found) return;
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "gateRestaurant" && n.getStart() < pos) found = true;
      ts.forEachChild(n, visit);
    };
    visit(cb);
    return found;
  };
  const inArrayTx = (n: ts.Node) => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (ts.isArrayLiteralExpression(p) && ts.isCallExpression(p.parent) && ts.isPropertyAccessExpression(p.parent.expression) && p.parent.expression.name.text === "$transaction") return true;
    }
    return false;
  };
  // A node is gated if its tx callback gates first, or its innermost function takes the client as a
  // parameter and every call of that function is gated.
  const memo = new Map<Fn, boolean>();
  const helperGated = (f: Fn, depth = 0): boolean => {
    if (memo.has(f)) return memo.get(f)!;
    if (depth > 20) return false;
    memo.set(f, false); // cycles: not proven
    const sites = callSites.get(f) ?? [];
    const ok = sites.length > 0 && sites.every((c) => nodeGated(c, depth + 1));
    memo.set(f, ok);
    return ok;
  };
  const nodeGated = (n: ts.Node, depth = 0): boolean => {
    const cb = txCallbackOf(n);
    if (cb) return gateBefore(cb, n.getStart());
    const inner = enclosingFns(n)[0];
    if (!inner) return false;
    return inner.parameters.length > 0 && helperGated(inner, depth);
  };

  // 3. The writes.
  const sites: WriteSite[] = [];
  for (const sf of program.getSourceFiles().filter(inLib)) {
    const file = rel(sf.fileName);
    const add = (n: ts.Node, what: string, receiver: ts.Expression | null) => {
      if (!reachedOuter(n)) return;
      const fns = enclosingFns(n);
      const fn = fns.length ? nameOf(fns[fns.length - 1]) : "(module)";
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
      let kind: WriteKind;
      let why: string;
      const recvIsParam = receiver && ts.isIdentifier(receiver) && (() => { const s = checker.getSymbolAtLocation(receiver); return !!s?.valueDeclaration && ts.isParameter(s.valueDeclaration); })();
      if (file === "lib/restaurant-lock.ts") { kind = "GATE"; why = "the gate itself"; }
      else if (txCallbackOf(n)) {
        const g = gateBefore(txCallbackOf(n)!, n.getStart());
        kind = g ? "GATED" : "UNGATED-TX"; why = g ? "transaction callback calls gateRestaurant first" : "transaction callback without gateRestaurant before this write";
      } else if (inArrayTx(n)) { kind = "UNGATED-TX"; why = "array $transaction (no gate possible)"; }
      else if (recvIsParam) {
        const g = nodeGated(n);
        kind = g ? "GATED" : "UNGATED-HELPER"; why = g ? "client is a parameter; every call site is gated" : "client is a parameter; a call site is not gated";
      } else { kind = "UNGATED-SINGLE"; why = "one call on the global client, outside any transaction"; }
      sites.push({ key: `${file} ${fn} ${what}`, file, line, fn, what, kind, why });
    };
    const visit = (n: ts.Node) => {
      // <client>.<model>.<write>(...)
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && MODEL_WRITES.has(n.expression.name.text)
        && ts.isPropertyAccessExpression(n.expression.expression)) {
        const client = n.expression.expression.expression;
        const t = checker.typeToString(checker.getTypeAtLocation(client));
        if (/PrismaClient|TransactionClient|Omit<.*\$transaction|Tx\b|DefaultArgs/.test(t)) add(n, `${n.expression.expression.name.text}.${n.expression.name.text}`, client);
      }
      // $executeRaw`...` / $queryRaw`...`
      if (ts.isTaggedTemplateExpression(n) && ts.isPropertyAccessExpression(n.tag) && RAW.has(n.tag.name.text) && RAW_WRITES.test(n.template.getText())) {
        const sql = n.template.getText().replace(/\s+/g, " ");
        const m = /(INSERT\s+INTO\s+"?\w+"?|UPDATE\s+"\w+"|DELETE\s+FROM\s+"?\w+"?|FOR\s+(NO\s+KEY\s+UPDATE|KEY\s+SHARE|UPDATE|SHARE)|pg_\w*advisory\w*)/i.exec(sql);
        add(n, `${n.tag.name.text} ${m ? m[0] : "?"}`, n.tag.expression);
      }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && RAW.has(n.expression.name.text) && n.arguments[0] && RAW_WRITES.test(n.arguments[0].getText())) add(n, `${n.expression.name.text}(...)`, n.expression.expression);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  // The write hook (scripts/test-demo-throttle.ts): from each server action, which of the named functions
  // it reaches, walking the call graph WITHOUT entering the `stop` functions (so a plain helper reached
  // only through a hook does not count as reached directly).
  const reachFrom = (entry: Fn, stop: Set<string>) => {
    const seen = new Set<Fn>();
    const names = new Set<string>();
    const q = [entry];
    while (q.length) {
      const f = q.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      for (const t of edges.get(f) ?? []) {
        const name = `${rel(t.getSourceFile().fileName)} ${nameOf(t)}`;
        names.add(name);
        if (!stop.has(name)) q.push(t);
      }
    }
    return names;
  };
  const actions = entries.map((e) => ({ key: `${rel(e.getSourceFile().fileName)} ${nameOf(e)}`, reach: (stop: Set<string>) => reachFrom(e, stop) }));
  return { entries: entries.map((e) => `${rel(e.getSourceFile().fileName)} ${nameOf(e)}`), reached: reached.size, sites, outerFn, actions };
}
