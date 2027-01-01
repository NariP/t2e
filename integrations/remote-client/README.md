# Remote client

Use Node.js 24 or newer on the client machine. In the Mac app, open **Connections & Settings → Remote access**, turn on remote access over Tailscale, choose the organizations to share and whether the device may run tasks, and get a five-minute code. Each client pairs separately with its own device name. The address must be the private HTTPS address shown on the Mac.

```sh
node integrations/remote-client/cli.mjs pair https://mac.example.ts.net:8443 "Review client"
node integrations/remote-client/cli.mjs status
node integrations/remote-client/cli.mjs threads
node integrations/remote-client/cli.mjs read THREAD
```

Enter the code at the private prompt. Read-only clients can view conversations in the chosen organization. Action-enabled clients can save a draft or submit a request. Supply the text on standard input and reuse the same UUID for retries.

```sh
node integrations/remote-client/cli.mjs request THREAD UUID < question.txt
node integrations/remote-client/cli.mjs result UUID
```

A request waits for the owner, who reviews it, adds it to the conversation draft, edits and sends the draft in the normal conversation, and publishes a reviewed response from the request. An incoming request never starts a paid run by itself. The current desktop screens do not include this review step, so a request stays `pending` and `result` reports that state.

Duplicate identical requests are accepted. Request records expire after 30 days and each device can keep up to 128 records during that interval. Disconnecting a device under **Connected devices** immediately denies its future requests.

The default connection file is `~/.config/t2e/remote-client/connection.json`. For a separate organization or test profile, pass `--config PATH` before the command. The client stores its dedicated revocable pairing token in an owner-only file and refuses HTTP, redirects and alternate service domains.
