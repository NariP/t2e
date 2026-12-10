import { z } from "zod";
import { Button } from "../../components/ui/button";
import { attemptSync } from "../../lib/attempt";
const field = z.string().min(1).max(512);
const target = { calendarId: field };
const event = { ...target, eventId: field };
const update = { ...event, etag: field };
const detail = { summary: field, start: field, end: field };
const proposal = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("today"),
    details: z.strictObject({ timeMin: field, timeMax: field }),
  }),
  z.strictObject({
    action: z.literal("list"),
    details: z.strictObject({ ...target, timeMin: field, timeMax: field }),
  }),
  z.strictObject({ action: z.literal("get"), details: z.strictObject(event) }),
  z.strictObject({
    action: z.literal("create"),
    details: z.strictObject({ ...target, ...detail }),
  }),
  z.strictObject({
    action: z.literal("update"),
    details: z
      .strictObject({
        ...update,
        summary: field.optional(),
        start: field.optional(),
        end: field.optional(),
      })
      .refine((v) => !!(v.summary || v.start || v.end)),
  }),
  z.strictObject({ action: z.literal("delete"), details: z.strictObject(update) }),
]);
export function CalendarProposal({
  source,
  onDraft,
}: { source: string; onDraft?: (s: string) => void }) {
  const parsed = attemptSync(
    () => proposal.parse(JSON.parse(source)),
    () => null,
  );
  if (!parsed) return <output>Invalid calendar proposal.</output>;
  return (
    <section aria-label="Proposed calendar action">
      <p>{parsed.action} · Google Calendar</p>
      <dl>
        {Object.entries(parsed.details).map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {onDraft && (
        <Button
          onClick={() =>
            onDraft(`calendar event ${parsed.action} | ${JSON.stringify(parsed.details)}`)
          }
        >
          Review calendar proposal
        </Button>
      )}
    </section>
  );
}
