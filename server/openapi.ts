import { version } from "../package.json";
import docs from "../shared/i18n/en/openapi";

export type Schema = Record<string, unknown>;
export const text = { type: "string" } as const;
export const integer = { type: "integer" } as const;
export const boolean = { type: "boolean" } as const;
export const object = (properties: Record<string, Schema>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  ...(required.length && { required }),
});
export const array = (items: Schema) => ({ type: "array", items });
export const nullable = (schema: Schema) => ({ anyOf: [schema, { type: "null" }] });

type Media = { schema: Schema; examples?: Record<string, { value: unknown }> };
type ApiResponse = {
  description: string;
  content?: Record<string, Media>;
  headers?: Record<string, { schema: Schema }>;
};
type Parameter = { name: string; in: "path" | "query"; required?: boolean; explode?: boolean; schema: Schema };
type Operation = {
  tags: string[];
  summary: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: { required?: boolean; content: Record<string, Media> };
  responses: Record<string, ApiResponse>;
  security?: readonly Record<string, string[]>[];
};
export type ApiEndpoint = { method: "GET" | "POST"; path: string; operation: Operation };

export const query = (name: string, schema: Schema, required = false): Parameter => ({
  name,
  in: "query",
  required,
  schema,
});
export const json = (schema: Schema, description = docs.ok): ApiResponse => ({
  description,
  content: { "application/json": { schema } },
});
export const jsonBody = (schema: Schema) => ({ required: true, content: { "application/json": { schema } } });

const securitySchemes = {
  ListenBrainzToken: { type: "apiKey", in: "header", name: "Authorization", description: docs.lbToken },
  ListenBrainzQueryToken: { type: "apiKey", in: "query", name: "token" },
} as const;
export const listenBrainzAuth = Object.keys(securitySchemes).map((name) => ({ [name]: [] }));

export function openApiHandler(endpoints: readonly ApiEndpoint[]) {
  const paths: Record<string, Partial<Record<"get" | "post", Operation>>> = {};
  for (const { method, path, operation } of endpoints) {
    const template = path.replace(/:(\w+)/g, "{$1}");
    const item = (paths[template] ??= {});
    const verb = method === "GET" ? "get" : "post";
    if (item[verb]) throw new Error(`Duplicate OpenAPI operation: ${method} ${template}`);
    const parameters: Parameter[] = Array.from(path.matchAll(/:(\w+)/g), (match) => ({
      name: match[1]!,
      in: "path",
      required: true,
      schema: text,
    }));
    parameters.push(...(operation.parameters ?? []));
    item[verb] = { ...operation, ...(parameters.length && { parameters }) };
  }

  const body = JSON.stringify({
    openapi: "3.1.1",
    info: { title: docs.title, version },
    externalDocs: { url: "/developers" },
    servers: [{ url: "/" }],
    paths,
    components: { securitySchemes },
  });
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Language": "en",
    "Cache-Control": "public, max-age=3600",
  };
  return (req: Request) => {
    if (req.method === "HEAD") return new Response(null, { headers });
    if (req.method === "GET") return new Response(body, { headers });
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  };
}
