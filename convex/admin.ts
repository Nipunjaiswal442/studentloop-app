import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { DISPUTE_TRUST_PENALTY } from "./lib/constants";
import { credit, logActivity } from "./lib/ledger";
import { isAdminIdentity, requireAdmin } from "./lib/admin";
import { fail, text } from "./lib/validate";

const LIST_LIMIT = 50;

/** What the requester paid into the job, and so the most a refund may be. */
function paidFor(job: Doc<"deliveryRequests">) {
  return job.reward + job.tip + job.reimbursement;
}

function fullName(user: Doc<"users">) {
  return [user.firstName, user.lastName].filter(Boolean).join(" ") || user.name || user.email || "Student";
}

function person(user: Doc<"users"> | null) {
  if (!user) return null;
  return {
    id: user._id,
    name: fullName(user),
    email: user.email ?? "",
    mobile: user.mobile,
    hostelBlock: user.hostelBlock,
    roomNumber: user.roomNumber,
    trustScore: user.trustScore,
    deliveries: user.deliveries,
  };
}

async function toAdminView(ctx: QueryCtx, dispute: Doc<"disputes">) {
  const job = await ctx.db.get(dispute.deliveryRequestId);
  const requester = await ctx.db.get(dispute.userId);
  const carrier = job?.partnerId ? await ctx.db.get(job.partnerId) : null;
  const order = job?.orderId ? await ctx.db.get(job.orderId) : null;
  const resolver = dispute.resolvedBy ? await ctx.db.get(dispute.resolvedBy) : null;

  return {
    id: dispute._id,
    status: dispute.status,
    issueType: dispute.issueType,
    description: dispute.description,
    createdAt: dispute._creationTime,
    photoUrl: dispute.photoStorageId ? await ctx.storage.getUrl(dispute.photoStorageId) : null,
    resolutionNote: dispute.resolutionNote ?? null,
    refundAmount: dispute.refundAmount ?? 0,
    carrierPenalized: dispute.carrierPenalized ?? false,
    resolvedAt: dispute.resolvedAt ?? null,
    resolvedBy: resolver ? fullName(resolver) : null,
    job: job
      ? {
          id: job._id,
          kind: order ? ("order" as const) : ("errand" as const),
          code: order?.code ?? null,
          title: job.title,
          status: job.status,
          pickup: job.pickup,
          dropHostel: job.dropHostel,
          dropRoom: job.dropRoom,
          items: job.items,
          reward: job.reward,
          tip: job.tip,
          reimbursement: job.reimbursement,
          paid: paidFor(job),
          createdAt: job._creationTime,
          deliveredAt: job.deliveredAt ?? null,
          cancelReason: job.cancelReason ?? null,
          billUrl: job.billStorageId ? await ctx.storage.getUrl(job.billStorageId) : null,
        }
      : null,
    requester: person(requester),
    carrier: person(carrier),
    /** A cancelled job was already refunded in full. */
    maxRefund: job && job.status !== "cancelled" ? paidFor(job) : 0,
  };
}

export type AdminDispute = Awaited<ReturnType<typeof toAdminView>>;

/** Reports for the admin screen: waiting, being looked at, or closed. */
export const listDisputes = query({
  args: { view: v.union(v.literal("open"), v.literal("reviewing"), v.literal("closed")) },
  handler: async (ctx, { view }) => {
    await requireAdmin(ctx);
    const byStatus = (status: Doc<"disputes">["status"]) =>
      ctx.db
        .query("disputes")
        .withIndex("by_status", (q) => q.eq("status", status))
        .order("desc")
        .take(LIST_LIMIT);

    let rows: Doc<"disputes">[];
    if (view === "closed") {
      rows = [...(await byStatus("resolved")), ...(await byStatus("rejected"))]
        .sort((a, b) => (b.resolvedAt ?? b._creationTime) - (a.resolvedAt ?? a._creationTime))
        .slice(0, LIST_LIMIT);
    } else {
      // Oldest first: whoever has waited longest gets looked at first.
      rows = (await byStatus(view)).reverse();
    }
    return await Promise.all(rows.map((d) => toAdminView(ctx, d)));
  },
});

/** Reports still needing attention, for the nav badge. Null for non-admins. */
export const pendingCount = query({
  args: {},
  handler: async (ctx) => {
    if (!isAdminIdentity(await ctx.auth.getUserIdentity())) return null;
    let count = 0;
    for (const status of ["open", "reviewing"] as const) {
      const rows = await ctx.db
        .query("disputes")
        .withIndex("by_status", (q) => q.eq("status", status))
        .take(100);
      count += rows.length;
    }
    return count;
  },
});

export const markReviewing = mutation({
  args: { id: v.id("disputes") },
  handler: async (ctx, { id }) => {
    await requireAdmin(ctx);
    const dispute = await ctx.db.get(id);
    if (!dispute) fail("That report no longer exists.");
    if (dispute.status !== "open") fail("Only a new report can be moved to reviewing.");
    await ctx.db.patch(id, { status: "reviewing" });
  },
});

/**
 * Closes a report. Upholding it can refund the requester (up to what they
 * paid for the job) and lower the carrier's trust score; rejecting it moves
 * no money. The refund is paid by the platform: the carrier keeps what they
 * were paid on delivery.
 */
export const close = mutation({
  args: {
    id: v.id("disputes"),
    outcome: v.union(v.literal("resolved"), v.literal("rejected")),
    note: v.string(),
    refund: v.number(),
    penalizeCarrier: v.boolean(),
  },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const dispute = await ctx.db.get(args.id);
    if (!dispute) fail("That report no longer exists.");
    if (dispute.status === "resolved" || dispute.status === "rejected") {
      fail("This report has already been closed.");
    }
    const note = text(args.note, "A note for the student", 500);
    const job = await ctx.db.get(dispute.deliveryRequestId);
    if (!job) fail("The order for this report no longer exists.");

    const upheld = args.outcome === "resolved";
    if (!Number.isInteger(args.refund) || args.refund < 0) fail("The refund must be a whole number of rupees.");
    if (args.refund > 0) {
      if (!upheld) fail("A rejected report can't come with a refund.");
      if (job.status === "cancelled") fail("This order was cancelled and already refunded in full.");
      if (args.refund > paidFor(job)) fail(`The refund can be at most ₹${paidFor(job)}, what the student paid.`);
    }
    if (args.penalizeCarrier && (!upheld || !job.partnerId)) {
      fail("Only an upheld report against a carrier can lower their trust score.");
    }

    const label = job.title.length > 40 ? `${job.title.slice(0, 37)}...` : job.title;
    if (args.refund > 0) {
      await credit(ctx, dispute.userId, args.refund, "refund", `Refund for your report: ${label}`, job._id);
    }
    if (args.penalizeCarrier && job.partnerId) {
      const carrier = await ctx.db.get(job.partnerId);
      if (carrier) {
        await ctx.db.patch(carrier._id, {
          trustScore: Math.max(0, carrier.trustScore - DISPUTE_TRUST_PENALTY),
        });
      }
    }

    await ctx.db.patch(dispute._id, {
      status: args.outcome,
      resolutionNote: note,
      refundAmount: args.refund,
      carrierPenalized: args.penalizeCarrier,
      resolvedBy: admin._id,
      resolvedAt: Date.now(),
    });
    await logActivity(
      ctx,
      dispute.userId,
      upheld ? "dispute_resolved" : "dispute_rejected",
      upheld
        ? `Your report was upheld: ${label}${args.refund > 0 ? ` (₹${args.refund} refunded)` : ""}`
        : `Your report was reviewed and closed: ${label}`,
    );
  },
});
