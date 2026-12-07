"use client";
import {Button} from "@/components/ui/button";
import { useEffect, useRef, useState } from "react";
import { createClient, type Session } from "@supabase/supabase-js";
import {LogOut} from "lucide-react";
import {Skeleton} from "@/components/ui/skeleton";
import Theme from "./theme";
import Browser from "./browser";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

function browserAuthClient() {
  if (typeof window === "undefined" || !supabaseUrl || !supabaseKey) return null;
  // Keep a single client across React remounts and development hot reloads.
  const browser = window as Window & {filArchiveSupabase?: ReturnType<typeof createClient>};
  return browser.filArchiveSupabase ??= createClient(supabaseUrl, supabaseKey, {
    auth: {flowType:"pkce", detectSessionInUrl:false},
  });
}

export default function Home() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const callback = useRef<ReturnType<NonNullable<ReturnType<typeof browserAuthClient>>["auth"]["exchangeCodeForSession"]> | null>(null);

  useEffect(() => {
    const client = browserAuthClient();
    if (!client) return;
    const url = new URL(window.location.href);
    const code = url.searchParams.get("code");
    const flowId = url.searchParams.get("sb_flow_id");
    const providerError = url.searchParams.get("error_description") ?? url.searchParams.get("error");
    if (code && !providerError) {
      callback.current ??= client.auth.exchangeCodeForSession(code, flowId ? {flowId} : undefined);
    }
    let active = true;
    let exchanging = callback.current !== null;
    const { data } = client.auth.onAuthStateChange((_event, current) => {
      if (!active || exchanging) return;
      setSession(current);
      setReady(true);
    });
    if (code || providerError || callback.current) {
      for (const key of ["code", "sb_flow_id", "error", "error_code", "error_description"]) {
        url.searchParams.delete(key);
      }
      window.history.replaceState(window.history.state, "", url);
    }
    if (providerError) setError(providerError);
    if (callback.current) {
      callback.current.then(({data, error}) => {
        if (!active) return;
        exchanging = false;
        setSession(data.session);
        if (error || !data.session) setError(error?.message ?? "Google sign-in did not return a session. Please try again.");
        setReady(true);
      }).catch(() => {
        if (!active) return;
        exchanging = false;
        setError("Could not complete Google sign-in. Please try again.");
        setReady(true);
      });
    }
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  async function signIn() {
    const client = browserAuthClient();
    if (!client) return;
    setError("");
    const { error } = await client.auth.signInWithOAuth({
      provider: "google", options: { redirectTo: window.location.origin + "/" },
    });
    if (error) setError(error.message);
  }

  async function signOut() {
    const client = browserAuthClient();
    if (!client) return;
    const { error } = await client.auth.signOut();
    if (error) setError(error.message);
  }

  return <main>
    <header><h1>Yesha's FIL Archive</h1><Theme/>
      {session && <Button variant="outline" className="icon-control" title="Sign out" aria-label="Sign out" onClick={() => void signOut()}><LogOut size={18}/></Button>}
    </header>
    {error && <p role="alert">{error}</p>}
    {!supabaseUrl || !supabaseKey ? <p>Configure the Supabase URL and publishable key to sign in.</p> :
      !ready ? <p role="status">Checking sign-in...</p> :
      session ? <Browser token={session.access_token}/> :
      <section className="signin"><h2>Open your archive</h2><p>Sign in with your approved Google account.</p><Button variant="outline" onClick={() => void signIn()}>Sign in with Google</Button></section>}
  </main>;
}
