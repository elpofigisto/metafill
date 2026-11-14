// Minimal App Store Connect REST API client. fastlane `deliver` covers the app
// listing, but it can't touch in-app purchase localizations or read customer
// reviews, and metafill runs it with screenshot uploads off, so those go
// straight to the API with the same .p8 key metafill already uses.

import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { Credentials } from "./types";

const API_ROOT = "https://api.appstoreconnect.apple.com";
// Apple rejects tokens that live longer than 20 minutes.
const TOKEN_TTL_SECONDS = 19 * 60;

export interface AscResource<A = Record<string, unknown>> {
  type: string;
  id: string;
  attributes: A;
  relationships?: Record<string, { data?: { type: string; id: string } | null }>;
}

interface AscListResponse<A> {
  data: AscResource<A>[];
  included?: AscResource[];
  links?: { next?: string };
}

export interface AscClient {
  /** One resource (e.g. a to-one relationship) together with its `include=` resources. */
  get<A>(apiPath: string): Promise<{ data: AscResource<A>; included: AscResource[] }>;
  list<A>(pathOrUrl: string): Promise<AscResource<A>[]>;
  /** Every page of a list together with the resources asked for via `include=`. */
  listWithIncluded<A>(pathOrUrl: string): Promise<{ data: AscResource<A>[]; included: AscResource[] }>;
  send<A>(method: "POST" | "PATCH", apiPath: string, body: unknown): Promise<AscResource<A>>;
  /** For calls that answer 204 No Content: deletes and relationship updates. */
  call(method: "PATCH" | "DELETE", apiPath: string, body?: unknown): Promise<void>;
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function signToken(creds: Credentials, privateKey: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "ES256", kid: creds.apiKeyId, typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({
      iss: creds.apiIssuerId,
      iat: now,
      exp: now + TOKEN_TTL_SECONDS,
      aud: "appstoreconnect-v1",
    }),
  );
  const signature = createSign("SHA256")
    .update(`${header}.${payload}`)
    .sign({ key: privateKey, dsaEncoding: "ieee-p1363" });

  return `${header}.${payload}.${base64Url(signature)}`;
}

/** An App Store Connect API failure, with the HTTP status for callers that branch on it (e.g. 404). */
export class AscApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AscApiError";
  }
}

// Apple's error body is { errors: [{ title, detail }] }; surface the details.
function describeError(status: number, body: unknown): string {
  const errors =
    body && typeof body === "object" && Array.isArray((body as { errors?: unknown }).errors)
      ? ((body as { errors: Array<{ title?: string; detail?: string }> }).errors)
      : [];
  const details = errors.map((error) => error.detail || error.title).filter(Boolean);

  return `App Store Connect API ${status}: ${details.join("; ") || "request failed"}`;
}

export async function createAscClient(
  creds: Credentials,
  rootDir: string = process.cwd(),
): Promise<AscClient> {
  const keyPath = creds.apiKeyPath?.trim();

  if (!keyPath || !creds.apiKeyId || !creds.apiIssuerId) {
    throw new Error(
      "This needs an App Store Connect API key: set Key ID, Issuer ID, and the .p8 key path in Settings.",
    );
  }

  if (keyPath.toLowerCase().endsWith(".json")) {
    throw new Error("This needs the raw .p8 key path, not a fastlane JSON descriptor.");
  }

  const privateKey = await readFile(path.resolve(rootDir, keyPath), "utf8");
  let token = "";
  let tokenExpiresAt = 0;

  function authHeader(): string {
    // Refresh a minute early so long pushes never send an expired token.
    if (Date.now() / 1000 > tokenExpiresAt - 60) {
      token = signToken(creds, privateKey);
      tokenExpiresAt = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
    }
    return `Bearer ${token}`;
  }

  async function request(method: string, url: string, body?: unknown): Promise<unknown> {
    const response = await fetch(url.startsWith("http") ? url : `${API_ROOT}${url}`, {
      method,
      headers: {
        Authorization: authHeader(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const json: unknown = text ? JSON.parse(text) : {};

    if (!response.ok) {
      throw new AscApiError(response.status, describeError(response.status, json));
    }

    return json;
  }

  async function listWithIncluded<A>(pathOrUrl: string) {
    const data: AscResource<A>[] = [];
    const included: AscResource[] = [];
    let next: string | undefined = pathOrUrl;

    while (next) {
      const page = (await request("GET", next)) as AscListResponse<A>;
      data.push(...page.data);
      included.push(...(page.included ?? []));
      next = page.links?.next;
    }

    return { data, included };
  }

  return {
    async get<A>(apiPath: string) {
      const result = (await request("GET", apiPath)) as { data: AscResource<A>; included?: AscResource[] };
      return { data: result.data, included: result.included ?? [] };
    },
    async list<A>(pathOrUrl: string) {
      return (await listWithIncluded<A>(pathOrUrl)).data;
    },
    listWithIncluded,
    async send<A>(method: "POST" | "PATCH", apiPath: string, body: unknown) {
      const result = (await request(method, apiPath, body)) as { data: AscResource<A> };
      return result.data;
    },
    async call(method: "PATCH" | "DELETE", apiPath: string, body?: unknown) {
      await request(method, apiPath, body);
    },
  };
}
