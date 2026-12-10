import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type UserRole = "employee" | "analyst";

export interface AuthConfig {
  mode: "local" | "cognito" | "supabase";
  client_id?: string;
  domain?: string;
  issuer?: string;
  url?: string;
  anon_key?: string;
  callback_url?: string;
  logout_url?: string;
}

export interface CurrentUser {
  sub: string;
  username: string;
  role: UserRole;
}

export interface AuthState {
  config: AuthConfig | null;
  user: CurrentUser | null;
  error: string;
}

let accessToken = "";
let authConfig: AuthConfig | null = null;
let supabaseClient: SupabaseClient | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function getAccessToken(): string {
  return accessToken;
}

export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function notifyUnauthorized(): void {
  accessToken = "";
  if (supabaseClient) void supabaseClient.auth.signOut({ scope: "local" });
  unauthorizedHandler?.();
}

function getSupabaseClient(): SupabaseClient {
  if (!authConfig?.url || !authConfig.anon_key) throw new Error("ReportDesk sign-in is not configured.");
  if (!supabaseClient) {
    supabaseClient = createClient(authConfig.url, authConfig.anon_key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    supabaseClient.auth.onAuthStateChange((_event, session) => {
      accessToken = session?.access_token || "";
    });
  }
  return supabaseClient;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomUrlSafe(byteCount = 32): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(byteCount)));
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return encodeBase64Url(new Uint8Array(digest));
}

function cleanCallbackUrl(): void {
  window.history.replaceState({}, document.title, "/");
}

function nonceFromIdToken(token: string): string | null {
  try {
    const payload = token.split(".")[1]?.replace(/-/g, "+").replace(/_/g, "/");
    if (!payload) return null;
    const decoded = JSON.parse(atob(payload)) as { nonce?: unknown };
    return typeof decoded.nonce === "string" ? decoded.nonce : null;
  } catch {
    return null;
  }
}

async function fetchMe(): Promise<CurrentUser> {
  const response = await fetch("/api/me", {
    headers: { Authorization: "Bearer " + accessToken },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(response.status === 401 ? "Your session has expired. Sign in again." : "Could not load your account.");
  return response.json() as Promise<CurrentUser>;
}

export async function initializeAuth(): Promise<AuthState> {
  accessToken = "";
  try {
    const response = await fetch("/api/auth/config", { cache: "no-store" });
    if (!response.ok) throw new Error("ReportDesk could not load its sign-in settings.");
    authConfig = await response.json() as AuthConfig;
    if (authConfig.mode === "local") {
      accessToken = "local-analyst";
      return { config: authConfig, user: await fetchMe(), error: "" };
    }

    if (authConfig.mode === "supabase") {
      const { data, error } = await getSupabaseClient().auth.getSession();
      if (error) throw new Error("Could not restore your sign-in session.");
      accessToken = data.session?.access_token || "";
      return { config: authConfig, user: accessToken ? await fetchMe() : null, error: "" };
    }

    const query = new URLSearchParams(window.location.search);
    const providerError = query.get("error_description") || query.get("error");
    const code = query.get("code");
    if (providerError || code) {
      try {
        const expectedState = sessionStorage.getItem("reportdesk.oauth.state");
        const returnedState = query.get("state");
        const verifier = sessionStorage.getItem("reportdesk.oauth.verifier");
        const expectedNonce = sessionStorage.getItem("reportdesk.oauth.nonce");
        if (providerError) throw new Error("Sign in was not completed. Please try again.");
        if (!expectedState || !returnedState || returnedState !== expectedState || !verifier || !expectedNonce) {
          throw new Error("The sign-in response could not be validated. Please try again.");
        }
        const tokenResponse = await fetch(authConfig.domain + "/oauth2/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: authConfig.client_id || "",
            code: code || "",
            redirect_uri: authConfig.callback_url || "",
            code_verifier: verifier,
          }),
          cache: "no-store",
        });
        if (!tokenResponse.ok) throw new Error("The identity provider rejected the sign-in response.");
        const tokens = await tokenResponse.json() as { access_token?: string; id_token?: string; token_type?: string };
        if (!tokens.access_token || tokens.token_type?.toLowerCase() !== "bearer" || nonceFromIdToken(tokens.id_token || "") !== expectedNonce) {
          throw new Error("The sign-in response could not be validated. Please try again.");
        }
        accessToken = tokens.access_token;
        return { config: authConfig, user: await fetchMe(), error: "" };
      } finally {
        sessionStorage.removeItem("reportdesk.oauth.state");
        sessionStorage.removeItem("reportdesk.oauth.verifier");
        sessionStorage.removeItem("reportdesk.oauth.nonce");
        cleanCallbackUrl();
      }
    }
    return { config: authConfig, user: null, error: "" };
  } catch (cause) {
    accessToken = "";
    return {
      config: authConfig,
      user: null,
      error: cause instanceof Error ? cause.message : "Could not initialize sign in.",
    };
  }
}

export async function signIn(email = "", password = ""): Promise<void> {
  if (!authConfig) throw new Error("Sign-in settings are not ready.");
  if (authConfig.mode === "local") return;
  if (authConfig.mode === "supabase") {
    const { data, error } = await getSupabaseClient().auth.signInWithPassword({ email, password });
    if (error || !data.session) throw new Error(error?.message || "Could not start your session.");
    accessToken = data.session.access_token;
    return;
  }
  const verifier = randomUrlSafe(64);
  const state = randomUrlSafe();
  const nonce = randomUrlSafe();
  sessionStorage.setItem("reportdesk.oauth.verifier", verifier);
  sessionStorage.setItem("reportdesk.oauth.state", state);
  sessionStorage.setItem("reportdesk.oauth.nonce", nonce);
  const challenge = await challengeFor(verifier);
  const authorizeUrl = new URL((authConfig.domain || "") + "/oauth2/authorize");
  authorizeUrl.search = new URLSearchParams({
    client_id: authConfig.client_id || "",
    response_type: "code",
    scope: "openid email profile",
    redirect_uri: authConfig.callback_url || "",
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
    nonce,
  }).toString();
  window.location.assign(authorizeUrl.toString());
}

export async function useLocalRole(role: UserRole): Promise<CurrentUser> {
  if (authConfig?.mode !== "local") throw new Error("Demo identities are only available in local development.");
  accessToken = role === "analyst" ? "local-analyst" : "local-employee";
  return fetchMe();
}

export function signOut(): void {
  accessToken = "";
  if (authConfig?.mode === "supabase" && supabaseClient) {
    void supabaseClient.auth.signOut().finally(() => unauthorizedHandler?.());
    return;
  }
  if (authConfig?.mode === "cognito" && authConfig.domain && authConfig.client_id && authConfig.logout_url) {
    const logoutUrl = new URL(authConfig.domain + "/logout");
    logoutUrl.search = new URLSearchParams({ client_id: authConfig.client_id, logout_uri: authConfig.logout_url }).toString();
    window.location.assign(logoutUrl.toString());
  } else {
    unauthorizedHandler?.();
  }
}
