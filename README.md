# @tuvl/client

[![npm](https://img.shields.io/npm/v/@tuvl/client)](https://www.npmjs.com/package/@tuvl/client)
[![CI](https://github.com/tuvl-io/tuvl-npm/actions/workflows/ci.yml/badge.svg)](https://github.com/tuvl-io/tuvl-npm/actions/workflows/ci.yml)
[![License](https://img.shields.io/npm/l/@tuvl/client)](LICENSE)

Maintained by [tuvl.io](https://tuvl.io/?utm_source=npm&utm_medium=readme&utm_campaign=maintained-by).

> `@tuvl/client` 2.x targets engine `tuvl 2.x` and is checked against 2.1: REST + Server-Sent Events
> only. Role management (`client.roles()`), `required_scope` on approvals, and a throttled sign-in's `Retry-After` read by a browser
> on another origin need `tuvl >= 2.1.0`. Breaking changes bump the major version ([SemVer](https://semver.org)).

TypeScript client for the [tuvl](https://tuvl.org) workflow engine: start workflow
runs, follow their journal over SSE, operate them, decide approvals, and use
typed CRUD on models. `npx tuvl-client generate` turns the server's
`/openapi.json` into typed workflow inputs and outputs.

---

## Installation

```bash
npm install @tuvl/client
# or
pnpm add @tuvl/client
```

It runs on Node.js 22 or newer (or a browser, Deno, Bun or an edge runtime) and has no runtime dependencies. CI tests Node.js 22, 24 and 26, the lines Node.js itself supports; older lines are end of life and not supported. It talks to a
tuvl `2.x` server, which you install with `uv tool install "tuvl[standard]"` ([install guide](https://tuvl.dev/getting-started/installation/)).

---

## Quick start

```ts
import { RunHandle, TuvlClient } from "@tuvl/client";
import type { Workflows } from "./tuvl.generated"; // npx tuvl-client generate

const client = new TuvlClient<Workflows>({ baseUrl: "http://localhost:8885", token });

const result = await client.execute("triage_ticket", {
  subject: "Refund",
  body: "I was charged twice",
  customer_email: "a@example.com",
});

if (result instanceof RunHandle) {
  // the run waits on a person or outlived the trigger's sync_timeout
  for await (const event of result.events()) console.log(event.seq, event.type, event.agent_id);
  console.log(await result.wait({ untilWaiting: true, timeoutMs: 60_000 })); // undefined if it is still waiting on a person
} else {
  console.log(result.category, result.urgency); // typed from the default end
}
```

---

## Typed workflows

```bash
npx tuvl-client generate --url http://localhost:8885 --out src/tuvl.generated.ts
# or from a saved document
npx tuvl-client generate --file openapi.json
```

`--url` defaults to `$TUVL_URL`, then `http://localhost:8885`; `--out` to `tuvl.generated.ts`. A server that needs a token reads it from
`$TUVL_TOKEN` (`--token <token>` works too, but a flag is visible in the process list and the shell history, so the CLI warns). An option it does not know,
a flag without its value, or `--file` together with `--url` exits 2 with a message, and `--help` prints the usage and writes nothing.

Every trigger route in `/openapi.json` carries `x-tuvl-workflow`. The generator
emits one `Workflows` type: per workflow its `input` (path, query and body
fields of `trigger.input`), its `output` (the default end's body) and `ends`
(every end's body by HTTP status). Without it, `TuvlClient` accepts any
workflow name with untyped input and output.

---

## Runs

### `client.execute(workflow, input, options?)`

`POST /api/workflows/{name}/runs` and wait up to the trigger's `sync_timeout`.

| Server answer | `execute()` |
|---|---|
| 2xx end | resolves the end's body |
| `202` (still running, or waiting on a person/approval) | resolves a `RunHandle` |
| end with status ≥ 400, failure, abort | rejects `TuvlRunError { status, body, runId }` |
| refused (401/403/404, input not matching `trigger.input` → 422) | rejects `TuvlApiError { status, detail }` |

A `TuvlRunError`'s message has the run id and the status; the body is on `.body`, because messages reach logs and a body can
be large or carry personal data. A success answer that is not JSON (a proxy's page, a wrong `baseUrl`) rejects with a
`TuvlApiError` that names the path and the content type. When the server asks the caller to wait (the login throttle's `429`,
a `503`), `TuvlApiError.retryAfter` is the number of seconds it said (`Retry-After`); a browser on another origin can read it
from tuvl 2.1.0. Never retry a login or a run start automatically: the client does not.
`client.start(workflow, input)` starts without waiting and returns a `RunHandle`. `client.ready()` asks `GET /ready`: `true` when the server can serve
requests, `false` for the `503` of one that is starting, shutting down or cannot reach its database (a script that waits for a server can poll it).

A run started by an **anonymous** caller of a public trigger (no token) is answered with a `202` that has no `status_url` or
`events_url` (`Run.status_url?`), and nobody but a token with `iam:admin` can read it afterwards. `get()`, `wait()` and the streams of
its handle then reject with a `TuvlApiError` that says so, instead of a bare `401`. Give the client a token, and a run it starts can be read.
`RunStatus` has a `compensating` state (a failed run undoing its steps); it is neither final nor a wait for a person, so `wait()` keeps polling.

**Files.** For a workflow whose trigger has `http.upload`, pass a `File` or `Blob` as the value of a
`file` input (an array for `list[file]`). The client then sends `multipart/form-data`: files as file parts,
objects and arrays as JSON text, everything else as text. The server stores the file and hands the workflow a
reference; the answer is the same as for any run. `tuvl-client generate` types such inputs as `Blob`.

```ts
await client.execute("intake", { invoice: fileInput.files[0], note: "March" });
```

### Webhooks: be told instead of polling

A workflow can declare webhooks (`spec.webhooks` in its YAML; the engine's `docs/webhooks.md` covers the
server side). A notification says only that a run reached a stage: the run id, what happened and a journal
position. It carries no input or output, so you pull what you need with your own token.

```ts
import { TuvlClient, webhookHandler } from "@tuvl/client";

const client = new TuvlClient({ baseUrl: "https://tuvl.example.com", token: serviceToken }); // scope runs:read

// Next.js route handler, Cloudflare Worker, Deno, Bun, Hono … anything that speaks Request/Response
export const POST = webhookHandler({
  secrets: [process.env.OPS_WEBHOOK_SECRET!],            // add the old secret too while rotating
  onNotification: async (n) => {
    if (await alreadySeen(n.id)) return;                 // delivery is at-least-once
    const run = await client.run(n.run_id).get();        // pull with your own token
    await pushToDevices(run);
  },
});
```

For Express, give the route the raw body (`express.raw({ type: "application/json" })`) and call
`verifyWebhook(req.body, req.header("tuvl-signature"), secrets)`; it throws `WebhookError` (answer 401) unless the
signature matches, the body is untouched and the timestamp is within five minutes. Never verify a re-serialised
body. A notification is a few hundred bytes, so a body over 64 KiB is refused before anything is hashed (`maxBodyBytes`
changes the limit; `WebhookError` reason `too_large`, and `webhookHandler` answers 413 without reading the rest), and so is a
signature header over 2 KB or with more than ten candidates (`malformed`). `client.runs.webhooks(runId)` lists a run's notifications and `redeliverWebhook` sends one again.

A phone should not hold the secret: receive on your backend, verify, then push only the run id to the device
(FCM, APNs, ntfy). The app pulls the run with the user's own token.

### Showing an answer while the model writes it

An `llm` agent declared with `stream_tokens: true` (and, when it has several `str` outputs, `stream_field`) sends the text
of that output to the run's event stream as it is produced, so a UI is not frozen for the length of the call. Ask for it with
`onToken`, `tokens()` or `stream()`; plain `events()` is unchanged and never receives drafts.

```ts
const handle = client.run(runId); // or the RunHandle that execute() returned

const live = handle.onToken((piece) => (box.textContent += piece), {
  onReset: () => (box.textContent = ""), // the agent is starting its answer again: drop the draft
});
const output = await handle.wait(); // the final, validated result as always
await live.done;
```

- A **piece** is the next part of the text. A client that joins while the agent is running first gets the draft so far in one
  piece (`replay: true` on the event).
- A **reset** (`token_reset`) means discard what you showed: the agent retried, or its answer was rejected. The finished result is
  in the run output (`wait()`), never only in the pieces, so a client that missed some loses nothing.
- `tokens({ agentId? })` is the same as an async iterator of `token_delta` and `token_reset`; `stream()` yields them together with
  the journal events, told apart by `type` (`isTokenEvent(event)` narrows).
- Drafts are not journaled and are not kept: they exist while the run is running. A model that reasons before it answers sends
  nothing until its answer starts.

### `RunHandle`

| Member | |
|---|---|
| `id`, `run` | run id; the run as last seen |
| `get()` | refresh (`GET /api/runs/{id}`) |
| `events({ fromSeq?, follow? })` | async iterator of `RunEvent` over SSE: replay, then live until the run ends. A dropped connection is reopened from where it stopped; see [Following a run](#following-a-run) |
| `onToken(listener, { onReset?, agentId? })` | call `listener(piece)` for each piece of an answer as it is written; returns `{ stop, done }` |
| `tokens({ agentId? })`, `stream({ fromSeq?, follow? })` | async iterators of live drafts only, or of journal events and drafts together |
| `wait({ intervalMs?, maxIntervalMs?, timeoutMs?, untilWaiting? })` | poll until the run ends; resolves the output or rejects `TuvlRunError`. The poll slows from `intervalMs` (500 ms) to `maxIntervalMs` (5 s); five failures in a row are ridden out; `timeoutMs` rejects with `TuvlTimeoutError`. `untilWaiting` also stops when it waits on a person: without it, a run that waits on a person is polled for as long as they take |
| `pause()`, `resume()`, `abort()`, `steer(message)` | operator control (scope `runs:control`) |

`client.run(id)` gives a handle on any run.

#### Following a run

A followed stream that ends is not a run that ended: a proxy times the connection out, a pod restarts, the network drops.
`events()`, `stream()` and `tokens()` therefore reopen the stream from the last position they read (the next `seq`, never a
count: a run's `seq` has gaps), skip anything they already delivered, and stop when the run's last event arrives or the run
is in a final state. They give up after five failed attempts in a row (about 15 s) and throw `TuvlStreamError { runId, lastSeq, cause }`;
resume with `events({ fromSeq: error.lastSeq + 1 })`. A refusal (401, 403, 404) is thrown at once, and the first connection is not
retried, so a wrong address is reported immediately. `follow: false` is a single pass and never reconnects.

Live drafts (`onToken`, `tokens()`) have no position, so they cannot be resumed: after a reconnect the listener's `onReset` is called
for the draft it was showing and the engine sends the draft so far again. `wait()` rejects with `TuvlTimeoutError { runId, status, timeoutMs }`
when `timeoutMs` runs out.

### `client.runs`

`list({ workflow?, status?, limit? })`, `get(id)`, `events(id, opts)`, `stream(id, opts)`, `tokens(id, opts)`,
`control(id, action, message?)`, `export(id)` (the journal as a replayable
fixture).

### `client.approvals`

```ts
const [approval] = await client.approvals.list(); // what the caller may decide
await client.approvals.decide(approval.approval_id, { values: { approved: true } }); // human form
await client.approvals.decide(toolApproval.approval_id, { decision: "edit", edited_args: { amount: 10 } }); // tool call
```

Needs scope `approvals:decide` plus the agent's `required_group` and/or `required_scope` (`iam:admin` passes both); when either is set,
the principal who started the run cannot decide. An `Approval` also carries `assignee`, who it was assigned to, when it was.

### `RunEvent`

`{ run_id, seq, ts, type, agent_id, engine, tokens, latency_ms, payload }` — `type`
is one of `run_queued`, `run_started`, `agent_started`, `agent_completed`,
`signal`, `llm_turn`, `tool_call`, `tool_result`, `decision`, `judge_verdict`,
`memory_recalled`, `memory_written`, `memory_compacted`, `map_started`, `map_item`, `map_finished`, `parallel_started`,
`parallel_branch`, `parallel_finished`, `supervisor`, `approval_requested`, `approval_decided`, `paused`, `resumed`, `checkpoint`,
`compensation_started`, `compensation_completed`, `run_completed`,
`run_failed`, `run_aborted`. The type stays open (`string`), so an event a newer server adds does not break an older client.
`seq` increases but has gaps: resume from the last one seen plus one, never from a count.

---

## Authentication

The `TuvlAuth` class wraps the most common `/auth/*` endpoints — `bootstrap`, `loginWithPassword`, `setPassword`, `getOAuthLoginUrl`, `getMe`, `refresh`, `logout` — so you don't have to hand-craft form bodies. Each takes an optional `{ signal }` to cancel it, and a refused request rejects with `TuvlApiError { status, detail, path, retryAfter? }`, the same as every other call. After a few wrong passwords the server throttles that login and that address and answers `429` with `Retry-After`; `retryAfter` is those seconds, and a sign-in form should show them. A password the server's rule refuses (8 characters at least, 72 bytes at most) is a `422`. Logout and refresh revoke the old token on every worker, with or without Redis. Role membership (list roles, add or remove a member, disable a role) is in [`client.roles()`](#role-management). The rest of the admin API (user and role CRUD, scopes, federation config) is development-time work, done with `tuvl iam` and the project's YAML, and is intentionally not wrapped.

### `new TuvlAuth(options)`

| Option | Type | Description |
|---|---|---|
| `baseUrl` | `string` | tuvl server URL |

### Password login

```ts
const auth = new TuvlAuth({ baseUrl: "http://localhost:8885" });
const { access_token } = await auth.loginWithPassword("me@example.com", "secret");
```

### Bootstrap (one-time IAM init)

```ts
// First call ever: creates the superadmin user and returns a token.
// Every subsequent call rejects with HTTP 409.
const { access_token } = await auth.bootstrap({
  email: "admin@example.com",
  password: "change-me-now",
  admin_scope: "iam:admin",
});
```

Only a server that mounts the `iam` API group answers this: the dev server, or one with `iam` in `spec.api.expose`. A production server (`tuvl >= 2.1`) does not, and replies 404. Create its first administrator with `TUVL_BOOTSTRAP_ADMIN_EMAIL` / `TUVL_BOOTSTRAP_ADMIN_PASSWORD` or `tuvl iam`.

### OAuth2 login (browser)

```ts
// Redirect the browser to the provider's login page
window.location.href = auth.getOAuthLoginUrl("google"); // or "github" / "microsoft"

// On the landing page (TUVL_OAUTH_UI_REDIRECT_URL) the token is in the URL fragment, which never reaches a server log.
// readOAuthToken reads it and, with clear: true, takes it out of the address bar and the history:
import { readOAuthToken } from "@tuvl/client";
const token = readOAuthToken({ clear: true }); // undefined when the page was not reached by a sign-in
if (token) client.setToken(token);
```

Open the start URL in the browser that will receive the callback: the server sets a short-lived cookie when the flow starts and
refuses a callback that arrives without it (`tuvl >= 2.1`). Without a `TUVL_OAUTH_UI_REDIRECT_URL` the callback answers with JSON
(`{ access_token, token_type }`), the form a CLI or a server uses.

### Set a password from a link

An administrator invites a user with `tuvl iam users invite` (or `POST /auth/admin/users/{id}/invite`) and gives them a link that holds a
one-time token. The page behind the link sets the password with it; no sign-in is needed, because the token is the credential:

```ts
const auth = new TuvlAuth({ baseUrl: "http://localhost:8885" });
await auth.setPassword(tokenFromTheLink, newPassword); // 204; throws TuvlApiError 400 (used, expired or unknown) or 422 (the password rule)
const { access_token } = await auth.loginWithPassword(email, newPassword);
```

The token works once and expires; setting a password ends the user's open sessions. `auth.jwksUrl()` is where the server publishes its signing
keys (`/auth/jwks.json`), for a service that verifies tokens itself.

### Read the token locally

Access tokens are Ed25519-signed JWTs, so their claims are readable on the client — enough to
show who is signed in and to refresh before expiry:

```ts
import { isTokenExpired, readToken } from "@tuvl/client";

const claims = readToken(token);   // { sub, groups, scopes, tenant?, iat, exp?, ... }
if (isTokenExpired(token)) {       // expired, or within 30 s of it
  token = (await auth.refresh(token)).access_token;
}
```

`readToken` throws when the payload is not an object, `groups` or `scopes` are not lists of strings, or `exp` is not a number.
It does **not** verify the signature — use it for display, not for access decisions in
a client you don't control. The server is the authority, and only it knows about logouts and
ended sessions. Services that verify tokens themselves can fetch tuvl's public key from
`GET /auth/jwks.json` (`alg: EdDSA`).

### Get current user identity and roles

`getMe()` asks the server, so it also fails for a revoked token or a user whose sessions were
ended:

```ts
const me = await auth.getMe(token);
// me.user_id  — user UUID
// me.groups   — role names e.g. ["hr_manager", "member"]
// me.scopes   — permission scopes e.g. ["candidate:read"]
// tuvl >= 2.2 also returns the profile, read on every call (null for a non-user subject such as the dev principal):
// me.email, me.first_name, me.last_name, me.federated_provider ("google", or null for a password account), me.created_at

if (me.groups.includes("hr_manager")) {
  // show HR features
}

if (me.scopes.includes("iam:admin")) {
  // show admin panel
}
```

### Token refresh

```ts
const { access_token: newToken } = await auth.refresh(currentToken);
client.setToken(newToken); // update the workflow client in-place
```

### Logout

```ts
await auth.logout(token);
// delete token from localStorage / state after this
```

---

## Role management

`client.roles()` is what an application's own screen needs to let someone decide who holds which role, and nothing more: list the roles, find users, add a user to a role, remove one, disable or re-enable a role. Creating roles, changing what a role grants, adding a permission to an endpoint and creating users are development-time work (`RoleSeed`, `tuvl iam`), so there is no call for them.

```ts
const roles = client.roles();

if (await roles.isAvailable()) {
  const all = await roles.list();                       // name, is_active, scopes (read-only), member_count
  const reviewers = all.find((r) => r.name === "reviewers")!;

  const { items, next_cursor } = await roles.findUsers({ q: "alice", limit: 10 });
  await roles.addUser(reviewers.id, items[0].id);       // adding twice is harmless
  const members = await roles.members(reviewers.id);    // { items, next_cursor }
  await roles.removeUser(reviewers.id, items[0].id);    // 404 if they were not a member

  await roles.disable(reviewers.id);                    // grants nothing; members keep the role, their sessions end
  await roles.enable(reviewers.id);
}
```

| Call | Request |
|---|---|
| `list()` | `GET /auth/roles` |
| `members(roleId, { limit?, cursor? })` | `GET /auth/roles/{id}/members` |
| `findUsers({ q?, limit?, cursor? })` | `GET /auth/roles/candidates` |
| `addUser(roleId, userId)` | `PUT /auth/roles/{id}/members/{user_id}` |
| `removeUser(roleId, userId)` | `DELETE /auth/roles/{id}/members/{user_id}` |
| `setActive(roleId, active)`, `disable`, `enable` | `PATCH /auth/roles/{id}` |
| `isAvailable()` | `GET /auth/roles`: `true` unless the server answers 404 |

Pages are ordered by email; pass a page's `next_cursor` as `cursor` for the next, and stop when it is `null`. Every call takes `{ token, signal }` like the rest of the client.

**Server side.** The `roles` API group is **not mounted on a production server** until the operator turns it on (`spec.api.expose: [auth, roles]` or `TUVL_API_EXPOSE=auth,roles`), so `isAvailable()` is `false` there by default. The token needs the `roles:manage` scope (`iam:admin` also passes). A caller without `iam:admin` can change a role only if every scope it grants is one they hold themselves, and never a role carrying `iam:admin` or `roles:manage`: the server answers `403` and says why. Removing or disabling the last administrator is refused with `409`.

**Keep the token small.** A manager token can change who has access to what. Use a short-lived token, put the role screen in a part of your app that only managers reach, and do not reuse that token elsewhere. See [Role management](https://tuvl.dev/security/iam/) in the tuvl docs.

---

## CRUD — model data access

`client.crud(modelName)` returns a `CrudClient` that targets the auto-generated REST endpoints at `/models/{modelname}/`. The token and base URL are shared with the parent `TuvlClient`. In tuvl 2.x CRUD is off by default: a model opts in per operation with `spec.api.crud: [list, read, create, update, delete]`.

```ts
import { TuvlClient } from "@tuvl/client";

const client = new TuvlClient({ baseUrl: "http://localhost:8885", token });

// List all candidates (default limit: 100)
const all = await client.crud("candidate").list();

// Filter + embed relations
const screened = await client.crud("candidate").list({
  filters: { stage: "screening" },
  include: ["posting"],
  limit: 50,
  offset: 0,
});

// Get one record by UUID
const c = await client.crud("candidate").get("uuid-here");

// Get one with embedded relations
const cFull = await client.crud("candidate").get("uuid-here", {
  include: ["posting", "assessments"],
});

// Create
const created = await client.crud<CandidateRead, CandidateCreate>("candidate")
  .create({ name: "Alice", email: "alice@example.com", stage: "applied" });

// Partial update (PATCH — only the fields you pass are changed)
const updated = await client.crud("candidate").update("uuid", { stage: "interview" });

// Delete (resolves void on HTTP 204)
await client.crud("candidate").delete("uuid");
```

### `client.crud<TRead, TCreate, TUpdate>(modelName)`

Returns a `CrudClient<TRead, TCreate, TUpdate>` instance. All type parameters default to `unknown` / `Partial<TRead>`. The model name is lowercased and URL-encoded (an empty name, `.` and `..` throw a `TypeError`). A refused call rejects with `TuvlApiError`.

What a server from `tuvl 2.1` does that the client passes through unchanged:

- Fields the model marks `secure: true` are left out of every read (`list`, `get`, and records embedded with `include`) unless the
  token has `{modelname}:read_secure` or `iam:admin`; type them as optional.
- `include` needs read access to the related model too, else `403`; the embedded records now arrive.
- `update()` is a `PATCH`: a field you leave out is untouched, and `null` clears a nullable field (`422` on one that is required).
- Lists come in a stable order (by primary key); `limit` and `offset` page through them.
- A write the database refuses answers `409` (a unique value is taken) or `422` (a required value is missing).

### `CrudListOptions`

| Option | Type | Description |
|---|---|---|
| `limit` | `number` | Max records to return (server default: 100, max: 1000) |
| `offset` | `number` | Pagination offset |
| `filters` | `Record<string, string>` | Field filters: `{ stage: "screening" }` → `?filter[stage]=screening` |
| `include` | `string[]` | Relation names to embed: `["posting"]` → `?include=posting` |
| `token` | `string` | Per-call token override |
| `signal` | `AbortSignal` | Cancellation signal |

### Auth scopes required

| Operation | Required scope |
|---|---|
| `list()` / `get()` | `{modelname}:read` |
| `create()` / `update()` | `{modelname}:write` |
| `delete()` | `{modelname}:delete` |

---


## Lower-level exports

`Transport` (fetch wrapper with auth; `request()` returns the raw `Response`),
`parseSseStream(response)` (async iterator of `RunEvent`), `TERMINAL_STATUSES`,
`WAITING_STATUSES`.

## Migrating from 1.x

1.x `execute(name, { payload, onProgress })`, `executeVersioned`,
`resumeWorkflow`, manifests and the per-step SSE frames are gone. Use
`execute(name, input)`; follow progress with `RunHandle.events()`; answer a
person with `approvals.decide()` instead of resuming an instance.

## Development

```bash
pnpm install
pnpm typecheck && pnpm lint && pnpm test && pnpm build
# live tests against a server running live/workflows/approve_amount.yaml
TUVL_LIVE_URL=http://localhost:8885 TUVL_LIVE_TOKEN=... pnpm test src/live.test.ts
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Links

- Documentation: [tuvl.dev](https://tuvl.dev)
- The engine: [tuvl-io/tuvl](https://github.com/tuvl-io/tuvl)
- Issues and pull requests: [CONTRIBUTING.md](CONTRIBUTING.md); security reports: [SECURITY.md](SECURITY.md)

## License

Apache License, Version 2.0 — see [LICENSE](LICENSE) and [NOTICE](NOTICE). Versions before `2.0.0-beta.2` keep the terms they were published with.
