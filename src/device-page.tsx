import { Hono } from "hono";
import type { Child } from "hono/jsx";
import { auth } from "./auth.js";

// The page the account-linking link opens: sign in with Google, then approve the code so the
// chat account is linked to this user. Everything runs server side through auth.api, so there's
// no client bundle

const Page = ({ children }: { children: Child }) => (
  <html>
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Connect your chat</title>
      <style>{`body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem}
button,input{font:inherit;padding:.5rem 1rem}code{font-size:1.4rem;letter-spacing:.1em}`}</style>
    </head>
    <body>{children}</body>
  </html>
);

// Session cookies are SameSite=Lax, so cross-site form posts arrive without a session anyway;
// the Origin check is defense in depth for the state-changing POSTs
const sameOrigin = (origin: string | undefined) =>
  !origin || origin === new URL(process.env.BETTER_AUTH_URL!).origin;

export const devicePage = new Hono();

devicePage.get("/", async (c) => {
  const userCode = c.req.query("user_code")?.trim();
  if (!userCode) {
    return c.html(
      <Page>
        <h1>Connect your chat</h1>
        <form method="get">
          <input name="user_code" placeholder="Code from the chat" required />{" "}
          <button>Continue</button>
        </form>
      </Page>
    );
  }

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.html(
      <Page>
        <h1>Connect your chat</h1>
        <p>Sign in to link your chat account.</p>
        <form method="post" action="/device/sign-in">
          <input type="hidden" name="user_code" value={userCode} />
          <button>Sign in with Google</button>
        </form>
      </Page>
    );
  }

  // Binds the code to this user on first view, which approve/deny then require
  const verification = await auth.api
    .deviceVerify({ query: { user_code: userCode }, headers: c.req.raw.headers })
    .catch(() => null);
  if (!verification || !verification.client_id) {
    return c.html(
      <Page>
        <p>This code is invalid or has expired. Send the bot a message to get a new one.</p>
      </Page>,
      400
    );
  }
  if (verification.status !== "pending") {
    return c.html(
      <Page>
        <p>This code was already {verification.status}.</p>
      </Page>
    );
  }

  return c.html(
    <Page>
      <h1>Connect your chat</h1>
      <p>
        Signed in as {session.user.email}. Link the chat that sent you code{" "}
        <code>{verification.user_code}</code>?
      </p>
      <p>Only approve if you just messaged the bot yourself.</p>
      <form method="post" action="/device/approve" style="display:inline">
        <input type="hidden" name="user_code" value={userCode} />
        <button>Approve</button>
      </form>{" "}
      <form method="post" action="/device/deny" style="display:inline">
        <input type="hidden" name="user_code" value={userCode} />
        <button>Deny</button>
      </form>
    </Page>
  );
});

// For a chat that is already linked: signing in with Google again grants calendar access, which
// Better Auth stores on the existing account. Only existing users can sign in (see ALLOWED_EMAILS)
devicePage.get("/google", (c) =>
  c.html(
    <Page>
      <h1>Connect your calendar</h1>
      {c.req.query("done") ? (
        <p>Done. Go back to your chat and try again.</p>
      ) : (
        <>
          <p>Sign in with Google and allow calendar access so the assistant can plan meetings.</p>
          <form method="post" action="/device/sign-in">
            <button>Sign in with Google</button>
          </form>
        </>
      )}
    </Page>
  )
);

devicePage.post("/sign-in", async (c) => {
  if (!sameOrigin(c.req.header("origin"))) return c.text("Forbidden", 403);
  const userCode = String((await c.req.parseBody()).user_code ?? "");
  const { headers, response } = await auth.api.signInSocial({
    body: {
      provider: "google",
      callbackURL: userCode
        ? `/device?user_code=${encodeURIComponent(userCode)}`
        : "/device/google?done=1",
    },
    returnHeaders: true,
  });
  if (!response.url) return c.text("Sign-in unavailable", 500);
  // Carries the OAuth state cookie Better Auth set, then sends the browser to Google
  const res = c.redirect(response.url, 302);
  for (const cookie of headers.getSetCookie()) res.headers.append("set-cookie", cookie);
  return res;
});

for (const action of ["approve", "deny"] as const) {
  devicePage.post(`/${action}`, async (c) => {
    if (!sameOrigin(c.req.header("origin"))) return c.text("Forbidden", 403);
    const userCode = String((await c.req.parseBody()).user_code ?? "");
    const call = action === "approve" ? auth.api.deviceApprove : auth.api.deviceDeny;
    const ok = await call({ body: { userCode }, headers: c.req.raw.headers })
      .then(() => true)
      .catch(() => false);
    return c.html(
      <Page>
        <p>
          {!ok
            ? "That didn't work. The code may have expired; message the bot to get a new one."
            : action === "approve"
              ? "Done. Go back to your chat."
              : "Denied. The chat was not linked."}
        </p>
      </Page>,
      ok ? 200 : 400
    );
  });
}
