"use server";

import { createHash, timingSafeEqual } from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { supabaseServer } from "@/lib/supabase/server";

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Quick sign-in: any allowlisted email plus the one shared pool password.
 *
 * The password is POOL_PASSWORD, checked here rather than stored on each
 * Supabase account, so new invites work immediately and there is nothing to
 * reset. Once it matches, we mint a sign-in token for the email and redeem it
 * on the spot, which sets the same session cookies as the emailed link.
 */
export async function signInWithPoolPassword(
  rawEmail: string,
  password: string
): Promise<{ ok?: true; error?: string }> {
  const expected = process.env.POOL_PASSWORD;
  if (!expected)
    return { error: "Password sign-in isn't set up yet. Use the email link." };

  const email = String(rawEmail).trim().toLowerCase();
  const wrong = { error: "That email and password don't match. Check both and try again." };
  if (!timingSafeEqual(digest(String(password)), digest(expected))) return wrong;

  const admin = supabaseAdmin();
  const { data: invite, error: lookupError } = await admin
    .from("allowlist")
    .select("email")
    .eq("email", email)
    .maybeSingle();
  if (lookupError) return { error: "Couldn't sign you in. Try again in a moment." };
  if (!invite) return wrong;

  // Creates the account if this is their first visit. Sends no email.
  const { data, error } = await admin.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (error || !data.properties) {
    console.error("pool password sign-in: generateLink failed", error);
    return { error: "Couldn't sign you in. Try the email link instead." };
  }

  const sb = await supabaseServer();
  const { error: verifyError } = await sb.auth.verifyOtp({
    type: "email",
    token_hash: data.properties.hashed_token,
  });
  if (verifyError) {
    console.error("pool password sign-in: verifyOtp failed", verifyError);
    return { error: "Couldn't sign you in. Try the email link instead." };
  }
  return { ok: true };
}
