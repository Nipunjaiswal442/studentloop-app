import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { ExternalLink, Inbox, ShieldAlert } from "lucide-react";
import { api } from "../../convex/_generated/api";
import { DISPUTE_TRUST_PENALTY } from "../../convex/lib/constants";
import {
  Badge,
  Button,
  Card,
  Choice,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Row,
  Skeleton,
  Textarea,
} from "@/components/ui";
import { STAGE_LABEL, stageTone } from "@/lib/domain";
import { dateTime, money, timeAgo } from "@/lib/format";
import { useMe } from "@/lib/me";
import { useSubmit } from "@/lib/submit";

type View = "open" | "reviewing" | "closed";
type Report = FunctionReturnType<typeof api.admin.listDisputes>[number];
type Person = NonNullable<Report["requester"]>;

const STATUS: Record<Report["status"], { label: string; tone: "warning" | "primary" | "solid" | "neutral" }> = {
  open: { label: "New", tone: "warning" },
  reviewing: { label: "Reviewing", tone: "primary" },
  resolved: { label: "Upheld", tone: "solid" },
  rejected: { label: "Rejected", tone: "neutral" },
};

export default function AdminDisputes() {
  const me = useMe();
  const [view, setView] = useState<View>("open");
  const reports = useQuery(api.admin.listDisputes, me.isAdmin ? { view } : "skip");
  const pending = useQuery(api.admin.pendingCount, me.isAdmin ? {} : "skip");

  if (!me.isAdmin) {
    return (
      <EmptyState icon={ShieldAlert} title="Admins only">
        This page is for the people who look after StudentLoop. If you should have access, ask the site owner to add
        your verified email to the admin list.
      </EmptyState>
    );
  }

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle={
          pending ? `${pending} ${pending === 1 ? "report needs" : "reports need"} attention.` : "Issues students have reported with their orders."
        }
      />

      <Choice
        label="Show"
        value={view}
        onChange={setView}
        options={[
          { value: "open", label: "New" },
          { value: "reviewing", label: "Reviewing" },
          { value: "closed", label: "Closed" },
        ]}
      />

      <div className="mt-5">
        {reports === undefined ? (
          <div className="space-y-3">
            <Skeleton className="h-48" />
            <Skeleton className="h-48" />
          </div>
        ) : reports.length === 0 ? (
          <EmptyState icon={Inbox} title={view === "closed" ? "Nothing closed yet" : "Nothing here"}>
            {view === "open"
              ? "New reports show up here the moment a student sends one."
              : view === "reviewing"
                ? "Reports you've started looking at wait here until you close them."
                : "Upheld and rejected reports are kept here."}
          </EmptyState>
        ) : (
          <ul className="space-y-4">
            {reports.map((r) => (
              <li key={r.id}>
                <ReportCard report={r} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ReportCard({ report: r }: { report: Report }) {
  const markReviewing = useMutation(api.admin.markReviewing);
  const { pending, run } = useSubmit();
  const [closing, setClosing] = useState(false);
  const closed = r.status === "resolved" || r.status === "rejected";
  const job = r.job;

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-semibold">{r.issueType}</h2>
          <p className="text-sm text-muted-foreground">
            Reported {timeAgo(r.createdAt)}
            {r.requester ? ` by ${r.requester.name}` : ""}
          </p>
        </div>
        <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
      </div>

      <div className="mt-3 flex flex-col gap-3 sm:flex-row">
        <p className="flex-1 whitespace-pre-wrap text-sm">
          {r.description || <span className="text-muted-foreground">No details given.</span>}
        </p>
        {r.photoUrl && (
          <a href={r.photoUrl} target="_blank" rel="noreferrer" className="shrink-0" aria-label="Open the photo they attached">
            <img src={r.photoUrl} alt="Photo attached to the report" className="h-28 w-36 rounded-lg border border-border object-cover" />
          </a>
        )}
      </div>

      <div className="mt-4 grid gap-4 border-t border-border pt-4 md:grid-cols-3">
        <section aria-label="Order">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {job?.kind === "errand" ? "Errand" : "Order"}
            {job?.code ? ` ${job.code}` : ""}
          </h3>
          {job ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">{job.title}</p>
              <Badge tone={stageTone(job.status)}>{STAGE_LABEL[job.status]}</Badge>
              <dl className="space-y-1">
                <Row label="Fee" value={money(job.reward)} />
                {job.tip > 0 && <Row label="Tip" value={money(job.tip)} />}
                {job.reimbursement > 0 && <Row label="Items" value={money(job.reimbursement)} />}
                <Row label="Paid" value={money(job.paid)} strong />
              </dl>
              <p className="text-xs text-muted-foreground">
                Placed {dateTime(job.createdAt)}
                {job.deliveredAt ? ` · delivered ${dateTime(job.deliveredAt)}` : ""}
              </p>
              {job.cancelReason && <p className="text-xs text-muted-foreground">Cancelled: {job.cancelReason}</p>}
              {job.billUrl && (
                <a
                  href={job.billUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-sm font-medium text-primary underline underline-offset-2"
                >
                  Shop bill
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">This order no longer exists.</p>
          )}
        </section>
        <PersonBlock title="Reported by" person={r.requester} />
        <PersonBlock title="Carrier" person={r.carrier} empty="No carrier on this order." />
      </div>

      {closed ? (
        <div className="mt-4 rounded-lg bg-subtle p-3 text-sm">
          <p className="font-medium">
            {r.status === "resolved" ? "Upheld" : "Rejected"}
            {r.resolvedBy ? ` by ${r.resolvedBy}` : ""}
            {r.resolvedAt ? `, ${dateTime(r.resolvedAt)}` : ""}
          </p>
          {r.resolutionNote && <p className="mt-1 whitespace-pre-wrap">{r.resolutionNote}</p>}
          {(r.refundAmount > 0 || r.carrierPenalized) && (
            <p className="mt-1 text-muted-foreground">
              {[
                r.refundAmount > 0 && `${money(r.refundAmount)} refunded`,
                r.carrierPenalized && `carrier's trust score lowered by ${DISPUTE_TRUST_PENALTY}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
          {r.status === "open" && (
            <Button
              variant="secondary"
              loading={pending}
              onClick={() =>
                void run(async () => {
                  await markReviewing({ id: r.id });
                  toast.success("Moved to Reviewing.");
                })
              }
            >
              Start review
            </Button>
          )}
          <Button onClick={() => setClosing(true)}>Close report</Button>
        </div>
      )}

      <CloseModal report={r} open={closing} onClose={() => setClosing(false)} />
    </Card>
  );
}

function PersonBlock({ title, person, empty }: { title: string; person: Person | null; empty?: string }) {
  return (
    <section aria-label={title}>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {person ? (
        <div className="space-y-0.5 text-sm">
          <p className="font-medium">{person.name}</p>
          {person.email && (
            <a href={`mailto:${person.email}`} className="block break-all text-primary underline underline-offset-2">
              {person.email}
            </a>
          )}
          {person.mobile && (
            <a href={`tel:${person.mobile}`} className="block text-primary underline underline-offset-2">
              {person.mobile}
            </a>
          )}
          {(person.hostelBlock || person.roomNumber) && (
            <p className="text-muted-foreground">{[person.hostelBlock, person.roomNumber && `Room ${person.roomNumber}`].filter(Boolean).join(", ")}</p>
          )}
          <p className="text-muted-foreground">
            Trust {person.trustScore}% · {person.deliveries} {person.deliveries === 1 ? "delivery" : "deliveries"}
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{empty ?? "Account not found."}</p>
      )}
    </section>
  );
}

function CloseModal({ report: r, open, onClose }: { report: Report; open: boolean; onClose: () => void }) {
  const close = useMutation(api.admin.close);
  const { pending, run } = useSubmit();
  const [outcome, setOutcome] = useState<"resolved" | "rejected">("resolved");
  const [note, setNote] = useState("");
  const [refund, setRefund] = useState("");
  const [penalize, setPenalize] = useState(false);

  const upheld = outcome === "resolved";
  const refundValue = refund.trim() === "" ? 0 : Number(refund);
  const refundValid = Number.isInteger(refundValue) && refundValue >= 0 && refundValue <= r.maxRefund;
  const canSubmit = note.trim().length > 0 && (!upheld || refundValid);

  return (
    <Modal open={open} onClose={onClose} title="Close this report">
      <div className="space-y-4">
        <div>
          <p className="mb-2 text-sm font-medium">Outcome</p>
          <Choice
            label="Outcome"
            value={outcome}
            onChange={setOutcome}
            options={[
              { value: "resolved", label: "Uphold" },
              { value: "rejected", label: "Reject" },
            ]}
          />
        </div>

        <Field label="Note to the student" hint="They see this on their order. Up to 500 characters.">
          {(id) => (
            <Textarea
              id={id}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
              placeholder={upheld ? "What you found and what you've done about it." : "What you checked and why the report is being closed."}
            />
          )}
        </Field>

        {upheld && (
          <>
            {r.maxRefund > 0 ? (
              <Field
                label="Refund to the student (₹)"
                hint={`Up to ${money(r.maxRefund)}, what they paid. StudentLoop pays it; the carrier keeps their earnings. Leave empty for no refund.`}
              >
                {(id) => (
                  <>
                  <Input
                    id={id}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={r.maxRefund}
                    step={1}
                    value={refund}
                    onChange={(e) => setRefund(e.target.value)}
                    aria-invalid={!refundValid}
                    aria-describedby={refundValid ? undefined : `${id}-error`}
                  />
                  {!refundValid && (
                    <p id={`${id}-error`} className="text-xs font-medium text-danger">
                      Enter a whole number from ₹0 to {money(r.maxRefund)}.
                    </p>
                  )}
                  </>
                )}
              </Field>
            ) : (
              <p className="text-sm text-muted-foreground">
                {r.job?.status === "cancelled"
                  ? "This order was cancelled and already refunded in full, so no further refund is possible."
                  : "No refund is possible for this report."}
              </p>
            )}
            {r.carrier && (
              <label className="flex cursor-pointer items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  checked={penalize}
                  onChange={(e) => setPenalize(e.target.checked)}
                  className="mt-0.5 size-4 accent-[hsl(var(--primary))]"
                />
                Lower {r.carrier.name}&apos;s trust score by {DISPUTE_TRUST_PENALTY} (now {r.carrier.trustScore}%)
              </label>
            )}
          </>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={upheld ? "primary" : "danger"}
            disabled={!canSubmit}
            loading={pending}
            onClick={() =>
              void run(async () => {
                await close({
                  id: r.id,
                  outcome,
                  note,
                  refund: upheld ? refundValue : 0,
                  penalizeCarrier: upheld && penalize,
                });
                toast.success(upheld ? "Report upheld." : "Report rejected.");
                onClose();
              })
            }
          >
            {upheld ? (refundValue > 0 ? `Uphold and refund ${money(refundValue)}` : "Uphold") : "Reject"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
