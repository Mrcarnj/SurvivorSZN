"use client";

import { useState } from "react";
import { signInWithPoolPassword } from "@/actions/auth";
import { supabaseBrowser } from "@/lib/supabase/client";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<"password" | "link" | null>(null);

  async function signIn() {
    setBusy("password");
    setErr(null);
    try {
      const r = await signInWithPoolPassword(email, password);
      if (r.ok) {
        // Full load, so the server renders the board with the new session.
        window.location.assign("/");
        return;
      }
      setErr(r.error ?? "Couldn't sign you in.");
    } catch {
      setErr("Couldn't reach the server. Try again.");
    }
    setBusy(null);
  }

  async function send() {
    setBusy("link");
    setErr(null);
    const { error } = await supabaseBrowser().auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: {
        emailRedirectTo: `${process.env.NEXT_PUBLIC_SITE_URL ?? window.location.origin}/auth/callback`,
      },
    });
    setBusy(null);
    if (error) setErr(error.message);
    else setSent(true);
  }

  return (
    <div className="wrap" style={{ maxWidth: 420, paddingTop: "clamp(40px, 12vh, 80px)" }}>
      <h1 style={{ fontSize: "clamp(28px, 9vw, 40px)", marginBottom: 6 }}>Hollydell Survivor Pool</h1>
      <p className="note" style={{ marginBottom: 20 }}>
        Enter the email the commissioner has on file and the pool password.
      </p>

      {sent ? (
        <div className="banner">
          Link sent to <strong>{email}</strong>. Open it on this device.
        </div>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              signIn();
            }}
          >
            <input
              type="email"
              placeholder="you@example.com"
              aria-label="Email"
              autoComplete="username"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <input
              type="password"
              placeholder="Pool password"
              aria-label="Pool password"
              autoComplete="current-password"
              style={{ marginTop: 12 }}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button
              className="btn"
              style={{ marginTop: 12, width: "100%" }}
              type="submit"
              disabled={!!busy || !email.includes("@") || !password}
            >
              {busy === "password" ? "Signing in…" : "Sign in"}
            </button>
          </form>
          <button
            className="btn ghost"
            style={{ marginTop: 12, width: "100%" }}
            type="button"
            disabled={!!busy || !email.includes("@")}
            onClick={send}
          >
            {busy === "link" ? "Sending…" : "Email me a link instead"}
          </button>
          {err && (
            <p className="err" style={{ marginTop: 10 }}>
              {err}
            </p>
          )}
        </>
      )}
    </div>
  );
}
