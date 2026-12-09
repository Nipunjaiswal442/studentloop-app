import type { UserIdentity } from "convex/server";
import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { firebaseClaims, requireUser } from "./users";

/**
 * Admins are listed by email in the ADMIN_EMAILS setting on the Convex
 * deployment (comma-separated). Firebase must have verified the address, so
 * nobody can become an admin by signing up with an admin's email first.
 */
export function adminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAdminIdentity(identity: UserIdentity | null): boolean {
  if (!identity) return false;
  const { email, emailVerified } = firebaseClaims(identity);
  return Boolean(email && emailVerified && adminEmails().has(email));
}

/** The signed-in admin, or a user-facing error. */
export async function requireAdmin(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (!isAdminIdentity(await ctx.auth.getUserIdentity())) {
    throw new ConvexError("Only admins can do that.");
  }
  return user;
}
