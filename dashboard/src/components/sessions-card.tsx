import { revokeOtherSessionsAction, revokeSessionAction } from "@/actions/sessions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import type { UserSessionInfo } from "@/lib/types";

function describeDevice(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";
  const ua = userAgent.toLowerCase();
  const browser = ua.includes("edg/")
    ? "Edge"
    : ua.includes("firefox/")
      ? "Firefox"
      : ua.includes("chrome/")
        ? "Chrome"
        : ua.includes("safari/")
          ? "Safari"
          : "Browser";
  const os = ua.includes("windows")
    ? "Windows"
    : ua.includes("android")
      ? "Android"
      : ua.includes("iphone") || ua.includes("ipad")
        ? "iOS"
        : ua.includes("mac os")
          ? "macOS"
          : ua.includes("linux")
            ? "Linux"
            : null;
  return os ? `${browser} on ${os}` : browser;
}

export function SessionsCard({ sessions }: { sessions: UserSessionInfo[] }) {
  const others = sessions.filter((session) => !session.current).length;
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Active sessions</CardTitle>
        <CardDescription>
          Devices signed in to your account. Revoke a session if you no longer trust it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {sessions.length === 0 ? (
          <p className="text-muted-foreground">No active sessions found.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {sessions.map((session) => (
              <li key={session.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {describeDevice(session.user_agent)}
                    {session.current ? <Badge variant="success">This device</Badge> : null}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {session.ip ? `${session.ip} · ` : ""}
                    Last active {formatDateTime(session.last_seen_at ?? session.created_at)} · expires{" "}
                    {formatDateTime(session.expires_at)}
                  </p>
                </div>
                {session.current ? null : (
                  <form action={revokeSessionAction}>
                    <input type="hidden" name="sessionId" value={session.id} />
                    <Button type="submit" variant="outline" size="sm">
                      Revoke
                    </Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        {others > 0 ? (
          <form action={revokeOtherSessionsAction}>
            <Button type="submit" variant="outline" size="sm">
              Sign out all other sessions
            </Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}
