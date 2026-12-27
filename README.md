# mandala-computer

TypeScript SDK for [Mandala Computer](https://mandala.computer) — cloud desktops
for AI agents.

A real Linux desktop your code can **see and drive**: screenshots come back as
bytes, clicks go in as coordinates, and a shell in the guest is one call away.

> **Status: alpha.** The surface is settling; expect breaking changes before
> 1.0. Tracks the platform's `/api/v1`, which is itself still moving.

Zero runtime dependencies. Node 22+, and anywhere else with `fetch` — Bun, Deno,
workers, the edge. (The `mandala` CLI is Node-only; the library is not.)

Runtime and individual exec calls do not add a charge to the monthly subscription.
Running computers consume running capacity; AI-credit usage is charged separately.

## Install

```sh
npm install mandala-computer
```

Published as ES modules, with type declarations alongside. The install also
puts a `mandala` command on your PATH; see [The `mandala` CLI](#the-mandala-cli).

To install only the CLI, for use outside a project, use Homebrew or the
installer script:

```sh
brew install mandalacomputer/tap/mandala
# or
curl -fsSL https://mandala.computer/install.sh | sh
```

Both install this same package. The formula brings Homebrew's own `node`; the
script needs Node 22+ and npm already present, never uses `sudo`, and falls
back to `~/.local` when npm's global prefix is not writable. It takes
`--version` and `--prefix` after `sh -s --`.

Sign in once on your local Node installation:

```sh
mandala login
# Or request exactly one workspace and save a named profile:
mandala login --profile Work --workspace Research
```

Compare the code shown in your terminal with the browser approval page, confirm
the account and scope, and approve. The first command requests access to the
whole account. The CLI always prints the URL and code for manual or headless use.
A successful login saves a normal device-named API key in
`~/.mandala/credentials.json`; it never prints the key. Revoke it in **Settings →
Credentials → API keys** when access is no longer needed. Treat the file like a
password and never ship a credential to browser users.

You can also create a key in Settings and use `MANDALA_API_KEY` or `apiKey`.
Resolution happens once when constructing a client: a supplied `apiKey` wins,
then a nonempty `MANDALA_API_KEY`, then the credentials file. An explicit empty
or wrong-type key fails instead of falling through. Empty environment values
are absent. A key supplied explicitly or through the environment performs no
credential-file or home-directory lookup, even when `profile` is set.

File selection uses `new Client({ profile: 'Work' })`, then `MANDALA_PROFILE`,
then the saved default. Profile names are case-sensitive ASCII names of 1–64
characters, starting with a letter or digit and continuing with letters, digits,
dots, underscores or hyphens; object-prototype names are reserved. A file key
is bound to its saved API base, including its complete path prefix. An explicit
or environment base override must match that canonical base. Invalid stores,
permissions, missing profiles, or mismatched bases fail locally before a request.
Existing clients retain their selected key after the file changes; a new client
reads the latest file. A revoked key raises the normal `AuthenticationError`
with status 401 and its revoked reason, without fallback, replay, or automatic login.

Local file authentication requires POSIX owner/mode verification: an owned real
0700 `~/.mandala` directory and an owned regular 0600 file with one link.
Symlinks, hardlinks, unsafe modes, malformed JSON, files above 64 KiB, and more
than 100 profiles are refused. Windows file protection is unsupported in this
version; explicit/environment keys still work. Browser and default package
conditions support explicit keys and injected `fetch`; they never import the
local filesystem or use browser storage for profiles.

The same file can be read by the Python SDK and local MCP server. After login,
no API-key environment variable is needed for local clients:

```sh
mandala computers list --profile Work
claude mcp add mandala -- npx -y mandala-computer-mcp --profile Work
```

Requests go to `https://app.mandala.computer/api/v1`; `MANDALA_BASE_URL` or
`new Client({ baseUrl })` points them elsewhere, and `apiKey` is the same
option for the key. `timeoutMs` on the client is the per-request budget — 60
seconds unless a call knows it needs longer, `0` to disable — and `fetch` takes
an implementation of your own if you have proxies or certificates to configure.
Every request carries `User-Agent: mandala-computer-ts/<VERSION> node/<version>`;
`userAgent: 'my-app/1.2'` appends your own token to it. In a browser, which does
not let a page set that header, none is sent.
The `timeoutMs` a *wait* takes is a different number and is documented with each:
it bounds the whole loop rather than one request, and can be far longer, because
what those wait for outlives any single request. Each method takes
a `signal` among its options, so any one request can be cancelled.

## Use

```ts
import { Client } from 'mandala-computer';

const client = new Client();                  // environment key or saved default profile

const c = await client.computers.launch({ template: 'base' });
try {
  await c.open('https://example.com');        // on the screen, not as root
  const png = await c.screenshot();
  await c.click(640, 400);
  await c.type('hello');
} finally {
  await c.delete();
}
```

`launch()` creates once, waits for the disk, starts the computer if needed, and
returns when its guest agent answers and, on Linux, when its desktop session
exists (`waitForDesktop()`), so a first `exec(..., { desktop: true })` is not
refused as having no desktop session. It accepts every `create()` option;
`start: false` is sent unchanged to create, then launch starts the computer after
its disk is ready. An already admitted start is waited on, and a failed start is
reported without being retried in that call (a launch resent under the same key
reads the computer afresh and may start it again; see [Operations](#operations)).
With `secrets` bound, it also waits until they
have reached the desktop, so the first command on the returned computer sees
them; a delivery that failed throws, naming why. With a browser proxy it waits
until the browsers have it (`waitForBrowserProxy()`), and with an egress proxy
that names credentials until the host holds them (`waitForEgressProxy()`):
until then every connection the computer opens is closed.

Pass `{ timeoutMs: 600_000, signal }` as the second argument for a larger build or
cancellation. The default readiness budget is 180,000 milliseconds, or 300,000
for a macOS computer (which can take about five minutes to boot), beginning
after create returns. Disk, running, guest, secrets, proxy and desktop waits share the remaining budget,
including elapsed start work. Create and start retain their usual transport
deadlines, so this is not a total wall-clock limit on launch. `pollMs` defaults
to 3,000 for all stages.

The returned computer is persistent. A failed or cancelled launch can leave a
computer behind; SDK errors after creation include its id and keep their type
(including `TimeoutError`). Cancellation preserves the caller's original reason.
No failure automatically deletes the computer. The `finally` above cleans up
after a successful return; use the id in a readiness error to inspect or delete
a computer whose launch failed.

For cleanup tied to a callback, use `ephemeral()`:

```ts
await client.computers.ephemeral({ template: 'base' }, async (c) => {
  await c.waitForGuest();
  await c.open('https://example.com');
});                                           // destroyed here, even if the block threw
```

`create()` returns as soon as provisioning responds and never deletes anything.
Use it when you want to manage each readiness stage yourself.

A create takes a `name`, and `start: false` leaves the computer stopped. Finding
one again is `computers.get(id)` or `computers.list()`; a handle you already
hold is re-read with `c.refresh()`, and renamed with `c.rename('staging')`. Every
field on the handle — `status`, `os`, `cpu`, `ramMb`, `createdAt` and the rest —
is what the last payload said, and `c.raw` is that payload.

On a runtime with explicit resource management, `ephemeral` also works as a
disposable:

```ts
await using c = await client.computers.ephemeral({ template: 'base' });
await c.waitForGuest();
```

**If the block throws and the cleanup delete fails too, both errors arrive** —
a `SuppressedError` whose `.suppressed` is the block's own error, the fault to
read first, and whose `.error` is a `MandalaError` naming the machine that is
still consuming resources. Both spellings fill those two fields the same way, so a cleanup
failure is never the thing that goes unmentioned.

Read `.error`, not `.message`: the top-level message is the one field the two
spellings cannot agree on, because the runtime writes its own generic text over
it for `await using`. And on Node 22, where `SuppressedError` is not a global,
the same three fields arrive on a plain `Error` named `SuppressedError` — so
`err.name === 'SuppressedError'` is the portable test and `instanceof` is not.

A 404 from the cleanup is not one of these: the block deleted the machine
itself, and its own error stands alone.

Computers are Linux desktops unless you ask for another OS. macOS computers
(`os: 'macos'`) are available on request: `account.capabilities.macos` says
whether your account has them (see [Account quota](#account-quota)). They run
only on pay as you go (and Internal), after an owner accepts Apple's macOS
licence on the Billing page; otherwise starting, restoring or resuming one is
refused with `MACOS_PLAN_REQUIRED` or `MACOS_LICENCE_REQUIRED` (see
[Errors](#errors)). On macOS these are refused with `unsupported_on_macos`,
which never clears: `execBackground()` and `exec` with `desktop: true`,
`update()` (rename and resize included), file transfer, windows, the clipboard,
`paste()`, snapshot schedules, browser connections, the credential gateway,
artifacts, SSH and public URLs. No plan includes Windows: a Windows computer
exists only where Windows has been granted to your account
(`capabilities.windows`), currently through a licensed Windows template assigned
to it, and such a computer cannot be cloned, resized or moved. Where this README
describes Windows behaviour, it applies to those computers.

### Sizes

`size` names a template and a CPU/RAM/disk shape together, and these are the
shapes the platform keeps pre-booted — so naming one is the likeliest way to get
a computer in about a second rather than a cold boot.

```ts
for (const s of await client.sizes.list()) {
  console.log(s.id, s.label, s.cpu, s.ramMb, s.allowed ? '' : `needs ${s.cheapestPlan}`);
}

const c = await client.computers.create({ size: 'large' });
```

`allowed` is about your plan's per-computer ceilings only — what the account
already holds is not counted, so a create at an allowed size can still be refused
against the plan's pools.

It cannot be combined with `template`, `cpu`, `ramMb` or `diskGb`. Sending both
throws before any request is made.

### Your own templates

A template is a `mandala/v1` document — the image family it resolves to, what it
is layered onto, and the shape a computer gets when the create names no numbers.
Publishing one gives it a ref you can launch by name.

Templates are the account's catalogue, not a workspace's, so publishing,
reading one of the account's own back and retiring need an account-wide key.
An API key confined to a workspace is refused all three with a
`PermissionDeniedError` (`403`); it can still list templates, read `system`
ones and launch a computer from a template by its ref.

```ts
const doc = await readFile('devbox.yaml', 'utf8');

// Worth doing while you iterate: this reports EVERY problem at once, and claims
// no ref. It does not throw for an invalid document — that is the answer.
const check = await client.templates.validate(doc);
if (!check.valid) throw new Error(check.problems.join('\n'));

const t = await client.templates.publish(doc);
const c = await client.computers.create({ template: t.ref });
```

If create returns a `ConflictError` whose body has
`code: "template_image_preparing"`, inspect `body.preparation.state` and
`body.preparation.error` before deciding to continue. The server's valid
`Retry-After` header is exposed as `err.retryAfterMs`; it is undefined when
absent or malformed. After that delay, repeat the original create body,
including the same nonempty `template`, and add `body.template_transfer` as
`templateTransfer`. Preserve the token exactly; it must be a nonblank string
and cannot be combined with `size`.

The token preserves the selected image and is **not an idempotency key**. Stop
after a successful create, and do not automatically replay after an ambiguous
response. `isTransient` returns false for this preparation conflict because
continuing requires the token, and the SDK never retries the create for you.

A valid answer carries more than the verdict. `docDigest` identifies the
document: it changes with anything that changes what the document means, a
label included, and not with comments, key order, whitespace or YAML vs JSON.
`buildDigest` covers only what decides the image, so comparing it against a
previous run tells you whether an edit means a rebuild. Publishing an invalid
document is a `400` that lists every problem too, as `err.body.problems`.

`buildDigest` is present only for a document with no `spec.from`, which builds
nothing (build steps need a parent to layer onto). A document that names a
parent has **no** `buildDigest` — it cannot be computed without the parent's —
and gets `buildDigestNeeds` in its place, a sentence saying what is missing.
The two are never both present, so read the second when the first is absent
rather than treating the absence as unexplained:

```ts
if (!check.buildDigest) console.log(check.buildDigestNeeds);
```

`canonical` is the document as the digests were taken over it, key order and
whitespace normalised — hash it yourself to check `docDigest` rather than
trusting the platform to have done it honestly. `template` is the catalogue row
the document describes, in the same shape `templates.list()` answers — so what a
validated document would look like in a picker is readable before it is
published.

**The namespace is your account.** `metadata.namespace` has to be your account
id — anything else is a `403`, `system` included — and this SDK does not rewrite
it, because publishing a ref that is not the one in your file would be worse than
refusing.

**A ref is immutable.** Publishing the identical document again succeeds and
changes nothing, so a pipeline that republishes on every commit is safe.
Publishing a *different* document under the same ref is a `ConflictError`; bump
`metadata.version`. What counts as different is the digest, so a changed label is
a change. Retrying does not help with that conflict, nor with a retired ref or
either of the account's template ceilings: every `ConflictError` from
`publish()` carries a permanent `reason` (`exists` where the platform sent none),
so `isTransient` answers `false` for it.

Read one back — yours or `system`, so you can see what you are layering onto:

```ts
// The namespace is your account id — the same one your document's
// `metadata.namespace` names. `ref` is where to read it back off a publish.
const namespace = t.ref.split('/')[0] ?? '';

const base = await client.templates.get('system', 'base');
const pinned = await client.templates.get(namespace, 'devbox', { version: '1.0.0' });
```

Without `version` you get the newest, which is also what a create naming the
unpinned `namespace/name` resolves to.

Reading a template document, a `system` one included, needs the member role or
higher: a viewer's key gets a `PermissionDeniedError` (`403`) from
`templates.get()`, though it can still list the catalogue with
`templates.list()`.

`templates.list()` is the catalogue — the images a computer can be created
from, each with the `ref` a create names it by — and `templates.schema()` is
the JSON Schema for a `mandala/v1` document, returned as it is so an editor or
a validator can be pointed at it. The URL it is served from needs an API key,
so an editor cannot fetch it by its `$id`: save what `templates.schema()` (or
`mandala templates schema`) returns to a file and point the editor at the
file.

#### Retiring one

```ts
await client.templates.retire(namespace, 'devbox', { version: '1.0.4' }); // one version
await client.templates.retire(namespace, 'devbox');                      // every version
```

Omitting `version` retires the **whole name** — deliberately not `get`'s "the
newest", which on a delete would let a loop walk backwards through a history it
never asked about. An empty string is refused before it is sent, for the same
reason.

**Computers are not affected.** A computer is built from the image the ref
resolved to and holds no reference to the document, so anything already running,
stopped or suspended is untouched. What a retire breaks is resolution: a *new*
create naming the ref is refused.

**The ref stays spoken for, and still counts once.** Publishing it again is a
`ConflictError`, identical bytes included, and `refsClaimed` on the result does
not go down — it is the count against a much larger, separate ceiling than
`templates`. A ref you retired is a `NotFoundError` whose message names the date
it went, rather than claiming the template never existed; read the message before
concluding you mistyped something.

### Building one

A document that declares `spec.build` steps or `spec.env` has to be compiled
into an image before anything can launch it. That is minutes of work — an agent
image is roughly fifteen — so it never blocks:

```ts
const build = await client.builds.start(doc);
const out = await client.builds.wait(build.id);

if (out.status !== 'succeeded') {
  // Not every failed build has a failed step: it may have failed before the first.
  const failed = out.steps.find((s) => s.status === 'failed');
  const where = failed ? `step ${failed.n} (${failed.kind} ${failed.label})` : 'the build';
  console.error(`${where} failed: ${out.error}`);
}
```

`wait` does **not** throw for a build that failed. `succeeded` and `failed` are
two situations with two remedies — one has an image, the other has a step to fix
— and an exception flattens them into "something went wrong". Read `status`.

Identical documents share an image, which is what makes a repeated build cheap;
`builds.start(doc, { noReuse: true })` builds again regardless. The namespace
and the `spec.family` both have to be yours, and either one that is not is a
`PermissionDeniedError`; `spec.from` has to name a `system/...` template, or it
is a `400`. A `ConflictError` is told apart by `err.reason`: `"contention"` means
every builder is busy or has no room, and is worth retrying (a build can hold one
for up to about 45 minutes); `"unsupported"` is final, because a secret the
document names cannot be delivered until it is replaced, or because no builder
that answered can take the document. `isTransient(err)` makes that distinction
for you. One build runs per account at a time: another is a `RateLimitError`
(`429`) until the first ends or is cancelled, and so is going past your plan's
builds for a rolling day. A `builds.start()` answered by a `503` whose outcome
is unknown counts as running for up to an hour, even when `builds.list()` shows
nothing running, and a build whose hypervisor stops answering can count as
running for two hours or more after it started. A build your storage pool has no
room for, or a plan that does not include building, is a `PlanLimitError`
(`402`). `builds.get(id)` is the job, `builds.progress(id)` is what it is doing
and stays readable after it has finished, and `builds.list()` is every build the
fleet still holds a record of.

`builds.cancel(id)` stops a build that is still running. It answers the build
as it stands, still `running`; read it again (or `wait` on it) to see it end,
usually within seconds, as `failed` with an `error` that says it was cancelled.
Nothing is published. Until it has ended it still counts as the account's
running build, so `builds.start()` is refused until then. A build that has
already finished is a `ConflictError`, and one that finished publishing before
the stop reached it stays `succeeded`.

Builds are the account's, like the templates they build. Every `builds` method
needs an account-wide key and the member role or higher, reads included: an API
key confined to a workspace, or a viewer's key, gets a `PermissionDeniedError`
(`403`) from `start`, `list`, `get`, `progress`, `events`, `cancel` and `wait`
alike. A role lowered to viewer while `events()` is open or `wait()` is polling
ends it with that error, as a revoked key does. A workspace key launches a
computer from a published template by its ref instead.

A build's steps can read secrets: list them under `spec.secrets` (on by
default), each by its id and the variable to read it `as`, never by value. They
are resolved among the account-wide secrets, each frozen at the revision current
when the build is submitted, and a document may name at most 32
(`templates.validate()` does not check that limit). A malformed reference is a
`400` that says what is wrong; one that does not resolve — a workspace's
secret, another account's, or one that was deleted — is a `400` that does not
say which; neither is worth retrying. A secret that resolves but cannot be
delivered (its value cannot be read, or is not text) is a `ConflictError` with
`reason: "unsupported"`, final until the secret is replaced. A `503` saying
secrets are not available is worth trying again later.

For a terminal, stream it instead of polling:

```ts
for await (const p of client.builds.events(build.id)) {
  console.log(`${p.phase} ${p.step}/${p.of} ${p.note}`);
}
```

Each event is news — the platform sends one only when something moved — and the
last one is the `done`, **including for a build that failed**.

The loop above throws for three reasons, all of them about the stream rather than
the build: an `error` event, a final event whose payload is malformed, and a
stream that ends without a final event at all. The last two matter because
returning quietly would make a cut stream indistinguishable from a finished
build. All three say the build is probably still running and point at
`builds.progress`. Breaking out early is not one of them — that closes the stream
and throws nothing. An account may hold eight streams open at once.

After a successful build, launch the published template with
`client.computers.create({ template: t.ref })`. A pinned template version
selects the latest successful image built from that exact document; an
unpinned ref first selects the newest published template version. Existing
computers keep their original image when a later build becomes available.

A create may need to prepare that image before it can launch. Follow the
[template preparation guidance](#your-own-templates) for a
`template_image_preparing` response: inspect its state and error, then make a
deliberate continuation with the returned delay and token and all original
create arguments. For other image refusals, inspect the response before
deciding whether to rebuild or retry.

Two of those refusals never clear, and both arrive as a `400` — a bare
`APIError` rather than the `UnavailableError` a `503` becomes. (A create
answered `503` may already have happened, so `isTransient` answers false for it
too: look for the computer first, and if you send the same create again, pass
`{ idempotencyKey: err.idempotencyKey }` so it is not done twice.) A document
that builds into a family this account may not build into is one: no hypervisor
will launch it, and what changes the answer is publishing a new version, not
sending the create again. A document that builds nothing and names an account
family is the other: a create is served only from the families that ship with
the product.

### Resolution

Create-time, and **only** create-time: the screen is part of the machine QEMU
builds, so changing it needs a new computer.

```ts
const c = await client.computers.create({ template: 'base', resolution: '1920x1080' });
const { width, height } = c.screen;           // what every coordinate is in
```

On a macOS computer the screen size is fixed: leave `resolution` out (a plain
size is ignored, one with a depth is a 400), and read `c.screen` only once the
computer is running, because the create answer carries a placeholder.

Unreachable, deleted and lost records can have no screen to report. Check
`c.resolution` directly before reading `c.screen`; when it is empty, `c.screen`
throws `ValidationError`:

```ts
if (c.resolution) {
  const { width, height } = c.screen;
  console.log(width, height);
}
```

Read `c.screen` rather than assuming 1280x800. Computer-use accuracy is
resolution-sensitive, and a model told the wrong numbers clicks proportionally
short of everything it aims at:

```ts
const tool = {
  type: 'computer_20250124',
  name: 'computer',
  display_width_px: c.screen.width,
  display_height_px: c.screen.height,
};
```

### Driving the desktop

The verb set is Anthropic's computer tool, in full — so whatever a computer-use
model emits, there is a method for it:

```ts
await c.move(100, 200);
await c.click(100, 200);
await c.click();                              // where the pointer already is
await c.click(100, 200, ['shift']);           // held for the click
await c.rightClick(100, 200);
await c.middleClick(100, 200);
await c.doubleClick(100, 200);
await c.tripleClick(100, 200);                // selects a line in most editors
await c.drag(400, 300, { x: 100, y: 200 });   // one gesture, not two clicks
await c.mouseDown(100, 200);
await c.mouseUp(400, 300);
await c.scroll(640, 400, { direction: 'down', amount: 3 });
await c.scroll(640, 400, { direction: 'right', modifiers: ['shift'] });
const { mechanism } = await c.type('hello');  // 'physical' | 'unicode' | 'mixed'; 'vnc' on a macOS computer
await c.paste('Café — 東京 😀');               // clipboard + Ctrl+V; { shortcut: 'ctrl+shift+v' } for terminals
await c.key('ctrl', 'c');                     // X11 keysyms work too: Page_Down, BackSpace
await c.key(['ctrl', 'c'], { signal });       // the same chord, cancellable
await c.holdKey(['shift'], 1.5);               // at most 30 seconds, 10 on a macOS computer
await c.wait(2);
const at = await c.cursorPosition();          // undefined if nothing has placed it
```

No coordinate means "where the pointer already is", which is a real and different
request from clicking (0, 0). Half a coordinate — `click(5)` — is refused rather
than completed with a zero: it would succeed, at the wrong place, and nothing
would say so. Coordinates are whole pixels: a fraction, such as a box's centre
worked out as `x + width / 2`, is refused with a `ValidationError` before it is
sent (the platform would answer it with a 400), so round a computed position. Modifiers are a positional on the clicks and an option on
`scroll`, and the wrong spelling of either is refused rather than sent with
nothing held down. A `drag` with no `from` starts where the pointer is, and is
refused if nothing has placed it yet.

On a macOS computer, a click, `mouseDown`, `mouseUp` or `scroll` with no
coordinate acts where the API last put the pointer, not where a person has since
moved it on the desktop. While the cursor position is not known, as on a new
computer, it is refused with a `400` (`code` `invalid_input`), and so is a `drag`
with no `from`: give a coordinate, or `move` first. The refusal comes when the
action runs, so a suspended computer has been resumed first.

`type` takes 1 to 400 characters. Plain ASCII is typed as key events, about
12 ms a character; text with anything else in it is typed whole by a guest
helper using GTK Unicode composition, which works in supported Chromium GTK3 and
Xfce Terminal setups on Linux X11 and is **refused**, not typed partially,
elsewhere (Firefox, GTK4, Windows, Wayland, macOS). Unsupported text is refused before
a key is pressed; bare CR and other control characters are refused too. The
answer's `mechanism` says how it was typed (always `vnc` on a macOS computer,
where every action in a batch result carries it). It confirms dispatch, not that
the application accepted the text, so check the result — and a failure part-way
can leave partial text, so look before retrying. For long text, `paste` writes
the clipboard (up to 8192 bytes) and presses the shortcut; it replaces the
clipboard and leaves it replaced, and a success likewise means delivered, not
inserted. A macOS computer refuses `paste` (422,
`reason: "unsupported_on_macos"`): there, split long text over several `type`
calls, ASCII only.

Every one of these but `cursorPosition` takes `{ context: true }` (on `key`, in
the array form) and then answers the desktop as it stands just after the
action: the windows `windows()` lists by default and the `focused` one, saving
a second request. An action that answers nothing resolves to that
`InputContext` instead of `undefined`, and `type` carries it as
`result.context`:

```ts
const after = await c.key(['ctrl', 'l'], { context: true });
after.focused?.title;                        // what has the keyboard now
const { mechanism, context } = await c.type('hello', { context: true });
```

The windows are read once, straight after the action, with no settle wait, so a
window still opening may not be listed yet. When they cannot be read — a
Windows guest, a macOS computer (which never reports a context), no desktop
session — `windows` is `null` and `error` says why; the action itself still
happened, so do not send it again.

When the focused window is Chromium, the context also carries the page on
screen as `dom`: its `url`, `title`, and the interactive elements visible in it
— links, buttons, form fields — each with a box in screen pixels, so you can
click one without a screenshot to find it:

```ts
const ctx = await c.click(640, 400, [], { context: true });
const next = ctx.dom?.elements.find((e) => e.text === 'Next');
if (next) await c.click(next.x + Math.floor(next.width / 2), next.y + Math.floor(next.height / 2));
else console.log(ctx.error);                 // why there is no page, when there is none
```

Firefox, the default browser, has no `dom`, and neither does any other window:
`dom` is `null` and `error` says why, beside the windows. Open the page in
Chromium to get one:
`c.exec('nohup chromium https://example.com >/dev/null 2>&1 &', { desktop: true })`.
A password field's value is never read, and a computer made from an image built
before page context answers `error` saying so.

#### OpenAI action batches

An OpenAI computer-use model answers with a list of actions. `inputBatch` sends
1 to 32 of them as one request, in OpenAI's own spelling (`click`,
`double_click`, `move`, `drag`, `scroll` with `scroll_x`/`scroll_y`,
`keypress`, `type`, `wait`, `screenshot`), so a Responses API `computer_call`'s
`actions` can be passed as they came:

```ts
const done = await c.inputBatch(call.actions);       // { ok, completed, results }
const shot = await c.screenshot();                   // `screenshot` is a marker: read the picture after
```

The batch is checked before anything is sent: an unknown type, a missing or
extra field, or more than 32 actions is a `ValidationError`. The platform then
checks it again, and its combined limits (typed characters, wheel notches, drag
points and waits) before it wakes a suspended computer. It runs on one input
lane, so no other API input interleaves. `{ context: true }` adds the desktop
after the batch, as `type` does.

To act and look in one request, ask for the screen after the batch:

```ts
const done = await c.inputBatch(call.actions, { screenshot: { settleMs: 500, scale: 0.5 } });
const png = done.screenshot?.bytes; // a fresh capture; done.screenshotError when it could not be taken
```

`screenshot: true` takes a full-size PNG 700 ms after the last action. An object
takes `settleMs` (0 to 5000) and `screenshot()`'s `width`, `scale`, `format` and
`quality`. A batch that stops part-way carries its picture on
`err.result.screenshot`. It costs the rate limit what a batch and a screenshot
cost apart. A macOS computer answers only the full-size PNG.

Remove `screenshot` actions before sending to a macOS computer: one stops the
batch there with an `InputBatchError` after the actions before it ran. A
`wait_for` check, a `back` or `forward` button, or text that is not ASCII refuses
the whole batch there.

A batch can also hold checks, which are this platform's rather than OpenAI's. A
`wait_for` step waits for a condition and stops the batch there when it does not
hold, so the next action never runs against a screen that has not caught up:

```ts
const done = await c.inputBatch([
  { type: 'click', x: 640, y: 400, button: 'left' },
  { type: 'wait_for', until: 'screen_stable', stable_ms: 500, timeout_ms: 5000 },
  { type: 'wait_for', until: 'window_title', contains: 'Settings' },
  { type: 'type', text: 'hello' },
]);
console.log(done.results[1].waitedMs); // how long that check waited, in milliseconds
```

`until` is `screen_changed` (the screen, or `region` `{ x, y, width, height }`,
differs from just before the previous action, so a change that action caused is
seen however fast), `screen_stable` (unchanged for `stable_ms`, 100 to 10000,
default 500) or `window_title` (the focused window's title contains `contains`,
1 to 256 bytes, ignoring case; Linux computers). `timeout_ms` is 0 to 30000,
default 10000, and `0` checks once. A batch's check timeouts and one-second waits
together are at most 60 seconds. A step is a `ValidationError` before anything is
sent if it breaks these, or carries a field its `until` does not read.

A check that is not met is an `InputBatchError` with status 400, and
`err.result.error` names the condition. Unlike most 400s it is not final: the
actions before it ran, so take a fresh screenshot and decide. To wait on something
inside the computer, poll `exec` between batches. Checks are for batches only.

Coordinates in a batch are numbers, as OpenAI sends them. On a Linux or Windows
computer the platform drops a fraction toward zero (`x: 100.7` clicks at 100) and
moves a point outside the screen to its edge, while the single-action methods
such as `click` refuse a non-integer with a `ValidationError`. Round them
yourself if you want nearest-pixel.

On a macOS computer, round and bound them first. A fraction in `x`, `y`,
`scroll_x` or `scroll_y` refuses the whole batch with a 400 before anything runs
(only the points of a `drag` path have it dropped), and a point outside the
screen stops the batch with an `InputBatchError` when that action runs, after the
actions before it ran.

A batch the platform **refuses before any action runs** (a computer that is
not running, the input lane busy) throws the ordinary error for its status, and
nothing happened. If the error's answer can't be read (an empty or cut-off
body, or a proxy's page), the error can't show that nothing ran, so
`isTransient` answers false for it too. A batch that **stops part-way** throws `InputBatchError`.
Its `result` says how far the batch got: `completed` actions ran, and the one
at `failedIndex` may have partly applied. `isTransient` answers false for it.
**Never send the same batch again automatically**, because that repeats what
already ran. Take a screenshot and decide what is left.

### Screenshots, and the one flag a drive loop needs

```ts
const png = await c.screenshot();                   // full-resolution PNG
const thumb = await c.screenshot(320);              // downscaled JPEG
const now = await c.screenshot(undefined, { fresh: true });
const liveThumb = await c.screenshot(320, { fresh: true });   // both, and honoured
```

**On a macOS computer none of the shaping below applies.** A running Mac answers
every screenshot with a PNG of the whole screen at its own size: `width`,
`scale`, `region`, `format` and `quality` are ignored rather than refused, and
`capture` is not checked, so a Mac never refuses with `stale_capture`. Because
the picture is never cropped or scaled, its pixels are screen coordinates: do
not divide by a requested scale or add a requested region offset. Check
`c.os === 'macos'`, or read `screenshotWithInfo(...).contentType` and the
image's real size, before applying any crop or scale arithmetic.

**Pass `fresh` whenever the image is feeding a decision.** A bare screenshot may
be served from a cache up to 1.5 seconds old — which is what makes ten watchers
of one desktop cost a single screendump, and what makes a drive loop read the
screen as it was *before* its own last click. A model handed that frame concludes
the click missed and clicks again, and the second click lands on whatever the
first one revealed. A thumbnail can have the cached frame; a decision cannot.

`fresh` composes with a width. `screenshot(320, { fresh: true })` is a downscaled
JPEG built from a capture taken after the request arrived — the cheap way to watch
a desktop that is actually moving. Earlier versions of this SDK refused that call
on the grounds that a width made the flag a no-op; it is honoured now, so it is
sent. Omit `fresh`, or pass `false`, to ask for the last frame already held.

A suspended computer serves only that cached frame: its saved desktop, a JPEG
up to 640 pixels wide whatever the width asked for, and even with none. It is a
stored picture rather than a screen to drive, so its pixels are **not** screen
coordinates. Asking a suspended computer for a fresh capture is refused — **409**, telling you to start it first — with or
without a width, so a poller that suspends its own machine should drop `fresh`
rather than treat the 409 as the computer having vanished. A suspended macOS
computer has no saved picture: every screenshot of it, with or without `fresh`,
is a `ConflictError` whose `reason` is `unavailable`. Dropping `fresh` does not
help and the screenshot does not resume it; call `start()` first.

#### A crop, a smaller picture, a cheaper encoding

A full-resolution PNG is the most expensive frame to hand a model. `region`,
`scale`, `format` and `quality` shape it, applied in that order to the same
capture (on every computer but a macOS one, which ignores them):

```ts
// The top-left quarter of a 1280x800 screen, halved, as a JPEG.
const corner = await c.screenshot(undefined, {
  fresh: true,
  region: { x: 0, y: 0, width: 640, height: 400 },  // screen pixels, before scaling
  scale: 0.5,                                        // 0 < scale <= 1; not with a width
  format: 'jpeg',                                    // 'png' by default ('jpeg' with a width)
  quality: 60,                                       // 1-100, JPEG only
});
```

A cropped or scaled picture is in its own pixel space. To click on something in
it, divide its position by the scale, add the region's `x` and `y`, and round to
a whole pixel, which is all `click()` takes: (100, 50) in `corner` is (200, 100)
on the screen. A region that reaches past the screen's
edge is refused with a 400 naming the screen size rather than clipped; the value
checks (a scale out of range or beside a width, a quality on a PNG) throw a
`ValidationError` before anything is sent.

A suspended computer has only its saved JPEG and cannot shape it: a crop, a
scale, `format: 'png'` or a quality is a `ConflictError` whose `reason` is
`unavailable`, which does not clear by waiting. Start the computer, or drop the
shaping (and `fresh`) for the saved picture; a width or `format: 'jpeg'` may
stay. On a suspended Mac only starting it helps.

#### Cutting a second picture from the same capture

Working out a crop on one screenshot and asking for it in a second request can
cut it from a different capture: the platform may have taken another, at
another size, in between. Every live screenshot names the capture it was cut
from and gives that capture's own size, and `capture` asks for a picture cut
from that capture and no other:

```ts
// Measure on a thumbnail: the capture's size comes back without the whole screen.
const measured = await c.screenshotWithInfo(64, { fresh: true });
// Absent from a platform that does not name its captures: without a name the
// crop would be cut from whatever capture is held, which is the guess to avoid.
if (!measured.capture || !measured.captureSize) throw new Error('captures are not named');
const { width, height } = measured.captureSize; // the space `region` is read in
const rightHalf = await c.screenshot(undefined, {
  capture: measured.capture,
  region: { x: Math.floor(width / 2), y: 0, width: width - Math.floor(width / 2), height },
});
```

`captureSize` is usually the computer's `resolution`, but not always: a desktop
resumed from a capture taken at another size, or resized from inside the guest,
can differ. The platform holds only the newest capture of a computer, so a
`capture` the next one has replaced is a `ConflictError` whose `reason` is
`stale_capture`, which does not clear by waiting: take a new screenshot and use
its name. `capture` beside `fresh: true` is a `ValidationError`, because a
named capture is one already taken. Both fields are absent on a saved frame,
from a platform that does not name its captures, and on a macOS computer, which
does not check `capture` and always answers with the whole screen as a PNG.

### Windows

A screenshot says what the desktop *looks like*; this says what any of it **is**,
which is how you tell a browser that failed to open from one that has not painted
yet. Linux only.

```ts
for (const w of await c.windows()) {
  console.log(w.id, w.windowClass, w.title, w.focused, w.visible, w.pid);
}
const moved = await c.windowAction('0x2600003', 'move', { x: 100, y: 100 });
console.log(moved.window?.x, moved.window?.y);          // 105, 129, probably

const shut = await c.windowAction('0x2600003', 'close');
if (!shut.gone) {
  // Not confirmed closed. With a `window`, it was still open when the computer
  // answered: often a "save changes?" prompt. Look before you type.
  const shot = await c.screenshot();
}
```

Match on `windowClass`, not `title`: the class is the application, the title is
whatever page it is showing. `visible` is false for a **minimised** window,
which stays on the list — clicking at the coordinates of one puts the click on
whatever is actually there. Panels, the wallpaper and the rest of the desktop's
furniture are left off by default — a stock guest with one terminal open has
five windows, four of which are not applications — and
`windows({ includeAll: true })` puts them back.

The actions are `focus`, `raise`, `minimize`, `maximize`, `unmaximize`,
`close`, `move` and `resize`; the geometry argument — `x`, `y`, `width`,
`height` — is what `move` and `resize` read. They are whole pixels: `x` and `y`
from -32768 to 32767, and `width` and `height` from 1 to 32767; anything else
is refused before it is sent.

`pid` is the process that owns the window, and is `undefined` where the guest
did not say — never `0`, which is a pid a guest may genuinely advertise. It
does **not** identify the window: an application that keeps one process for
several windows — `xfce4-terminal` is one — reports the same pid on all of
them, so killing this pid can take windows you never asked about.

`x`, `y`, `width` and `height` are `undefined` on the same rule and for a
sharper reason: `0` is a place a window really is — the top-left corner — so a
coordinate this client could not read must not come back as one. The live route
sends all four on every window, so absent means something is already wrong, and
`w.x ?? 0` is the wrong repair: there is no fallback for a place. A listing
carrying a window with **no `id`** is refused outright rather than handed back,
because every window action takes that id and a row without one names nothing
you can act on.

Prefer `focus` over `raise`: raising without focusing gives a window that is
visibly in front and silently not receiving keystrokes.

The reply is the window *afterwards*, not an acknowledgement — window managers
snap to their own grid, so a move to 300,200 routinely lands at 305,229 —
wrapped in a result rather than returned bare, because two outcomes have no
window to describe and `gone` is what separates them: `true` when the window
closed, and `false` with no `window` when the action happened and the guest could
not describe what it left. The second is an outcome, not a failure, and not a
reason to repeat the action.

`close` asks the application to close the window, as its close button does, so
the application can ask whether to save first, and the window may stay open.
`gone: false` with a `window` after a `close` means it was still open when the
computer answered: it may be showing such a prompt, or still closing. Take a
screenshot or call `windows()` before sending input. A `NotFoundError` saying
`no such window on this desktop` for a close you sent again means the window has
gone, so treat the close as done.

**Two desktops answer this, and `c.desktop` says which.** `os` is `linux` for a
Wayland guest and an X11 one alike, so it is the only field that tells them
apart — `'wayland'`, `'x11'`, or `undefined` from a host too old to have been
asked, which is not the same as `'x11'`. Two things change with it:

```ts
c.desktop;                                        // 'wayland' | 'x11' | undefined

// The call is the same on both, and on X11 it simply works. What Wayland adds
// is a refusal: a TILED window's geometry belongs to the compositor's layout,
// so this comes back a 400 rather than a move that quietly changed nothing.
// The message names the way past it — float the window (Super+V in a stock
// Omarchy) and the same call takes.
await c.windowAction('0x2600003', 'move', { x: 100, y: 100 });
```

The other change is what a window's `id` **is**: a Hyprland client address
rather than an X window id. Both are `0x` and hex and both are what
`windowAction` takes, so nothing on this API changes — but an id handed to
`xdotool` or `xprop` through `c.exec()` finds no window on a Wayland guest.

### Clipboard

The desktop's `CLIPBOARD` selection — what Ctrl-C writes and Ctrl-V pastes — read
and written from outside the guest, on Linux and Windows guests. It needs
nothing of the *hardware*: no cold boot, no permission from a browser. What a
Linux guest does need is the desktop's clipboard tool — `xclip` on an X11 image, or
`wl-clipboard` (`wl-paste`/`wl-copy`) on a Wayland one such as Omarchy, and
`c.desktop` says which — and every current image carries the tool its desktop
needs. So in practice this is the road that works on every Linux and Windows
computer, and where it is not, the refusal says so. (The other road is RFB
extended cut text over the desktop socket, which is live and conditional; see
[Showing somebody the desktop](#showing-somebody-the-desktop).)

A Windows guest needs no tool: the platform reads and writes the clipboard of
the signed-in user's desktop session through a short task it runs in that
session. When the session does not answer in time — too busy, or signed in too
recently, to start the task — the answer is a `ConflictError` with **no**
`reason` (*the desktop session did not answer in time*). Nothing in it says
whether it clears, and `isTransient()` calls it final like any 409 without a
word; it may clear on a retry, so retry it yourself if you choose, and bound
the loop. `paste()` goes through
the same clipboard write, so it works, and fails, the same way.

```ts
await c.setClipboard('https://mandala.computer');
await c.key(['ctrl', 'v']);                        // into whatever has focus

const onClipboard = await c.clipboard();           // '' is an empty clipboard
```

`setClipboard()` takes at most 64 KiB of UTF-8; `clipboard()` returns at most
128 KiB. They are different bounds on different channels, and the read is
**refused rather than truncated** past its own — half a password is not less of
an answer, it is a wrong one that looks completely normal. A NUL is refused
here, before the request goes out. `setClipboard('')` clears the clipboard, and
is the only way to: putting other text there only replaces one value with
another.

The platform confirms the write by reading the selection back before it answers,
so `setClipboard()` returning means the desktop is *holding* the text rather
than that a command ran.

**Not every `ConflictError` here is worth retrying, and `err.reason` is how you
tell.** `contention` is the one that clears by itself — *the desktop did not
take the text* means something else claimed the selection in that instant, a
clipboard manager settling, usually — and `starting` clears too, more slowly:
the guest agent has not answered inside its boot window yet. `unavailable` does
not clear at all, because the computer is not running and `start()` is the fix
rather than another attempt. Desktop-session and X-server failures carry **no**
`reason`, deliberately: the platform cannot tell a guest still coming up from a
logged-out desktop or a crashed window manager, so it offers no retry advice
there. Branch on the word, never on the sentence, which is prose and is
rewritten.

`isTransient()` reads it, so it no longer says `true` to the stopped computer —
which is what it used to do, and what a blanket retry loop spun on until its
deadline. A 409 with no word, or one this version does not know, is final to
`isTransient()` unless its `code` is one that clears by itself; see
[Errors](#errors).

A **400** is the other one to know, because it never clears: a computer whose
image lacks its desktop's clipboard tool (`xclip` on X11, `wl-clipboard` on
Wayland) is refused permanently, and the refusal names the tool. Install that
tool in the guest — you have root there — or create a new computer from an
image that includes it.

A **503** with `reason: "contention"` and a `retryAfterMs` means the host was
holding as much guest-agent output as it has room for, so the guest's answer
could not be read. It clears in about a second. The text may already be on the
clipboard, and sending the same text again is safe, so `isTransient()` answers
`true` for it on `setClipboard()`: wait the `retryAfterMs` and send it again.
It does the same for that 503 on `windowAction()` and
`createBrowserConnection()`, which the host refused before sending anything to
the guest (no action carried out, no connection opened). The same 503 on other
calls, such as a synchronous `exec`, stays final.

The two differ on one thing worth knowing: `setClipboard()` **resumes a
suspended computer**, because putting text on a clipboard is the first half of
pasting it and that is somebody working on the machine. `clipboard()` does not —
what somebody copied is not worth waking a machine for — so reading a suspended
computer is a 409 rather than a start you did not ask for.

A read failure is an exception, not an empty string. That is the distinction the
`exec` recipe these replace could not make.

#### Why not `exec` and `xclip` yourself

Because `exec` runs a **login shell**: the desktop user's profile is sourced,
and anything it prints lands on the same stdout as your command's output, ahead
of it. That is wanted when you asked to run a command the way the user would,
and fatal when you are reading a value — an `echo` in the guest's `.profile`
corrupts the answer and a deliberate one forges it, and no framing you add
fixes that, since a profile that prints your frame owns everything after it.
The clipboard endpoints do not share that stream. The write is worse still: an
X selection belongs to a live process, so the holder has to outlive the exec,
the text has to travel quoted, and being granted a selection is asynchronous,
so the result has to be polled for — each poll an extra exec. `setClipboard()`
does all of it in one call.

### Running commands

```ts
const res = await c.exec('ls /home/user');
if (!res.ok) console.error(res.stderrText);
if (res.truncated) { /* the guest agent capped output at 16 MiB */ }
```

`stdout` and `stderr` are `Uint8Array` — the bytes the command wrote — and
`stdoutText` and `stderrText` are those bytes decoded as UTF-8 for the ordinary
case of reading a line back. The platform sends both streams base64-encoded, and
this SDK hands you the bytes rather than a string, because a string is where the
output used to be quietly damaged: JSON strings are UTF-8 by definition, so a
command that printed a tarball, a PNG or a latin-1 build log came back with every
invalid byte replaced by `U+FFFD`, with a 200 and no flag saying so. The text
accessors do replace — a build log with one stray byte in it is still a log — so
reach for the bytes when the exact ones matter:

```ts
const png = await c.exec('cat /tmp/shot.png');
await writeFile('shot.png', png.stdout);           // bytes, unaltered
console.log(png.stderrText);                       // text, when text is meant
```

A non-zero exit is returned, not thrown. The guest gets `timeoutS` to finish —
30 seconds unless you say otherwise — and a command that outlives it keeps
running in the guest with its output unreachable. By default the command runs
as `root` with no display; anything with a window needs the desktop session:

```ts
await c.exec('nohup firefox https://example.com >/dev/null 2>&1 &', { desktop: true });
```

`env` is the right way to hand a build a token, since the alternative is
interpolating one into the command line where the guest's shell history and
process list can both read it:

```ts
await c.exec('./deploy.sh', { cwd: '/src', env: { CI: '1', TOKEN: token } });
```

On Linux those variables go *on top of* the guest's profile — `PATH` and the rest
survive, because the command runs through `bash -lc`. On Windows they are added
to the guest agent's own environment, so `PATH` and `SystemRoot` stay. A name
replaces an existing variable whatever its case (`Path` replaces `PATH`), and any
`env` makes a Windows command several seconds slower (typically 4 to 10), since
it then runs through Windows PowerShell. A command that expands a value into
another program's arguments (`%TOKEN%`) puts it on that program's command line,
so a secret is better read by the program from its environment.

On Windows a command must be a single line of at most 8191 characters, because it
runs through `cmd.exe`. A line break with more text after it, as in a multi-line
template literal, is refused with a 400 before anything runs: join commands with
`&` or `&&`, or upload a batch file and run it. Line breaks at the end are
ignored. On Linux a command may span several lines.

On macOS a command runs in zsh as the desktop user, and stdout and stderr are
each cut at 4 MiB.

Or call `open()` and let the SDK write that line — it picks the browser from
what the image has installed (`firefox-esr`, then `firefox`, then `chromium`),
quotes the URL, and detaches the launch:

```ts
await c.open('https://example.com');
```

> The images do not share one browser name: the Debian-based ones carry
> `firefox-esr` and the Omarchy one only `chromium`, so the line above that
> names `firefox` opens nothing there, and still exits 0. `open()` looks
> before it detaches, and throws a `MandalaError` when the image has none of
> the three rather than returning a result that reads as success.

Linux only, and the platform is what says so. A desktop-session exec on a
Windows guest is refused before the computer is asked whether it is running,
with `reason: "unsupported"` — so `isTransient` reads it as settled and a retry
loop stops rather than starting the computer to ask again. There is no OS check
in the SDK: it knows only what the last payload said, and a computer whose `os`
never arrived would be refused for a command it could have run.

### Long-running commands

Foreground `timeoutS` must be an integer from **1 through 600 seconds**; the
SDK rejects larger or fractional values before sending the command. Use
`execBackground` for longer commands on a Linux computer. Windows and macOS
computers do not support background commands and refuse them (`reason`
`unsupported` and `unsupported_on_macos`), so run the command in the foreground
there.

A foreground `exec` sends nothing until the command ends or `timeoutS` runs out,
so a proxy on your side, or your runtime (Node's built-in fetch waits 300 seconds
for response headers), may give up first. The command keeps running, and the next
call may raise `ConflictError` while it does. On Linux, use `execBackground` for
anything that may take more than a minute or two. It is also strictly better than
backgrounding with `&`, which throws away the exit code and the output:

```ts
const job = await c.execBackground('apt-get install -y build-essential');

for (;;) {
  const s = await c.execPoll(job.pid);
  process.stdout.write(s.stdout);             // only the NEW bytes, as bytes
  process.stderr.write(s.stderr);
  if (!s.running && !s.more) break;
  if (!s.more) await new Promise((r) => setTimeout(r, 1000));
}

await c.execKill(job.pid);                    // if you change your mind
```

A command can stop while several chunks of output remain. Keep polling while
`more` is true, and stop only once it is no longer running and its output is drained.

The output is a **cursor, not a buffer**: each poll gives you only what has been
printed since the last one, so two readers on one pid split the output between
them rather than each seeing all of it.

And it is cut at 1 MiB on a *byte* offset, so a chunk can begin or end part-way
through a multi-byte character. Write the bytes to a stream as above, or join
them and decode once at the end; `s.stdoutText` decodes each chunk on its own,
which is what you want for a line of output and lossy across a cut.

A command that was already running when the service on the computer's host
restarted still reports whether it is running and, once it ends, its
`exitCode` — but never its output again. Its polls carry empty streams and
`s.outputUnavailable === 'daemon_restarted'`, so read that field before taking
empty streams to mean a quiet command, and treat any value there as "no output
is coming". Its `executionId` may be `undefined` if the command started before
the host was upgraded. For a few seconds after the restart a poll can answer
`ConflictError` with `reason: 'contention'`, which `isTransient()` calls worth
retrying; a `ConflictError` with no `reason` is final. `execKill` on such a
command answers that final `ConflictError` while it is still running, so stop
it from inside the computer instead. Its `s.command` is the platform's kept copy
of the command line: at most the first 1 KiB, with `s.commandTruncated` set
where it was cut, and empty if the command started before the host was upgraded.

### Independent execution reads

Newer platforms supply `job.executionId` on an accepted background command.
Older replies may omit it; the SDK never fabricates an ID or falls back to a PID
when you request a stable read. PID polling and killing above keep their existing
shared, consuming behavior and can address a newer command after PID reuse.

```ts
if (job.executionId) {
  const signal = new AbortController().signal;
  const observed = await c.execution(job.executionId, { signal });
  console.log(observed.status);
  // Each reader owns two independent byte positions; both are always explicit.
  const first = await c.executionOutput(job.executionId, {
    stdoutOffset: 0, stderrOffset: 0, limit: 65536, signal,
  });
  const next = await c.executionOutput(job.executionId, {
    stdoutOffset: first.stdoutOffset,
    stderrOffset: first.stderrOffset,
    limit: 65536, signal,
  });
  for (const chunk of [first, next]) {
    process.stdout.write(chunk.stdout); // Uint8Array, including NUL or partial UTF-8
    process.stderr.write(chunk.stderr);
  }
  // Another reader can still read from zero, independently of these calls or execPoll.
}
```

`execution()` reports the last observed `running`, `exited`, or `lost` state.
Only `exited` includes `endedAt` and a signed `exitCode`; `running` does not prove
that the computer is awake, and `lost` establishes no success or failure.
`executionOutput()` returns separate `stdoutMore` and `stderrMore` flags. False
means EOF at this instant, not final completion. Decode text with a streaming
`TextDecoder` across chunks to preserve split UTF-8. The separate `diagnostic`
bytes repeat in full on every read, may be truncated (`diagnosticTruncated`), and
never advance either stream offset.

These methods perform one request by default; opt-in safe GET retries reuse the
same offsets. There is no automatic execution, resume, wait, output capture, or
fallback. Output reads perform guest I/O and are unsuitable for passive history
views. The files are mutable guest content, not retained
artifacts. Handles disappear on platform/computer state loss, replacement or
cleanup; observed exits expire after ten minutes. Unavailable reads throw the
normal API error instead of returning an empty successful result.

A command that was already running when the service on the computer's host
restarted keeps its `executionId`. `execution()` still reports its status, exit
code and end time, with `observed.outputUnavailable === 'daemon_restarted'`, and
`executionOutput()` for it throws a final `ConflictError` with
`code: 'output_unavailable'` that no retry changes; treat any
`outputUnavailable` value as "no output is coming". For a few seconds after the
restart both reads can answer `ConflictError` with `reason: 'contention'`, which
`isTransient()` calls worth retrying; once the computer has stopped answering
about the command for five minutes they answer a `ConflictError` with no
`reason`, which is final.

### Retained results and nominated artifacts

Retained versions are explicit, immutable snapshots with expiry. Background capture
reads the guest's volatile output once; later metadata and byte reads use retained
storage and do not resume the computer or poll a PID. Each explicit capture creates
a new version, even for the same execution.

```ts
if (job.executionId) {
  const captured = await c.retainExecutionOutput(job.executionId, {
    maxBytesPerStream: 1024 * 1024, retentionSeconds: 86400, signal,
  });
  const metadata = await c.result(captured.resultId, { signal });
  const page = await c.resultOutput(metadata.resultId, {
    stream: 'stdout', offset: 0, limit: 65536, signal,
  });
  // page.bytes is authoritative, including invalid UTF-8 and binary data.
  // The next independent read can use page.nextOffset. There is no shared cursor.
  await c.deleteResult(metadata.resultId, { signal });
}

const finished = await c.exec('make test', { retainOutput: true, signal });
if (finished.resultId) {
  const retained = await c.result(finished.resultId, { signal });
  console.log(retained.kind); // synchronous-output
}
```

`retainOutput` is synchronous exec only: absent or `false` keeps the ordinary
request; `true` or `{ maxBytesPerStream, retentionSeconds }` requests retention.
Older servers and unconfirmed optional capture leave `resultId` absent. When the
platform says no result was published, `retainedOutput` reads `'unavailable'`, on
the `ExecResult` or on the `APIError` of a refused answer: that says nothing about
whether the command ran. When a limit is why, `retainedOutputReason` says which:
`computer_quota` or `account_quota` is a full retained quota, which clears when
objects expire or are deleted or, just after a failed capture or publish, by
itself within a few seconds. `capacity` is full shared capacity, which clears by
itself. Missing or malformed optional retention metadata does not invalidate the
executed command. No helper retries a capture or replays a command after an
uncertain response.

`RetainedResult` distinguishes `background-output` from `synchronous-output`.
Background observations can still be running. Page EOF describes the retained
prefix, and `ready` describes stored bytes; neither means the task succeeded or
that all original output was retained. Synchronous prefixes report
`sourceResponseBytes` and `upstreamTruncated` separately from the retained
`endReason`. Their `diagnostic` is null; requesting that stream preserves the
server's 409 rather than fabricating empty output. Background diagnostics are
separate wrapper bytes and are independently paged like stdout and stderr.
Capture limits are 1..4 MiB per stream; retention is 1..604800 seconds (default
86400). A page is at most 65536 bytes. Metadata is finite and excludes unknown
response fields.

Artifact publication requires the caller to already know the exact guest path,
byte count and SHA-256. It does not stat, read, hash or run a guest command to
prepare the nomination. Paths remain byte-for-byte intact; Linux absolute paths,
Windows drive-qualified paths and UNC forms are accepted for backend OS validation.

```ts
const artifact = await c.publishArtifact('/tmp/report.bin', {
  expectedSize: reportSize, expectedSha256: reportSha256,
  maxBytes: 8 * 1024 * 1024, retentionSeconds: 86400, signal,
  // executionId: job.executionId, // optional caller selection, not provenance
});
const info = await c.artifact(artifact.artifactId, { signal });
const bytes = await c.downloadArtifact(info.artifactId, {
  maxBytes: 8 * 1024 * 1024, signal,
});
await c.deleteArtifact(info.artifactId, { signal });
```

`downloadArtifact` reads metadata and, if its size is within the independent
download cap, downloads the whole content. Each GET is one attempt by default;
opt-in transport retries may repeat an interrupted GET from the beginning.
It returns a `Uint8Array` only after exact length and SHA-256 verification
against that invocation's metadata.
The default download cap is 8 MiB; the maximum is 64 MiB. Publication's `maxBytes`
is a separate capture cap with the same default and maximum. Empty artifacts
still require the correct empty digest. Web Crypto SHA-256 support is required
and checked before transfer, including with an injected fetch in a browser or
worker. These helpers never follow a download URL or filename from the response,
write local files, return a partial prefix, use Range, or fall back to guest files.

New manifest and byte transports enforce caps during streaming, including an EOF
check at the exact cap. Invalid framing, incomplete content, hash mismatch,
authority loss and cancellation return no successful bytes. Explicit capture,
publication and the whole-content download request use at least a 90-second
request allowance; a larger configured client timeout remains larger, and
`timeoutMs: 0` still disables the SDK deadline. Caller cancellation remains active.
This is a per-request allowance, not a deadline for a multi-request operation.
A lost publication response leaves its commit unconfirmed. Do not automatically
repeat the POST. `deleteResult` and `deleteArtifact` make one DELETE each; 204
returns void, while a repeated 404 remains unavailable.

`c.results()` and `c.artifacts()` list what the computer holds, oldest first,
with `usage`: how full the computer's and the account's retained quotas are
(`objects`, `bytes`, `maxObjects`, `maxBytes`). This is where to look when a quota
is full: delete what you no longer need with `deleteResult` and `deleteArtifact`.

```ts
const { results, usage } = await c.results({ signal });
if (usage.account.objects >= usage.account.maxObjects) {
  for (const r of results.slice(0, 10)) await c.deleteResult(r.resultId, { signal });
}
const { artifacts } = await c.artifacts({ signal });
```

Each listing is complete in one answer. Captures in progress, captures and
publishes that failed, and deleted objects awaiting cleanup are not listed but
are charged in `usage`. Cleanup usually takes a few seconds after a failure or a
delete, so if `usage` is full and the listings do not explain it, wait a few
seconds and send the capture or publish again before deleting anything else. A
row whose `workspaceId` differs from the computer's current workspace was
recorded before a move: nobody may read it, and only an account owner on an
account-wide credential may delete it. Activities and the retained objects
linked to them are under
[Retained history and platform signals](#retained-history-and-platform-signals).

### Events

**A computer says what it is doing.** Waiting for something to happen is a
socket, not a screenshot every second that mostly reports that nothing has
changed:

```ts
await c.waitFor('computer.ready');                      // the desktop is up
const done = await c.waitFor('process.exited');         // a background command ended
console.log(done.pid, done.exitCode);
```

or the whole stream:

```ts
for await (const ev of c.events()) {
  if (ev.type === 'window.opened') console.log('opened', ev.window?.title);
  if (ev.type === 'process.exited' && ev.pid === job.pid) break;   // closes the socket
}
```

Windows opening, closing and taking focus; the clipboard changing hands; a
background command exiting; the desktop becoming ready; every power transition.
`ev.data` always holds the payload verbatim, and the fields worth reading are
promoted onto the event: `window`, `windowId`, `pid`, `exitCode`, `lost`,
`selection`, `watch`, `path`, `kind`, `dir`, `armed`, `lostReason`, `status`,
`previous`, `idleSeconds`, `oldestCursor`, `detail`.

When connecting your own WebSocket client, use the returned `events_url` with
the controlling credential, `vnc.token` — where `vnc.subprotocolAuth` is true,
in the handshake as described under
[Showing somebody the desktop](#showing-somebody-the-desktop). A REST Bearer
key alone is insufficient; a REST call to the events path returns guidance to
use `events_url`. `events()` opens the socket itself, takes the credential from
`vnc.token` rather than out of the URL, and sends it in the handshake where the
computer allows it, so it works the same whether or not the URL carries
`?token=`.

A `webSocket` factory you pass is called as `(url, protocols?)`. Open the
stream with `webSocketProtocols: true` once your factory hands `protocols` to
its socket (`new WebSocket(url, protocols)`): it then gets the URL without
`token` and the credential in `protocols`, like the default path. Without that
option a factory is handed the URL as the platform returned it, `?token=` and
all, which is deprecated and refused from 2027-01-11 (see below); a returned
URL that carries no `token` is handed over with its `protocols` either way.

**It keeps your place.** Every event carries an opaque cursor, and the position
after the last event you actually *consumed* is what a reconnect resumes from —
so a socket that drops mid-loop does not lose the `process.exited` you were
waiting for. Each reconnect re-reads the computer for a fresh `events_url`,
because a restart rotates that credential and a restart is one of the ordinary
reasons the socket dropped. `stream.cursor` is that position if you want to keep
it across a process restart; pass it back as `since`.

Where the host can no longer replay that far you get a `gap` event rather than
silence. It is not an error and it is not swallowed: it is the signal that what
you missed is unrecoverable, and to reconcile against `windows()` or
`execPoll()` instead of assuming nothing happened.

Reconnecting is on by default and is most of what `events()` is for. `backoffMs`
doubles up to `maxBackoffMs` between attempts, `maxRetries` gives up after that
many *consecutive* failures to deliver an event (`0`, the default, never does — a
connection that delivers an event resets the count), and
`connectTimeoutMs` bounds the handshake. `maxQueued` is how many frames may sit
unread before the socket is closed and reopened from where you had got to —
nothing dropped, nothing sent twice — because a websocket cannot be paused and
something has to bound a consumer that is not keeping up. `reconnect: false`
ends the iteration when the socket does, for a caller running their own
supervision; `signal` ends it on demand, without throwing. The defaults are
exported as `EVENT_STREAM_DEFAULTS`; `waitFor` takes the same options plus a
`timeoutMs`, three minutes unless you say otherwise.

**`computer.ready` has a trap in it, and this SDK takes it out.** It fires once
per desktop *session*, so a machine that has been up for an hour will never send
it again — a raw socket waiting for it waits forever. The opening frame carries
the state instead, and a stream that joins an already-ready desktop yields a
`computer.ready` marked `synthesized: true` as its first event. That is what
makes `waitFor('computer.ready')` return at once on a computer somebody else
already brought up.

Only where it could not arrive as an event: a stream opened with `since` either
already had the readiness or is about to be handed it out of the backlog, so
nothing is made up there. A resume that *gapped* does get one, because the
backlog it would have been in is what the gap says is gone — **including a
second time**, if the stream gaps again. A desktop can be replaced inside a
running computer, and a gap is exactly where the event saying so went missing,
so one extra readiness per gap is the price of never suppressing a real one.

A *second* `computer.ready` is real news: restarting the display manager inside
a guest destroys the desktop and brings up a new one without the computer ever
leaving `running`. The new desktop's windows arrive as `window.opened` *before*
that second ready, so a client that empties its map when it arrives throws away
the openings it was just handed. Nothing on the wire marks where the
replacement begins — ask `windows()`, which asks the machine.

#### Watching a directory

**`file.changed` is the one event that never arrives unasked.** Nominate the
trees you want on the way in, and only those are reported:

```ts
const stream = c.events({ watch: '/home/user/project' });   // up to four
for await (const ev of stream) {
  if (ev.type !== 'file.changed') continue;
  if (ev.armed) continue;                     // this tree is live from here on
  if (ev.lostReason) continue;                // my picture of this tree is wrong
  console.log(ev.kind, ev.path);              // created | modified | deleted
}
```

Because it is a nomination rather than a filter, it is an option on the stream
and not a `type` to watch for: without one, no `file.changed` can reach the
socket at all. It is fixed for the life of the subscription and re-sent on every
reconnect — a socket that came back without it would be healthy and silent,
which is the one failure you cannot tell from a quiet directory.

**Match on what you were given, not on what you sent.** The host normalises a
nomination — a trailing slash and a `.` segment are cleaned away — and the
cleaned form is what every event carries in `ev.watch`. `stream.watching` is the
answer, one entry per tree — and `onConnect` is where to read it before the
first event, since it is the opening frame that carries it:

```ts
const stream = c.events({
  watch: '/home/user/project/',
  onConnect: (hello) => console.log(hello.watching),
});                                // [{ path: '/home/user/project', armed: false }]
```

`hello.watchingIncomplete` and `hello.windowsIncomplete` are the opening frame's
version of a listing's short answer, one per collection: `null` when every entry
of that collection was usable, and a count of the entries that were not. An
entry this client cannot use — a row that is not an object, or one that names no
window and no tree — is dropped rather than allowed to end the connection (a
stream is worth more than one malformed row), so the count is the only trace it
was there. `hello.watchingIncomplete` is what to check before reading
`hello.watching.length` as what the host accepted; a window the host could not
describe moves the other one and says nothing about your nominations, which is
why there are two counts and not one.

**And `armed` is the half that is easy to get wrong.** A tree is *not* being
watched the moment the opening frame accepts it: the guest has to be asked, and
on a computer nobody has opened a terminal on the host installs the watcher
first — seconds, not milliseconds. inotify reports changes and not state, so
anything that happens in that window is never reported and never will be.
`armed: false` in `stream.watching` means wait for that tree's `file.changed`
carrying `armed: true`; `armed: true` there means live **now**, and no event is
coming to say so, because the guest answers a nomination once and somebody else
got there first. `stream.watching` is each tree's state rather than the opening
frame's claim about it: an `armed` moves an entry to live and an `unwatchable`
moves it back, while `flood` and `budget` leave it, because under those the tree
*is* watched and is merely being reported incompletely. `stream.hello.watching`
stays what the connection was told when it joined, the same way `hello.events`
stays the opening vocabulary and `stream.eventTypes` is the live one — read
`stream.watching` to decide what silence means.

Same split as `ready`: state in the opening frame, transitions on the stream.
An `armed` also comes again after anything that re-arms the watch
— a stop and a start, a guest reboot — and means what the first one did:
reporting starts *here*, so re-read the tree if the interruption mattered.

The other shape carrying no `path` is a loss, in `ev.lostReason`. `flood` is
transient — the tree changed faster than the cap allows, so re-read it and keep
listening; a build under a watched path costs one of these rather than thousands
of events. `budget` means the tree is bigger than the directory budget one watch
gets, so part of it is not watched at all: permanent, and the fix is a narrower
path. `unwatchable` is the only one that means the tree is not being watched —
it is not there yet, is not a directory, cannot be read, or is a *symlink*,
which is refused rather than followed because inotify pins whatever the link
resolved to. That one recovers on its own where it can: nominating the directory
a job is about to create is supported, and the watch starts by itself when it
appears, announced by an `armed` and by nothing else.

Renames are a `deleted` and a `created`, not a move. Writes are coalesced, so
what you get is the truth about a path when the window closed rather than a
transcript of every write. Nothing is announced about what is *already* in a
tree when you nominate it — those are not changes.

Nominate the narrowest tree you can. Four *distinct* trees per stream — counted
the way the platform counts them, after normalising, so `['/a/b', '/a/b/']` is
one — and a computer watches at most 32 across every stream open on it; a
nomination past that one is refused on the upgrade. The replay history is per
computer and shared with every other subscriber, so a broad watch spends the
history a client resuming with a cursor needs.

Nominations are checked before a socket is opened, because the platform's `400`
reaches a websocket client as the same empty close a rotated credential gives —
and with `reconnect` on, that is a stream that reopens forever and never says
why. Absolute paths, at most 256 bytes, no control characters, and not the root
however it is spelled: watching everything would spend the directory budget on
`/usr` before reaching anything you care about.

`file.changed` needs only the terminal channel, *not* the X bindings the window
watcher runs on — so it is advertised on Linux computers that emit no
`window.*` at all. The guest half is not one capability; read
`stream.eventTypes` rather than assuming the two travel together.

Three frames are about the *stream* rather than about the computer, and they
arrive as events too, because a client cannot ignore what it was never handed:
`gap`, `closed` (this host ending the socket deliberately, with a sentence
saying why) and `capabilities` (the vocabulary being revised under an open
socket). **Ignore a `type` you do not recognise** — the vocabulary grows.

A `closed` is reopened like any other drop rather than being sorted by its
wording, and the reconnect's own `GET computers/:id` is what sorts it: a
computer that moved to another host hands back that host's URL and the stream
carries on, and one that is gone answers 404 and ends it.

`ev.source` is worth reading. `daemon` means the platform observed it; `guest`
means the machine reported it about itself — every `window.*`,
`clipboard.changed`, `file.changed` and `computer.ready` — and anyone with root
inside that guest can make those say anything.

`waitFor` refuses rather than waiting out three cases. An event type *this*
computer cannot emit: an image built without the X bindings the watcher needs
produces no `window.*` and no `computer.ready`, the opening frame says so, and
`stream.eventTypes` is that list. A `waitFor('file.changed')`
with no `watch` nominated, which the advertised list alone would call reachable
and which nothing would ever satisfy. And a computer that is suspended or
stopped — the stream is the one part of this API that does **not** resume a
suspended computer for you.

That last one is a refusal on the *upgrade*, and no refusal on the upgrade
reaches a websocket client as a status: a 409, a 401 and a TCP reset are the
same 1006 close, so the SDK reads the computer afterwards and says which it was.
A nomination the host will not honour arrives the same silent way, which is why
`watch` is checked before a socket is opened.

One refusal cannot be read off the computer: a stream past 8 open on one
computer, or 128 per account on one server, is refused with a 409 and no
reason, and the computer still reads `running`. Waiting does not lift it until
one of your own streams closes. A single such refusal looks like any dropped
connection and is retried, so the SDK reports it after five in a row on a
running computer: `events()` ends and `waitFor()` fails with a settled
`ConnectionError` saying to close another stream on that computer (each
`waitFor`/`events` call holds one). `maxRetries: N` allows N+1 attempts, so a
`maxRetries` of 1 to 3 gives up before the fifth refusal, with the same sentence
unsettled; 4 or more settles at the fifth.

`waitFor('file.changed')` ends on a **change**, and not on the arming marker or
a loss. Three shapes share that type and only one of them is a change, so a wait
matched on the name alone came back with the arming on a fresh nomination and
with a real change on a tree somebody else had already armed — the same call
meaning two things depending on who got there first. The markers still arrive on
`events()`; they simply do not answer that question. A timeout says which
nominated tree never armed, because a watch that did not arm is silent in
exactly the way a tree where nothing happened is.

Windows and macOS computers have no event stream at all; on those, `events()`
and `waitFor()` end with an error that says so.

### Webhooks

**The other transport for events.** The socket above is for a caller attached
to a computer and waiting. A webhook is for one that is not — CI, a queue
worker, anything that wants to be *woken* rather than to wait. The platform
POSTs one request per event to a URL you name, and its body is the event object
exactly as the socket would frame it, byte for byte, with nothing wrapped around
it.

```ts
const hook = await client.webhooks.create({
  url: 'https://ci.example.com/mandala',
  events: ['process.exited', 'computer.ready'],   // omit for every type
  computers: ['vm-3f9a1c2b7d4e'],                 // omit for every computer
});
await vault.put('mandala-webhook-secret', hook.secret);   // shown ONCE
```

macOS computers send no webhook events at all: a subscription that names one is
accepted and receives nothing for it, so poll the computer instead. Windows
computers never send `window.*`, `clipboard.changed`, `computer.ready` or
`process.exited`; they do send the other `computer.*` types.

The `secret` on that answer is the only time you will see it. It is not on a
`get` or a `list`, and `rotate()` is the only way to get another — which mints a
new one and keeps honouring the old for 24 hours, so a receiver can switch over
at leisure.

Verifying a delivery is one call. Hand it the secret, the request headers in
whatever shape your framework holds them, and the **raw body** — the bytes as
they arrived, never the parsed object:

```ts
import { verify } from 'mandala-computer';

// Express: express.raw() so req.body is the bytes, not a parsed object.
app.post('/mandala', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!(await verify(process.env.MANDALA_WEBHOOK_SECRET!, req.headers, req.body))) {
    return res.status(401).end();
  }
  res.status(200).end();                        // acknowledge first, then work
  const event = JSON.parse(req.body.toString('utf8'));
  if (event.type === 'process.exited') queue.push(event.computer, event.data);
});

// fetch-shaped runtimes (Workers, Deno, Bun, Next route handlers):
export async function POST(request: Request) {
  const raw = await request.text();
  if (!(await verify(secret, request.headers, raw))) return new Response(null, { status: 401 });
  return new Response(null, { status: 200 });
}
```

The scheme is [Standard Webhooks](https://www.standardwebhooks.com) v1,
verbatim — HMAC-SHA256 over `webhook-id.webhook-timestamp.body` — so any of
that specification's libraries verifies a Mandala delivery too; this one holds
the platform's own test vector and needs no dependency. It is async because it
uses WebCrypto, which is what lets it run on the edge, where webhook receivers
tend to live.

Three things the verifier does for you, and one it cannot. A delivery whose
`webhook-timestamp` is more than five minutes from your clock is refused before
the signature is checked. A header carrying two signatures — every delivery
inside the rotation window — passes under either secret. And a secret pasted
without its `whsec_` prefix throws rather than returning `false` forever, since
that is a configuration error and not a bad delivery. What it cannot do is
remember: **record every accepted `webhook-id` before processing and refuse
repeats.** How long for is `replayRetentionS()` — **twice the tolerance from the
moment of acceptance, inclusively**: keep the id while the elapsed time is less
than or equal to it, and drop it only once past.

```ts
import { replayRetentionS } from 'mandala-computer';

const keepFor = replayRetentionS();          // 600 seconds, with the default tolerance
const custom = replayRetentionS(60);         // 120, if you overrode toleranceS
```

A function rather than a sentence because the obvious reading of the window gives
half the right answer. A timestamp can be one tolerance *ahead* of your clock when
you first accept it, and the same bytes still verify one tolerance *behind* it, so
the gap a retention has to span is two tolerances. An id remembered for one is
forgotten while its signature is still good, and whoever captured the request
replays it then.

**Expire the id on the same clock `verify` reads, and on one that never goes
backwards.** That clock is the wall clock unless you pass `now`, so a TTL measured
on a monotonic clock is a second clock and the bound is only as good as their
disagreement. One clock is not enough by itself either: an eviction cannot be
undone, so a clock stepped back after the record expired leaves the capture inside
the window with nothing left to refuse it. No multiple of the tolerance covers an
unbounded adjustment — use a nondecreasing clock. A margin is only a substitute if
it covers the *total* backward displacement the clock can accumulate after an
eviction: two one-second steps defeat a one-second margin exactly as a two-second
step does. A wall-clock TTL (Redis `EXPIREAT`, a database
`expires_at`) is already reading the same clock as the default.

That expiry bounds a captured signature. A retry can carry the same id with a
fresh timestamp and signature, so retain **durable idempotency records across
the full delivery retry horizon**, or longer if your application needs it.
Timestamp verification alone does not prevent processing retries twice.

**Acknowledge with a 2xx before doing the work.** An attempt is cut at ten
seconds and counted as a failure. Anything else — a non-2xx, a timeout, a
redirect (never followed) — is tried again, eight attempts (seven retries) over
about fourteen hours, then the delivery is `exhausted` and visible in
`deliveries()`. While the account is active, nothing is dropped without a
record, except events reported from inside the computer (`source: 'guest'`),
which reach webhooks at a limited rate per computer and are not sent when their
`data` is over 16 KiB; both still reach the event stream. No ordering is
promised: order by `seq` per computer if you care. An endpoint that runs out of
attempts and has accepted nothing for a day is disabled with
`disabledReason: 'failing'`; `update(id, { enabled: true })` starts it fresh. When the account
moves to a plan without webhooks, its subscriptions are disabled with
`disabledReason: 'plan'` and `enabled: true` is refused (402). Deliveries
already queued are still made, and for 24 hours so is `computer.stopped`, so you
hear about computers stopped because the plan ended; choosing a plan with
webhooks enables them again, oldest first, as many as the plan allows.

A receiver also gets `gap` deliveries, which say events were lost, whatever
`events` filters on: read on from the computer's event stream with `since:` the
`cursor`. **While the account is suspended nothing is queued or sent, and events
the platform reads then are skipped for good**, with no `gap` or `computer.stopped`
standing in for them. Deliveries already pending wait, and writes to a
subscription are refused with `reason: 'revoked'`. After reactivation, reconcile
with a listing and each computer's event stream.

```ts
const d = await client.webhooks.test(hook.id);            // one synthetic delivery, 202
const rows = await client.webhooks.deliveries(hook.id);   // newest hundred, newest first
for (const row of rows) {
  if (row.state === 'exhausted') console.warn(row.id, row.eventType, row.lastError);
}

// Page back, or ask for one state: a page shorter than `limit` is the last one.
let page = await client.webhooks.deliveries(hook.id, { state: 'exhausted', limit: 50 });
while (page.length === 50) {
  const before = page[page.length - 1].id;
  page = await client.webhooks.deliveries(hook.id, { state: 'exhausted', limit: 50, before });
}
```

A delivery exhausts about fourteen hours after it was queued, so on a busy
subscription it is far from the newest hundred: ask for `state: 'exhausted'`, or
page back with `before`, the `id` of the last delivery of the page before.
`state` is `pending`, `in_flight`, `delivered`, `exhausted` or `dropped`; `limit`
is 1 to 100. A delivery is `dropped`, and never sent, when the subscription was
disabled or deleted first, or when its queue already held 10,000 deliveries not
yet finished. Events dropped at a full queue are one `dropped` delivery per
stretch, for the first of them, whose `lastError` is `queue full`, or
`queue full: N events dropped` when it stands for more than one: match on the
prefix and read the count from it rather than counting rows. A `test()` sent to
a full queue comes back already `dropped` that way.

Finished deliveries are kept for seven days after they were queued, and at most
the newest 200 in each finished state (`delivered`, `exhausted`, `dropped`), so
on a busy subscription one can go within minutes. A `before` id pruned since the
page it came from is a 400: start again from the newest page.

A subscription's own `lastError` is why its newest attempt failed: `at`,
`status` (`null` for no answer), `error` and the `deliveryId` it was for.
`createdBy` is who created it or last changed its `url` (an email, or `apikey:`
and a key id). Their removal from the account, demotion to viewer, or leaked key
disables it with `disabledReason` `creator_removed` or `key_revoked`, and so
does that of whoever last turned it back on with `update({ enabled: true })`,
whom no field names: a subscription can be disabled for either reason while
`createdBy` is still active. A dashboard session signed out as leaked disables
the subscriptions it made, retargeted or turned back on with `session_revoked`.
None of those comes back on its own: an owner or member enables it with
`update({ enabled: true })`.

`lastError` is one line for a person — `timeout`, `dns`, `refused`, `reset`,
`unreachable`, `tls`, `redirect`, `address refused`, `status 503` and so on —
and an **open set**: show it, do not switch on it.

`cursor` on a delivery — and on the event body itself — is the bridge back to
the stream: a job woken by `process.exited` that wants everything since can open
the socket with `since:` that cursor (a test delivery's body has none, and a
delivery `cursor` beginning `test:` or `body:` is not a stream position).
`file.changed` never arrives here; it exists only because a socket nominated a
tree, and a subscription has nothing to nominate against. A paid plan or pay as
you go allows ten subscriptions, and a trial none (402); the eleventh is a
`ConflictError` naming the cap. Deleting one drops its pending deliveries with
it.

### Secrets

The account keeps named values — API keys, tokens, kubeconfigs — that computers
are bound to and receive at start, as an environment variable in the desktop
session or as a file under `/run/mandala-secrets/user/files` (on macOS,
`/var/run/mandala-secrets/files`). **A value goes in and never comes back out**:
no call returns one, so keep your own copy.

```ts
const s = await client.secrets.create({ name: 'OPENAI_API_KEY', value: key });
// Or create-or-replace by name, when either will do:
await client.secrets.set({ name: 'OPENAI_API_KEY', value: key });

// Bind at create, and the first start delivers it. launch() waits for it to land…
const c = await client.computers.launch({
  template: 'base',
  secrets: [{ secretId: s.id, env: 'OPENAI_API_KEY' }],             // or { file: 'openai' }
});

// …or bind an existing computer, which must be STOPPED for its first binding,
// and then START it. A restart is refused on a stopped bound computer.
await other.stop();
await other.setSecrets([{ secretId: s.id, env: 'OPENAI_API_KEY' }]);
await other.start();
await other.waitForSecrets();   // running comes a few seconds before the values land

const { secrets, delivery, limits } = await client.secrets.list();  // names, never values
const fresh = await client.secrets.get(s.id);
await client.secrets.replace(s.id, { value: rotated, revisionId: fresh.revisionId });
await client.secrets.delete(s.id, { revisionId: (await client.secrets.get(s.id)).revisionId });
```

Omit `workspaceId` for the account-wide secrets, or pass one for a workspace's; a
key confined to a workspace works there. `revisionId` moves on every replace,
and `replace` and `delete` send back the one they read: a stale one is a
`ConflictError` that changed nothing, so read again and decide. `delete`
requires it. Reads need the member role and writes the owner role.

A replaced value reaches a running Linux computer bound to it as a file, and —
on an image that supports it — one bound as a variable for new shells and every
`exec`, plain or `{ desktop: true }`; programs already running keep the old
value until a restart. A running macOS computer takes no replaced value:
`stop()` it and `start()` it (`restart()` is a `ConflictError` with reason
`unsupported` while secrets are bound, and so is `suspend()`). A binding removed
from a running Mac is deleted from it at once, but `suspend()` stays refused
until that Mac has been restarted, or stopped and started. Live delivery is best
effort and the answer does not wait for it, so read the computer:

```ts
await c.refresh();
c.secretBindings;     // [{ secretId, revisionId, env } | { secretId, revisionId, file }]
c.secretsPending;     // true: restart to deliver (macOS: stop, then start) · false · null: could not be checked
c.secretsApplied;     // { generation, appliedAt, revisions } — the delivery receipt
c.secretsError;       // why the last delivering start was stopped
c.secretsDelivering;  // true while values are on their way in; waitForSecrets() waits on it
```

`secrets.set` reads the scope and then creates the name or replaces it with the
revision it read, matching names the way the platform keeps them unique
(ignoring ASCII case). A conflict between the read and the write is read again,
up to three times; a 503, whose outcome is unknown, is never sent again.

`secretsPending` is `null` when the platform could not check — unknown, never
false — and absent on a computer with nothing bound and nothing pending.
Deleting a secret does not recall a value already delivered, and a computer
still bound to it cannot start again until the binding is removed. Removing the
binding does not save memory: a suspended session or memory snapshot saved while
the secret was bound can never be resumed or restored after the delete. To
rotate without losing a suspended session, resume the computer, bind the new
secret and restart it before deleting. A computer whose egress proxy signs in
with the secret has every new connection refused until its proxy is saved naming
a secret that exists.

### Retained history and platform signals

```ts
const page = await c.activities();                 // newest first, safe metadata only
const older = page.nextCursor && (await c.activities({ cursor: page.nextCursor }));
const since = await c.activities({ cursor: page.changesCursor, changes: true });
if (since.gap) { /* the journal could not be honoured: read history afresh */ }

const linked = await c.activityResults(page.items[0].activityId); // retained objects of one
for (const item of linked.items) {
  if (item.availability !== 'available') continue;
  if (item.kind === 'artifact') await c.artifact(item.id);   // an art_ id
  else await c.result(item.id);                              // a res_ id
}

let sig = await c.signals();                        // a baseline: starts at the head
sig = await c.signals({ since: sig.cursor });       // then replay from each cursor
if (sig.gap) { /* events happened that can no longer be replayed */ }
```

`activities` are the requests sent through this computer's API — input, exec,
window, clipboard — plus one summary row per managed-agent run (route `agent`,
carrying `funded` and `costUsd`), kept for up to seven days with no command,
output or typed text. Each input or shell command a run sends to the desktop is
also its own row, with channel `managed-agent`, so one run can add many rows;
its screenshots are not recorded as activities. A background or scheduled run
keeps each step's screenshot with the run for up to seven days, for replay in
the dashboard. To count or list runs, filter on `route === 'agent'`, not on the
channel. `signals` are the daemon's ephemeral observations: process exits,
starts, stops, suspends. Neither wakes the computer, neither is complete
coverage, and an accepted background request is not its completion.

`activityResults` lists the newest retained objects linked to one activity, up
to eight (`more` says whether there are others). Each item's `kind` says which
reader takes its `id`: `background-output` and `synchronous-output` are `res_`
ids for `c.result()`, and `artifact` is an `art_` id for `c.artifact()`. An
available item carries `capturedAt` and `expiresAt`; its per-kind details are in
`raw`.

### Files

```ts
await c.writeFile('/home/user/.env', 'TOKEN=secret');   // never echoed through a shell
const bytes = await c.readFile('/home/user/out.bin');
const text = await c.readTextFile('/home/user/out.txt');
```

`readTextFile` decodes strictly: a file that is not valid UTF-8 throws a
`MandalaError` rather than coming back with replacement characters, and
`readFile` gives the raw bytes for anything else. The Python SDK's
`read_text_file` replaces invalid bytes instead.

Paths are absolute, inside the guest. There is no shell and no working directory
behind a transfer, so a relative path is refused before the request is made.
Works while the computer is running or suspended — a suspended one is resumed
for it. Pass `noWake: true` to any read or write to refuse instead of resuming:
a computer that is not running is then a `ComputerNotRunningError`, a
`ConflictError` that `isTransient` calls final, since only starting it helps.

```ts
const dir = await c.listDirectory('/home/user/Desktop');
for (const e of dir.entries) console.log(e.type, e.name, e.sizeBytes ?? '');
if (dir.truncated) console.warn('partial, unordered sample — list a narrower path');
```

`listDirectory` is bounded, not paged: a large directory comes back `truncated`
with no way to ask for the rest. It never resumes a computer, does not follow
symbolic links, and counts names this API cannot carry in `skipped`.

`writeFile` takes a string, bytes, or a `ReadableStream` — so a large local
file goes up as the request body rather than living as one Buffer first; pass
`contentLength` when you know it — and answers with how many bytes the platform
says it wrote, or `undefined` if it did not say. Every transfer takes a
`timeoutMs` for the one request, since a big file can legitimately outlive the
default 60 seconds; `0` disables the deadline for that transfer, on this side
only: the platform ends an upload that takes over about five minutes, a download
over ten, or either after 60 seconds with nothing moving. On a slow link use
`uploadFile` (Linux) or `readFileChunks` with a smaller `chunkBytes`.

An upload replaces whatever is at the path, and by default it does so in place:
an existing file is truncated as the body starts, and a failed or cut-off upload
leaves only the bytes that arrived. A body cut off part-way is a 400 that can be
sent again, unlike most 400s, and so is a stopped computer's once it has been
started. Pass `overwrite: false` to create the file only if nothing is there,
which stages the bytes beside the path and publishes them once they are complete,
or use `uploadFile` when a partial file must never appear:

```ts
try {
  await c.writeFile('/home/user/config.toml', 'debug = false\n', { overwrite: false });
} catch (e) {
  if (!(e instanceof FileExistsError)) throw e;
  // Something was already there, and this call wrote nothing.
}
```

A path that is taken is refused with `FileExistsError` — a `ConflictError`
whose `reason` is `"exists"`, and not transient: waiting does not change it.
Create-only is for Linux computers; a Windows computer refuses it with a 400.
A host that cannot do it yet answers a `ConflictError` with `reason`
`"unsupported"`, and one whose support could not be confirmed an
`UnavailableError`. In every one of those cases this request wrote nothing. A
create-only 409 with no usable reason (a body that could not be read, or JSON
without a string `reason`) is raised as `CreateOnlyConflictError`, a
`ConflictError` with `reason` undefined that is not transient either. It does
not say the path is taken: read the path to find out what is there before
deciding.

"Nothing written" is about the request that was refused. If an earlier attempt
lost its response, it may have written the file itself, and the retry then
meets that file: read it and compare before choosing another path or
overwriting.

#### Files bigger than one request

One transfer moves at most **64 MiB** — the bytes cross the guest agent in
chunks and a single request holds that channel for as long as it takes. A whole
file past that is refused with a `TooLargeError`, and a range is the way through
it: the ceiling then applies to the *window* you asked for rather than to the
file, so a 2 GB build output is something to page rather than something you
cannot fetch.

```ts
const out = await open('./build.tar', 'w');
for await (const chunk of c.readFileChunks('/home/user/build.tar')) {
  await out.write(chunk.bytes);                 // in order, end to end
}
await out.close();
```

`readFileChunks` is that loop. Chunks arrive in order and contiguously, and
nothing is held but the chunk in hand. `offset` and `length` narrow it to part
of the file, and `chunkBytes` caps how much any one request asks for.

For a single window there is `readFilePart`:

```ts
const tail = await c.readFilePart('/var/log/app.log', { offset: -4096 });
console.log(`${tail.bytes.length} of ${tail.total} bytes, from ${tail.offset}`);
```

A **negative** offset is the tail — the last N bytes — and takes no length.

Two things about ranges are worth knowing before you write your own loop, which
is why `readFileChunks` exists:

**You can get fewer bytes than you asked for.** A window past the ceiling is
trimmed rather than refused, since you cannot know the limit before you ask. So
`chunk.offset` and what actually came back, not the numbers you passed, are
where the next window starts.

**Which end gets trimmed follows the end you anchored.** An open window keeps its
start; a tail keeps its **end**, because a tail longer than one request moves is
still the tail of the file rather than the middle of it. Re-deriving a tail as
`total - N` and asking forward is how that goes quietly wrong.

A file whose length the guest cannot report — a `/proc` entry — has no byte
positions to name. The range is ignored and the whole thing arrives with
`partial: false` and `seekable: false`; there is no total to promise.

### The agent loop

One call that drives the computer until the task is done — screenshot, decide,
click, type, repeat — **inside the platform**, on your own Anthropic or OpenAI key, which
the platform never stores.

```ts
const result = await c.agent({
  prompt: 'Open the settings and turn on dark mode.',
  modelKey: process.env.ANTHROPIC_API_KEY!,
  maxSteps: 20,
});

if (!result.finished) console.warn(`did not finish: ${result.stop}`);
console.log(result.text, result.usage);
```

For OpenAI, pass `model: 'gpt-6.1-sol'` and
`modelKey: process.env.OPENAI_API_KEY!`. `provider: 'openai'` selects that model
when no model is supplied. Recognized model names infer the provider; custom
names require `provider: 'openai'` or `provider: 'anthropic'`. Omitting both
keeps the Anthropic default. The CLI accepts `--provider openai` with the
matching key in `MANDALA_MODEL_KEY`.

OpenAI uses your own key and stores Responses continuations at OpenAI; tasks,
screenshots and tool results go to that provider. Mandala-funded OpenAI runs
are unavailable. An action batch must fit the remaining step and API budget
before it starts; a partial failure stops the run without replaying input.

#### Running on AI credits

Leave `modelKey` out and the run spends the account's Mandala AI credits
instead of your provider account:

```ts
const result = await c.agent({
  prompt: 'Open the settings and turn on dark mode.',
  maxCostUsd: 1, // 0.25 to 20; the platform's default is 2
});
console.log(`charged $${result.costUsd}`);
```

A funded run is Anthropic only. It uses the platform's own system prompt, so
`system` is refused, and it allows `claude-sonnet-5-5` (the default) or
`claude-opus-5-5`. Its `prompt` can be at most 64,000 characters once leading
and trailing whitespace is trimmed; a longer one is refused with a 400 (a run on
your own key has no such cap). The account needs to be able to use AI credits, a
supported billing country, and enough credits for the first model call: about
$0.03 on `claude-sonnet-5-5` or $0.06 on `claude-opus-5-5` with a short prompt,
more with a long one. Each model call reserves its estimated input and longest
answer, at least $0.25, or all that remains of your credits or of `maxCostUsd`
when that is less, and then settles what it actually cost. `maxCostUsd` is the
run's budget: each call is sized to what is left of it and of your credits, so
little left can shorten an answer, and a call that does not fit is not sent. The
run then ends with `stop: 'max_cost'` or, when it is the credits that ran short,
`stop: 'credits_exhausted'`, and `result.text` may be cut short. The final call
can still exceed the budget, for example when a fallback model is billed too.
Neither stop is an error, and the steps already taken stand.

Only an omitted `modelKey` means credits. An empty or blank string is refused
before anything is sent, so a key read from an environment variable that is
set but empty is reported, not quietly billed to credits.

`costUsd` on the result is what the run charged, markup included. Each step
carries `costUsd`, the running total so far (several actions from one model
reply repeat it, so do not add them up), and `creditsRemainingUsd`, the
account's available credits after that call, which can go negative after an
overrun. A run on your own key carries neither. Its Activities summary row
carries `funded` and `costUsd`.

An account whose credits cannot cover the first call is refused with
**`InsufficientCreditsError`** (a 402 carrying the platform's `top_up_url`). The
check before the run counts `prompt` only: when the credits do not cover the
history of `messages` or `threadId` as well, the refusal comes just after the
run starts, with nothing spent, and a background run ends `failed` with
`error.status` 402 and `error.topUpUrl`. A history that does not fit under
`maxCostUsd` ends the run with `stop: 'max_cost'` and no steps instead. The
error's `topUpUrl` is the billing page to add credits on, as an absolute link
resolved against your base URL. `agentStream()` throws it when it is the
response, and yields it as an `error` event with `status: 402` and `topUpUrl`
set when it arrives after the stream opened. It is not a `ModelProviderError`,
and `isTransient` answers false for it. Just after a plan renews this can mean
only that the new period's grant is not issued yet (`grant.grantedMicros` is 0
on `client.credits.read()`): wait for the renewal invoice to be paid, fix a
declined payment, add credits, or pass your own `modelKey`.

The other shortfalls are always refused before the run starts, each with its own
error: an account that cannot use AI credits is a 400 `APIError`; a missing or
unsupported billing country (or a trial started from an unsupported region) is a
403 `PermissionDeniedError`; and a billing country that could not be checked
right now is a 503 `UnavailableError`, which is worth retrying.

`client.credits.read()` reads the balance, the live lots, this plan period's
grant and one page of the ledger. See [AI credits](#ai-credits).

All agent runs have a fixed 60-minute wall-clock limit. Reaching it ends the
run with `stop: "time_limit"`, preserving the work already done. A background
status of `completed` means the loop ended; only `stop: "end_turn"` means the
task finished. Background runs accept 1–500 steps (default 20); foreground
sync, streaming and chat runs accept 1–100 (default 20).

Ten clicks stop being ten images in *your* context. `maxSteps` bounds the loop,
and bounds what your key is billed only loosely: a step is one **action on the
desktop**, not one exchange with the model, and the two do not line up in either
direction. One reply may ask for several actions and spends a step on each,
while a reply that asks for none — or a paused turn, resubmitted — costs tokens
and no step. Nor does every step take a screenshot; a `bash` call or a cursor
read does not. Omit it for the platform's default of 20; the ceiling is 100
for foreground runs and 500 for background runs. A larger value is refused
before the call.
`system` carries standing instructions into the run and `model` overrides the
one the platform would pick. The computer must already be running.

Stream it when the run is long enough that silence looks like a hang:

```ts
const ac = new AbortController();
for await (const ev of c.agentStream({ prompt, modelKey, signal: ac.signal })) {
  if (ev.type === 'step') console.log(`${ev.step.n}. ${ev.step.detail}`);
  if (ev.type === 'done') console.log(ev.result.text);
}
```

Pass a `signal` on anything long. Without one an abandoned run keeps spending:
the model request nobody is waiting for still completes on your key, and the
desktop action it asks for is still performed.

`finished` is true only for `stop === 'end_turn'`. A run that hit `max_steps`,
ran out of API budget (`rate_limited`), was declined (`refusal`), kept pausing
its turn (`pause_turn`), ran out of AI credits (`credits_exhausted`) or reached
its cost cap (`max_cost`), or that OpenAI left unfinished (`incomplete`) or
stopped for an action approval (`safety_check`), is **not** raised as an error.
The same goes for a stop reason the model itself gave, such as `max_tokens`.
The steps already taken are real and what they did to the desktop stands. They
say the run did not finish, which is a different thing from the run having gone
wrong.

**A run can be refused part-way through, after billed steps.** Authorization is
not settled once at the start of a call this long: the API rechecks the
credential, the role and the account's standing before each model call and each
tool, so a key revoked, a member demoted or an account suspended mid-run stops
the loop with a **401** or **403** carrying `reason: "revoked"`. The steps
already taken stand — on your key, and on that desktop.

A **504** or **529** on these routes is the *model API's* status — timeout,
overloaded — relayed as it came. A **402** whose message starts with
`model API: ` is the model provider's billing refusal for the account behind
your `modelKey`, raised as `ModelProviderError`. One without it is your Mandala
plan refusing to resume a computer that was suspended during an OpenAI run,
raised as `PlanLimitError`; its message names the limit. A 402 carrying
`top_up_url` is the platform refusing a funded run and is
raised as `InsufficientCreditsError` (see above). A 403 without
`reason: "revoked"` may likewise be the model key's own `permission_error`.

A 403 can come two ways, and they read differently. One that arrives as the
run's `error` event after the run has acted (a step event arrived, or the frame
lists steps) reaches `agent()`'s thrown error without `reason`: it withholds
that word (see below), so `err.reason` and `err.body.reason` are `undefined`
there, a revocation included, and only `agentStream()`'s `error` event keeps it,
as `raw.reason`. A refusal on that event before the first step, whose frame
lists no steps, means the run never started and keeps its `reason`. There
`reason: "contention"` (a `ConflictError`: another run is driving the computer,
or its disk is still being made) means the computer is busy, `isTransient`
answers true, and the same call is safe once the other run ends or the disk is
ready. One answered
before the stream opens is the HTTP response itself: it keeps `err.reason` on
both `agent()` and `agentStream()`, and `agentStream()` throws it rather than
yielding an `error` event. `agentOnce()`'s HTTP error always keeps `err.reason`.

The refusal reports what was already spent and already done, and this SDK hands
that over rather than flattening it into a sentence:

```ts
for await (const ev of c.agentStream({ prompt, modelKey })) {
  if (ev.type === 'error') {
    console.warn(`stopped with ${ev.status}: ${ev.error}`);
    console.warn(`${ev.steps.length} steps done, ${ev.usage.inputTokens} input tokens spent`);
  }
}
```

`agent()` and `agentOnce()` throw instead, and the same accounting is on the
error's `body`. None of those statuses is a transport failure: the credential is
no longer valid for that account, or the model key's account refused, so
replaying the same request with the same key spends again and is refused again.
`isTransient` answers false
for a refusal after the run has acted, and cannot be talked out of it by the
frame — a `reason` word arriving on a stream is retry advice about one request,
which a run that has already clicked things is not, so it is withheld from the
thrown error (the streaming `error` event's `raw` still has it).

The long writes are refused the same way and at the same kind of point — `create`,
`move`, a template publish, and the webhook create and update can all stop after
the body has been read and the work prepared. For those the durable write has
**not** happened; for an agent run the completed steps have.

**A `503` with `reason: "draining"` is the one to send again.** While the
platform updates, it refuses new runs for a few minutes with an
`UnavailableError` carrying that `reason` and a `retryAfterMs`; runs already
going are not affected. It answers before the stream opens and before anything
starts, so nothing ran and nothing was charged, and `isTransient` answers true
for it. A client constructed with `retries` sends the same request again after
the wait itself (see [Optional retries for reads](#optional-retries-for-reads));
otherwise send it again yourself. `mandala agent run` prints the reason beside
the status.

`agent()` is itself the stream, read to its `done`. `agentOnce()` is the same
run as a single non-streaming request — simpler, and worse for anything long,
since nothing is reported until the whole run is over. Nothing is sent until the
run ends, so your HTTP client or a proxy on the way may give up first; the run is
then stopped part-way and its usage and steps are lost. Use `agent()` or
`agentStream()` for anything that may take more than a minute or two. When it
does answer, its
result's `stepsTaken` lists every step the run took; the streaming `done` frame
does not carry that list, since each step arrived as its own event.

#### Continuing a conversation: threads

A run is kept. Unless you send `store: false`, a run that acted on the desktop,
or finished with an answer, is kept as one exchange — the prompt, and the run's
closing text and how it ended — in a thread on that computer, and the result
says which as `threadId`. Pass it back to continue: the model is given the
thread's earlier turns as the conversation so far (the newest 64,000 characters
of them), is told they are done, and acts only on the new prompt.

```ts
const first = await c.agent({ prompt: 'Open the settings.' });
const next = await c.agent({
  prompt: 'Now turn on dark mode.',
  threadId: first.threadId, // undefined when the first run kept nothing
});
```

A thread belongs to its computer: continuing one from another computer, or one
already holding 100 turns, is a `ConflictError`, and one this key cannot see is
a `NotFoundError`. A run refused before it acted keeps nothing and starts no
thread.

`store: false` keeps nothing at all. `messages` brings a history you keep
yourself instead — `[{ role: 'user' | 'assistant', content }]`, oldest first and
without this prompt — and a new thread, unless `store: false`, starts with
those turns. `store: false` with `threadId`, and a non-empty `messages` with
`threadId`, are refused before anything is sent, as the platform refuses them.

A failed run that acted first, or that continued a thread you named, carries
its thread too: `err.threadId` on the error `agent()` and `agentOnce()` throw,
and `threadId` on `agentStream()`'s `error` event. The steps it took stand, so
look at the desktop before you continue it.

`client.agentThreads` reads and deletes them. A key needs the `member` role
(a viewer is refused, since a prompt is where private text ends up), and a key
confined to a workspace sees that workspace's threads. An account keeps 1000
threads: a new one replaces the least recently used that this key could delete,
never one a schedule continues, and when there is none the run is not kept and
has no `threadId`, so delete threads you no longer need. A thread goes with its
computer.

```ts
let before: string | undefined;
do {
  const page = await client.agentThreads.list({ computerId: c.id, limit: 50, before });
  for (const t of page.threads) console.log(t.id, t.turns, t.title);
  before = page.nextBefore ?? undefined; // the last thread's id, or null on the last page
} while (before);

const thread = await client.agentThreads.get(threadId);
for (const turn of thread.messages) console.log(turn.role, turn.stop ?? '', turn.text);
await client.agentThreads.delete(threadId); // what its runs did to the desktop stands
```

An assistant turn's `stop` is the run's `AgentResult.stop`, or `error` (it
failed, with `error` saying why), `aborted` (stopped part way), `running`
(still going) or `interrupted` (the platform restarted before it finished). The
last three may have done more than they reported.

#### Background runs

`agent()` holds a connection for as long as the run goes. A background run does
not: start it, and read it back by id while it goes and after it ends.
Background runs accept `maxSteps` from 1 to 500 (default 20). The local wait
budget defaults to 65 minutes, just past the fixed 60-minute server limit, so a
default wait sees even a full-length run end.

```ts
const run = await c.startAgentRun({ prompt: 'Tidy the desktop.', maxSteps: 40 });
// or, with only the id: client.agentRuns.start('vm-1', { ... })

const ended = await client.agentRuns.wait(run.id); // polls until it has ended
if (ended.finished) console.log(ended.result?.text);
else console.warn(ended.status, ended.error?.error ?? ended.result?.stop);
```

It takes `agent()`'s arguments, `threadId` and `messages` included, and runs the
same loop. It is always kept, so it can be read back: `store: false` is refused
before the call. The start answers once the loop holds the computer, with
`status: 'running'`; what refuses a run before that is thrown as its own error
and records no run — an unknown computer (`NotFoundError`), one not running
(`ConflictError`), one already driven or whose workspace is changing
(`ConflictError` with `reason: 'contention'`), a funded run whose `prompt` the
account's credits cannot cover (`InsufficientCreditsError`), and new runs paused
while the platform updates (`UnavailableError` with `reason: 'draining'`, safe
to send again after its `retryAfterMs`). Everything after it, the model API's
errors included, ends the run as `failed` with that `error`. So check
`ended.error?.topUpUrl` when you send `threadId` or `messages`: credits that do
not cover that history fail the run after it started, with a 402 there.

`modelKey` is held in memory for the run's life and never stored. The run uses
the API key that started it, and deleting that key stops it at its next step.
The `signal` you pass to the start aborts that request only.

- `client.agentRuns.get(id)` — the run as it stands: `status`, every step so far
  in `stepsTaken`, `costUsd` on a funded run, `threadId` once it is kept, and
  once it has ended its `result` (`completed`) or `error` (`failed`,
  `interrupted`).
- `client.agentRuns.list({ computerId, status, limit, before })` — newest first,
  paged by `nextBefore` like the threads. Each listed run's `stepsTaken` is
  empty; read one by id for its steps.
- `client.agentRuns.cancel(id)` — stops it where it is; what it did and cost
  stands. Cancelling one that already ended answers it unchanged.
- `client.agentRuns.wait(id, { timeoutMs, pollMs, signal })` — polls (every 3
  seconds by default) until the run has ended, and answers it whatever the
  ending: it does not throw for `failed`, `cancelled` or `interrupted`, whose
  steps are on the desktop all the same. Past `timeoutMs` (65 minutes by
  default) it throws `TimeoutError`, and the run goes on: cancel it to stop it.

`finished` is true only for a run that `completed` with `result.stop ===
'end_turn'`. `interrupted` is a run the platform was executing when it
restarted (`error.status` 503), or one that stopped without its ending being
recorded (500); it is not resumed, so look at the desktop before starting
another.

#### Runs on a schedule

`client.agentSchedules` starts a background run on a timetable: at each time a
five-field `cron` expression names, in its `timezone`, a run starts on the
computer with the schedule's `prompt`.

```ts
const schedule = await client.agentSchedules.create('vm-1', {
  cron: '0 9 * * MON-FRI',
  timezone: 'America/New_York',
  prompt: 'Check the overnight build and file a summary in ~/reports',
  maxSteps: 60,
});
const read = await client.agentSchedules.get(schedule.id);
console.log(read.nextFireAt, read.recentFires.map((f) => [f.outcome, f.runId]));
```

- Scheduled runs spend the account's Mandala AI credits: nothing is there to
  send a model key when one fires, so `modelKey` and `system` are refused.
  For the same reason the `prompt` can be at most 64,000 characters once
  leading and trailing whitespace is trimmed; a longer one is refused with a
  400 by `create` and `update` alike.
- A schedule acts as the API key that created it, or last changed it. A key
  that expires, or is limited to specific computers, cannot make one. If the
  key is deleted, or its holder can no longer start runs on the computer, the
  schedule pauses and `pausedReason` says why.
- A fire is skipped while the schedule's previous run is still going or the
  computer is not running. One the platform could not send within five
  minutes of its time is `missed`, never sent late. Each fire is in
  `recentFires`, with the `runId` it started: read it with
  `client.agentRuns.get(runId)`.
- `update(id, changes)` changes any field; `pause(id)` and `resume(id)` are
  that with `paused`; `list({ computerId, limit, before })` pages like the
  runs; `delete(id)` stops it for good.

From the command line:

```sh
mandala agent schedules create 'Check the overnight build' --computer workbench \
  --cron '0 9 * * MON-FRI' --timezone America/New_York --max-steps 60
mandala agent schedules list --computer workbench   # newest first
mandala agent schedules get sch_0123456789abcdef01234567
mandala agent schedules update sch_0123456789abcdef01234567 --cron '30 8 * * *' --no-thread
mandala agent schedules pause sch_0123456789abcdef01234567   # or resume
mandala agent schedules delete sch_0123456789abcdef01234567 --yes
```

`agent schedules create` takes the prompt, `--computer` (a name or an id) and
`--cron`, and optionally `--timezone`, `--model`, `--max-steps`,
`--max-cost-usd`, `--thread`, `--name` and `--paused`. `update` changes only
the flags given (`--no-thread` and `--no-name` clear those two) and refuses to
run with none. `list` pages as `agent runs list` does. `delete` refuses to run
without `--yes` (`confirmation_required`, exit 1).

#### Using an OpenAI client with your own model key

The same computer agent is available at
`POST https://app.mandala.computer/api/v1/chat/completions`. This SDK has no
chat-completions wrapper; configure an external OpenAI client with the base URL
`https://app.mandala.computer/api/v1`.

Install `openai` separately from `mandala-computer`. This Node.js example is
tested with `npm install openai@7.16.0`. Set these process environment variables:

- `MANDALA_API_KEY`: your **Mandala** API key, with member role or stronger and
  access to the computer's account/workspace. It becomes the bearer credential.
- `MANDALA_COMPUTER_ID`: a computer that is **already running** and accessible
  to that key. This endpoint does not start it; another agent owning it can
  also cause a refusal.
- `ANTHROPIC_API_KEY`: your separate **Anthropic** key, sent in `X-Model-Key`.
  Use the matching OpenAI key when selecting a GPT model.
- `ANTHROPIC_MODEL`: an Anthropic model identifier available to your key and
  appropriate for computer use. The string is passed through unchanged, with
  no translation from OpenAI model names. The OpenAI client requires it;
  raw HTTP can omit `model` to use the service default.

This external client does not read `~/.mandala/credentials.json`, so
`mandala login` does not configure it. That file holds a Mandala credential,
not your Anthropic key. Existing capacity limits and API rate budgets apply;
Anthropic bills model usage to your key. This endpoint provides no hosted
inference or included model credits. Its runs are kept in threads as the
native route's are (see [threads](#continuing-a-conversation-threads)):
`agent.thread_id` on the response, on the last chunk when streaming, names the
thread, and `thread_id` and `store` are top-level body fields here too.

The example below uses Anthropic. To select OpenAI inference, use
`model: 'gpt-6.1-sol'` and `OPENAI_API_KEY` in `X-Model-Key`. Custom model names
also need `provider` at the top level of the request body. The matching
provider bills model usage.

<!-- byok-openai-example:start -->
```ts
import OpenAI from 'openai';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}`);
  return value;
}

const client = new OpenAI({
  apiKey: required('MANDALA_API_KEY'),
  baseURL: 'https://app.mandala.computer/api/v1',
  maxRetries: 0,
});

const request = {
  model: required('ANTHROPIC_MODEL'),
  messages: [{ role: 'user' as const, content: 'Read the page title in the browser and report it.' }],
  computer_id: required('MANDALA_COMPUTER_ID'),
  max_steps: 5,
  stream: false as const,
};
const completion = await client.chat.completions.create(request, {
  headers: { 'X-Model-Key': required('ANTHROPIC_API_KEY') },
});
console.log(completion.choices[0]?.message.content);
```
<!-- byok-openai-example:end -->

The printed text is the model's report, not a completion guarantee. Inspect
the optional JSON `agent.stop` field for the actual stop reason; the native
SDK's `agent()` provides typed details and sets `finished` only for `end_turn`.
Limits and pause map to `finish_reason: 'length'`, and refusal to
`'content_filter'`. Even `'stop'` can mean the API rate budget ran out.
The response's `model` is an endpoint label; it does not prove which provider
model ran.

`computer_id` and `max_steps` are top-level JSON body extensions. Holding the
request in a variable lets the TypeScript client send them without a cast.
`max_steps` counts desktop actions, not tokens or a billing cap; completed
actions remain real when the run stops early. Only the last user message
supplies the task, and system messages are concatenated. The user and assistant
messages before it are given to the model as the conversation so far, unless
the request names a `thread_id`, whose own turns are the conversation instead.
This is limited chat-completions compatibility, with
no general promise for developer messages, image parts, tool-call histories,
or the Responses API.

`maxRetries: 0` disables the OpenAI client's automatic retries. A failed,
interrupted, or aborted request may already have changed the desktop; inspect
its state before deciding to run the task again. JSON errors may contain a
string `error` from validation/authorization or a nested `error` object from
a failed run. A 401 can concern either key: inspect the envelope, reason and
request ID as well as the status.

Omitting `stream` or setting it to `false` returns one JSON completion.
Explicit `stream: true` returns OpenAI-style SSE chunks with keepalive comments
and `[DONE]`, a different format from the native SDK's named events. The stream
does not include the JSON response's full `agent` or usage extensions, and
errors can arrive in error frames after HTTP 200. Handle those errors and close
the stream when leaving it early.

### Claude's computer toolset

Anthropic's SDK runs the computer-use loop itself when its tool runner is
given a toolset driver, and this package ships one for a Mandala computer.
`MandalaComputerToolset` serves every action of `computer_toolset_20260801`,
so the loop, the prompt and the model stay yours, on your own key, and the
actions land on the computer. Use it instead of [the agent loop](#the-agent-loop)
when you want to choose the model, add your own tools, or approve actions as
they happen.

`@anthropic-ai/sdk` 0.132 or newer is an optional peer. Install it yourself;
only `mandala-computer/anthropic` imports it. The peer is declared without a
version range, so an older Anthropic SDK in your project does not stop
`mandala-computer` from installing; importing `mandala-computer/anthropic`
beside one fails with `Cannot find module` naming
`@anthropic-ai/sdk/helpers/beta/toolsets`, and upgrading to 0.132 fixes it.

<!-- anthropic-toolset-example:start -->
```ts
import Anthropic from '@anthropic-ai/sdk';
import { Client } from 'mandala-computer';
import { MandalaComputerToolset } from 'mandala-computer/anthropic';

const computer = await new Client().computers.get(process.env.MANDALA_COMPUTER_ID!);
const desktop = new MandalaComputerToolset(computer, {
  // Asked before every action. Approving all of them is a decision for a
  // throwaway computer only.
  confirm: () => true,
});
try {
  const runner = new Anthropic().beta.messages.toolRunner({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    tools: [desktop],
    messages: [{ role: 'user', content: 'Open a terminal and run date' }],
  });
  for await (const message of runner) {
    for (const block of message.content) if (block.type === 'text') console.log(block.text);
  }
} finally {
  await desktop.close(); // releases the toolset; the computer keeps running
}
```
<!-- anthropic-toolset-example:end -->

- **`confirm` is required** by Anthropic's class, not by this one: a toolset
  that can type and press keys refuses to construct without a callable that
  approves each call, unless `configs` turns `type`, `key` and `hold_key` off.
  It receives the action's name and input, never the screen.
- **Screenshots are always fresh**, so a picture never predates the action it
  answers.
- **A screen too large for the model**, past 2576 pixels on its long edge or
  about 3.75 megapixels, is photographed smaller by the platform, and the
  model's points are scaled back up to the computer's own pixels. Every
  screenshot's size is read off the picture, not assumed, because a desktop
  resumed from a capture taken at another size can answer at that size until
  it is restarted.
- **A point outside the screenshot is refused**, not moved to the nearest
  edge. So is the first point after the screen changes size, with the new
  size in the refusal, because nothing in a call says which picture it was
  aimed at.
- **What the platform caps, the driver spans.** A `key` with `repeat` is pressed
  once per repeat, text longer than 400 characters is typed in pieces, and a
  `wait` of up to 300 seconds is waited in the platform's 30-second pieces. A
  `hold_key` is at most 30 seconds (10 on a macOS computer), because a hold
  cannot be split.
- **`zoom` crops the capture it measured.** Each zoom measures the screen with
  a fresh thumbnail, maps the model's rectangle into that capture's own pixels,
  and asks for the crop [by the capture's name](#cutting-a-second-picture-from-the-same-capture),
  shrunk to fit the model. A capture replaced in between is measured again, up
  to three times. It needs a screenshot first, because the region is a
  rectangle of one, and a platform that names its captures; on one that does
  not, a zoom is an error result and the model takes a screenshot instead.
- **A failure is an error result**, in the platform's own words, and the run
  goes on: the model reads it and adapts.

### Claude's browser toolset

`MandalaBrowserToolset` implements Anthropic's `browser_toolset_20260801` over
the computer's authenticated WSS CDP endpoint. No SSH tunnel, local browser
installation or Playwright runtime is needed. Use a running Linux computer
with Chromium and member-level API access. The Node driver uses the optional
`ws` peer, 8.18 or newer, for authenticated WebSocket upgrade headers. Like
the Anthropic peer it is declared without a version range, so an older `ws`
in your project does not stop `mandala-computer` from installing.

```sh
npm install mandala-computer @anthropic-ai/sdk ws
```

```ts
import Anthropic from '@anthropic-ai/sdk';
import { ToolError } from '@anthropic-ai/sdk/helpers/beta/toolsets';
import { Client } from 'mandala-computer';
import { MandalaBrowserToolset } from 'mandala-computer/anthropic';

const computer = await new Client().computers.get('vm-...');
const browser = new MandalaBrowserToolset(computer, {
  urlPolicy: (_context, url) => {
    const parsed = new URL(url.includes('://') ? url : `https://${url}`);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'example.com') {
      throw new ToolError('This task may only visit https://example.com.');
    }
  },
});
try {
  const runner = new Anthropic().beta.messages.toolRunner({
    model: process.env.ANTHROPIC_MODEL!,
    max_tokens: 16000,
    tools: [browser],
    messages: [{ role: 'user', content: 'Open example.com and describe it.' }],
  });
  for await (const message of runner) console.log(message.content);
} finally {
  await browser.close();
}
```

Both `confirm` and `urlPolicy` may be async. The driver observes the runner's
abort signal and closes its context on cancellation. Importing the package
root or using the computer toolset does not load `ws`.

The driver creates its own **1280 × 720, nonpersistent browser context**. It
starts on the first enabled action, has its own cookies and tabs, and never
adopts tabs from the desktop's managed profile. Keep it in a context manager
(or call `close`) even when the runner fails. Closing disposes its context and
revokes its capability; it does not stop Chromium or delete the computer.

- Without a session policy, the WSS grant expires **ten minutes after creation,
  including active sockets** (legacy behavior).
  Expiry, revocation, or connection loss ends this toolset's session. Create a
  new toolset for a fresh context; actions are never replayed automatically.
- `javascript_exec` is disabled by default. Explicitly enabling it requires
  `confirm`, enforced by Anthropic's base class. `confirm` can also approve or
  refuse ordinary navigation, input, and clicks. The policy example below
  limits destinations; it does not decide whether a form submission is safe.
- Uploads and downloads default to denied. Opt in with the remote file policy
  described below. A local Anthropic file policy does not authorize guest reads.
- The URL hook checks direct navigations and **HTTP(S) requests intercepted
  at the browser, including redirects, frames and their workers**. Background request checks have a tab ID but no tool
  call ID. Allow by returning nothing; refuse by throwing `ToolError`.
  Callbacks must finish promptly. This is **not network isolation**: use guest
  egress controls for DNS/IP containment, WebSockets, WebRTC, WebTransport and
  browser traffic outside those intercepted requests. Interception starts
  before this toolset opens a page, so while the control connection is active,
  a sandboxed `srcdoc` frame's first requests are covered even when it runs
  before the driver can attach. On an unguarded connection, abrupt control
  loss or failed context disposal can let Chromium resume a pending HTTP
  request before removing the context, without the URL hook approving it.
  The SDK ends the session and attempts cleanup. Use independent guest egress
  enforcement when protection must survive losing browser control.
  Requests from other browser contexts are released without calling your
  policy after their ownership is established. Ownership checks and retained
  frame history are bounded: if ownership cannot be established, the driver
  disposes its own context before releasing uncertain traffic while the
  control connection and disposal remain available. This can end an
  otherwise healthy toolset when another context's frame disappears before
  the driver has observed it. Create a new toolset to continue.
- **Disconnect protection depends on the deployed backend and this connection's
  advertised capabilities.** A backend with the guardian capability reports
  `context_guard_version: 1` and a `protected_disconnects` list through the root
  CDP method `Mandala.getConnectionCapabilities`. `downstream` and `host_link`
  cover loss of the SDK connection or the host relay link while the connection
  guardian and its Chromium connection remain alive. Pending requests remain
  intercepted until this connection's temporary contexts are disposed. This SDK
  already requests temporary contexts with `disposeOnDetach: true`; no SDK opt-in
  is needed. Contexts belonging to other connections are not disposed.
  Backends without the guardian capability, and direct Chromium connections,
  lack this disconnect protection: a lost connection can release a held request
  before its context is removed.

  The toolset does not query or enforce these capability flags automatically.
  To inspect a raw CDP connection, send this command on that connection without
  a `sessionId`, and inspect the response's `protected_disconnects` list:

  ```json
  {"id":1,"method":"Mandala.getConnectionCapabilities"}
  ```

  An unsupported-method error means the capability is unavailable. A response
  describes only that connection, not a different toolset's connection. A
  successful connection, SDK version, or `context_guard_version` alone does not
  establish which failures are protected.
- **Additional protection for public HTTP(S) destinations.** On supported remote
  Linux computers, a connection that also lists both `guardian_exit` and
  `browser_link` in `protected_disconnects` prevents held HTTP(S) requests to
  public destinations from being delivered without policy approval when the
  guardian dies or loses its Chromium connection. This includes requests sent
  over an already-established HTTPS connection to the destination. It applies
  to this toolset's temporary context, not persistent, default, or other
  connections' contexts, nor a context configured with its own proxy settings.
  A computer with a [configured browser proxy](#a-proxy-for-the-browsers) or
  another browser proxy policy does not advertise this additional protection.
  Where it is not advertised, guardian death or loss of its Chromium connection
  can still release a held request. The SDK ends its session and ignores late
  policy results, but cannot prevent delivery outside the advertised protection.
- **Remaining limits and compatibility.** Local IP literals, localhost and
  dotless hostnames remain reachable subject to Chromium's local-network access
  checks, but are outside the additional disconnect protection. With this
  additional protection, other hostnames that resolve to a non-public address
  are refused before reaching the destination, even if the URL hook allows them;
  using a local IP literal does not gain disconnect protection. Changing a
  browser proxy policy does not apply it to an already-open protected context;
  close the toolset and create a new one. A request can still escape if
  Chromium's network service restarts and browser control is also lost before
  the context is disposed, or if a page or child control session detaches while
  the main connection remains healthy. Contexts with this additional protection
  use the computer's DNS resolver and TCP rather than Chromium's secure DNS or
  QUIC/HTTP3. WebSockets and non-HTTP(S) traffic such as WebRTC and WebTransport
  have no URL-hook disconnect guarantee. Use independent guest egress controls
  for network containment; this is **not network isolation**.
- **Cleanup can remain pending.** If context disposal cannot be confirmed, the
  connection and interception are retained while cleanup is pending, even with
  the additional protection. This occupies a connection slot and can stall
  intercepted HTTP requests in other browser contexts. Eventual cleanup is not
  guaranteed; the shared browser is not forcibly stopped as a fallback.
- Cross-site frames (which Chromium runs in their own process) run as part of
  their tab. Chromium holds one that loads a URL until the driver has attached
  to it. Its HTTP(S) requests go through the same URL hook with that tab's
  ID, including requests sent before attachment. A cross-site frame's contents are not part of `read_page`, `find`
  or `get_page_text`; screenshots and coordinate input reach it.
- Dedicated workers are unsupported. In every frame the driver attaches
  to before it runs (cross-site frames that load a URL, and same-process
  `about:blank`, `srcdoc` and `javascript:` frames) `new Worker(...)` throws a
  `SecurityError` before the page's own scripts run, whatever the script URL
  (`blob:` and `data:` included), and the binding cannot be replaced. A frame
  that starts running before the driver can attach can retain the original
  constructor and create workers. Their HTTP(S) requests, including nested
  workers' requests, still meet the browser-root URL hook. A worker held for
  the debugger is not released by the driver; if Chromium releases it when
  its page closes, requests attributed to an ended frame are refused. Shared workers and
  service workers are unsupported and are closed; if one cannot be closed, the
  driver closes its session.
- Popups and other new top-level pages the driver did not open (`window.open`,
  `target=_blank` links) are refused without holding up the page that opened
  them. The driver lets each go offline, uncached, with script execution and
  dedicated workers disabled in its own process, and closes it before it can
  load; the opener carries on, its `window.open` returning a window that is
  about to close. On a Chromium too old for per-rule network emulation, the
  opener's page also sees itself offline for that moment. Requests the opener
  makes through such a window's `about:blank` document are the opener's own,
  under the URL hook with the opener's tab ID. Browser-root interception also
  covers a sandboxed frame written into a popup; the ownership-failure rule
  above applies if its owner cannot be established. Sites that depend on popups or workers may not work with this
  driver.
- `read_page` returns accessibility roles/names and element refs; `find`
  performs a case-insensitive substring search over that tree. Each read/find
  replaces that tab's refs. Navigation invalidates them. Ask for a new page
  read after a stale-ref error. Password values and page text are page data;
  choose which pages the model is allowed to see.
- Limits: ten tabs, 500 entries per page read, 24,000 characters per text result,
  16,000 characters per input/JavaScript action, a 30-second wait, a ten-second
  held key and at most 100 key repeats. Coordinates outside the viewport and
  invalid crop rectangles are refused. Dialogs are dismissed and reported.

The direct-Chromium abrupt-loss limitation has been reproduced in Linux
Chromium CI. To run the retained strict no-delivery diagnostic against Chromium
without a guardian:

```sh
MANDALA_TEST_CHROMIUM=/path/to/chromium MANDALA_TEST_STRICT_CDP_LOSS=1 \
  npm exec vitest -- run test/browser-toolset.test.ts -t 'abrupt CDP'
```

This opt-in assertion can fail when Chromium resumes the pending request.
A passing run on one build does not establish a transport-loss guarantee.
The default abrupt-loss test checks SDK termination, eventual context removal,
unrelated-context availability and no late SDK continuation. Active-connection
and successful orderly-shutdown tests always require no denied-request delivery.

**Explicit browser files.** `BrowserFilePolicy` binds one exact Computer client
(and its account authority), task ID, browser context and toolset. It cannot be
reused with another computer or toolset. The harness stages files before the
model can select them; model-supplied paths, URLs and unstaged Files API IDs
never trigger file reads or retrieval.

```ts
import { BrowserFilePolicy, MandalaBrowserToolset } from 'mandala-computer/anthropic';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const policy = new BrowserFilePolicy(computer, {
  taskId: 'task-123',
  guestUploadRoots: ['/home/user/exports'],
  allowedMimeTypes: ['text/plain', 'application/pdf'],
});
const browser = new MandalaBrowserToolset(computer, {
  remoteFilePolicy: policy,
  configs: { file_upload: { enabled: true } },
  confirm: async (context) => {
    console.log(context.member, context.tabURL, context.input);
    const prompt = createInterface({ input: stdin, output: stdout });
    try { return (await prompt.question('Approve this action? [y/N] ')).toLowerCase() === 'y'; }
    finally { prompt.close(); }
  },
});
try {
  const staged = await browser.stageLocalFile(Buffer.from('approved text'), { filename: 'notes.txt' });
  // Alternatives, each called by trusted harness code:
  // await browser.stageGuestFile('/home/user/exports/report.pdf');
  // await browser.stageDocument('file_123', authorizedBytes, { filename: 'report.pdf' });
  // Give staged.id to the model; file_upload uses document_ids: [staged.id].
} finally {
  await browser.close();
}
```

`stageLocalFile` takes caller-provided bytes, never a host filesystem path.
`stageDocument` takes bytes already retrieved with your Files API authorization;
it performs no network fetch. `stageGuestFile` snapshots only regular,
single-link files beneath configured absolute guest roots. It rejects symlinks
in every path component, dot segments, FIFOs, devices and directories. Reads
are bounded and checked for concurrent mutation.

The inherited `confirm` gate remains mandatory when `file_upload` is enabled.
Its input identifies the exact sanitized filenames, byte lengths and SHA-256
hashes in the staged handles. The callback receives the current target URL,
and the driver retains the actual file input before asking. Approval cannot
be replayed against another context, call, input or changed document URL.
Dispatch consumes the selected handles and transfers immutable bytes in an
isolated JavaScript world. Refused approval leaves the staged handles available
for a later explicit request. Uploads into subframes are not supported.

Downloads are a separate opt-in: set `downloads=True` and `approve_download`
(Python) or `downloads: true` and `approveDownload` (TypeScript) on the policy.
The callback receives immutable filename, MIME type, size, SHA-256, computer,
task, context and source URL metadata, with no path. Return exactly `True`/`true`
within 30 seconds to publish a read-only guest path in `download_completed`.
Exceptions, timeout, cancellation and any other return value refuse publication.
Use that event path only while the toolset is alive; copy authorized bytes to
your durable storage before closing if needed. This driver never executes files.

Defaults and hard ceilings are 1 MiB per file, 4 MiB total staged uploads,
4 MiB total approved downloads, eight simultaneously staged uploads and eight
download attempts per context. Configure smaller limits if desired. Downloads
from untracked frames (including beyond the 256-frame tracking limit) are canceled. Supported
MIME types are plain text (`.txt`, the default), CSV, JSON, PDF, PNG and JPEG.
Extension and content screening is limited to UTF-8/JSON validation or file
signatures; it is not malware scanning. Suspicious filenames are reduced to
an ASCII basename, while actual download storage uses Chromium GUIDs.

Guest operations require Linux with Python 3.8+ and the Computer API's root
execution authority. Downloads also require tmpfs mounting and a non-root
desktop identity. They fail closed when those facilities are unavailable.
Each context gets a private root-owned quarantine with `noexec`, `nodev`,
`nosuid`, a 128-inode ceiling and a byte ceiling of twice the configured total
plus 64 KiB (including the protected copy). Per-file limits govern acceptance;
a response can temporarily fill this bounded quarantine before cancellation.
Completed downloads are copied into new protected inodes before approval, so
an old writable browser descriptor cannot alter the approved copy.

Close, socket loss, lease expiry and revocation stop publication and attempt
cleanup. A detached guest guardian removes the quarantine after five minutes
without a heartbeat, or two hours absolute, checked every five seconds. These
are guest monotonic running-time bounds, not a promise about time spent powered
off. Unmounting leaves an inaccessible backing directory; open descriptors can
retain only the bounded detached mount. If remote execution or cleanup cannot
be confirmed, close reports an error and `file_cleanup_failed`/`fileCleanupFailed`
in session status stays true; retry close. An exec timeout does not prove the
guest command stopped, and a late-created quarantine still has its guardian.

This policy controls this SDK's file channel. It is not isolation from guest
root, another account-authorized shell tool, or another browser-control holder.
Approval gives the selected page access to the uploaded bytes; it cannot control
what that page does with them afterward. Apply account permissions and network
policy separately.

**Renewable sessions.** Explicitly
opt in to a 30-minute active lease, renewed on the same socket up to a two-hour
absolute limit from creation. A server without renewable sessions rejects this
mode; it never silently falls back to a ten-minute session.

```ts
const browser = new MandalaBrowserToolset(computer, {
  sessionPolicy: { leaseSeconds: 1800, maxDurationSeconds: 7200 },
});
try {
  // Run the toolset normally. Renewal continues during actions/confirmation pauses.
  console.log(browser.sessionStatus); // starts as not_started; refreshed on each read
} finally {
  await browser.close();
}
```

Lease and maximum are integer seconds with `60 <= lease <= maximum <= 7200`.
The attachment credential expires after the shorter of ten minutes and the
initial lease, can attach once, and cannot renew itself. `expires_at` (TypeScript:
`expiresAt`) denotes only that attachment deadline in this explicitly versioned
mode. The active and absolute deadlines are separate. There is no separate idle
timeout; a connected browser prevents automatic idle suspension and continues
to consume computer resources. Disconnect, revocation, computer lifecycle changes,
failed renewal or the absolute cap end the session; no action is replayed and no
context is silently replaced. Renewal uses fresh account/member authorization,
so revoked keys and lost membership fail on the next renewal. Keep that credential
valid and always close the toolset.

`sessionStatus` reports `state`, `remainingSeconds`, `leaseExpiresAt`,
`absoluteExpiresAt`, and a redacted `terminalError`. Set `autoRenew: false`
on the policy to stop at the initial lease.
Remaining time is advisory and conservative, based on server time and monotonic
elapsed time; client wall-clock skew does not lengthen a lease. A renewal that
fails in passing (a connection error, a timeout, a 408, a 429 or a 5xx) is
retried with backoff, honouring `Retry-After`, until shortly before the lease
deadline. A refusal (any other 4xx, such as a 401, 403, 404, or a 409 whatever
its `reason`) or running out of time ends the session and closes the socket at
once; renewal never creates a new session. Status reads are local and do not call the API.

`createBrowserConnection({sessionPolicy: {}})` opts a raw CDP client in; call
`renewBrowserConnection(connection.id)` before each lease expires. Raw
connections do not auto-renew.

For other CDP integrations, the computer also exposes connection lifecycle
methods. The returned token is a browser-control secret: keep it outside model
context and send it only in an `Authorization: Bearer` header. Never use the
account API key as a WebSocket credential.

```ts
const connection = await computer.createBrowserConnection();
try {
  // Connect your CDP client to connection.url with the header:
  // Authorization: Bearer <connection.token>
  console.log(connection.expiresAt); // expires even while connected
} finally {
  await computer.revokeBrowserConnection(connection.id);
}
```

The token is omitted from object enumeration and JSON serialization, but the
`token` getter still returns the secret.

One CDP message may be at most 16 MiB in either direction, base64 included; a
connection may have at most 1,024 commands awaiting an answer and 64 contexts
created with `disposeOnDetach: true`. Going past any of these closes the socket
without a CDP error, so take a large screenshot in parts with `clip` and read a
large PDF as a stream (`transferMode: "ReturnAsStream"`, then `IO.read`).

A 503 with `reason: "contention"` and a `retryAfterMs` means the host's
guest-agent reply pool was full: no connection was opened and no token issued.
`isTransient()` answers `true` for it; wait the `retryAfterMs` and call
`createBrowserConnection()` again.


### Power

```ts
await c.start();
await c.stop();                               // asks the guest to shut down
await c.stop({ force: true });                // pulls the power
await c.restart();                            // the reset button, not a fresh boot
```

`stop()` asks the guest to shut down and gives it time. `force` skips the asking
— the equivalent of holding the button in. It is what to reach for when a guest
will not come down on its own, and it loses whatever had not been written to
disk, so it is not where to start.

### Suspending

A pause, not a stop. The session is written to disk, the host gets its memory
back, and `start()` resumes the same processes and the same open windows in about
a second rather than booting:

```ts
await c.suspend();
console.log(c.isSuspended, c.suspendedAt);
await c.start();                              // same desktop, ~1s
```

A suspend can be refused, and not every refusal clears by waiting. A
`ConflictError` with `reason: "contention"` does (a capture, clone or migration
reading the disk, or secrets on their way to the guest). `reason: "unsupported"`
clears only with a stop and a start, or a host repair by support. A macOS
computer with secrets bound gets the same reason: `stop()` it instead, which
ends its session, or remove every binding (`setSecrets([])`) and `restart()` it
before suspending. Removing them is not enough by itself: a Mac whose binding
was removed or renamed while it ran is refused the same way until it has been
restarted, or stopped and started. A 409 with no `reason` is unclassified. An
`UnavailableError` (503) can mean the host does not have the disk space to save
this computer's memory right now. On a macOS computer that is a 507 instead, an
`APIError` with `err.code === "insufficient_storage"`: nothing was paused or
saved and the computer keeps running. Try again later, or stop the computer,
which ends its session.

`suspendNotStarted(err)` recognises a refusal made before saving began: a 400,
409, 503 or 507 whose body carries `suspend_outcome: "not_started"`. Nothing was
paused or saved, so the suspend may be sent again later. After a 503 or 507 from
a macOS computer send it under a new idempotency key (`suspend()` sends a fresh
one unless you pass your own), since the same key answers
`idempotency_outcome_unknown`; after any other such refusal the same key works.
A refusal **without** the field may already have saved the session, whatever its
status: call `c.refresh()` before any other lifecycle call, because `stop()`
discards a saved session.

```ts
try {
  await c.suspend();
} catch (err) {
  if (suspendNotStarted(err)) { /* nothing was saved: try again later (on a Mac, under a new key) */ }
  else { await c.refresh(); /* read c.isSuspended before stop() or restart() */ }
}
```

`suspend()` answers once the memory is on disk, which is usually seconds but can
be minutes for a computer with a lot of memory, a busy disk or a macOS computer,
so it waits at least 1,880 seconds rather than the default 60. Your runtime can
give up first: Node's built-in fetch waits 300 seconds for response headers.
Giving up does not cancel the suspend, which may still be running or may have
finished: after a `ConnectionInterruptedError`, call `c.refresh()` before
`stop()` or `restart()`.

`await c.start({ resumeOnly: true })` resumes only if a saved session still
exists. If the computer is stopped without one, the request succeeds without
booting it. Success therefore does not guarantee a running computer. The handle
is refreshed when the API returns only an acknowledgement, so inspect `c.status`
before treating it as running. Omitting `resumeOnly` or passing `false` keeps
the normal start behavior.

What to do next depends on what the platform is holding for the computer, and
both waits read the same field to decide. `waitUntilRunning()` and
`waitForGuest()` each refuse a stopped computer the platform reports it is
holding nothing for — which is the ordinary outcome of a no-op — and say to call
`start()`. Where the platform does not report the figure at all, neither refuses:
they wait, and spend the whole timeout. A macOS computer is the exception: it
never reports the figure, and there a `stopped` the wait has just read is refused
without it. So a no-op followed by a wait costs you
an error quickly or a timeout slowly, and neither is a substitute for reading
`c.status` — or `c.runningRamMb`, which is the figure they are reading. When the
intent was to boot the computer, call ordinary `start()`.

A computer can arrive here without anyone asking: its host may suspend one nobody
has used for the host's idle window. That window is set per host (30 minutes by
default) and can be off, so do not count on it: set `idleSuspendMin`, or suspend
or stop the computer when you are done. Input, exec and file transfers resume it
automatically. **Screenshots deliberately do not
count as use and do not resume it**, so a loop that only polls the screen can be
suspended out from under itself.

```ts
await c.update({ idleSuspendMin: 120 });      // or null to follow the host
```

`idleSuspendMin` is at most 10080 minutes (a week); more, or a negative number,
is refused. `0` means never suspend — no idle suspend and no eviction under
memory pressure — and how many computers may be pinned that way is capped by
the plan (Studio 1, Swarm 4, none on any other plan): one past the cap is a
`PlanLimitError`. A computer kept awake only by background commands for more than
an hour uses one of the same slots, after the pinned ones.
`idleSuspendMin` travels alone: beside any other field, a new name or size included,
`update()` refuses it before any request.

### An end time

A computer can be given an end time: when it comes, its host stops the
computer, as though `stop()` were called. The disk is kept, so it can be
started again; the end time happens once and is then cleared.

```ts
const c = await client.computers.create({ template: 'base', endsInHours: 4 });
console.log(c.endsAt);                                   // RFC 3339, UTC
await c.update({ endsAt: new Date(Date.now() + 86_400_000) }); // move it
await c.update({ endsAt: null });                         // clear it
```

`endsAt` is an RFC 3339 time or a `Date`; `endsInHours` is hours from now,
fractions allowed. Give one or the other, not both. At create the time must be
at least 10 minutes and at most 366 days ahead; on `update()` it only has to be
in the future, and it travels alone, as an egress proxy does: beside any other
field it is refused before any request. A host that cannot keep end times
answers `409` with reason `unsupported`. `c.endsAt` is `undefined` when the
computer has none. An answer that does not carry the end time asked for (to the
second, or within a minute for `endsInHours`), or still carries one that was
cleared, is a `MandalaError` naming the computer;
the computer is left as it is, so stop it yourself or set the end time again.
`launch()` with an end time never starts a stopped or suspended computer
itself, since its end time may have passed (a launch resent under its key
replays a create that may be hours old): it throws naming the computer, and
`computer.start()` is yours to call. So `start: false` with an end time is
refused by `launch()`; use `create()`. `endsInHours` is checked against the
platform's clock (the answer's `Date` header). An answer replayed under an
idempotency key was worked out by an earlier call, so its time in hours is
checked only for being present, readable and no later than asked: **its lower
bound is unconfirmed**, and a replayed computer may end earlier than this
call's hours would say. Read `c.endsAt` if that matters. An absolute `endsAt`
is checked exactly, replayed or not.
In `ephemeral()`, with or without a block, a computer whose end time was not
applied is deleted before the error is thrown.

### A proxy for the browsers

`browserProxy` sends a Linux computer's browsers — Chromium, Chrome and Firefox —
through a proxy, as a locked policy each reads when it starts. Nothing else on
the computer uses it: `exec`, a terminal and every other program reach the
network directly. Set it at create or with `update()`, where it travels alone,
replaces the setting whole, and `null` removes it. Which proxies are accepted is
the platform's rule; a value it refuses is a `400` whose message says why. As
with the egress proxy below, a `credentialsSecretId` belongs to its `server`:
when the server changes, leave it out or name the new server's secret.

A template you published may carry a default proxy (`spec.browser_proxy`). A
create from it that leaves `browserProxy` out inherits that proxy: a cold boot,
answered `409` with reason `unsupported` by a host that cannot launch one.
`browserProxy: null` on create makes the computer with no proxy at all
(`mandala computers create --no-browser-proxy`).

```ts
const c = await client.computers.launch({
  template: 'base',
  browserProxy: { server: 'http://proxy.example.com:3128', bypass: ['<local>', '*.internal'] },
});                                    // launch waits for the guest to have it

await c.update({ browserProxy: { server: 'socks5://127.0.0.1:1080' } });
await c.waitForBrowserProxy();         // before starting a browser that must use it
c.browserProxy;                        // { server: 'socks5://127.0.0.1:1080' }
await c.update({ browserProxy: null }); // browsers go out directly again
```

A running computer has a change within seconds; `browserProxyPending` is true
until it does, and `waitForBrowserProxy()` waits on it. A stopped or suspended
computer is given the setting as it starts. A browser already running when the
setting changes applies it at its next start.

### A proxy for all outbound traffic

`egressProxy` sends ALL of a computer's outbound TCP through a proxy — `exec`,
terminals, package managers and browsers alike. It is taken on the computer's
host, so nothing inside the computer is configured and nothing there can opt
out; `browserProxy`, by contrast, covers only the browsers. The server is
`http://host:port` (a proxy that takes `CONNECT`), `https://host:port` (the
same, spoken to over TLS) or `socks5://host:port`, with an explicit port and no
username or password in it. There is no bypass list.

```ts
const c = await client.computers.create({
  template: 'base',
  egressProxy: {
    server: 'https://proxy.example.com:3128',
    credentialsSecretId: 'csec-0123456789abcdef', // a secret holding user:password
  },
});

c.egressProxy;          // { server: 'https://proxy.example.com:3128', credentialsSecretId: 'csec-…' }
c.egressProxyPending;   // true until the host holds the credentials
c.egressProxyLastError; // { reason, at, count } while proxied connections are failing
await c.update({ egressProxy: { server: 'socks5://proxy.example.com:1080' } }); // no credentials now
await c.update({ egressProxy: null }); // traffic goes out directly again
```

What to expect once it is set:

- **It fails closed.** When the proxy is down or refuses, or its credentials
  have not reached the host yet, the connection fails; nothing is sent
  directly.
- **UDP to the internet and ICMP are dropped.** QUIC falls back to TCP; NTP
  and other UDP stop working.
- **DNS lookups are not proxied.** They still go to the platform's resolver.
- **Open connections are closed when the setting changes**, and when the
  computer stops.
- **A create carrying one is never answered from the warm pool**, and a clone
  does not inherit it. `launch()` waits for a create naming credentials until
  the host holds them; `c.waitForEgressProxy()` does the same after a change.

`credentialsSecretId` names a secret in your store (in the computer's
workspace, or account-wide) whose value is `user:password`. The secret is NOT
bound to the computer and the computer never receives it: the computer's host
holds the value and signs in to the proxy for it. With `http://` and
`socks5://` the credentials cross the network to the proxy in clear text, so
prefer `https://` when naming them. A secret that is not there, or does not
hold `user:password`, is refused with a `400`. Replacing the secret's value
reaches the host within seconds, for connections opened after it. While a
running computer's host does not hold the value yet — just after a create or a
change, after the host restarts, or once the secret is deleted —
`egressProxyPending` is true and every connection is closed; it usually clears
within seconds, but after a delete only once the proxy is saved naming a secret
that exists.

Inside the computer a connection the proxy path refused reads as the
destination closing it at once, so `egressProxyLastError` is where to look: its
`reason` is one of `credentials_refused`, `credentials_required`,
`credentials_unusable`, `proxy_refused`, `dns`, `proxy_unreachable`,
`refused_address`, `tls`, `proxy_error`, `budget_full` or `port_blocked` (an open
set), with when the last one failed and how many have failed since one last
opened. It is `undefined` while connections are not failing, and goes when one
next opens, when the setting changes, and when the computer stops.

In `update()` the setting travels alone (anything beside it is a
`ValidationError` before a request is sent) and replaces the setting whole, so
a `credentialsSecretId` left out is removed: spread `c.egressProxy` to keep
it, but only with the same `server`. The credentials are sent to whatever
server the setting names, so when the server changes, leave
`credentialsSecretId` out or name the new server's secret; spreading the old
setting with a new `server` hands the old proxy's username and password to the
new one. A value the platform refuses is a `400` whose message says why. A host
that cannot take the setting yet answers `409` with reason `unsupported` — as
does one that cannot take an `https://` proxy or credentials yet — and one
that cannot put it into effect now answers `503`, with nothing changed unless
its message says the new setting was stored. A change answered with another
`5xx`, or not answered at all, may or may not have taken effect: read the
computer, and if it names credentials and `egressProxyPending` stays true,
send the setting again.

### Growing past the host

A resize is refused when the size asks for more RAM than the host the computer
happens to be on can run. That refusal is an offer rather than an ending: another
host in the same region may be able to run it, and the computer can be moved
there.

```ts
try {
  await c.update({ ramMb: 32768 });
} catch (err) {
  if (err instanceof MoveRequiredError && err.movePossible) {
    const move = await c.relocate({ ramMb: 32768 });  // 202 — the copy runs behind it
    const outcome = await c.waitForMove(move);        // anchored to THAT move
    if (outcome.state !== 'done') console.log(outcome.state, outcome.detail);
  } else throw err;
}
```

**It is a separate call on purpose.** `relocate()` copies the computer's disk to
different hardware. A resize that did that without being asked is exactly what
neither this SDK nor the platform will do, so there is no option on `update()`
that quietly relocates a machine.

**The computer must be stopped**, and suspended is not stopped here — unlike a
resize, which accepts it. A saved desktop only loads on the host that wrote it,
so it cannot travel: resume and stop the computer, or discard the session, first.
Leave it stopped until the move ends, so call `waitForMove()` before `start()`: if
the computer is started before the disk copy begins, the move ends `failed` with
nothing moved. Stop it and call `relocate()` again.

**`waitForMove()` takes the move `relocate()` returned**, and that argument is
required. A `Move` carries no id, so its `startedAt` — or an RFC3339 `startedAt`
a restarted process persisted — is what says which move a wait is watching, and
a row of this computer's is that move exactly when its `startedAt` is the same
string. Equality and not a window: the platform keys its moves table by computer
id and writes a move with `INSERT OR REPLACE`, so at most one row is ever this
computer's, and the stamp on it is the same stored string the 202 handed back.
There is nothing to choose between and no second clock to be off by. A persisted
anchor must therefore be that value verbatim, not the same instant re-formatted.

The day of finished moves the listing keeps is real, but it is a fact about the
ACCOUNT and not about one computer, so it is not what the anchor guards against.
What it guards against is the other half of `INSERT OR REPLACE`: a second
relocate on this same computer overwrites this move's row while the wait is
running, and without an anchor the wait would report the new move's outcome as
this one's. When that happens the wait fails at once with a `MandalaError`
naming both stamps — the replacement does not un-happen, so there is nothing to
wait out.

A listing with **no** row for this computer ends the wait the same way, on the
first poll. The row is written inside the transaction that precedes the 202 and
the 202 is a read-back of it, so by the time you hold a move to wait on the row
exists: absence is not a listing catching up, it is a row that has left, which
happens when the computer is deleted and when a finished move is dismissed. The
one exception is a listing this client could not read whole — a row it could not
decode might be this very move, so nothing is claimed and the deadline is what
ends the wait.

**`waitForMove()` does not throw for a move that ended badly**, because the ways
it can end are not one thing:

| `state` | what happened |
|---|---|
| `done` | on the new host, at the new size |
| `moved` | on the new host, at its **old** size — the move landed and the resize did not. An ordinary `update()` finishes it where it now is |
| `failed` | nothing happened; the computer is where it was, untouched |
| `lost` | we stopped watching. It may well have completed — read the computer |

`moved` is the one to read carefully: the computer really has changed hardware,
so treating it as "the move failed" sends you looking for a machine that is no
longer where it was.

One move runs per account at a time. `client.moves.list()` is the account-wide
view — where a move you did not start is found, and how a "another computer on
this account is being moved right now" refusal gets a name.

```ts
for (const m of await client.moves.list()) {
  console.log(m.computerId, m.state, m.live ? 'running' : m.finishedAt);
}
```

The target is ours to choose and is never in the request: you are told a host in
this region, not which one.

### Showing somebody the desktop

Every response that *is* one computer carries the connect surface, so putting a
live desktop in your own page is not a second call:

```ts
const c = await client.computers.get(id);
const vnc = c.vnc;
if (vnc) {
  res.send(`<iframe src="${vnc.embedUrl}" width="1280" height="800"></iframe>`);
}
```

Two credentials, and the difference is enforced by the platform rather than by
the client asking politely:

| | what it grants |
|---|---|
| `vnc.url` / `vnc.token` | full control — keyboard and pointer, and the clipboard where `vnc.clipboard` says the bridge was provisioned; see below. Root-equivalent on that machine. |
| `vnc.viewUrl` / `vnc.viewToken` | watch only. The platform *drops input* on this socket, so a patched client still cannot type — and takes the clipboard capability out of the connection as it is negotiated, so what the person at the desktop copies does not come back over it either. |
| `vnc.embedUrl` | the hosted viewer, watch-only, for an `<iframe>`. The credential is in the URL fragment, which browsers never send to a server — so it stays out of access logs and out of `Referer`. |
| `vnc.terminalUrl` | an interactive PTY in the guest, on the *controlling* credential. `''` on Windows; present but refused on a computer that has not been cold-booted since terminals shipped. |
| `vnc.eventsUrl` | the event stream — what this computer *does*, pushed rather than polled for, on the *controlling* credential. `''` on Windows, on macOS, and for a viewer (because a window title is content). See [Events](#events); `events()` reads it for you. |

**The number of desktops open at once is limited.** At most 16 desktop
connections can be open to one computer, and at most 12 of them may be
watch-only (`vnc.viewUrl`, or an open `vnc.embedUrl` viewer) or through a share
link, so an embed with more viewers than that turns the rest away. Across all of
one account's computers on the same server the limits are 48 and 40, and a busy
server can allow fewer. They count against the account that owns the computer,
whoever is connected. A connection past a limit is refused with a `409` on the
websocket upgrade, with no `reason`: retrying does not help until an open
connection closes. These limits do not apply to a macOS computer.

Neither credential is your API key, which is every computer on the account,
forever.
Neither expires on a timer, but both are reissued. On one computer, a restart or
a move to another workspace reissues both (a stop followed by a start does not).
On every computer of the account, both are reissued when anyone is removed from
the account, someone is lowered to viewer, the account or someone on it is
suspended, a credential is revoked as leaked, required two-factor authentication
is turned on (`account.updatePolicy({ requireMfa: true })`) while anyone on the
account has none, or someone on an account that requires it turns theirs off or
has it removed. Losing seats reissues both when a member or owner loses a seat,
and only `vnc.viewToken` when only viewers do. After a reissue the old
credential is refused for new connections, and the computer's open desktop,
terminal and event sockets are closed. So a published `embedUrl` can stop
working when someone's access to the account changes or two-factor
authentication becomes required, even though no computer restarted: read the
computer again (`refresh()` or `computers.get(id)`) rather than cache the URL or
the tokens.

**`vnc.subprotocolAuth` says the credential can stay out of the URL.** Each
socket's credential has a field of its own: `vnc.token` for `url`,
`terminalUrl` and `eventsUrl`, and `vnc.viewToken` for `viewUrl`. The socket
URLs also carry it today, in a `token` query parameter; do not read it from
there, because the URLs are not promised to keep carrying it. That form is
deprecated as of 2026-12-12 and stops working on 2027-01-11: from that date a
socket that presents its credential only as `?token=` is refused with the
`401` a missing credential gets. Where `subprotocolAuth` is true, the
computer's sockets also accept it in the handshake instead: open the URL with
any `token` removed (keep every other parameter) and offer two subprotocols,
the socket's own — `binary` for `url` and `viewUrl`, `mandala.v1` for
`terminalUrl` and `eventsUrl` — and `mandala.auth.` followed by the credential
from its field as base64url without padding:

```ts
const b64url = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// Drop the token segment only; the rest of the query stays byte for byte
// (`URLSearchParams` would re-encode it).
const withoutToken = (url: string) => {
  const q = url.indexOf('?');
  if (q === -1) return url;
  const rest = url.slice(q + 1).split('&').filter((p) => p.split('=')[0] !== 'token');
  return rest.length ? `${url.slice(0, q)}?${rest.join('&')}` : url.slice(0, q);
};
const ws = vnc.subprotocolAuth
  ? new WebSocket(withoutToken(vnc.url), ['binary', `mandala.auth.${b64url(vnc.token)}`])
  : new WebSocket(vnc.url);
```

The server answers with the socket's own protocol and never echoes the
credential. Where the field is false, the URL as it is is the only form that
computer takes (offering a subprotocol nobody answers fails the handshake), and
it is refused from 2027-01-11 like any other `?token=` socket: check before
then that the computers you use report `subprotocolAuth` true. `events()` and
`mandala terminal` make this choice for you, with the credential from its
field.

**`vnc.clipboard` says whether the clipboard crosses this socket**, so it is
read rather than worked out. It is true where the platform provisioned both
halves it controls: the vdagent channel QEMU was given at the computer's last
cold boot, and an original image verified to ship `spice-vdagent`. It is always
false on the watch-only credential, where the daemon takes the capability out of
the connection as it is negotiated — there it is about the credential rather
than about the computer.

A **provisioning** signal, not a live check. Somebody with root in the guest can
install, remove, disable or stop the agent afterwards and this does not move, so
treat it as stale after anything that modified the guest.

`true` means the transport is open, which is not the same as a copy or a paste
succeeding. The first paste of a session is often dropped, because the guest
*pulls* the text and vdagent may not own the selection yet, and a browser will
not hand over the guest's clipboard without focus and permission. A client also
has to negotiate the extended-clipboard pseudo-encoding — that is QEMU's only
door to the guest's clipboard, so an RFB client of your own that does not offer
it receives nothing however the guest is configured.

`false` means a paste reaches QEMU and stops, silently, and what to do about it
depends on which half is missing. The **channel** is hardware and comes from a
*cold* start: stop the computer and start it again, or start one that is already
stopped. Restarting a *running* computer does not do it — that resets the guest
rather than rebuilding the machine QEMU was given — and a computer back from a
suspend or a snapshot keeps whatever the capture had, so it can lose the channel
and need a stop and a start to get it back. The **agent** comes from the image
the computer was created from, which nothing moves it off: installing the
package yourself can make the bridge work but does not change this field, an
unverified image reads false even where the agent is present, and Windows guests
never have it whatever the hardware says. Keep the route below whichever you
get.

[`clipboard()` and `setClipboard()`](#clipboard) are the route to build on — the
reliable one, not merely the fallback — because they need nothing of the
*hardware*: no cold boot, no permission from a browser. They ask one thing of
the image (its desktop's clipboard tool: `xclip` on X11, `wl-clipboard` on
Wayland) and say so in the answer when it is missing, which is one condition
stated instead of two inferred. Where
the socket *does* carry the clipboard the two do not fight over it: those
methods write the same X `CLIPBOARD` selection the agent then offers onward.

`vnc` is `undefined` on a computer that came from `list()` — a desktop credential
in every list response is a credential in every log line that ever captured one.
`(await c.refresh()).vnc` is how a listed computer gets one. It is also
`undefined` when the platform could not reach the host, because a URL built over
a missing credential is indistinguishable from a working one and answers 401
forever. And it is `undefined` on a *replayed* answer: a create, clone, update or
rename resent under the same `idempotencyKey` gets the first call's answer back
(`Idempotent-Replayed: true`) with its desktop credentials stripped, so
`refresh()` there too.

### Public URLs

Serve a port inside the computer on the internet, at
`https://<label>.<base_domain>`, on port 443 with no port in the address. The
base domain is the platform's (`mandala.dev`, for example): read it from
`publicUrls()`'s `baseDomain`, or use each URL's own `url` and `hostname`,
rather than writing a domain in. The app must listen on `0.0.0.0`, not
`127.0.0.1`:

```ts
await c.execBackground('python3 -m http.server 3000');
const site = await c.createPublicUrl({ port: 3000 });
console.log(site.url); // https://brave-otter-3f2a.mandala.dev
```

| | who may open it |
|---|---|
| `access: 'public'` | anyone with the link; default on paid plans |
| `access: 'private'` | an account API key with no expiry as `Authorization: Bearer` (a workspace-scoped key only on that workspace's computers, a computer-limited key only on those; a key that expires never opens one), or browser sign-in through the dashboard's Open button; default on trials |

Trials cannot request public access (`402 PUBLIC_ACCESS_REQUIRES_PLAN`); use
private access or choose a paid plan. A workspace-scoped API key must match the
computer's workspace. Anything else, a guest token included, gets an empty 401.
The key never reaches the app. Creating or changing a public URL with a key
that expires is refused with a 403 (`PermissionDeniedError`), since the URL
would outlive the key.

Pass a `label` to choose the name (3 to 40 letters, digits and hyphens; the
platform refuses names that are taken, reserved, or read as its own or another
company's address). `updatePublicUrl(id, { port, access })` points one at
another port or changes who may open it, and `deletePublicUrl(id)` removes it
at once; the app keeps running. A deleted URL's label stays with the account:
no other account can ever take it, and the account may use it again unless the
platform has blocked it. `publicUrls()` lists them, with `enabled` and a
`reason` where they cannot answer (the feature is off here, the plan has none,
or the computer runs macOS, where creating or updating one is a permanent 409
`unsupported_on_macos`) and the plan's `limit` per computer. A URL whose `access` is neither
`public` nor `private` fails the listing with a `MandalaError` rather than
being shown: who may open a URL is the one thing this client will not guess,
so a newer platform's access mode needs a newer client.

A URL serves a running computer. While the computer is stopped or suspended it
answers `503`, and traffic never starts or resumes it; a port nothing listens on
is a `503` too. The app has 100 seconds to start answering, and any request still
open after five minutes is ended, WebSockets and event streams included, so
clients must reconnect. For an account created in the last 14 days, a browser
sees a warning page first; an agent driving a browser skips it by sending the
request header `mandala-skip-warning` with any value. The API reference lists the
size, concurrency and rate limits.

From the CLI:

```sh
mandala computers urls create my-computer --port 3000 --access private
mandala computers urls list my-computer
mandala computers urls update my-computer brave-otter-3f2a --port 8000
mandala computers urls rm my-computer brave-otter-3f2a
```

The computer is a name or an id. An id (`vm-` and twelve hex characters) is
used as given, with no lookup; a name is looked up and refused when the listing
is incomplete or two computers share it, so pass the id then. A URL is named by
its id, label, hostname or address, found in the computer's list; a reference
that matches two (one URL's id and another's label) is refused, and the
hostname names exactly one. `--id` on `update` and `rm` sends the URL id without
the lookup, for when the list cannot be read (a workspace move that has not
settled still takes a delete).

`client.publicUrls` has the same four calls by the computer's id, for when you
have the id and no handle: `client.publicUrls.delete(computerId, urlId)`. They
are answered by the control plane, so they work while the computer's host is
down, and on a lost computer whose labels you want back.

### Credential gateway

Let a computer call an HTTPS API with a secret it never holds. A binding names
a secret from the account's store, one upstream origin, a path prefix and the
methods allowed; the platform sends the secret's latest value upstream as
`Authorization: Bearer <secret>` (or, with `authHeader: 'x-api-key'`, as
`x-api-key: <secret>`), over verified TLS, and nothing of it is delivered to
the computer. The secret's value must be printable ASCII with no spaces or line
breaks, except one line break at the very end (`\n` or `\r\n`), which is
allowed and not sent upstream, so a value stored with `--keep-newline` or
pasted with a final newline works. Any other value is refused with a 400 when
the binding is created. A later replace with such a value is not refused,
and every call through the gateway then answers 503 until it is replaced again;
the binding does not need remaking. Inside the computer, call the binding's `baseUrl` followed by the
provider's path, with the placeholder as the API key, sent as
`Authorization: Bearer <placeholder>` or `x-api-key: <placeholder>`:

```ts
const gw = await c.createCredentialGatewayBinding({
  secretId: s.id,                     // a secret in the computer's workspace or the account's scope
  origin: 'https://api.github.com',   // https, no path or port
  pathPrefix: '/repos/acme/app',      // matched at segment boundaries; '/' allows every path
  methods: ['GET'],
});
await c.exec(
  `curl -s -H 'Authorization: Bearer ${gw.placeholder}' ${gw.baseUrl}/repos/acme/app/issues`,
);
```

Owners only, on an active paid plan, trial or pay as you go. A computer has at
most eight bindings, and a binding never changes:
`deleteCredentialGatewayBinding(id)` and make another.
`credentialGatewayBindings()` lists them, oldest first, with secret ids,
`authHeader`, but never values. Only plain HTTP clients are supported (no
redirects or WebSocket upgrades). Answers stream as the provider sends them,
server-sent events included; a request is limited to 7 MiB, an answer to 64 MiB
and a call to 10 minutes. At most four calls run at once per computer and per
account, and an account may make 120 a minute, at most 60 of them from computers
on one host; past any of these the computer gets a `429` with no `Retry-After`,
so back off and retry. Once the provider has started answering, two minutes
without a byte ends the call. A failed call may still have reached the provider,
so check before retrying. Clones do not inherit bindings, and moving the
computer to another workspace or owner removes them. Guest code can make any
call a binding allows, so give it a narrowly scoped provider key. Origins, path
prefixes and methods are checked here before anything is sent; whether a host is
public is the platform's to answer.

A model key works the same way. Anthropic's API takes its key in `x-api-key`,
so an Anthropic key binding uses `authHeader: 'x-api-key'`; Claude Code (or an
Anthropic SDK) inside the computer then uses the binding with
`ANTHROPIC_BASE_URL=<baseUrl>` and `ANTHROPIC_API_KEY=mandala-placeholder`:

```ts
const claude = await c.createCredentialGatewayBinding({
  secretId: anthropicKey.id,
  origin: 'https://api.anthropic.com',
  pathPrefix: '/v1',
  methods: ['POST'],
  authHeader: 'x-api-key',
});
await c.exec(
  `ANTHROPIC_BASE_URL=${claude.baseUrl} ANTHROPIC_API_KEY=${claude.placeholder} claude -p 'hello'`,
);
```

A platform that does not report `auth_header` reads `'authorization'`. A host
that cannot send `x-api-key` yet refuses the binding with a `409`.

From the CLI:

```sh
mandala computers gateway create my-computer --secret-id csec-0123456789abcdef \
  --origin https://api.github.com --path-prefix /repos/acme/app --method GET
mandala computers gateway create my-computer --secret-id csec-fedcba9876543210 \
  --origin https://api.anthropic.com --path-prefix /v1 --method POST --auth-header x-api-key
mandala computers gateway list my-computer
mandala computers gateway rm my-computer cgw-0123456789abcdef01234567
```

`client.credentialGateway` has the same three calls by the computer's id:
`client.credentialGateway.delete(computerId, bindingId)`.

### Guest tokens

A program running on a computer can call this API without an API key on its
disk. From inside the computer, `GET` the setting's `tokenUrl` with the header
`Mandala-Metadata: true`; the answer is a bearer token that works for one hour,
reaches only that computer, and acts with no more than the member role. Fetch a
new one before it expires. A copy taken off the computer still works from
anywhere until then, so treat it as a credential.

Guest tokens do not work on a macOS computer: nothing answers the token address
there and a connection to it times out. The setting still reads for one,
`enabled: true` by default with the same `tokenUrl`, and can be changed, but it
has no effect. Give a program on a Mac an API key limited to that computer
(`computerIds`) instead.

If a call with the token fails with `AuthenticationError` (`reason`
`'revoked'`, error `invalid or expired guest token`), the token is no longer
live. Fetch it again with both `Mandala-Metadata: true` and
`Mandala-Metadata-Refresh: true`. Without the second header, the computer may
hand back the same dead token for a few minutes. A computer keeps at most 16
unexpired tokens and drops the oldest when a new one is issued, so forcing
refreshes can end a token another program on the computer still holds. Refresh
only after a 401, not on every call.

A guest token makes only the calls a key limited to computers may make on its
one computer, plus listing computers (which shows only that computer) and
`whoami`. Everything else is a 403 (`PermissionDeniedError`, with no `reason`).
On its own computer it still cannot: delete it, update it (`c.update()`,
rename, resize, proxies, end time), clone it, move it, or change its workspace;
replace the secrets bound to it, or create or delete credential-gateway
bindings; start hosted-agent runs, threads or schedules; change this setting.
Like any key that expires, it cannot add SSH keys or create or change public
URLs or webhooks. And it cannot run a command (`exec`), send input (clicks,
keys, typing), write a file or upload one to the computer, open or renew a
browser connection, or change its SSH access. Use an API key for all of these.
It can still read which secrets and gateway bindings the computer has (not
their values) and this setting.

A token ends:

- when it expires, after one hour;
- when this setting is turned off;
- when the computer is deleted, lost, or moved to another workspace or account;
- when anyone on the account is removed, suspended, has their role changed, or
  is held by the account's required two-factor authentication;
- when a leaked credential is revoked with rotation;
- when support access opens, or a control share of the computer is made;
- when an API key or connected app that could reach the computer is revoked,
  or the key expires;
- when an SSH key that could log in to the computer is removed;
- when 16 newer tokens have been issued to the same computer.

After several of these, no new token is issued there for ten minutes.

Guest tokens are on by default (with no effect on a macOS computer). Anyone on
the account can read the setting; only an owner can change it, and turning it off
revokes every token the computer holds at once:

```ts
const setting = await c.guestTokenSetting(); // { enabled, activeTokens, tokenUrl }
const change = await c.setGuestTokenEnabled(false); // revokes them all
console.log(`revoked ${change.revoked} guest tokens`);
await c.setGuestTokenEnabled(true); // programs on it may fetch tokens again
```

From the command line, `mandala computers guest-token dev` prints the setting
(`--json` for the object), and `mandala computers guest-token dev off` (or
`on`) changes it, saying how many tokens turning it off revoked.

### Readiness

```ts
await c.waitUntilBuilt();      // a clone's disk has finished copying (or a Mac has finished booting)
await c.waitUntilRunning();    // the VM is up — the guest OS is still booting
await c.waitForGuest();        // something inside the guest answers
```

`waitForGuest` is the one you usually want before `exec`, files, windows, or
expecting a screenshot to show a desktop rather than a boot screen. It probes
with `exit 0`, a builtin of both bash and cmd.exe, so it works on either OS.

For the *desktop* rather than the guest agent, `await c.waitFor('computer.ready')`
is the machine telling you — see [Events](#events). It costs one socket instead
of a screenshot every second, and it returns at once on a desktop that is
already up. It is for Linux computers only: Windows and macOS have no event
stream, so use `waitForGuest` there.

These throw rather than waiting out the timeout for a state that will not
resolve on its own. A failed build stops all three. A suspended session stops
`waitUntilRunning`, which is the wait it will never resolve for — `waitForGuest`
runs a command in the guest, and a command *resumes* a suspended computer, so it
waits through the resume and returns when the guest answers.

`waitUntilRunning` waits up to 120,000 ms by default and `waitForGuest` up to
180,000 ms; on a macOS computer both default to 300,000 ms, because a Mac can
take about five minutes to boot. A macOS computer reads `building` while it
boots. If it then reads `stopped` (or `suspended`, on a resume), its boot failed,
or nothing started it, and both waits throw at once.

### Computers that are still being built

A clone returns before its disk exists, because copying one can run for minutes:

```ts
const copy = await c.clone('experiment');
console.log(copy.isBuilding);                 // true
await copy.waitUntilBuilt();                  // default timeout is 15 minutes
await copy.start();
```

Until a clone's disk lands there is nothing to boot, and starting, stopping,
snapshotting or cloning it throws `ConflictError`. If the copy dies,
`buildFailed` is true and `buildError` says why — nothing will fix it on its own.

A clone keeps the source's size but not its other settings, whether it is made
with `c.clone()` or `client.snapshots.clone()`: the idle window (a never-suspend
`0` included), the snapshot schedule, the end time, the browser proxy and the
egress proxy are all unset on it. It has no secrets bound either, except a memory
snapshot's clone made with `inheritSecrets: true`. Set each one again, one
`update()` per setting (and `setSchedule()` for the schedule): until then the
clone's traffic is not proxied, its host may suspend it when idle, and no
automatic snapshots are taken of it.

A macOS computer also reads `building` (and `isBuilding` is true) while it boots,
because its create, start and restart return once the boot has begun. Poll it, or
call `waitUntilBuilt()`, while it reads `building`, allowing about five minutes.
`running` normally means it booted; `stopped`, or `suspended` when it was
resuming a session, means the boot failed, and that read does not say why. A
failed boot can also stay `running`, so confirm with a short `exec` before relying
on it. `start({ resumeOnly: true })` on a suspended Mac is the exception: it waits
for the desktop, and is a `ConflictError` if it does not come up.

### Operations

Every accepted create, clone, start, stop, suspend, restart, snapshot restore,
resize, move and delete records a **lifecycle operation**, and its answer
carries the id: `computer.operationId` after a create, a clone or any of those
calls on the handle, `(await client.snapshots.restore(id)).operationId`,
`move.operationId` on what `relocate` accepted, and
`(await c.delete({ detailed: true })).operationId`. It is `undefined` where the
platform could not record one; the call happened either way.

```ts
const copy = await c.clone('experiment');
if (copy.operationId) {
  const op = await client.operations.wait(copy.operationId); // 'succeeded', or throws
  console.log(op.kind, op.finishedAt);
}
```

`wait` resolves on `succeeded` and throws `OperationFailedError` on `failed`,
with the platform's `code` (`start_failed`, `build_failed`, `computer_gone`,
`move_failed`, `resize_not_applied`, `restore_failed`, `lost`, and more may be
added) and its sentence as `detail`. For a create or clone, `lost` does not
prove nothing was made: read the operation again or list computers before
creating another. `resize_not_applied` is a move that landed at the old size:
the computer has moved, and a plain `update` finishes the resize.

**`succeeded` is not a booted desktop.** It means the platform finished its step
— a started guest, a copied disk, a landed move. Most operations are already
`succeeded` when their call returns; a clone is `running` until its disk is
copied, a restore accepted before it finished until it ends, and a move until it
lands. A macOS computer's create is `running` while it boots, and then
`succeeded` even if the boot failed. Use `waitForGuest` to wait for a computer
that answers (`waitFor('computer.ready')` is for Linux computers only, since
Windows and macOS have no event stream); see [Readiness](#readiness).

`client.operations.get(id)` reads one, and `client.operations.list({ computerId,
idempotencyKey, limit, cursor })` pages through them newest first — pass
`nextCursor` back as `cursor`. An API key confined to a workspace sees only its
computers' operations, and anything else is a `NotFoundError`. The same calls
made from the dashboard are recorded and listed too, on the same terms, except a
move. Keys are kept per credential scope, so
`list({ idempotencyKey })` finds only operations reserved by a credential of the
same scope: the same key used by another workspace's credential, or by an
account-wide one, is a different key.

**Every lifecycle call sends an `Idempotency-Key`** — create, clone, start,
stop, suspend, restart, update, rename, relocate, delete and a snapshot's
restore and clone, and the create inside `launch()` and `ephemeral()` — a fresh
one per call unless you pass `{ idempotencyKey }` yourself. The platform records
the call before carrying it out, so if its answer is lost (a timeout, a dropped
connection, a `5xx`) the error carries the key as `err.idempotencyKey`: send the
same call again with it and it is not done twice — you get the first call's
answer, or a `ConflictError` with `err.code === "idempotency_in_progress"` while
it still runs.

A `5xx` depends on whether it names an `operation_id` (`err.operationId`). One
that does is an unknown outcome: the key is spent, and for 24 hours every resend
answers a `ConflictError` with `err.code === "idempotency_outcome_unknown"`, so
read the computer, or its operation, to see whether it took effect —
`client.operations.get(err.operationId)`, or
`client.operations.list({ idempotencyKey })`. One that names none may have been
refused before it was sent anywhere (no host for it, a host too busy to take
it), which releases the key, and a resend is carried out. A `5xx` made in front
of the platform (such as a `504` from a proxy) names none either, and can
arrive while the first call is still running: a resend then answers a
`ConflictError` with `err.code === "idempotency_in_progress"`, and once that
call ends, its own answer. Whichever it was, sending the same call again under
the same key is safe after any `5xx`. Keys last 24 hours, and a key sent with a
different request is refused with a `422`.

An error `launch()` throws after its create returned (its message starts
`launch of <id> failed:`) that carries an `err.idempotencyKey` — a dropped
connection, a `5xx` or an unsettled `409` — is the exception to all of that.
That key is the key of launch's create, which succeeded, even when the stage
that failed was the start launch made afterwards. It is for resending
`launch()`: the create is replayed (the same computer, never a second) and the
rest runs again. A replayed create answer is the first attempt's, so launch
reads the computer afresh before acting on it: a start that attempt reported
failed is sent again rather than thrown again, and a computer stopped or
suspended since is started. One without a key — a start refused with a `4xx`
such as `402` or `409`, or a wait that timed out — still means the computer
`<id>` exists: use it (`client.computers.get(id)`), or resend `launch()` with
the key you passed yourself, never with the absent `err.idempotencyKey`, which
would make a second computer. It does not find the failed stage —
`client.operations.list({ idempotencyKey })` with it finds the create's
operation, which says nothing about the start. When the error names an
`operationId`, that is the failed stage's own operation: read it with
`client.operations.get(err.operationId)`. An error from launch's create itself
carries no such prefix and follows the ordinary rules above: after a dropped
connection a resend replays, and after a `5xx` naming an `operation_id` the key
is spent, so read `client.operations.list({ idempotencyKey })` or
`client.operations.get(err.operationId)`.

A replayed answer — the first call's, sent back with `Idempotent-Replayed:
true` — is stored without the desktop credentials the original carried. A
computer returned by a replayed create, clone, update or rename therefore has
no `vnc`; `await c.refresh()` fetches it. A keyed create or clone whose first
answer was lost, or too large to keep, is replayed as the call's operation
(`{ operation_id, operation }`) rather than as the computer: `create()`,
`ephemeral()`, `snapshots.clone()` and a computer's own `clone()` then read the
computer the operation names and return it, with its `vnc`. One whose operation names no computer is a
`MandalaError` naming the operation: read it with `client.operations.get()`.

Every `APIError` carries the platform's machine-readable `code` (from the
body's `code`, e.g. `idempotency_in_progress`) and, where the answer named one,
the `operationId` of the lifecycle operation it is about; both are `undefined`
when the platform sent none. A keyed create or clone refused as
`idempotency_in_progress` also carries `err.computerId` once its host has listed
the computer the call made: read that computer rather than creating another.

### Snapshots

```ts
const snap = await c.snapshot();                    // disk
const live = await c.snapshot({ memory: true, name: 'before-upgrade' });

const forked = await client.snapshots.clone(live.id, 'twin');
await forked.waitUntilBuilt();                      // resumes, does not boot

const fresh = await client.snapshots.clone(live.id, 'fresh', { memory: false });  // disk only: ends its build stopped
await fresh.waitUntilBuilt();
await fresh.start();
```

A memory snapshot of a computer that **held secrets** is resumed only with
`{ inheritSecrets: true }`: the copy holds the same credentials, bound to the same
secrets, and lands in the source's workspace. Without it the clone is built from the disk instead, and
says so: check `computer.memoryDropped` (and `memoryDroppedReason`) before
assuming the session came across. It is the clone's answer, kept on that handle
through `waitUntilBuilt()`; a computer fetched later with `computers.get()` does
not carry it.

Naming one is worth the keystrokes. Snapshots outlive the computers they came
from, so an account's listing fills up with generated names that record only when
each was taken — which is the one thing a restore does not need to know.

**`snapshot()` waits for the capture, and the request does not.** A capture is
minutes, and scales with how much has been written to the disk — longer than any
HTTP request survives, so the platform answers `202` the moment it accepts one
and copies the disk afterwards. What comes back at that point is a placeholder
row in state `capturing`, carrying the id the snapshot will keep. `snapshot()`
polls the snapshot listing for that id and returns when the row stops reading
`capturing`, which is the point the snapshot can be restored, cloned or deleted.
It does not wait for `durable` by name — that is backup replication, it can
happen between two polls, and nothing you can do with a snapshot is gated on it.

Every refusal is still immediate and still the exception it always was: a
`ConflictError` for a capture already running or a disk still being copied, a
`PlanLimitError` for an allowance that will not stretch, a `ConflictError` with
reason `unavailable` (not worth retrying; start the computer first) for a
memory snapshot of a computer that is not running. On a macOS computer, stop it
first: a snapshot there is of the disk only, and a running or suspended one is a
`ConflictError` with code `not_stopped`. Stopping a suspended Mac discards its
saved session; to keep what was open, start it, save your work, then stop it.

And an `UnavailableError` (503) while another manual capture on the account is
being admitted, or when admission could not be confirmed — in which case the
capture may have started. Manual captures on one account are admitted one at a
time, so issue them one after another. After an `UnavailableError`, list the
snapshots and look for a `capturing` row for that computer before retrying.

**Returning is the snapshot being usable, not the computer being free.** The
capture's claim on the *computer* is released only after the snapshot has been
pushed to backup storage — the step that turns `pending` into `durable` — so for
as long as that push runs, a second `c.snapshot()` and a
`c.delete({ deleteSnapshots: true })` are both still `ConflictError`. Restoring,
cloning and deleting the snapshot itself work from `pending`.

Pass `wait: false` to hold the id and poll on your own schedule:

```ts
const held = await c.snapshot({ name: 'before-upgrade', wait: false });
held.capturing;                                     // true — and held.id is final

for (;;) {
  const { items, incomplete } = await client.snapshots.listWithStatus();
  // `raw.id`, not `id`. The decoded field has been through a string coercion,
  // and `String(['snap-1'])` is `'snap-1'` — so matching on it lets a malformed
  // row stand in for your capture and be read as the one that landed.
  const row = items.find((s) => s.raw.id === held.id);
  if (row && !row.capturing) break;                 // landed
  // A row that has gone from a listing read WHOLE is a capture that failed. On
  // a short one it says nothing — the rows nobody could read might have held it.
  // A row whose `id` is a non-string that still coerces (`['snap-1']`, `42`) is
  // the second way to be short: it is kept, so `incomplete` does not count it,
  // and it cannot be matched, so it might be this one. One that coerces to
  // nothing (`null`, absent, `''`) never reaches here at all — `listWithStatus`
  // refuses a snapshot with no id and throws.
  const blind = incomplete !== null || items.some((s) => typeof s.raw.id !== 'string');
  if (!row && !blind) throw new Error('the capture failed: no snapshot and no row');
  await new Promise((r) => setTimeout(r, 5_000));
}
```

That missing row is a capture that failed: it leaves no snapshot and no row, and
the absence is the only thing there is to tell it from one still running — which
is why the loop asks without `allowPartial` and checks `incomplete` before
concluding anything. Without the flag a hypervisor that did not answer arrives as
a 503 rather than as a row that has gone; `incomplete` is what says the rest of
the time whether the answer was one this client could read whole.

`snapshot()`'s two failures read differently for the same reason. A
`TimeoutError` means the *wait* stopped and not the capture — the id is in the
message and the snapshot is still coming. A `MandalaError` saying the capture
failed means the row went and nothing took its place; there is nothing to find
and no storage being held.

```ts
try {
  await c.snapshot({ name: 'before-upgrade', timeoutMs: 600_000 });
} catch (err) {
  if (err instanceof TimeoutError) { /* still capturing; poll for the id it names */ }
}
```

A memory snapshot forks into a copy with the same processes and open windows. A
resumed copy gets its own MAC and address, its name as hostname, a new machine
ID and SSH host keys, and its own desktop password before its network comes up,
so it runs beside its source; if that fails it is left stopped, and starting it
boots its disk fresh.

```ts
await client.snapshots.restore(snap.id);            // back onto its source, waits (macOS: until its boot has started)
await client.snapshots.delete(snap.id);             // waits for the row to go
```

**`delete()` waits too, and what it waits for is the row's absence.** It blocks
for up to **30 minutes** by default, polling at up to 5s — `timeoutMs` and
`pollMs` change both, and `{ wait: false }` opts out entirely. That deadline is
for the case that needs it: a deletion scales with the chain, and a lone snapshot
is seconds even at multi-gigabyte sizes, so
the poll interval ramps from 250ms and the ordinary call returns in about the
time the deletion takes. But a deletion that stalls at the flatten — the one
conflict the platform cannot refuse up front — holds the call for the full half
hour, so `delete()` inside a request handler wants a `timeoutMs` of its own. The
route
answers 202 with the snapshot's row the moment the deletion is accepted, and the
work happens afterwards: flattening every dependent, committing the index, then
walking both the local files and the bucket objects, which scales with the chain
and with what is stored. There is no state that means deleted — `client.snapshots.list()`
no longer carrying the id is the deletion having finished — so that is what the
wait polls for, and it asks with `includeUnfinished` because a row that reached
`deleting` is left out of a bare listing.

That flag is not optional in a loop of your own. Without it, a deletion that
stalled reads as one that finished, and you record a snapshot as gone while it
is still holding objects and still counting against storage.

Every refusal still arrives on the request and still carries the status it did:
404 for no such snapshot, `ConflictError` for a capture reading through it, for a
clone or migration holding it, and for a deletion of the same id already running.
And an `UnavailableError` (503) when a host that holds, or may hold, a copy of the
snapshot does not answer: nothing was deleted, so send it again shortly. Repeating
a snapshot delete is safe. A deletion already running is progress rather than a
fault, and a second `delete()` against a
row whose deletion stalled is accepted again and finishes the job — so a retry is
worth making.

A retry can also land on `NotFoundError`, and after a `TimeoutError` from
`delete()` that is the success arriving as an exception: the platform's own sweep
may have finished the deletion between the wait giving up and you acting on it.
The 404 is the same class a bad id answers, so it is worth reading in context —
the snapshot is gone, not never there.

**The polarity is the opposite of a capture's.** A capture that fails leaves no
row; a deletion that fails leaves one. So a `TimeoutError` here means the row was
still listed, and the message says which of the two that is, because the remedies
differ. Still `deleting` is a deletion still running or stalled; the platform
finishes either itself. Still in its ordinary state is a deletion that stopped at the flatten
having destroyed nothing — the one conflict that arrives after the 202, when a
dependent is itself being deleted — and the sweep never picks those up, so what
finishes it is another `delete()` once that dependent has gone. Deleting a chain
one link at a time, waiting for each row to leave the listing, never meets it.

`{ wait: false }` returns as soon as the 202 lands, for a caller who would rather
poll on their own schedule:

```ts
await client.snapshots.delete(snap.id, { wait: false });

const { items, incomplete } = await client.snapshots.listWithStatus({
  includeUnfinished: true,
});
// Two ways this listing can be short, and absence means nothing under either:
// rows this client could not read at all, which `incomplete` counts, and a row
// whose `id` is a non-string that still coerces, which it does not — that one is
// kept, and cannot be matched, so it might be this snapshot. (An `id` that
// coerces to nothing never gets this far: `listWithStatus` throws on it.)
const blind = incomplete !== null || items.some((s) => typeof s.raw.id !== 'string');
// `raw.id`, not `id`: the decoded field has been through `str()`.
const gone = !blind && !items.some((s) => s.raw.id === snap.id);
```

Taking them on a timer is a property of the computer:

```ts
await c.setSchedule({ enabled: true, hour: 4, tz: 'America/New_York' });
```

`c.schedule()` reads the daily schedule back. `setSchedule` reads the computer
first and keeps each of `hour`, `minute` and `tz` you leave out from its current
schedule (04:00 UTC only when the computer has no schedule; a window disabled at
00:00 UTC is kept like any other), so `setSchedule({ enabled: false })` keeps the
chosen time and `setSchedule({ enabled: true })` restores it. Give all three to
skip the read; without them, a computer whose host does not answer is refused
rather than guessed at. `c.clearSchedule()`
returns the computer to never having had one.

`client.snapshots.list()` is every snapshot on the account;
`{ computerId }` narrows it to one computer's, and `{ includeUnfinished: true }`
adds deletions that began and did not finish — nothing can be restored or
cloned from one, but they still hold storage and still count against storage limits.

The `{ computerId }` filter drops a row whose `computer_id` is not a string,
since a strict comparison is the whole of what keeps another computer's
snapshots out of the answer — and `listWithStatus()` counts that row into
`incomplete`, so a list one row shorter than the estate never comes back
claiming to be whole. That matters most where these listings are usually read:
just before a purge.

A schedule says when they are taken and not how long they survive. That is your
plan's, account-wide, and read-only:

```ts
const r = await client.snapshots.retention();
console.log(`keeps ${r.daily} daily, ${r.weekly} weekly, ${r.monthly} monthly`);
```

What survives is the newest automatic snapshot in each of the last `daily` days
**that have one**, and likewise for ISO weeks and calendar months — periods that
contain a capture, not periods on the calendar, so a computer switched off for a
month still has the history it had. Boundaries are cut in UTC whatever timezone
the schedule runs in. A zero turns that tier off. Only snapshots with `auto` set
are ever aged out, so taking one by hand is how you keep something past the
window. Retention is not the only way one can go: a pay-as-you-go account whose
balance has been used up for 30 days may, after a warning, have its computers
and all their snapshots deleted, these included.

The numbers are your plan's, so they change with it. **Moving to a smaller paid
plan has no grace period:** the smaller window applies at once, and within about
an hour the automatic snapshots outside it are deleted and cannot be recovered,
so take a manual snapshot of anything you need before you switch. When a
subscription lapses and its plan kept more than the last 7 daily automatic
snapshots, its window goes on applying for at least 30 more days, and the
account's owners are emailed the date it ends. After that, an account with no
plan keeps the last 7 daily automatic snapshots, and one that bought a smaller
plan meanwhile keeps what that plan keeps. If that smaller plan lapses too before
the emailed date, the date does not move and no new email is sent, so what it
kept can go less than 30 days after its own lapse. `retention()` does not report
that grace period.

**`restore()` returns once the restore is done.** It asks the platform to answer
as soon as the restore is accepted, and when it does, waits on the restore's
operation: up to **45 minutes** by default, polling every 2s, with `timeoutMs`
and `pollMs` to change both. A failed restore throws `OperationFailedError`
(`restore_failed`, `lost`, ...). Some restores are answered only once they have
finished, and then there is nothing to poll. A disk snapshot restored onto a
Linux computer that holds secrets is one: the request stays open for the whole
restore, which can take minutes, so with the wait on it is given `timeoutMs` as
well. Your runtime may still give up first (Node's built-in fetch waits 300
seconds for response headers), and with `{ wait: false }` the client's own
timeout applies (60 s by default). Either throws `ConnectionInterruptedError`
while the restore carries on: send it again only with
`{ idempotencyKey: err.idempotencyKey }`.

On a macOS computer an accepted restore is always answered without an early
acceptance, once the restored disk is in place and its boot has been started,
not finished. The computer then reads `building`, and the restore's operation
already reads `succeeded`, so neither the return nor the operation proves the
Mac is ready. Poll the computer (`client.computers.get`) while its status is
`building`, allowing about five minutes. `stopped` or `suspended` means the boot
failed. A failed boot can also stay `running`, so check the computer works (for
example a short `exec`) before relying on it, and never poll only until
`running`.

`{ wait: false }`
returns as soon as the platform answers: the ack's `running` is `true` while
the restore is still under way, and `operationId` is what to pass to
`client.operations.wait()`. A second restore of the same computer while one is
running throws `ConflictError`.

Once the platform has accepted a restore, every error from the wait —
`TimeoutError`, `OperationFailedError`, a poll that failed — carries
`err.operationId` (the restore's operation) and `err.idempotencyKey` (the key
the restore was sent with, yours or the generated one). The restore is running
or ran: read the operation, and if you send the restore again, send it with
`{ idempotencyKey: err.idempotencyKey }`, never a new key, which would start a
second restore. An acceptance that names no operation cannot be waited on, so
with `wait` on it throws `AcceptedUnconfirmedError` (`code`
`accepted_unconfirmed`), with the answer in `raw` and the key in
`idempotencyKey`: read the computer for how the restore ended. Cancelling the
wait with `signal` stops the waiting, not the restore: it rejects with a
`WaitCancelledError` named `AbortError`, carrying that restore's own key and
operation, with the signal's reason as `cause` (restores sharing one signal
each get their own). Cancelled before the platform answered, it carries only the
key: the restore may have been received and may still be running, so find it with
`client.operations.list({ idempotencyKey: err.idempotencyKey })`. A wait that
fails with something the SDK did not raise (a custom `fetch` rejecting a poll,
an abort that was not your `signal`) rejects with a `WaitFailedError` carrying
the key and the operation, with the failure as `cause`. The CLI exits non-zero
for each of these (130 for Ctrl-C) and prints the key, and the operation when
there is one.

`restore` is refused on an orphaned snapshot — one whose computer is gone. Clone
is what works there, because a restore puts the disk back on a source that no
longer exists. It is refused too on a macOS computer that has secrets bound
(`ConflictError`, reason `unsupported`, nothing is changed): clone the snapshot
there as well. `restoreAvailable` says whether the computer's *current* host
holds a usable copy — `false` for a copy left behind on a host the computer has
moved away from, which can still be cloned — and `computerUnreachable` means
nobody could say whether the computer exists, so `orphaned` being false is not
news that it does.

### Deleting, and the purge interlock

```ts
await c.delete();                                   // snapshots survive, as orphans
```

To destroy them too, read the holdings first and pass the fingerprint back:

```ts
const held = await c.holdings();
console.log(`${held.count} snapshots, ${(held.sizeBytes / 1e9).toFixed(2)} GB`);

await c.delete({ deleteSnapshots: true, expect: held.fingerprint });
```

A purge can finish in part. The platform answers 202 with `ok: false` while
copies are still queued, and that is not an exception — so ask for the whole
answer and read it:

```ts
const res = await c.delete({ deleteSnapshots: true, expect: held.fingerprint, detailed: true });
if (!res.ok) console.warn(res.error, res.purge);   // queued, failed, unknown, remaining
```

A 409 means part of it was refused and a 503 that the outcome is unknown; neither
is replayed for you. Read `holdings()` again before retrying.

The fingerprint names that exact set, and the purge is refused unless it still
does — so a capture that finished between your decision and the call cannot be
swept up in a decision that was never about it. The SDK will not let you purge
without one, and deliberately does **not** fetch it for you: a fingerprint read a
millisecond before the delete binds the purge to whatever the set is *now*, which
is precisely the race the interlock exists for.

### Account quota

`client.account.read()` returns an `AccountQuota`: instantaneous plan ceilings,
per-computer maxima, capabilities, consumption and remaining headroom. It uses
one read-only `GET /account` with no selectors. Viewer access is enough, and
workspace-scoped keys receive the same **account-wide aggregates**. Use
[`client.usage.read()`](#usage) for historical metering instead.

```ts
import { Client } from 'mandala-computer';

const client = new Client(); // MANDALA_API_KEY
const quota = await client.account.read();
console.log(quota.plan.label, quota.observedAt, '(advisory)');
if (quota.complete.computers) {
  console.log('Configured vCPU headroom:', quota.remaining.configuredVcpu);
  console.log('Running/reserved RAM headroom (MB):', quota.remaining.runningOrReservedRamMb);
} else {
  console.log('Current computer consumption and headroom are unknown.');
}
if (quota.complete.snapshots) {
  console.log('Indexed snapshot byte headroom:', quota.remaining.snapshotStorageBytes);
} else {
  console.log('Current snapshot consumption and headroom are unknown.');
}
```

`complete.computers` and `complete.snapshots` are independent. An incomplete
group has explicit `null` for **every** related `usage` and `remaining` field;
the other group and verified plan ceilings remain usable. A complete empty
inventory has numeric zeros. Missing or malformed required fields raise
`MandalaError`; the SDK never turns them into an empty account. Unknown future
fields remain available in `raw`.

`capabilities.windows` says whether this account may create Windows computers,
which come only from an administrator's grant to the account, never from a
plan.
`capabilities.macos` says whether this account may create macOS computers
(`os: 'macos'`), which are available on request rather than with a plan; it
reads `false` against a platform that does not send it.

Configured vCPU and disk GB include all kept computers, including stopped ones;
disk is provisioned capacity, not filesystem occupancy. Kept template builds
share the disk pool and are reported apart, as `usage.keptBuildGb` (nominal GB,
each build at its template's disk size, running builds included):
`remaining.configuredDiskGb` leaves them out, and a create or disk resize is
checked against configured disk **plus** kept builds, so the room either has is
`remaining.configuredDiskGb - usage.keptBuildGb`, clamped at zero.
`keptBuildGb` does not follow `complete`: it is `null` while the account's build
history could not be read (when a create or disk growth can be refused with a
503 until it is) and against a platform that does not send it. Running/reserved RAM MB
includes pending reservations and excludes released stopped RAM. The separate
running/reserved computer and vCPU totals describe that active subset. Snapshot
storage is **indexed stored bytes**, including pending/deleting rows and stored
copies during handover; it excludes in-flight capture reservations. Its remaining
bytes do not predict whether a new capture will be admitted.

Zero ceilings, including a no-plan account, are real limits. Retained resources
can exceed a ceiling: usage stays visible and remaining headroom is clamped at
zero. `advisory` is always true. `observedAt` is the UTC collection completion
time, not a consistency token; concurrent changes can make it stale immediately.
The read creates no reservation, promises no later operation will fit, and is
not a check of host capacity. Read again for a fresh observation; pass
`{ signal }` to cancel through the normal transport.

### Audit log

`client.account.auditLog` reads the account's audit log: who did what on the
account, newest first, for as many days as `retentionDays` says (90). Sign-ins,
a member's password and two-factor changes (`password.*`, `two_factor.*`),
members, API keys and OAuth apps, SSH keys, desktop credentials reissued after a
leak (`desktop_credentials.rotated`), secrets, workspaces, webhooks, public
URLs, computer lifecycle, snapshots, schedules, plan changes, account policy
changes, an account closure being requested, cancelled or started
(`account.closure_requested`, `account.closure_cancelled`,
`account.closure_started`), artifacts and retained results the platform removed
early from a full store (`result.evicted`), what else the platform did on its
own, such as suspending or stopping a computer when the account is over its
plan, out of credit or its trial has ended (`computer.stopped_over_plan`,
`computer.suspended_out_of_credit`, `computer.stopped_trial_ended`), and the
actions Mandala staff take on the account.

An entry for something a person did names them (id and email at the time), how
they authenticated and their role. `actor.ip` is the address it came from, when
it was known, and only on the account they were working in: a change that is
also written to their other accounts has a `null` `actor.ip` there (an older
entry may have one), and `password.reset` never has one. An entry for something
Mandala staff did from their console has a stable `op_…` label as `actor.id`,
and its `actor.email` and `actor.ip` are `null`. An entry the platform wrote on
its own, such as `result.evicted` or `account.closure_started`, names no person:
its `actor.type` is `system`, `actor.id` says which part of the platform it was,
and `actor.email` and `actor.ip` are `null`. Every entry carries the result, and
the target when there is one. Entries never hold content; what a computer was
asked to do interactively is in its activity history.

Owners only, with an account-wide credential: a member, a viewer, or a key
confined to a workspace or to computers is refused with
`PermissionDeniedError`. A log that cannot be read right now is an
`UnavailableError` (503), never an empty page.

```ts
// The filters are fixed once: a cursor belongs to the filters it came back with.
const filters = {
  from: new Date(Date.now() - 7 * 86_400_000),
  action: 'computer.*', // exact, or a prefix ending in `.*`
};
let cursor: string | undefined;
do {
  const page = await client.account.auditLog.list({ ...filters, cursor });
  if (!page.complete) console.warn('entries are known to be missing:', page.gaps);
  for (const e of page.entries) {
    console.log(e.time, e.actor.email ?? e.actor.id, e.action, e.target, e.result);
  }
  cursor = page.nextCursor ?? undefined;
} while (cursor);
```

Filters are `from`, `to` (a `Date`, an RFC 3339 timestamp with a zone, or a
`YYYY-MM-DD` date), `actor` (a user id, email, key id or staff `op_…` label),
`action` and `target`; `limit` is 1 to 200 (default 50). A cursor belongs to
the filters it came back with, so send the same ones with it. Read `complete`
before relying on an absence: when it is `false`, `gaps` says when entries are
known to be missing.

`export()` takes the same filters and answers up to 10,000 entries as CSV (the
default) or JSON Lines, with the text, the raw bytes, `nextCursor` for the next
batch and `complete` (`false` unless the platform said the window is whole).
Each export is itself recorded on the log.

```ts
const out = await client.account.auditLog.export({ from: '2026-12-01', format: 'jsonl' });
await writeFile('audit.jsonl', out.bytes);
if (out.nextCursor) {
  /* call again with { from: '2026-12-01', format: 'jsonl', cursor: out.nextCursor } */
}
```

### Account closure

`client.account.closure()` reads whether an owner has asked for the account to
be closed, and when it will be deleted. `client.account.cancelClosure()`
cancels a scheduled closure, so the account is kept.

There is no call that asks for a closure, on purpose. An owner does that in
the dashboard, after signing in and proving who they are again, so an API key
or a connected app cannot start the deletion of an account. From the request
the account has seven days: it works as usual, except that nothing new can be
bought for it and its subscription does not renew, every owner is emailed, and
any owner can cancel. At `purgeAt` everything in the account is deleted.

```ts
const closure = await client.account.closure();
if (closure.status === 'scheduled') {
  console.log(`deleted at ${closure.purgeAt}; asked for by ${closure.requestedBy}`);
  if (closure.cancellable) {
    const kept = await client.account.cancelClosure();
    console.log('the account is kept; renewal:', kept.renewal);
  }
}
```

`status` is `none` (the account is not being closed, and `requestedAt`,
`requestedBy` and `purgeAt` are `null`), `scheduled`, or `in_progress` (the
deletion has started and cannot be cancelled; it removes every API key at
once, so a key rarely reads this value). Treat a status you do not know as
being closed, never as `none`. `purgeAt` is seven days after the request, in
UTC; it can move later, never earlier. `cancellable` is `true` only while
`scheduled`.

`cancelClosure()` takes no arguments. Nothing in the account was deleted, and
nothing is. Its answer is the closure with `status: 'none'`, plus `renewal`,
which says what became of the subscription's renewal:

| `renewal` | Meaning |
|---|---|
| `restored` | The closure request had stopped renewal, and it is back on. |
| `pending` | Renewal is being turned back on, and the platform keeps trying. The Billing page shows when it is done. |
| `ended` | The subscription ended while the closure was scheduled, so there was nothing to turn back on. Choose a plan to continue. |
| `unchanged` | The request had not changed renewal (no subscription, or one that was already set to end), so billing is as it was. |

Every owner is emailed that the closure was cancelled, and by whom. The
cancellation is on the [audit log](#audit-log) as `account.closure_cancelled`,
as the request was as `account.closure_requested`.

Both calls are for owners, with an account-wide credential: a member, a
viewer, or a key confined to a workspace or to computers is refused with
`PermissionDeniedError`. The other refusals are told apart by the error's
`code`:

| Error | `code` | Meaning |
|---|---|---|
| `NotFoundError` | `ACCOUNT_CLOSURE_DISABLED` | Either call. Closing an account from the dashboard is not offered here, so no closure can be scheduled; accounts are then closed by asking Mandala in writing. |
| `NotFoundError` | `ACCOUNT_CLOSURE_NOT_REQUESTED` | The cancel. The account is not scheduled to be closed, so there is nothing to cancel. |
| `ConflictError` | `ACCOUNT_CLOSURE_IN_PROGRESS` | The cancel. The deletion has started and can no longer be cancelled; waiting does not change that. Contact Mandala support if it was a mistake. |
| `UnavailableError` (503) | none | The cancel. The cancellation could not be recorded, so nothing was changed and the closure is still scheduled. Send it again. |

The cancel is never sent twice for you. An answer to it that the SDK cannot
read is a `MandalaError`, not a cancellation: read `closure()` to see where the
account stands.

### Account policy

`client.account.policy()` reads the account's policy switches: restrictions an
owner turns on for everyone on the account, every API key and every connected
app. Any role can read them, so a member whose call was refused can see why.
`client.account.updatePolicy()` changes them; owners only, with an
account-wide key.

```ts
const policy = await client.account.policy();
// { disableAgent, disableSnapshotSchedules, requireMfa, lockedByOperator, pending }
if (!policy.disableAgent) {
  const now = await client.account.updatePolicy({ disableAgent: true });
  console.log('agent off; still reaching hosts:', now.pending);
}
```

| Switch | When `true` |
|---|---|
| `disableAgent` | The built-in agent is off in every mode, refused with `code` `AGENT_DISABLED_BY_POLICY` before anything is sent to a model provider. A run already going stops at its next model call. |
| `disableSnapshotSchedules` | Setting a snapshot schedule is refused with `code` `SNAPSHOT_SCHEDULES_DISABLED_BY_POLICY`, and the schedules already set take no snapshots. They are kept, and resume when it is turned off. Manual snapshots still work. |
| `requireMfa` | A member without two-factor authentication is refused on this account, by every credential acting with their role, with `code` `MFA_REQUIRED`, until they set it up. Their SSH keys are also refused on this account's computers until then. Turning it on needs it set up for yourself first. If anyone on the account has none when you turn it on, or somebody loses theirs later, the desktop credentials of every computer on the account are reissued: saved desktop and terminal URLs and published `embedUrl`s stop working, and open desktops close. Read each computer again (`refresh()`) for fresh ones. Nothing is reissued when everyone already has it. |

Send only the switches you are changing. An unknown switch, a value that is not
`true` or `false`, or an update that sets nothing is a `ValidationError` before
anything is sent. A switch in `lockedByOperator` was set by Mandala: turning it
off is refused with `code` `POLICY_LOCKED`, and nothing in the request is
applied. `pending` names a switch not yet in force on every host, with how many
have not confirmed it (only `disable_snapshot_schedules`, and `{}` when nothing
is waiting); read the policy again to see it clear. A 503 means the change
could not be recorded on the audit trail and nothing was applied; it is not
retried for you. Every switch that moved is on the [audit log](#audit-log) as a
`policy.changed` entry.

### Who you are, and API keys

`client.account.whoami()` answers who the client's credential is: the person
it was issued to, the account and role it acts with (the role as it is now,
not as it was when the key was minted), the workspace it is confined to, and
the key itself. It needs no permission and any role, and a suspended account
can ask it — `account.status` is how such a caller finds out why nothing else
works.

```ts
const who = await client.account.whoami();
console.log(who.user.email, who.account.name, who.role);
console.log(who.workspace ? `confined to ${who.workspace.name}` : 'account-wide');
console.log(who.key?.manageKeys ? 'can manage keys' : 'cannot manage keys');
```

`client.apiKeys` lists, mints and revokes the keys of the person the key
belongs to, on the account it acts on:

```ts
const keys = await client.apiKeys.list(); // newest first; never a raw key
const ci = await client.apiKeys.create({ name: 'ci' });
await vault.put('mandala-ci', ci.key); // shown ONCE: store it now
const { webhooks, publicUrls } = await client.apiKeys.revoke(ci.id);
```

Webhook subscriptions made through a key keep sending after it is revoked, so
that rotating a key does not end the integrations it set up. `revoke()` answers
them in `webhooks` (`id`, `url`, `enabled`): disable or delete the ones you no
longer want.

Public URLs made through the key, or that it last made public or moved to
another port, stay as they are too. `revoke()` answers them in `publicUrls`
(`id`, `computerId`, `url`, `port`, `access`): make private or delete the ones
you no longer want. Both lists are empty from a platform that does not list
them.

Three things do stop when a key is revoked, and the answer lists none of them.
Agent schedules that act as the key (it created them, or was the last to change
them) are paused with `pausedReason` `credential`; resume them with
`client.agentSchedules.resume(id)` from a client using another key. Guest tokens
end at once on every computer the key could reach, and none is issued there for
ten minutes. For a key that had already expired, both count from its expiry:
revoking it later does not end the tokens issued since. SSH keys added through
the key are removed. To rotate a key without pausing its schedules, first change
each one with the new key, which must not expire or be limited to computers, and
then revoke the old key. Read the schedules just before
(`agentSchedules.list()`), because the update writes the value you send over any
newer edit:

```ts
// `next` is a client using the new key
await next.agentSchedules.update(schedule.id, { prompt: schedule.prompt });
await client.apiKeys.revoke(oldKeyId);
```

A key can be made to expire, and can be limited to some computers:

```ts
const temp = await client.apiKeys.create({
  name: 'one job',
  expiresInHours: 2,            // or expiresAt: an RFC 3339 time or a Date
  computerIds: [c.id],          // 1 to 50; it reaches nothing else
});
console.log(temp.expiresAt, temp.computerIds);
```

The expiry is in the future and at most 366 days (8784 hours) ahead; after it,
every request with the key is answered `401` (`API key expired`). `expiresAt`
and `computerIds` are `null` on a key without them. A mint whose answer does
not carry the expiry or computer limit asked for (a later expiry, a computer
not asked for, or an answer that cannot be read, counts) is revoked at once and a `MandalaError` thrown; the key
is never returned, and the CLI prints none.

A key that expires mints only keys that expire no later than it does: one
minted without an expiry gets the calling key's, and asking for a later one is
a `PermissionDeniedError`.

Nothing a key that expires opens outlives it. It cannot add SSH keys or create or
change public URLs or webhooks (403), and it does not open a private public URL.
Computers are answered to it without `vnc`, since the desktop and terminal
credentials are the computer's own, so `c.vnc` is `undefined` and `c.events()`,
`c.waitFor()` and `mandala terminal` end with an error saying so rather than
retrying: use a key with no expiry for those. A browser session it opens needs a
`maxDurationSeconds` within its remaining lifetime; the default is 7200, a 400 for
a key with less than two hours left. A key limited to computers makes only the
calls on those computers that stay within them, plus `whoami` and the listing;
anything else is a 403 with no `reason`, and another computer is a 404.

**Every `apiKeys` call needs the calling key to be allowed to manage keys.**
That permission is off for every key until its holder turns it on in a signed-in
dashboard session (Settings → Credentials → API keys → the key's menu → **Allow
managing keys**), and no API call turns it on. Without it each call is a
`PermissionDeniedError` whose message says exactly that. A key minted here never
has the permission (asking for one is refused, so the SDK has no option for it),
so a leaked manage-keys key cannot pass the permission on. The plain keys it
minted DO keep working after it is revoked: find them by `mintedByKeyId` and
revoke them too (the dashboard can revoke a key's children in one step).

Reach follows the key: its holder's own keys only (anybody else's answers like
an id that does not exist, `NotFoundError`), and a key confined to a workspace
lists, mints and revokes only keys confined to that same workspace. Omitting
`workspaceId` on `create` mints into the caller's own scope; a workspace-scoped
key naming any other scope is a `PermissionDeniedError`. Listing needs the
viewer role, minting and revoking the member role. A key may revoke itself; the
call that does so is the last it makes. A mint answered 503 is not retried: it
may have happened, so list and revoke rather than send it again.

### Workspaces

`client.workspaces` reads, creates, renames and deletes the account's
workspaces, which partition its computers: a key confined to one reaches that
workspace's computers only.

```ts
const all = await client.workspaces.list();            // oldest first
const ws = await client.workspaces.get('wsp-0123456789ab');
const people = await client.workspaces.members(ws.id); // the account's members

const acme = await client.workspaces.create({ name: 'customer-acme' });
await client.workspaces.rename(acme.id, 'customer-acme-prod');
const { revokedKeys } = await client.workspaces.delete(acme.id);
```

Creating, renaming and deleting need an owner's account-wide key; a key confined
to a workspace is refused them with a `PermissionDeniedError`. Deleting a
workspace REVOKES every API key confined to it, whoever holds it, and
`revokedKeys` says how many. Webhook subscriptions confined to the workspace
(those created with a key scoped to it) are deleted in the same step, with every
delivery record they hold; the answer does not count them, and account-wide
subscriptions are not affected. Only an empty workspace can be deleted: one that
still holds computers or active secrets is refused with a `ConflictError` (409)
saying how many, and nothing is deleted or revoked. Move the computers to
another workspace with `computer.moveToWorkspace(workspaceId)` or delete them,
and explicitly delete the active secrets before retrying. An active-secret
refusal has `reason: 'unsupported'` and is not retried automatically. Deleted
secrets do not block workspace deletion. One that a computer, credential gateway
or egress proxy still uses keeps counting toward the account's limit of 1000
secrets until nothing uses it; one nothing uses frees its place when it is
deleted. If the platform cannot confirm the workspace is empty, the answer is an
`UnavailableError` (503), also with nothing deleted; try again shortly.

Move an existing computer with an explicit workspace ID, or `null` to leave it
unassigned:

```ts
await computer.moveToWorkspace('wsp-0123456789ab');
await computer.moveToWorkspace(null);
```

This needs an account-wide credential with member or owner access. A credential
confined to a workspace is refused, including moves to its own workspace or an
unchanged destination. The computer must be stopped with no snapshots, secret
bindings or credentialed proxies; the SDK does no automatic stop, session discard
or cleanup. The method sends `PUT /computers/{id}/workspace` with
`{ workspace_id: workspaceId }`, accepts `CallOptions` such as `signal`, and
returns the same computer handle after a confirmed response. Errors preserve the
cached state. If the outcome is uncertain, read the computer before retrying.
The destination must belong to the same account.

A key confined to a workspace lists that one workspace only, and any other id
is a `NotFoundError`, the same as one that does not exist (so is the id of a
deleted workspace a computer may still carry). `members()` is refused to such a
key with a `PermissionDeniedError`, because the list is the whole account's:
use an account-wide key.

`members()` lists the account's accepted members, oldest first, including those
waiting for a plan seat. Pending invitations are left out. A member's `role`
applies across workspaces, but their presence in the roster does not mean they
can act on the account. `seatSuspended: true` means they are waiting for a plan
seat and cannot act on the account; `suspended` is a separate global sign-in
restriction. Either flag can be true independently. The API supplies
`seat_suspended` as a boolean; when an older server omits it, the SDK leaves
`seatSuspended` undefined (unknown), rather than assuming false. `raw` preserves
the original fields, as does the CLI's normal and `--json` member output.

### Usage

What the account has used: running hours weighted by cores and memory, and
storage held over time. Use this to monitor resource use across a batch of
computers. On a subscription these measurements add no runtime or storage charge;
AI-credit usage is separate. On pay as you go they are what compute and disk are
priced from, by closed UTC day, and `client.credits.read()` is the record of what
was charged.

```ts
const u = await client.usage.read();

console.log(`${u.usage.vcpuHours} vCPU-hours since ${u.from}`);
for (const c of u.usage.computers) {
  console.log(`  ${c.name || c.id}${c.gone ? ' (deleted)' : ''}  ${c.runHours}h`);
}
```

With no arguments the window is the account's **current billing period so far,
up to its most recent 62 days**. A longer period (an annual plan, a long trial)
is measured over only its last 62 days: `period` still reports the whole period,
and `from` says where measurement started. Name both bounds to inspect a period
that has closed:

```ts
await client.usage.read({
  from: new Date(Date.UTC(2026, 6, 1)),
  to: new Date(Date.UTC(2026, 7, 1)),
});
```

One window at a time, and at most 62 days of it: every hypervisor replays its
ledger a day at a time to answer, so a longer window that you name is refused
rather than quietly shortened (only the default window is capped, as described
above). Records reach back 399 days, so an older period is read by naming both
bounds rather than by widening one. And send `from` **with** `to` when the period
has closed — `to` on its own is measured from the current period's start, which
is after it.

Pass `Date`s rather than strings where you can. A string is accepted, but it must
carry a time zone — `2026-08-01T00:00:00Z`, not `2026-08-01T00:00:00` — and a
zoneless one is refused here rather than sent. The platform refuses it too, and
for the reason that matters: the zone it would otherwise have to assume is the
server's, and a window silently shifted by a few hours is the worst possible
failure on the one call used to compare usage across periods.

**Read `degraded` and `unmetered` before you use the numbers.** Every figure is a
sum across the hypervisors your computers are on, so a host that did not
contribute does not leave a hole you could notice — it leaves a total that is
quietly too small.

```ts
if (u.degraded || u.unmetered) {
  // Short, and saying so. `degraded`: some history could not be read (a later
  // read may recover it) or was written off (it never clears); `unmetered`: a
  // host running a daemon older than the meter, which retrying does not fix.
  console.warn('these totals may be low — do not treat them as complete usage');
}
```

This is why the call answers rather than throwing, unlike a partial listing
below: the caveat travels in the same object, so it cannot be missed the way a
missing row can — and neither shortfall is guaranteed to clear by retrying.

macOS computers are not in these figures: their hours, disk and snapshots are
left out of every total and of `usage.computers`, and neither flag is set for it.
Where a Mac is charged for on pay as you go, it is by the UTC day, as a `compute`
entry in `credits.read()`.

Two more fields worth knowing:

- `reportedThrough` — the last UTC day whose usage has settled for metering, as a
  contiguous prefix. Not a caveat on the totals, which are live and true through
  `to`; settlement does not imply a usage charge on a subscription.
  `undefined` while none of the window has settled.
- `breakdown` — false when the API key is scoped to a workspace. Usage is metered
  per **account**, so `usage.computers` would name computers outside
  such a key's scope and the platform withholds it; the account-wide totals still
  arrive. The array is empty either way, and this flag is what tells "no metered
  computers ran" from "this key may not see which did".

### AI credits

The account's Mandala AI credits fund agent runs sent without a `modelKey` (see
[Running on AI credits](#running-on-ai-credits)).

```ts
const credits = await client.credits.read();
console.log(`available: ${credits.availableMicros / 1_000_000} USD`);
for (const lot of credits.lots) console.log(lot.kind, lot.remainingMicros, lot.expiresAt);

// The ledger, newest first, one page at a time.
let page = credits;
while (page.nextBefore !== null) {
  page = await client.credits.read({ before: page.nextBefore, limit: 100 });
}
```

Every amount is an integer number of USD micros (1,000,000 = $1), with the
markup already included. `availableMicros` is the balance minus debt, the
credits held for model calls in flight, and pay-as-you-go compute priced but not
yet charged. It can be negative, and it is zero while `frozen` (no current plan,
or a suspended account: the credits are kept and still expire). `grant` is this
plan period's grant, or `null`. After a renewal the new period's grant is issued
once its invoice is paid, usually about an hour later, and not while the payment
is declined: until then `grant.grantedMicros` is 0 and only other credit, such
as a top-up, funds a run. `lots` are the unexpired lots with something left,
earliest expiry first. `entries` is one page of the journal: each entry's amount
is unsigned, so read its direction from `kind` (`credit`, `debit`, `expire`,
`clawback`, `debt_settle`, and on pay as you go `compute`), and `debtMicros` is
the new debt that entry created. Moving to a smaller plan, or a plan ending
after an upgrade in the same period, can add a `clawback` entry and leave debt.
Both `kind`s are kept as sent, so a kind this version does not know arrives
rather than failing the read.

`before` and `limit` (1 to 100, default 50) are checked before anything is
sent. The balances and lots are current on every page, not pinned to the first.
The report is decoded strictly: a missing or mistyped field is a `MandalaError`
rather than a zero. A workspace-scoped key is refused with
`PermissionDeniedError`, because the ledger belongs to the whole account.

`billingMode` says how the account is billed: `subscription`, `trial`, `payg` or
`none`, an open set, and `null` from a platform that does not send it. On pay as
you go, `burnMicrosPerHour` is what its computers cost an hour now, macOS
computers left out (they are charged by the UTC day), and `runwaySeconds` how
long the balance lasts with that burn and any Mac's daily charge, `0` once it
has run out. A positive runway does not promise a start: see
`InsufficientBalanceError` below.

### Partial listings

`list()` on computers, snapshots and builds fans out across every hypervisor
holding something of yours. One that cannot be reached makes the answer
incomplete, and the platform **fails closed** about it — you get
`UnavailableError`, not a short list. A short list is not a smaller truth: it
reads exactly like the missing rows were deleted, and the obvious next thing a
script does with a computer that has disappeared is tidy up after it.

Take the short answer knowingly when you want it:

```ts
const { items, incomplete } = await client.computers.listWithStatus({ allowPartial: true });
if (incomplete !== null) {
  console.warn(`fleet read was short — do NOT treat anything absent as deleted`);
}
```

`incomplete` is `null` exactly when the answer was whole. When it is not, the
number is one of three things and does not distinguish them: how many rows the
placement cache could account for — legitimately `0`, because a computer created
during the outage was never cached against the host now holding it — or, when
the platform called the answer whole, how many rows this client received and
could not decode, which it drops rather than hands back as junk — or `0` for a
response that carried no body at all, which is a list nothing can size and which
no list route on this platform produces. Any of the three leaves the array short
by rows that still exist, which is the part a caller has to act on. So branch on `incomplete !== null`, never on the number, and do not log it
as a count of anything in particular.

Builds are the third of these and the one where the status is always all you
get. The platform tracks which hypervisors may hold your builds (that decides
whether an unreachable one fails the listing at all: for an account created
after 2026-11-12, one that never received a build of yours does not), but not
which builds each one still holds, so a partial build listing appends nothing: the missing ones are simply not there,
and `incomplete` is `0` rather than a count. Use `builds.listWithStatus()`
rather than `builds.list()` whenever you pass `allowPartial`.

Computers and snapshots do append a row for each one they could not reach, so a
partial answer is visible in the rows themselves. A snapshot's is the bare
`{ id, unreachable: true }` stub, and it arrives only for a key that spans the
account: naming the missing ids means reading them out of a placement cache with
no workspace column, and handing a confined credential ids from the workspaces
it is confined away from is not something the platform will do. So on a
workspace-scoped key a snapshot listing is the status and nothing else, exactly
as a build listing always is. (Such a key cannot list builds at all: every
`builds` method is a `403` for it.)

A computer's unreachable row is fuller, and is the one exception to that scoping.
It carries `unreachable: true` plus the identity the control plane keeps on
record — `name`, `os`, `template`, the size, the workspace and `createdAt` — and
nothing only its host knows, so `status` is `''` on it and `state` reads
`unreachable`. The record has the workspace column the cache lacks, so a
workspace-scoped key sees these rows too.

### The lifecycle of a computer

`status` is what a computer's host says it is **doing** — `running`, `stopped`,
`suspended`. `state` is what the control plane's own record says about whether
it **exists**:

| `state` | meaning |
| --- | --- |
| `live` | a host listed it |
| `unreachable` | no host answered for this request; nothing has happened to the computer |
| `deleting` | a delete was sent and has not been answered |
| `deleted` | a delete that was answered |
| `lost` | an operator wrote off the host it was on |

The listing carries it; a route that serves one computer does not, because such
a response comes from the host and a computer that answered is live by
construction. `deletedAt` and `lostAt` are RFC 3339 and set with the matching
state.

A `stopped` computer whose last run ended because it ran out of memory on its
host carries `outOfMemoryStop`, `{ reason, at }`: `memory_limit` when the
emulator running it used more of the host's memory than the computer is
allowed, `host_memory` when the host as a whole ran out and this computer was
the one stopped. Its disk is intact; whatever was only in its memory, such as
unsaved work, is lost. It can be started again at once, and the field goes when
it is. Not every host reports it, so `undefined` does not prove the stop was
ordinary.

```ts
const c = await client.computers.get(id);
if (c.status === 'stopped' && c.outOfMemoryStop) {
  const { reason, at } = c.outOfMemoryStop;
  console.log(`ran out of memory (${reason}) at ${at}`);
}
```

`deleted` and `lost` are terminal, and no host holds one to list — so asking for
them by name is the only way to see them at all:

```ts
const gone = await client.computers.list({ state: 'deleted' });
for (const c of gone) console.log(c.id, c.deletedAt);
```

The filter is the control plane's, not a host's: it is read where the record is,
and never forwarded. A word outside the five is refused here rather than at the
platform's 400.

### Computers in a workspace

An account-wide key can create a computer in one of the account's workspaces,
and list one workspace's computers, without a key confined to it:

```ts
const c = await client.computers.create({ template: 'base', workspaceId: 'wsp-0123456789ab' });
const ci = await client.computers.list({ workspaceId: 'wsp-0123456789ab' });
const loose = await client.computers.list({ workspaceId: 'unassigned' }); // in no workspace
```

`launch()` and `ephemeral()` take `workspaceId` too. A create in a workspace
names its `secrets` (and an egress proxy's `credentialsSecretId`) from that
workspace's scope: its own secrets and the account-wide ones. Without
`workspaceId` nothing changes: a key confined to a workspace creates and lists
in it, and an account-wide key creates in none and lists everything. A
workspace the key cannot reach (another account's, one that does not exist, or
any but its own for a confined key) is a `NotFoundError`, and so is
`'unassigned'` from a confined key. The listing filter combines with `state`.

### Optional retries for reads

Retries are off by default. Opt in when constructing the client:

```ts
const client = new Client({ retries: { idempotent: 2 } }); // up to two additional attempts per read
```

`idempotent` must be a nonnegative finite integer; zero keeps a single attempt.
The client copies this setting at construction. Only GET and HEAD can retry,
on connection failures or HTTP 502, 503 and 504 — except the calls that start
an agent run, which resend the one draining refusal described below. Legacy `execPoll` reads are
excluded because reading them advances a shared output cursor. HTTP 429 is
never retried, including when its error body is interrupted;
`RateLimitError.retryAfterMs` still carries a usable server delay. Other
statuses and local validation, decoding, size or integrity failures do not
permit retries.

Backoff starts at 250 ms, doubles after each failure, and caps at 30 seconds.
A valid `Retry-After` is a lower bound on that delay, including HTTP dates and
zero. Very large valid delays never fall back to a shorter wait. Finite requests
retain one composed deadline across every attempt and backoff; retries do not
restart it. A wait that cannot end before that deadline is not started: the
last answer is thrown instead, so a `503` whose `Retry-After` outlasts the
deadline arrives as that `UnavailableError`, with its `retryAfterMs`, rather
than as a timeout. The caller's `signal` remains active throughout.
Cancellation and timeout failures end the operation without another attempt.

Finite JSON, listings, files and retained downloads buffer each complete attempt
before returning anything. An interrupted read discards its partial bytes and
cancels its response before retrying from the beginning; retained size and hash
checks still apply. An SSE GET can retry only before its first application event
is exposed. After that event, failures end the stream without replay. Desktop
websocket reconnection behavior is unchanged.

POST, PUT, PATCH and DELETE are never retried, even on a connection failure.
A lost answer does not prove a mutation did not happen: another create or exec
can duplicate work. Creates, template preparation, retained publication and POST
agent streams therefore remain single attempts, but for the one refusal below.
Check an uncertain mutation's outcome explicitly before deciding what to do next.

That refusal is the platform pausing new agent runs while it updates. The calls
that start one — `agent()`, `agentStream()`, `agentOnce()`,
`agentRuns.start()` and `startAgentRun()` — are answered `503` with
`reason: "draining"` and a `Retry-After`, before anything starts: nothing ran
and nothing was charged. With `retries` set, they send the same request again
after that wait, under the same budget and backoff, and within the request's
deadline where it has one: `agentRuns.start()` and `startAgentRun()` have the
client's, so the default 60 seconds hold one 30-second wait and not a second;
a stream and `agentOnce()` have none. Without `retries` they throw the
`UnavailableError`, which `isTransient` calls safe to send again. Only the
refusal's own shape counts: an `error` that is a plain string, no record of a
run beside it (`usage`, `steps`, `steps_taken`, `cost_usd`, `thread_id` or
`agent`), and the platform's own answer rather than one a `fetch` you passed
reached through a redirect. Anything else with the word is neither resent nor
transient. Nothing else those calls meet is resent: another `503`, a `502` or a
connection failure still ends the call.

### Errors

```ts
import {
  MandalaError,        // base of everything this SDK throws
  APIError,            //   any unsuccessful response
  AuthenticationError, //     401 — a credential was refused
  PlanLimitError,      //     402 — your plan will not allow this. Not a retry.
  InsufficientBalanceError,//   402 — pay as you go: the balance is too low to start
                       //           this. Add credits; a retry alone answers the
                       //           same. err.projectedMicros, err.requiredMicros.
  ModelProviderError,  //     402 from agent()/agentOnce() whose message starts
                       //           "model API: " — the model key's account refused
                       //           billing; not your plan. Not a retry.
  InsufficientCreditsError,// 402 from agent()/agentOnce() with no modelKey — the
                       //           account's AI credits cannot start the run;
                       //           err.topUpUrl is where to add more.
  PermissionDeniedError,//    403 — not permitted: a role too low, a suspended
                       //           account, an unverified email, or a call this
                       //           key's own terms rule out. The message says which.
  NotFoundError,       //     404 — no such computer, snapshot, guest file, or route
  MethodNotAllowedError,//    405 — method unsupported; see err.allow
  ConflictError,       //     409 — refused for the state something is in.
                       //           `err.reason` says whether retrying helps;
                       //           `err.code` names the refusal (LABEL_TAKEN)
  MoveRequiredError,   //       409 — …except this one: the size needs a new host
  FileExistsError,     //       409 `exists` — a create-only upload's path is taken
  CreateOnlyConflictError,//    409 — a create-only upload refused, reason unreadable
  ComputerNotRunningError,//    409 — a noWake transfer on a computer not running
  TooLargeError,       //     413 — past a size limit (a request body, the clipboard,
                       //           a template document, or one file transfer);
                       //           the message names it
  RangeNotSatisfiableError,// 416 — that range names no byte the file has
  RateLimitError,      //     429 — retry after retryAfterMs when present; also
                       //           limit, remaining, resetSeconds (RateLimit-*)
  UnavailableError,    //     503 — could not answer now. A READ can be asked again;
                       //           a CHANGE may or may not have happened — except
                       //           reason "draining": an agent run not started,
                       //           send it again after retryAfterMs
  GatewayTimeoutError, //     504/524 — a deadline passed (the platform's own, with a
                       //           structured message, or a proxy's); the work may
                       //           have happened or may carry on (not for
                       //           agentOnce(): a dropped run stops)
  OriginResponseError, //     520 — it answered, unreadably; work may have happened
  OriginUnreachableError,//   521-523 — a proxy could not reach it. NOT in
                       //     `isTransient`: the outcome is unknown, not "nothing happened"
  OriginTLSError,      //     525/526 — a certificate they cannot agree on
  InputBatchError,     //     any status — an OpenAI input batch that stopped part-way;
                       //           err.result says how far it got. Never replayed.
  ConnectionError,     //   the request never left: DNS, a refused socket, a
                       //     failed handshake. Retryable, `create` included.
  ConnectionInterruptedError,// a subclass, and the opposite answer: the request
                       //     WAS on the wire and the reply was lost. NOT in
                       //     `isTransient` — replaying a create here makes two.
  TimeoutError,        //   a wait helper gave up
  ValidationError,     // a TypeError: your argument, refused before it was sent
  isTransient,
  trialUnavailable,    // a trial's 503 that was refused before it was sent anywhere
  suspendNotStarted,   // a suspend refused before saving began; see Suspending
} from 'mandala-computer';

try {
  await c.snapshot();
} catch (err) {
  if (isTransient(err)) { /* wait and try again */ }
  else if (err instanceof PlanLimitError) { /* a person has to fix this */ }
  else throw err;
}
```

`err.code` tells the plan and trial refusals apart, and each wants a different
next step:

| `code` | Status | What it means, and what to do |
|---|---|---|
| `PLAN_REQUIRED` | 402 | No plan, or a trial that has ended. Choose a plan. |
| `INSUFFICIENT_BALANCE` | 402 | Pay as you go, balance too low to start this. Add credits. |
| `TRIAL_LIMIT` | 402 | The trial does not allow this: a clone, a snapshot, another template or size, a proxy, a longer idle window. |
| `TRIAL_CREATES_USED` | 402 | The trial has launched all it may. Use the computer it has, or choose a plan. |
| `TRIAL_CREATE_PENDING` | 409 | The trial's computer is still being created. It carries no `reason` and `isTransient` answers false, on purpose: wait for that computer. Never create again on a timer, which can make a second one and spend another launch. |
| `TRIAL_FULL` | 503 | Every trial slot is taken and nothing was used up. `retryAfterMs` says when to ask again. |
| `TRIAL_UNAVAILABLE` | 503 | Trials are paused and nothing was used up. It does not clear in seconds. |
| `STORAGE_OVER_PLAN` | 402 | The account stores more than its plan includes, past the notice period after a plan change: no computer can be created, cloned, started, restarted, restored or resumed (including by a call that would wake a suspended one) until it fits. Final until then: delete computers or snapshots you no longer need, or choose a larger plan. |
| `MACOS_LICENCE_REQUIRED` | 403 | A macOS computer on an account that has not accepted Apple's macOS licence. An owner accepts it on the Billing page; then send the call again. |
| `MACOS_PLAN_REQUIRED` | 403 | Starting, restoring or resuming a macOS computer on a plan macOS does not run on (it runs only on pay as you go). Nothing was started. Final until the account's plan changes; a computer already running is not stopped. |
| `host_full` | 503 | Creating a macOS computer, or cloning one or a snapshot of one, when the account's Mac is full. It holds at most two computers, stopped, suspended and building ones included, and keeps each one's memory aside until it is deleted. Nothing was created. Sending it again answers the same, and stopping or suspending a computer does not help: delete one of the account's macOS computers (when cloning a computer, not the one you are cloning; when cloning a snapshot, keep the snapshots) or, for a create where memory is what is short, ask for less `ramMb`. Deleting a computer frees only its own `ramMb`: if that and the memory already free come to less than the snapshot's `ramMb`, its clone is refused again, and it can take deleting both computers, so compare the sizes before deleting. When memory is what is short, the message says how much is free; when the Mac already holds two computers, it does not. A create on a full Mac can also answer a 503 with no `code` and a message beginning `No hypervisor can take a new computer right now` or `No hypervisor has room for that computer right now`; nothing was created then either, but that message can also have a cause that passes. |
| `store_not_encrypted` | 409 | A create or clone refused because new computers are made only on hosts verified as encrypting their storage, and the one it needed is not verified right now. Nothing was done and the source is unchanged; a later retry may work. |
| `store_not_encrypted` | 503 | `builds.start()`: no builder verified as encrypting its storage is taking builds right now. Nothing was sent and no build was charged; the same build may work later (an `UnavailableError` with `code` set). |
| `insufficient_storage` | 507 | Suspending a macOS computer whose Mac has too little free disk to save the session. Nothing was saved and the computer is still running (`suspendNotStarted(err)` is true). Try again later under a new idempotency key, or stop it. |
| `suspend_failed` | 503 | Suspending a macOS computer whose guest, or the service that runs it, did not answer. With `suspend_outcome: "not_started"` (`suspendNotStarted(err)` is true) nothing was saved and the computer is still running: try again later under a new idempotency key. Without it, or on a 500, the session may have been saved: `refresh()` the computer first. |

The account's policy switches (see [Account policy](#account-policy)) have
codes of their own, all on a 403 (`PermissionDeniedError`):

| `code` | What it means, and what to do |
|---|---|
| `MFA_REQUIRED` | The account requires two-factor authentication and the person this credential acts for has not set it up. It arrives with `reason: 'revoked'`, but no new key helps: they set it up in the dashboard, under Settings, Security, and the same credential works again. |
| `AGENT_DISABLED_BY_POLICY` | The built-in agent is off for the account (`disableAgent`). Nothing was sent to a model provider. An owner can turn it back on, unless Mandala set it. |
| `SNAPSHOT_SCHEDULES_DISABLED_BY_POLICY` | Snapshot schedules are off for the account (`disableSnapshotSchedules`). Manual snapshots still work, and a schedule can still be deleted. |
| `POLICY_LOCKED` | `updatePolicy()` tried to turn off a switch Mandala set (`lockedByOperator`). Nothing in the request was applied; only Mandala support can turn it off. |
| `MFA_NOT_ENROLLED` | `updatePolicy({ requireMfa: true })` from an owner who has no second factor themselves. Nothing was applied: set it up first, in Settings under Security. |

A 503 answering a change usually means its outcome is unknown. Some codes are
exceptions. `TRIAL_FULL` and `TRIAL_UNAVAILABLE`, which `trialUnavailable(err)`
recognises, were refused before they were sent anywhere. `host_full` (a macOS
create or clone on a full Mac) and `store_not_encrypted` were refused with
nothing created or built. After any of these there is nothing to look for or
clean up. `isTransient` still answers false for them: `host_full` clears only
when a macOS computer is deleted or less memory is asked for, and sending a
create again is your decision.

Every `APIError` exposes optional `requestId`, `allow` and `wwwAuthenticate`
properties. `requestId` uses a nonblank `X-Request-ID` response header first,
then a nonblank top-level `request_id` in the body. It is an opaque diagnostic,
not an idempotency key. HEAD errors and unreadable error bodies can still carry
header metadata; older servers and connection failures may supply none. `allow`
and `wwwAuthenticate` preserve the received headers and are never inferred from
the body. A 405 does not trigger an automatic method change or retry.

```ts
try {
  await c.readFile('/tmp/report.txt');
} catch (err) {
  if (err instanceof APIError) {
    console.error(err.status, err.message, {
      requestId: err.requestId,
      reason: err.reason,
      allow: err.allow,
      wwwAuthenticate: err.wwwAuthenticate,
      retryAfterMs: err.retryAfterMs,
    });
  }
  throw err;
}
```

The API stamps `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`
(seconds) on every metered response, successes included. On a `RateLimitError`
they are `limit`, `remaining` and `resetSeconds`. The SDK does not surface them on
a success; to watch the budget before you are refused, read them in a `fetch`
you hand the client:

```ts
let remaining: number | undefined; // what is left, as of the last metered answer
const client = new Client({
  fetch: async (input, init) => {
    const res = await fetch(input, init);
    const header = res.headers.get('RateLimit-Remaining');
    if (header !== null) remaining = Number(header);
    return res;
  },
});
```

A missing guest file uses the existing `NotFoundError`, just like a missing
computer or route, with the response's own message. Permission failures retain
the status the server sent.

For 401, `reason` may say `missing`, `invalid` or `revoked`; unknown string values
are retained too. A nested finite chat error exposes its string message and
reason while `body` keeps the entire envelope, including usage, steps and native
agent evidence. A valid top-level reason takes precedence over a nested one.
An unclassified 401, including a model-provider refusal, does not by itself
identify which credential failed. Check the supplied classification and challenge
before changing credentials, and inspect recorded work before starting another
run. No 401, 402, 403, 404 or 405 is transient, even with a contradictory reason.
Nested run reasons never grant replay permission. Stream error frames keep their
full evidence in `raw`; thrown stream errors expose their request ID without
turning frame reasons or the successful stream's headers into retry advice.
The CLI JSON error envelope is `{code, message, status}`, plus `reason` and
`api_code` (the API's own code, e.g. `LABEL_TAKEN`) when the API sent them,
`retry_after_ms` when it sent a `Retry-After`, and
`request_id`, `idempotency_key` and `operation_id` when the failed call has them; the CLI's
Operations section below says how to use them to find out how a keyed call ended.

**Read `isTransient` rather than the comments above when it matters.** Three
entries in that list are things a caller must not replay blind, and two of them
look retryable from their names: `OriginUnreachableError` is a proxy failing to
reach the platform *after* the request left, and `ConnectionInterruptedError` is
a `ConnectionError` whose subclass carries the opposite verdict from its parent.
The predicate knows; a table read at a glance does not.

`ValidationError` is the odd one out and is deliberately **not** a
`MandalaError`: it is a `TypeError`, because a relative guest path or half a
coordinate is a mistake in your own code rather than something the platform
said. Nothing was sent when you get one. Catching `TypeError` still works and
always did — the class is exported so the narrower catch can be written too.

`ConflictError` is refused for the state something is in. Some clear by
themselves — a guest still booting, a disk still being copied, another operation
holding the guest agent — and some are decisions that answer the same forever: a
public URL label that is taken, a plan's limit reached, a disabled webhook, an
SSH key already registered. The platform's own message survives onto
`err.message` — these are written to be acted on — and `err.code`, where it sent
one (`LABEL_TAKEN`, `PUBLIC_URL_LIMIT`), names which refusal it was.

`err.reason` is what says which kind you have, where the platform sent a word
for it, and it is the part a program is allowed to depend on — `err.message` is
prose and is rewritten. For ordinary request refusals, `contention` and `starting` clear on their
own, `draining` (a `503` on a call that starts an agent run) means the platform
is updating and started nothing, so the same request goes again after its
`Retry-After`, `unavailable` means the computer is not running and only starting it helps,
`unsupported` means this computer cannot do it at all, `exists` means a
create-only upload found its path taken, `running` means the computer is
running and this call needs it stopped (stop it: waiting never helps),
`name_taken` and `stale_revision` are the secret store's (a name another secret
already has; a revision that is no longer the current one, so read it again),
and `revoked` is about the
caller rather than the computer — the authority the request arrived with no
longer holds, so sending it again unchanged is refused the same way (a 401 means
present a credential again; a 403 means the authority itself is gone, or with
`code: "MFA_REQUIRED"` that a second factor must be set up, and signing in again
will not help). `isTransient` reads it before it looks at the type, which is how
a clipboard call against a stopped computer stopped being told to retry.
`starting` covers the guest agent's two-minute boot window after a start, a
restart or a reboot inside the guest; an agent still silent after that is a 502,
whose outcome is unknown and which `isTransient` does not call transient.

**Absent means no classification was given**, and so does a word you do not
recognise — not every refusal has one, and the platform reserves the right to
add classifications. Treat both as "no answer". For a 409, `isTransient` then
answers **false**: the platform warns that a client treating 409 as uniformly
transient loops forever on the refusals that are decisions. Two codes clear by
themselves even without a word, and `isTransient` says true to them:
`idempotency_in_progress` (the first call under that key is still running) and
`WORKSPACE_MOVING` (a workspace change still settling). A word beside either
wins, so `WORKSPACE_MOVING` with `reason: "unsupported"` is final.

Three more can end without a change from you, and `isTransient` still says false
to them, because a retry loop is not the remedy: `TRIAL_CREATE_PENDING` and the
409 `store_not_encrypted` (both in the table above), and a macOS create refused
with no `code` and a message that begins `The Mac assigned to this account`.
Nothing was created by that last one. If the Mac is taking no new computers or
is not answering, try again later, when it is back in service; if the message
says it is no longer registered, or is not registered as a Mac, contact support.

`MoveRequiredError` is the exception, and it is a subclass so that code matching
on the family keeps working. It means the size you asked for is more RAM than the
host this computer is on can run, and it does **not** clear — the host will not
grow, so the same request answers the same way for as long as the computer is
where it is. `isTransient` says false for it. `movePossible` is the branch: true
means somewhere else in the region can run that size and `relocate()` takes the
offer up, false means nowhere can and the size is the thing to change. See
**Growing past the host**.

`GatewayTimeoutError` reports a deadline that passed, from one of two sources. A
504 with a structured `error` (sometimes a `code`) is the platform's own
deadline: a window action the guest accepted but did not report on, or an
artifact read, capture or delete, or a result capture, that ran past its time
limit. The action may already have happened, so check the current state before
sending it again. A 524, or a 504 with no structured body, is a proxy timeout,
rather than the platform's own answer. The request may have reached it, and any work it had already
started carries on, except an `agentOnce()` run, which stops when its connection
drops; the status alone cannot establish the outcome. What ended
was one hop's willingness to hold a connection open with nothing crossing it,
which is why retrying unchanged can reproduce it.
After one on an `exec()` the next call may report the guest agent busy; after
one on a read there is nothing left behind. `err.message` carries the response's
own message where it sent a structured one, and this SDK's explanation where the
hop sent an empty or HTML body, which is the usual case for a proxy. See
[Long-running commands](#long-running-commands).

`OriginUnreachableError` covers 521-523, when a proxy could not reach the platform.
The request usually never arrived, but that is not a guarantee: a 522 can happen
after a connection was established, so work may already have started. Check
whether the first attempt took effect before repeating anything that creates.
These failures can clear on their own. 525 and 526
are `OriginTLSError` instead — a handshake that will fail the same way on every
retry, so it is a deployment to fix rather than an outage to wait out.

On a file download, `TooLargeError` has a door out of it. The 64 MiB ceiling is
on a single transfer, not on the file, so on a download it means *ask for part of it*
— `readFileChunks` pages a file of any size through the same route. On an upload
it means *use `uploadFile`*: to a Linux computer whose image has
`/usr/bin/python3` it sends a file of up to 2 GiB in chunks and publishes it as
one file (see [Large resumable uploads](#large-resumable-uploads)). Only where
that is not available, on a computer that is not Linux or for a file over 2 GiB,
does the sender have to split the file. Elsewhere (command execution, clipboard
writes, template documents, other JSON bodies) it means the body itself is too
big; the message names the cap. `RangeNotSatisfiableError` carries `total`, the
file's real length off the refusal's own `Content-Range` — which is the entire
value of a 416, since you asked about a file whose size you did not know.

`OriginResponseError` is 520 alone, and it is the trap in that range: despite the
neighbouring number it means the platform **was** reached and its answer could
not be read, so the work may have happened in full, in part, or not at all.
Before retrying anything that creates something, check whether the first attempt
took effect.
These statuses are not in `isTransient`: 502 (the guest agent not answering, or a
proxy), 504 (a platform or proxy deadline) and 520-526 (edge failures).
That predicate is exported, so its caller may be wrapping a `create`. Several
of these statuses leave the outcome unknown, which is how one computer becomes
two; TLS failures require a configuration fix before retrying.
By class alone it calls only `RateLimitError` and `ConnectionError` transient. A
`ConflictError` needs a `reason` or `code` that clears by itself (above), and an
`UnavailableError` is transient only for a read or one of the refusals named
below. It excludes `MoveRequiredError`,
`FileExistsError`, `CreateOnlyConflictError`, `ComputerNotRunningError` and
`ConnectionInterruptedError` (including request timeouts), and honors recognized
API error reasons that identify temporary or permanent failures.

**A 503 is transient only for a read, with the two exceptions below.** The
platform answers a failure after a request was sent with the same 503, so a create, a command or a delete answered
503 may already have happened. Every error this SDK builds carries `err.method`,
and `isTransient` calls an `UnavailableError` transient only when that was GET
or HEAD; one with no recorded method, such as one built by hand, is not. The
exceptions are `reason: "draining"` on a call that starts an agent run, and
`reason: "contention"` on a clipboard write, window action or browser
connection. After any other, read the current state before sending a change
again.

The wait helpers do not ask it. They replay idempotent reads under a deadline
you set, so they can ride out 502, 504 and 520-523. They stop on 524 (a proxy
timeout that retrying unchanged will not fix) and 525/526 (TLS failures), as well
as permanent request failures. A `409` is judged by its word: a permanent
`reason` (`unavailable`, `unsupported`, `revoked`, `exists`, `running`,
`name_taken`, `stale_revision`, `stale_capture`, `unsupported_on_macos`) or the code
`template_image_preparing` or `idempotency_outcome_unknown` ends the wait with
that error, while `contention`, `starting` and the reasonless codes
`idempotency_in_progress` and `WORKSPACE_MOVING` keep it polling. Any other `409`
without a reason ends the wait too, except in `waitForDesktop`, where it is the
"no desktop session yet" answer the wait exists for. `waitForGuest` re-reads
the computer after an `unavailable` probe and ends only if it is stopped with
nothing admitted, so a start already on its way is waited out. Two audiences, two predicates: the internal
`isTransientForPoll` can retry an uncertain read that the public `isTransient`
cannot safely recommend replaying for an arbitrary operation.

## The `mandala` CLI

The same package provides commands for computers, templates, snapshots, webhooks, secrets,
account quota, historical usage, and agent runs, with their threads and
background runs. Some of the API has no command
yet, and is in the SDK and the MCP server only:
[desktop input](#driving-the-desktop) (clicks, typing, keys, scrolling,
dragging, pasting), [windows](#windows) and the [clipboard](#clipboard);
[execution records](#independent-execution-reads),
[retained output and results](#retained-results-and-nominated-artifacts)
(`computers exec --retain-output` keeps a result, but no command reads one
back), [activities and signals](#retained-history-and-platform-signals); and the
computer [event stream](#events). The CLI requires Node 22+;
importing the SDK does not import the CLI or its terminal dependencies.
Installed with Homebrew or the installer script (see [Install](#install)),
`mandala` is on your PATH. With the package installed in a project, run
`npx mandala`. Without installing anything, prefix each `mandala` command with
`npx --package=mandala-computer`, as here:

```sh
npx --package=mandala-computer mandala --help
npx --package=mandala-computer mandala manifest
npx --package=mandala-computer mandala computers list --json
```

Requests use the credential precedence described above. Global `--profile` reaches
every authenticated command, including `account`, `usage`, SSH and SCP. Agent
runs use `MANDALA_MODEL_KEY`, your model-provider key, when it is set; without
it they spend the account's AI credits. Account, usage and credits reads need
no model key.

`mandala login [--profile name] [--workspace name] [--base-url URL]` always starts
an explicit anonymous browser approval, even if an API-key environment variable
exists. Its destination is the explicit profile, `MANDALA_PROFILE`, the existing
saved default, or `default` for a first unnamed login. Replacing a profile
preserves other profiles and the existing default. Login uses HTTPS by default;
local development HTTP must explicitly name a loopback base through `--base-url`
or `MANDALA_BASE_URL`. Bootstrap requests go to the control-plane origin's
`/api/auth/device/start` and `/api/auth/device/poll`, outside the bearer API path.
They do not follow redirects.

Run inside a Mandala computer, login first asks for that computer's guest
identity token (see [Guest tokens](#guest-tokens)), waiting at most 1.5 seconds,
and sends it as `Authorization: Bearer` on the start request only. The start is
then counted against that computer's own login allowance rather than one shared
with other computers. The token is sent only when it was issued for the login's
own origin; it is never sent on polling, printed or saved. Anywhere else, or if
the token cannot be fetched (guest tokens off, a timeout, an unexpected answer),
login starts without it.

The CLI waits at least the advertised interval, respects slowdown/backoff and
stops at the original ten-minute expiry. Ctrl-C stops waiting and attempts one
bounded cancellation. An interrupted connection or failed local save can happen
after a key was issued: check and revoke the device-named key in Settings before
a fresh explicit login. The CLI never automatically issues another key.

Saving uses a short exclusive lock only after approval, rereads the store under
that lock, and atomically replaces a flushed private temporary file. Cancellation
before replacement preserves the old file; after replacement the CLI reports
saved state. A lock timeout never steals another writer's lock. If an abandoned
`~/.mandala/.credentials.lock` remains, stop all login processes and verify that
no writer is active before manually removing that owned regular lock file.
Never remove an unfamiliar or unsafe lock path merely because a login timed out.

`mandala logout [--profile name]` forgets one saved profile: the one `--profile`
or `MANDALA_PROFILE` names, else the default. It changes only this machine, under
the same lock as a login, and needs no network. **The key it held stays valid**
until it is revoked — under Credentials in the dashboard, or with
`mandala api-keys revoke <id>` from a key that can manage keys — and logout prints
its id for that. Removing the default while other profiles remain makes the first
of them by name the default, and says so; removing the last one removes the file.
With no profile saved at all it says `Not logged in; nothing to remove.` and exits
0. A profile that is not saved while others are is an error (`not_logged_in`) and
writes nothing. An API key in `MANDALA_API_KEY` is untouched and still
authenticates every command.

`login --json` puts the URL/code and progress on stderr. Its final stdout envelope
contains only `profile`, `base_url`, `account`, `scope`, and `saved: true`. It does
not return the device secret, API key, or full credentials file.

### Discover commands and flags

`mandala --help`, `mandala computers --help`, and
`mandala computers exec --help` show progressively narrower help. Every command
accepts `--help` (`-h`), `--json`, and `--profile`. Help, `version` (also
`mandala --version`), manifest, and completion need neither credentials nor
network access and never prompt for input; `logout` needs no network.

| Command group | Available commands |
| --- | --- |
| `closure` | `get`, `cancel` |
| `computers` | `list`, `create`, `get`, `start`, `stop`, `suspend`, `restart`, `delete`, `clone`, `rename`, `resize`, `move`, `idle-suspend`, `end-time`, `browser-proxy set`, `browser-proxy clear`, `browser-proxy get`, `egress-proxy set`, `egress-proxy clear`, `egress-proxy get`, `guest-token`, `urls list`, `urls create`, `urls update`, `urls rm`, `gateway list`, `gateway create`, `gateway rm`, `secrets get`, `secrets set`, `view`, `screenshot`, `exec`, `exec-poll`, `exec-kill`, `wait` |
| `sizes` | `list` |
| `templates` | `list`, `get`, `validate`, `publish`, `build`, `watch`, `retire`, `schema` |
| `builds` | `list`, `get`, `progress` |
| `snapshots` | `list`, `create`, `restore`, `clone`, `delete`, `holdings`, `schedule get`, `schedule set`, `schedule clear`, `retention` |
| `webhooks` | `list`, `create`, `get`, `update`, `delete`, `rotate`, `test`, `deliveries` |
| `secrets` | `list`, `set`, `get`, `rm` |
| `api-keys` | `list`, `create`, `revoke` |
| `operations` | `list`, `get`, `wait` |
| `moves` | `list` |
| `workspaces` | `list`, `get`, `members`, `create`, `rename`, `rm`, `use`, `current` |
| `files` | `list`, `upload`, `download` |
| `artifacts` | `get`, `export`, `download`, `rm` |
| `agent` | `run`, `chat`, `resume`, `runs list`, `runs get`, `runs cancel`, `threads list`, `threads get`, `threads delete`, `schedules create`, `schedules list`, `schedules get`, `schedules update`, `schedules pause`, `schedules resume`, `schedules delete` |
| `ssh-key` | `list`, `add`, `rm` |
| Top-level commands | `login`, `logout`, `whoami`, `version`, `account`, `usage`, `billing`, `credits`, `ssh`, `ssh-access`, `ssh-config`, `terminal`, `scp`, `manifest`, `completion` |

Command-specific flags follow the command name. Flags with values accept
`--name value` or `--name=value`; boolean flags take no value. Repeat only flags
marked repeatable, such as `--env`, `--event`, and webhook `--computer` filters.
Use `--` before a positional argument beginning with a dash. Unknown commands,
unknown flags, and conflicting arguments fail instead of being ignored.

`mandala manifest` prints a JSON command tree by default. Its `schema_version` is
`2`; each entry in `commands` describes the command's `path` array, its
`arguments` (each marked `required` or not), `flags` with types and constraints,
`json_mode` (`finite`, `ndjson`, or `unsupported`) and `requires_credentials`
(false for `login`, which obtains them, and for the commands that work
offline). A flag the command cannot run without is marked `required`, `--yes`
on `workspaces rm`, `artifacts rm` and `agent threads delete` included. `ssh` also carries
`passthrough`: everything after its computer goes to `ssh` unless `--setup` came first. Flags with aliases, choices, repetition, or conflicts
carry those properties. Conditional SDK requirements also appear in command help
and the sections below. The manifest reports `terminal` and `ssh` as unsupported in
JSON mode: `terminal --json` and `ssh --json` return an error, with exit status
2, before resolving a computer or connecting (`ssh --setup --json` is a finite
result).
`mandala manifest --json` wraps the tree in the finite result envelope below.

Shell completion scripts come from the same command inventory:

```sh
mandala completion bash
mandala completion zsh
mandala completion fish
```

Each command prints a script to stdout. Save or source it according to your shell's
completion setup; the CLI does not edit shell files or install completions.
`--json` returns the script as `data.script` alongside `data.shell`.

### Who you are, and API keys

```sh
mandala whoami                      # person, account, role, workspace, key
mandala api-keys list               # your keys this key can reach; never the keys
mandala api-keys create --name ci   # prints the new key, once, alone on stdout
mandala api-keys create --name ci --workspace wsp-...
mandala api-keys create --name job --expires-in 2 --computer vm-...   # or --expires-at TIME
mandala api-keys revoke key-...
```

`whoami` needs no permission. The three `api-keys` commands need the calling
key to be allowed to manage keys, which only a signed-in dashboard session turns
on (Settings → Credentials → API keys → the key's menu → **Allow managing
keys**); without it they fail with the platform's own sentence, which says where
to allow it (`--json`: `error.code` `permission_denied`, status 403). A key
minted from the CLI never has the permission. `create` prints only the key on
stdout, so `KEY=$(mandala api-keys create --name ci)` captures it, and writes
what it made and the warning to stderr; `--json` answers the platform's object,
with the key under `raw`. It is shown once.

### Operations

```sh
mandala operations list --computer demo    # newest first; --limit, --cursor
mandala operations list --idempotency-key KEY   # the operation a keyed call started
mandala operations get op_...
mandala operations wait op_...              # exit 0 on succeeded
```

`operations list` shows one page as a table of ids, kinds, states, computer ids,
creation times and failure details. When older operations remain, stderr shows
the next cursor; repeat the command with `--cursor` and that cursor, keeping the
same filters and page size. `--json` keeps the existing `operations` and
`next_cursor` object under `data`.

`wait` exits non-zero with `error.code` `operation_failed` when the operation
failed; the operation itself, with the platform's `error.code`, is under
`error.details.operation`. `succeeded` means the platform's step finished, not
that the desktop has booted — follow with `computers wait`.

A failed command's error carries what is needed to find out how a call whose
answer was lost ended, when present: `idempotency_key`, `operation_id` and
`request_id` in the `--json` error object, and a second `mandala:` line on
stderr naming them and the command to run next.

Every command whose call is keyed takes `--idempotency-key KEY` (1 to 255
printable ASCII characters, no space) and sends it instead of a key of its own:
`computers create`, `start`, `stop`, `suspend`, `restart`, `clone`, `delete`,
`rename`, `resize`, `move --ram-mb`, `idle-suspend`, `end-time`, `browser-proxy set` and `clear`,
`egress-proxy set` and `clear`, and `snapshots restore` and `clone`. So a
command whose answer was lost, and whose error named a key, can be sent again
with that key: the platform does not carry one key out twice. What a resend
answers depends on how the first call ended; the SDK's [Operations](#operations)
says which answer means what. Any other command refuses the flag, naming those
that take it; `operations list --idempotency-key` stays a filter.

```sh
mandala computers start workbench --idempotency-key start-workbench-1
```

### Workspaces

```sh
mandala workspaces list                   # oldest first; a scoped key sees its own
mandala workspaces get wsp-...             # or its name, as computers take one
mandala workspaces members wsp-...        # needs a key not confined to a workspace
mandala workspaces create customer-acme    # needs an owner's account-wide key
mandala workspaces rename customer-acme customer-acme-prod
mandala workspaces rm customer-acme-prod --yes  # revokes the keys confined to it, deletes its webhook subscriptions
```

`workspaces list` shows ids, names and creation times in a table, preserving the
platform's order. `--json` returns the full workspace objects as an array under
`data`.

`rename` and `rm` take a name or an id, as `get` does. `rm` does nothing without
`--yes` (`confirmation_required`), because deleting a workspace revokes every
API key confined to it; its answer's `revoked_keys` says how many. Webhook
subscriptions confined to the workspace (those created with a key scoped to it)
are deleted in the same step, with every delivery record they hold; the answer
does not count them, and account-wide subscriptions are not affected. A
workspace that still holds computers or active secrets cannot be deleted: the
platform refuses it (`conflict`, 409) saying how many, and nothing is deleted or
revoked. Move its computers with `computers move COMPUTER --workspace ID` or
delete them, and explicitly delete its active secrets first. A secret refusal
preserves `reason: "unsupported"` in `--json` output and is not retried
automatically. Deleted secrets do not block workspace deletion. One that a
computer, credential gateway or egress proxy still uses keeps counting toward
the account's limit of 1000 secrets until nothing uses it; one nothing uses
frees its place when it is deleted. An id the key cannot see is `not_found`, the
same as one that does not exist.

#### A default workspace per profile

```sh
mandala workspaces use research      # by name or id; saved for this profile only
mandala workspaces current           # which workspace applies, and why
mandala workspaces use --clear       # back to account-wide
```

`workspaces use` saves a default workspace for the saved profile in use
(`--profile`, `MANDALA_PROFILE`, else the default). `secrets list`, `set` and
`rm`, `api-keys create`, `computers create` and `computers list` then use it
whenever `--workspace` is not given, and say so in one stderr line; an
explicit `--workspace` always wins, and
`workspaces use --clear` is the way back to account-wide (there is no
per-command override). A `computers create` in a workspace looks up each
`--secret` and `--secret-file` name in that workspace's own secrets first and
then in the account-wide ones, so a name both hold binds the workspace's; a
name in either that is another secret's id in either is refused as
ambiguous. The workspace is resolved through the API, as `get`
resolves it; no key is minted, and the profile's key and scope are unchanged.

The default lives in `~/.mandala/defaults.json` (mode 0600, written under its
own `.defaults.lock` with the same checks as `credentials.json`), keyed by
profile and by the account the profile was logged in to: after a login to
another account it is ignored, and `workspaces current` says so.
`credentials.json` is never changed, so an older CLI or SDK reading it is
unaffected. A `defaults.json` that cannot be read (not valid JSON, another
version, or readable by others) is ignored with a note by `secrets list` and
`computers list`, which only read. `secrets set`, `secrets rm`, `api-keys
create` and `computers create` refuse instead, sending nothing, rather than act
account-wide: pass `--workspace`, or fix or
delete the file. It is never overwritten: `workspaces use` asks you to delete
or fix it. `logout` removes the profile's default as well.

A profile whose key is confined to a workspace already has that one:
`workspaces use` of another is refused (log in again without `--workspace` for
an account-wide key), and of its own saves nothing. With `MANDALA_API_KEY` set
there is no profile to save a default in, so `workspaces use` is refused and no
default applies.

`workspaces current --json` answers `{ profile, workspace: { id, name } | null,
source }`, where `source` is `key` (the key is confined to it), `profile` (the
saved default) or `none` (account-wide). It needs no network.

### Account quota and historical usage

```sh
mandala billing                 # plan, this period's totals, the computers that ran longest
mandala billing --json          # { account, usage }: the two reads below, whole
mandala account
mandala account --json
mandala usage
mandala usage --from 2026-08-01T00:00:00Z --to 2026-09-01T00:00:00Z --json
mandala credits                 # AI credits: balance, lots, this period's grant, the newest ledger page
mandala credits --before 41 --limit 100 --json
```

`credits` reads the account's AI credits through `client.credits.read()`:
available credits beside the balance, held credits and debt, whether the account
is frozen, this period's grant, the live lots, and one page of the ledger, newest
first, ending with the `--before` that reads the next page. Human output shows
exact dollars; `--json` keeps the platform's integer micros (`balance_micros`,
`next_before`). `--before` must be a positive whole number and `--limit` 1 to
100, checked before any request. A workspace-scoped key is refused, since the
ledger is the whole account's.

`billing` is one screen over the two reads below, with no API of its own: the
plan and its limits from `account`, then the current billing period from
`usage` — its totals, how far it is settled, the same completeness caveats, and
the five computers with the most run hours (or a note when the breakdown is
withheld for the credential). With `--json`, `data` is `{ "account": ...,
"usage": ... }`, each exactly what `account --json` and `usage --json` print.

`account` reads instantaneous account-wide quota through `client.account.read()`.
It takes no arguments or account/computer selectors. The report includes the
plan, pool ceilings, per-computer maxima, Windows and macOS capability, observed consumption,
and remaining headroom. Configured vCPU and disk include stopped computers;
running/reserved RAM is a separate pool. Disk is in GiB, RAM in MiB, and indexed
snapshot storage in exact bytes. Snapshot storage excludes in-flight capture
reservations, so its remaining headroom does not predict capture admission.

Check `complete.computers` and `complete.snapshots` independently. An incomplete
group has explicit `null` consumption and remaining fields, and human output
labels them `unknown`. A complete empty inventory has numeric zeros; a zero plan
ceiling is a real limit. Usage above a ceiling stays visible even when remaining
headroom is zero. `observed_at` is the observation time, and `advisory: true` means
headroom is not a reservation or host-capacity guarantee and can change immediately.
This read performs no lifecycle actions.

`usage` reads historical metering through `client.usage.read()`. Omit both bounds
to use the API's current billing-period window (the period so far, at most its
most recent 62 days). `--from` and `--to` independently
accept RFC 3339 timestamps with a time zone, including offsets and fractional
seconds; valid strings are sent unchanged. Invalid timestamps and equal or
reversed explicit bounds fail before a request. Send both bounds for a closed
period, since an omitted `from` defaults to the current billing period's start.
The API enforces retention and window limits and caps future end times; the
returned `from` and `to` identify the window actually measured. `period` still
describes the account's current billing period.

Historical totals retain run hours, vCPU-hours, RAM GB-hours, disk GB-hours and
GB-months, snapshot GB-hours and GB-months, and the per-computer breakdown.
Check `degraded` and `unmetered` before using the numbers: both mean totals may
be too small. A degraded read can recover on retry, unless the window includes
history that was written off; retrying alone does not recover unmetered usage.
macOS computers are in none of these figures, and neither flag is set for it.
`breakdown: false` means computer details were withheld for the credential, even
though account totals are present. It differs from a complete empty breakdown.
`reported_through` identifies the last UTC day settled for billing; the CLI
emits `null` when none of the window has settled.

Both commands return one finite JSON envelope with the typed SDK's fields in
`data`, spelled in the API's snake_case (`observed_at`, `per_computer`,
`reported_through`) and excluding the SDK's duplicate `raw` payload. Partial reports
remain successful reads with their completeness fields intact. Failed or malformed
reads return an error and exit nonzero. Human output explains the same caveats
before the figures. These reads support the usual cancellation and redaction rules.

### Account closure

```sh
mandala closure get             # whether the account is scheduled to be closed, and when
mandala closure get --json
mandala closure cancel          # keep the account; says what became of renewal
mandala closure cancel --json
```

`closure get` reads `client.account.closure()` and prints where the closure
stands: `none`, or `scheduled` with when it was asked for, by whom, when the
account will be deleted and how to cancel, or `in progress` once the deletion
has started. `closure cancel` calls `client.account.cancelClosure()` and says
what it did: the account is kept, nothing in it was deleted, and what became
of the subscription's renewal (back on, being turned back on, ended, or
unchanged). With `--json`, `data` is the decoded fields in the API's
snake_case; the cancel's includes `renewal`.

Both need an owner's account-wide key. No command asks for a closure: an
owner does that in the dashboard. A refusal prints the platform's sentence and
its code, exits nonzero, and under `--json` carries the code as
`error.api_code`: `ACCOUNT_CLOSURE_NOT_REQUESTED` when there is nothing to
cancel, `ACCOUNT_CLOSURE_IN_PROGRESS` when the deletion has started and can no
longer be cancelled, `ACCOUNT_CLOSURE_DISABLED` where closing an account from
the dashboard is not offered. A 503 on the cancel means it was not recorded
and the closure is still scheduled: run it again.

### Computers and remote commands

Computer operands accept an ID or a unique name. An exact ID takes precedence,
including IDs absent from the default inventory. When no listed ID matches,
the CLI checks the direct ID endpoint before accepting a name. Only a 404 from
that lookup permits name fallback, and the inventory must be complete. Other
lookup failures stop the command. A value shaped like a computer ID (`vm-` and
twelve lowercase hex digits) never falls back to a name: its 404 is the answer,
so a command meant for a deleted computer cannot reach another computer named
after its ID. Ambiguous names fail with the matching IDs so you can select one
explicitly.
The `--computer` filter of `operations list`, `moves list` and `snapshots list`
takes a name or an ID. A value shaped like a computer ID (`vm-` and twelve
lowercase hex digits) is that ID, never looked up or matched against names, so a
deleted computer's rows are found by its ID; a name that matches no computer is
sent as typed, with a note on stderr. Webhook filters that say `--computer` take
IDs.

`computers list` shows ids, names, host status, lifecycle state, configured CPU,
RAM (MiB), disk (GiB), and workspace ids in a table. Missing values appear as
`-`; status and lifecycle state are separate because a live computer can be
stopped. A partial inventory has a warning on stderr, even when no computers
were returned or the shortfall is unknown. `--json` retains the full public
computer objects under `data.items` and the `data.incomplete` marker. Scripts
should use `--json` for machine-readable output.

```sh
mandala computers list                         # readable table; --json for full objects
mandala computers create --name workbench --template base --cpu 2 --ram-mb 4096 --disk-gb 40
mandala computers create --name agent --secret OPENAI_API_KEY --secret-file GH_TOKEN --path gh
mandala computers create --name ci-runner --workspace wsp-0123456789ab   # into a workspace
mandala computers list --workspace unassigned --json                    # or a workspace id
mandala computers wait workbench --until guest --timeout-ms 180000 --poll-ms 2000
mandala computers get workbench
mandala computers screenshot workbench -o screen.png --fresh
mandala computers screenshot workbench -o corner.jpg --fresh --region 0,0,640,400 --scale 0.5 --format jpeg --quality 60
mandala computers exec workbench -c 'uname -a' --timeout 60
printf 'pwd\nls -la\n' | mandala computers exec workbench
mandala computers exec workbench -c 'make build' --cwd /home/user/project --background --json
mandala computers exec-poll workbench 4242                  # new output; exits 0 while it runs
mandala computers exec-kill workbench 4242
mandala computers exec workbench -c 'make test' --retain-output
mandala computers wait workbench --until desktop
mandala computers idle-suspend workbench 120                 # or off, or default
mandala computers create --name scratch --ends-in 4          # or --ends-at 2026-01-31T18:00:00Z
mandala computers end-time workbench 8                       # hours, a time, or clear
mandala computers rename workbench build-box
mandala computers create --name via-proxy --browser-proxy http://proxy.example.com:3128 --browser-proxy-bypass '<local>,*.internal'
mandala computers create --name direct --template acme/web --no-browser-proxy  # decline a template's default proxy
mandala computers browser-proxy set workbench socks5://127.0.0.1:1080 --bypass example.com
mandala computers wait workbench --until browser-proxy
mandala computers browser-proxy clear workbench
mandala computers create --name locked-down --egress-proxy https://proxy.example.com:3128 --egress-proxy-credentials csec-0123456789abcdef
mandala computers egress-proxy set workbench socks5://proxy.example.com:1080 --no-credentials
mandala computers wait workbench --until egress-proxy
mandala computers egress-proxy clear workbench
mandala computers stop build-box && mandala computers resize build-box --cpu 4 --ram-mb 8192
mandala computers move build-box --ram-mb 65536 --wait      # after resize answered move_required
mandala computers move build-box --workspace wsp-0123456789ab
mandala computers move build-box --workspace unassigned
mandala moves list --computer build-box
mandala computers view build-box
mandala computers secrets get workbench
mandala computers stop workbench && mandala computers secrets set workbench --secret OPENAI --as OPENAI_API_KEY --secret-file GH_TOKEN --path gh
mandala computers secrets set workbench --secret OPENAI --as OPENAI_API_KEY --keep-revision
mandala computers secrets set workbench --clear
```

Create starts the computer by default; `--no-start` leaves it stopped. It returns
after provisioning responds. Use `computers wait` for readiness: `built` waits
for the disk copy (on a macOS computer, for the boot to end), `running` waits
for the VM, `guest` waits for the guest
agent, `desktop` waits until the desktop session is logged in and takes
commands (a few seconds after `guest`: an `exec --desktop` sent in between is
refused; at once for a computer with no Linux desktop to wait on), `secrets` waits until a computer's bound secrets have reached its
desktop (at once for one with none bound), `browser-proxy` waits until its
browsers have its proxy (at once for one with none), and `egress-proxy` waits
until its host holds the egress proxy's credentials (at once for one with none).
The default is `running`. `--timeout-ms` bounds the readiness wait and
`--poll-ms` controls its polling interval; neither changes the initial computer
lookup's request budget. The SDK also provides [`computers.launch()`](#use) for
creating and waiting in one call.

`--secret SECRET` binds a secret from the store (`mandala secrets set`) as an
environment variable in the computer's desktop session, and `--secret-file
SECRET` as a file under `/run/mandala-secrets/user/files` (macOS:
`/var/run/mandala-secrets/files`). `SECRET` is a name
or an id in the default scope. The variable's name, or the file's name in that
directory, is the secret's own name, or the one `--as VAR` or `--path FILE`
gives directly after it:
`--secret OPENAI --as OPENAI_API_KEY --secret-file GH_TOKEN --path gh`. Each
`--as` goes right after its `--secret` and each `--path` right after its
`--secret-file`; one anywhere else (first, after the other kind, twice for one
binding, or with another option in between) is refused, and never quoted. Both
repeat. `--as` and `--path` only ever name where the value goes, never the
value itself; the value only ever goes in through `secrets set`. A name that
looks like a value rather than a name (see below) is refused before anything is
sent and never quoted: `--as "$GITHUB_TOKEN"` would otherwise send the token as
the variable's name. `--no-value-check` sends such a name as typed. The check
is a guess and misses some values, so the create prints every `--as` or
`--path` name as `[REDACTED]`, in its output and in any error it fails with;
`computers get` shows it. What is typed as the secret is never quoted either,
since it may be the value (`--secret "$GITHUB_TOKEN" --as GITHUB_TOKEN`, the
two swapped): an error names the binding by its flag and position alone, and
quotes the secret only once it matched a stored name or id. Two bindings
of one secret, or into one variable or file, fail before anything is created.
An id the default scope does not list, such as one of a workspace's secrets, is
sent as it is and needs its `--as` or `--path`. A name that matches nothing
fails before anything is created. The secrets reach the desktop a few seconds
after the computer runs: `computers wait --until secrets` waits for them.

`computers secrets get COMPUTER` prints what a computer is bound to: each
secret's id and revision and the variable or file it is bound as, and the
list's `version` — never a value, which a binding does not hold.
`computers secrets set COMPUTER` REPLACES that whole list with the bindings
given, spelled and checked exactly as `computers create` takes them above
(`--secret`, `--as`, `--secret-file`, `--path`, `--no-value-check`), and prints
the new list with every typed name as `[REDACTED]`; `--clear` removes every
binding. For a computer in a workspace, a name is looked up in that
workspace's own secrets first and then the account-wide ones, as
`computers create --workspace` does, and a name in either that is another
secret's id in either is refused. A binding records each secret's latest
revision; `--keep-revision` instead keeps the revision the computer holds now
for every secret it is already bound to (a secret new to it still gets the
latest). It reads the
bindings first and sends the list's `version` with the change, so a change
made in between is refused rather than overwritten. The platform refuses a running computer's first binding (stop it
first), and any change while a delivery or another operation holds the
computer; its refusal is printed as it came. New values reach the desktop at
the next start or restart; a macOS computer with secrets bound cannot be
restarted, so stop it and start it.

`computers view` needs no VNC password: the desktop on that page is behind your
dashboard sign-in. There is deliberately no command that prints a desktop
password — the API does not return one.

`SECRET=VAR` and `SECRET=FILE` still work but are deprecated, and print a
one-line warning on stderr that never repeats what follows the `=`. The part
after the last `=` names the target, which is where a value typed by mistake
would land, so that form keeps its guard: an error never quotes anything after
the first `=`, nor what precedes it (it names the binding by flag and
position), and a target that looks like a value rather than a name (a known token
prefix such as `ghp_` or `sk-`, an AWS key id, a UUID, or a long random-looking
string) is refused before anything is sent. The check is a guess, the same one
`--as` and `--path` get; a real name it refuses (one holding a hash, say) goes
through as typed with `--no-value-check`, which still holds it to the naming
rules. A variable or file typed after `=` prints as `[REDACTED]` in the
create's output and in any error the create fails with; `computers get` shows
it.

`--browser-proxy URL` sends the new computer's browsers through a proxy, and
`--browser-proxy-bypass` lists the hosts they reach directly, comma-separated or
repeated. `computers browser-proxy set COMPUTER URL [--bypass LIST]` replaces a
computer's proxy and `computers browser-proxy clear COMPUTER` removes it. With
`--wait` either returns once the computer's browsers have the change; a stopped or
suspended computer gets it as it starts, which is said on stderr. `computers
browser-proxy get COMPUTER` and `computers egress-proxy get COMPUTER` read the
setting, and whether it is in effect yet. The
platform decides which URLs and entries it accepts, and its refusal is printed
as it is.

`--egress-proxy URL` sends ALL of the new computer's outbound TCP through a
proxy (see [A proxy for all outbound traffic](#a-proxy-for-all-outbound-traffic)),
and `--egress-proxy-credentials SECRET_ID` names the secret holding its
`user:password`; it needs `--egress-proxy`, and the secret is not bound to the
computer. `computers egress-proxy set COMPUTER URL [--credentials SECRET_ID |
--no-credentials]` replaces a computer's egress proxy and `computers
egress-proxy clear COMPUTER` removes it. Given neither credentials flag, `set`
keeps the proxy's current credentials when the server is unchanged, and refuses
a new server rather than send them there; `browser-proxy set` follows the same
rule.

`--size` selects a named size and cannot be combined with `--template`, `--cpu`,
`--ram-mb`, `--disk-gb`, or `--template-transfer`. A preparation token is accepted
only with the original nonempty `--template`; see [Your own templates](#your-own-templates)
for how to handle a preparation refusal.

Exec takes `-c`/`--command` text, or else reads the command from piped stdin.
With `-c`, stdin is never read, so a pipeline or CI step whose stdin stays open
does not hang. It preserves the command text and rejects empty input. On a
Windows computer the command must be a single line, so a script of several lines,
piped or given with `-c`, is refused with a 400: join commands with `&` or `&&`,
or upload a batch file and run it. A trailing newline is fine. It does not
prompt on a terminal. `--timeout` is a foreground execution limit in
**seconds**, defaults to 30, and accepts integers from 1 through 600. It cannot
be combined with `--background`. `--cwd`, repeatable `--env NAME=VALUE`, and
`--desktop` apply to either execution mode. Windows and macOS computers support
neither `--background` nor `--desktop`.

Without `--json`, foreground exec writes the guest's stdout and stderr bytes to
the corresponding local streams. With `--json`, both are inside the result:
`stdout_base64` and `stderr_base64` preserve bytes; `stdout_text` and `stderr_text`
provide UTF-8 decoding. Foreground results also include `exit_code`, `timed_out`,
`out_truncated`, `err_truncated`, `truncated`, and `ok`. Truncation is reported even
when the remote command exits zero; success does not mean all output was captured.
Background exec returns a handle including `pid`, `running`, output, and available
execution metadata. Starting it successfully does not mean the command has
finished. `computers exec-poll COMPUTER PID` prints what it has written since the
last read (stdout and stderr to the local streams, or base64 and decoded text
under `--json`, with `running` and `exit_code`) and a line on stderr saying
whether it is still running. The output is a cursor, not a buffer: each poll
hands over only what is new, and while the platform says more is waiting the
command reads on, up to 16 reads, before it says to poll again. If one of those
later reads fails, what was already read is still printed (or kept in the
`--json` result, with `more: true` and the failure as `drain_error`) and the
command exits 1 (130 when cancelled): run `exec-poll` again for the rest.
`exec-poll` exits 0 while the command runs, and once it has finished exits with its status
as foreground exec does (0 through 255, or 1 when it is unknown), so a script
polls until `--json`'s `running` is false.
`computers exec-kill COMPUTER PID` kills it and everything it started, prints
what it wrote that was not read yet, and exits 0.

`--retain-output` (foreground only) asks the platform to keep the command's
output as a retained result; its id is `result_id` in the `--json` result, and a
line on stderr names it otherwise.

Screenshot always writes the image bytes to the required `-o`/`--output` file.
Its JSON result reports `{ "path": "screen.png", "bytes": 12345 }`; it never
embeds or JSON-encodes the image. On a suspended computer the image is the frame
saved as it was suspended, not a live capture: the result then carries
`"suspended": true`, and without `--json` a note says so on stderr. A suspended
macOS computer has no saved frame: the command fails with the platform's 409
(`reason` `unavailable`) and writes no file, so run `computers start` first.
`--width` scales the requested image, and `--fresh` requests a new capture.
`--region X,Y,WIDTH,HEIGHT` crops in screen pixels, `--scale` shrinks by a
factor (not with `--width`), `--format` picks `png` or `jpeg`, and `--quality`
sets a JPEG's quality.

`computers rename COMPUTER NAME` changes only the label. `computers resize`
takes any of `--cpu`, `--ram-mb` and `--disk-gb`, and needs the computer
stopped; disks grow only. A size its host cannot run fails with the error code
`move_required`; when another host in the region can run it, a second line on
stderr gives the `computers move` command that goes there.

`computers move COMPUTER --ram-mb N [--cpu N] [--disk-gb N]` is that move: it
copies the stopped computer to another host in its region and applies the new
size there. `--ram-mb` is required, as the size that did not fit; the others
are left alone unless given. It prints the move as it was accepted (`state`,
`live`, the target `cpu`, `ram_mb` and `disk_gb`, `started_at`); `--wait` waits
for it to finish (`--timeout-ms`, default 15 minutes, and `--poll-ms`) and
exits 0 only when its `state` is `done`. The other three ends exit 1 with a note:
`moved` (it is on the new host at its OLD size; resize it again there),
`failed` (nothing changed; one cause is starting the computer before the copy
began: stop it and run the command again) and `lost` (read the computer). Leave
the computer stopped until the move ends. One move runs per
account at a time. `moves list` prints the moves still running and those
finished in the last day, one row per computer; `--computer` keeps one
computer's, by name or id.

`computers move COMPUTER --workspace ID` changes workspace membership and prints
the updated computer; `--workspace unassigned` removes it from its workspace.
The destination is always explicit: the saved profile's default is never used
for a move. This mode needs an account-wide credential with member or owner
access and the stopped computer prerequisites described under [Workspaces](#workspaces).
It refuses `--ram-mb`, `--cpu`, `--disk-gb`, `--wait`, `--timeout-ms`, `--poll-ms`
and `--idempotency-key` before making requests.

`computers idle-suspend COMPUTER MINUTES` sets how long a computer may sit idle
before its host suspends it: a number of minutes up to 10080 (a week), `off`
never to suspend it (how many computers may be pinned that way depends on the
plan), or `default` to follow the host's own window again.
`computers end-time COMPUTER WHEN` sets when the host stops a computer, keeping
its disk: a number of hours from now (fractions allowed), an RFC 3339 time, or
`clear` to remove it. `computers create --ends-in HOURS` or `--ends-at TIME` sets
one at create, at least 10 minutes and at most 366 days ahead.
`computers view` opens the computer's page in the dashboard, beside the API
the CLI talks to, and prints its URL; `--no-open` only prints it. The page uses
your browser's own dashboard sign-in, so the URL carries no credential.

Lifecycle commands act on the specified computer. `computers stop --force`
forces power off. `computers start --resume-only` resumes only if a saved session
exists; on a stopped computer with none it succeeds without booting, so check the
`status` it prints. `computers delete` keeps snapshots unless you pass both
`--delete-snapshots` and `--expect FINGERPRINT`. Obtain and inspect the fingerprint
with `snapshots holdings`; the CLI never selects a purge fingerprint for you.
The result reports `ok`, `computer_deleted`, `snapshots_deleted`, `purge` and
`error`. A purge the platform could not finish — copies still queued, or some
refused — answers `ok: false`, and the command then exits 1 (with a note on
stderr without `--json`): read `snapshots holdings` again before retrying.

### Templates, snapshots, webhooks, and secrets

```sh
mandala sizes list                                  # the names computers create --size takes
mandala templates list
mandala templates validate ./devbox.yaml
mandala templates publish ./devbox.yaml --json
mandala templates get system base --version 1.2.0
mandala templates build ./devbox.yaml --no-reuse --json
mandala templates watch bld-example --json
mandala templates schema > mandala-v1.schema.json   # point an editor at the file
mandala builds list --allow-partial
mandala builds get bld-example
mandala builds progress bld-example                 # step by step, read once
mandala snapshots list --computer workbench --include-unfinished --json   # a name or an id
mandala snapshots create workbench --name before-upgrade
mandala snapshots schedule set workbench --hour 4 --minute 30 --tz UTC
mandala webhooks create https://hooks.example.com/mandala --event computer.ready --json
mandala webhooks deliveries whk-example --json
mandala webhooks deliveries whk-example --state exhausted --limit 50 --before whd-example
mandala secrets list --workspace ws-example
mandala secrets get OPENAI_API_KEY                   # metadata only, never the value
printf %s "$OPENAI_API_KEY" | mandala secrets set OPENAI_API_KEY
mandala secrets set KUBECONFIG --keep-newline < ~/.kube/config
mandala secrets rm OPENAI_API_KEY
```

`sizes list` prints each named size's `id`, `label`, `template`, `cpu`,
`ram_mb`, `disk_gb`, whether your plan `allowed` it, and the `cheapest_plan` that
does; pass the `id` to `computers create --size`.

Template validate, publish, and build read a file, or `-` for piped stdin. Build
returns a job immediately; pass the returned `id` to `templates watch` to stream
its progress. Invalid validation results and failed builds exit nonzero. Get and
retire take separate namespace and name operands; `--version` selects a specific
version. Retire without `--version` retires every version of that template name.

Snapshot create and delete wait for completion by default. Both accept
`--timeout-ms`, `--poll-ms`, and `--no-wait`. With `--no-wait`, capture may return
`state: "capturing"`; deletion reports `accepted: true, waited: false`. Acceptance
is not proof of completion. `snapshots restore` restores the specified snapshot,
waits for it to finish (on a macOS computer, only until its boot has started:
poll the computer while it reads `building`), and prints the `operation_id` it
recorded; it takes
`--timeout-ms`, `--poll-ms` and `--no-wait` too, and with `--no-wait` prints
`running: true` for a restore still under way;
`snapshots clone SNAPSHOT --name NAME` creates a new computer from one; add `--disk-only` to build
a memory snapshot's clone from its disk (it ends its build stopped), or
`--inherit-secrets` to resume one of a computer that
held secrets (the output's `memory_dropped` says when a session did not come across). Schedule set
takes each time flag left out (`--hour`, `--minute`, `--tz`) from the computer's current schedule,
and uses 04:00 UTC only when the computer has no schedule; `--disabled` keeps the current window
and stops capture, so a later `schedule set` without time flags turns the same window back on.
`schedule clear` removes it. Retention is read-only.

Webhook create accepts repeatable `--event` and `--computer` filters,
`--description`, and `--disabled`. Update replaces supplied filters; use
`--all-events` or `--all-computers` to clear one, and `--enable` or `--disable`
to change delivery state. Create and rotate print the newly returned signing
secret **once** in the result, with a reminder on stderr. Save that result: get
and list do not return the secret. `webhooks test` queues a delivery; inspect
`webhooks deliveries` to learn whether it was delivered. `webhooks deliveries`
prints one page, newest first (the newest 100 by default): `--state` keeps one
state (`pending`, `in_flight`, `delivered`, `exhausted` or `dropped`),
`--limit` takes 1 to 100, and `--before` takes the last delivery id of the
previous page for the page before it.

`secrets set NAME` reads the value from stdin (less one trailing `\n` or
`\r\n`, which `--keep-newline` keeps) or, at a terminal, from a prompt with
echo off — **never from the command line**, where it would sit in shell history
and process listings. It creates the secret,
or replaces the one of that name (ASCII case ignored, as the platform ignores
it) against the revision it read, re-reading a few times if another writer moved
it first. `secrets get` and `secrets rm` take a name or an id. `secrets list`
prints names, ids and revisions, and `secrets get` one secret's id, name,
workspace, revision and dates; no command prints a value. All four take
`--workspace`.

### Agent runs and cancellation

```sh
mandala agent run 'Open the browser and find the documentation' --computer workbench --max-steps 20
mandala agent run 'Summarize the visible page' --computer workbench --json
```

Set `MANDALA_MODEL_KEY` to run on your own model-provider key. Unset, the run
spends the account's AI credits instead, and `--max-cost-usd` (0.25 to 20,
default 2) sets its budget, which the final model call can still exceed, for
example when a fallback model is billed too. Set but empty is refused before any
request, so a secret that failed to load does not quietly spend credits.
`--computer` is required; the CLI never guesses which desktop to use.
`--max-steps` bounds desktop actions from 1 through 100, or through 500 with
`--background` (default 20); `--model` selects a model and `--system` supplies
standing instructions (your own key only). Human output includes timestamped
action/text lines and a final summary with `steps`, `stop`, `finished`, and
token `usage`; a run on credits adds `cost_usd` to the summary and `cost_usd`
and `credits_remaining_usd` to each step. A run the credits cannot start fails
with `insufficient_credits`, whose message and `details.top_up_url` name the
billing page.

Only `finished: true` (`stop: "end_turn"`) exits zero. Any other stop (a step
limit, refusal, rate limit, credits running out, the cost cap), an error frame,
or a stream ending without a final result exits nonzero. An
agent error frame preserves the server's reported completed steps and token
usage under `data.error.details`; those actions may already have happened.

For noninteractive commands, Ctrl-C (`SIGINT`) or `SIGTERM` aborts pending SDK
work and exits 130, restoring the CLI's signal listeners. Cancellation stops
waiting and asks an active agent request to abort. It does not roll back actions,
delete a created computer, or prove that an accepted remote mutation stopped.
An interactive `terminal` session passes Ctrl-C to the guest terminal instead.

#### Threads: continuing a conversation

A run that acted on the desktop, or finished with an answer, is kept in a
thread on its computer, and its `done` frame names it as `thread_id` (a failed
run that acted first names it in `data.error.details.thread_id`). Human output
says which thread a run started. `--thread` continues one: the model is given
the thread's earlier turns and acts only on the new prompt. Without
`--computer`, the run goes to the thread's own computer, the only one it can be
continued on. `--no-store` keeps nothing, and cannot go with `--thread`.

```sh
mandala agent run 'Open the settings' --computer workbench
mandala agent run 'Now turn on dark mode' --thread thr_0123456789abcdef01234567

mandala agent threads list --computer workbench    # most recently used first
mandala agent threads get thr_0123456789abcdef01234567
mandala agent threads delete thr_0123456789abcdef01234567 --yes
```

`agent threads list` takes `--computer` (a name or an id), `--limit` (1 to 100,
default 20) and `--before`, and pages as `agent runs list` does below. `agent
threads get` prints the turns as a transcript, oldest first, each answer with
how its run ended; `--json` has the thread and its `messages`. An answer whose
run is marked `running`, `aborted` or `interrupted` may have done more than it
reported. `agent threads delete` refuses to run without `--yes`
(`confirmation_required`, exit 1): a deleted thread cannot be continued, and
what its runs did to the desktop stands.

#### Interactive: `agent chat` and `agent resume`

```sh
mandala agent chat --computer workbench            # a new conversation
mandala agent resume thr_0123456789abcdef01234567  # an existing one
mandala agent resume                               # pick one of the 20 most recently used
```

Each line typed on stdin runs the agent, streamed exactly as `agent run`
streams it, and every run continues the same thread: `agent resume` the one it
was given, `agent chat` the one its first run started (until a run names one,
each line starts afresh). The session ends at the end of the input (Ctrl-D) or
a line reading `/exit`; blank lines are skipped. At a terminal the prompt line
can be edited and recalled (up arrow), and takes a pasted prompt of any length.
Ctrl-C stops the run in flight and the session goes on; at the prompt it drops
the line and says how to leave. Both take
`agent run`'s `--max-steps`, `--max-cost-usd`, `--provider`, `--model` and
`--system`, for every run.

`agent resume` with no thread lists the most recently used threads on stderr
and asks for a number or a thread id; Enter alone chooses none (`cancelled`,
exit 130). That needs a terminal: with stdin piped and no thread it is a usage
error (exit 2). Piped, a session reads one prompt per line, so
`printf 'open the editor\ntype hello\n' | mandala agent resume THREAD --json`
runs two prompts on one thread and emits each run's frames in turn. A session
exits 0 when every run in it finished, 1 when any did not (a run that failed,
stopped short or was cancelled is reported as its `error` or `done` frame, and
the next line still runs), and 130 when `SIGTERM` ended it, or Ctrl-C while it
waited for piped input.

#### Background runs

```sh
RUN=$(mandala agent run 'Tidy the desktop' --computer workbench --background)
mandala agent runs get "$RUN"                # where it has got to: status, steps, cost
mandala agent runs get "$RUN" --wait         # poll until it ends, then print it
mandala agent runs cancel "$RUN"
mandala agent runs list --status running
```

`--background` starts the run and exits 0 once it holds the computer, printing
only its id (`--json`: the run itself, `status: "running"`, as one finite
result rather than frames). It takes `agent run`'s other options, `--thread`
included, and its `--max-steps` may be up to 500; it is always kept, so
`--no-store` is refused. What refuses a run before it starts — an unknown
computer, one not running or already driven, too few credits — fails the command
as it would `agent run`.

`agent runs get` reads a run as it stands and exits 0 whatever its status.
With `--wait` it polls (every 3 seconds, or `--poll-ms`) until the run has
ended and prints it then, and exits 0 only when it finished: `status:
"completed"` with `result.stop` `end_turn`. Any other ending exits 1 — it
completed at another stop, `failed` (see `error`), was `cancelled`, or was
`interrupted` by a platform restart, which is not resumed — and human output
says which on stderr. Past `--timeout-ms` (default 65 minutes) the wait fails
with `timeout`, exit 1, and the run goes on; Ctrl-C stops the wait, not the run.
`agent runs cancel` stops a run where it is, and exits 0 even for one that had
already ended, which it prints unchanged; what a run did and cost stands.

`agent runs list` is newest first and takes `--computer` (a name or an id),
`--status` (`running`, `completed`, `failed`, `cancelled` or `interrupted`),
`--limit` (1 to 100, default 20) and `--before`. `--json` answers `runs`,
`has_more` and `next_before`; pass `next_before` back as `--before` for the
next page, which human output also says on stderr. A listed run's `steps_taken`
is empty: read the run by id for its steps.

### JSON results and exit status

`--json` puts machine output on stdout and diagnostics on stderr. Finite commands
emit one newline-terminated JSON object. A successful screenshot, for example,
has this version 2 envelope:

```json
{"schema_version":2,"command":"computers screenshot","ok":true,"data":{"path":"screen.png","bytes":12345},"exit_code":0}
```

A request or CLI error uses `error` instead of `data`:

```json
{"schema_version":2,"command":"terminal","ok":false,"error":{"code":"unsupported_mode","message":"Interactive terminal does not support --json; use computers exec for machine-readable output"},"exit_code":2}
```

**Every key is snake_case**, the envelope's own included, which is what version
2 changed: version 1 wrote `schemaVersion` and `exitCode`, and camelCase fields
in `account`, `usage`, `exec` and agent results.

`command` is the space-separated command path, without operands. It is empty
when argument parsing fails before an invocation is established. `error` always
has string `code` and `message` fields, and may include numeric HTTP `status`,
the platform's own `reason` word, `api_code` (the API's own code, such as
`LABEL_TAKEN` or `PUBLIC_URL_LIMIT`, which tells apart two refusals with one
status), `retry_after_ms` (the platform's `Retry-After`, in milliseconds),
`request_id` (to quote when asking about the failure), `idempotency_key` and
`operation_id` (on a call whose outcome is unknown; see Operations below),
command-specific `details`, or — for a mistyped command — its full `usage`,
which human output prints under the message. Human output puts the status,
the API's code and the platform's `reason` after the message, as
`(HTTP 409, LABEL_TAKEN)` or `(HTTP 503, reason: draining)`, and says the
`Retry-After` wait on a line of its own.
An unknown command word shows the help of the group it was typed under (the
whole command list for an unknown first word), and under `secrets` the word
itself is not repeated, as it may be a secret value.

**`code` is always one snake_case word naming the kind of failure**, never a
class name, and the words are the same in `mandala-py`. For the CLI's own
checks: `invalid_arguments`, `ambiguous_computer`, `missing_credentials`,
`unsupported_mode`, `cancelled`, `io_error` (with `details.errno`), and
command-specific words such as `exists`. For an API refusal, by HTTP status:
`unauthenticated` (401), `plan_limit` (402, or the more specific
`insufficient_balance` for a pay-as-you-go balance too low to start something,
or `insufficient_credits` for a funded agent run the AI credits cannot start,
with where to add credits in `details`; a 402 the model provider returned for your own key is
`api_error`, or `agent_error` when it arrives as a stream's error frame),
`permission_denied` (403),
`not_found` (404), `method_not_allowed` (405), `conflict` (409, or the more
specific `exists`, `move_required` or `not_running`), `too_large` (413),
`range_not_satisfiable` (416), `rate_limited` (429), `unavailable` (503),
`gateway_timeout` (504), `origin_unreachable`, `origin_tls` and `origin_error`
(the edge could not reach, verify or read the platform), and `api_error` for
any other status. Otherwise `connection_failed`, `connection_interrupted`,
`timeout`, or `failed`.

`ok` reflects the process exit status. A remote nonzero exec result or invalid
template document keeps its `data` with `ok: false` and a nonzero `exit_code`.
Consumers should distinguish an unsuccessful result from a request that raised
an `error` and tolerate additional fields within version 2. Resource payloads
retain their API field names; what the CLI decodes itself (account, usage, exec
and agent results) is spelled the same way. Computer results omit desktop
credentials.

Computer, template, and snapshot listings return `data.items` and
`data.incomplete`. `null` means complete; any number, **including zero**, means
incomplete. Computer and snapshot lists accept `--allow-partial` to opt into a
partial server response; the CLI preserves the shortfall instead of presenting
it as a complete inventory.

`agent run --json`, `agent chat --json`, `agent resume --json` and
`templates watch --json` emit **NDJSON**: one JSON frame
per line. Every frame has `schema_version`, `command`, `type`, an ISO-8601 UTC
`timestamp` recorded by the CLI, and `data`. Agent frame types are `step`, `text`,
`done`, and `error`; build frame types are `progress`, `done`, and `error`.
For example:

```jsonl
{"schema_version":2,"command":"agent run","type":"step","timestamp":"2026-09-16T12:00:00.000Z","data":{"n":1,"tool":"computer","action":"left_click","detail":"clicked"}}
{"schema_version":2,"command":"agent run","type":"done","timestamp":"2026-09-16T12:00:01.000Z","data":{"steps":1,"stop":"end_turn","finished":true,"text":"Done","usage":{"input_tokens":100,"output_tokens":20,"cache_read_tokens":0,"cache_write_tokens":0},"exit_code":0}}
```

A terminal `done` frame includes `data.exit_code` and the final result. A terminal
`error` frame contains `data.error` and `data.exit_code`. Require a terminal frame
and check its exit status; progress alone is not success. Argument parsing errors
use the finite error envelope even for a requested streaming command. After
successful parsing, streaming-command failures use an `error` frame.
`agent chat` and `agent resume` end each run with its own terminal frame and
go on to the next line, so read their frames until the process exits; `agent
run --background` emits one finite result, not frames.

`terminal --json` is deliberately unsupported and fails before connecting, keeping
terminal traffic out of machine output. `scp --json` emits a finite copy result
with `source`, `destination`, `bytes`, and `confirmed`. For downloads, `bytes`
is the number written locally and `confirmed` is true. For uploads it is the
number sent; `confirmed` says whether the server acknowledged that byte count,
and `accounting` labels an unacknowledged count as `"N bytes sent"`. A short
acknowledged write is an error.

The process exits zero on success; 2 on a usage error, a command line the
parser refuses (an unknown command or option, a group typed without a command,
a missing, extra or blank argument, a repeated option, an option value of the
wrong type or outside its listed choices, a missing required option, two
options the command declares as conflicting, or an `--as`/`--path` not
directly after the option it names); and 1 on other ordinary errors — a value
or combination the CLI refuses after parsing, such as `--cpu 0` or
`--browser-proxy-bypass` without `--browser-proxy`, included — invalid
template validation, failed builds, or unfinished agent runs (`agent run`, a
chat or resume session in which any run did not finish, and `agent runs get
--wait` on a run that did not finish). Foreground exec preserves
integer remote exit codes from 0 through 255, uses 124 for a timeout, and 1 when the
reported code cannot be represented or is unknown. `terminal` exits with the
shell's own status, 255 when it never read one, and 1 when its output could not
be written locally. Cancellation exits 130.
Running `mandala` without arguments prints help and exits 2. CLI-generated output uses no
color escapes, including with `NO_COLOR` or piped output. Guest terminal and
foreground exec output passes through unchanged, except that, on a terminal,
`terminal` leaves out the terminal queries in replayed output. TTY detection affects terminal
presentation and whether stdin can be read without prompting.

### Interactive terminals and file copies

```sh
npx --package=mandala-computer mandala terminal my-computer          # an interactive shell
npx --package=mandala-computer mandala terminal my-computer -s build # a named session
npx --package=mandala-computer mandala scp ./setup.sh my-computer:/tmp/setup.sh
npx --package=mandala-computer mandala scp my-computer:/var/log/app.log ./app.log
```

`terminal` rides the platform's terminal websocket — a PTY kept alive server-side.
Disconnecting **detaches** rather than ending it; running the same command
reattaches and replays recent output. Terminal queries in the replayed output,
such as a cursor position request, are left out, so your terminal does not
answer them into the shell.

Opening a terminal does not resume a suspended computer: the command says so and
exits 1. Start it first; stopping it instead discards its saved session.

Where the shell's status cannot be had — the link dropped, another connection
took the session, the server refused it, or the exit frame carried no readable
code — `terminal` exits **255** and says why on stderr. It never exits 0 for a
status it did not read, so `mandala terminal dev < build.sh && ./deploy.sh` will
not deploy after a build whose end nobody saw.

If the shell ends while input sent to it is still waiting to be delivered (a
piped script that runs `exit` part way through, for example), `terminal` says so
on stderr and still exits with the shell's own status. To be sure a whole script
ran, copy it to the computer and run it there.

Output waiting for stdout is limited to 16 MiB, including writes stdout has
accepted but has not yet finished. If a
slow consumer exceeds that limit, the CLI detaches and reports a nonzero exit
code. Output that cannot drain during shutdown also reports a nonzero exit code;
pending output is discarded when the terminal is restored.

The guest's PTY is sized from the first of stdin, stdout and stderr that is a
terminal — stdin first, since that is the one raw mode is set from — and the
size travels on the upgrade URL, so the login prompt and any replayed scrollback
are drawn at the real width rather than at the broker's 80x24 default. Resizing
the window re-sends it. That holds for `mandala terminal my-computer | tee out.log`
too: a piped stdout is still a session in a window somebody is watching.

`scp` rides the files API, so it needs no shell in the guest at all. The side
spelled `<computer>:/path` is the guest, by scp's own rule: a colon marks the
remote side unless a `/` comes before it, so `./odd:name` stays a local file.

A download is paged and written chunk by chunk, so it is not bounded by the
64 MiB a single transfer moves and never holds the file in memory —
`mandala scp vm:/home/user/build.tar .` is the copy the SDK's `readFileChunks`
exists for. A failure part-way leaves what arrived on disk, as scp and curl do.

An upload replaces a file already at the guest path. `--no-overwrite` makes it
create-only: a path that is taken fails with the error code `exists` and
that upload writes nothing. On an upload sent in one request (up to 64 MiB), a
create-only refusal whose reason could not be read fails with the code `conflict`
instead, says the reason is unknown, and reports the upload's outcome as
unconfirmed: read the remote path before trying again. On a larger upload, or one
resumed with `--upload-id`, a refusal without a reason is also `conflict` but
keeps the platform's message: resume it with `--upload-id`, which reads the
upload's status first. `--no-overwrite` applies to uploads only, and is refused on
a download.

```sh
npx --package=mandala-computer mandala scp --no-overwrite ./app.env my-computer:/home/user/.env
```

The `files` commands do the same with the computer named on its own, so a
name holding a colon, or one letter long, still works:

```sh
mandala files list my-computer /home/user
mandala files upload my-computer ./setup.sh /tmp/            # a trailing / keeps the file name
mandala files upload --no-overwrite my-computer ./app.env /home/user/.env
mandala files download my-computer /var/log/app.log         # into the current directory
mandala files download my-computer /var/log/app.log ./logs/
```

`files upload` and `files download` behave exactly as `scp`'s two directions
and report the same result. By default a copy resumes a suspended computer;
`--no-wake` makes either one fail with the error code `not_running` instead. `files list` names each entry's type and a regular
file's size; the computer must be running. The listing is bounded rather than
paged: a larger directory prints part of itself and says so on stderr (with
`--json`, `truncated: true`), so list a narrower path.

All of them take a computer's name or its id and use the shared credential/profile selection.

`artifacts` keeps one guest file as an immutable artifact, retained after the
file changes or the computer is stopped, and fetches it later:

```sh
mandala artifacts export my-computer /home/user/report.pdf      # prints its artifact_id
mandala artifacts export my-computer /tmp/big.bin --max-bytes 67108864
mandala artifacts get my-computer art_0123456789abcdef0123456789abcdef
mandala artifacts download my-computer art_0123456789abcdef0123456789abcdef -o report.pdf
mandala artifacts rm my-computer art_0123456789abcdef0123456789abcdef --yes
```

`export` needs the computer running. The platform keeps only bytes that match
a size and SHA-256 named in advance, so the CLI first reads both on the
computer with one `exec` (`wc -c` and `sha256sum`), and a file that changes
before the capture is refused rather than kept part-way; give `--size` and
`--sha256` yourself to skip that read. The read is Linux-only: on a Windows (or
any other) computer `export` refuses unless `--size` and `--sha256` are given. It refuses a file over
8 MiB unless `--max-bytes` (at most 64 MiB) allows it, and `--retention-seconds`
sets how long it is kept (a day unless set, a week at most). `download` saves the bytes only once they match the
artifact's SHA-256, to `-o FILE` or `./ARTIFACT_ID.bin`. `rm` needs `--yes`: a
deleted artifact cannot be read again. The CLI has no command that lists
artifacts, so keep the `artifact_id` `export` prints; the SDK's
`computer.artifacts()` lists what a computer holds and how full its quotas are.

### SSH access

`mandala ssh` is real OpenSSH: your own `ssh` binary, your own key, port
forwarding, `scp` and `sftp`. Connections go through the platform's SSH gateway
(`ssh.mandala.computer`, port 2222), a jump host that checks your key; the
computer's own sshd then logs you in as `user`.

Once per computer, register a public key and switch SSH on:

```sh
mandala ssh --setup dev            # uses ~/.ssh/id_ed25519.pub, id_ecdsa.pub or id_rsa.pub
mandala ssh --setup dev --key ~/.ssh/work.pub
```

The key is registered with proof that it is yours: the CLI asks the platform
for a challenge and signs it with `ssh-keygen -Y sign`, giving it the `.pub`
file, so ssh-keygen uses the key from your agent or the private file beside it
(and may ask for its passphrase). A proven key connects to a computer named by
its id or its name. When it cannot sign (no `ssh-keygen` on your PATH, or no
private half it can use) the key is registered from the public line alone, as
`unproven`, and one line on stderr says why: an unproven key connects to a
computer named by its id only. `mandala ssh` always connects by id, so it works
either way, but plain `ssh` to a computer's name is refused. `--no-proof` skips
the signing and that line.

`--setup` is safe to repeat: a key whose fingerprint is already registered is
not uploaded again, proven or not. To prove a key you already hold `unproven`,
run `mandala ssh-key add` for it: adding it again with a signature makes it
`proven`, and binds it to the API key that command runs with, so revoking that
key removes it. It stops instead (`ssh_key_elsewhere`, exit 1, SSH left as
it was) when that key is bound to another of your accounts, because this
account's computers would refuse it: remove it and add it again from the
dashboard to use it on every account, or pass `--key` with a separate key. With
`--json` it prints one finite result whose `data` is
`{computer, name, key, key_added, ssh, command}`. Then connect. Everything after
the computer goes to `ssh` unchanged, and `mandala ssh` exits with `ssh`'s own
status:

```sh
mandala ssh dev
mandala ssh dev -- uname -a
mandala ssh dev -L 8080:localhost:8080     # the guest's port 8080 on yours
mandala ssh dev -i ~/.ssh/work             # the key is offered to the gateway too
```

`mandala`'s own options go before the computer; with `--setup`, `--key`,
`--no-proof` and `--json` may also follow it. `mandala ssh --json` is refused with exit 2: the
session is interactive.

The CLI fills in the jump and pins the gateway's host key, in a known_hosts
file it keeps at `~/.mandala/ssh_known_hosts`. Each computer's own host key is
trusted the first time you connect and stored in the same file under the
computer's id, so renaming the computer does not look like a new machine. The
jump is an explicit `ProxyCommand` rather than `-J`, because `ssh` does not
apply `-o` options from its own command line to a `-J` hop.

`mandala ssh` never falls back to `mandala terminal`. If SSH is off for the
computer, you have no key registered, the computer was made from a template
that predates SSH (create a new computer) or runs macOS, which does not support
SSH, or there is no `ssh` on your PATH (exit 127), it exits non-zero with one
line saying what to do.

The pieces, one at a time:

```sh
mandala ssh-key list               # --json for the rows
mandala ssh-key add [PATH] [--name NAME] [--no-proof]   # signs a challenge, as --setup does
mandala ssh-key rm sshk-74025eba1b658b99
mandala ssh-access dev             # the status; --json for the object
mandala ssh-access dev on          # or off
```

A key belongs to you rather than to an account. One added from the dashboard
reaches the computers of every account you are an owner or member of; one added
with an API key (the CLI and this SDK) reaches only the account that key acts
on, and is removed when the key is revoked. Each person holds eight. The listing
shows every key you hold, whichever account asks; each key's `reach` says where
it works from there: `everywhere`, `this_account` or `another_account` (which
account is not said). A key is registered once, so a key bound to another
account cannot be added again here. An API key removes only a key whose reach is
`this_account`: `mandala ssh-key rm` on any other key, one added from the
dashboard (or with an API key before keys were bound to an account) or one bound
to another account, fails as if the id were unknown. Remove those from the
dashboard. An API key confined to a workspace cannot add or remove any key: it
gets a `PermissionDeniedError` (`403`) whatever the key's reach, so use an
account-wide key or the dashboard.

#### Without the CLI: `ssh-config`, VS Code, scp and sftp

`mandala ssh-config dev` prints a `~/.ssh/config` entry: a `Host` block for the
gateway, with its pinned key, and a `Host dev` block that jumps through it.
`--write` adds it to `~/.ssh/config` between marker comments, replacing the
block it wrote before for that computer and leaving everything else alone (a
missing file is created with mode 0600, and one saved with CRLF line endings is
written back with LF ones). After that, every OpenSSH tool knows the computer
by name:

```sh
mandala ssh-config dev --write
ssh dev
scp report.csv dev:/home/user/
sftp dev
```

The block is written under the computer's id instead of its name when the name
cannot be a `Host` (it holds a space or a `*`, say). It is too, with a note on
stderr saying why, when another computer has the same name, when the list of
your computers could not be read in full to check that, or when ssh would also
read the name as another destination: a hostname such as `github.com` or
`corp.internal`, an IP address in any form a resolver reads (`10.5` is
`10.0.0.5`, and macOS reads `08.0.0.1` as `8.0.0.1`), a bare number,
`localhost`, the gateway's `mandala-gateway`, or another computer's id,
compared without regard to case. A block under such a name would take over
every connection you make there. The id is used as well when a block already
in `~/.ssh/config` uses the name for another computer, as its `Host` or as its
id: one written with another account's API key, say, which the list of your
computers does not show. Your computer's own earlier block never counts, and
`--write` replaces it. Connect with `ssh <id>` then (`--json`'s `host` says
which); a dotted name such as `ubuntu-24.04` is kept. If another computer's
block in `~/.ssh/config` already has the id itself as its `Host` (a computer
named after this one's id, say), there is nothing left to fall back to:
`ssh-config` refuses with a `conflict` error naming that computer, and prints
and writes nothing. Remove that block, then run it again. A block you edited
by hand counts under every alias of every `Host` line in it, read as OpenSSH
reads them (`Host dev other # mine` holds both `dev` and `other`); a negated
`!pattern` does not count, and a wildcard is compared as written.

One case has a way out instead: two computers each named after the other's id
(`vm-1` named `vm-other`, and `vm-other`, in another account, named `vm-1`).
Whichever is written second would refuse, and removing the other block only
moves the refusal to that computer, so the one arrangement that lasts is both
under their ids. `--write` makes it in one go: it writes this computer under
its id and changes the other block's `Host` line, and nothing else in it, to
that computer's id, with a note on stderr. Printing or `--json` without
`--write` refuses and says so. When the other block has more than the one
alias the CLI writes, or its id is another block's `Host`, it is refused as
above.

Apart from that one case, `--write` replaces only the block of the computer it
is run for, so a block an earlier version of the CLI wrote under such a name
stays in `~/.ssh/config` until you run `mandala ssh-config <computer> --write`
again for that computer.
To find one, read the `Host` line after each `# >>> mandala computer <id> >>>`
marker in `~/.ssh/config`, and run `--write` again for any whose `Host` is a
hostname, an IP address, a bare number, `localhost`, `mandala-gateway`, another
computer's id, or a name another computer, or another block's `Host`, also has.
For a computer that no longer exists, delete its block, markers included.
`--write` also removes any later copy of the block of the computer it is run
for, or of the gateway's block (an earlier version could append one to a
`~/.ssh/config` saved with CRLF line endings) unless a line of your own
follows that copy before the next `Host` or `Match` line, or a later copy
whose `# <<< mandala … <<<` line was deleted, which is left in place with
every copy after it. It refuses a `~/.ssh/config` holding a byte that is not
valid UTF-8, leaving the file unchanged.

In VS Code, with the Remote-SSH extension, run **Remote-SSH: Connect to
Host…** and pick `dev`; it reads the same file. **Add New SSH Host** also
takes the one-liner below, but the entry it writes carries no pinned gateway
key, so prefer the `--write` entry.

Without the CLI at all, this works once `ssh-access` is on and your key is
registered (you will be asked to confirm the gateway's key the first time):

```sh
ssh -J mandala@ssh.mandala.computer:2222 user@dev
```

The gateway's host key fingerprint is
`SHA256:09QlEDFrF+XXV/2u4X/pBAufS+8iaKwRzW6+EvIPVkg`.

#### `terminal` or `ssh`?

`mandala terminal` needs no key and no SSH setting: it is a shell over the
platform's own websocket, on a PTY the platform keeps alive, so a disconnect
detaches rather than ends it. `mandala ssh` is OpenSSH end to end, so it has
forwarding, `scp`, `sftp`, agent forwarding and every editor that speaks SSH,
and a session ends when the connection does.

#### Self-hosting and testing

Two environment variables point the CLI at another gateway:
`MANDALA_SSH_GATEWAY=host:port` (port 2222 if omitted) and
`MANDALA_SSH_GATEWAY_KNOWN_HOSTS`, a known_hosts line (or the path of a file of
them) pinning that gateway's key. Without the second, the other gateway must
present the public gateway's key.

#### From the SDK

```ts
const key = await client.sshKeys.add({ publicKey: line, name: 'ci' }); // SshKey
const keys = await client.sshKeys.list();
await client.sshKeys.remove(key.id);

// Prove you hold the private half, so the key connects to computers by name too.
const c = await client.sshKeys.challenge(); // { challenge, namespace, expiresAt, signCommand }
// printf '%s' "<challenge>" | ssh-keygen -Y sign -n "<namespace>" -f ~/.ssh/id_ed25519
const proven = await client.sshKeys.add({ publicKey: line, challenge: c.challenge, signature });

const dev = await client.computers.get('vm-…');
const access = await dev.setSshAccess(true); // or dev.sshAccess() to read
```

`SshKey.reach` is `'everywhere'`, `'this_account'` or `'another_account'`
(`null` from a platform that does not report it); this account's computers
refuse a key whose reach is `'another_account'`. `SshKey.possession` is
`'proven'` (added with a signature over a challenge), `'unproven'` (added from
the public line alone: it connects to a computer named by its id, and one named
by its name is refused) or `'legacy'` (added before proof was asked for), or
`null` from a platform that does not report it. `challenge` and `signature` go
together, both or neither. A challenge works once and expires; adding an
`unproven` or `legacy` key again with a valid signature replaces that
registration, even one somebody else made, and makes it `proven`. `client.sshKeys.remove()`
removes only a key whose reach is `'this_account'`; any other key is a
`NotFoundError`, as for an unknown id, and is removed from the dashboard. That
is with an account-wide key: a key confined to a workspace gets a
`PermissionDeniedError` from every `remove()` (and `add()`). Removing a key also
ends the [guest tokens](#guest-tokens) of every computer it could log in to, and
none is issued there for ten minutes.

`SshAccess` has `enabled`, `available`, `pending`, `keyCount`, `keysPushed` and
`error`. `available` is `false` for a computer made from a template that
predates SSH or that runs macOS, which does not support SSH, and `null` until
the computer has been asked, which happens when it next starts. `keyCount` is
how many keys the account has for the computer and `keysPushed` how many of them
it was given; only those can log in. `keysPushed` is lower when a key's owner
has not set up two-factor authentication the account requires, or when there are
more than 200 keys. Registering a key that is already registered is a
`ConflictError`, unless it was registered without a signature and this add
carries a valid one.

## Design notes

**One place for every route and every body.** `src/paths.ts` builds all of them.
A URL assembled at a call site is a URL the surface test cannot see — and
anything absent from the platform's allowlist is a 404 in a user's hands rather
than a failure in CI.

**Pinned to the platform's surface.** The platform allowlists routes server-side
and 404s everything else. `test/allowlist.ts` mirrors that table in full,
`test/surface.test.ts` asserts every request this SDK can issue lands inside it,
and `scripts/check-surface.mjs` diffs the mirror against the platform's
published surface manifest — a file the platform generates from its own tables
and commits like a lockfile — whenever the platform repository is checked out
beside this one. A manifest it cannot read is a failure, never a comparison of
nothing. A mirror
nobody compares is just a comment: that is exactly how three routes reached the
platform without the Python SDK's surface test noticing, because "every call
lands on an allowlisted route" stays true when the allowlist is the stale one.

**Pinned to its parameters too, because routes were not enough.** A route table
cannot see a call that lands in the right place without the argument that made
it worth making. Four did: `stop?force`, `screenshot?fresh`, `exec`'s `env` and
a snapshot's `name` were all documented, all on routes this SDK reached, and
none of them sendable — and every surface test was structurally unable to
notice. So `PARAMETERS` mirrors the platform's `DOCS` table as well, the surface
test asserts each one is actually reached, and `check-surface.mjs` diffs both.

**The gap is a number, not a vibe.** Routes the platform exposes that this SDK
cannot call live in `UNIMPLEMENTED`, and parameters it does not send in
`UNIMPLEMENTED_PARAMETERS`. Closing one means deleting its line, which is the
point.

**Validation that saves a round trip, and no more.** Everything refused locally
— a relative guest path, half a coordinate, a `size` next to a `cpu`, a purge
with no fingerprint — is refused by the platform too. It is checked here because
the mistake is knowable without the round trip, not because the platform is
trusted less.

**Permissive about responses.** Unknown fields are preserved in `.raw` rather
than rejected, and unknown SSE event types are skipped rather than thrown on. A
platform that starts returning more must not break older clients.

**No dependencies.** `fetch` and `WebSocket` are both global on Node 22. A
websocket library would have been this package's only runtime dependency,
carried by every user of the library for the sake of one CLI command and the
event stream. The stream takes a factory (`events({ webSocket })`) for anyone
who wants a different implementation.

**An event is one flat shape, not a discriminated union.** A union needs a
member for "a type this build has never heard of", and in TypeScript that
member's discriminant can only be `string` — which puts it back inside every
narrowing, so `ev.type === 'process.exited'` stops implying `ev.pid`. It would
buy exactness on the types named today and lose it on every type added after,
which is the wrong way round for a stream whose reference says the vocabulary
grows.

**A refused websocket says nothing, so the SDK asks.** Measured on Node 22 and
26: a 409, a 401 and a TCP reset all arrive as an `error` carrying a `TypeError`
with an empty message and a `close` with code 1006. The status line and body are
not exposed anywhere on the `WebSocket` API. So a failed upgrade is followed by
one `GET computers/:id`, and the state it answers with is what the message says
— inference, named as such, and better than "the connection failed" about a
machine somebody suspended.

**Only `/api/v1`.** Never the platform's internal operator routes: nothing
user-facing was ever meant to reach them, and this client does not know they
exist. The retention WRITES are kept out for a different reason worth not
confusing with that one: `PUT /retention`
is owner-scoped — it sets the calling tenant's own policy — but the plan owns
retention, so a tenant setting its own would be granting itself history it has
not paid for. `test/surface.test.ts` asserts the mirror stays clear of the ops
endpoints and that `retention` is reached with `GET` and nothing else, so
widening either is a deliberate act rather than a quiet one.

## Relationship to the other clients

| | |
|---|---|
| [Python SDK](https://github.com/mandalacomputer/python-sdk) | `pip install mandala-computer` — sync and async |
| [MCP server](https://github.com/mandalacomputer/mcp) | `mandala-computer-mcp`, for Claude Code / Claude Desktop |

All three bind to the same `/api/v1` and share the same status-to-error mapping,
deliberately: three clients disagreeing about what a 402 is means the same
failure reads differently depending which one you reached for.

### The same operation under each client's name

The clients follow their own language's naming, so one operation can go by
several names. Where a client has no way to do it, the cell says so with —.

| Operation | TypeScript SDK | Python SDK | MCP tool | `mandala` CLI | `mandala-py` CLI |
|---|---|---|---|---|---|
| A command in the background | `execBackground()`, then `execPoll(pid)` and `execKill(pid)` | `start_exec()`, then `background_command(pid).poll()` and `.kill()` | `exec` with `background: true`, then `exec_poll` and `exec_kill` | `computers exec --background`, then `computers exec-poll` and `computers exec-kill` | — |
| Delete a computer with its snapshots | `delete({ deleteSnapshots: true, expect })` | `delete(delete_snapshots=True, expect=…)`; `purge_snapshots` is the deprecated name | `delete_computer` with `delete_snapshots` and `expect` | `computers delete --delete-snapshots --expect` | — |
| Snapshot holdings (count, bytes, fingerprint) | `holdings()`, or its alias `snapshotHoldings()` | `snapshot_holdings()` | `snapshot_holdings` | `snapshots holdings` | — |
| The usage window | `usage.read({ from, to })` | `usage.read(since=…, until=…)`, or `from_=` and `to=` | `get_usage` with `from` and `to` | `usage --from … --to …` | — |
| Change a computer (`PATCH`) | `update({ … })` | `rename()`, `resize()`, `set_idle_suspend()`, `set_browser_proxy()`, `set_egress_proxy()` | `update_computer` | `computers rename`, `resize`, `idle-suspend`, `end-time`, `browser-proxy set`/`clear`, `egress-proxy set`/`clear` | `browser-proxy set`/`clear`, `egress-proxy set`/`clear` |
| Wait until the computer is ready | `waitForGuest()`, `waitForDesktop()` | `wait_for_guest()`, `wait_for_desktop()` | `wait_for_computer` with `until: "guest"`, which on Linux also waits for the desktop session | `computers wait --until guest` or `--until desktop` | — |
| The windows after an input action | `{ context: true }` on an input method, e.g. `click(x, y, [], { context: true })` | `context=True` on an input method, e.g. `click(x, y, context=True)` | `context: true` on an input tool | — | — |
| Read the account's audit log | `account.auditLog.list({ … })`, `account.auditLog.export({ … })` | `account.audit_log.list(…)`, `account.audit_log.export(…)` | `list_audit_log` | — | — |
| Read a pending account closure, and cancel it | `account.closure()`, `account.cancelClosure()` | `account.closure()`, `account.cancel_closure()` | — | `closure get`, `closure cancel` | `closure get`, `closure cancel` |

## Development

```sh
npm install
npm test           # vitest, then the route + parameter diff against the platform repo
npm run typecheck
npm run lint
npm run build
```

`npm test` looks for the platform repo next door (or at `MANDALA_PLATFORM_REPO`)
and skips the diff, loudly, when it is not there — failing over its absence would
make the check something people learn to ignore.

Two scripts talk to the real platform instead of a mock, both opt-in and both
skipped without a key:

```sh
MANDALA_API_KEY=com_... npm run smoke:live     # read-only: the template store
MANDALA_API_KEY=com_... npm run smoke:events   # CREATES a computer, ~15s, deletes it
```

They exist because a fixture written from the same reading of the reference that
produced the code asserts a wrong reading rather than catching it. `smoke:events`
found `windows()` broken against the live platform on its first run.

## Large resumable uploads

On Linux with Python 3, `computer.uploadFile(path, source, options)` uploads up to 2 GiB in 4 MiB chunks. The chunk size is fixed. Each request body must arrive within two minutes, with no 60-second idle gap, so on a slow link (under about 34 KiB/s) call `writeFileChunk` yourself with smaller chunks under the same upload ID. The random-access source has a `size` and an async `read(offset, length)` returning exactly that many bytes. A browser `File` can be read with `new Uint8Array(await file.slice(offset, offset + length).arrayBuffer())`. Keep the source unchanged throughout.

```ts
const done = await computer.uploadFile('/tmp/dataset.bin', {
  size: file.size,
  read: async (offset, length) => new Uint8Array(
    await file.slice(offset, offset + length).arrayBuffer()),
}, { overwrite: false });
await computer.cancelFileUpload(done.path, done.upload_id); // removes receipt, not destination
```

Chunks refused before anything was staged are waited out: a 429 (another chunk
for this computer, or this account's share of the host's upload buffers, is in
flight), and a 503 with no reason or `reason: "contention"` (the host's upload
buffers are all in use by other uploads, or its guest agent could not take the
write just then). `uploadFile` sleeps for the Retry-After (five seconds when
none is sent, at most 30), reads status and resumes from the reported offset;
twelve refusals in a row with no chunk accepted end the upload with that error.
A reasonless 503 can also answer a chunk whose reply was lost after it was
written, so even after the first chunk `uploadFile` reads status before sending
again (a 404 there means nothing was staged, and it starts at offset 0).

`MandalaError.uploadId` identifies an interrupted transfer. Pass it as `uploadId` with the same source to resume from server status. `writeFileChunk`, `fileUpload`, and `cancelFileUpload` expose the underlying protocol; each chunk is at most 8 MiB. Staging and completion receipts consume guest disk until cancelled and do not expire automatically. Older hosts refuse the dedicated endpoint, with no destructive fallback. Ordinary `writeFile` is unchanged.

`mandala files upload COMPUTER LOCAL_FILE /absolute/guest/path` and upload-side `scp` automatically use resumable uploads above 64 MiB. Resume with `mandala files upload ... --upload-id ID` or `mandala scp --upload-id ID ...` using the unchanged local file. The CLI attempts receipt cleanup without waking a suspended computer again; if cleanup is unconfirmed, JSON output includes `cleanup_upload_id` and human output prints a warning. Resume an interrupted `scp` with `files upload --upload-id`, too. `--no-overwrite` and `--no-wake` apply to both transfer modes.


Supplied upload IDs must already exist: a missing receipt or unsupported host is a 404, never an implicit restart. Typed API refusals and local validation errors keep their classes; API/transport errors carry `uploadId`. Cancellation preserves the signal reason (with `uploadId` added when the reason is an extensible `Error`). If multiple uploads share that reason, `uploadId` retains the first ID and `uploadIds` collects all affected IDs; wait for all uploads to settle before reading that list. For guaranteed cancellation recovery, create an ID and stage the first chunk with `writeFileChunk`, then pass that ID to `uploadFile`.

## License

MIT
