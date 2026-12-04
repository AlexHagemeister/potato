import Link from "next/link";
import { notFound } from "next/navigation";
import { INBOX_LIMIT, listFeedback, type FeedbackReport } from "@/core/feedback";
import { getCurrentUserForRequest } from "@/lib/current-user";
import { LocalTime } from "../_components/local-time";
import { Screen, ScreenTitle } from "../_shell/screen";
import { SignedOutScreen } from "../_shell/signed-out";

// The feedback inbox (issue 255): what people sent from Profile or the weekly ask (issue 317), newest first. Only an account with the
// `feedback-inbox` flag reads it. For anyone else this is the Not Found screen, and core refuses the read too
// (listFeedback answers feature_off).
//
// A server component with no client component of its own, on purpose: a page's client files are referenced even
// when it answers Not Found (issue 262), so none of the inbox's words may live in one. LocalTime is shared and holds
// no words. React escapes the text, so a report holding HTML or a script shows as typed.
export default async function FeedbackInboxPage() {
  // Checked here too, not only in the shell layout, which a tab tap does not re-run.
  const user = await getCurrentUserForRequest();
  if (!user) return <SignedOutScreen />;
  const result = await listFeedback(user.id);
  if (!result.ok) {
    if (result.error.code === "feature_off") notFound();
    throw new Error(`Could not load feedback: ${result.error.code}`);
  }
  const reports = result.value;

  return (
    <Screen>
      <Link href="/profile" className="-ml-1 mb-2 inline-flex min-h-11 items-center px-1 text-accent">
        ‹ Profile
      </Link>
      <ScreenTitle>Feedback inbox</ScreenTitle>
      {reports.length === 0 ? (
        <p className="text-muted">Nothing yet. Quiet as a potato.</p>
      ) : (
        <>
          <ol className="space-y-3">
            {reports.map((report) => (
              <Report key={report.id} report={report} />
            ))}
          </ol>
          {reports.length === INBOX_LIMIT && (
            <p className="mt-4 px-1 text-sm text-muted">
              The newest {INBOX_LIMIT}. Older ones are kept: an agent can list them.
            </p>
          )}
        </>
      )}
    </Screen>
  );
}

function Report({ report }: { report: FeedbackReport }) {
  const { sender } = report;
  return (
    <li className="rounded-2xl bg-surface p-4">
      <p className="text-sm">
        <span className="font-semibold">{sender.name}</span>
        <span className="text-muted"> · {sender.username ? `@${sender.username}` : sender.email}</span>
      </p>
      <p className="text-sm text-muted">
        <LocalTime iso={report.sentAt} />
      </p>
      <p className="mt-2 break-words whitespace-pre-wrap">{report.text}</p>
      <p className="mt-2 text-xs break-all text-muted">
        {report.source === "prompt" ? "weekly ask" : "Profile"} · {report.screen ?? "no screen"} ·{" "}
        {report.version ? report.version.slice(0, 7) : "no version"}
      </p>
    </li>
  );
}
