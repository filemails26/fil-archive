import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import { createClient } from "@supabase/supabase-js";

export function needed(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment setting ${name}`);
  return value;
}

const keysets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export async function session(request: Request) {
  const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const url = needed("NEXT_PUBLIC_SUPABASE_URL");
  const issuer = process.env.SUPABASE_JWT_ISSUER ?? url.replace(/\/$/, "") + "/auth/v1";
  let email: string | undefined;
  try {
    const { alg } = decodeProtectedHeader(token);
    if (alg === "ES256") {
      const endpoint = process.env.SUPABASE_JWKS_URL ?? issuer + "/.well-known/jwks.json";
      let keys = keysets.get(endpoint);
      if (!keys) {
        keys = createRemoteJWKSet(new URL(endpoint));
        keysets.set(endpoint, keys);
      }
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ["ES256"], issuer, audience: "authenticated",
        requiredClaims: ["exp", "sub", "role"],
      });
      if (payload.role !== "authenticated" || !payload.sub ||
          !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(payload.sub)) return null;
      email = typeof payload.email === "string" ? payload.email : undefined;
    } else if (alg === "HS256" && process.env.NODE_ENV === "development" &&
               ["localhost", "127.0.0.1"].includes(new URL(url).hostname)) {
      // The default CLI stack can still issue legacy tokens. Ask local Auth to validate them.
      const auth = createClient(url, needed("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      }).auth;
      const { data, error } = await auth.getUser(token);
      if (!error && data.user.role === "authenticated" && data.user.email_confirmed_at)
        email = data.user.email;
    }
  } catch {
    return null;
  }
  if (!email) return null;
  const allowed = (process.env.ARCHIVE_ALLOWED_EMAILS ?? "").split(",");
  return allowed.some(value => value.trim().toLowerCase() === email.toLowerCase()) ? email : null;
}
