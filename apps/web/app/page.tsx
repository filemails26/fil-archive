"use client";
import {Button} from "@/components/ui/button";
import { useEffect, useState } from "react";
import { createClient, type Session } from "@supabase/supabase-js";
import {LogOut} from "lucide-react";
import {Skeleton} from "@/components/ui/skeleton";
import Theme from "./theme";
import Browser from "./browser";

export default function Home() {
  const [client] = useState(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    return url && key ? createClient(url, key, { auth: { flowType: "pkce" } }) : null;
  });
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((_event, current) => {
      setSession(current);
      setReady(true);
    });
    const params = new URLSearchParams(location.search);
    if (params.has("error_description")) setError(params.get("error_description") ?? "");
    return () => data.subscription.unsubscribe();
  }, [client]);

  async function signIn() {
    const { error } = await client!.auth.signInWithOAuth({
      provider: "google", options: { redirectTo: window.location.origin + "/" },
    });
    if (error) setError(error.message);
  }

  async function signOut() {
    const { error } = await client!.auth.signOut();
    if (error) setError(error.message);
  }

  return <main>
    <header><h1>Yesha's FIL Archive</h1><Theme/>
      {session && <Button variant="outline" className="icon-control" title="Sign out" aria-label="Sign out" onClick={() => void signOut()}><LogOut size={18}/></Button>}
    </header>
    {error && <p role="alert">{error}</p>}
    {!client ? <p>Configure the Supabase URL and publishable key to sign in.</p> :
      !ready ? <p role="status">Checking sign-inâ€¦</p> :
      session ? <Browser token={session.access_token}/> :
      <section className="signin"><h2>Open your archive</h2><p>Sign in with your approved Google account.</p><Button variant="outline" onClick={() => void signIn()}>Sign in with Google</Button></section>}
  </main>;
}
