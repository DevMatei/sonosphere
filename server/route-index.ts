export type IndexedRoute = {
  method: string;
  re: RegExp;
  key: string;
};

const LITERAL = /^[A-Za-z0-9_-]+$/;

export function routeKey(pattern: string): string {
  const segments: string[] = [];
  for (const segment of pattern.split("/").slice(1)) {
    if (!LITERAL.test(segment)) break;
    segments.push(segment);
  }
  return segments.length ? `/${segments.join("/")}` : "";
}

export function compilePath(path: string, prefix = ""): { re: RegExp; key: string } {
  const pattern = prefix + path.replace(/:\w+/g, "([^/]+)");
  return { re: new RegExp(`^${pattern}$`), key: routeKey(pattern) };
}

type Entry<R extends IndexedRoute> = { route: R; seq: number };
type Node<R extends IndexedRoute> = {
  children: Map<string, Node<R>>;
  buckets: Map<string, Entry<R>[]>;
};

const node = <R extends IndexedRoute>(): Node<R> => ({ children: new Map(), buckets: new Map() });

export class RouteIndex<R extends IndexedRoute> {
  private root = node<R>();
  private seq = 0;

  add(route: R) {
    let current = this.root;
    for (const segment of route.key.split("/").slice(1)) {
      let child = current.children.get(segment);
      if (!child) {
        child = node();
        current.children.set(segment, child);
      }
      current = child;
    }
    const bucket = current.buckets.get(route.method);
    const entry = { route, seq: this.seq++ };
    if (bucket) bucket.push(entry);
    else current.buckets.set(route.method, [entry]);
  }

  include(other: RouteIndex<R>) {
    this.merge(this.root, other.root, this.seq);
    this.seq += other.seq;
  }

  private merge(target: Node<R>, source: Node<R>, offset: number) {
    for (const [method, bucket] of source.buckets) {
      const entries = bucket.map((entry) => ({ route: entry.route, seq: entry.seq + offset }));
      const mine = target.buckets.get(method);
      if (mine) mine.push(...entries);
      else target.buckets.set(method, entries);
    }
    for (const [segment, child] of source.children) {
      let mine = target.children.get(segment);
      if (!mine) {
        mine = node();
        target.children.set(segment, mine);
      }
      this.merge(mine, child, offset);
    }
  }

  candidates(method: string, pathname: string): R[] {
    const entries: Entry<R>[] = [];
    let current = this.root;
    const root = current.buckets.get(method);
    if (root) entries.push(...root);
    for (const segment of pathname.split("/").slice(1)) {
      const child = current.children.get(segment);
      if (!child) break;
      current = child;
      const bucket = current.buckets.get(method);
      if (bucket) entries.push(...bucket);
    }
    return entries.sort((a, b) => a.seq - b.seq).map((entry) => entry.route);
  }
}
